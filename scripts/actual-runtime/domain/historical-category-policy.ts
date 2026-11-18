import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface HistoricalCategoryCandidate extends Record<string, unknown> {
  transactionHistoricalCategoryAmendment: boolean;
  currency: string;
  transactionId: string;
  account: string;
  payeeId: string | null;
  date: string;
  amount: number;
  oldCategory: string;
  newCategory: string;
  importedId: string | null;
  oldNotes: string | null;
  evidence: string;
}
export interface HistoricalCategoryTransaction extends Record<string, unknown> {
  id: string;
  amount: number;
  category?: string | null;
  subtransactions?: unknown[];
}
export interface HistoricalCategorySnapshot extends Record<string, unknown> {
  transactions: HistoricalCategoryTransaction[];
  accounts: {id: string; closed?: boolean; offbudget?: boolean}[];
  categories: {id: string; hidden?: boolean; is_income?: boolean}[];
  payees: {id: string; transfer_acct?: string | null}[];
}
export interface HistoricalCategoryAudit {
  oldCategory: string; newCategory: string; evidence: string;
  verifiedAt: string; backup: string | null; recovered: boolean;
}
export interface HistoricalCategoryLedger extends Record<string, unknown> {
  records?: Record<string, {transactionId?: string}>;
  historicalCategoryAmendments?: Record<string, HistoricalCategoryAudit[]>;
}
export interface HistoricalCategoryAction {
  action: 'existing' | 'amend-category';
  id: string; oldCategory: string; newCategory: string;
}

export function classifyHistoricalCategory(p: HistoricalCategoryCandidate,s: HistoricalCategorySnapshot,ledger: HistoricalCategoryLedger): HistoricalCategoryAction {
 const allowed=new Set(['transactionHistoricalCategoryAmendment','currency','transactionId','account','payeeId','date','amount','oldCategory','newCategory','importedId','oldNotes','evidence']);
 assert.equal(p.transactionHistoricalCategoryAmendment,true,'Historical category operation required');
 for(const k of Object.keys(p))assert(allowed.has(k),`Unexpected field ${k}`);
 assert(Object.hasOwn(BUDGETS,p.currency),'Only CLP/USD supported');
 for(const k of ['transactionId','account','date','oldCategory','newCategory','evidence'])assert(typeof p[k]==='string'&&p[k].trim(),`Missing ${k}`);
 for(const k of ['payeeId','importedId','oldNotes'])assert(Object.hasOwn(p,k)&&(p[k]===null||typeof p[k]==='string'),`Missing or invalid ${k}`);
 assert(p.importedId===null||! /^(gmail|manual):/i.test(p.importedId),'Source-ledger imports unsupported');
 assert(/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&!Number.isNaN(Date.parse(p.date))&&new Date(p.date+'T12:00:00Z').toISOString().slice(0,10)===p.date,'Invalid date');
 assert(Number.isSafeInteger(p.amount)&&p.amount<0,'Expected expense amount');assert.notEqual(p.oldCategory,p.newCategory,'Category unchanged');
 const ts=s.transactions.filter(t=>t.id===p.transactionId);assert.equal(ts.length,1,'Transaction is not unique');const t=ts[0];
 assert(!t.is_parent&&!t.is_child&&!t.parent_id&&!t.transfer_id&&!t.subtransactions?.length,'Only simple non-transfer expenses are supported');
 for(const [field,key] of [['account','account'],['payee','payeeId'],['date','date'],['amount','amount'],['imported_id','importedId'],['notes','oldNotes']])assert.deepEqual(t[field]??null,p[key],`Identity mismatch ${field}`);
 assert(t.category===p.oldCategory||t.category===p.newCategory,'Category differs from expected');
 assert(s.accounts.some(a=>a.id===p.account&&!a.closed&&!a.offbudget),'Account unavailable');
 assert(s.categories.some(c=>c.id===p.oldCategory),'Old category missing');
 assert(s.categories.some(c=>c.id===p.newCategory&&!c.hidden&&!c.is_income),'Target category unavailable');
 if(p.payeeId!==null)assert(s.payees.some(x=>x.id===p.payeeId&&!x.transfer_acct),'Payee unavailable');
 assert(!Object.values(ledger.records??{}).some(r=>r.transactionId===p.transactionId),'Transaction belongs to source ledger');
 return {action:t.category===p.newCategory?'existing':'amend-category',id:p.transactionId,oldCategory:p.oldCategory,newCategory:p.newCategory};
}
