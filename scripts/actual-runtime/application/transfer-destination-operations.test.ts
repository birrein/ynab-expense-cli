import assert from 'node:assert/strict';
import { AssertionError } from 'node:assert';
import test from 'node:test';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { correctTransferDestination } from '../adapters/transfer-destination-adapter.ts';
import type { TransferDestinationCandidate, TransferDestinationSnapshot } from '../domain/transfer-destination-policy.ts';

const candidate: TransferDestinationCandidate = {
  transferDestinationAmendment: true, currency: 'CLP', originId: 'origin', legId: 'origin-leg',
  downstreamId: 'downstream', downstreamLegId: 'downstream-leg', originAccount: 'checking',
  oldDestination: 'old-card', newDestination: 'new-card', date: '2025-11-28', amount: -50000000,
  evidence: 'Bank receipts establish the destination and downstream transfer.', sourceIds: ['abc123', 'def456'],
};

function initialSnapshot(): TransferDestinationSnapshot {
  return {
    accounts: [{ id: 'checking' }, { id: 'old-card' }, { id: 'new-card' }],
    payees: [{ id: 'to-checking', transfer_acct: 'checking' }, { id: 'to-old-card', transfer_acct: 'old-card' }, { id: 'to-new-card', transfer_acct: 'new-card' }],
    transactions: [
      { id: 'origin', account: 'checking', payee: 'to-old-card', transfer_id: 'origin-leg', date: candidate.date, amount: candidate.amount, notes: null, imported_id: null },
      { id: 'origin-leg', account: 'old-card', payee: 'to-checking', transfer_id: 'origin', date: candidate.date, amount: 50000000, notes: null, imported_id: null },
      { id: 'downstream', account: 'new-card', payee: 'to-old-card', transfer_id: 'downstream-leg', date: candidate.date, amount: candidate.amount, notes: null, imported_id: null },
      { id: 'downstream-leg', account: 'old-card', payee: 'to-new-card', transfer_id: 'downstream', date: candidate.date, amount: 50000000, notes: null, imported_id: null },
    ],
    balances: { checking: -50000000, 'old-card': 100000000, 'new-card': -50000000 }, categories: [], rules: [], schedules: [],
  };
}

const clone = <T>(value: T): T => structuredClone(value);

function harness() {
  let live = initialSnapshot();
  let ledger: Record<string, unknown> = {};
  const events: string[] = [];
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async updateTransaction(id: string, patch: { payee: string }) {
      assert.equal(id, 'origin');
      assert.deepEqual(patch, { payee: 'to-new-card' });
      events.push('update');
      const origin = live.transactions.find(transaction => transaction.id === id);
      assert(origin);
      origin.payee = patch.payee;
      const leg = live.transactions.find(transaction => transaction.id === 'origin-leg');
      assert(leg);
      leg.account = 'new-card';
      live.balances['old-card']! -= 50000000;
      live.balances['new-card']! += 50000000;
    },
  };
  const ports = {
    async connect(syncId: string) { events.push(`connect:${syncId}`); return { api }; },
    async snapshot(_api: typeof api) { events.push('snapshot'); return clone(live); },
    async backup(_api: typeof api, currency: string, _before: TransferDestinationSnapshot) { events.push(`backup:${currency}`); return '/synthetic/backup'; },
    async json(path: string) { events.push(path.endsWith('/after.json') ? 'after' : 'before'); },
    async readState() { events.push('read'); return clone(ledger); },
    async requireRun() { events.push('lease'); return clone(ledger); },
    async save(value: Record<string, unknown>) { ledger = clone(value); events.push('audit'); },
  };
  return { ports, events, get live() { return live; }, get ledger() { return ledger; }, set live(value: TransferDestinationSnapshot) { live = value; }, set ledger(value: Record<string, unknown>) { ledger = value; } };
}

const durabilityCandidate: TransferDestinationCandidate = {
  ...candidate, originId: 'o', legId: 'l', downstreamId: 'd', downstreamLegId: 'dl',
  originAccount: 'a', oldDestination: 'b', newDestination: 'c', amount: -100,
  sourceIds: ['abc', 'def'],
};

