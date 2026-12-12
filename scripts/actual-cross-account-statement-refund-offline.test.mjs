import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const baselineRoot = process.env.CROSS_ACCOUNT_STATEMENT_REFUND_BASELINE_ROOT;
const candidateRoot = process.env.CROSS_ACCOUNT_STATEMENT_REFUND_CANDIDATE_ROOT;

if (baselineRoot && candidateRoot) {
  test('cross-account statement-refund CLI preserves streams, durable state, budget, events, backups and retry guards', async t => {
    const scratch = await mkdtemp(join(tmpdir(), 'actual-cross-account-refund-diff-'));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const roots = {
      baseline: await prepareTree(baselineRoot, join(scratch, 'baseline')),
      candidate: await prepareTree(candidateRoot, join(scratch, 'candidate')),
    };
    const original = { id: 'purchase', account: 'card', date: '2024-08-27', amount: -1239000, payee: 'merchant', category: 'personal', imported_id: 'gmail:purchase1', notes: 'original', is_parent: false, is_child: false, transfer_id: null, reconciled: false, schedule: null };
    const originalRecord = { transactionId: 'purchase', currency: 'CLP', account: 'card', date: original.date, amount: original.amount, payee: 'Merchant', category: 'personal', sourceIds: ['purchase1'], status: 'registered', verifiedAt: 'verified' };
    const candidate = { crossAccountStatementRefund: true, currency: 'CLP', original, originalRecord, purchaseSourceId: 'purchase1', destinationAccount: 'wallet', refundDate: '2024-09-07', refundAmount: 1239000, refundSource: 'bank:wallet:refund:123', statementId: 'statement123', merchantMessageId: 'refundmsg1', paymentReference: 'payment123', evidence: 'Merchant confirms refund of the same payment and the destination statement confirms the credit.' };
    const scenarios = [
      { name: 'preview', candidate, kind: 'preview' },
      { name: 'commit-retry', candidate, kind: 'commit-retry' },
      { name: 'wrong-plan', candidate, kind: 'wrong-plan' },
      { name: 'stale-plan', candidate, kind: 'stale-plan' },
      { name: 'input-rejection', candidate: { ...candidate, refundAmount: 1239001 }, kind: 'input-rejection' },
      { name: 'pre-write-readback-drift', candidate, kind: 'drift', mode: 'backup-drift' },
      { name: 'post-write-readback-drift', candidate, kind: 'drift', mode: 'readback-drift' },
      { name: 'interruption-pending-retry', candidate, kind: 'interruption', mode: 'interrupt' },
    ];
    for (const scenario of scenarios) {
      const before = await runScenario(roots.baseline, join(scratch, 'baseline', scenario.name), scenario, originalRecord);
      const after = await runScenario(roots.candidate, join(scratch, 'candidate', scenario.name), scenario, originalRecord);
      assert.deepEqual(after.results.map(result => normalize(result, after.dailyRoot)), before.results.map(result => normalize(result, before.dailyRoot)), `${scenario.name}: CLI status/stdout/stderr`);
      assert.deepEqual(normalize(after.state, after.dailyRoot), normalize(before.state, before.dailyRoot), `${scenario.name}: persisted audit and counters`);
      assert.deepEqual(normalize(after.budget, after.dailyRoot), normalize(before.budget, before.dailyRoot), `${scenario.name}: budget and balances`);
      assert.deepEqual(normalize(after.events, after.dailyRoot), normalize(before.events, before.dailyRoot), `${scenario.name}: API effects and ordering`);
      assert.deepEqual(normalize(after.backups, after.dailyRoot), normalize(before.backups, before.dailyRoot), `${scenario.name}: backups`);
      assert.equal(after.clientDirectories, before.clientDirectories, `${scenario.name}: client cleanup/interruption`);
      if (scenario.kind === 'preview') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'create');
        assert.deepEqual(after.events, ['shutdown']);
      } else if (scenario.kind === 'commit-retry') {
        assert.deepEqual(after.results.map(result => result.status), [0, 0, 0]);
        assert.deepEqual(after.results.slice(1).map(result => JSON.parse(result.stdout).action), ['create', 'existing']);
        assert.equal(after.state.crossAccountStatementRefunds[candidate.refundSource].status, 'registered');
        assert.equal(after.budget.transactions.length, 2);
        assertOrder(after.events, ['backup', 'sync', 'transaction', 'sync', 'shutdown']);
      } else if (scenario.kind === 'wrong-plan' || scenario.kind === 'stale-plan') {
        assert.deepEqual(after.results.map(result => result.status), [0, 1]);
        assert.match(after.results[1].stderr, /Preview hash missing or budget\/candidate changed/);
        assert.equal(after.state.crossAccountStatementRefunds, undefined);
        assert.equal(after.budget.transactions.length, 1);
      } else if (scenario.kind === 'input-rejection') {
        assert.equal(after.results[0].status, 1);
        assert.match(after.results[0].stderr, /Invalid refund amount/);
        assert.equal(after.state.crossAccountStatementRefunds, undefined);
        assert.equal(after.budget.transactions.length, 1);
        assert.deepEqual(after.events, ['shutdown']);
      } else if (scenario.kind === 'drift' && scenario.mode === 'backup-drift') {
        assert.deepEqual(after.results.map(result => result.status), [0, 1]);
        assert.match(after.results[1].stderr, /Budget changed before refund/);
        assert.equal(after.state.crossAccountStatementRefunds, undefined);
        assert(!after.events.includes('transaction'));
      } else if (scenario.kind === 'drift') {
        assert.deepEqual(after.results.map(result => result.status), [0, 1]);
        assert.match(after.results[1].stderr, /Unrelated categories changed/);
        assert.equal(after.state.crossAccountStatementRefunds[candidate.refundSource].status, 'pending');
        assert(after.events.includes('transaction'));
      } else {
        assert.deepEqual(after.results.map(result => result.status), [0, 1, 1]);
        assert.match(after.results[1].stderr, /interrupted/);
        assert.match(after.results[2].stderr, /Pending refund requires investigation/);
        assert.equal(after.state.crossAccountStatementRefunds[candidate.refundSource].status, 'pending');
        assert.equal(after.events.filter(event => event === 'transaction').length, 1);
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
  const apiPath = join(destination, 'scripts', 'offline-cross-account-refund-api.mjs');
  await writeFile(apiPath, offlineApiSource);
  return { entry: join(destination, 'scripts', 'actual-runtime', 'actual-daily.ts'), apiPath };
}

async function runScenario(tree, root, scenario, originalRecord) {
  const dailyRoot = join(root, 'daily');
  await mkdir(dailyRoot, { recursive: true });
  const original = structuredClone(scenario.candidate.original);
  const state = { ...(scenario.kind !== 'preview' && scenario.kind !== 'input-rejection' ? { activeRun: { id: 'lease' } } : {}), records: { [scenario.candidate.purchaseSourceId]: structuredClone(originalRecord) } };
  const budget = { accounts: [{ id: 'card', closed: false, offbudget: false }, { id: 'wallet', closed: false, offbudget: false }], categories: [{ id: 'personal', hidden: false, is_income: false }], payees: [{ id: 'merchant', name: 'Merchant' }], transactions: [original], rules: [], schedules: [], balances: { card: -1239000, wallet: 0 } };
  const statePath = join(dailyRoot, 'state.json'), budgetPath = join(root, 'budget.json'), eventsPath = join(root, 'events.json'), candidatePath = join(root, 'candidate.json');
  await Promise.all([writeFile(statePath, JSON.stringify(state)), writeFile(budgetPath, JSON.stringify(budget)), writeFile(eventsPath, '[]'), writeFile(candidatePath, JSON.stringify(scenario.candidate))]);
  const results = [];
  const invoke = (command, value = scenario.candidate, expectedPlan, mode = '') => runCli(tree, command, value, candidatePath, dailyRoot, budgetPath, eventsPath, mode, expectedPlan, results);
  if (scenario.kind === 'preview' || scenario.kind === 'input-rejection') {
    await invoke('plan', scenario.candidate);
  } else if (scenario.kind === 'wrong-plan') {
    const preview = await invoke('plan'); await invoke('apply', scenario.candidate, 'wrong-preview-hash');
  } else if (scenario.kind === 'stale-plan') {
    const preview = await invoke('plan');
    await invoke('apply', { ...scenario.candidate, evidence: scenario.candidate.evidence + ' Updated after preview.' }, preview.planHash);
  } else if (scenario.kind === 'commit-retry') {
    const preview = await invoke('plan'); await invoke('apply', scenario.candidate, preview.planHash); await invoke('apply', scenario.candidate, preview.planHash);
  } else if (scenario.kind === 'interruption') {
    const preview = await invoke('plan'); await invoke('apply', scenario.candidate, preview.planHash, scenario.mode); await invoke('apply', scenario.candidate, preview.planHash, scenario.mode);
  } else {
    const preview = await invoke('plan'); await invoke('apply', scenario.candidate, preview.planHash, scenario.mode);
  }
  const backups = await readTree(join(dailyRoot, 'backups'));
  const clientDirectories = (await readdir(dailyRoot)).filter(name => name.startsWith('client-')).length;
  return { results, dailyRoot, clientDirectories, state: JSON.parse(await readFile(statePath, 'utf8')), budget: JSON.parse(await readFile(budgetPath, 'utf8')), events: JSON.parse(await readFile(eventsPath, 'utf8')), backups };
}

async function runCli(tree, command, candidate, candidatePath, dailyRoot, budgetPath, eventsPath, mode, expectedPlan, results) {
  await writeFile(candidatePath, JSON.stringify(candidate));
  const args = command === 'plan' ? ['plan', '--file', candidatePath] : ['apply', '--run-id', 'lease', '--commit', '--file', candidatePath, '--expected-plan', expectedPlan ?? ''];
  const result = spawnSync(process.execPath, [tree.entry, ...args], { encoding: 'utf8', env: {
    ...process.env, ACTUAL_DAILY_DIR: dailyRoot, ACTUAL_OFFLINE_BUDGET: budgetPath, ACTUAL_OFFLINE_EVENTS: eventsPath,
    ACTUAL_OFFLINE_MODE: mode, ACTUAL_OFFLINE_API_PATH: tree.apiPath,
  } });
  const observed = { status: result.status, stdout: result.stdout, stderr: result.stderr };
  results.push(observed);
  let planHash;
  if (command === 'plan' && result.status === 0) planHash = JSON.parse(result.stdout).planHash;
  return { ...observed, planHash };
}

async function readTree(root) {
  try {
    const entries = await readdir(root, { withFileTypes: true }), result = {};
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
export async function exportBudget() { await event('backup'); const b=await load(); if(process.env.ACTUAL_OFFLINE_MODE==='backup-drift'){b.categories.push({id:'adverse'});await save(b);} return Buffer.from('synthetic offline budget'); }
export async function addTransactions(account, rows) {
 await event('transaction'); const b=await load(); for(const row of rows){b.transactions.push({id:'created-refund',account,...row,is_parent:false,is_child:false,transfer_id:null,reconciled:false,schedule:null});b.balances[account]+=row.amount;}
 if(process.env.ACTUAL_OFFLINE_MODE==='readback-drift'){b.categories.push({id:'adverse'});} await save(b); if(process.env.ACTUAL_OFFLINE_MODE==='interrupt') throw Error('interrupted');
}
`;
