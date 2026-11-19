import test from 'node:test';
import assert from 'node:assert/strict';
import { replaceAggregateTransfer } from './aggregate-replacement-operations.ts';
import { classifyAggregateReplacement } from '../domain/aggregate-replacement-policy.ts';
import type { AggregateReplacementCandidate, AggregateReplacementLedger, AggregateReplacementSnapshot } from '../domain/aggregate-replacement-policy.ts';
import type { AggregateReplacementPorts } from './aggregate-replacement-operations.ts';

const row = (id: string, account: string, amount: number, payee: string, transfer_id: string) => ({
  id, account, date: '2024-06-04', amount, payee, transfer_id, category: null, notes: null, imported_id: null,
  cleared: false, reconciled: false, is_parent: false, is_child: false, parent_id: null,
  subtransactions: [], schedule: null, custom_field: `preserve:${id}`,
});
const candidate: AggregateReplacementCandidate = {
  historicalAggregateTransferReplacement: true, currency: 'CLP',
  oldOrigin: row('orig', 'a', -4_000_000, 'to-b', 'leg'), oldDestination: row('leg', 'b', 4_000_000, 'to-a', 'orig'),
  statementDate: '2024-06-04', statementFileId: 'statement123',
  evidence: 'Two distinct statement rows and two independently inspected receipts.',
  components: [
    { amount: -2_000_000, sourceId: 'bank:test:one', receiptId: '18fe1a3a43d0aff9' },
    { amount: -2_000_000, sourceId: 'bank:test:two', receiptId: '18fe40b09e6db7dd' },
  ],
};
const initial = (): AggregateReplacementSnapshot => ({
  accounts: [{ id: 'a', name: 'Origin', closed: false }, { id: 'b', name: 'Destination', closed: false }],
  payees: [{ id: 'to-a', transfer_acct: 'a' }, { id: 'to-b', transfer_acct: 'b' }],
  categories: [{ id: 'unrelated-category' }], rules: [{ id: 'rule' }], schedules: [{ id: 'schedule' }],
  balances: { a: -4_000_000, b: 4_000_000 }, transactions: [row('orig', 'a', -4_000_000, 'to-b', 'leg'), row('leg', 'b', 4_000_000, 'to-a', 'orig')],
});

function fixture(failAt = 0) {
  let live = structuredClone(initial()), saved: AggregateReplacementLedger = {}, addCount = 0;
  const events: string[] = [], artifacts: Array<{ path: string; value: unknown }> = [];
  const counts = { deletes: 0, adds: 0, backups: 0, saves: 0, connects: 0, snapshots: 0, reads: 0, runs: 0 };
  const api = {
    async sync() { events.push('sync'); }, async shutdown() { events.push('shutdown'); },
    async getTransactions(account: string, _start: string, _end: string) {
      events.push('get:' + account); return structuredClone(live.transactions.filter(t => t.account === account));
    },
    async deleteTransaction(id: string) {
      events.push('delete:' + id); counts.deletes++;
      const target = live.transactions.find(t => t.id === id)!;
      live.balances[target.account] -= target.amount;
      live.transactions = live.transactions.filter(t => t.id !== id);
    },
    async addTransactions(account: string, entries: Array<Record<string, unknown>>, options: { runTransfers: boolean; learnCategories: boolean }) {
      events.push('add:' + entries[0].imported_id); counts.adds++; addCount++;
      assert.deepEqual(options, { runTransfers: true, learnCategories: false });
      if (addCount === failAt) throw new Error('interrupted');
      const entry = entries[0], id = 'new' + addCount, leg = 'newleg' + addCount;
      live.transactions.push(
        { ...row(id, account, entry.amount as number, entry.payee as string, leg), imported_id: entry.imported_id as string | null | undefined, notes: entry.notes, cleared: entry.cleared },
        { ...row(leg, 'b', -(entry.amount as number), 'to-a', id), notes: entry.notes },
      );
      live.balances.a += entry.amount as number; live.balances.b -= entry.amount as number;
    },
  };
  const ports: AggregateReplacementPorts = {
    connect: async (syncId: string) => { events.push('connect:' + syncId); counts.connects++; return { api }; },
    snapshot: async () => { events.push('snapshot'); counts.snapshots++; return structuredClone(live); },
    backup: async (_api, currency, before) => {
      events.push('backup'); counts.backups++; assert.equal(currency, 'CLP'); assert.deepEqual(before, live); return '/backup';
    },
    requireRun: async () => { events.push('require-run'); counts.runs++; return structuredClone(saved); },
    readState: async () => { events.push('read-state'); counts.reads++; return structuredClone(saved); },
    save: async (next) => { events.push('save:' + next.aggregateTransferReplacements?.orig?.status); counts.saves++; saved = structuredClone(next); },
    json: async (path, value) => { events.push(path.endsWith('/after.json') ? 'after' : 'before'); artifacts.push({ path, value: structuredClone(value) }); },
  };
  return { ports, api, events, artifacts, counts, get live() { return live; }, get ledger() { return saved; } };
}