function durabilitySnapshot(): TransferDestinationSnapshot {
  return {
    accounts: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    payees: [{ id: 'pa', transfer_acct: 'a' }, { id: 'pb', transfer_acct: 'b' }, { id: 'pc', transfer_acct: 'c' }],
    transactions: [
      { id: 'o', account: 'a', payee: 'pb', transfer_id: 'l', date: durabilityCandidate.date, amount: -100, notes: null, imported_id: null },
      { id: 'l', account: 'b', payee: 'pa', transfer_id: 'o', date: durabilityCandidate.date, amount: 100, notes: null, imported_id: null },
      { id: 'd', account: 'c', payee: 'pb', transfer_id: 'dl', date: durabilityCandidate.date, amount: -100, notes: null, imported_id: null },
      { id: 'dl', account: 'b', payee: 'pc', transfer_id: 'd', date: durabilityCandidate.date, amount: 100, notes: null, imported_id: null },
    ],
    balances: { a: -97, b: 200, c: -100 }, categories: [], rules: [], schedules: [],
  };
}

test('public application function keeps the three-argument API and preview without writes', async () => {
  assert.equal(correctTransferDestination.length, 3);
  const h = harness();
  const result = await correctTransferDestination(candidate, false, h.ports);
  assert.deepEqual(result, {
    action: 'change-destination', id: 'origin', legId: 'origin-leg', oldDestination: 'old-card',
    newDestination: 'new-card', newPayee: 'to-new-card', candidate,
  });
  assert.deepEqual(h.events, ['read', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
  assert.equal(h.events.includes('backup:CLP'), false);
  assert.deepEqual(h.ledger, {});
});

test('commit backs up, writes once, reconnects for complete readback and records verified audit', async () => {
  const h = harness();
  const result = await correctTransferDestination(candidate, true, h.ports);
  assert.deepEqual(result, { action: 'change-destination', id: 'origin', legId: 'origin-leg', oldDestination: 'old-card', newDestination: 'new-card', newPayee: 'to-new-card', verified: true, backup: '/synthetic/backup' });
  assert.deepEqual(h.events, [
    'lease', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'backup:CLP', 'before', 'sync', 'snapshot', 'lease', 'update', 'sync', 'shutdown',
    `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'lease', 'after', 'audit', 'shutdown',
  ]);
  assert.deepEqual(h.live.balances, { checking: -50000000, 'old-card': 50000000, 'new-card': 0 });
  assert.equal(h.live.transactions[0]!.payee, 'to-new-card');
  assert.equal(h.live.transactions[1]!.account, 'new-card');
  const audit = (h.ledger.historicalTransferAmendments as Record<string, Array<Record<string, unknown>>>).origin![0]!;
  assert.deepEqual({ legId: audit.legId, oldDestination: audit.oldDestination, newDestination: audit.newDestination, sourceIds: audit.sourceIds, evidence: audit.evidence, backup: audit.backup, recovered: audit.recovered }, {
    legId: 'origin-leg', oldDestination: 'old-card', newDestination: 'new-card', sourceIds: candidate.sourceIds,
    evidence: candidate.evidence, backup: '/synthetic/backup', recovered: false,
  });
});

test('retry is an existing result and does not repeat backup, write or audit entry', async () => {
  const h = harness();
  await correctTransferDestination(candidate, true, h.ports);
  const beforeAudit = clone(h.ledger);
  const writes = h.events.filter(event => event === 'update').length;
  const backups = h.events.filter(event => event === 'backup:CLP').length;
  const retry = await correctTransferDestination(candidate, true, h.ports);
  assert.deepEqual(retry, { action: 'existing', id: 'origin', legId: 'origin-leg', oldDestination: 'old-card', newDestination: 'new-card', newPayee: 'to-new-card', verified: true, backup: null });
  assert.equal(h.events.filter(event => event === 'update').length, writes);
  assert.equal(h.events.filter(event => event === 'backup:CLP').length, backups);
  assert.deepEqual(h.ledger, beforeAudit);
});

test('already-corrected state without an audit is recovered without a backup', async () => {
  const h = harness(), current = clone(initialSnapshot());
  current.transactions[0]!.payee = 'to-new-card';
  current.transactions[1]!.account = 'new-card';
  current.balances['old-card']! -= 50000000;
  current.balances['new-card']! += 50000000;
  h.live = current;
  const result = await correctTransferDestination(candidate, true, h.ports);
  assert.deepEqual(result, { action: 'existing', id: 'origin', legId: 'origin-leg', oldDestination: 'old-card', newDestination: 'new-card', newPayee: 'to-new-card', verified: true, backup: null });
  assert.equal(h.events.includes('backup:CLP'), false);
  assert.equal(h.events.includes('update'), false);
  const audit = (h.ledger.historicalTransferAmendments as Record<string, Array<Record<string, unknown>>>).origin![0]!;
  assert.equal(audit.recovered, true);
  assert.equal(audit.backup, null);
});

test('port calls preserve receiver, prototype and getter timing', async () => {
  const h = harness();
  const d: typeof h.ports = Object.create(h.ports) as typeof h.ports;
  const reads: (string | undefined)[] = [];
  const snapshot = h.ports.snapshot;
  Object.defineProperty(d, 'snapshot', {
    configurable: true,
    get() {
      reads.push(h.events.at(-1));
      return async function (this: typeof d, api: Parameters<typeof snapshot>[0]) {
        assert.equal(this, d);
        return snapshot(api);
      };
    },
  });
  d.readState = async function () {
    assert.equal(this, d);
    return h.ports.readState();
  };
  d.connect = async function (syncId: string) {
    assert.equal(this, d);
    return h.ports.connect(syncId);
  };
  const result = await correctTransferDestination(candidate, false, d);
  assert.equal(result.action, 'change-destination');
  assert.deepEqual(reads, [`connect:${BUDGETS.CLP.syncId}`]);
  assert.deepEqual(h.events, ['read', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
});

test('port method replacement during connect is observed by the later snapshot read', async () => {
  const h = harness();
  const d: typeof h.ports = Object.create(h.ports) as typeof h.ports;
  d.readState = async function () { assert.equal(this, d); return h.ports.readState(); };
  d.connect = async function (syncId: string) {
    assert.equal(this, d);
    const connected = await h.ports.connect(syncId);
    d.snapshot = async function (api: Parameters<typeof h.ports.snapshot>[0]) {
      assert.equal(this, d);
      h.events.push('replacement-snapshot');
      return h.ports.snapshot(api);
    };
    return connected;
  };
  const result = await correctTransferDestination(candidate, false, d);
  assert.equal(result.action, 'change-destination');
  assert.equal(h.events.includes('replacement-snapshot'), true);
});

test('lost acknowledgement recovers on retry without duplicate write or backup', async () => {
  let live = durabilitySnapshot();
  let state: Record<string, unknown> = {};
  let writes = 0, backups = 0, saves = 0;
  const api = {
    async sync() {},
    async shutdown() {},
    async updateTransaction(id: string, patch: { payee: string }) {
      assert.equal(id, 'o');
      assert.deepEqual(patch, { payee: 'pc' });
      writes++;
      live.transactions[0]!.payee = patch.payee;
      live.transactions[1]!.account = 'c';
      live.balances.b! -= 100;
      live.balances.c! += 100;
      throw new Error('lost acknowledgement');
    },
  };
  const ports = {
    async connect(_syncId: string) { return { api }; },
    async snapshot(_api: typeof api) { return clone(live); },
    async backup(_api: typeof api, _currency: string, _before: TransferDestinationSnapshot) { backups++; return '/synthetic/backup'; },
    async requireRun() { return state; },
    async readState() { return state; },
    async save(ledger: Record<string, unknown>) { saves++; state = ledger; },
    async json(_path: string, _value: unknown) {},
  };
  await assert.rejects(correctTransferDestination(durabilityCandidate, true, ports), { message: 'lost acknowledgement' });
  assert.deepEqual(state, {});
  assert.equal(writes, 1);
  assert.equal(backups, 1);
  assert.equal(saves, 0);

  const retry = await correctTransferDestination(durabilityCandidate, true, ports);
  assert.equal(retry.action, 'existing');
  assert.equal(retry.backup, null);
  assert.equal(writes, 1);
  assert.equal(backups, 1);
  assert.equal(saves, 1);
  assert.deepEqual(live.balances, { a: -97, b: 100, c: 0 });
  assert.deepEqual(Object.keys(state), ['historicalTransferAmendments']);
  const audit = (state.historicalTransferAmendments as Record<string, Array<Record<string, unknown>>>).o![0]!;
  assert.equal(audit.recovered, true);
  assert.equal(audit.backup, null);
});

test('duplicate unrelated readback preserves the exact assertion diagnostic without completing audit', async () => {
  let live = durabilitySnapshot();
  live.transactions.push(
    { id: 'u', account: 'a', date: durabilityCandidate.date, amount: -1 },
    { id: 'v', account: 'c', date: durabilityCandidate.date, amount: -2 },
  );
  let snapshots = 0, writes = 0, backups = 0, saves = 0;
  const state: Record<string, unknown> = {};
  const api = {
    async sync() {},
    async shutdown() {},
    async updateTransaction(id: string, patch: { payee: string }) {
      assert.equal(id, 'o');
      assert.deepEqual(patch, { payee: 'pc' });
      writes++;
      live.transactions[0]!.payee = patch.payee;
      live.transactions[1]!.account = 'c';
      live.balances.b! -= 100;
      live.balances.c! += 100;
    },
  };
  const ports = {
    async connect(_syncId: string) { return { api }; },
    async snapshot(_api: typeof api) {
      snapshots++;
      const result = clone(live);
      if (snapshots === 3) result.transactions[5] = { ...result.transactions[4]! };
      return result;
    },
    async backup(_api: typeof api, _currency: string, _before: TransferDestinationSnapshot) { backups++; return '/synthetic/backup'; },
    async requireRun() { return state; },
    async readState() { return state; },
    async save(_ledger: Record<string, unknown>) { saves++; },
    async json(_path: string, _value: unknown) {},
  };
  let error: unknown;
  try {
    await correctTransferDestination(durabilityCandidate, true, ports);
  } catch (caught) {
    error = caught;
  }
  assert(error instanceof AssertionError);
  assert.equal(error.code, 'ERR_ASSERTION');
  assert.equal(error.actual, 5);
  assert.equal(error.expected, 6);
  assert.equal(error.operator, 'strictEqual');
  assert.equal(error.generatedMessage, false);
  assert.equal(error.message, 'Duplicate transaction IDs\n\n5 !== 6\n');
  assert.equal(writes, 1);
  assert.equal(backups, 1);
  assert.equal(saves, 0);
  assert.deepEqual(state, {});
  assert.equal(Object.hasOwn(state, 'historicalTransferAmendments'), false);
});

test('rejected budget and invalid destination leave ledger and write counters unchanged', async () => {
  const h = harness();
  const before = { ledger: clone(h.ledger), events: [...h.events] };
  await assert.rejects(correctTransferDestination({ ...candidate, currency: 'NOT_A_BUDGET' }, true, h.ports));
  assert.deepEqual({ ledger: h.ledger, events: h.events }, before);

  const invalid = harness();
  const badCandidate = { ...candidate, amount: -49999999 };
  const stateBefore = clone(invalid.ledger);
  await assert.rejects(correctTransferDestination(badCandidate, true, invalid.ports));
  assert.deepEqual(invalid.ledger, stateBefore);
  assert.equal(invalid.events.includes('backup:CLP'), false);
  assert.equal(invalid.events.includes('update'), false);
});
