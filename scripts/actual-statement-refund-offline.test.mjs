import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const baselineRoot = process.env.STATEMENT_REFUND_BASELINE_ROOT;
const candidateRoot = process.env.STATEMENT_REFUND_CANDIDATE_ROOT;

if (baselineRoot && candidateRoot) {
  test('statement-refund CLI preserves streams, persisted state, writes, and backup ordering against the isolated baseline', async t => {
    const scratch = await mkdtemp(join(tmpdir(), 'actual-statement-refund-diff-'));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const roots = {
      baseline: await prepareTree(baselineRoot, join(scratch, 'baseline')),
      candidate: await prepareTree(candidateRoot, join(scratch, 'candidate')),
    };
    const original = { id: 'purchase', account: 'card', date: '2024-11-01', amount: -140000, payee: 'whoosh', category: 'transport', imported_id: 'bank:purchase', notes: 'Whoosh', is_parent: false, is_child: false, transfer_id: null, reconciled: false, schedule: null };
    const originalRecord = { type: 'expense', id: 'purchase', currency: 'CLP', account: 'card', date: original.date, amount: original.amount, category: 'transport', status: 'registered', verifiedAt: 'verified' };
    const candidate = { statementRefund: true, currency: 'CLP', original, originalRecord, refundDate: '2024-11-02', refundAmount: 40000, refundSource: 'bank:refund', statementId: 'statement123', evidence: 'Statement shows the original charge and the subsequent partial refund.' };
    const scenarios = [
      { name: 'preview', args: [['plan']], candidate },
      { name: 'commit-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']], candidate, lease: true },
      { name: 'rejection', args: [['plan']], candidate: { ...candidate, refundAmount: 140001 } },
      { name: 'implicit-source-collision', args: [['plan']], candidate: { ...candidate, refundSource: 'bank:purchase' } },
      { name: 'interrupted-pending', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']], candidate, lease: true, mode: 'interrupt' },
      { name: 'backup-drift', args: [['apply', '--run-id', 'lease', '--commit']], candidate, lease: true, mode: 'backup-drift' },
      { name: 'readback-drift', args: [['apply', '--run-id', 'lease', '--commit']], candidate, lease: true, mode: 'readback-drift' },
    ];
    for (const scenario of scenarios) {
      const before = await runScenario(roots.baseline, join(scratch, 'baseline', scenario.name), scenario);
      const after = await runScenario(roots.candidate, join(scratch, 'candidate', scenario.name), scenario);
      assert.deepEqual(after.results.map(result => normalize(result, after.dailyRoot)), before.results.map(result => normalize(result, before.dailyRoot)), `${scenario.name}: CLI status/stdout/stderr`);
      assert.deepEqual(normalize(after.state, after.dailyRoot), normalize(before.state, before.dailyRoot), `${scenario.name}: persisted audit and counters`);
      assert.deepEqual(normalize(after.budget, after.dailyRoot), normalize(before.budget, before.dailyRoot), `${scenario.name}: budget`);
      assert.deepEqual(normalize(after.events, after.dailyRoot), normalize(before.events, before.dailyRoot), `${scenario.name}: API effects and ordering`);
      assert.deepEqual(normalize(after.backups, after.dailyRoot), normalize(before.backups, before.dailyRoot), `${scenario.name}: backups`);
      assert.equal(after.clientDirectories, before.clientDirectories, `${scenario.name}: client cleanup`);
      if (scenario.name === 'preview') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'create');
        assert.deepEqual(after.events, ['shutdown']);
      } else if (scenario.name === 'commit-retry') {
        assert.deepEqual(after.results.map(result => result.status), [0, 0]);
        assert.deepEqual(after.results.map(result => JSON.parse(result.stdout).action), ['create', 'existing']);
        assert.equal(after.budget.transactions.length, 2);
        assert.equal(after.state.statementRefunds[candidate.refundSource].status, 'registered');
        assertOrder(after.events, ['backup', 'sync', 'transaction', 'sync', 'shutdown']);
      } else if (scenario.name === 'rejection') {
        assert.equal(after.results[0].status, 1);
        assert.match(after.results[0].stderr, /Invalid refund amount/);
        assert.equal(after.budget.transactions.length, 1);
        assert.equal(after.state.statementRefunds, undefined);
        assert.deepEqual(after.events, ['shutdown']);
      } else if (scenario.name === 'implicit-source-collision') {
        assert.equal(after.results[0].status, 1);
        assert.match(after.results[0].stderr, /strictly unequal/);
        assert.equal(after.state.statementRefunds, undefined);
        assert.deepEqual(after.events, ['shutdown']);
      } else if (scenario.name === 'interrupted-pending') {
        assert.deepEqual(after.results.map(result => result.status), [1, 1]);
        assert.match(after.results[0].stderr, /interrupted/);
        assert.match(after.results[1].stderr, /Pending refund requires investigation/);
        assert.equal(after.state.statementRefunds[candidate.refundSource].status, 'pending');
        assert.equal(after.budget.transactions.length, 2);
        assert.equal(after.events.filter(event => event === 'transaction').length, 1);
      } else if (scenario.name === 'backup-drift') {
        assert.equal(after.results[0].status, 1);
        assert.match(after.results[0].stderr, /Budget changed before refund/);
        assert.equal(after.state.statementRefunds, undefined);
        assert(!after.events.includes('transaction'));
      } else {
        assert.equal(after.results[0].status, 1);
        assert.match(after.results[0].stderr, /Unrelated categories changed/);
        assert.equal(after.state.statementRefunds[candidate.refundSource].status, 'pending');
        assert(after.events.includes('transaction'));
      }
    }
  });
}

