import test from 'node:test';
import assert from 'node:assert/strict';
import { createDebtReminders } from './debt-reminder-operations.ts';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import type { DebtReminderCandidate, DebtReminderSnapshot } from '../domain/debt-reminder-policy.ts';

type Snapshot = DebtReminderSnapshot & {
  transactions: Array<{ id: string; amount: number }>;
  categories: Array<{ id: string }>;
  balances: Record<string, number>;
};
type Audit = { scheduleIds: string[]; sourceId: string; status: 'review'; evidence: string; verifiedAt: string; backup: string | null };
type Ledger = { untouched: string; debtReminderSeries?: Record<string, Audit> };
type ScheduleInput = { name: string; posts_transaction: false; payee: string; account: string; amount: number; amountOp: 'is'; date: string };
const candidate = (): DebtReminderCandidate => ({
  debtReminderSeries: true, currency: 'CLP', account: 'a', payeeName: 'Bank', description: 'Synthetic debt',
  seriesKey: 'synthetic-debt', sourceId: 'abcdef', evidence: 'Synthetic contract verified',
  items: [{ number: 1, total: 2, date: '2099-11-19', amount: -1200 }, { number: 2, total: 2, date: '2099-12-19', amount: -1300 }],
});
const names = [
  'Synthetic debt; cuota 1/2; capital/interés por conciliar; series=synthetic-debt; fuente Gmail abcdef',
  'Synthetic debt; cuota 2/2; capital/interés por conciliar; series=synthetic-debt; fuente Gmail abcdef',
];
function fixture(mode = '') {
  const p = candidate(), events: string[] = [], inputs: ScheduleInput[] = [], artifacts: Array<[string, unknown]> = [];
  const stored: Snapshot = { accounts: [{ id: 'a' }], payees: [{ id: 'p', name: 'Bank' }],
    transactions: [{ id: 'old-t', amount: -40 }], categories: [{ id: 'old-c' }], balances: { a: 700 },
    rules: [{ id: 'old-r', actions: [] }], schedules: [{ id: 'old-s', name: 'Unrelated schedule' }] };
  const original = structuredClone(stored), ledger: Ledger = { untouched: 'preserved' };
  let connects = 0, snapshots = 0, leases = 0, saves = 0;
  const api = {
    async sync() { assert.equal(this, api); events.push('sync'); },
    async shutdown() { assert.equal(this, api); events.push('shutdown'); },
    async createSchedule(input: ScheduleInput) {
      assert.equal(this, api); events.push('create'); inputs.push(input);
      const id = `s${inputs.length}`, rule = `r${inputs.length}`;
      stored.schedules.push({ ...input, id, rule });
      stored.rules.push({ id: rule, actions: [{ op: 'link-schedule', value: id }] });
      return id;
    },
  };
  const d = {
    today() { assert.equal(this, d); events.push('today'); return '2099-01-01'; },
    async readState() { assert.equal(this, d); events.push('readState'); return ledger; },
    async requireRun() {
      assert.equal(this, d); events.push('requireRun'); leases++;
      if (mode === 'lease' && leases === 2) throw new Error('Synthetic lease expired');
      return ledger;
    },
    async connect(syncId: string) {
      assert.equal(this, d); events.push('connect'); assert.equal(syncId, BUDGETS.CLP.syncId); connects++;
      return { api };
    },
    async snapshot(actual: typeof api) {
      assert.equal(this, d); assert.equal(actual, api); events.push('snapshot'); snapshots++;
      const snap = structuredClone(stored);
      if (mode === 'drift' && snapshots === 2) snap.categories.push({ id: 'external' });
      if (mode === 'readback' && snapshots === 3) snap.schedules = original.schedules;
      return snap;
    },
    async backup(actual: typeof api, currency: string, before: Snapshot) {
      assert.equal(this, d); assert.equal(actual, api); assert.equal(currency, 'CLP'); assert.deepEqual(before, original);
      events.push('backup'); return '/synthetic/backup';
    },
    async json(path: string, value: unknown) { assert.equal(this, d); events.push('json'); artifacts.push([path, value]); },
    async save(value: Ledger) { assert.equal(this, d); assert.equal(value, ledger); events.push('save'); saves++; },
  };
  return { p, d, api, events, inputs, artifacts, stored, original, ledger, counts: () => ({ connects, snapshots, leases, saves }) };
}
const createOrder = ['requireRun', 'connect', 'snapshot', 'today', 'today', 'backup', 'json', 'sync', 'snapshot', 'requireRun',
  'create', 'create', 'sync', 'shutdown', 'connect', 'snapshot', 'requireRun', 'json', 'save', 'shutdown'];

