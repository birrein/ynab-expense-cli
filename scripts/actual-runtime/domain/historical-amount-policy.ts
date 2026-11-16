import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { validateImportedAuthorization, validateSubscriptionEvidence } from './historical-amount-evidence-policy.ts';
import { validateStatementSeries } from './historical-amount-statement-series-policy.ts';
import { assertAuditedLineage } from './shared-installment-lineage-policy.ts';

interface HistoricalTransaction {
  id?: unknown;
  account?: unknown;
  date?: unknown;
  amount?: unknown;
  payee?: unknown;
  category?: unknown;
  notes?: unknown;
  imported_id?: unknown;
  is_parent?: unknown;
  is_child?: unknown;
  parent_id?: unknown;
  transfer_id?: unknown;
  subtransactions?: unknown[] | null;
  reconciled?: unknown;
  schedule?: unknown;
  starting_balance_flag?: unknown;
  tombstone?: unknown;
  [key: string]: unknown;
}
interface HistoricalAmountCandidate {
  historicalExpenseAmountCorrection?: unknown;
  currency: string;
  oldTransaction: HistoricalTransaction;
  newAmount: number;
  statementId: string;
  statementSeries?: unknown;
  subscriptionEvidence?: unknown;
  providerReceiptId?: unknown;
  importedAuthorizationEvidence?: unknown;
  receiptId?: unknown;
  evidence?: unknown;
  [key: string]: unknown;
}
interface AmountAudit {
  candidate?: unknown;
  status?: unknown;
  backup?: unknown;
  verifiedAt?: unknown;
}
interface LedgerRecord {
  transactionId?: unknown;
  id?: unknown;
  counterpartId?: unknown;
}
interface HistoricalAmountLedger {
  historicalExpenseAmountCorrections?: Record<string, AmountAudit | null | undefined> | null;
  records?: Record<string, LedgerRecord> | null;
  cashflows?: Record<string, LedgerRecord> | null;
  [key: string]: unknown;
}
interface HistoricalAmountSnapshot {
  accounts: Array<{ id?: unknown; closed?: unknown; offbudget?: unknown }>;
  categories: Array<{ id?: unknown }>;
  payees: Array<{ id?: unknown; transfer_acct?: unknown }>;
  transactions: HistoricalTransaction[];
}
interface HistoricalAmountPlan {
  action: string;
  id: string;
  oldAmount: number;
  newAmount: number;
  balanceDelta?: number;
}

const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])])) : v;
const equal = (a: unknown, b: unknown, message: string): void => assert.deepEqual(canonical(a), canonical(b), message);
const corrected = (p: HistoricalAmountCandidate): HistoricalTransaction => ({ ...structuredClone(p.oldTransaction), amount: p.newAmount });

