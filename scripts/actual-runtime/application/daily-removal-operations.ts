import assert from 'node:assert/strict';
export interface DailyRemovalCandidate extends Record<string, unknown> {
  currency: string;
  account: string;
  date: string;
  amount: number;
  payeeName: string;
  transactionId: string;
  sourceId: string;
  sourceIds: string[];
  evidence: string;
  notes: string;
}

export interface DailyRemovalBudget { syncId: string }
export interface DailyRemovalTransaction extends Record<string, unknown> {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string;
  imported_id?: string | null;
  notes?: string | null;
  is_parent?: boolean;
  is_child?: boolean;
  transfer_id?: string | null;
  subtransactions?: unknown[];
}
export interface DailyRemovalSnapshot {
  accounts: unknown[];
  transactions: DailyRemovalTransaction[];
  payees: Array<{ id: string; name?: string }>;
  balances: Record<string, number>;
  categories: unknown[];
  rules: unknown[];
  schedules: unknown[];
  [key: string]: unknown;
}
export interface DailyRemovalLedger extends Record<string, unknown> {
  records: Record<string, unknown>;
}
export interface DailyRemovalApi {
  deleteTransaction(id: string): Promise<unknown>;
  sync(): Promise<unknown>;
  shutdown(): Promise<void>;
}

