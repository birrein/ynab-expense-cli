import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  merchantRecord,
  notes,
  type CrossAccountStatementRefundCandidate,
} from './cross-account-statement-refund-policy.ts';

export interface LinkedRefundCategoryTransaction extends Record<string, unknown> {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string;
  category: string | null;
  imported_id: string;
  notes: string;
  is_parent?: boolean;
  is_child?: boolean;
  transfer_id?: string | null;
  parent_id?: string | null;
  subtransactions?: unknown[];
  tombstone?: boolean;
  schedule?: unknown;
  reconciled?: boolean;
}

export interface LinkedRefundCategoryLedgerRecord extends Record<string, unknown> {
  transactionId: string;
  currency: string;
  account: string;
  date: string;
  amount: number;
  category: string | null;
  status: string;
  verifiedAt: string;
  backup: string;
  sourceIds: string[];
  refundOf?: string;
}

export interface LinkedRefundCategoryRefundCandidate extends Record<string, unknown> {
  currency: string;
  original: LinkedRefundCategoryTransaction;
  originalRecord: LinkedRefundCategoryLedgerRecord;
  purchaseSourceId: string;
  destinationAccount: string;
  refundDate: string;
  refundAmount: number;
  refundSource: string;
  statementId: string;
  merchantMessageId: string;
  paymentReference: string;
  evidence: string;
  pendingCategoryReason: string;
}

export interface LinkedRefundCategoryRefundAudit extends Record<string, unknown> {
  status: string;
  id: string;
  verifiedAt: string;
  backup: string;
  candidate: LinkedRefundCategoryRefundCandidate;
}

export interface LinkedRefundCategoryResolutionAudit extends Record<string, unknown> {
  status: string;
  candidate: LinkedRefundCategoryCandidate;
  backup: string;
  verifiedAt?: string;
}

export interface LinkedRefundCategoryCandidate extends Record<string, unknown> {
  linkedRefundCategoryResolution: true;
  currency: string;
  refundSource: string;
  purchase: LinkedRefundCategoryTransaction;
  refund: LinkedRefundCategoryTransaction;
  purchaseRecord: LinkedRefundCategoryLedgerRecord;
  refundRecord: LinkedRefundCategoryLedgerRecord;
  refundAudit: LinkedRefundCategoryRefundAudit;
  category: string;
  evidence: string;
}

export interface LinkedRefundCategoryAccount extends Record<string, unknown> {
  id: string;
  closed?: boolean;
  offbudget?: boolean;
}

export interface LinkedRefundCategory extends Record<string, unknown> {
  id: string;
  hidden?: boolean;
  is_income?: boolean;
}

export interface LinkedRefundCategorySnapshot extends Record<string, unknown> {
  accounts: LinkedRefundCategoryAccount[];
  categories: LinkedRefundCategory[];
  payees: Array<Record<string, unknown>>;
  transactions: LinkedRefundCategoryTransaction[];
  balances: Record<string, number>;
  rules: unknown[];
  schedules: unknown[];
}

export interface LinkedRefundCategoryLedger extends Record<string, unknown> {
  records?: Record<string, LinkedRefundCategoryLedgerRecord>;
  crossAccountStatementRefunds?: Record<string, LinkedRefundCategoryRefundAudit>;
  linkedRefundCategoryResolutions?: Record<string, LinkedRefundCategoryResolutionAudit>;
}

export interface LinkedRefundCategoryBudget {
  syncId: string;
}

export type LinkedRefundCategoryBudgets = Readonly<Record<string, LinkedRefundCategoryBudget>>;

export interface LinkedRefundCategoryAction {
  action: 'resolve' | 'existing';
  purchaseId: string;
  refundId: string;
  category: string;
  newRefundNotes: string;
}

const canonical = (value: unknown): unknown => Array.isArray(value)
  ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]))
    : value;

export function equalLinkedRefundCategoryValues(actual: unknown, expected: unknown, message?: string): void {
  assert.deepEqual(canonical(actual), canonical(expected), message);
}

