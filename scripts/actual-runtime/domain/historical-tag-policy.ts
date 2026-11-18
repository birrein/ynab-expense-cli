import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { noteTagTokens } from '../../actual-note-tags.mjs';

export interface HistoricalTagCandidate extends Record<string, unknown> {
 transactionHistoricalTagAmendment: boolean;
 currency: string; transactionId: string; account: string; payeeId: string;
 date: string; amount: number; category: string; importedId: string | null;
 oldNotes: string; tag: string; evidence: string;
}
export interface HistoricalTagTransaction extends Record<string, unknown> {
 id: string; notes?: string | null; subtransactions?: unknown[];
}
export interface HistoricalTagSnapshot extends Record<string, unknown> {
 transactions: HistoricalTagTransaction[];
 accounts: {id: string; closed?: boolean; offbudget?: boolean}[];
 categories: {id: string; hidden?: boolean}[];
 payees: {id: string; transfer_acct?: string | null}[];
}
export interface HistoricalTagAudit {
 oldNotes: string; newNotes: string; tag: string; evidence: string;
 verifiedAt: string; backup: string | null; recovered: boolean;
}
export interface HistoricalTagLedger extends Record<string, unknown> {
 records?: Record<string, {transactionId?: string}>;
 historicalTagAmendments?: Record<string, HistoricalTagAudit[]>;
}
export interface HistoricalTagAction {
 action: 'existing' | 'add-historical-tag'; id: string;
 oldNotes: string; newNotes: string; tag: string;
}

export function classifyHistoricalTag(p: HistoricalTagCandidate,s: HistoricalTagSnapshot,ledger: HistoricalTagLedger): HistoricalTagAction {
 const allowed=new Set(['transactionHistoricalTagAmendment','currency','transactionId','account','payeeId','date','amount','category','importedId','oldNotes','tag','evidence']);
 assert.equal(p.transactionHistoricalTagAmendment,true,'Historical tag operation required');
 for(const k of Object.keys(p))assert(allowed.has(k),`Unexpected field ${k}`);
 assert(Object.hasOwn(BUDGETS,p.currency),'Only CLP/USD supported');
 for(const k of ['transactionId','account','payeeId','date','category','oldNotes','tag','evidence'])assert(typeof p[k]==='string'&&p[k].trim(),`Missing ${k}`);
 assert(/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&!Number.isNaN(Date.parse(p.date))&&new Date(p.date+'T12:00:00Z').toISOString().slice(0,10)===p.date,'Invalid date');
 assert(Number.isSafeInteger(p.amount)&&p.amount<0,'Expected expense amount');
 assert(Object.hasOwn(p,'importedId')&&(p.importedId===null||typeof p.importedId==='string'&&!/^(gmail|manual):/i.test(p.importedId)),'Invalid historical imported ID');
 assert(/^#[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(p.tag),'Invalid tag');
 const count=noteTagTokens(p.oldNotes).filter(x=>x.tag.toLowerCase()===p.tag.toLowerCase()).length;
 assert(count<=1,'Duplicate tag');
 const newNotes=count?p.oldNotes:p.tag+'\n'+p.oldNotes;
 const ts=s.transactions.filter(t=>t.id===p.transactionId);assert.equal(ts.length,1,'Historical transaction not unique');const t=ts[0];
 assert(!t.is_parent&&!t.is_child&&!t.parent_id&&!t.transfer_id&&!t.subtransactions?.length,'Expected simple non-transfer expense');
 for(const [field,key] of [['account','account'],['payee','payeeId'],['date','date'],['amount','amount'],['category','category'],['imported_id','importedId']])assert.equal(t[field]??null,p[key],`Identity mismatch ${field}`);
 assert(s.accounts.some(a=>a.id===p.account&&!a.closed&&!a.offbudget),'Account unavailable');
 assert(s.categories.some(c=>c.id===p.category&&!c.hidden),'Category unavailable');
 assert(s.payees.some(a=>a.id===p.payeeId&&!a.transfer_acct),'Payee unavailable');
 assert(!Object.values(ledger.records??{}).some(r=>r.transactionId===p.transactionId),'Transaction belongs to source ledger');
 assert(t.notes===p.oldNotes||t.notes===newNotes,'Notes changed since preview');
 return {action:t.notes===newNotes?'existing':'add-historical-tag',id:p.transactionId,oldNotes:p.oldNotes,newNotes,tag:p.tag};
}