export interface DailyRemovalDependencies {
  BUDGETS: Readonly<Record<string, DailyRemovalBudget>>;
  requireRun(): Promise<DailyRemovalLedger>;
  state(): Promise<DailyRemovalLedger>;
  assertNoPendingCrossCurrencyDebt(state: DailyRemovalLedger): void;
  connect(syncId: string): Promise<{ api: DailyRemovalApi }>;
  snapshot(api: DailyRemovalApi): Promise<DailyRemovalSnapshot>;
  backup(api: DailyRemovalApi, currency: string, before: DailyRemovalSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<unknown>;
  equal(actual: unknown, expected: unknown, message: string): void;
  save(state: DailyRemovalLedger): Promise<unknown>;
  reservedStatementCreditConflict(candidate: DailyRemovalCandidate, state: DailyRemovalLedger): boolean;
  hasPendingMixedSplit(state: DailyRemovalLedger): boolean;
  mixedSplitSourceConflict(candidate: DailyRemovalCandidate, state: DailyRemovalLedger): boolean;
  mixedComponentSourceConflict(candidate: DailyRemovalCandidate, state: DailyRemovalLedger): boolean;
  hasPendingMixedComponent(state: DailyRemovalLedger): boolean;
  uberCashReservedSourceConflict(candidate: DailyRemovalCandidate, state: DailyRemovalLedger): boolean;
}

export function createDailyRemovalOperations(d: DailyRemovalDependencies) {
  function validateRemoval(c: DailyRemovalCandidate): DailyRemovalCandidate {
    assert(d.BUDGETS[c.currency], 'Only CLP/USD supported');
    for (const k of ['account', 'date', 'payeeName', 'transactionId', 'sourceId', 'evidence', 'notes']) {
      assert(typeof c[k] === 'string' && c[k].trim(), `Missing ${k}`);
    }
    assert(Number.isSafeInteger(c.amount) && c.amount < 0, 'Expense amount must be negative integer cents');
    assert(Array.isArray(c.sourceIds) && c.sourceIds.length > 0 && c.sourceIds.includes(c.sourceId) && c.sourceIds.every(x => typeof x === 'string' && x.trim()), 'Missing source IDs');
    return c;
  }

  async function removeFinancial(c: DailyRemovalCandidate, commit: boolean) {
    {
      const l = commit ? await d.requireRun() : await d.state();
      if (Object.keys(l.crossAccountGmailDuplicates ?? {}).length) {
        const m = await import('../domain/cross-account-gmail-dedup-policy.ts');
        if (commit) assert(!m.hasPendingGmailDedup(l as Parameters<typeof m.hasPendingGmailDedup>[0]), 'Pending Gmail duplicate requires investigation');
        if (m.gmailDedupSourceConflict(c, l as Parameters<typeof m.gmailDedupSourceConflict>[1])) return { action: 'review', reason: 'Source or transaction belongs to a retired Gmail duplicate' };
      }
    }
    if (d.reservedStatementCreditConflict(c, await d.state())) return { action: 'review', reason: 'Source or transaction belongs to statement credit' };
    {
      const l = commit ? await d.requireRun() : await d.state();
      if (Object.keys(l.mixedUberCashSplits ?? {}).length && d.mixedSplitSourceConflict(c, l)) return { action: 'review', reason: 'Source or transaction belongs to mixed Uber Cash split' };
    }
    {
      const l = commit ? await d.requireRun() : await d.state();
      if (d.mixedComponentSourceConflict(c, l)) return { action: 'review', reason: 'Source or transaction belongs to mixed Uber Cash component' };
    }
    validateRemoval(c);
    let lease = commit ? await d.requireRun() : await d.state();
    if (Object.keys(lease.uberCashReconstructions ?? {}).length && d.uberCashReservedSourceConflict(c, lease)) return { action: 'review', reason: 'Source belongs to Uber Cash reconstruction' };
    if (Object.values(lease.crossAccountStatementRefunds ?? {}).some(x => ['pending', 'registered-pending-category'].includes((x as { status?: string } | null)?.status as string))
      && (await import('../domain/linked-refund-category-policy.ts')).pendingRefundPairConflict(c, lease as Parameters<typeof import('../domain/linked-refund-category-policy.ts').pendingRefundPairConflict>[1])) {
      return { action: 'review', reason: 'Linked refund pair requires paired category resolution' };
    }
    let { api } = await d.connect(d.BUDGETS[c.currency].syncId), before: DailyRemovalSnapshot, dir: string | undefined;
    try {
      before = await d.snapshot(api);
      const tx = before.transactions.find(t => t.id === c.transactionId);
      assert(tx, 'Transaction missing before removal');
      assert(!tx.is_parent && !tx.is_child && !tx.transfer_id && !tx.subtransactions?.length, 'Refusing to remove split or transfer');
      assert.equal(tx.account, c.account, 'Removal account mismatch');
      assert.equal(tx.date, c.date, 'Removal date mismatch');
      assert.equal(tx.amount, c.amount, 'Removal amount mismatch');
      const payee = before.payees.find(p => p.id === tx.payee);
      assert.equal(payee?.name, c.payeeName, 'Removal payee mismatch');
      for (const id of c.sourceIds) assert(tx.imported_id === `gmail:${id}` || tx.notes?.includes(`https://mail.google.com/mail/u/0/#all/${id}`), `Removal source mismatch ${id}`);
      if (!commit) return { action: 'delete', label: 'Actual/Ignore', id: c.transactionId, candidate: c };
      dir = await d.backup(api, c.currency, before);
      await api.deleteTransaction(c.transactionId);
      await api.sync();
    } finally { await api.shutdown(); }
    ({ api } = await d.connect(d.BUDGETS[c.currency].syncId));
    try {
      const after = await d.snapshot(api);
      assert(!after.transactions.some(t => t.id === c.transactionId), 'Transaction still exists after removal');
      assert.equal(after.transactions.length, before!.transactions.length - 1, 'Unexpected transaction count after removal');
      const afterById = new Map(after.transactions.map(t => [t.id, t]));
      for (const t of before!.transactions) if (t.id !== c.transactionId) d.equal(afterById.get(t.id), t, 'Unrelated transaction changed');
      for (const [id, balance] of Object.entries(before!.balances)) assert.equal(after.balances[id], balance - (id === c.account ? c.amount : 0), 'Unexpected balance change ' + id);
      if (dir) await d.json(dir + '/after.json', after);
      lease = await d.requireRun();
      for (const id of c.sourceIds) delete lease.records[id];
      await d.save(lease);
      return { action: 'delete', label: 'Actual/Ignore', id: c.transactionId, verified: true, backup: dir };
    } finally { await api.shutdown(); }
  }

  async function removeCandidate(c: DailyRemovalCandidate, commit: boolean) {
    if (commit) {
      const l = await d.requireRun(), m = await import('../domain/statement-fx-expense-policy.ts');
      d.assertNoPendingCrossCurrencyDebt(l);
      assert(!Object.values(l.uberSplitDuplicates ?? {}).some(x => (x as { status?: string } | null)?.status === 'pending'), 'Pending Uber split retirement requires investigation');
      assert(!m.hasPendingFxExpenseMigration(l as Parameters<typeof m.hasPendingFxExpenseMigration>[0]), 'Pending FX expense migration requires investigation');
      assert(!m.migrationSourceConflict(c, l as Parameters<typeof m.migrationSourceConflict>[1]), 'Source belongs to completed cross-budget expense migration');
      if (Object.keys(l.mixedUberCashSplits ?? {}).length) assert(!d.hasPendingMixedSplit(l), 'Pending mixed Uber Cash split requires investigation');
      assert(!d.hasPendingMixedComponent(l), 'Pending mixed Uber Cash component requires investigation');
      assert(!Object.values(l.crossAccountRefundOverlaps ?? {}).some(x => (x as { status?: string } | null)?.status === 'pending'), 'Pending cross-account refund overlap requires investigation');
      assert(!Object.values(l.providerRideDedups ?? {}).some(x => (x as { status?: string } | null)?.status === 'pending'), 'Pending provider ride retirement requires investigation');
      assert(!Object.values(l.uberCashReconstructions ?? {}).some(x => (x as { status?: string } | null)?.status === 'pending'), 'Pending Uber Cash reconstruction requires investigation');
      assert(!(await import('../domain/historical-audit-guards.ts')).hasPendingPartialMigration(l as Parameters<typeof import('../domain/historical-audit-guards.ts').hasPendingPartialMigration>[0]), 'Pending historical account migration requires investigation');
      return removeFinancial(c, true);
    }
    if ((await import('../domain/statement-fx-expense-policy.ts')).migrationSourceConflict(c, await d.state() as Parameters<typeof import('../domain/statement-fx-expense-policy.ts').migrationSourceConflict>[1])) {
      return { action: 'review', reason: 'Source or transaction belongs to completed cross-budget expense migration' };
    }
    return removeFinancial(c, false);
  }

  return { removeCandidate };
}
