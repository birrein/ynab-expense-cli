import assert from 'node:assert/strict';
import test from 'node:test';
import { convertHistoricalCreditTransfer } from './historical-credit-transfer-operations.ts';

type Transaction = {
  id: string; account: string; date: string; amount: number; payee?: unknown; category?: unknown;
  notes?: unknown; imported_id?: unknown; transfer_id?: unknown; [key: string]: unknown;
};
type Candidate = {
  historicalCreditTransferConversion: true; currency: 'CLP' | 'USD'; oldTransaction: Transaction;
  originAccount: string; receiptMessageId: string; statementFileId: string; notes: string; evidence: string;
};
type Snapshot = {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean }>;
  payees: Array<{ id: string; transfer_acct: string }>;
  transactions: Transaction[]; balances: Record<string, number>; [key: string]: unknown;
};
type Audit = { status: string; candidate: Candidate; backup: string; legId?: string; verifiedAt?: string };
type Ledger = { historicalCreditTransferConversions?: Record<string, Audit>; [key: string]: unknown };
type Fixture = { p: Candidate; s: Snapshot; ledger: Ledger };

function fixture(): Fixture {
  const old: Transaction = {
    id: 'old-credit', account: 'destination', date: '2025-03-03', amount: 10_000_000,
    payee: null, category: null, notes: 'Pending origin', imported_id: null, transfer_id: null,
    cleared: false, reconciled: false,
  };
  return {
    p: {
      historicalCreditTransferConversion: true, currency: 'CLP', oldTransaction: old,
      originAccount: 'origin', receiptMessageId: 'abcdef1234567890', statementFileId: 'statement123',
      notes: 'Own transfer\nhttps://mail.google.com/mail/u/0/#all/abcdef1234567890\nhttps://drive.google.com/file/d/statement123/view',
      evidence: 'Sender receipt and receiving bank statement were independently reviewed.',
    },
    s: {
      accounts: [{ id: 'origin', closed: false, offbudget: false }, { id: 'destination', closed: false, offbudget: false }],
      payees: [{ id: 'to-origin', transfer_acct: 'origin' }, { id: 'to-destination', transfer_acct: 'destination' }],
      transactions: [structuredClone(old)], balances: { origin: 0, destination: 10_000_000 }, categories: [], rules: [], schedules: [],
    },
    ledger: {},
  };
}

function existingFixture(): Fixture {
  const x = fixture();
  const leg: Transaction = {
    id: 'origin-leg', account: 'origin', date: x.p.oldTransaction.date, amount: -x.p.oldTransaction.amount,
    payee: 'to-destination', category: null, notes: x.p.notes, imported_id: null, transfer_id: x.p.oldTransaction.id,
  };
  x.s.transactions.push(leg);
  x.s.transactions[0] = { ...x.p.oldTransaction, payee: 'to-origin', category: null, notes: x.p.notes, transfer_id: leg.id };
  x.ledger.historicalCreditTransferConversions = {
    'old-credit': { status: 'complete', candidate: structuredClone(x.p), backup: '/verified-backup', legId: leg.id, verifiedAt: '2025-03-04T00:00:00.000Z' },
  };
  return x;
}

test('preview reads ledger, directly resolves the budget, snapshots, and returns the candidate without writes', async () => {
  const x = fixture(), events: string[] = [], stateBefore = structuredClone(x.s), ledgerBefore = structuredClone(x.ledger);
  const api = {
    async sync() { events.push('sync'); }, async shutdown() { events.push('shutdown'); },
    async updateTransaction() { events.push('update'); },
  };
  const d = {
    async readState() { events.push('readState'); return structuredClone(x.ledger); },
    async requireRun() { events.push('requireRun'); return structuredClone(x.ledger); },
    async connect(syncId: string) { events.push(`connect:${syncId}`); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(x.s); },
    async backup() { events.push('backup'); return '/unused'; }, async json() { events.push('json'); },
    async save() { events.push('save'); },
  };
  const result = await convertHistoricalCreditTransfer(x.p, false, d);
  assert.deepEqual(result, { action: 'convert', id: 'old-credit', newPayee: 'to-origin', candidate: x.p });
  assert.deepEqual(events, ['readState', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'shutdown']);
  assert.deepEqual(x.s, stateBefore);
  assert.deepEqual(x.ledger, ledgerBefore);
});

test('audited existing conversion returns its verified backup without reconversion', async () => {
  const x = existingFixture(), events: string[] = [];
  const api = {
    async sync() { events.push('sync'); }, async shutdown() { events.push('shutdown'); },
    async updateTransaction() { events.push('update'); },
  };
  const d = {
    async readState() { events.push('readState'); return structuredClone(x.ledger); },
    async requireRun() { events.push('requireRun'); return structuredClone(x.ledger); },
    async connect(syncId: string) { events.push(`connect:${syncId}`); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(x.s); },
    async backup() { events.push('backup'); return '/unexpected'; }, async json() { events.push('json'); },
    async save() { events.push('save'); },
  };
  assert.deepEqual(await convertHistoricalCreditTransfer(x.p, true, d), {
    action: 'existing', id: 'old-credit', legId: 'origin-leg', newPayee: 'to-origin', verified: true, backup: '/verified-backup',
  });
  assert.deepEqual(events, ['requireRun', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'shutdown']);
});