test('preview returns the original candidate and action with no mutation, backup, or write', async () => {
  const h = fixture(), before = structuredClone({ live: h.live, ledger: h.ledger });
  const expected = classifyAggregateReplacement(candidate, h.live, h.ledger);
  assert.deepEqual(await replaceAggregateTransfer(candidate, false, h.ports), { ...expected, candidate });
  assert.deepEqual(h.events, ['read-state', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'shutdown']);
  assert.deepEqual(h.counts, { deletes: 0, adds: 0, backups: 0, saves: 0, connects: 1, snapshots: 1, reads: 1, runs: 0 });
  assert.deepEqual(h.artifacts, []); assert.deepEqual({ live: h.live, ledger: h.ledger }, before);
});

test('apply preserves backup, sync, revalidation, pending-before-delete, write order, reconnect, readback and audit', async () => {
  const h = fixture();
  const result = await replaceAggregateTransfer(candidate, true, h.ports);
  assert.deepEqual(h.events, [
    'require-run', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'backup', 'before', 'sync', 'snapshot',
    'require-run', 'save:pending', 'delete:orig', 'delete:leg', 'add:bank:test:one', 'get:a',
    'add:bank:test:two', 'get:a', 'sync', 'shutdown', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot',
    'after', 'require-run', 'save:complete', 'shutdown',
  ]);
  assert.deepEqual(h.counts, { deletes: 2, adds: 2, backups: 1, saves: 2, connects: 2, snapshots: 3, reads: 0, runs: 3 });
  assert.deepEqual(result, { action: 'replace', pairs: [['new1', 'newleg1'], ['new2', 'newleg2']], verified: true, backup: '/backup' });
  assert.deepEqual(h.live.balances, initial().balances);
  assert.equal(h.live.transactions.length, 4);
  assert(h.live.transactions.every(t => t.custom_field === `preserve:${t.id}`));
  assert.deepEqual(h.artifacts, [
    { path: '/backup/aggregate-replacement.json', value: { candidate } },
    { path: '/backup/after.json', value: h.live },
  ]);
  assert.deepEqual(h.ledger.aggregateTransferReplacements?.orig, {
    status: 'complete', candidate, backup: '/backup', pairs: [['new1', 'newleg1'], ['new2', 'newleg2']],
    verifiedAt: h.ledger.aggregateTransferReplacements?.orig?.verifiedAt,
  });
  assert.equal(h.ledger.cashflows?.['bank:test:one'].type, 'transfer');
  assert.equal(h.ledger.cashflows?.['bank:test:two'].status, 'registered');
  const beforeRetry = structuredClone({ ledger: h.ledger, live: h.live, artifacts: h.artifacts, counts: h.counts, effects: h.events.filter(x => /^(delete:|add:|backup$|save:|before$|after$)/.test(x)) });
  const eventCount = h.events.length;
  assert.deepEqual(await replaceAggregateTransfer(candidate, true, h.ports), { action: 'existing', pairs: [['new1', 'newleg1'], ['new2', 'newleg2']], verified: true, backup: '/backup' });
  assert.deepEqual(h.events.slice(eventCount), ['require-run', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'shutdown']);
  assert.deepEqual({ ledger: h.ledger, live: h.live, artifacts: h.artifacts, counts: { ...h.counts, connects: beforeRetry.counts.connects, snapshots: beforeRetry.counts.snapshots, runs: beforeRetry.counts.runs }, effects: h.events.filter(x => /^(delete:|add:|backup$|save:|before$|after$)/.test(x)) }, beforeRetry);
});

