import assert from 'node:assert/strict';
import test from 'node:test';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { correctTransferDate } from '../adapters/transfer-date-adapter.ts';
import type { TransferDateCandidate } from '../domain/transfer-date-policy.ts';

const origin = { id: 'origin', account: 'checking', amount: -4000000, payee: 'to-card', transfer_id: 'destination', cleared: false, date: '2024-06-05', category: null, notes: null, imported_id: null, reconciled: false, is_parent: false, is_child: false, parent_id: null, subtransactions: [], schedule: null };
const destination = { id: 'destination', account: 'card', amount: 4000000, payee: 'to-checking', transfer_id: 'origin', cleared: true, date: '2024-06-05', category: null, notes: null, imported_id: null, reconciled: false, is_parent: false, is_child: false, parent_id: null, subtransactions: [], schedule: null };
const candidate: TransferDateCandidate = { historicalTransferDateCorrection: true, currency: 'CLP', oldOrigin: origin, oldDestination: destination, newDate: '2024-06-04', receiptId: '18fe3ec88f5aafb2', statementFileId: 'statement123', evidence: 'Receipt and both statement accounts independently identify this transfer.' };
const initialSnapshot = { accounts: [{ id: 'checking' }, { id: 'card' }], payees: [{ id: 'to-card', transfer_acct: 'card' }, { id: 'to-checking', transfer_acct: 'checking' }], transactions: [origin, destination], balances: { checking: -4000000, card: 4000000 }, categories: [], rules: [], schedules: [] };
const copy = <T,>(value: T): T => structuredClone(value);

function harness() {
  let live = copy(initialSnapshot), ledger: Record<string, unknown> = {};
  const events: string[] = [], connections: string[] = [], writes: string[] = [];
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async updateTransaction(id: string, changes: { date: string }) { events.push(`write:${id}`); writes.push(id); Object.assign(live.transactions.find(transaction => transaction.id === id)!, changes); },
  };
  const ports = {
    async connect(syncId: string) { events.push(`connect:${syncId}`); connections.push(syncId); return { api }; },
    async snapshot(receiver: typeof api) { assert.equal(receiver, api); events.push('snapshot'); return copy(live); },
    async backup(receiver: typeof api, currency: string, before: unknown) { assert.equal(receiver, api); assert.equal(currency, 'CLP'); assert.ok(before); events.push('backup'); return '/synthetic/backup'; },
    async json(path: string, _value: unknown) { events.push(path.endsWith('/after.json') ? 'after' : 'before'); },
    async readState() { events.push('readState'); return copy(ledger); },
    async requireRun() { events.push('requireRun'); return copy(ledger); },
    async save(value: Record<string, unknown>) { ledger = copy(value); const records = ledger.transferDateCorrections as Record<string, { status: string }> | undefined; events.push(`save:${records?.origin?.status}`); },
  };
  return { ports, events, connections, writes, get live() { return live; }, get ledger() { return ledger; } };
}

test('direct adapter re-exports the three-argument historical transfer-date application', () => {
  assert.equal(correctTransferDate.length, 3);
});

test('preview reads state before connecting and preserves the original transfer and balances', async () => {
  const h = harness(), before = copy(initialSnapshot);
  assert.deepEqual(await correctTransferDate(candidate, false, h.ports), { action: 'correct', candidate });
  assert.deepEqual(h.events, ['readState', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
  assert.deepEqual(h.connections, [BUDGETS.CLP.syncId]);
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.live, before);
  assert.deepEqual(h.ledger, {});
});

test('port methods retain ctx receiver and resolve the snapshot getter after connecting', async () => {
  const h = harness(), ctx = h.ports, readState = ctx.readState, connect = ctx.connect, snapshot = ctx.snapshot;
  ctx.readState = async function (this: typeof ctx) { assert.equal(this, ctx); return readState.call(ctx); };
  ctx.connect = async function (this: typeof ctx, syncId: string) {
    assert.equal(this, ctx);
    const connection = await connect.call(ctx, syncId);
    Object.defineProperty(ctx, 'snapshot', {
      configurable: true,
      get() {
        return async function (this: typeof ctx, api: Parameters<typeof snapshot>[0]) {
          assert.equal(this, ctx);
          return snapshot.call(ctx, api);
        };
      },
    });
    return connection;
  };
  assert.equal((await correctTransferDate(candidate, false, ctx)).action, 'correct');
  assert.deepEqual(h.events, ['readState', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
});

test('commit saves pending audit before ordered writes, polls, reconnects, verifies full state, then completes audit', async () => {
  const h = harness();
  assert.deepEqual(await correctTransferDate(candidate, true, h.ports), { action: 'correct', verified: true, backup: '/synthetic/backup' });
  assert.deepEqual(h.events, [
    'requireRun', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'requireRun', 'save:pending',
    'write:origin', 'snapshot', 'write:destination', 'snapshot', 'sync', 'shutdown',
    `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'after', 'requireRun', 'save:complete', 'shutdown',
  ]);
  assert.deepEqual(h.connections, [BUDGETS.CLP.syncId, BUDGETS.CLP.syncId]);
  assert.deepEqual(h.writes, ['origin', 'destination']);
  assert.deepEqual(h.live.transactions, initialSnapshot.transactions.map(transaction => ({ ...transaction, date: candidate.newDate })));
  assert.deepEqual(h.live.balances, initialSnapshot.balances);
  const audits = h.ledger.transferDateCorrections as Record<string, { status: string; candidate: unknown; backup: string; verifiedAt: string }>;
  assert.deepEqual({ status: audits.origin.status, candidate: audits.origin.candidate, backup: audits.origin.backup }, { status: 'complete', candidate, backup: '/synthetic/backup' });
  assert.match(audits.origin.verifiedAt, /^\d{4}-\d\d-\d\dT/);
});

