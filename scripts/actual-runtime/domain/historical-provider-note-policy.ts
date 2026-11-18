import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';

export interface HistoricalProviderNoteTransaction extends Record<string, unknown> {
 id: string; account: string; notes: string; amount: number;
 date: string; category: string; payee: string; cleared: boolean;
 subtransactions?: unknown[];
}
export interface HistoricalProviderNoteCandidate extends Record<string, unknown> {
 historicalProviderNote: boolean; currency: string;
 oldTransaction: HistoricalProviderNoteTransaction;
 oldText: string; newText: string; statementId: string;
 providerReceiptId: string; evidence: string;
}
export interface HistoricalProviderNoteSnapshot extends Record<string, unknown> {
 transactions: HistoricalProviderNoteTransaction[];
 accounts: {id: string; closed?: boolean; offbudget?: boolean}[];
 categories: {id: string}[];
 payees: {id: string; transfer_acct?: string | null}[];
}
export interface HistoricalProviderNoteAudit {
 candidate: HistoricalProviderNoteCandidate; backup: string; verifiedAt: string;
}
export interface HistoricalProviderNoteLedger extends Record<string, unknown> {
 records?: Record<string, {transactionId?: string}>;
 cashflows?: Record<string, {id?: string; counterpartId?: string}>;
 historicalProviderNotes?: Record<string, HistoricalProviderNoteAudit>;
}
export interface HistoricalProviderNoteAction {
 action: 'existing' | 'amend-note'; id: string; oldNotes: string; newNotes: string;
}

function canonical(v: unknown): unknown {
 return Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical((v as Record<string, unknown>)[k])])):v;
}
export const equal=(a: unknown,b: unknown,msg: string)=>assert.deepEqual(canonical(a),canonical(b),msg);
const protectedText=(t: string)=>/https?:\/\/|www\.|#|\b(?:source|refundOf)=|[\r\n]/i.test(t);
// Deliberately use JS replacement strings, including $&, $$, $` and $'.
export const corrected=(p: HistoricalProviderNoteCandidate): HistoricalProviderNoteTransaction=>({...structuredClone(p.oldTransaction),notes:p.oldTransaction.notes.replace(p.oldText,p.newText)});

export function classifyHistoricalProviderNote(p: HistoricalProviderNoteCandidate,s: HistoricalProviderNoteSnapshot,ledger: HistoricalProviderNoteLedger): HistoricalProviderNoteAction {
 equal(Object.keys(p).sort(),['historicalProviderNote','currency','oldTransaction','oldText','newText','statementId','providerReceiptId','evidence'].sort(),'Unexpected candidate fields');
 assert.equal(p.historicalProviderNote,true,'Historical note operation required');
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');
 for(const id of [p.statementId,p.providerReceiptId])assert(typeof id==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(id),'Invalid Drive evidence ID');
 assert.notEqual(p.statementId,p.providerReceiptId,'Distinct evidence required');
 assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30,'Evidence required');
 const old=p.oldTransaction;
 assert(old&&typeof old.id==='string'&&typeof old.account==='string'&&typeof old.notes==='string'&&old.notes.trim(),'Historical expense and note required');
 assert(typeof p.oldText==='string'&&p.oldText.length>0&&typeof p.newText==='string'&&p.newText.length>0&&p.oldText!==p.newText,'Distinct nonempty text required');
 assert(!protectedText(old.notes)&&!protectedText(p.oldText)&&!protectedText(p.newText),'Protected note content');
 assert.equal(old.notes.split(p.oldText).length,2,'Old text must occur exactly once');
 assert(Number.isSafeInteger(old.amount)&&old.amount<0&&old.category&&old.payee&&typeof old.cleared==='boolean','Categorized historical expense required');
 assert(typeof old.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(old.date)&&Number.isFinite(Date.parse(old.date+'T12:00:00Z'))&&new Date(old.date+'T12:00:00Z').toISOString().slice(0,10)===old.date,'Invalid date');
 assert(!old.is_parent&&!old.is_child&&!old.parent_id&&!old.transfer_id&&!old.subtransactions?.length&&!old.reconciled&&!old.schedule&&!old.imported_id&&!old.starting_balance_flag&&!old.tombstone,'Unsupported historical transaction');
 assert(s.accounts.some(a=>a.id===old.account&&!a.closed&&!a.offbudget),'Account unavailable');
 assert(s.categories.some(c=>c.id===old.category),'Category unavailable');
 assert(s.payees.some(x=>x.id===old.payee&&!x.transfer_acct),'Payee unavailable');
 for(const x of Object.values(ledger.records??{}))assert(x.transactionId!==old.id,'Transaction belongs to source ledger');
 for(const x of Object.values(ledger.cashflows??{}))assert(x.id!==old.id&&x.counterpartId!==old.id,'Transaction belongs to cashflow ledger');
 const matches=s.transactions.filter(t=>t.id===old.id);assert.equal(matches.length,1,'Transaction is not unique');
 const audit=ledger.historicalProviderNotes?.[old.id];
 if(audit){equal(audit.candidate,p,'Audit conflict');equal(matches[0],corrected(p),'Audited transaction differs');return {action:'existing',id:old.id,oldNotes:old.notes,newNotes:corrected(p).notes};}
 equal(matches[0],old,'Transaction identity mismatch or unaudited previous write');
 return {action:'amend-note',id:old.id,oldNotes:old.notes,newNotes:corrected(p).notes};
}
