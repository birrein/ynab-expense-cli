import assert from 'node:assert/strict';
import test from 'node:test';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { replaceSplitInstallments } from './split-installment-replacement-operations.ts';

const makeFixture = () => {
  const children = [
    { id: 'child-1', is_parent: false, is_child: true, parent_id: 'original', account: 'card', category: 'food', amount: -2500000, payee: 'merchant', notes: 'groceries', date: '2025-08-28', imported_id: null, transfer_id: null, sort_order: 0, cleared: false, reconciled: false, schedule: null },
    { id: 'child-2', is_parent: false, is_child: true, parent_id: 'original', account: 'card', category: 'food', amount: -200000, payee: 'merchant', notes: 'coffee', date: '2025-08-28', imported_id: null, transfer_id: null, sort_order: -1, cleared: false, reconciled: false, schedule: null },
    { id: 'child-3', is_parent: false, is_child: true, parent_id: 'original', account: 'card', category: 'gear', amount: -3500000, payee: 'merchant', notes: 'equipment', date: '2025-08-28', imported_id: null, transfer_id: null, sort_order: -2, cleared: false, reconciled: false, schedule: null },
  ];
  const oldParent = { id: 'original', is_parent: true, is_child: false, parent_id: null, account: 'card', category: null, amount: -6200000, payee: 'merchant', notes: '#cuotas synthetic purchase', date: '2025-08-28', imported_id: null, transfer_id: null, sort_order: 100, cleared: false, reconciled: false, schedule: null, subtransactions: children };
  const candidate = {
    historicalSplitInstallmentReplacement: true as const, currency: 'CLP', oldParent, purchaseMessageId: 'a1b2c3d4',
    evidence: 'Synthetic receipt and three bank statements identify the same split purchase.',
    installments: [
      { number: 1, date: '2025-09-19', amount: -2066600, statementId: 'statement_1', sourceId: 'bank:synthetic:installment:1', allocations: [{ childId: 'child-1', amount: -833300 }, { childId: 'child-2', amount: -66600 }, { childId: 'child-3', amount: -1166700 }] },
      { number: 2, date: '2025-10-19', amount: -2066600, statementId: 'statement_2', sourceId: 'bank:synthetic:installment:2', allocations: [{ childId: 'child-1', amount: -833300 }, { childId: 'child-2', amount: -66700 }, { childId: 'child-3', amount: -1166600 }] },
      { number: 3, date: '2025-11-19', amount: -2066800, statementId: 'statement_3', sourceId: 'bank:synthetic:installment:3', allocations: [{ childId: 'child-1', amount: -833400 }, { childId: 'child-2', amount: -66700 }, { childId: 'child-3', amount: -1166700 }] },
    ],
  };
  const snapshot = {
    accounts: [{ id: 'card', closed: false, offbudget: false }], payees: [{ id: 'merchant', transfer_acct: null }],
    categories: [{ id: 'food', hidden: false, is_income: false }, { id: 'gear', hidden: false, is_income: false }],
    transactions: [structuredClone(oldParent), { ...structuredClone(oldParent), id: 'unrelated', is_parent: false, parent_id: null, account: 'other-account', category: 'food', amount: -1, date: '2025-01-01', subtransactions: [] }],
    rules: [{ id: 'unchanged-rule' }], schedules: [], balances: { card: -6200000, 'other-account': -1 },
  };
  return { candidate, snapshot };
};
const clone = <T>(value: T): T => structuredClone(value);
const canonicalForDiagnostic = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(canonicalForDiagnostic) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalForDiagnostic((value as Record<string, unknown>)[key])])) : value;
const deepEqualDiagnostic = (actual: unknown, expected: unknown, message: string): string => {
  try { assert.deepEqual(canonicalForDiagnostic(actual), canonicalForDiagnostic(expected), message); }
  catch (error) { assert.ok(error instanceof Error); return error.message; }
  assert.fail('Expected fixture values to differ');
};

