import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

type Transaction = {
  id: string; account: string; date: string; amount: number; payee?: unknown; category?: unknown;
  notes?: unknown; transfer_id?: unknown; imported_id?: unknown; starting_balance_flag?: unknown;
  is_parent?: unknown; is_child?: unknown; parent_id?: unknown; subtransactions?: unknown[] | null;
  cleared?: unknown; reconciled?: unknown; schedule?: unknown; tombstone?: unknown;
  [key: string]: unknown;
};
type Candidate = {
  historicalCreditTransferConversion: unknown; currency: string; oldTransaction: Transaction;
  originAccount: string; receiptMessageId: string; statementFileId: string; notes: string; evidence: string;
  [key: string]: unknown;
};
type Account = { id: string; closed?: unknown; offbudget?: unknown; [key: string]: unknown };
type Payee = { id: string; transfer_acct?: unknown; [key: string]: unknown };
type Snapshot = { accounts: Account[]; payees: Payee[]; transactions: Transaction[]; [key: string]: unknown };
type Audit = { status?: unknown; candidate?: unknown; legId?: unknown; [key: string]: unknown };
type LedgerRecord = { transactionId?: unknown; [key: string]: unknown };
type Cashflow = { sourceIds?: unknown[] | null; id?: unknown; counterpartId?: unknown; [key: string]: unknown };
type Ledger = {
  historicalCreditTransferConversions?: Record<string, Audit>;
  records?: Record<string, LedgerRecord>;
  cashflows?: Record<string, Cashflow>;
  [key: string]: unknown;
};
export type HistoricalCreditTransferResult =
  | { action: 'convert'; id: string; newPayee: string }
  | { action: 'existing'; id: string; legId: string; newPayee: string };

const creditFields = new Set(['historicalCreditTransferConversion','currency','oldTransaction','originAccount','receiptMessageId','statementFileId','notes','evidence']);
const canon = (v: unknown): unknown => Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;
const eq = (a: unknown,b: unknown,m?: string): void => assert.deepEqual(canon(a),canon(b),m);

export function classifyHistoricalCreditTransfer(p: Candidate,s: Snapshot,ledger: Ledger): HistoricalCreditTransferResult {
 assert.equal(p.historicalCreditTransferConversion,true);for(const k of Object.keys(p))assert(creditFields.has(k),'Unexpected field '+k);assert(Object.hasOwn(BUDGETS,p.currency));
 const t=p.oldTransaction;assert(t&&typeof t==='object'&&!Array.isArray(t));assert(typeof t.id==='string'&&t.id&&typeof t.account==='string'&&t.account&&typeof p.originAccount==='string'&&p.originAccount&&p.originAccount!==t.account);assert(Number.isSafeInteger(t.amount)&&t.amount>0);assert(typeof t.date==='string'&&/^\d{4}-\d\d-\d\d$/.test(t.date)&&Number.isFinite(Date.parse(t.date))&&new Date(t.date+'T12:00:00Z').toISOString().slice(0,10)===t.date);
 assert(typeof p.receiptMessageId==='string'&&/^[a-f0-9]{16}$/.test(p.receiptMessageId));assert(typeof p.statementFileId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId));assert(typeof p.evidence==='string'&&p.evidence.trim());
 assert(typeof p.notes==='string'&&p.notes.split('\n').length===3);let lines=p.notes.split('\n');assert(lines[0].trim()&&!lines[0].includes('#')&&!lines[0].includes('http')&&lines[1]==='https://mail.google.com/mail/u/0/#all/'+p.receiptMessageId&&lines[2]==='https://drive.google.com/file/d/'+p.statementFileId+'/view');
 assert(!t.payee&&!t.category&&!t.transfer_id&&!t.imported_id&&!t.starting_balance_flag&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.subtransactions?.length&&!t.cleared&&!t.reconciled&&!t.schedule&&!t.tombstone);assert(typeof t.notes==='string'&&t.notes.trim()&&!t.notes.includes('http')&&!t.notes.includes('#')&&!t.notes.includes('source='));
 for(const id of [p.originAccount,t.account])assert(s.accounts.some(x=>x.id===id&&!x.closed&&!x.offbudget),'Inactive account');const op=s.payees.filter(x=>x.transfer_acct===p.originAccount),dp=s.payees.filter(x=>x.transfer_acct===t.account);assert.equal(op.length,1);assert.equal(dp.length,1);
 const audit=ledger.historicalCreditTransferConversions?.[t.id];if(audit){assert.equal(audit.status,'complete','Pending conversion requires investigation');eq(audit.candidate,p,'Audit candidate conflict');}
 assert(!ledger.records?.[p.receiptMessageId],'Receipt belongs to another ledger record');for(const x of Object.values(ledger.cashflows??{}))assert(!(x.sourceIds??[]).includes(p.receiptMessageId),'Receipt belongs to another cashflow');
 for(const x of Object.values(ledger.records??{}))assert.notEqual(x.transactionId,t.id,'Credit belongs to ledger');for(const x of Object.values(ledger.cashflows??{}))assert(![x.id,x.counterpartId].includes(t.id),'Credit belongs to ledger');
 assert(!s.transactions.some(x=>x.id!==t.id&&x.id!==audit?.legId&&String(x.notes??'').includes('https://mail.google.com/mail/u/0/#all/'+p.receiptMessageId)),'Receipt linked to another transaction');
 const current=s.transactions.filter(x=>x.id===t.id);assert.equal(current.length,1);const cur=current[0];
 if(audit){const leg=s.transactions.find(x=>x.id===audit.legId);assert(leg);eq(cur,{...t,payee:op[0].id,category:null,notes:p.notes,transfer_id:leg.id},'Converted credit differs');assert.equal(leg.account,p.originAccount);assert.equal(leg.amount,-t.amount);assert.equal(leg.date,t.date);assert.equal(leg.transfer_id,t.id);assert.equal(leg.payee,dp[0].id);assert.equal(leg.category??null,null);assert.equal(leg.imported_id??null,null);assert.equal(leg.notes,p.notes);assert(!s.transactions.some(x=>x.id!==leg.id&&x.account===p.originAccount&&x.amount===-t.amount&&Math.abs(Date.parse(x.date)-Date.parse(t.date))<=4*86400000),'Additional origin duplicate');return{action:'existing',id:t.id,legId:leg.id,newPayee:op[0].id};}
 eq(cur,t,'Historical credit changed');assert(!s.transactions.some(x=>x.account===p.originAccount&&x.amount===-t.amount&&Math.abs(Date.parse(x.date)-Date.parse(t.date))<=4*86400000),'Possible duplicate origin');return{action:'convert',id:t.id,newPayee:op[0].id};
}