export function linkedRefundCategoryPlanHash(candidate: unknown, snapshot: unknown, action: unknown): string {
  const serialized = JSON.stringify(canonical({ p: candidate, s: snapshot, a: action }));
  return createHash('sha256').update(serialized!).digest('hex');
}

function resolvedRecord(
  record: LinkedRefundCategoryLedgerRecord,
  category: string,
  verifiedAt: string,
  backup: string,
): LinkedRefundCategoryLedgerRecord {
  return { ...record, category, status: 'registered', reason: null, categoryResolvedAt: verifiedAt, categoryResolutionBackup: backup };
}

export function pendingRefundPairConflict(candidate: unknown, ledger: LinkedRefundCategoryLedger): boolean {
  const encoded = JSON.stringify(candidate) as string;
  return Object.entries(ledger.crossAccountStatementRefunds ?? {}).some(([key, audit]) =>
    ['pending', 'registered-pending-category'].includes(audit?.status)
    && ledger.linkedRefundCategoryResolutions?.[key]?.status !== 'complete'
    && [audit.candidate?.original?.id, audit.id, audit.candidate?.refundSource, audit.candidate?.merchantMessageId,
      ...(audit.candidate?.originalRecord?.sourceIds ?? [])]
      .some(id => typeof id === 'string' && id.length > 0 && encoded.includes(id)));
}