function harness(initial: ReturnType<typeof makeFixture>['snapshot'], startingLedger: Record<string, unknown> = {}) {
  let live = clone(initial); let ledger = clone(startingLedger); let writes = 0; let backups = 0; let failUpdate = false;
  const events: string[] = []; const artifacts: Array<{ path: string; value: unknown }> = []; const connections: string[] = [];
  const api = {
    async sync() { events.push('sync'); }, async shutdown() { events.push('shutdown'); },
    async updateTransaction(id: string, change: Record<string, unknown>) {
      events.push(`update:${id}`); writes++;
      assert.equal((ledger.historicalSplitInstallmentReplacements as Record<string, { status: string }> | undefined)?.original?.status, 'pending');
      if (failUpdate) throw new Error('interrupted');
      const row = live.transactions.find(item => item.id === id); assert.ok(row); Object.assign(row, clone(change));
    },
    async addTransactions(account: string, rows: Array<Record<string, unknown>>, options: { runTransfers: boolean; learnCategories: boolean }) {
      events.push('addTransactions'); assert.equal(account, 'card'); assert.deepEqual(options, { runTransfers: false, learnCategories: false });
      assert.equal((ledger.historicalSplitInstallmentReplacements as Record<string, { status: string }> | undefined)?.original?.status, 'pending');
      for (const row of rows) {
        writes++; const id = `new-parent-${writes}`; const date = row.date as string;
        const subtransactions = (row.subtransactions as Array<Record<string, unknown>>).map((child, index) => ({
          ...clone(child), id: `${id}-child-${index + 1}`, is_child: true, is_parent: false, parent_id: id,
          account, date, transfer_id: null, schedule: null, reconciled: false, cleared: false,
        }));
        live.transactions.push({ ...clone(row), id, account, is_child: false, parent_id: null, transfer_id: null, reconciled: false, schedule: null, subtransactions } as typeof live.transactions[number]);
      }
    },
  };
  const ports = {
    async connect(syncId: string) { events.push('connect'); connections.push(syncId); return { api }; },
    async snapshot(received: typeof api) { assert.equal(received, api); events.push('snapshot'); return clone(live); },
    async readState() { events.push('readState'); return clone(ledger); },
    async requireRun() { events.push('requireRun'); return clone(ledger); },
    async save(value: Record<string, unknown>) { events.push('save'); ledger = clone(value); },
    async backup(received: typeof api, currency: string, before: typeof initial) {
      assert.equal(received, api); assert.equal(currency, 'CLP'); assert.deepEqual(before, initial); backups++; events.push('backup'); return '/synthetic/backup';
    },
    async json(path: string, value: unknown) { events.push(path.endsWith('/after.json') ? 'after-artifact' : 'candidate-artifact'); artifacts.push({ path, value: clone(value) }); },
    today() { return '2026-11-06'; },
  };
  return { ports, events, artifacts, connections, get live() { return live; }, get ledger() { return ledger; }, get writes() { return writes; }, get backups() { return backups; }, interruptUpdate() { failUpdate = true; } };
}

