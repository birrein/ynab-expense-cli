import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface PaymentTransferCandidate {
  paymentTransferConversion: unknown;
  currency: string;
  transactionId: string;
  account: string;
  destination: string;
  date: string;
  statementDate: string;
  amount: number;
  oldPayee: string;
  oldCategory: string;
  importedId: string;
  oldNotes: string;
  driveFileIds: string[];
  evidence: string;
  [key: string]: unknown;
}
export interface PaymentTransferTransaction {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee?: string | null;
  category?: unknown;
  imported_id?: string | null;
  notes?: string | null;
  transfer_id?: string | null;
  is_parent?: unknown;
  is_child?: unknown;
  parent_id?: unknown;
  subtransactions?: unknown[] | null;
  reconciled?: unknown;
  schedule?: unknown;
  [key: string]: unknown;
}
export interface PaymentTransferSnapshot {
  accounts: Array<{ id: string; closed?: unknown; offbudget?: unknown; [key: string]: unknown }>;
  payees: Array<{ id: string; transfer_acct?: string | null; [key: string]: unknown }>;
  transactions: PaymentTransferTransaction[];
  balances: Record<string, number>;
  [key: string]: unknown;
}
export interface PaymentTransferAudit {
  candidate: PaymentTransferCandidate;
  legId: string;
  backup: string;
  verifiedAt: string;
  [key: string]: unknown;
}
export interface PaymentTransferLedger {
  paymentTransferConversions?: Record<string, PaymentTransferAudit | null | undefined>;
  records?: Record<string, { transactionId?: string; [key: string]: unknown } | null | undefined>;
  cashflows?: Record<string, { id?: string; counterpartId?: string; [key: string]: unknown } | null | undefined>;
  [key: string]: unknown;
}
export type PaymentTransferResult =
  | { action: 'convert'; id: string; newPayee: string }
  | { action: 'existing'; id: string; legId: string; newPayee: string };

const fields = new Set(['paymentTransferConversion','currency','transactionId','account','destination','date','statementDate','amount','oldPayee','oldCategory','importedId','oldNotes','driveFileIds','evidence']);
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
const eq = (a: unknown,b: unknown,m?: string): void => assert.deepEqual(canon(a),canon(b),m);
export { eq as equalPaymentTransfer };

export function pair(p: PaymentTransferCandidate, s: PaymentTransferSnapshot, t: PaymentTransferTransaction): PaymentTransferTransaction {
 const leg=s.transactions.find(x=>x.id===t.transfer_id);assert(leg,'Missing reciprocal leg');assert.equal(leg.transfer_id,t.id);assert.equal(leg.account,p.destination);assert.equal(leg.amount,-p.amount);assert.equal(leg.date,p.date);assert.equal(leg.category??null,null);assert.equal(leg.imported_id??null,null);assert.equal(leg.notes??null,p.oldNotes);const ap=s.payees.filter(x=>x.transfer_acct===p.account);assert.equal(ap.length,1);assert.equal(leg.payee,ap[0].id);return leg;
}

export function classifyPaymentTransfer(p: PaymentTransferCandidate, s: PaymentTransferSnapshot, ledger: PaymentTransferLedger): PaymentTransferResult {
 assert.equal(p.paymentTransferConversion,true);for(const k of Object.keys(p))assert(fields.has(k),'Unknown field '+k);assert(Object.hasOwn(BUDGETS,p.currency));
 for(const k of ['transactionId','account','destination','date','statementDate','oldPayee','oldCategory','importedId','oldNotes','evidence'])assert(typeof p[k]==='string'&&(p[k] as string).trim(),'Missing '+k);
 for(const k of ['date','statementDate'])assert(/^\d{4}-\d\d-\d\d$/.test(p[k] as string)&&!Number.isNaN(Date.parse(p[k] as string))&&new Date((p[k] as string)+'T12:00:00Z').toISOString().slice(0,10)===p[k],'Invalid date');
 assert(Math.abs(Date.parse(p.date)-Date.parse(p.statementDate))<=86400000,'Statement date differs by more than one day');assert(Number.isSafeInteger(p.amount)&&p.amount<0);assert.notEqual(p.account,p.destination);
 assert(Array.isArray(p.driveFileIds)&&p.driveFileIds.length===2&&new Set(p.driveFileIds).size===2&&p.driveFileIds.every(x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(x)),'Two statement IDs required');
 for(const id of [p.account,p.destination])assert(s.accounts.some(x=>x.id===id&&!x.closed&&!x.offbudget),'Account unavailable');
 const pays=s.payees.filter(x=>x.transfer_acct===p.destination);assert.equal(pays.length,1,'Transfer payee unavailable');const matches=s.transactions.filter(x=>x.id===p.transactionId);assert.equal(matches.length,1);const t=matches[0];
 assert(!t.is_parent&&!t.is_child&&!t.parent_id&&!t.subtransactions?.length&&!t.reconciled&&!t.schedule,'Only unreconciled simple unscheduled payment');
 for(const [k,v] of Object.entries({account:p.account,date:p.date,amount:p.amount,imported_id:p.importedId,notes:p.oldNotes}))assert.equal(t[k],v,'Transaction '+k+' mismatch');
 for(const x of Object.values(ledger.records??{}))assert.notEqual((x as { transactionId?: string }).transactionId,t.id,'Transaction belongs to ledger');for(const x of Object.values(ledger.cashflows??{}))assert(![(x as { id?: string; counterpartId?: string }).id,(x as { id?: string; counterpartId?: string }).counterpartId].includes(t.id),'Transaction belongs to ledger');
 if(t.transfer_id){const audit=ledger.paymentTransferConversions?.[t.id];assert(audit,'Converted payment without completed audit');eq(audit.candidate,p,'Audit mismatch');assert.equal(t.payee,pays[0].id);assert.equal(t.category??null,null);const leg=pair(p,s,t);assert.equal(leg.id,audit.legId);return {action:'existing',id:t.id,legId:leg.id,newPayee:pays[0].id};}
 assert.equal(t.payee,p.oldPayee);assert.equal(t.category,p.oldCategory);assert(!s.transactions.some(x=>x.account===p.destination&&x.amount===-p.amount&&Math.abs(Date.parse(x.date)-Date.parse(p.date))<=4*86400000),'Possible duplicate destination');
 return {action:'convert',id:t.id,newPayee:pays[0].id};
}
