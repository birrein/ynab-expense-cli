import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

type Currency = keyof typeof BUDGETS;
type Transaction = {
  id: string; account: string; payee: string; category: string; amount: number; date: string; notes: string;
  imported_id?: string | null; is_parent?: boolean; is_child?: boolean; parent_id?: string | null;
  transfer_id?: string | null; schedule?: unknown; reconciled?: boolean; cleared: boolean;
  subtransactions?: unknown[]; [key: string]: unknown;
};
type Installment = { number: number; oldTransaction: Transaction; newDate: string; statementFileId: string };
type Candidate = {
  historicalInstallmentSeriesDateCorrection: true; currency: Currency; seriesLabel: string;
  purchaseMessageId: string; preserveCleared: boolean; evidence: string; installments: Installment[];
};
type Snapshot = {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean }>;
  payees: Array<{ id: string; transfer_acct?: unknown }>;
  categories: Array<{ id: string; hidden?: boolean; is_income?: boolean }>;
  transactions: Transaction[];
};
type Ledger = {
  records?: Record<string, { transactionId?: string }>;
  cashflows?: Record<string, { id?: string; counterpartId?: string }>;
  historicalInstallmentSeriesDateCorrections?: Record<string, { status?: string; candidate?: Candidate }>;
};

const canon = (x: unknown): unknown => Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k,canon((x as Record<string, unknown>)[k])])) : x;
const eq = (a: unknown,b: unknown,m?: string): void => assert.deepEqual(canon(a),canon(b),m);
const valid = (d: unknown): d is string => typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d+'T12:00:00Z'))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
const month = (d: string): number => Number(d.slice(0,4))*12+Number(d.slice(5,7));
const target = (row: Installment): Transaction => ({...row.oldTransaction,date:row.newDate});

export function classifySeriesDates(p: Candidate,s: Snapshot,l: Ledger) {
 eq(Object.keys(p).sort(),['historicalInstallmentSeriesDateCorrection','currency','seriesLabel','purchaseMessageId','preserveCleared','evidence','installments'].sort());
 assert.equal(p.historicalInstallmentSeriesDateCorrection,true);assert(BUDGETS[p.currency]);assert(typeof p.seriesLabel==='string'&&p.seriesLabel.trim().length>=8);
 assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30);assert(/^[a-f0-9]{16}$/i.test(p.purchaseMessageId));assert.equal(p.preserveCleared,true);
 const rows=p.installments;assert(Array.isArray(rows)&&rows.length>=3&&rows.length<=24);const ids=new Set<unknown>(),docs=new Set<string>(),newDates=new Set<string>();let first!: Transaction;
 for(let i=0;i<rows.length;i++){
  const r=rows[i]!,t=r.oldTransaction;eq(Object.keys(r).sort(),['number','oldTransaction','newDate','statementFileId'].sort());assert.equal(r.number,i+1);
  assert(t?.id&&!ids.has(t.id)&&valid(t.date)&&valid(r.newDate)&&r.newDate!==t.date);ids.add(t.id);assert(!newDates.has(r.newDate));newDates.add(r.newDate);
  assert(/^[A-Za-z0-9_-]{8,}$/.test(r.statementFileId)&&!docs.has(r.statementFileId));docs.add(r.statementFileId);
  assert(typeof t.notes==='string'&&t.notes.toLowerCase().includes(p.seriesLabel.toLowerCase())&&/#cuotas\b/i.test(t.notes));assert(new RegExp(`(?<!\\d)0?${i+1}/0?${rows.length}(?!\\d)`).test(t.notes));
  assert(Number.isSafeInteger(t.amount)&&t.amount<0&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.transfer_id&&!t.schedule&&t.reconciled===false&&!t.imported_id&&!t.subtransactions?.length&&typeof t.cleared==='boolean');
  if(!first)first=t;else {assert.equal(t.account,first.account);assert.equal(t.payee,first.payee);assert.equal(t.category,first.category);assert.equal(month(r.newDate),month(rows[i-1].newDate)+1);assert(t.date>rows[i-1].oldTransaction.date)}
 }
 assert(s.accounts.some(a=>a.id===first.account&&!a.closed&&!a.offbudget));assert(s.payees.some(a=>a.id===first.payee&&!a.transfer_acct));assert(s.categories.some(a=>a.id===first.category&&!a.hidden&&!a.is_income));
 for(const r of Object.values(l.records??{}))assert(!ids.has(r.transactionId),'Series belongs to source ledger');for(const r of Object.values(l.cashflows??{}))assert(!ids.has(r.id)&&!ids.has(r.counterpartId),'Series belongs to cashflow ledger');
 const audit=l.historicalInstallmentSeriesDateCorrections?.[p.purchaseMessageId];if(audit?.status==='pending')throw Error('Pending series correction requires manual investigation');
 const found=rows.map(r=>{let x=s.transactions.filter(t=>t.id===r.oldTransaction.id);assert.equal(x.length,1,'Missing series item');return x[0]!});
 if(audit){assert.equal(audit.status,'complete');eq(audit.candidate,p,'Audit conflict');rows.forEach((r,i)=>eq(found[i],target(r),'Completed series changed'));return{action:'existing',ids:[...ids]}}
 rows.forEach((r,i)=>eq(found[i],r.oldTransaction,'Series snapshot changed'));
 for(const r of rows)assert(!s.transactions.some(t=>!ids.has(t.id)&&t.account===first.account&&t.payee===first.payee&&t.date===r.newDate&&typeof t.notes==='string'&&t.notes.toLowerCase().includes(p.seriesLabel.toLowerCase())&&new RegExp(`(?<!\\d)0?${r.number}/0?${rows.length}(?!\\d)`).test(t.notes)),'Conflicting target installment');
 return{action:'amend-series-dates',items:rows.map(r=>({id:r.oldTransaction.id,from:r.oldTransaction.date,to:r.newDate,amount:r.oldTransaction.amount,cleared:r.oldTransaction.cleared}))};
}
