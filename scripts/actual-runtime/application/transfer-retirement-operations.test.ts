import assert from 'node:assert/strict';
import test from 'node:test';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { retireHistoricalTransfer } from '../adapters/transfer-retirement-adapter.ts';

const candidate = {
  historicalTransferRetirement: true,
  currency: 'CLP',
  originId: 'origin',
  legId: 'origin-leg',
  originAccount: 'checking',
  destination: 'savings',
  date: '2026-04-01',
  amount: -42300000,
  driveFileIds: ['statementOne', 'statementTwo'],
  evidence: 'Both reviewed bank statements cover both accounts and date and show no transfer.',
};

function initialSnapshot() {
  return {
    accounts: [{ id: 'checking' }, { id: 'savings' }],
    payees: [{ id: 'to-checking', transfer_acct: 'checking' }, { id: 'to-savings', transfer_acct: 'savings' }],
    transactions: [
      { id: 'origin', account: 'checking', payee: 'to-savings', transfer_id: 'origin-leg', date: candidate.date, amount: candidate.amount, notes: null, imported_id: null },
      { id: 'origin-leg', account: 'savings', payee: 'to-checking', transfer_id: 'origin', date: candidate.date, amount: -candidate.amount, notes: null, imported_id: null },
    ],
    balances: { checking: candidate.amount, savings: -candidate.amount },
    categories: [], rules: [], schedules: [],
  };
}

const clone = <T>(value: T): T => structuredClone(value);

function harness() {
  let live = initialSnapshot();
  let ledger: Record<string, unknown> = {};
  const events: string[] = [];
  let writes = 0;
  let backups = 0;
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async deleteTransaction(id: string) {
      assert.equal(id, writes === 0 ? 'origin' : 'origin-leg');
      events.push(`delete:${id}`);
      writes++;
      if (writes === 2) {
        live.transactions = [];
        live.balances.checking! -= candidate.amount;
        live.balances.savings! += candidate.amount;
      }
    },
  };
  const ports = {
    async connect(syncId: string) { events.push(`connect:${syncId}`); return { api }; },
    async snapshot(_api: typeof api) { events.push('snapshot'); return clone(live); },
    async backup(_api: typeof api, currency: string) { backups++; events.push(`backup:${currency}`); return '/synthetic/backup'; },
    async json(path: string) { events.push(path.endsWith('/after.json') ? 'after' : 'before'); },
    async readState() { events.push('read'); return clone(ledger); },
    async requireRun() { events.push('lease'); return clone(ledger); },
    async save(value: Record<string, unknown>) { ledger = clone(value); events.push('audit'); },
  };
  return { ports, events, get live() { return live; }, get ledger() { return ledger; }, get writes() { return writes; }, get backups() { return backups; } };
}

