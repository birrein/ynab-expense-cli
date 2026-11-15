import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyPostingDates } from './transfer-posting-date-policy.ts';
import type { PostingDateCandidate } from './transfer-posting-date-policy.ts';

export interface TransferDateTransaction {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string;
  transfer_id: string;
  cleared?: unknown;
  category?: unknown;
  notes?: unknown;
  imported_id?: unknown;
  reconciled?: unknown;
  is_parent?: unknown;
  is_child?: unknown;
  parent_id?: unknown;
  subtransactions?: unknown[] | null;
  schedule?: unknown;
  starting_balance_flag?: unknown;
  tombstone?: unknown;
  [key: string]: unknown;
}

export interface TransferDateCandidate {
  historicalTransferDateCorrection: unknown;
  currency: keyof typeof BUDGETS;
  oldOrigin: TransferDateTransaction;
  oldDestination: TransferDateTransaction;
  newDate: string;
  receiptId: string;
  statementFileId: string;
  postingDateEvidence?: { originStatementId: string; postingDate: string; [key: string]: unknown } | null;
  sameMonthEvidence?: { receiptDate: string; statementDate: string; [key: string]: unknown } | null;
  evidence: string;
  [key: string]: unknown;
}

export interface TransferDateSnapshot {
  accounts: Array<{ id: string; closed?: unknown; offbudget?: unknown; [key: string]: unknown }>;
  payees: Array<{ id: string; transfer_acct?: string | null; [key: string]: unknown }>;
  transactions: TransferDateTransaction[];
  balances: Record<string, number>;
  [key: string]: unknown;
}

export interface TransferDateAudit {
  status: string;
  candidate: unknown;
  backup?: string;
  verifiedAt?: string;
  [key: string]: unknown;
}

export interface TransferDateLedger {
  transferDateCorrections?: Record<string, TransferDateAudit | null | undefined>;
  transferPostingDateCorrections?: Record<string, { status: string; candidate: PostingDateCandidate; backup?: string; [key: string]: unknown } | null | undefined>;
  records?: Record<string, { transactionId: string; [key: string]: unknown }>;
  cashflows?: Record<string, { id: string; counterpartId: string; sourceIds?: unknown[]; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface TransferDateClassification {
  action: 'correct' | 'existing';
}

const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(Reflect.get(v, k))])) : v;
const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canon(a),canon(b),m);
const keys = new Set(['historicalTransferDateCorrection', 'currency', 'oldOrigin', 'oldDestination', 'newDate', 'receiptId', 'statementFileId', 'postingDateEvidence', 'sameMonthEvidence', 'evidence']);
const validDate = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const month = (d: string): number => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));

