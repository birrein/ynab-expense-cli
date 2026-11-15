import test from 'node:test';
import assert from 'node:assert/strict';
import { convertPaymentTransfer } from '../adapters/payment-transfer-adapter.ts';
import type { PaymentTransferCandidate, PaymentTransferSnapshot, PaymentTransferTransaction } from '../domain/payment-transfer-policy.ts';

const candidate: PaymentTransferCandidate = {
  paymentTransferConversion: true, currency: 'CLP', transactionId: 'payment', account: 'origin', destination: 'card',
  date: '2026-07-02', statementDate: '2026-07-03', amount: -100, oldPayee: 'ordinary', oldCategory: 'expense',
  importedId: 'source-id', oldNotes: 'original note', driveFileIds: ['statement-one-123', 'statement-two-456'],
  evidence: 'Both statements show the principal payment.',
};
const original: PaymentTransferTransaction = {
  id: 'payment', account: 'origin', date: candidate.date, amount: candidate.amount, payee: candidate.oldPayee,
  category: candidate.oldCategory, imported_id: candidate.importedId, notes: candidate.oldNotes, transfer_id: null,
};
const initialSnapshot = (): PaymentTransferSnapshot => ({
  accounts: [{ id: 'origin' }, { id: 'card' }],
  payees: [{ id: 'to-origin', transfer_acct: 'origin' }, { id: 'to-card', transfer_acct: 'card' }],
  categories: [], rules: [], schedules: [], balances: { origin: -100, card: 0 }, transactions: [structuredClone(original)],
});

function harness() {
  let live = initialSnapshot();
  let ledger: Record<string, unknown> = {};
  const events: string[] = [];
  const api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async updateTransaction(id: string, patch: { payee: string; category: null }) {
      assert.equal(id, 'payment');
      assert.deepEqual(patch, { payee: 'to-card', category: null });
      events.push('update');
      const payment = live.transactions.find(transaction => transaction.id === id);
      assert(payment);
      Object.assign(payment, patch, { transfer_id: 'reciprocal' });
      live.transactions.push({ id: 'reciprocal', account: 'card', date: candidate.date, amount: 100,
        payee: 'to-origin', category: null, imported_id: null, notes: candidate.oldNotes, transfer_id: id });
      live.balances.card = 100;
    },
  };
  const ports = {
    async connect() { events.push('connect'); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(live); },
    async backup() { events.push('backup'); return '/backup'; },
    async json(path: string) { events.push(path.endsWith('/after.json') ? 'after' : 'before'); },
    async readState() { events.push('read'); return structuredClone(ledger); },
    async requireRun() { events.push('lease'); return structuredClone(ledger); },
    async save(value: Record<string, unknown>) { ledger = structuredClone(value); events.push('audit'); },
  };
  return { ports, events, get live() { return live; }, get ledger() { return ledger; } };
}

test('payment transfer preview returns only the established plan fields without writes', async () => {
  const h = harness();
  const result = await convertPaymentTransfer(candidate, false, h.ports);
  assert.deepEqual(result, { action: 'convert', id: 'payment', newPayee: 'to-card', candidate });
  assert.deepEqual(h.events, ['read', 'connect', 'snapshot', 'shutdown']);
});

test('adapter preserves a method receiver for ordinary dependency objects', async () => {
  const h = harness();
  const d: typeof h.ports = {
    ...h.ports,
    async readState() {
      assert.equal(this, d);
      return h.ports.readState();
    },
  };
  const result = await convertPaymentTransfer(candidate, false, d);
  assert.deepEqual(result, { action: 'convert', id: 'payment', newPayee: 'to-card', candidate });
  assert.deepEqual(h.events, ['read', 'connect', 'snapshot', 'shutdown']);
});

test('adapter preserves inherited dependency methods', async () => {
  const h = harness();
  const d = Object.create(h.ports) as typeof h.ports;
  const result = await convertPaymentTransfer(candidate, false, d);
  assert.deepEqual(result, { action: 'convert', id: 'payment', newPayee: 'to-card', candidate });
  assert.deepEqual(h.events, ['read', 'connect', 'snapshot', 'shutdown']);
});

