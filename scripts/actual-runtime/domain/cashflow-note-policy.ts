import assert from 'node:assert/strict';

export interface CashflowNoteTransaction extends Record<string, unknown> {
  id: string;
  account: string;
  date: string;
  amount: number;
  imported_id: string;
  category: string | null;
  notes: string;
  is_parent?: boolean;
  is_child?: boolean;
  parent_id?: string | null;
  transfer_id?: string | null;
  subtransactions?: unknown[];
}

export interface CashflowNoteCandidate extends Record<string, unknown> {
  cashflowNotesAmendment: unknown;
  currency: string;
  evidence: unknown;
  newText: string;
  oldText: string;
  oldTransaction: CashflowNoteTransaction;
  sourceId: string;
}

export interface CashflowNoteSnapshot {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean }>;
  transactions: CashflowNoteTransaction[];
  [key: string]: unknown;
}

export interface CashflowNoteLedger {
  cashflows?: Record<string, {
    id: string;
    type: string;
    currency: string;
    account: string;
    date: string;
    amount: number;
    category: string | null;
    verifiedAt?: unknown;
    status?: string;
    [key: string]: unknown;
  }>;
  cashflowNotesAmendments?: Record<string, { candidate: CashflowNoteCandidate; backup: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export type CashflowNoteAction =
  | { action: 'existing'; id: string; newNotes: string }
  | { action: 'amend'; id: string; oldNotes: string; newNotes: string };

const canon=(v: unknown): unknown=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;
const eq=(a: unknown,b: unknown,m?: string)=>assert.deepEqual(canon(a),canon(b),m);

export function classifyCashflowNotes(p: CashflowNoteCandidate, s: CashflowNoteSnapshot, ledger: CashflowNoteLedger, BUDGETS: Readonly<Record<string, unknown>>): CashflowNoteAction {
 assert.equal(p.cashflowNotesAmendment,true);eq(Object.keys(p).sort(),['cashflowNotesAmendment','currency','evidence','newText','oldText','oldTransaction','sourceId']);assert(BUDGETS[p.currency]);for(const k of ['evidence','sourceId','oldText','newText'] as const)assert(typeof p[k]==='string'&&p[k].trim(),'Missing '+k);assert.notEqual(p.oldText,p.newText);for(const text of [p.oldText,p.newText])assert(!/[\r\n#]|https?:|source\s*=|refundOf\s*=/i.test(text),'Protected metadata');
 const t=p.oldTransaction;assert(t&&typeof t.id==='string'&&typeof t.notes==='string'&&t.amount<0&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.transfer_id&&!t.subtransactions?.length,'Invalid expense');assert.equal(t.imported_id,p.sourceId,'Source mismatch');assert.equal(t.notes.split(p.oldText).length,2,'Old text must occur once');const pos=t.notes.indexOf(p.oldText),end=pos+p.oldText.length;for(const pattern of [/https?:\/\/\S+/gi,/#[\p{L}\p{N}_-]+/gu,/^(?:source|refundOf)=.*$/gm])for(const m of t.notes.matchAll(pattern))assert(end<=m.index||pos>=m.index+m[0].length,'Edit overlaps protected metadata');
 const record=ledger.cashflows?.[p.sourceId];assert(record&&record.id===t.id&&record.type==='expense'&&record.currency===p.currency&&record.account===t.account&&record.date===t.date&&record.amount===t.amount&&record.category===t.category&&record.verifiedAt&&record.status!=='superseded-duplicate','Ledger mismatch');assert(s.accounts.some(x=>x.id===t.account&&!x.closed&&!x.offbudget),'Account unavailable');const matches=s.transactions.filter(x=>x.id===t.id);assert.equal(matches.length,1,'Transaction missing');const newNotes=t.notes.slice(0,pos)+p.newText+t.notes.slice(end),live=matches[0];
 if(live.notes===newNotes){const audit=ledger.cashflowNotesAmendments?.[t.id];assert(audit,'Amendment absent audit');eq(audit.candidate,p,'Audit mismatch');eq(live,{...t,notes:newNotes},'Other fields changed');return{action:'existing',id:t.id,newNotes};}eq(live,t,'Old transaction mismatch');return{action:'amend',id:t.id,oldNotes:t.notes,newNotes};
}