test('preview, commit, verified readback, and completed retry preserve exact effects and IDs', async () => {
  const { candidate, snapshot } = makeFixture(); const h = harness(snapshot); const before = clone(snapshot);
  assert.deepEqual(await replaceSplitInstallments(candidate, false, h.ports), {
    action: 'replace', id: 'original', allocations: candidate.installments.map(({ number, date, amount, allocations }) => ({ number, date, amount, allocations })), candidate,
  });
  assert.deepEqual(h.events, ['readState', 'connect', 'snapshot', 'shutdown']); assert.deepEqual(h.live, before); assert.deepEqual(h.ledger, {});
  h.events.length = 0;
  const result = await replaceSplitInstallments(candidate, true, h.ports);
  assert.equal(result.action, 'replace'); assert.equal(result.id, 'original'); assert.equal(result.verified, true); assert.equal(result.backup, '/synthetic/backup');
  const ids = result.ids as string[]; assert.deepEqual(ids, ['original', 'new-parent-2', 'new-parent-3']);
  assert.equal(new Set(ids).size, 3); assert.equal(h.writes, 3); assert.equal(h.backups, 1);
  assert.deepEqual(h.connections, [BUDGETS.CLP.syncId, BUDGETS.CLP.syncId, BUDGETS.CLP.syncId]);
  assert.deepEqual(h.events, ['requireRun', 'connect', 'snapshot', 'backup', 'candidate-artifact', 'sync', 'snapshot', 'requireRun', 'save', 'update:original', 'snapshot', 'requireRun', 'addTransactions', 'sync', 'shutdown', 'connect', 'snapshot', 'after-artifact', 'requireRun', 'save', 'shutdown']);
  const first = h.live.transactions.find(row => row.id === 'original')!;
  assert.deepEqual(first.subtransactions.map(child => child.id), ['child-1', 'child-2', 'child-3']);
  assert.equal(first.date, candidate.installments[0]!.date); assert.equal(first.amount, candidate.installments[0]!.amount);
  assert.equal(first.imported_id, candidate.installments[0]!.sourceId); assert.equal(first.notes, `${candidate.oldParent.notes}\nCuota 1/3; distribución proporcional de artículos.\nhttps://mail.google.com/mail/u/0/#all/${candidate.purchaseMessageId}\nhttps://drive.google.com/file/d/${candidate.installments[0]!.statementId}/view\nsource=${candidate.installments[0]!.sourceId}`);
  for (const [index, row] of h.live.transactions.entries()) {
    if (row.id === 'original' || row.id === 'unrelated') continue;
    const installment = candidate.installments[index - 1]!; assert.equal(row.date, installment.date); assert.equal(row.amount, installment.amount);
    assert.equal(row.imported_id, installment.sourceId); assert(row.subtransactions.every(child => child.id !== 'child-1' && child.id !== 'child-2' && child.id !== 'child-3'));
    assert.deepEqual(row.subtransactions.map(child => ({ amount: child.amount, category: child.category, payee: child.payee, notes: child.notes })), candidate.oldParent.subtransactions.map((child, childIndex) => ({ amount: installment.allocations[childIndex]!.amount, category: child.category, payee: child.payee, notes: child.notes })));
    assert.equal(row.is_parent, true); assert.equal(row.is_child, false); assert.equal(row.parent_id, null); assert.equal(row.transfer_id, null); assert.equal(row.schedule, null); assert.equal(row.reconciled, false); assert.equal(row.cleared, false);
  }
  assert.equal(h.live.transactions.reduce((sum, row) => sum + row.amount, 0), before.transactions.reduce((sum, row) => sum + row.amount, 0));
  assert.equal(h.live.transactions.length, before.transactions.length + 2);
  assert.deepEqual(h.live.transactions.find(row => row.id === 'unrelated'), before.transactions.find(row => row.id === 'unrelated'));
  for (const key of ['accounts', 'payees', 'categories', 'rules', 'schedules', 'balances'] as const) assert.deepEqual(h.live[key], before[key]);
  const pending = h.ledger.historicalSplitInstallmentReplacements as Record<string, { status: string; candidate: unknown; backup: string; verifiedAt?: string }>;
  assert.equal(pending.original!.status, 'complete'); assert.deepEqual(pending.original!.candidate, candidate); assert.equal(pending.original!.backup, '/synthetic/backup');
  assert.match(pending.original!.verifiedAt!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.deepEqual(h.artifacts.map(item => item.path), ['/synthetic/backup/historical-split-installment-replacement.json', '/synthetic/backup/after.json']);
  assert.deepEqual(h.artifacts[0]!.value, { candidate }); assert.deepEqual(h.artifacts[1]!.value, h.live);
  const writes = h.writes; h.events.length = 0;
  assert.equal((await replaceSplitInstallments(candidate, true, h.ports)).action, 'existing');
  assert.equal(h.writes, writes); assert.equal(h.backups, 1); assert.deepEqual(h.events, ['requireRun', 'connect', 'snapshot', 'shutdown']);
  assert.deepEqual(h.connections, [BUDGETS.CLP.syncId, BUDGETS.CLP.syncId, BUDGETS.CLP.syncId, BUDGETS.CLP.syncId]);
});

test('pending audit, source ownership, unsupported budget, and backup failure reject before writes', async () => {
  const { candidate, snapshot } = makeFixture();
  const pending = harness(snapshot, { historicalSplitInstallmentReplacements: { original: { status: 'pending' } } });
  await assert.rejects(replaceSplitInstallments(candidate, true, pending.ports), { message: 'Pending replacement requires manual investigation' });
  assert.equal(pending.writes, 0); assert.equal(pending.backups, 0); assert.deepEqual(pending.events, ['requireRun', 'connect', 'snapshot', 'shutdown']);
  const unsupported = harness(snapshot); const badCurrency = { ...candidate, currency: 'EUR' } as typeof candidate;
  await assert.rejects(replaceSplitInstallments(badCurrency, true, unsupported.ports), { message: 'Unsupported budget' });
  assert.deepEqual(unsupported.events, []); assert.equal(unsupported.writes, 0);
  const backup = harness(snapshot); backup.ports.backup = async () => { backup.events.push('backup-failed'); throw new Error('backup failed'); };
  await assert.rejects(replaceSplitInstallments(candidate, true, backup.ports), { message: 'backup failed' });
  assert.deepEqual(backup.events, ['requireRun', 'connect', 'snapshot', 'backup-failed', 'shutdown']); assert.equal(backup.writes, 0); assert.deepEqual(backup.ledger, {});
});

test('pre-write snapshot drift keeps the audit and transactions unchanged', async () => {
  const { candidate, snapshot } = makeFixture(); const h = harness(snapshot); const before = clone(h.live);
  const originalSnapshot = h.ports.snapshot.bind(h.ports); let reads = 0;
  h.ports.snapshot = async api => { const value = await originalSnapshot(api); reads++; if (reads === 2) value.balances.card = value.balances.card! + 1; return value; };
  const changedSnapshot = clone(snapshot); changedSnapshot.balances.card++;
  const expectedMessage = deepEqualDiagnostic(changedSnapshot, snapshot, 'Budget changed before replacement');
  await assert.rejects(replaceSplitInstallments(candidate, true, h.ports), { name: 'AssertionError', message: expectedMessage });
  assert.deepEqual(h.live, before); assert.deepEqual(h.ledger, {}); assert.equal(h.writes, 0);
  assert.equal(h.events.filter(event => event === 'save').length, 0); assert.equal(h.artifacts.length, 1);
  assert.deepEqual(h.events.slice(-1), ['shutdown']);
});

test('interrupted first update leaves durable pending audit and refuses automatic retry', async () => {
  const { candidate, snapshot } = makeFixture(); const h = harness(snapshot);
  h.interruptUpdate();
  await assert.rejects(replaceSplitInstallments(candidate, true, h.ports), { message: 'interrupted' });
  assert.equal(h.writes, 1); assert.equal((h.ledger.historicalSplitInstallmentReplacements as Record<string, { status: string }>).original!.status, 'pending');
  assert.deepEqual(h.events, ['requireRun', 'connect', 'snapshot', 'backup', 'candidate-artifact', 'sync', 'snapshot', 'requireRun', 'save', 'update:original', 'shutdown']);
  await assert.rejects(replaceSplitInstallments(candidate, true, h.ports), { message: 'Pending replacement requires manual investigation' });
  assert.equal(h.backups, 1); assert.deepEqual(h.events.slice(-4), ['requireRun', 'connect', 'snapshot', 'shutdown']);
});

test('readback drift preserves pending audit and withholds after artifact and completion', async () => {
  const { candidate, snapshot } = makeFixture(); const h = harness(snapshot);
  const originalSnapshot = h.ports.snapshot.bind(h.ports); let reads = 0;
  h.ports.snapshot = async api => { const value = await originalSnapshot(api); reads++; if (reads === 4) value.rules.push({ id: 'unexpected-rule' }); return value; };
  const changedRules = [...snapshot.rules, { id: 'unexpected-rule' }];
  const expectedMessage = deepEqualDiagnostic(changedRules, snapshot.rules, 'Unrelated rules changed');
  await assert.rejects(replaceSplitInstallments(candidate, true, h.ports), { name: 'AssertionError', message: expectedMessage });
  assert.equal((h.ledger.historicalSplitInstallmentReplacements as Record<string, { status: string }>).original!.status, 'pending');
  assert.equal(h.artifacts.some(item => item.path.endsWith('/after.json')), false); assert.equal(h.events.filter(event => event === 'save').length, 1);
  assert.deepEqual(h.events.slice(-2), ['snapshot', 'shutdown']);
});