test('adapter reads dependency getters only when the operation reaches that port', async () => {
  const h = harness();
  const reads: (string | undefined)[] = [];
  const d = { ...h.ports };
  Object.defineProperty(d, 'snapshot', {
    enumerable: true,
    get() {
      reads.push(h.events.at(-1));
      return h.ports.snapshot;
    },
  });
  const result = await convertPaymentTransfer(candidate, false, d);
  assert.deepEqual(result, { action: 'convert', id: 'payment', newPayee: 'to-card', candidate });
  assert.deepEqual(reads, ['connect']);
  assert.deepEqual(h.events, ['read', 'connect', 'snapshot', 'shutdown']);
});

test('existing linked transfer requires matching completed audit and omits conversion-only fields', async () => {
  const h = harness();
  const linked = h.live.transactions[0];
  Object.assign(linked, { payee: 'to-card', category: null, transfer_id: 'reciprocal' });
  h.live.transactions.push({ id: 'reciprocal', account: 'card', date: candidate.date, amount: 100,
    payee: 'to-origin', category: null, imported_id: null, notes: candidate.oldNotes, transfer_id: 'payment' });
  h.live.balances.card = 100;
  h.ledger.paymentTransferConversions = { payment: { candidate, legId: 'reciprocal', backup: '/backup', verifiedAt: '2026-07-04T00:00:00Z' } };
  const result = await convertPaymentTransfer(candidate, false, h.ports);
  assert.deepEqual(result, { action: 'existing', id: 'payment', legId: 'reciprocal', newPayee: 'to-card', candidate });
});

test('converted transaction without completed audit is refused on retry without writes', async () => {
  const h = harness();
  Object.assign(h.live.transactions[0], { payee: 'to-card', category: null, transfer_id: 'reciprocal' });
  await assert.rejects(convertPaymentTransfer(candidate, true, h.ports), /Converted payment without completed audit/);
  assert.equal(h.events.includes('backup'), false);
  assert.equal(h.events.includes('update'), false);
  assert.equal(h.events.filter(event => event === 'connect').length, 1);
  assert.equal(h.live.transactions.length, 1);
});

test('source, identity, duplicate, and unsupported-budget guards reject before backup or update', async () => {
  const mutations = [
    { candidate: { ...candidate, oldNotes: 'changed' } },
    { candidate: { ...candidate, importedId: 'other-source' } },
    { candidate: { ...candidate, driveFileIds: ['statement-one-123'] } },
    { candidate: { ...candidate, transactionId: 'missing-payment' } },
    { candidate: { ...candidate, statementDate: '2026-07-05' } },
    { candidate: { ...candidate, oldPayee: 'another-payee' } },
    { candidate: { ...candidate, currency: 'NOT_A_BUDGET' } },
    { ledger: { records: { source: { transactionId: 'payment' } } } },
    { snapshot: (snapshot: ReturnType<typeof initialSnapshot>) => snapshot.transactions.push({ id: 'other', account: 'card', date: candidate.date, amount: 100 }) },
  ];
  for (const mutation of mutations) {
    const h = harness();
    if (mutation.snapshot) mutation.snapshot(h.live);
    if (mutation.ledger) Object.assign(h.ledger, mutation.ledger);
    await assert.rejects(convertPaymentTransfer(mutation.candidate ?? candidate, true, h.ports));
    assert.equal(h.events.includes('backup'), false);
    assert.equal(h.events.includes('update'), false);
  }
});

test('commit backs up before update, polls, shuts down, reconnects, verifies readback, and completes audit', async () => {
  const h = harness();
  const result = await convertPaymentTransfer(candidate, true, h.ports);
  assert.equal(result.verified, true);
  assert.equal(result.legId, 'reciprocal');
  assert(h.events.indexOf('backup') < h.events.indexOf('update'));
  assert(h.events.indexOf('shutdown') < h.events.lastIndexOf('connect'));
  assert(h.events.indexOf('update') < h.events.indexOf('after'));
  assert(h.events.indexOf('after') < h.events.indexOf('audit'));
  assert.equal((h.ledger.paymentTransferConversions as Record<string, { legId: string }>).payment.legId, 'reciprocal');
  assert.deepEqual(h.events, ['lease', 'connect', 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'lease', 'update', 'snapshot', 'sync', 'shutdown', 'connect', 'snapshot', 'after', 'lease', 'audit', 'shutdown']);
  const eventCount = h.events.filter(event => event === 'update').length;
  const retry = await convertPaymentTransfer(candidate, true, h.ports);
  assert.equal(retry.action, 'existing');
  assert.equal(h.events.filter(event => event === 'update').length, eventCount);
});