function assertOrder(events, expected) {
  let offset = -1;
  for (const event of expected) {
    const next = events.indexOf(event, offset + 1);
    assert(next > offset, `Expected ${event} after index ${offset}; events=${events.join(',')}`);
    offset = next;
  }
}

async function prepareTree(sourceRoot, destination) {
  await mkdir(destination, { recursive: true });
  await cp(join(sourceRoot, 'scripts'), join(destination, 'scripts'), {
    recursive: true,
    filter: path => !path.split('/').includes('node_modules'),
  });
  const operationsPath = join(destination, 'scripts', 'actual-runtime', 'daily-operations.ts');
  const originalOperations = await readFile(operationsPath, 'utf8');
  let operations = originalOperations.replace('const api=await import(apiPath);', 'const api=await import(process.env.ACTUAL_OFFLINE_API_PATH);');
  operations = operations.replace(
    "const token=execFileSync('/usr/bin/security',['find-generic-password','-a','actual-server','-s','actual-budget-session-token','-w'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();",
    "const token='synthetic-offline-token';",
  );
  assert(operations.includes('const api=await import(process.env.ACTUAL_OFFLINE_API_PATH);'), 'offline API stub missing');
  assert(operations.includes("const token='synthetic-offline-token';") && !operations.includes("execFileSync('/usr/bin/security'"), 'offline credential lookup stub missing');
  assert.notEqual(operations, originalOperations, 'offline CLI stubs must alter the isolated copy');
  await writeFile(operationsPath, operations);
  const apiPath = join(destination, 'scripts', 'offline-statement-refund-api.mjs');
  await writeFile(apiPath, offlineApiSource);
  return { entry: join(destination, 'scripts', 'actual-runtime', 'actual-daily.ts'), apiPath };
}

