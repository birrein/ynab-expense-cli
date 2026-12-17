import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileMarketplaceSaleTransfer, type MarketplaceSaleTransferApi, type MarketplaceSaleTransferPorts } from './marketplace-sale-transfer-operations.ts';
import type { MarketplaceSaleTransferCandidate, MarketplaceSaleTransferLedger, MarketplaceSaleTransferSnapshot } from '../domain/marketplace-sale-transfer-policy.ts';

function fixture() {
  const candidate: MarketplaceSaleTransferCandidate = { marketplaceSaleTransfer: true, currency: 'CLP',
    oldTransaction: { id: 'credit', account: 'bank', date: '2024-08-08', amount: 3830000, payee: 'merchant',
      category: 'fees', imported_id: null, notes: 'Sale item', is_parent: false, is_child: false, transfer_id: null,
      reconciled: false, cleared: false, schedule: null }, originAccount: 'wallet', settlementDate: '2024-08-07',
    incomeCategory: 'income', incomePayee: 'merchant', settlementSource: 'bank:wallet:sale:83700325849',
    transferSource: 'bank:wallet:transfer:84773342520', saleMessageId: '191014f0697fb67b',
    transferMessageId: '1913316d96b354a1', walletStatementId: 'walletStatement1', bankStatementId: 'bankStatement123',
    paymentReference: '83700325849', evidence: 'Sale and independent account statements confirm settlement and own-account transfer.' };
  const before: MarketplaceSaleTransferSnapshot = { accounts: [{ id: 'wallet', closed: false, offbudget: false },
    { id: 'bank', closed: false, offbudget: false }], categories: [{ id: 'income', is_income: true, hidden: false }],
    payees: [{ id: 'merchant', name: 'Market' }, { id: 'toWallet', transfer_acct: 'wallet' },
      { id: 'toBank', transfer_acct: 'bank' }], transactions: [structuredClone(candidate.oldTransaction)],
    balances: { wallet: 0, bank: 3830000 }, rules: [], schedules: [] };
  const ledger: MarketplaceSaleTransferLedger = { records: {}, cashflows: {} };
  let live = structuredClone(before);
  const events: unknown[][] = [];
  const api: MarketplaceSaleTransferApi = {
    sync: async () => { events.push(['sync']); },
    shutdown: async () => { events.push(['shutdown']); },
    addTransactions: async (account, rows, options) => {
      events.push(['add', account, structuredClone(rows), options]);
      live.transactions.push({ id: 'incomeTx', account, ...structuredClone(rows[0]), is_parent: false, is_child: false,
        transfer_id: null, reconciled: false, schedule: null } as MarketplaceSaleTransferSnapshot['transactions'][number]);
    },
    updateTransaction: async (id, updates) => {
      events.push(['update', id, structuredClone(updates)]);
      const credit = live.transactions.find(row => row.id === id)!;
      Object.assign(credit, updates, { transfer_id: 'originLeg' });
      live.transactions.push({ id: 'originLeg', account: 'wallet', date: credit.date, amount: -Number(credit.amount),
        payee: 'toBank', category: null, transfer_id: id, imported_id: null, notes: credit.notes,
        is_parent: false, is_child: false, reconciled: false, schedule: null });
    },
  };
  const saved: MarketplaceSaleTransferLedger[] = [];
  const artifacts: Array<[string, unknown]> = [];
  let connects = 0, backups = 0;
  const ports: MarketplaceSaleTransferPorts = {
    budgets: { CLP: { syncId: 'synthetic-budget' } },
    requireRun: async () => { events.push(['requireRun']); return ledger; },
    readState: async () => { events.push(['readState']); return ledger; },
    connect: async syncId => { events.push(['connect', syncId]); connects++; return { api }; },
    snapshot: async () => { events.push(['snapshot']); return structuredClone(live); },
    backup: async (_api, currency, snapshot) => { events.push(['backup', currency]); backups++; assert.deepEqual(snapshot, before); return '/backup'; },
    json: async (path, value) => { events.push(['json', path]); artifacts.push([path, structuredClone(value)]); },
    save: async value => { events.push(['save', structuredClone(value)]); saved.push(structuredClone(value)); },
  };
  return { candidate, before, ledger, live: () => live, events, api, ports, saved, artifacts,
    counts: () => ({ connects, backups }) };
}

