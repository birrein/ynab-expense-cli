import assert from 'node:assert/strict';

export interface CashflowSplitLine {
  amount: number;
  category: string;
  notes: string;
}

export interface CashflowSplitTransaction extends Record<string, unknown> {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string | null;
  category: string | null;
  imported_id: string;
  notes: string;
  cleared: boolean;
  reconciled?: boolean;
  schedule?: unknown;
  is_parent?: boolean;
  is_child?: boolean;
  transfer_id?: string | null;
  subtransactions?: Array<CashflowSplitLine & { id?: string }>;
}

export interface CashflowSplitCandidate extends Record<string, unknown> {
  cashflowSplitResolution: unknown;
  currency: string;
  evidence: unknown;
  newText: string;
  oldText: string;
  oldTransaction: CashflowSplitTransaction;
  sourceId: string;
  splits: CashflowSplitLine[];
}

export interface CashflowSplitSnapshot {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean }>;
  categories: Array<{ id: string; hidden?: boolean; is_income?: boolean }>;
  transactions: CashflowSplitTransaction[];
  [key: string]: unknown;
}

export interface CashflowSplitLedger {
  cashflows: Record<string, {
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
  cashflowSplitResolutions?: Record<string, { candidate: CashflowSplitCandidate; backup: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export type CashflowSplitAction =
  | { action: 'existing'; id: string }
  | { action: 'resolve'; id: string; newNotes: string };

const canon=(v: unknown): unknown=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;
const eq=(a: unknown,b: unknown,m?: string)=>assert.deepEqual(canon(a),canon(b),m);
export const eqCashflowSplitValues=eq;

function newNotes(p: CashflowSplitCandidate): string {const t=p.oldTransaction.notes;assert(typeof t==='string'&&typeof p.oldText==='string'&&p.oldText&&typeof p.newText==='string'&&p.newText);assert(!/https?:|source=|refundOf=|#/.test(p.oldText+' '+p.newText),'Protected provenance or tag');let i=t.indexOf(p.oldText);assert(i>=0&&i===t.lastIndexOf(p.oldText),'Old note text must appear once');return t.slice(0,i)+p.newText+t.slice(i+p.oldText.length)}

export function verifyCashflowSplit(p: CashflowSplitCandidate,t: CashflowSplitTransaction): void {assert(t&&t.is_parent&&!t.is_child&&!t.transfer_id);for(const k of ['id','account','date','amount','payee','imported_id','cleared','reconciled','schedule'])eq(t[k],p.oldTransaction[k],'Parent identity changed: '+k);assert.equal(t.notes,newNotes(p));assert.equal(t.category,null);for(const k of Object.keys(p.oldTransaction))if(!['is_parent','subtransactions','notes','category'].includes(k))eq(t[k],p.oldTransaction[k],'Parent field changed: '+k);assert.equal(t.subtransactions!.length,p.splits.length);const sorted=(x: readonly CashflowSplitLine[])=>x.map(v=>JSON.stringify([v.amount,v.category,v.notes??''])).sort();eq(sorted(t.subtransactions!),sorted(p.splits),'Split differs');}

export function classifyCashflowSplit(p: CashflowSplitCandidate,s: CashflowSplitSnapshot,l: CashflowSplitLedger,BUDGETS: Readonly<Record<string,unknown>>): CashflowSplitAction {
 eq(Object.keys(p).sort(),['cashflowSplitResolution','currency','evidence','newText','oldText','oldTransaction','sourceId','splits'].sort());assert.equal(p.cashflowSplitResolution,true);assert(BUDGETS[p.currency]);assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30);const t=p.oldTransaction;assert(t&&t.id&&t.account&&t.date&&t.amount<0&&t.imported_id===p.sourceId&&t.category===null&&!t.is_parent&&!t.is_child&&!t.transfer_id&&!t.reconciled&&!t.schedule&&!t.subtransactions?.length);newNotes(p);
 assert(s.accounts.some(a=>a.id===t.account&&!a.closed&&!a.offbudget));assert(Array.isArray(p.splits)&&p.splits.length>=2);let cats=new Set<string>();for(const x of p.splits){eq(Object.keys(x).sort(),['amount','category','notes']);assert(Number.isSafeInteger(x.amount)&&x.amount<0&&x.category&&!cats.has(x.category)&&typeof x.notes==='string');cats.add(x.category);assert(s.categories.some(c=>c.id===x.category&&!c.hidden&&!c.is_income))}assert.equal(p.splits.reduce((a,x)=>a+x.amount,0),t.amount);
 let rec=l.cashflows?.[p.sourceId];assert(rec&&rec.id===t.id&&rec.type==='expense'&&rec.currency===p.currency&&rec.account===t.account&&rec.date===t.date&&rec.amount===t.amount&&rec.verifiedAt&&rec.status!=='superseded-duplicate','Ledger mismatch');let found=s.transactions.filter(x=>x.id===t.id);assert.equal(found.length,1);let audit=l.cashflowSplitResolutions?.[t.id];if(audit){eq(audit.candidate,p,'Audit conflict');verifyCashflowSplit(p,found[0]);return{action:'existing',id:t.id}}assert.equal(rec.category,null);assert.equal(rec.status,'review');eq(found[0],t,'Identity mismatch or unverified previous write');return{action:'resolve',id:t.id,newNotes:newNotes(p)};
}