test('keeps the three-argument application API and preview performs no backup or writes', async () => {
  assert.equal(retireHistoricalTransfer.length, 3);
  const h = harness();
  assert.deepEqual(await retireHistoricalTransfer(candidate, false, h.ports), {
    action: 'retire', id: 'origin', legId: 'origin-leg', candidate,
  });
  assert.deepEqual(h.events, ['read', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
  assert.equal(h.writes, 0);
  assert.equal(h.backups, 0);
  assert.deepEqual(h.ledger, {});
});

test('backs up, records the candidate, syncs before deletion, deletes origin then leg, and verifies readback before audit', async () => {
  const h = harness();
  assert.deepEqual(await retireHistoricalTransfer(candidate, true, h.ports), {
    action: 'retire', id: 'origin', legId: 'origin-leg', verified: true, backup: '/synthetic/backup',
  });
  assert.deepEqual(h.events, [
    'lease', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'backup:CLP', 'before', 'sync', 'snapshot', 'lease',
    'delete:origin', 'delete:origin-leg', 'sync', 'shutdown', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'after', 'lease', 'audit', 'shutdown',
  ]);
  assert.equal(h.writes, 2);
  assert.equal(h.backups, 1);
  assert.deepEqual(h.live.balances, { checking: 0, savings: 0 });
  assert.deepEqual(Object.keys(h.ledger), ['historicalTransferRetirements']);
  const record = (h.ledger.historicalTransferRetirements as Record<string, { candidate: unknown; legId: string; backup: string; verifiedAt: string }>).origin!;
  assert.deepEqual({ candidate: record.candidate, legId: record.legId, backup: record.backup }, { candidate, legId: 'origin-leg', backup: '/synthetic/backup' });
  assert.match(record.verifiedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('port methods retain receiver and observe snapshot getter replacement after connect', async () => {
  const h = harness(), d = Object.create(h.ports) as typeof h.ports;
  const reads: (string | undefined)[] = [];
  d.readState = async function () { assert.equal(this, d); return h.ports.readState(); };
  d.connect = async function (syncId: string) {
    assert.equal(this, d);
    const connected = await h.ports.connect(syncId);
    Object.defineProperty(d, 'snapshot', {
      configurable: true,
      get() {
        reads.push(h.events.at(-1));
        return async function (this: typeof d, api: Parameters<typeof h.ports.snapshot>[0]) {
          assert.equal(this, d);
          h.events.push('replacement-snapshot');
          return h.ports.snapshot(api);
        };
      },
    });
    return connected;
  };
  const result = await retireHistoricalTransfer(candidate, false, d);
  assert.equal(result.action, 'retire');
  assert.deepEqual(reads, [`connect:${BUDGETS.CLP.syncId}`]);
  assert.equal(h.events.includes('replacement-snapshot'), true);
});

test('existing completed retirement returns its stored backup without new backup, deletion or audit', async () => {
  const h = harness();
  h.live.transactions = [];
  h.ports.requireRun = async () => ({ historicalTransferRetirements: { origin: { candidate, legId: 'origin-leg', backup: '/prior/backup', verifiedAt: '2026-04-02T00:00:00.000Z' } } });
  const result = await retireHistoricalTransfer(candidate, true, h.ports);
  assert.deepEqual(result, { action: 'existing', id: 'origin', legId: 'origin-leg', verified: true, backup: '/prior/backup' });
  assert.equal(h.writes, 0);
  assert.equal(h.backups, 0);
  assert.equal(h.events.includes('audit'), false);
});

const durabilityCandidate = {
  historicalTransferRetirement: true,
  currency: 'CLP',
  originId: 'o',
  legId: 'l',
  originAccount: 'a',
  destination: 'b',
  date: '2026-04-01',
  amount: -1200,
  driveFileIds: ['statementOne', 'statementTwo'],
  evidence: 'Reviewed statements establish the exact historical transfer pair.',
};

function durabilitySnapshot() {
  return {
    accounts: [{ id: 'a' }, { id: 'b' }],
    payees: [{ id: 'pa', transfer_acct: 'a' }, { id: 'pb', transfer_acct: 'b' }],
    transactions: [
      { id: 'o', account: 'a', payee: 'pb', transfer_id: 'l', date: durabilityCandidate.date, amount: -1200, notes: null, imported_id: null },
      { id: 'l', account: 'b', payee: 'pa', transfer_id: 'o', date: durabilityCandidate.date, amount: 1200, notes: null, imported_id: null },
      { id: 'u', account: 'a', date: durabilityCandidate.date, amount: 50 },
      { id: 'v', account: 'b', date: durabilityCandidate.date, amount: 60 },
    ],
    balances: { a: -1150, b: 1260 },
    categories: [], rules: [], schedules: [],
  };
}

function durabilityHarness(failOn: string | null = null, duplicateReadback = false, initialLedger: Record<string, unknown> = {}) {
  let live = durabilitySnapshot();
  let ledger = initialLedger;
  let connectCount = 0, snapshots = 0, backups = 0, saves = 0, thrown = false;
  const events: string[] = [], artifacts: string[] = [];
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async deleteTransaction(id: string) {
      events.push(`delete:${id}`);
      const transaction = live.transactions.find(t => t.id === id);
      assert(transaction);
      live.transactions = live.transactions.filter(t => t.id !== id);
      if (transaction.account === 'a') live.balances.a -= transaction.amount!;
      else live.balances.b -= transaction.amount!;
      if (id === failOn && !thrown) { thrown = true; throw new Error('lost acknowledgement'); }
    },
  };
  const ports = {
    async connect(_syncId: string) { connectCount++; events.push('connect'); return { api }; },
    async snapshot(_api: typeof api) {
      snapshots++;
      events.push('snapshot');
      if (duplicateReadback && snapshots === 3) {
        const current = clone(live);
        current.transactions = [clone(current.transactions[0]!), clone(current.transactions[0]!)];
        return current;
      }
      return clone(live);
    },
    async backup(_api: typeof api, _currency: string) { backups++; events.push('backup'); return '/synthetic/backup'; },
    async json(path: string) { artifacts.push(path); events.push(path.endsWith('/after.json') ? 'after' : 'before'); },
    async readState() { events.push('read'); return clone(ledger); },
    async requireRun() { events.push('lease'); return clone(ledger); },
    async save(value: Record<string, unknown>) { saves++; ledger = clone(value); events.push('save'); },
  };
  return { ports, events, artifacts, get live() { return live; }, get ledger() { return ledger; }, get connectCount() { return connectCount; }, get backups() { return backups; }, get saves() { return saves; } };
}

test('lost acknowledgement after either deletion preserves baseline retry refusal without intent or duplicate backup', async () => {
  for (const scenario of [
    { failedId: 'o', initialEvents: ['lease', 'connect', 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'lease', 'delete:o', 'shutdown'], remainingIds: ['l', 'u', 'v'], balances: { a: 50, b: 1260 }, retryMessage: ['Transfer pair missing or ambiguous', '', '1 !== 2', ''].join(String.fromCharCode(10)) },
    { failedId: 'l', initialEvents: ['lease', 'connect', 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'lease', 'delete:o', 'delete:l', 'shutdown'], remainingIds: ['u', 'v'], balances: { a: 50, b: 60 }, retryMessage: 'Missing pair without completed audit' },
  ]) {
    const h = durabilityHarness(scenario.failedId);
    await assert.rejects(retireHistoricalTransfer(durabilityCandidate, true, h.ports), { message: 'lost acknowledgement' });
    assert.deepEqual(h.events, scenario.initialEvents);
    assert.deepEqual(h.live.transactions.map(t => t.id), scenario.remainingIds);
    assert.deepEqual(h.live.balances, scenario.balances);
    assert.deepEqual(h.ledger, {});
    assert.equal(h.saves, 0);
    assert.equal(h.backups, 1);
    assert.deepEqual(h.artifacts, ['/synthetic/backup/historical-transfer-retirement.json']);
    const eventsAfterInitialFailure = [...h.events];
    await assert.rejects(retireHistoricalTransfer(durabilityCandidate, true, h.ports), { message: scenario.retryMessage });
    assert.deepEqual(h.events.slice(eventsAfterInitialFailure.length), ['lease', 'connect', 'snapshot', 'shutdown']);
    assert.deepEqual(h.live.transactions.map(t => t.id), scenario.remainingIds);
    assert.deepEqual(h.live.balances, scenario.balances);
    assert.deepEqual(h.ledger, {});
    assert.equal(h.saves, 0);
    assert.equal(h.backups, 1);
    assert.deepEqual(h.artifacts, ['/synthetic/backup/historical-transfer-retirement.json']);
  }
});

test('audit-only existing result retains the backup key with undefined and does no further work', async () => {
  const h = durabilityHarness(null, false, { historicalTransferRetirements: { o: { candidate: clone(durabilityCandidate) } } });
  h.live.transactions = [];
  const result = await retireHistoricalTransfer(durabilityCandidate, true, h.ports);
  assert.deepEqual(result, { action: 'existing', id: 'o', legId: 'l', verified: true, backup: undefined });
  assert.equal(Object.hasOwn(result, 'backup'), true);
  assert.equal(h.connectCount, 1);
  assert.deepEqual(h.events, ['lease', 'connect', 'snapshot', 'shutdown']);
  assert.equal(h.backups, 0);
  assert.deepEqual(h.artifacts, []);
  assert.equal(h.saves, 0);
});

test('duplicate retained readback rejects before after artifact or completed audit', async () => {
  const h = durabilityHarness(null, true);
  await assert.rejects(retireHistoricalTransfer(durabilityCandidate, true, h.ports), error => error instanceof Error && error.message === ['Duplicate transaction IDs', '', '1 !== 2', ''].join(String.fromCharCode(10)));
  assert.deepEqual(h.live.balances, { a: 50, b: 60 });
  assert.deepEqual(h.events, ['lease', 'connect', 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'lease', 'delete:o', 'delete:l', 'sync', 'shutdown', 'connect', 'snapshot', 'shutdown']);
  assert.deepEqual(h.artifacts, ['/synthetic/backup/historical-transfer-retirement.json']);
  assert.deepEqual(h.ledger, {});
  assert.equal(h.saves, 0);
});
