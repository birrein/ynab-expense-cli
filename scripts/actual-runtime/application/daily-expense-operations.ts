import assert from 'node:assert/strict';
import {
  BUDGETS,
  applySimplePayeeCategoryRule,
  candidateImportedId,
  candidateTransactionNotes,
  classifyCandidate,
  locateCreatedTransaction,
  validateCandidate,
  validateRefund,
  validateResolution,
  verifyTransaction,
} from '../domain/daily-policy.ts';
import { prefixNoteTags } from '../domain/note-tags.ts';
import type { snapshot as dailySnapshot } from './daily-snapshot.ts';

type Candidate = Parameters<typeof validateCandidate>[0];
type Transaction = Parameters<typeof validateRefund>[1][number];
type Snapshot = Awaited<ReturnType<typeof dailySnapshot>>;
type Currency = keyof typeof BUDGETS;
type Ledger = { records: Record<string, unknown>; [key: string]: unknown };
type TransactionInput = Record<string, unknown>;

export interface DailyExpenseApi {
  shutdown(): Promise<void>;
  sync(): Promise<unknown>;
  createPayee(input: { name: string }): Promise<string>;
  addTransactions(account: string, transactions: TransactionInput[], options: { runTransfers: false; learnCategories: false }): Promise<unknown>;
  getTransactions(account: string, from: string, to: string): Promise<Record<string, unknown>[]>;
  updateTransaction(id: string, changes: Record<string, unknown>): Promise<unknown>;
}

export interface DailyExpenseDependencies {
  BUDGETS: typeof BUDGETS;
  connect(syncId: string): Promise<{ api: DailyExpenseApi }>;
  snapshot(api: DailyExpenseApi): Promise<Snapshot>;
  backup(api: DailyExpenseApi, currency: Currency, before: Snapshot): Promise<string>;
  json(path: string, value: unknown): Promise<unknown>;
  requireRun(): Promise<Ledger>;
  readState?(): Promise<Ledger>;
  save(ledger: Ledger): Promise<unknown>;
  equal(actual: unknown, expected: unknown, message: string): void;
}

function validateLive(candidate: Candidate, snapshot: Snapshot): void {
  assert(snapshot.accounts.some(account => account.id === candidate.account && !account.closed && !account.offbudget), 'Account missing/closed/offbudget');
  const categories = [candidate.category, ...(candidate.splits ?? []).map(split => split.category)].filter(Boolean);
  for (const id of categories) assert(snapshot.categories.some(category => (category as { id?: string; hidden?: boolean }).id === id && !(category as { hidden?: boolean }).hidden), 'Unknown/hidden category');
}

function validateCategorizedResolution(candidate: Candidate, transaction: Transaction, snapshot: Snapshot, ledger?: Ledger): void {
  if (!candidate.splitFromCategory) return;
  const payee = (snapshot.payees as { id: string; name: string; transfer_acct?: string | null }[]).find(item => item.id === transaction.payee);
  assert(payee && !payee.transfer_acct && payee.name === candidate.payeeName, 'Resolution payee differs from live Actual payee');
  if (!ledger) return;
  const records = ledger.records as Record<string, Record<string, unknown>>;
  const aliases = Object.entries(records).filter(([, record]) => record?.transactionId === transaction.id);
  for (const id of candidate.sourceIds) assert(!records[id] || records[id].transactionId === transaction.id, 'Resolution source already belongs to another transaction');
  if (aliases.length) {
    const aliasIds = aliases.map(([id]) => id).sort();
    const expectedIds = [...candidate.sourceIds].sort();
    assert.deepEqual(aliasIds, expectedIds, 'Ledger source aliases do not match resolution sources');
    for (const [, record] of aliases) {
      assert.deepEqual([...(record.sourceIds as string[] ?? [])].sort(), expectedIds, 'Ledger source aliases disagree');
    }
  }
}