test('previews without side effects and commits the exact pending-to-complete lifecycle', async () => {
  const f = fixture();
  const preview = await reconcileMarketplaceSaleTransfer(f.candidate, false, f.ports);
  assert.equal(preview.action, 'reconcile'); assert.match(String(preview.planHash), /^[a-f0-9]{64}$/);
  assert.deepEqual(f.events.map(event => event[0]), ['readState', 'connect', 'snapshot', 'shutdown']);
  assert.equal(f.saved.length, 0); assert.equal(f.artifacts.length, 0); assert.equal(f.counts().backups, 0);
  f.ports.expectedPlan = String(preview.planHash);
  const result = await reconcileMarketplaceSaleTransfer(f.candidate, true, f.ports);
  assert.deepEqual(result, { action: 'reconcile', id: 'credit', incomeAmount: 3830000, transferPayee: 'toWallet',
    destinationPayee: 'toBank', incomeId: 'incomeTx', legId: 'originLeg', verified: true, backup: '/backup' });
  assert.deepEqual(f.events.filter(event => event[0] === 'add')[0], ['add', 'wallet', [{ date: '2024-08-07', amount: 3830000,
    payee: 'merchant', category: 'income', imported_id: 'bank:wallet:sale:83700325849',
    notes: 'Sale and independent account statements confirm settlement and own-account transfer.\nhttps://mail.google.com/mail/u/0/#all/191014f0697fb67b\nhttps://drive.google.com/file/d/walletStatement1/view\npaymentReference=83700325849\nsource=bank:wallet:sale:83700325849', cleared: false }],
    { runTransfers: false, learnCategories: false }]);
  assert.deepEqual(f.events.filter(event => event[0] === 'update')[0], ['update', 'credit', { payee: 'toWallet', category: null,
    notes: 'Sale item\nhttps://mail.google.com/mail/u/0/#all/1913316d96b354a1\nhttps://drive.google.com/file/d/bankStatement123/view\nhttps://drive.google.com/file/d/walletStatement1/view\nsource=bank:wallet:transfer:84773342520' }]);
  const firstWrite = f.events.findIndex(event => event[0] === 'add');
  assert.equal(f.events.findIndex(event => event[0] === 'save') < firstWrite, true);
  assert.deepEqual(f.saved[0].marketplaceSaleTransfers?.credit, { status: 'pending', candidate: f.candidate, backup: '/backup' });
  assert.equal(f.saved[1].marketplaceSaleTransfers?.credit?.status, 'complete');
  assert.deepEqual(f.artifacts.map(([path]) => path), ['/backup/marketplace-sale-transfer.json', '/backup/after.json']);
  assert.deepEqual(f.live().balances, f.before.balances); assert.equal(f.live().transactions.length, f.before.transactions.length + 2);
  assert.deepEqual(f.events.filter(event => event[0] === 'connect'), [['connect', 'synthetic-budget'],
    ['connect', 'synthetic-budget'], ['connect', 'synthetic-budget']]);
});

test('rejects stale preview before backup/write, and interruption leaves a pending reservation that blocks retry', async () => {
  const stale = fixture();
  await assert.rejects(reconcileMarketplaceSaleTransfer(stale.candidate, true, stale.ports), /Preview missing or changed/);
  assert.equal(stale.counts().backups, 0); assert.equal(stale.events.some(event => event[0] === 'add'), false);
  assert.deepEqual(stale.ledger, { records: {}, cashflows: {} });

  const interrupted = fixture();
  interrupted.ports.expectedPlan = String((await reconcileMarketplaceSaleTransfer(interrupted.candidate, false, interrupted.ports)).planHash);
  interrupted.api.addTransactions = async () => { throw new Error('interrupted'); };
  await assert.rejects(reconcileMarketplaceSaleTransfer(interrupted.candidate, true, interrupted.ports), /interrupted/);
  assert.equal(interrupted.ledger.marketplaceSaleTransfers?.credit?.status, 'pending');
  assert.equal(interrupted.events.some(event => event[0] === 'update'), false);
  await assert.rejects(reconcileMarketplaceSaleTransfer(interrupted.candidate, true, interrupted.ports), /Pending operation requires investigation/);
  assert.equal(interrupted.events.filter(event => event[0] === 'add').length, 0);
  assert.deepEqual(interrupted.counts(), { connects: 3, backups: 1 });
});

test('completed retry verifies existing state without another backup or financial write', async () => {
  const f = fixture(); const preview = await reconcileMarketplaceSaleTransfer(f.candidate, false, f.ports);
  f.ports.expectedPlan = String(preview.planHash);
  await reconcileMarketplaceSaleTransfer(f.candidate, true, f.ports);
  const writes = f.events.filter(event => event[0] === 'add' || event[0] === 'update').length;
  const backups = f.counts().backups;
  const retry = await reconcileMarketplaceSaleTransfer(f.candidate, true, f.ports);
  assert.deepEqual(retry, { action: 'existing', id: 'credit', incomeAmount: 3830000, transferPayee: 'toWallet',
    destinationPayee: 'toBank', incomeId: 'incomeTx', legId: 'originLeg', verified: true, backup: '/backup' });
  assert.equal(f.events.filter(event => event[0] === 'add' || event[0] === 'update').length, writes);
  assert.equal(f.counts().backups, backups);
});

test('stale preview preserves the legacy full assertion diagnostic without side effects', async () => {
  const f = fixture();
  f.ports.expectedPlan = '0'.repeat(64);
  const before = structuredClone({ candidate: f.candidate, ledger: f.ledger, live: f.live() });
  await assert.rejects(reconcileMarketplaceSaleTransfer(f.candidate, true, f.ports), {
    name: 'AssertionError', message: 'Preview missing or changed',
    code: 'ERR_ASSERTION', actual: false, expected: true, operator: '==', generatedMessage: false,
  });
  assert.deepEqual({ candidate: f.candidate, ledger: f.ledger, live: f.live() }, before);
  assert.equal(f.counts().backups, 0);
  assert.deepEqual(f.saved, []);
  assert.deepEqual(f.artifacts, []);
  assert.equal(f.events.some(event => event[0] === 'add' || event[0] === 'update' || event[0] === 'sync'), false);
});
