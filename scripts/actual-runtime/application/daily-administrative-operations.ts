import assert from 'node:assert/strict';
import type { StatementFxExpenseLedger } from '../domain/statement-fx-expense-policy.ts';

type HistoricalGuardState = Parameters<typeof import('../domain/historical-audit-guards.ts').hasPendingPartialMigration>[0];

export interface DailyAdministrativeBudget {
  syncId: string;
  name: string;
}

export interface DailyAdministrativeSnapshot {
  accounts: unknown[];
  categories: unknown[];
  transactions: unknown[];
}

interface AdministrativeLedger extends Record<string, unknown> {
  crossAccountGmailDuplicates?: Record<string, { status?: string } | null>;
  uberSplitDuplicates?: Record<string, { status?: string } | null>;
  crossAccountRefundOverlaps?: Record<string, { status?: string } | null>;
  providerRideDedups?: Record<string, { status?: string } | null>;
  uberCashReconstructions?: Record<string, { status?: string } | null>;
  mixedUberCashSplits?: Record<string, unknown>;
}

export interface DailyAdministrativeApi {
  getBudgets(): Promise<Array<{ groupId: string; name?: string }>>;
  shutdown(): Promise<void>;
  sync(): Promise<unknown>;
}

export interface DailyAdministrativeRuntime {
  send(command: string, payload: unknown): Promise<unknown>;
}

export interface DailyAdministrativeDependencies {
  BUDGETS: Readonly<Record<string, DailyAdministrativeBudget>>;
  root: string;
  hasCommit(): boolean;
  assertNoPendingCrossCurrencyDebt(state: AdministrativeLedger): void;
  hasPendingMixedSplit(state: AdministrativeLedger): boolean;
  hasPendingMixedComponent(state: AdministrativeLedger): boolean;
  connect(syncId?: string): Promise<{ api: DailyAdministrativeApi; rt: DailyAdministrativeRuntime }>;
  state(): Promise<AdministrativeLedger>;
  snapshot(api: DailyAdministrativeApi): Promise<DailyAdministrativeSnapshot>;
  backup(api: DailyAdministrativeApi, currency: string, before: DailyAdministrativeSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<unknown>;
  equal(actual: unknown, expected: unknown, message: string): void;
}

export function createDailyAdministrativeOperations(d: DailyAdministrativeDependencies) {
  async function inventory() {
    const { api } = await d.connect();
    try { return await api.getBudgets(); }
    finally { await api.shutdown(); }
  }

  async function createSnapshot(currency: string) {
    const { BUDGETS } = d;
    assert(BUDGETS[currency]);
    const { api } = await d.connect(BUDGETS[currency].syncId);
    try {
      const s = await d.snapshot(api), path = d.root + '/snapshot-' + currency + '-' + Date.now() + '.json';
      await d.json(path, s);
      return { path, accounts: s.accounts, categories: s.categories, transactions: s.transactions.length };
    } finally { await api.shutdown(); }
  }

  async function adoptBudgets() {
    assert(d.hasCommit(), '--commit required');
    const pendingState = await d.state();
    if (Object.keys(pendingState.crossAccountGmailDuplicates ?? {}).length) assert(!(await import('../domain/cross-account-gmail-dedup-policy.ts')).hasPendingGmailDedup(pendingState), 'Pending Gmail duplicate requires investigation');
    assert(!Object.values(pendingState.uberSplitDuplicates ?? {}).some(x => x?.status === 'pending'), 'Pending Uber split retirement requires investigation');
    assert(!Object.values(pendingState.crossAccountRefundOverlaps ?? {}).some(x => x?.status === 'pending'), 'Pending cross-account refund overlap requires investigation');
    assert(!Object.values(pendingState.providerRideDedups ?? {}).some(x => x?.status === 'pending'), 'Pending provider ride retirement requires investigation');
    assert(!Object.values(pendingState.uberCashReconstructions ?? {}).some(x => x?.status === 'pending'), 'Pending Uber Cash reconstruction requires investigation');
    d.assertNoPendingCrossCurrencyDebt(pendingState);
    assert(!(await import('../domain/statement-fx-expense-policy.ts')).hasPendingFxExpenseMigration(pendingState as unknown as StatementFxExpenseLedger), 'Pending FX expense migration requires investigation');
    if (Object.keys(pendingState.mixedUberCashSplits ?? {}).length) assert(!d.hasPendingMixedSplit(pendingState), 'Pending mixed Uber Cash split requires investigation');
    assert(!d.hasPendingMixedComponent(pendingState), 'Pending mixed Uber Cash component requires investigation');
    assert(!(await import('../domain/historical-audit-guards.ts')).hasPendingPartialMigration(pendingState as HistoricalGuardState), 'Pending historical account migration requires investigation');

    const { api } = await d.connect(); let budgets;
    try { budgets = await api.getBudgets(); }
    finally { await api.shutdown(); }
    const targets = [...Object.entries(d.BUDGETS).map(([currency, b]) => ({ currency, ...b })), { currency: 'YNAB-CLP', syncId: '84c7b3ba-8389-4b0c-9bad-59041c29c0d2', name: 'Archivo YNAB CLP' }, { currency: 'YNAB-USD', syncId: '51e1e127-74c7-4052-8bba-c691d1cb53f1', name: 'Archivo YNAB USD' }];
    const results: Array<{ name: string; syncId: string; backup: string; verified: true }> = [];
    for (const t of targets) {
      assert(budgets.some(b => b.groupId === t.syncId), 'Missing expected budget');
      const { api, rt } = await d.connect(t.syncId); let before: DailyAdministrativeSnapshot, dir: string;
      try {
        before = await d.snapshot(api);
        dir = await d.backup(api, t.currency, before);
        await rt.send('save-prefs', { budgetName: t.name });
        await api.sync();
      } finally { await api.shutdown(); }
      const fresh = await d.connect(t.syncId);
      try {
        d.equal(await d.snapshot(fresh.api), before!, 'Renaming changed financial data');
        const b = (await fresh.api.getBudgets()).find(budget => budget.groupId === t.syncId);
        assert.equal(b!.name, t.name);
        results.push({ name: t.name, syncId: t.syncId, backup: dir!, verified: true });
      } finally { await fresh.api.shutdown(); }
    }
    return results;
  }

  return { inventory, snapshot: createSnapshot, adoptBudgets };
}
