import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
export interface Transaction {
  id: string; account: string; date: string; amount: number; notes: string;
  category?: string | null; imported_id?: string; payee?: string;
  is_parent?: boolean; is_child?: boolean; transfer_id?: string | null;
  reconciled?: boolean; schedule?: string | null; cleared?: boolean; subtransactions?: Transaction[];
  [key: string]: unknown;
}
export interface SourceRecord {
  transactionId: string; currency: string; account: string; date: string; amount: number;
  category: string | null; status: string; sourceIds: string[]; verifiedAt: string;
  [key: string]: unknown;
}
export interface Expense {transaction: Transaction; record: SourceRecord; oldText: string; newText: string}
export interface Candidate {
  multipleExpenseReimbursement: boolean; currency: keyof typeof BUDGETS; account: string; date: string;
  amount: number; category: string; payeeId: string; sourceId: string; sourceIds: string[];
  statementId: string; evidence: string; difference: number; expenses: Expense[]; notes: string;
}
export interface Snapshot {
  accounts: {id: string; closed?: boolean; offbudget?: boolean}[];
  categories: {id: string; hidden?: boolean; is_income?: boolean}[];
  payees: {id: string; transfer_acct?: string | null}[];
  transactions: Transaction[]; balances: Record<string, number>; [key: string]: unknown;
}
export interface Audit {status: string; candidate?: Candidate; backup?: string; deposit?: Transaction; verifiedAt?: string}
export interface Ledger {
  records: Record<string, SourceRecord>; multipleReimbursements?: Record<string, Audit>;
  cashflows?: Record<string, {status?: string; [key: string]: unknown}>; [key: string]: unknown;
}
export interface DepositInput {date: string; amount: number; payee: string; category: string; imported_id: string; notes: string; cleared: boolean}
export interface Api {
  sync(): Promise<unknown>; shutdown(): Promise<unknown>;
  updateTransaction(id: string, fields: {category: string; notes: string}): Promise<unknown>;
  addTransactions(account: string, transactions: DepositInput[], options: {runTransfers: boolean; learnCategories: boolean}): Promise<unknown>;
}
export interface Ports {
  connect(syncId: string): Promise<{api: Api}>; snapshot(api: Api): Promise<Snapshot>;
  backup(api: Api, currency: Candidate['currency'], before: Snapshot): Promise<string>;
  requireRun(): Promise<Ledger>; readState(): Promise<Ledger>; save(state: Ledger): Promise<unknown>;
  json(path: string, value: unknown): Promise<unknown>;
}
export interface Action {
  action: 'existing' | 'reconcile'; difference: number; depositId?: string;
  depositAmount?: number; expenseIds?: string[]; category?: string; depositNotes?: string; expenseNotes?: string[];
}
function canon(v: unknown): unknown {
  return Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;
}
export const eq=(a: unknown,b: unknown,m?: string)=>assert.deepEqual(canon(a),canon(b),m);
const url=(id: string)=>`https://mail.google.com/mail/u/0/#all/${id}`;
export const changed=(p: Candidate,x: Expense)=>({...x.transaction,category:p.category,notes:x.transaction.notes.replace(x.oldText,x.newText)});
export const depositNotes=(p: Candidate)=>[p.notes,...p.sourceIds.map(url),`https://drive.google.com/file/d/${p.statementId}/view`,`source=${p.sourceId}`,...p.expenses.map(x=>`reimburses=${x.transaction.id}`)].join('\n');
export function verifyDeposit(p: Candidate,t: Transaction | undefined) {
  assert(t&&!t.is_parent&&!t.is_child&&!t.transfer_id&&!t.reconciled&&!t.schedule);
  for(const [k,v] of Object.entries({account:p.account,date:p.date,amount:p.amount,category:p.category,payee:p.payeeId,imported_id:p.sourceId,notes:depositNotes(p)}))assert.equal(t[k],v,'Deposit mismatch '+k);
}
export function classifyMultipleReimbursement(p: Candidate,s: Snapshot,l: Ledger): Action {
  eq(Object.keys(p).sort(),['multipleExpenseReimbursement','currency','account','date','amount','category','payeeId','sourceId','sourceIds','statementId','evidence','difference','expenses','notes'].sort());
  assert.equal(p.multipleExpenseReimbursement,true); assert(BUDGETS[p.currency]);
  assert(/^bank:[A-Za-z0-9:_-]+$/.test(p.sourceId)); assert(/^[A-Za-z0-9_-]{8,}$/.test(p.statementId));
  assert(/^\d{4}-\d\d-\d\d$/.test(p.date)&&Number.isFinite(Date.parse(p.date))&&new Date(p.date+'T12:00:00Z').toISOString().slice(0,10)===p.date);
  assert(Number.isSafeInteger(p.amount)&&p.amount>0&&Number.isSafeInteger(p.difference)&&p.difference>=0);
  assert(typeof p.evidence==='string'&&p.evidence.length>=30&&typeof p.notes==='string'&&p.notes.length>=20&&!/[\r\n]|https?:|source=|reimburses=/i.test(p.notes));
  if(p.difference)assert(/diferencia|difference/i.test(p.notes),'Disclose difference');
  assert(Array.isArray(p.sourceIds)&&p.sourceIds.length>0&&new Set(p.sourceIds).size===p.sourceIds.length&&p.sourceIds.every(x=>/^[a-f0-9]+$/.test(x)));
  assert(s.accounts.some(a=>a.id===p.account&&!a.closed&&!a.offbudget)); assert(s.categories.some(c=>c.id===p.category&&!c.hidden&&!c.is_income));
  assert(s.payees.some(v=>v.id===p.payeeId&&!v.transfer_acct)); assert(Array.isArray(p.expenses)&&p.expenses.length>=2);
  const ids=new Set<string>(),sources=new Set<string>();
  for(const x of p.expenses){
    eq(Object.keys(x).sort(),['transaction','record','oldText','newText'].sort()); const t=x.transaction,r=x.record;
    assert(t?.id&&!ids.has(t.id)&&t.account&&t.amount<0&&t.category==null&&!t.is_parent&&!t.is_child&&!t.transfer_id&&!t.schedule&&!t.cleared&&!t.reconciled&&!t.subtransactions?.length&&p.date>=t.date); ids.add(t.id);
    assert(s.accounts.some(a=>a.id===t.account&&!a.closed&&!a.offbudget));
    assert(r?.transactionId===t.id&&r.currency===p.currency&&r.account===t.account&&r.date===t.date&&r.amount===t.amount&&r.category==null&&r.status==='pending-category'&&r.verifiedAt&&Array.isArray(r.sourceIds)&&r.sourceIds.length>0&&t.imported_id==='gmail:'+r.sourceIds[0]);
    for(const id of r.sourceIds){assert(!sources.has(id)&&!p.sourceIds.includes(id)); sources.add(id); assert(t.notes.split('\n').includes(url(id)));}
    for(const v of [x.oldText,x.newText])assert(typeof v==='string'&&v&&!/[\r\n#]|https?:|source\s*=|refundOf\s*=/i.test(v));
    assert.notEqual(x.oldText,x.newText); assert.equal(t.notes.split(x.oldText).length,2);
  }
  assert.equal(p.amount+p.expenses.reduce((a,x)=>a+x.transaction.amount,0),p.difference,'Difference does not match deposit and expenses');
  const audit=l.multipleReimbursements?.[p.sourceId]; if(audit?.status==='pending')throw Error('Pending reimbursement needs inspection');
  if(audit){
    assert.equal(audit.status,'complete'); eq(audit.candidate,p,'Audit conflict');
    for(const x of p.expenses){eq(s.transactions.find(t=>t.id===x.transaction.id),changed(p,x),'Audited expense mismatch'); for(const id of x.record.sourceIds){assert.equal(l.records[id]?.transactionId,x.transaction.id); assert.equal(l.records[id]?.category,p.category); assert.equal(l.records[id]?.status,'registered');}}
    const deposits=s.transactions.filter(t=>t.imported_id===p.sourceId); assert.equal(deposits.length,1); eq(deposits[0],audit.deposit,'Audited deposit mismatch'); verifyDeposit(p,deposits[0]);
    return {action:'existing',depositId:deposits[0].id,difference:p.difference};
  }
  assert(!l.cashflows?.[p.sourceId],'Deposit source already in ledger');
  assert(!s.transactions.some(t=>t.imported_id===p.sourceId||p.sourceIds.some(id=>t.notes?.includes(url(id)))),'Deposit source exists');
  assert(!s.transactions.some(t=>t.account===p.account&&t.amount===p.amount&&Math.abs(Date.parse(t.date)-Date.parse(p.date))<=4*86400000),'Possible duplicate deposit');
  for(const x of p.expenses){
    eq(s.transactions.find(t=>t.id===x.transaction.id),x.transaction,'Expense changed or incomplete');
    for(const id of x.record.sourceIds){eq(l.records[id],x.record,'Source ledger mismatch'); const matches=s.transactions.filter(t=>t.imported_id==='gmail:'+id||t.notes?.includes(url(id))); assert.equal(matches.length,1,'Ambiguous expense source'); assert.equal(matches[0].id,x.transaction.id,'Expense source belongs elsewhere');}
    for(const [id,r] of Object.entries(l.records??{}))if(r.transactionId===x.transaction.id)assert(x.record.sourceIds.includes(id),'Unlisted expense source');
  }
  return {action:'reconcile',difference:p.difference,depositAmount:p.amount,expenseIds:[...ids],category:p.category,depositNotes:depositNotes(p),expenseNotes:p.expenses.map(x=>changed(p,x).notes)};
}