export function classifyHistoricalAmount(candidate: unknown, snapshot: unknown, sourceLedger: unknown): HistoricalAmountPlan {
 const p = candidate as HistoricalAmountCandidate, s = snapshot as HistoricalAmountSnapshot, ledger = sourceLedger as HistoricalAmountLedger;
 const statementMode=Object.hasOwn(p,'statementSeries');
 const subscriptionMode=Object.hasOwn(p,'subscriptionEvidence');
 const providerMode=Object.hasOwn(p,'providerReceiptId');
 const importedMode=Object.hasOwn(p,'importedAuthorizationEvidence');
 assert([statementMode,subscriptionMode,providerMode,importedMode,Object.hasOwn(p,'receiptId')].filter(Boolean).length===1,'Exactly one evidence mode required');
 equal(Object.keys(p).sort(),['historicalExpenseAmountCorrection','currency','oldTransaction','newAmount','statementId',statementMode?'statementSeries':subscriptionMode?'subscriptionEvidence':providerMode?'providerReceiptId':importedMode?'importedAuthorizationEvidence':'receiptId','evidence'].sort(),'Unexpected candidate fields');
 assert.equal(p.historicalExpenseAmountCorrection,true,'Historical amount operation required');
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');
 assert(typeof p.statementId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(p.statementId),'Invalid statement ID');
 if(providerMode)assert(typeof p.providerReceiptId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(p.providerReceiptId)&&p.providerReceiptId!==p.statementId,'Distinct valid provider receipt ID required');
 if(!statementMode&&!subscriptionMode&&!providerMode&&!importedMode)assert(typeof p.receiptId==='string'&&/^[0-9a-f]{16}$/i.test(p.receiptId),'Invalid Gmail receipt ID');
 assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30,'Evidence required');
 const old=p.oldTransaction as HistoricalTransaction & { amount: number };
 assert(old&&typeof old.id==='string'&&typeof old.account==='string'&&typeof old.date==='string','Historical transaction required');
 assert(Number.isSafeInteger(old.amount)&&old.amount<0&&Number.isSafeInteger(p.newAmount)&&p.newAmount<0&&old.amount!==p.newAmount,'Different negative integer amount required');
 const installmentMode=statementMode||(typeof old.notes==='string'&&/#cuotas\b/i.test(old.notes));
 const saved=ledger.historicalExpenseAmountCorrections?.[old.id as string];
 if(saved){equal(saved.candidate,p,'Audit conflict');if(installmentMode){assert(saved.status===undefined||saved.status==='complete','Incomplete amount audit');assert(typeof saved.backup==='string'&&saved.backup.trim()&&typeof saved.verifiedAt==='string'&&Number.isFinite(Date.parse(saved.verifiedAt)),'Incomplete amount audit');}}
 if(statementMode)validateStatementSeries(p as unknown as Parameters<typeof validateStatementSeries>[0],s as unknown as Parameters<typeof validateStatementSeries>[1],ledger as Parameters<typeof validateStatementSeries>[2],saved as unknown as Parameters<typeof validateStatementSeries>[3]);
 if(subscriptionMode)validateSubscriptionEvidence(p as unknown as Parameters<typeof validateSubscriptionEvidence>[0],s as unknown as Parameters<typeof validateSubscriptionEvidence>[1]);
 if(importedMode)validateImportedAuthorization(p as unknown as Parameters<typeof validateImportedAuthorization>[0],s as unknown as Parameters<typeof validateImportedAuthorization>[1]);
 assert(/^\d{4}-\d{2}-\d{2}$/.test(old.date as string)&&!Number.isNaN(Date.parse(old.date as string))&&new Date((old.date as string)+'T12:00:00Z').toISOString().slice(0,10)===old.date,'Invalid transaction date');
 assert(!old.is_parent&&!old.is_child&&!old.parent_id&&!old.transfer_id&&!old.subtransactions?.length&&!old.reconciled&&!old.schedule&&(importedMode||!old.imported_id)&&!old.starting_balance_flag&&!old.tombstone,'Unsupported historical transaction');
 assert(typeof old.cleared==='boolean'&&old.category&&old.payee,'Cleared flag, category and payee required');
 assert(s.accounts.some(a=>a.id===old.account&&!a.closed&&!a.offbudget),'Account unavailable');
 assert(s.categories.some(c=>c.id===old.category),'Category unavailable');
 assert(s.payees.some(x=>x.id===old.payee&&!x.transfer_acct),'Payee unavailable');
 for(const x of Object.values(ledger.records??{}))assert(x.transactionId!==old.id,'Transaction belongs to source ledger');
 for(const x of Object.values(ledger.cashflows??{}))assert(x.id!==old.id&&x.counterpartId!==old.id,'Transaction belongs to cashflow ledger');
 const matches=s.transactions.filter(t=>t.id===old.id);assert.equal(matches.length,1,'Transaction is not unique');
 const audit=saved;
 if(audit){if(installmentMode)assertAuditedLineage(corrected(p) as Parameters<typeof assertAuditedLineage>[0],matches[0]!,ledger as Parameters<typeof assertAuditedLineage>[2],p.currency,audit.verifiedAt,'Audited transaction differs');else equal(matches[0],corrected(p),'Audited transaction differs');return {action:'existing',id:old.id as string,oldAmount:old.amount as number,newAmount:p.newAmount};}
 equal(matches[0]!,old,'Transaction identity mismatch or unaudited previous write');
 return {action:'correct',id:old.id as string,oldAmount:old.amount as number,newAmount:p.newAmount,balanceDelta:p.newAmount-(old.amount as number)};
}