test('preview and review retain candidate identity, do not write, and shut down', async () => {
  for (const review of [false, true]) {
    const f = fixture();
    if (review) f.stored.schedules.push({ id: 'partial', name: names[0] });
    const before = structuredClone(f.stored);
    const r = await createDebtReminders(f.p, review, f.d);
    assert.deepEqual(r, review ? { action: 'review', reason: 'Partial or conflicting debt reminder series', candidate: f.p }
      : { action: 'create', scheduleNames: names, payeeId: 'p', candidate: f.p });
    assert.equal(r.candidate, f.p);
    assert.deepEqual(f.events, [review ? 'requireRun' : 'readState', 'connect', 'snapshot', 'shutdown']);
    assert.deepEqual(f.stored, before); assert.deepEqual(f.ledger, { untouched: 'preserved' });
    assert.deepEqual(f.inputs, []); assert.deepEqual(f.artifacts, []); assert.equal(f.counts().saves, 0);
  }
});

test('creates sequential nonposting schedules, preserves all existing financial data, and refreshes retry audit', async () => {
  const f = fixture();
  const r = await createDebtReminders(f.p, true, f.d);
  assert.deepEqual(r, { action: 'create', scheduleNames: names, payeeId: 'p', scheduleIds: ['s1', 's2'], verified: true, backup: '/synthetic/backup', status: 'review' });
  assert.deepEqual(f.events, createOrder);
  assert.deepEqual(f.inputs, f.p.items.map((item, ix) => ({ name: names[ix], posts_transaction: false, payee: 'p', account: 'a', amount: item.amount, amountOp: 'is', date: item.date })));
  assert.deepEqual(f.inputs.map(Object.keys), [0, 1].map(() => ['name', 'posts_transaction', 'payee', 'account', 'amount', 'amountOp', 'date']));
  for (const k of ['accounts', 'transactions', 'categories', 'payees', 'balances'] as const) assert.deepEqual(f.stored[k], f.original[k]);
  assert.deepEqual(f.stored.rules[0], f.original.rules[0]); assert.deepEqual(f.stored.schedules[0], f.original.schedules[0]);
  assert.equal(f.stored.rules.length, 3); assert.equal(f.stored.schedules.length, 3);
  assert.equal(f.artifacts[0]![0], '/synthetic/backup/debt-reminders.json');
  assert.equal((f.artifacts[0]![1] as { candidate: DebtReminderCandidate }).candidate, f.p);
  assert.deepEqual(f.artifacts[1], ['/synthetic/backup/after.json', f.stored]);
  const audit = f.ledger.debtReminderSeries![f.p.seriesKey]!;
  assert.deepEqual(audit, { scheduleIds: ['s1', 's2'], sourceId: 'abcdef', status: 'review', evidence: f.p.evidence, verifiedAt: audit.verifiedAt, backup: '/synthetic/backup' });
  assert(Number.isFinite(Date.parse(audit.verifiedAt)));
  audit.verifiedAt = '2000-01-01T00:00:00.000Z';
  const stored = structuredClone(f.stored); f.events.length = 0;
  const retry = await createDebtReminders(f.p, true, f.d);
  assert.deepEqual(retry, { action: 'existing', scheduleNames: names, scheduleIds: ['s1', 's2'], payeeId: 'p', verified: true, backup: '/synthetic/backup', status: 'review' });
  assert.deepEqual(f.events, ['requireRun', 'connect', 'snapshot', 'shutdown', 'connect', 'snapshot', 'requireRun', 'save', 'shutdown']);
  assert.deepEqual(f.stored, stored); assert.equal(f.inputs.length, 2); assert.equal(f.artifacts.length, 2);
  assert.equal(f.counts().saves, 2); assert.notEqual(f.ledger.debtReminderSeries![f.p.seriesKey], audit);
  assert.notEqual(f.ledger.debtReminderSeries![f.p.seriesKey]!.verifiedAt, audit.verifiedAt);
});