test('commit backs up and records pending before the update, verifies the reciprocal leg, then completes the audit', async () => {
  const x = fixture(), events: string[] = [], backup = '/backup/credit';
  const live = structuredClone(x.s);
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async updateTransaction(id: string, patch: { payee: string; category: null; notes: string }) {
      events.push('update');
      assert.equal(x.ledger.historicalCreditTransferConversions?.[id]?.status, 'pending');
      const credit = live.transactions.find(transaction => transaction.id === id);
      assert.ok(credit);
      Object.assign(credit, patch, { transfer_id: 'origin-leg' });
      live.transactions.push({
        id: 'origin-leg', account: 'origin', date: x.p.oldTransaction.date, amount: -x.p.oldTransaction.amount,
        payee: 'to-destination', category: null, imported_id: null, notes: x.p.notes, transfer_id: id,
      });
      live.balances.origin -= x.p.oldTransaction.amount;
    },
  };
  const d = {
    async readState() { events.push('readState'); return structuredClone(x.ledger); },
    async requireRun() { events.push('requireRun'); return structuredClone(x.ledger); },
    async connect(syncId: string) { events.push(`connect:${syncId}`); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(live); },
    async backup(_api: typeof api, currency: string, snapshot: Snapshot) {
      events.push('backup'); assert.equal(currency, 'CLP'); assert.deepEqual(snapshot, x.s); return backup;
    },
    async json(path: string, value: unknown) {
      events.push(`json:${path}`);
      if (path.endsWith('historical-credit-transfer.json')) assert.deepEqual(value, { candidate: x.p });
      else assert.deepEqual(value, live);
    },
    async save(value: Ledger) { events.push('save'); Object.assign(x.ledger, structuredClone(value)); },
  };
  const result = await convertHistoricalCreditTransfer(x.p, true, d);
  assert.deepEqual(result, { action: 'convert', id: 'old-credit', newPayee: 'to-origin', legId: 'origin-leg', verified: true, backup });
  assert.deepEqual(events, [
    'requireRun', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'backup',
    'json:/backup/credit/historical-credit-transfer.json', 'sync', 'snapshot', 'requireRun', 'save', 'update',
    'snapshot', 'sync', 'shutdown', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot',
    'json:/backup/credit/after.json', 'requireRun', 'save', 'shutdown',
  ]);
  assert.deepEqual(live.transactions[0], {
    ...x.p.oldTransaction, payee: 'to-origin', category: null, notes: x.p.notes, transfer_id: 'origin-leg',
  });
  assert.equal(live.transactions[1].transfer_id, 'old-credit');
  assert.equal(live.transactions.length, x.s.transactions.length + 1);
  assert.equal(live.balances.origin, -10_000_000);
  assert.equal(live.balances.destination, 10_000_000);
  const audit = x.ledger.historicalCreditTransferConversions?.['old-credit'];
  assert.equal(audit?.status, 'complete');
  assert.equal(audit?.legId, 'origin-leg');
  assert.equal(audit?.backup, backup);
  assert.equal(typeof audit?.verifiedAt, 'string');
});

test('pending audit rejects after snapshot and shutdown without backup or financial writes', async () => {
  const x = fixture(), events: string[] = [];
  x.ledger.historicalCreditTransferConversions = {
    'old-credit': { status: 'pending', candidate: structuredClone(x.p), backup: '/prior-backup' },
  };
  const api = {
    async sync() { events.push('sync'); }, async shutdown() { events.push('shutdown'); },
    async updateTransaction() { events.push('update'); },
  };
  const d = {
    async readState() { events.push('readState'); return structuredClone(x.ledger); },
    async requireRun() { events.push('requireRun'); return structuredClone(x.ledger); },
    async connect(syncId: string) { events.push(`connect:${syncId}`); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(x.s); },
    async backup() { events.push('backup'); return '/unexpected'; }, async json() { events.push('json'); },
    async save() { events.push('save'); },
  };
  await assert.rejects(convertHistoricalCreditTransfer(x.p, true, d), {
    name: 'AssertionError', code: 'ERR_ASSERTION', actual: 'pending', expected: 'complete', operator: 'strictEqual',
    generatedMessage: false,
  });
  assert.deepEqual(events, ['requireRun', 'connect:5c58e53d-be34-4968-b944-f5b3b8b3b874', 'snapshot', 'shutdown']);
});
