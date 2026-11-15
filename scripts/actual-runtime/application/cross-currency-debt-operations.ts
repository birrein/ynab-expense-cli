import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import {
  classifyCrossCurrencyDebt,
  crossCurrencyDebtNote,
  equalCrossCurrencyDebtValues,
  type CrossCurrencyDebtBudget,
  type CrossCurrencyDebtCandidate,
  type CrossCurrencyDebtCurrency,
  type CrossCurrencyDebtLedger,
  type CrossCurrencyDebtSnapshot,
  type CrossCurrencyDebtTransaction,
} from '../domain/cross-currency-debt-policy.ts';

export interface CrossCurrencyDebtApi {
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  addTransactions(
    account: string,
    rows: Array<Record<string, unknown>>,
    options: { runTransfers: false; learnCategories: false },
  ): Promise<void>;
}

export interface CrossCurrencyDebtPorts {
  budgets?: Record<string, { syncId: string }>;
  connect(syncId: string): Promise<{ api: CrossCurrencyDebtApi }>;
  snapshot(api: CrossCurrencyDebtApi): Promise<CrossCurrencyDebtSnapshot>;
  backup(api: CrossCurrencyDebtApi, currency: string, before: CrossCurrencyDebtSnapshot): Promise<string>;
  requireRun(): Promise<CrossCurrencyDebtLedger>;
  readState(): Promise<CrossCurrencyDebtLedger>;
  save(ledger: CrossCurrencyDebtLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
}

async function withBudget<T>(d: CrossCurrencyDebtPorts, currency: CrossCurrencyDebtBudget, operation: (api: CrossCurrencyDebtApi) => Promise<T>): Promise<T> {
  const { api } = await d.connect((d.budgets ?? BUDGETS)[currency].syncId);
  try {
    return await operation(api);
  } finally {
    await api.shutdown();
  }
}

async function snapshots(d: CrossCurrencyDebtPorts): Promise<Record<CrossCurrencyDebtCurrency, CrossCurrencyDebtSnapshot>> {
  const result = {} as Record<CrossCurrencyDebtCurrency, CrossCurrencyDebtSnapshot>;
  for (const currency of ['CLP', 'USD'] as const) {
    const key = currency.toLowerCase() as CrossCurrencyDebtCurrency;
    result[key] = await withBudget(d, currency, api => d.snapshot(api));
  }
  return result;
}

function verifyNew(
  before: CrossCurrencyDebtSnapshot,
  after: CrossCurrencyDebtSnapshot,
  candidate: CrossCurrencyDebtCandidate,
  currency: CrossCurrencyDebtCurrency,
): string {
  const leg = candidate[currency];
  const found = after.transactions.filter(transaction => transaction.imported_id === leg.sourceId);
  assert.equal(found.length, 1, 'New source missing or duplicated');
  const transaction = found[0];
  assert(transactionMatches(transaction, leg, candidate), 'New leg differs');
  assert.equal(after.transactions.length, before.transactions.length + 1, 'Transaction count changed');
  const byId = new Map(after.transactions.map(value => [value.id, value]));
  assert.equal(byId.size, after.transactions.length, 'Duplicate ids');
  for (const old of before.transactions) equalCrossCurrencyDebtValues(byId.get(old.id), old, 'Other transaction changed');
  for (const key of Object.keys(before).filter(value => !['transactions', 'balances'].includes(value))) {
    equalCrossCurrencyDebtValues(after[key], before[key], `Unrelated ${key} changed`);
  }
  const balances = structuredClone(before.balances);
  balances[leg.account] += leg.amount;
  equalCrossCurrencyDebtValues(after.balances, balances, 'Unexpected balances');
  return transaction.id;
}

function transactionMatches(
  transaction: CrossCurrencyDebtTransaction,
  leg: CrossCurrencyDebtCandidate[CrossCurrencyDebtCurrency],
  candidate: CrossCurrencyDebtCandidate,
): boolean {
  return transaction.account === leg.account
    && transaction.date === candidate.date
    && transaction.amount === leg.amount
    && transaction.category === leg.category
    && transaction.imported_id === leg.sourceId
    && transaction.notes === crossCurrencyDebtNote(candidate)
    && !transaction.transfer_id
    && !transaction.is_parent
    && !transaction.is_child
    && !transaction.parent_id;
}

export async function recordCrossCurrencyDebt(
  p: CrossCurrencyDebtCandidate,
  commit: boolean,
  d: CrossCurrencyDebtPorts,
): Promise<Record<string, unknown>> {
  let ledger = commit ? await d.requireRun() : await d.readState();
  if (ledger.crossCurrencyDebtTransfers?.[p.reference]?.status === 'pending') {
    throw Error('Pending cross-currency transfer requires investigation');
  }
  const before = await snapshots(d);
  const action = classifyCrossCurrencyDebt(p, before, ledger);
  if (!commit) return { ...action, candidate: p };
  if (action.action === 'existing') {
    return { ...action, verified: true, backups: ledger.crossCurrencyDebtTransfers![p.reference]!.backups };
  }

  const backups: Record<CrossCurrencyDebtCurrency, string> = {} as Record<CrossCurrencyDebtCurrency, string>;
  for (const currency of ['CLP', 'USD'] as const) {
    const key = currency.toLowerCase() as CrossCurrencyDebtCurrency;
    backups[key] = await withBudget(d, currency, async api => {
      const current = await d.snapshot(api);
      equalCrossCurrencyDebtValues(current, before[key], 'Budget changed before backup');
      const directory = await d.backup(api, currency, current);
      await d.json(directory + '/cross-currency-debt.json', { candidate: p });
      return directory;
    });
  }
  equalCrossCurrencyDebtValues(await snapshots(d), before, 'Budget changed before cross-currency write');
  ledger = await d.requireRun();
  classifyCrossCurrencyDebt(p, before, ledger);
  ledger.crossCurrencyDebtTransfers ??= {};
  ledger.crossCurrencyDebtTransfers[p.reference] = { status: 'pending', candidate: p, backups };
  await d.save(ledger);

  for (const currency of ['CLP', 'USD'] as const) {
    const key = currency.toLowerCase() as CrossCurrencyDebtCurrency;
    await withBudget(d, currency, async api => {
      const leg = p[key];
      const fresh = await d.snapshot(api);
      equalCrossCurrencyDebtValues(fresh, before[key], `${currency} budget changed before write`);
      await d.requireRun();
      await api.addTransactions(leg.account, [{
        date: p.date,
        amount: leg.amount,
        category: leg.category,
        payee: null,
        imported_id: leg.sourceId,
        notes: crossCurrencyDebtNote(p),
        cleared: false,
      }], { runTransfers: false, learnCategories: false });
      await api.sync();
    });
  }

  const after = await snapshots(d);
  const ids: Record<CrossCurrencyDebtCurrency, string> = {} as Record<CrossCurrencyDebtCurrency, string>;
  for (const currency of ['clp', 'usd'] as const) {
    ids[currency] = verifyNew(before[currency], after[currency], p, currency);
    await d.json(backups[currency] + '/after.json', after[currency]);
  }
  ledger = await d.requireRun();
  const audit = ledger.crossCurrencyDebtTransfers?.[p.reference];
  assert.equal(audit?.status, 'pending');
  equalCrossCurrencyDebtValues(audit!.candidate, p, 'Pending audit changed');
  audit!.ids = ids;
  audit!.status = 'complete';
  audit!.verifiedAt = new Date().toISOString();
  await d.save(ledger);
  assert.equal(classifyCrossCurrencyDebt(p, after, ledger).action, 'existing');
  return { ...action, ids, backups, verified: true };
}
