import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const baselineRoot = process.env.CASHFLOW_BASELINE_ROOT;
const candidateRoot = process.env.CASHFLOW_CANDIDATE_ROOT;

if (baselineRoot && candidateRoot) {
  test('offline cashflow CLI preserves streams and state/write/audit effects against an isolated baseline', async t => {
    const scratch = await mkdtemp(join(tmpdir(), 'actual-cashflow-cli-diff-'));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const roots = {
      baseline: await prepareTree(baselineRoot, join(scratch, 'baseline')),
      candidate: await prepareTree(candidateRoot, join(scratch, 'candidate')),
    };
    const candidate = {
      cashflow: true, type: 'expense', currency: 'CLP', account: 'account', date: '2026-09-01', amount: -1200,
      sourceId: 'bank:offline-cashflow', sourceIds: [], driveFileIds: ['statement123'], evidence: 'Verified statement row',
      notes: 'Offline purchase', category: 'expense', payeeName: 'Offline merchant',
    };
    const cases = [
      { name: 'preview', args: [['plan']], candidate },
      { name: 'commit-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']], candidate, lease: true },
      { name: 'rejection', args: [['plan']], candidate: { ...candidate, amount: 1200 } },
      { name: 'candidate-precedence', args: [['plan']], candidate: { ...candidate, type: '', unexpected: true } },
      { name: 'source-identity', args: [['plan']], candidate: { ...candidate, sourceIds: ['abc', 'abc'] } },
      { name: 'reserved-source', args: [['plan']], candidate, state: { marketplaceSaleTransfers: { sale: { status: 'pending', candidate: { settlementSource: candidate.sourceId } } } } },
      { name: 'unavailable-account', args: [['plan']], candidate: { ...candidate, account: 'closed-account' } },
      { name: 'normalized-payee', args: [['plan']], candidate, payees: [{ id: 'normalized', name: 'ＯＦＦＬＩＮＥ　ＭＥＲＣＨＡＮＴ' }] },
      { name: 'backup-order-drift', args: [['apply', '--run-id', 'lease', '--commit']], candidate, lease: true, mode: 'backup-drift' },
      { name: 'readback-drift', args: [['apply', '--run-id', 'lease', '--commit']], candidate, lease: true, mode: 'readback-drift' },
    ];
    for (const scenario of cases) {
      const before = await runScenario(roots.baseline, join(scratch, 'baseline', scenario.name), scenario);
      const after = await runScenario(roots.candidate, join(scratch, 'candidate', scenario.name), scenario);
      assert.deepEqual(after.results.map(result => normalize(result, after.dailyRoot)),
        before.results.map(result => normalize(result, before.dailyRoot)), `${scenario.name}: CLI status/stdout/stderr`);
      assert.deepEqual(normalize(after.state, after.dailyRoot), normalize(before.state, before.dailyRoot), `${scenario.name}: audit state`);
      assert.deepEqual(normalize(after.budget, after.dailyRoot), normalize(before.budget, before.dailyRoot), `${scenario.name}: budget state`);
      assert.deepEqual(normalize(after.events, after.dailyRoot), normalize(before.events, before.dailyRoot), `${scenario.name}: API writes and ordering`);
      assert.deepEqual(normalize(after.backups, after.dailyRoot), normalize(before.backups, before.dailyRoot), `${scenario.name}: backup artifacts`);
      assert.equal(after.clientDirectories, before.clientDirectories, `${scenario.name}: temporary client cleanup`);
      if (scenario.name === 'preview') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'create');
        assert.deepEqual(after.events, ['shutdown']);
      } else if (scenario.name === 'commit-retry') {
        assert.deepEqual(after.results.map(result => result.status), [0, 0]);
        assert.deepEqual(after.results.map(result => JSON.parse(result.stdout).action), ['create', 'existing']);
        assert.equal(after.budget.transactions.length, 1);
        assert.equal(after.state.cashflows[candidate.sourceId].status, 'registered');
        assert(after.events.indexOf('backup') < after.events.indexOf('payee'));
        assert(after.events.indexOf('payee') < after.events.indexOf('transaction'));
      } else if (scenario.name === 'rejection') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(after.budget.transactions.length, 0);
        assert.equal(after.state.cashflows, undefined);
      } else if (scenario.name === 'candidate-precedence') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(JSON.parse(after.results[0].stdout).reason, 'Mixed or unknown fields');
        assert.equal(after.budget.transactions.length, 0);
        assert.equal(after.state.cashflows, undefined);
      } else if (scenario.name === 'source-identity') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(JSON.parse(after.results[0].stdout).reason, 'Invalid identity or source');
        assert.equal(after.budget.transactions.length, 0);
        assert.equal(after.state.cashflows, undefined);
      } else if (scenario.name === 'reserved-source') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(JSON.parse(after.results[0].stdout).reason, 'Source reserved by marketplace sale transfer');
        assert.equal(after.budget.transactions.length, 0);
        assert(after.state.marketplaceSaleTransfers.sale);
      } else if (scenario.name === 'unavailable-account') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(JSON.parse(after.results[0].stdout).reason, 'Origin account unavailable');
        assert.equal(after.budget.transactions.length, 0);
      } else if (scenario.name === 'normalized-payee') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(JSON.parse(after.results[0].stdout).reason, 'Ambiguous payee name');
        assert.equal(after.budget.transactions.length, 0);
      } else if (scenario.name === 'backup-order-drift') {
        assert.equal(after.results[0].status, 1);
        assert.match(after.results[0].stderr, /Budget changed before cashflow/);
        assert(after.events.includes('backup'));
        assert(!after.events.includes('payee') && !after.events.includes('transaction'));
        assert.equal(after.state.cashflows, undefined);
      } else {
        assert.equal(after.results[0].status, 1);
        assert.match(after.results[0].stderr, /Unrelated categories changed/);
        assert(after.events.includes('transaction'));
        assert.equal(after.state.cashflows, undefined);
      }
    }
  });
}

async function prepareTree(sourceRoot, destination) {
  await mkdir(destination, { recursive: true });
  await cp(join(sourceRoot, 'scripts'), join(destination, 'scripts'), {
    recursive: true,
    filter: path => !path.split('/').includes('node_modules'),
  });
  const operationsPath = join(destination, 'scripts', 'actual-daily-operations.mjs');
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
  const apiPath = join(destination, 'scripts', 'offline-cashflow-api.mjs');
  await writeFile(apiPath, offlineApiSource);
  return { entry: join(destination, 'scripts', 'actual-runtime', 'actual-daily.ts'), apiPath };
}

async function runScenario(tree, root, scenario) {
  const dailyRoot = join(root, 'daily');
  await mkdir(dailyRoot, { recursive: true });
  const state = { ...scenario.state, ...(scenario.lease ? { activeRun: { id: 'lease' } } : {}) };
  const budget = {
    accounts: [{ id: 'account', closed: false, offbudget: false }],
    categories: [{ id: 'expense', is_income: false, hidden: false }], payees: scenario.payees ?? [], transactions: [],
    rules: [], schedules: [], balances: { account: 0 },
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
export async function createPayee({name}) { await event('payee'); const b=await load(); b.payees.push({id:'created-payee',name}); await save(b); return 'created-payee'; }
export async function addTransactions(account, rows) {
 await event('transaction'); const b=await load(); for(const row of rows){b.transactions.push({id:'created-transaction',account,...row});b.balances[account]+=row.amount;}
 if(process.env.ACTUAL_OFFLINE_MODE==='readback-drift'){b.categories.push({id:'adverse'});}
 await save(b);
}
`;
