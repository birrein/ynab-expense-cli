import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const entry = fileURLToPath(new URL('./actual-runtime/actual-daily.ts', import.meta.url));
const sdkURL = new URL('./actual-runtime/node_modules/@actual-app/api/dist/index.js', import.meta.url).href;
const legacyURL = new URL('./actual-debt-reminders.mjs', import.meta.url).href;
const p = {
  debtReminderSeries: true, currency: 'CLP', account: 'a', payeeName: 'Bank', description: 'Synthetic debt',
  seriesKey: 'synthetic-debt', sourceId: 'abcdef', evidence: 'Synthetic contract verified',
  items: [{ number: 1, total: 2, date: '2099-11-19', amount: -1200 }, { number: 2, total: 2, date: '2099-12-19', amount: -1300 }],
};
const names = [
  'Synthetic debt; cuota 1/2; capital/interés por conciliar; series=synthetic-debt; fuente Gmail abcdef',
  'Synthetic debt; cuota 2/2; capital/interés por conciliar; series=synthetic-debt; fuente Gmail abcdef',
];
const initialBudget = () => ({
  accounts: [{ id: 'a', closed: false, offbudget: false }], transactions: [{ id: 'old-t', account: 'a', date: '2026-01-01', amount: -40 }],
  categories: [{ id: 'old-c' }], payees: [{ id: 'p', name: 'Bank' }], balances: { a: 700 },
  rules: [{ id: 'old-r', actions: [] }], schedules: [{ id: 'old-s', name: 'Unrelated schedule' }],
});
const session = ['security', 'init', 'download'];
async function fixture(t, candidate = p, budget = initialBudget()) {
  const root = await mkdtemp(join(tmpdir(), 'actual-reminders-offline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = Object.fromEntries(['state', 'budget', 'events', 'candidate', 'sdk', 'preload'].map(name => [name, join(root, `${name}.${['sdk', 'preload'].includes(name) ? 'mjs' : 'json'}`)]));
  const state = { untouched: 'preserved', activeRun: { id: 'lease' } };
  await Promise.all([
    writeFile(paths.state, JSON.stringify(state)), writeFile(paths.budget, JSON.stringify(budget)),
    writeFile(paths.events, '[]'), writeFile(paths.candidate, JSON.stringify(candidate)),
    writeFile(paths.sdk, sdkSource), writeFile(paths.preload, preloadSource),
  ]);
  const load = async name => JSON.parse(await readFile(paths[name], 'utf8'));
  const run = (...args) => {
    const result = spawnSync(process.execPath, ['--import', paths.preload, entry, ...args, '--file', paths.candidate], {
      encoding: 'utf8', timeout: 5000,
      env: { PATH: dirname(process.execPath), ACTUAL_DAILY_DIR: root, REMINDER_BUDGET: paths.budget,
        REMINDER_EVENTS: paths.events, REMINDER_SDK_URL: sdkURL, REMINDER_STUB_URL: pathToFileURL(paths.sdk).href,
        REMINDER_LEGACY_URL: legacyURL },
    });
    assert.equal(result.error, undefined); assert.equal(result.signal, null);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  return { root, paths, state, budget, load, run };
}
const success = (result, expected) => assert.deepEqual(result, { status: 0, stdout: JSON.stringify(expected, null, 2) + '\n', stderr: '' });
const assertFinancial = (budget, before) => {
  for (const key of ['accounts', 'transactions', 'categories', 'payees', 'balances']) assert.deepEqual(budget[key], before[key], key);
  assert.deepEqual(budget.rules[0], before.rules[0]); assert.deepEqual(budget.schedules[0], before.schedules[0]);
};

test('the retired debt reminder compatibility module is absent', async () => {
  await assert.rejects(stat(new URL(legacyURL)), { code: 'ENOENT' });
});

test('persisted reminder DAILY plan/apply/retry is nonposting, audited and independent of legacy module', async t => {
  const f = await fixture(t);
  success(f.run('plan'), { action: 'create', scheduleNames: names, payeeId: 'p', candidate: p });
  assert.deepEqual(await f.load('budget'), f.budget); assert.deepEqual(await f.load('state'), f.state);
  assert.deepEqual(await f.load('events'), [...session, 'shutdown']);
  const applied = f.run('apply', '--run-id', 'lease', '--commit');
  assert.equal(applied.status, 0, applied.stderr); assert.equal(applied.stderr, '');
  const result = JSON.parse(applied.stdout);
  success(applied, { action: 'create', scheduleNames: names, payeeId: 'p', scheduleIds: ['s1', 's2'], verified: true, backup: result.backup, status: 'review' });
  assert(result.backup.startsWith(f.root + '/backups/'));
  const budget = await f.load('budget'), ledger = await f.load('state');
  assertFinancial(budget, f.budget); assert.equal(budget.schedules.length, 3); assert.equal(budget.rules.length, 3);
  assert.deepEqual(budget.schedules.slice(1), p.items.map((item, ix) => ({ name: names[ix], posts_transaction: false,
    payee: 'p', account: 'a', amount: item.amount, amountOp: 'is', date: item.date, id: `s${ix + 1}`, rule: `r${ix + 1}` })));
  const audit = ledger.debtReminderSeries[p.seriesKey];
  assert.deepEqual(audit, { scheduleIds: ['s1', 's2'], sourceId: p.sourceId, status: 'review', evidence: p.evidence, verifiedAt: audit.verifiedAt, backup: result.backup });
  assert(Number.isFinite(Date.parse(audit.verifiedAt))); assert.equal(ledger.untouched, 'preserved'); assert.deepEqual(ledger.activeRun, f.state.activeRun);
  assert.deepEqual(JSON.parse(await readFile(join(result.backup, 'before.json'), 'utf8')), f.budget);
  assert.deepEqual(JSON.parse(await readFile(join(result.backup, 'debt-reminders.json'), 'utf8')), { candidate: p });
  assert.deepEqual(JSON.parse(await readFile(join(result.backup, 'after.json'), 'utf8')), budget);
  assert.equal(await readFile(join(result.backup, 'budget.zip'), 'utf8'), 'synthetic reminder backup');
  success(f.run('apply', '--run-id', 'lease', '--commit'), { action: 'existing', scheduleNames: names, scheduleIds: ['s1', 's2'], payeeId: 'p', verified: true, backup: result.backup, status: 'review' });
  assert.deepEqual(await f.load('budget'), budget);
  const retryAudit = (await f.load('state')).debtReminderSeries[p.seriesKey];
  assert.deepEqual({ ...retryAudit, verifiedAt: audit.verifiedAt }, audit); assert(Number.isFinite(Date.parse(retryAudit.verifiedAt)));
  assert.deepEqual(await f.load('events'), [...session, 'shutdown', ...session, 'backup', 'sync', 'schedule', 'schedule', 'sync', 'shutdown', ...session, 'shutdown', ...session, 'shutdown', ...session, 'shutdown']);
  assert.equal((await readdir(join(f.root, 'backups'))).length, 1);
  assert.equal((await readdir(f.root)).filter(name => name.startsWith('client-')).length, 0);
});

test('persisted reminder DAILY rejection and partial-series review leave financial data and audit unchanged', async t => {
  const f = await fixture(t, { ...p, currency: 'NO' });
  assert.deepEqual(f.run('apply', '--run-id', 'lease', '--commit'), { status: 1, stdout: '', stderr: 'Unsupported currency\n' });
  assert.deepEqual(await f.load('events'), []); assert.deepEqual(await f.load('budget'), f.budget); assert.deepEqual(await f.load('state'), f.state);
  const partial = initialBudget(); partial.schedules.push({ id: 'partial', name: names[0] });
  const review = await fixture(t, p, partial);
  success(review.run('apply', '--run-id', 'lease', '--commit'), { action: 'review', reason: 'Partial or conflicting debt reminder series', candidate: p });
  assert.deepEqual(await review.load('budget'), partial); assert.deepEqual(await review.load('state'), review.state);
  assert.deepEqual(await review.load('events'), [...session, 'shutdown']);
  assert.equal((await readdir(review.root)).includes('backups'), false);
  assert.equal((await readdir(review.root)).filter(name => name.startsWith('client-')).length, 0);
});

// Installed before CLI imports: intercept only the synthetic SDK/security lookup, deny all other process/network access.
const preloadSource = `
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import net from 'node:net'; import tls from 'node:tls'; import http from 'node:http'; import https from 'node:https'; import dns from 'node:dns';
import assert from 'node:assert/strict'; import { readFileSync, writeFileSync } from 'node:fs';
const deny = () => { throw new Error('Offline reminder harness denied process/network access'); };
for (const key of ['exec', 'execSync', 'execFile', 'spawn', 'spawnSync', 'fork']) childProcess[key] = deny;
childProcess.execFileSync = (file, args, options) => {
 assert.equal(file, '/usr/bin/security');
 assert.deepEqual(args, ['find-generic-password', '-a', 'actual-server', '-s', 'actual-budget-session-token', '-w']);
 assert.deepEqual(options, {encoding:'utf8',stdio:['ignore','pipe','pipe']});
 const path = process.env.REMINDER_EVENTS, events = JSON.parse(readFileSync(path, 'utf8')); events.push('security'); writeFileSync(path, JSON.stringify(events));
 return 'synthetic-offline-token';
};
net.connect = net.createConnection = net.Socket.prototype.connect = tls.connect = http.request = http.get = https.request = https.get = dns.lookup = deny;
globalThis.fetch = deny; syncBuiltinESMExports();
registerHooks({resolve(specifier, context, nextResolve) {
 if (specifier === process.env.REMINDER_SDK_URL) return {url:process.env.REMINDER_STUB_URL,shortCircuit:true};
 const result = nextResolve(specifier, context);
 if (result.url === process.env.REMINDER_LEGACY_URL) throw new Error('Legacy reminder dependency forbidden');
 return result;
}});
`;
const sdkSource = `
import { readFile, writeFile } from 'node:fs/promises';
const load = async () => JSON.parse(await readFile(process.env.REMINDER_BUDGET, 'utf8'));
const save = async b => writeFile(process.env.REMINDER_BUDGET, JSON.stringify(b));
const event = async name => {const path=process.env.REMINDER_EVENTS,events=JSON.parse(await readFile(path,'utf8'));events.push(name);await writeFile(path,JSON.stringify(events));};
export async function init(options) {if(options.sessionToken!=='synthetic-offline-token')throw new Error('Expected synthetic security interception');await event('init');return {};}
export async function downloadBudget() {await event('download');}
export async function shutdown() {await event('shutdown');}
export async function sync() {await event('sync');}
export async function getAccounts() {return (await load()).accounts;}
export async function getTransactions(account,start,end) {return (await load()).transactions.filter(t=>t.account===account&&t.date>=start&&t.date<=end);}
export async function getAccountBalance(account) {return (await load()).balances[account];}
export async function getCategories() {return (await load()).categories;}
export async function getPayees() {return (await load()).payees;}
export async function getRules() {return (await load()).rules;}
export async function getSchedules() {return (await load()).schedules;}
export async function exportBudget() {await event('backup');return Buffer.from('synthetic reminder backup');}
export async function createSchedule(input) {
 await event('schedule');const b=await load(),number=b.schedules.length,id='s'+number,rule='r'+number;
 b.schedules.push({...input,id,rule});b.rules.push({id:rule,conditions:[{field:'account',value:input.account},{field:'payee',value:input.payee},{field:'amount',value:input.amount},{field:'date',value:input.date}],actions:[{op:'link-schedule',value:id}]});
 await save(b);return id;
}
`;