async function runScenario(tree, root, scenario) {
  const dailyRoot = join(root, 'daily');
  await mkdir(dailyRoot, { recursive: true });
  const original = { id: 'purchase', account: 'card', date: '2024-11-01', amount: -140000, payee: 'whoosh', category: 'transport', imported_id: 'bank:purchase', notes: 'Whoosh', is_parent: false, is_child: false, transfer_id: null, reconciled: false, schedule: null };
  const originalRecord = { type: 'expense', id: 'purchase', currency: 'CLP', account: 'card', date: original.date, amount: original.amount, category: 'transport', status: 'registered', verifiedAt: 'verified' };
  const state = { ...(scenario.lease ? { activeRun: { id: 'lease' } } : {}), cashflows: { 'bank:purchase': originalRecord } };
  const budget = {
    accounts: [{ id: 'card', closed: false, offbudget: false }],
    categories: [{ id: 'transport', hidden: false, is_income: false }],
    payees: [{ id: 'whoosh', name: 'Whoosh' }], transactions: [original],
    rules: [], schedules: [], balances: { card: -140000 },
  };
  const statePath = join(dailyRoot, 'state.json'), budgetPath = join(root, 'budget.json'), eventsPath = join(root, 'events.json');
  const candidatePath = join(root, 'candidate.json');
  await Promise.all([
    writeFile(statePath, JSON.stringify(state)), writeFile(budgetPath, JSON.stringify(budget)),
    writeFile(eventsPath, '[]'), writeFile(candidatePath, JSON.stringify(scenario.candidate)),
  ]);
  const results = [];
  for (const args of scenario.args) {
    const result = spawnSync(process.execPath, [tree.entry, ...args, '--file', candidatePath], {
      encoding: 'utf8', env: {
        ...process.env, ACTUAL_DAILY_DIR: dailyRoot, ACTUAL_OFFLINE_BUDGET: budgetPath,
        ACTUAL_OFFLINE_EVENTS: eventsPath, ACTUAL_OFFLINE_MODE: scenario.mode ?? '', ACTUAL_OFFLINE_API_PATH: tree.apiPath,
      },
    });
    results.push({ status: result.status, stdout: result.stdout, stderr: result.stderr });
  }
  const backups = await readTree(join(dailyRoot, 'backups'));
  const clientDirectories = (await readdir(dailyRoot)).filter(name => name.startsWith('client-')).length;
  return {
    results, dailyRoot, clientDirectories, state: JSON.parse(await readFile(statePath, 'utf8')),
    budget: JSON.parse(await readFile(budgetPath, 'utf8')), events: JSON.parse(await readFile(eventsPath, 'utf8')), backups,
  };
}

async function readTree(root) {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const result = {};
    for (const entry of entries) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) Object.assign(result, await readTree(path));
      else result[relative(root, path)] = await readFile(path, 'utf8');
    }
    return result;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

function normalize(value, dailyRoot) {
  if (Array.isArray(value)) return value.map(item => normalize(item, dailyRoot));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item, dailyRoot)]));
  if (typeof value !== 'string') return value;
  return value.replaceAll(dailyRoot, '<daily>').replace(/\/backups\/\d+-CLP/gu, '/backups/<backup>')
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/gu, '<timestamp>');
}

const offlineApiSource = `
import { readFile, writeFile } from 'node:fs/promises';
const load = async () => JSON.parse(await readFile(process.env.ACTUAL_OFFLINE_BUDGET, 'utf8'));
const save = async value => writeFile(process.env.ACTUAL_OFFLINE_BUDGET, JSON.stringify(value));
const event = async name => { const path=process.env.ACTUAL_OFFLINE_EVENTS; const list=JSON.parse(await readFile(path,'utf8')); list.push(name); await writeFile(path,JSON.stringify(list)); };
export async function init() { return {}; }
export async function downloadBudget() {}
export async function shutdown() { await event('shutdown'); }
export async function sync() { await event('sync'); }
export async function getAccounts() { return (await load()).accounts; }
export async function getTransactions(account, start, end) { const b=await load(); return b.transactions.filter(t=>t.account===account&&t.date>=start&&t.date<=end); }
export async function getAccountBalance(account) { return (await load()).balances[account]; }
export async function getCategories() { return (await load()).categories; }
export async function getPayees() { return (await load()).payees; }
export async function getRules() { return (await load()).rules; }
export async function getSchedules() { return (await load()).schedules; }
export async function exportBudget() {
 await event('backup'); const b=await load();
 if(process.env.ACTUAL_OFFLINE_MODE==='backup-drift'){b.categories.push({id:'adverse'});await save(b);}
 return Buffer.from('synthetic offline budget');
}
export async function addTransactions(account, rows) {
 await event('transaction'); const b=await load(); for(const row of rows){b.transactions.push({id:'created-refund',account,...row,is_parent:false,is_child:false,transfer_id:null,reconciled:false,schedule:null});b.balances[account]+=row.amount;}
 if(process.env.ACTUAL_OFFLINE_MODE==='readback-drift'){b.categories.push({id:'adverse'});}
 await save(b); if(process.env.ACTUAL_OFFLINE_MODE==='interrupt') throw Error('interrupted');
}
`;