test('currency, future date, lease and budget drift preserve their ordered partial effects', async () => {
  for (const mode of ['currency', 'future', 'lease', 'drift']) {
    const f = fixture(mode);
    if (mode === 'currency') f.p.currency = 'NO';
    if (mode === 'future') f.p.items[1]!.date = '2099-01-01';
    const message = { currency: 'Unsupported currency', future: 'Only future reminders may be created', lease: 'Synthetic lease expired', drift: 'Budget changed before reminders' }[mode]!;
    const diagnostic = mode === 'drift' ? "Budget changed before reminders\n+ actual - expected\n... Skipped lines\n\n  {\n    accounts: [\n      {\n        id: 'a'\n      }\n...\n      },\n+     {\n+       id: 'external'\n+     }\n    ],\n    payees: [\n      {\n        id: 'p',\n        name: 'Bank'\n" : message;
    await assert.rejects(createDebtReminders(f.p, true, f.d), { message: diagnostic });
    const end = mode === 'future' ? 5 : mode === 'lease' ? 10 : 9;
    assert.deepEqual(f.events, mode === 'currency' ? [] : [...createOrder.slice(0, end), 'shutdown']);
    assert.deepEqual(f.stored, f.original); assert.deepEqual(f.ledger, { untouched: 'preserved' });
    assert.deepEqual(f.inputs, []); assert.equal(f.counts().saves, 0);
    assert.equal(f.artifacts.length, ['lease', 'drift'].includes(mode) ? 1 : 0);
  }
});

test('readback mismatch stops before after artifact or audit but retains created schedules', async () => {
  const f = fixture('readback');
  await assert.rejects(createDebtReminders(f.p, true, f.d), { message: "Reminder readback mismatch\n+ actual - expected\n\n+ 'create'\n- 'existing'\n" });
  assert.deepEqual(f.events, [...createOrder.slice(0, 17), 'shutdown']);
  assert.equal(f.inputs.length, 2); assert.equal(f.artifacts.length, 1); assert.equal(f.counts().saves, 0);
  assert.deepEqual(f.ledger, { untouched: 'preserved' });
  for (const k of ['accounts', 'transactions', 'categories', 'payees', 'balances'] as const) assert.deepEqual(f.stored[k], f.original[k]);
});

test('existing schedules without prior audit acquire a nullable-backup review audit', async () => {
  const f = fixture(); await createDebtReminders(f.p, true, f.d);
  delete f.ledger.debtReminderSeries; f.events.length = 0;
  const r = await createDebtReminders(f.p, true, f.d);
  assert.equal(r.action, 'existing'); assert.equal(r.backup, null); assert.equal(r.verified, true);
  assert.equal(f.ledger.debtReminderSeries![f.p.seriesKey]!.backup, null);
  assert.deepEqual(f.events, ['requireRun', 'connect', 'snapshot', 'shutdown', 'connect', 'snapshot', 'requireRun', 'save', 'shutdown']);
  assert.equal(f.inputs.length, 2); assert.equal(f.artifacts.length, 2);
});

test('direct adapter identity, arity three and two live budget reads retain order', async () => {
  const adapter = await import('../adapters/debt-reminder-adapter.ts');
  assert.equal(adapter.createDebtReminders, createDebtReminders);
  assert.equal(createDebtReminders.length, 3);
  const f = fixture(), ids: string[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(BUDGETS.CLP, 'syncId')!;
  let reads = 0;
  Object.defineProperty(BUDGETS.CLP, 'syncId', { configurable: true, get() { f.events.push('syncId'); return `live-${++reads}`; } });
  f.d.connect = async function (id: string) { assert.equal(this, f.d); f.events.push('connect'); ids.push(id); return { api: f.api }; };
  try {
    await createDebtReminders(f.p, true, f.d);
    assert.deepEqual(ids, ['live-1', 'live-2']);
    assert.deepEqual(f.events, ['requireRun', 'syncId', ...createOrder.slice(1, 14), 'syncId', ...createOrder.slice(14)]);
  } finally { Object.defineProperty(BUDGETS.CLP, 'syncId', descriptor); }
});