export function classifyTransferDate(p: TransferDateCandidate, s: TransferDateSnapshot, ledger: TransferDateLedger): TransferDateClassification {
  assert.equal(p.historicalTransferDateCorrection,true);
  for (const k of Object.keys(p)) assert(keys.has(k),'Unexpected field '+k);
  assert(Object.hasOwn(BUDGETS,p.currency));
  const a = p.oldOrigin, b = p.oldDestination;
  assert(a&&b&&a.id&&b.id&&a.id!==b.id&&a.account!==b.account);
  assert(validDate(a.date)&&validDate(p.newDate)&&a.date===b.date,'Invalid date');
  assert(!(Object.hasOwn(p,'postingDateEvidence')&&Object.hasOwn(p,'sameMonthEvidence')),'Conflicting evidence modes');
  if (Object.hasOwn(p, 'sameMonthEvidence')) {
    const e = p.sameMonthEvidence;
    assert(e&&typeof e==='object'&&!Array.isArray(e),'Same-month evidence required');
    eq(Object.keys(e).sort(),['receiptDate','statementDate'].sort(),'Unexpected same-month evidence fields');
    assert.equal(e.receiptDate,p.newDate,'Receipt date must match operation date');
    assert.equal(e.statementDate,p.newDate,'Statement date must match operation date');
    const delta = Date.parse(a.date) - Date.parse(p.newDate);
    assert(a.date.slice(0,7)===p.newDate.slice(0,7)&&delta>=2*86400000&&delta<=4*86400000,'Invalid same-month transfer delay');
  } else if (Object.hasOwn(p, 'postingDateEvidence')) {
    const e = p.postingDateEvidence;
    assert(e&&typeof e==='object'&&!Array.isArray(e),'Posting evidence required');
    eq(Object.keys(e).sort(),['originStatementId','postingDate'].sort(),'Unexpected posting evidence fields');
    assert(typeof e.originStatementId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(e.originStatementId)&&e.originStatementId!==p.statementFileId,'Distinct origin statement required');
    assert.equal(e.postingDate,a.date,'Posting date must match existing date');
    const delta = Date.parse(a.date) - Date.parse(p.newDate);
    assert(month(a.date)-month(p.newDate)===1&&delta>=86400000&&delta<=4*86400000,'Invalid cross-month operation date');
  } else assert(a.date.slice(0,7)===p.newDate.slice(0,7)&&Math.abs(Date.parse(a.date)-Date.parse(p.newDate))===86400000,'Invalid date');
  assert(Number.isSafeInteger(a.amount)&&a.amount<0&&b.amount===-a.amount&&a.transfer_id===b.id&&b.transfer_id===a.id);
  assert(typeof p.receiptId==='string'&&/^[a-f0-9]{16}$/.test(p.receiptId));
  assert(typeof p.statementFileId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId));
  assert(typeof p.evidence==='string'&&p.evidence.trim());
  for (const t of [a, b]) {
    assert(!t.category&&!t.imported_id&&!t.reconciled&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.schedule&&!t.subtransactions?.length&&!t.starting_balance_flag&&!t.tombstone,'Invalid historical leg');
    assert(s.accounts.some(x=>x.id===t.account&&!x.closed&&!x.offbudget),'Account unavailable');
  }
  assert.equal(a.notes??null,b.notes??null,'Conflicting transfer notes');
  const transferPayeeTargets: Array<[TransferDateTransaction, string]> = [[a, b.account], [b, a.account]];
  for (const [t, target] of transferPayeeTargets) {
    const ps = s.payees.filter(x => x.transfer_acct === target);
    assert.equal(ps.length,1);
    assert.equal(t.payee,ps[0].id);
  }
  const audit = ledger.transferDateCorrections?.[a.id];
  if (audit) {
    assert.equal(audit.status,'complete','Pending correction requires investigation');
    eq(audit.candidate, p, 'Audit mismatch');
    const later = ledger.transferPostingDateCorrections?.[a.id];
    if (later) {
      assert.equal(later.status,'complete','Pending later audit requires investigation');
      assert.equal(later.candidate?.priorTransferDateCorrection,true,'Later audit not linked');
      assert.equal(classifyPostingDates(later.candidate,s,ledger).action,'existing','Later audit not verified');
    } else for (const old of [a, b]) eq(s.transactions.find(t => t.id === old.id), { ...old, date: p.newDate }, 'Corrected leg differs');
    return { action: 'existing' };
  }
  for (const old of [a, b]) {
    const matches = s.transactions.filter(t => t.id === old.id);
    assert.equal(matches.length,1);
    eq(matches[0], old, 'Historical snapshot changed');
  }
  for (const r of Object.values(ledger.records??{})) assert(![a.id,b.id].includes(r.transactionId),'Ledger ownership conflict');
  for (const r of Object.values(ledger.cashflows??{})) assert(![a.id,b.id].includes(r.id)&&![a.id,b.id].includes(r.counterpartId)&&!(r.sourceIds??[]).includes(p.receiptId),'Ledger source conflict');
  assert(!ledger.records?.[p.receiptId],'Receipt already owned');
  for (const t of s.transactions) {
    if ([a.id, b.id].includes(t.id)) continue;
    assert(!String(t.notes??'').includes('https://mail.google.com/mail/u/0/#all/'+p.receiptId),'Receipt linked elsewhere');
    assert(!(Math.abs(Date.parse(t.date)-Date.parse(p.newDate))<=4*86400000&&((t.account===a.account&&t.amount===a.amount)||(t.account===b.account&&t.amount===b.amount))),'Possible duplicate transfer');
  }
  return { action: 'correct' };
}