test('interruption leaves the pending audit and retry rejection performs no further port effects', async () => {
  const h = fixture(2);
  await assert.rejects(() => replaceAggregateTransfer(candidate, true, h.ports), { message: 'interrupted' });
  assert.equal(h.ledger.aggregateTransferReplacements?.orig?.status, 'pending');
  const before = structuredClone({ ledger: h.ledger, live: h.live, artifacts: h.artifacts, counts: h.counts, effects: h.events.filter(x => /^(delete:|add:|backup$|save:|before$|after$)/.test(x)) });
  const eventCount = h.events.length;
  await assert.rejects(() => replaceAggregateTransfer(candidate, true, h.ports), { name: 'AssertionError', message: `Pending replacement requires investigation
+ actual - expected

+ 'pending'
- 'complete'
` });
  assert.deepEqual(h.events.slice(eventCount), ['require-run', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'shutdown']);
  assert.deepEqual({ ledger: h.ledger, live: h.live, artifacts: h.artifacts, counts: { ...h.counts, connects: before.counts.connects, snapshots: before.counts.snapshots, runs: before.counts.runs }, effects: h.events.filter(x => /^(delete:|add:|backup$|save:|before$|after$)/.test(x)) }, before);
});

test('fresh final source conflict keeps the original diagnostic and completed financial effects pending', async () => {
  const h = fixture(), requireRun = h.ports.requireRun, beforeCandidate = structuredClone(candidate);
  const concurrent: NonNullable<AggregateReplacementLedger['cashflows']>[string] = {
    type: 'transfer', id: 'concurrent', counterpartId: 'concurrent-peer', currency: 'CLP',
    account: 'a', destination: 'b', date: '2024-06-04', amount: -2_000_000, status: 'registered',
    sourceIds: ['other'], driveFileIds: ['other-statement'], evidence: 'external source owner',
    backup: '/external', verifiedAt: 'external',
  };
  h.ports.requireRun = async () => {
    if (h.counts.runs === 2) {
      const persisted = h.ledger;
      persisted.cashflows ??= {};
      persisted.cashflows[candidate.components[0].sourceId] = structuredClone(concurrent);
    }
    return requireRun();
  };
  await assert.rejects(() => replaceAggregateTransfer(candidate, true, h.ports), {
    name: 'AssertionError', code: 'ERR_ASSERTION', actual: false, expected: true,
    operator: '==', generatedMessage: true,
    message: 'The expression evaluated to a falsy value:\n\n  assert(!ledger.cashflows[x.sourceId])\n',
  });
  const expected = initial();
  expected.transactions = candidate.components.flatMap((x, i) => {
    const id = 'new' + (i + 1), leg = 'newleg' + (i + 1);
    const notes = `Transferencia propia; componente individual respaldado.\nhttps://mail.google.com/mail/u/0/#all/${x.receiptId}\nhttps://drive.google.com/file/d/${candidate.statementFileId}/view\nsource=${x.sourceId}`;
    return [
      { ...row(id, 'a', x.amount, 'to-b', leg), imported_id: x.sourceId, notes },
      { ...row(leg, 'b', -x.amount, 'to-a', id), notes },
    ];
  });
  assert.deepEqual(h.live, expected);
  assert.deepEqual(h.ledger, {
    aggregateTransferReplacements: { orig: { status: 'pending', candidate, backup: '/backup' } },
    cashflows: { [candidate.components[0].sourceId]: concurrent },
  });
  assert.deepEqual(h.counts, { deletes: 2, adds: 2, backups: 1, saves: 1, connects: 2, snapshots: 3, reads: 0, runs: 3 });
  assert.deepEqual(h.events, [
    'require-run', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'backup', 'before', 'sync', 'snapshot',
    'require-run', 'save:pending', 'delete:orig', 'delete:leg', 'add:bank:test:one', 'get:a',
    'add:bank:test:two', 'get:a', 'sync', 'shutdown', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot',
    'after', 'require-run', 'shutdown',
  ]);
  assert.deepEqual(h.artifacts, [
    { path: '/backup/aggregate-replacement.json', value: { candidate } },
    { path: '/backup/after.json', value: expected },
  ]);
  assert.deepEqual(candidate, beforeCandidate);
});

test('completed replay and failed completed-ledger verification retain exact effects', async () => {
  const h = fixture(); await replaceAggregateTransfer(candidate, true, h.ports);
  const before = structuredClone({ ledger: h.ledger, live: h.live, artifacts: h.artifacts, counts: h.counts, effects: h.events.filter(x => /^(delete:|add:|backup$|save:|before$|after$)/.test(x)) });
  const eventCount = h.events.length;
  assert.equal((await replaceAggregateTransfer(candidate, true, h.ports)).verified, true);
  assert.deepEqual(h.events.slice(eventCount), ['require-run', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'shutdown']);
  assert.deepEqual({ ledger: h.ledger, live: h.live, artifacts: h.artifacts, counts: { ...h.counts, connects: before.counts.connects, snapshots: before.counts.snapshots, runs: before.counts.runs }, effects: h.events.filter(x => /^(delete:|add:|backup$|save:|before$|after$)/.test(x)) }, before);
});