export function classifyLinkedRefundCategory(
  p: LinkedRefundCategoryCandidate,
  s: LinkedRefundCategorySnapshot,
  l: LinkedRefundCategoryLedger,
  BUDGETS: LinkedRefundCategoryBudgets,
): LinkedRefundCategoryAction {
  equalLinkedRefundCategoryValues(Object.keys(p).sort(),
    ['linkedRefundCategoryResolution', 'currency', 'refundSource', 'purchase', 'refund', 'purchaseRecord', 'refundRecord', 'refundAudit', 'category', 'evidence'].sort(),
    'Unexpected candidate fields');
  assert.equal(p.linkedRefundCategoryResolution, true);
  assert(BUDGETS[p.currency]);
  assert(typeof p.evidence==='string'&&p.evidence.trim().length>=20&&!/[\r\n]/.test(p.evidence));

  const purchase = p.purchase;
  const refund = p.refund;
  const audit = p.refundAudit;
  const purchaseRecord = p.purchaseRecord;
  const refundRecord = p.refundRecord;
  assert(purchase?.id && refund?.id && purchase.id !== refund.id && purchase.account && refund.account
    && purchase.account !== refund.account && purchase.amount < 0 && refund.amount > 0
    && refund.amount <= -purchase.amount && purchase.category == null && refund.category == null
    && purchase.payee && refund.payee === purchase.payee, 'Invalid linked entries');

  for (const transaction of [purchase, refund]) {
    assert(!transaction.transfer_id && !transaction.is_parent && !transaction.is_child && !transaction.parent_id
      && !transaction.subtransactions?.length && !transaction.tombstone && !transaction.schedule && !transaction.reconciled,
    'Not simple editable transaction');
  }
  assert(s.accounts.some(account => account.id === purchase.account && !account.closed && !account.offbudget)
    && s.accounts.some(account => account.id === refund.account && !account.closed && !account.offbudget), 'Account unavailable');
  assert(s.categories.some(category => category.id === p.category && !category.hidden && !category.is_income), 'Expense category required');
  assert(audit?.status === 'registered-pending-category' && audit.id === refund.id && audit.verifiedAt && audit.backup
    && audit.candidate?.refundSource === p.refundSource && audit.candidate?.original?.id === purchase.id
    && audit.candidate?.merchantMessageId && audit.candidate?.purchaseSourceId, 'Refund audit mismatch');
  equalLinkedRefundCategoryValues(audit.candidate.original, purchase, 'Original differs from audit');
  equalLinkedRefundCategoryValues(audit.candidate.originalRecord, purchaseRecord, 'Original ledger differs from audit');
  assert.equal(refund.notes, notes(audit.candidate as unknown as CrossAccountStatementRefundCandidate), 'Refund source notes mismatch');
  const pendingPrefix = 'Categoría pendiente: ' + audit.candidate.pendingCategoryReason + '\n';
  assert(audit.candidate.pendingCategoryReason && refund.notes.startsWith(pendingPrefix), 'Pending note prefix mismatch');
  const newRefundNotes = refund.notes.slice(pendingPrefix.length);
  equalLinkedRefundCategoryValues(refundRecord, merchantRecord(audit.candidate as unknown as CrossAccountStatementRefundCandidate, refund.id, audit.verifiedAt, audit.backup),
    'Refund ledger does not match audit');
  assert.equal(purchase.imported_id, `gmail:${audit.candidate.purchaseSourceId}`, 'Purchase source mismatch');
  assert(!s.transactions.some(transaction => transaction.id !== refund.id
    && transaction.notes?.split('\n').includes(`refundOf=${purchase.id}`)), 'Other linked refunds require investigation');
  assert(audit.candidate.refundAmount === refund.amount && audit.candidate.destinationAccount === refund.account
    && audit.candidate.refundDate === refund.date && refund.imported_id === p.refundSource, 'Refund identity mismatch');
  assert(purchaseRecord?.transactionId === purchase.id && purchaseRecord.currency === p.currency
    && purchaseRecord.account === purchase.account && purchaseRecord.date === purchase.date
    && purchaseRecord.amount === purchase.amount && purchaseRecord.category == null
    && purchaseRecord.status === 'pending-category' && purchaseRecord.verifiedAt
    && purchaseRecord.sourceIds?.includes(audit.candidate.purchaseSourceId), 'Purchase record mismatch');
  assert(refundRecord?.transactionId === refund.id && refundRecord.currency === p.currency
    && refundRecord.account === refund.account && refundRecord.date === refund.date
    && refundRecord.amount === refund.amount && refundRecord.category == null
    && refundRecord.status === 'pending-category' && refundRecord.refundOf === purchase.id
    && refundRecord.verifiedAt && refundRecord.sourceIds?.length === 1
    && refundRecord.sourceIds[0] === audit.candidate.merchantMessageId, 'Refund record mismatch');
  equalLinkedRefundCategoryValues(l.crossAccountStatementRefunds?.[p.refundSource], audit, 'Refund audit changed');
  for (const [key, value] of Object.entries(l.records ?? {})) {
    if (value?.transactionId === purchase.id) assert(purchaseRecord.sourceIds.includes(key), 'Unlisted purchase source alias');
    if (value?.transactionId === refund.id) assert(refundRecord.sourceIds.includes(key), 'Unlisted refund source alias');
  }

  const resolution = l.linkedRefundCategoryResolutions?.[p.refundSource];
  if (resolution) {
    assert.equal(resolution.status, 'complete', 'Pending resolution requires investigation');
    equalLinkedRefundCategoryValues(resolution.candidate, p, 'Resolution audit changed');
    const audit = resolution;
    assert(audit.backup&&audit.verifiedAt);
  }
  const oldPurchases = s.transactions.filter(transaction => transaction.id === purchase.id);
  const oldRefunds = s.transactions.filter(transaction => transaction.id === refund.id);
  assert.equal(oldPurchases.length, 1);
  assert.equal(oldRefunds.length, 1);
  equalLinkedRefundCategoryValues(oldPurchases[0], resolution ? { ...purchase, category: p.category } : purchase, 'Purchase changed');
  equalLinkedRefundCategoryValues(oldRefunds[0], resolution
    ? { ...refund, category: p.category, notes: newRefundNotes } : refund, 'Refund changed');
  for (const sourceId of purchaseRecord.sourceIds) {
    equalLinkedRefundCategoryValues(l.records?.[sourceId], resolution
      ? resolvedRecord(purchaseRecord, p.category, resolution.verifiedAt!, resolution.backup) : purchaseRecord, 'Purchase record changed');
  }
  equalLinkedRefundCategoryValues(l.records?.[audit.candidate.merchantMessageId], resolution
    ? resolvedRecord(refundRecord, p.category, resolution.verifiedAt!, resolution.backup) : refundRecord, 'Refund record changed');

  return { action: resolution ? 'existing' : 'resolve', purchaseId: purchase.id, refundId: refund.id,
    category: p.category, newRefundNotes };
}
