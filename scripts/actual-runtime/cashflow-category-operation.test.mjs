import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyCashflowCategory } from './domain/cashflow-category-policy.ts';
import { resolveCashflowCategory } from './application/resolve-cashflow-category.ts';

const transaction = {
  id: 'tx', account: 'a', date: '2025-04-01', amount: -1800000, payee: 'p',
  category: null, imported_id: 'bank:x', notes: 'Pendiente.\nsource=bank:x',
  is_parent: false, is_child: false, transfer_id: null, reconciled: false,
  schedule: null, subtransactions: [],
};
const candidate = {
  cashflowCategoryResolution: true, currency: 'CLP', sourceId: 'bank:x',
  oldTransaction: transaction, oldText: 'Pendiente.', newText: 'Bus confirmado.',
  evidence: 'Boleta y cartola identifican el bus de acercamiento.', category: 'g',
};
const snapshot = () => ({
  accounts: [{ id: 'a' }], categories: [{ id: 'g' }], transactions: [structuredClone(transaction)],
  balances: { a: -1800000 }, payees: [], rules: [], schedules: [],
});
const ledger = () => ({ cashflows: { 'bank:x': {
  id: 'tx', type: 'expense', currency: 'CLP', account: 'a', date: transaction.date,
  amount: transaction.amount, category: null, status: 'review', verifiedAt: 'x',
} } });

test('cashflow category policy validates identity and preserves protected note provenance', () => {
  const result = classifyCashflowCategory(candidate, snapshot(), ledger(), ['CLP', 'USD']);
  assert.deepEqual(result, { action: 'resolve', id: 'tx', newNotes: 'Bus confirmado.\nsource=bank:x', category: 'g' });
  for (const changed of [
    { ...candidate, oldText: 'source=bank:x' },
    { ...candidate, category: 'absent' },
    { ...candidate, oldTransaction: { ...transaction, amount: transaction.amount - 1 } },
  ]) assert.throws(() => classifyCashflowCategory(changed, snapshot(), ledger(), ['CLP', 'USD']));
});

function applicationFixture() {
  const events = [];
  let live = snapshot();
  let storedLedger = ledger();
  let connectionCount = 0;
  const api = {
    async shutdown() { events.push('shutdown'); },
    async sync() { events.push('sync'); },
    async updateTransaction(id, changes) {
      events.push('update');
      assert.equal(id, transaction.id);
      Object.assign(live.transactions[0], changes);
    },
    async getTransactions() { events.push('get-transactions'); return structuredClone(live.transactions); },
  };
  const ports = {
    supportedCurrencies: ['CLP', 'USD'],
    budgetSyncId: currency => ({ CLP: 'clp-budget', USD: 'usd-budget' })[currency],
    async connect(syncId) { events.push(`connect:${syncId}`); connectionCount++; return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(live); },
    async backup() { events.push('backup'); return '/backup'; },
    async json(path) { events.push(path.endsWith('/after.json') ? 'write-after' : 'write-intent'); },
    async readState() { events.push('read-state'); return structuredClone(storedLedger); },
    async requireRun() { events.push('require-run'); return structuredClone(storedLedger); },
    async save(value) { events.push('save-ledger'); storedLedger = structuredClone(value); },
  };
  return { events, ports, get storedLedger() { return storedLedger; }, get connectionCount() { return connectionCount; } };
}

test('cashflow category preview is read-only and returns the candidate unchanged', async () => {
  const fixture = applicationFixture();

  const result = await resolveCashflowCategory(candidate, false, fixture.ports);

  assert.deepEqual(result, { ...classifyCashflowCategory(candidate, snapshot(), ledger(), ['CLP', 'USD']), candidate });
  assert.deepEqual(fixture.events, ['read-state', 'connect:clp-budget', 'snapshot', 'shutdown']);
  assert.equal(fixture.connectionCount, 1);
  assert.equal(fixture.storedLedger.cashflowCategoryResolutions, undefined);
});

test('cashflow category commit backs up, writes, verifies, persists audit, and retries without another write', async () => {
  const fixture = applicationFixture();

  const first = await resolveCashflowCategory(candidate, true, fixture.ports);
  assert.deepEqual(first, {
    action: 'resolve', id: 'tx', newNotes: 'Bus confirmado.\nsource=bank:x', category: 'g',
    verified: true, backup: '/backup',
  });
  assert.equal(first.verified, true);
  assert.equal(first.backup, '/backup');
  assert.deepEqual(fixture.events, [
    'require-run', 'connect:clp-budget', 'snapshot', 'backup', 'write-intent', 'sync',
    'snapshot', 'require-run', 'update', 'get-transactions', 'sync', 'shutdown',
    'connect:clp-budget', 'snapshot', 'write-after', 'require-run', 'save-ledger', 'shutdown',
  ]);
  assert.deepEqual(fixture.storedLedger.cashflowCategoryResolutions.tx.candidate, candidate);
  assert.equal(fixture.storedLedger.cashflows['bank:x'].status, 'registered');

  fixture.events.length = 0;
  const retry = await resolveCashflowCategory(candidate, true, fixture.ports);
  assert.deepEqual(retry, { action: 'existing', id: 'tx', verified: true, backup: '/backup' });
  assert.deepEqual(fixture.events, ['require-run', 'connect:clp-budget', 'snapshot', 'shutdown']);
});
