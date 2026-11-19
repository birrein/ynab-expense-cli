import test from 'node:test';
import assert from 'node:assert/strict';
import { retireAggregateDedup } from './aggregate-dedup-operations.ts';
import type { AggregateDedupCandidate, AggregateDedupLedger, AggregateDedupSnapshot, AggregateDedupComponent, AggregateDedupTransaction } from '../domain/aggregate-dedup-policy.ts';
import type { AggregateDedupApplicationLedger, AggregateDedupPorts } from './aggregate-dedup-operations.ts';

const component = (id: string, amount: number): AggregateDedupComponent => ({ id, account: 'a', date: '2021-05-11', amount, payee: 'mily', category: 'cat', notes: id, imported_id: id, transfer_id: null });
const candidate = (): AggregateDedupCandidate => ({
  aggregateDuplicateRetirement: true, currency: 'CLP', aggregateId: 'agg', sourceId: 'bank:abc', account: 'a', date: '2021-05-11', amount: -23400,
  payee: 'mily', components: [component('one', -18000), component('two', -5400)], statementFileId: 'statement123', evidence: 'One transfer represented by the two component rows.',
});
const aggregate = (): AggregateDedupTransaction => ({ id: 'agg', account: 'a', date: '2021-05-11', amount: -23400, payee: 'mily', imported_id: 'bank:abc' });
const initial = (): AggregateDedupSnapshot => ({
  accounts: [{ id: 'a' }], categories: [], payees: [], rules: [], schedules: [], balances: { a: -46800 },
  transactions: [aggregate(), component('one', -18000), component('two', -5400)],
});
const initialLedger = (): AggregateDedupApplicationLedger => ({ cashflows: { 'bank:abc': { id: 'agg', account: 'a', amount: -23400, date: '2021-05-11', type: 'expense' } } });

function fixture(options: { failDelete?: boolean; historical?: boolean } = {}) {
  let live = structuredClone(initial());
  let saved = initialLedger();
  const p = candidate();
  if (options.historical) {
    p.sourceId = 'agg';
    p.historicalAggregate = { category: 'cat', notes: 'interest total', imported_id: null };
    Object.assign(live.transactions[0], { category: 'cat', notes: 'interest total', imported_id: null });
    saved = { cashflows: {
      one: { id: 'one', type: 'expense', account: 'a', date: p.date, amount: -18000 },
      two: { id: 'two', type: 'expense', account: 'a', date: p.date, amount: -5400 },
    } };
  }
  const events: string[] = [];
  const artifacts: Array<{ path: string; value: unknown }> = [];
  const counts = { deletes: 0, backups: 0, saves: 0, connects: 0, snapshots: 0, reads: 0, runs: 0 };
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async deleteTransaction(id: string) {
      events.push('delete:' + id); counts.deletes++;
      if (options.failDelete) throw new Error('interrupted');
      const target = live.transactions.find(row => row.id === id)!;
      live.balances[target.account]! -= target.amount;
      live.transactions = live.transactions.filter(row => row.id !== id);
    },
  };
  const ports: AggregateDedupPorts = {
    connect: async syncId => { events.push('connect:' + syncId); counts.connects++; return { api }; },
    snapshot: async () => { events.push('snapshot'); counts.snapshots++; return structuredClone(live); },
    backup: async (_api, currency, before) => { events.push('backup'); counts.backups++; assert.equal(currency, 'CLP'); assert.deepEqual(before, live); return '/backup'; },
    requireRun: async () => { events.push('require-run'); counts.runs++; return structuredClone(saved); },
    readState: async () => { events.push('read-state'); counts.reads++; return structuredClone(saved); },
    save: async next => { events.push('save'); counts.saves++; saved = structuredClone(next); },
    json: async (path, value) => { events.push(path.endsWith('/after.json') ? 'after' : 'before'); artifacts.push({ path, value: structuredClone(value) }); },
  };
  return { p, ports, events, artifacts, counts, get live() { return live; }, get ledger() { return saved; } };
}

test('preview returns the classified candidate without backup or writes', async () => {
  const h = fixture(), before = structuredClone({ live: h.live, ledger: h.ledger });
  assert.deepEqual(await retireAggregateDedup(h.p, false, h.ports), { action: 'retire', id: 'agg', candidate: h.p });
  assert.deepEqual(h.events, ['read-state', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'shutdown']);
  assert.deepEqual(h.counts, { deletes: 0, backups: 0, saves: 0, connects: 1, snapshots: 1, reads: 1, runs: 0 });
  assert.deepEqual(h.artifacts, []);
  assert.deepEqual({ live: h.live, ledger: h.ledger }, before);
});