export function createDailyExpenseOperations(d: DailyExpenseDependencies) {
  async function expenseFinancial(candidate: unknown, commit: boolean): Promise<Record<string, unknown>> {
    // Preserve the legacy original-input validation before any lease acquisition.
    const original = validateCandidate(candidate as Candidate);
    let lease = commit ? await d.requireRun() : null;
    let { api } = await d.connect(d.BUDGETS[original.currency].syncId), before: Snapshot, dir: string | undefined;
    let effective: Candidate = original, action: ReturnType<typeof classifyCandidate>, expectedId: string | undefined;
    let validatedResolution: ReturnType<typeof validateResolution> | undefined;
    let ruleId: string | null = null, resolutionKind: 'category' | 'split' | null = null;
    let createdNotes: string | undefined, createdSplitNotes: string[] | undefined;
    try {
      before = await d.snapshot(api);
      const payees = before.payees as Parameters<typeof applySimplePayeeCategoryRule>[1];
      const rules = before.rules as Parameters<typeof applySimplePayeeCategoryRule>[2];
      const result = applySimplePayeeCategoryRule(original, payees, rules);
      effective = validateCandidate(result.candidate);
      ruleId = result.ruleId;
      validateLive(effective, before);
      validateRefund(effective, before.transactions as Transaction[]);
      action = classifyCandidate(effective, before.transactions as Transaction[]);
      if (effective.resolveId && action.action === 'existing') {
        const old = (before.transactions as Transaction[]).find(transaction => transaction.id === action.id)!;
        let resolutionLedger: Ledger | undefined = effective.splitFromCategory ? (lease ?? undefined) : undefined;
        if (effective.splitFromCategory && !resolutionLedger && d.readState) {
          try { resolutionLedger = await d.readState(); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        }
        validatedResolution = validateResolution(effective, old, before.transactions as Transaction[]);
        if (effective.splitFromCategory) validateCategorizedResolution(effective, old, before, resolutionLedger);
      }
      const ruleResult = ruleId ? { ruleApplied: ruleId, category: effective.category } : {};
      if (action.action === 'review') return { ...action, candidate: effective, ...ruleResult };
      if (action.action === 'create') {
        createdNotes = candidateTransactionNotes(effective);
        createdSplitNotes = effective.splits?.map(split => prefixNoteTags(split.notes ?? ''));
      }
      if (!commit) return { ...action, candidate: effective, ...ruleResult, ...(action.action === 'create' ? { newNotes: createdNotes, ...(createdSplitNotes ? { splitNotes: createdSplitNotes } : {}) } : {}) };
      if (action.action === 'existing') {
        expectedId = action.id as string;
        const old = (before.transactions as Transaction[]).find(transaction => transaction.id === expectedId) as Transaction;
        if (effective.resolveId) {
          const resolution = validatedResolution ?? validateResolution(effective, old, before!.transactions as Transaction[]);
          resolutionKind = resolution.kind === 'split' ? 'split' : 'category';
          dir = await d.backup(api, effective.currency, before);
          if (resolution.kind === 'split') await api.updateTransaction(expectedId, { category: null, is_parent: true, subtransactions: effective.splits!.map(split => ({ amount: split.amount, category: split.category, notes: effective.splitFromCategory ? prefixNoteTags(split.notes ?? '') : split.notes ?? '' })) });
          else await api.updateTransaction(expectedId, { category: effective.category });
          await api.sync();
        } else verifyTransaction(effective, old);
      } else {
        dir = await d.backup(api, effective.currency, before);
        let payee = payees.find(item => item.name.toLowerCase() === effective.payeeName.toLowerCase() && !item.transfer_acct)?.id;
        if (!payee) payee = await api.createPayee({ name: effective.payeeName });
        const transaction: TransactionInput = { date: effective.date, amount: effective.amount, payee, category: effective.category ?? null, imported_id: candidateImportedId(effective), cleared: false, notes: createdNotes };
        if (effective.splits) {
          transaction.is_parent = true;
          transaction.subtransactions = effective.splits.map((split, index) => ({ amount: split.amount, category: split.category, notes: createdSplitNotes![index] }));
        }
        await api.addTransactions(effective.account, [transaction], { runTransfers: false, learnCategories: false });
        expectedId = locateCreatedTransaction(effective, await api.getTransactions(effective.account, effective.date, effective.date) as Transaction[]);
        await api.sync();
      }
    } finally { await api.shutdown(); }

    ({ api } = await d.connect(d.BUDGETS[original.currency].syncId));
    try {
      const after = await d.snapshot(api), afterTransactions = after.transactions as Transaction[], actual = afterTransactions.find(transaction => transaction.id === expectedId) as Transaction | undefined;
      verifyTransaction(effective, actual!);
      if (action!.action === 'create') {
        assert.equal(actual!.notes, createdNotes, 'Created notes differ from preview');
        if (effective.splits) {
          const notes = (items: { amount: number; category?: string | null; notes?: string }[]) => items.map(item => JSON.stringify([item.amount, item.category, item.notes ?? ''])).sort();
          assert.deepEqual(notes(actual!.subtransactions as { amount: number; category?: string | null; notes?: string }[]), notes(effective.splits.map((split, index) => ({ ...split, notes: createdSplitNotes![index] }))), 'Created split notes differ from preview');
        }
      }
      for (const key of ['accounts', 'categories', 'rules', 'schedules'] as const) d.equal(after[key], before![key], `Unrelated ${key} changed`);
      if (effective.splitFromCategory) d.equal(after.payees, before!.payees, 'Unrelated payees changed');
      const afterById = new Map(afterTransactions.map(transaction => [transaction.id, transaction]));
      const beforeTransactions = before!.transactions as Transaction[];
      for (const transaction of beforeTransactions) if (transaction.id !== effective.resolveId) d.equal(afterById.get(transaction.id), transaction, `Unrelated transaction changed ${transaction.id}`);
      assert.equal(afterTransactions.length, beforeTransactions.length + (action!.action === 'create' ? 1 : 0), 'Unexpected transaction count');
      if (effective.resolveId) {
        const old = beforeTransactions.find(transaction => transaction.id === expectedId)!;
        if (effective.splitFromCategory) {
          assert.equal(actual!.category, null, 'Split parent still has a category');
          assert.equal(actual!.is_parent, true, 'Split parent role missing on readback');
          if (actual!.is_child !== undefined) assert.equal(actual!.is_child, false, 'Split parent marked as child');
          const children = actual!.subtransactions;
          assert(Array.isArray(children) && children.length === effective.splits!.length, 'Split count mismatch');
          const childIds = children.map(child => child.id);
          assert(childIds.every(id => typeof id === 'string' && id && id !== actual!.id), 'Split child ID missing or invalid');
          assert.equal(new Set(childIds).size, childIds.length, 'Duplicate split child ID');
          for (const child of children) {
            assert.equal(child.is_child, true, 'Split child role missing on readback');
            assert.notEqual(child.is_parent, true, 'Split child marked as parent');
            assert.equal(child.parent_id, actual!.id, 'Split child parent link mismatch');
          }
          const childDetails = (rows: Transaction[]) => rows.map(child => JSON.stringify([child.amount, child.category ?? null, child.notes ?? ''])).sort();
          const expectedChildren = effective.splits!.map(split => ({ ...split, notes: prefixNoteTags(split.notes ?? '') })) as Transaction[];
          assert.deepEqual(childDetails(children), childDetails(expectedChildren), 'Split child details differ from the candidate');
          const preservedParent = (transaction: Transaction) => { const copy = { ...transaction }; delete copy.category; delete copy.is_parent; delete copy.subtransactions; return copy; };
          d.equal(preservedParent(actual!), preservedParent(old), 'Split resolution changed unchanged parent fields');
        } else if (resolutionKind === 'split') {
          for (const key of ['account', 'date', 'amount', 'payee', 'imported_id', 'notes', 'cleared'] as const) assert.equal((actual as Record<string, unknown>)[key], (old as Record<string, unknown>)[key], `Split resolution changed ${key}`);
        } else { const unchanged = { ...actual, category: null }; d.equal(unchanged, old, 'Resolution changed other fields'); }
      }
      for (const [id, balance] of Object.entries(before!.balances)) assert.equal(after.balances[id], balance + (action!.action === 'create' && id === effective.account ? effective.amount : 0), 'Unexpected balance change ' + id);
      if (dir) await d.json(dir + '/after.json', after);
      // Verify the transaction before writing the durable source ledger.
      lease = await d.requireRun();
      const record = { ...(effective.refundOf ? { refundOf: effective.refundOf } : {}), ...(effective.sourceType ? { sourceType: effective.sourceType } : {}), transactionId: expectedId, currency: effective.currency, account: effective.account, date: effective.date, amount: effective.amount, payee: effective.payeeName, category: effective.category ?? null, sourceIds: effective.sourceIds, status: effective.category || effective.splits ? 'registered' : 'pending-category', reason: ruleId ? null : effective.categoryReason ?? null, verifiedAt: new Date().toISOString(), backup: dir ?? null };
      for (const id of effective.sourceIds) lease.records[id] = effective.splitFromCategory ? { ...(lease.records[id] as Record<string, unknown> | undefined), ...record } : record;
      await d.save(lease);
      return { ...action!, id: expectedId, label: effective.sourceType === 'manual' ? null : record.status === 'registered' ? 'Actual/Registered' : 'Actual/Review', verified: true, backup: dir, ...(ruleId ? { ruleApplied: ruleId, category: effective.category } : {}) };
    } finally { await api.shutdown(); }
  }
  return { expenseFinancial };
}