test('apply preserves backup artifact, sync/revalidation/delete/readback order, financial state and audit', async () => {
  const h = fixture();
  assert.deepEqual(await retireAggregateDedup(h.p, true, h.ports), { action: 'retire', id: 'agg', verified: true, backup: '/backup' });
  assert.deepEqual(h.events, [
    'require-run', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'require-run',
    'delete:agg', 'sync', 'shutdown', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'after', 'require-run', 'save', 'shutdown',
  ]);
  assert.deepEqual(h.counts, { deletes: 1, backups: 1, saves: 1, connects: 2, snapshots: 3, reads: 0, runs: 3 });
  assert.deepEqual(h.live.balances, { a: -23400 });
  assert.deepEqual(h.live.transactions.map(row => row.id), ['one', 'two']);
  assert.deepEqual(h.artifacts, [
    { path: '/backup/aggregate-dedup.json', value: { candidate: h.p, aggregate: aggregate(), ledger: initialLedger().cashflows!['bank:abc'] } },
    { path: '/backup/after.json', value: h.live },
  ]);
  assert.deepEqual(h.ledger.aggregateDuplicateRetirements?.agg, {
    candidate: h.p, aggregate: aggregate(), originalLedger: initialLedger().cashflows!['bank:abc'], backup: '/backup',
    verifiedAt: h.ledger.aggregateDuplicateRetirements?.agg?.verifiedAt,
  });
  assert.deepEqual(h.ledger.cashflows?.['bank:abc'], { ...initialLedger().cashflows!['bank:abc'], status: 'superseded-duplicate', retainedIds: ['one', 'two'], retirementBackup: '/backup' });
});

test('completed retry is idempotent and does not repeat backup, deletion, artifact, or audit writes', async () => {
  const h = fixture(); await retireAggregateDedup(h.p, true, h.ports);
  const before = structuredClone({ live: h.live, ledger: h.ledger, artifacts: h.artifacts, counts: h.counts });
  const eventCount = h.events.length;
  assert.deepEqual(await retireAggregateDedup(h.p, true, h.ports), { action: 'existing', id: 'agg', verified: true, backup: '/backup' });
  assert.deepEqual(h.events.slice(eventCount), ['require-run', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'shutdown']);
  assert.deepEqual({ live: h.live, ledger: h.ledger, artifacts: h.artifacts, counts: { ...h.counts, connects: before.counts.connects, snapshots: before.counts.snapshots, runs: before.counts.runs } }, before);
});

test('historical aggregate retirement preserves component ledger entries and does not supersede them', async () => {
  const h = fixture({ historical: true }), originalCashflows = structuredClone(h.ledger.cashflows);
  assert.deepEqual(await retireAggregateDedup(h.p, true, h.ports), { action: 'retire', id: 'agg', verified: true, backup: '/backup' });
  assert.deepEqual(h.ledger.cashflows, originalCashflows);
  assert.equal(h.ledger.aggregateDuplicateRetirements?.agg?.originalLedger, null);
  assert.deepEqual(h.live.balances, { a: -23400 });
  assert.deepEqual(h.live.transactions.map(row => row.id), ['one', 'two']);
});

test('delete interruption preserves original failure and skips post-delete readback/audit', async () => {
  const h = fixture({ failDelete: true });
  await assert.rejects(() => retireAggregateDedup(h.p, true, h.ports), { message: 'interrupted' });
  assert.deepEqual(h.events, [
    'require-run', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'require-run', 'delete:agg', 'shutdown',
  ]);
  assert.deepEqual(h.counts, { deletes: 1, backups: 1, saves: 0, connects: 1, snapshots: 2, reads: 0, runs: 2 });
  assert.deepEqual(h.live, initial());
  assert.deepEqual(h.ledger, initialLedger());
  assert.deepEqual(h.artifacts, [{ path: '/backup/aggregate-dedup.json', value: { candidate: h.p, aggregate: aggregate(), ledger: initialLedger().cashflows!['bank:abc'] } }]);
});

test('fresh ledger revalidation rejects a concurrent source change before deletion or audit', async () => {
  const h = fixture(), requireRun = h.ports.requireRun;
  h.ports.requireRun = async () => {
    if (h.counts.runs === 1) h.ledger.cashflows!['bank:abc']!.id = 'concurrent';
    return requireRun();
  };
  await assert.rejects(() => retireAggregateDedup(h.p, true, h.ports), { name: 'AssertionError', message: 'Ledger mismatch' });
  assert.deepEqual(h.events, [
    'require-run', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'require-run', 'shutdown',
  ]);
  assert.equal(h.counts.deletes, 0); assert.equal(h.counts.saves, 0);
  assert.deepEqual(h.live, initial());
  assert.deepEqual(h.artifacts, [{ path: '/backup/aggregate-dedup.json', value: { candidate: h.p, aggregate: aggregate(), ledger: initialLedger().cashflows!['bank:abc'] } }]);
});
