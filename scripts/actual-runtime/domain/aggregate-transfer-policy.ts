import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface AggregateTransferRow extends Record<string, unknown> {
  id: string; account: string; date: string; amount: number; payee: string; transfer_id: string;
  category?: unknown; notes?: unknown; imported_id?: unknown; is_parent?: unknown; is_child?: unknown;
  parent_id?: unknown; subtransactions?: unknown[] | null; reconciled?: unknown; schedule?: unknown;
}
export interface AggregateTransferCandidate extends Record<string, unknown> {
  aggregateTransferRetirement: boolean; currency: keyof typeof BUDGETS; originAccount: string; destination: string;
  date: string; amount: number; oldOrigin: AggregateTransferRow; oldDestination: AggregateTransferRow;
  components: Array<{ originId: string; destinationId: string; sourceId: string }>;
  statementFileId: string; evidence: string;
}
export interface AggregateTransferSnapshot extends Record<string, unknown> {
  accounts: Array<{ id: string; closed?: unknown; offbudget?: unknown }>;
  payees: Array<{ id: string; transfer_acct: string }>;
  transactions: AggregateTransferRow[]; balances: Record<string, number>;
}
export interface AggregateTransferLedger extends Record<string, unknown> {
  cashflows?: Record<string, { type?: string; id: string; counterpartId: string; status?: string }>;
  records?: Record<string, { transactionId: string }>;
  aggregateTransferRetirements?: Record<string, { candidate: AggregateTransferCandidate; oldTransactions: AggregateTransferRow[]; backup?: string; verifiedAt?: string }>;
}
export type AggregateTransferAction = { action: 'retire' | 'existing'; id: string; legId: string };

const keys = new Set(['aggregateTransferRetirement','currency','originAccount','destination','date','amount','oldOrigin','oldDestination','components','statementFileId','evidence']);
const f = ['id','account','date','amount','payee','transfer_id','category','notes','imported_id'];
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canon(a), canon(b), m);

export function classifyAggregateTransfer(p: AggregateTransferCandidate, s: AggregateTransferSnapshot, ledger: AggregateTransferLedger): AggregateTransferAction {
 assert.equal(p.aggregateTransferRetirement,true);for(const k of Object.keys(p))assert(keys.has(k));assert(Object.hasOwn(BUDGETS,p.currency));for(const k of ['originAccount','destination','date','statementFileId','evidence'])assert(typeof p[k]==='string'&&p[k].trim());assert(/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId));assert(/^\d{4}-\d\d-\d\d$/.test(p.date)&&Number.isFinite(Date.parse(p.date))&&new Date(p.date+'T12:00:00Z').toISOString().slice(0,10)===p.date);assert(Number.isSafeInteger(p.amount)&&p.amount<0);assert.notEqual(p.originAccount,p.destination);for(const id of [p.originAccount,p.destination])assert(s.accounts.some(a=>a.id===id&&!a.closed&&!a.offbudget));
 for(const x of [p.oldOrigin,p.oldDestination]){assert(x&&typeof x==='object');eq(Object.keys(x).sort(),[...f].sort(),'Historical fields mismatch')}const o=p.oldOrigin,l=p.oldDestination;assert.notEqual(o.id,l.id);eq([o.account,o.date,o.amount,o.transfer_id,o.category],[p.originAccount,p.date,p.amount,l.id,null]);eq([l.account,l.date,l.amount,l.transfer_id,l.category],[p.destination,p.date,-p.amount,o.id,null]);const getpay=(id:string):string=>{const x=s.payees.filter(v=>v.transfer_acct===id);assert.equal(x.length,1);return x[0].id};assert.equal(o.payee,getpay(p.destination));assert.equal(l.payee,getpay(p.originAccount));
 assert(Array.isArray(p.components)&&p.components.length>=2);let sum=0,seen=new Set<string>([o.id,l.id]);for(const x of p.components){eq(Object.keys(x).sort(),['destinationId','originId','sourceId']);assert(typeof x.sourceId==='string'&&x.sourceId);assert(!seen.has(x.originId)&&!seen.has(x.destinationId));seen.add(x.originId);seen.add(x.destinationId);const rec=ledger.cashflows?.[x.sourceId];assert(rec&&rec.type==='transfer'&&rec.id===x.originId&&rec.counterpartId===x.destinationId&&rec.status!=='superseded-duplicate','Component ledger mismatch');const a=s.transactions.find(t=>t.id===x.originId),b=s.transactions.find(t=>t.id===x.destinationId);assert(a&&b,'Missing component pair');assert(a.amount<0&&a.account===p.originAccount&&b.account===p.destination&&a.date===p.date&&b.date===p.date&&a.amount===-b.amount&&a.transfer_id===b.id&&b.transfer_id===a.id&&a.payee===getpay(p.destination)&&b.payee===getpay(p.originAccount)&&a.imported_id===x.sourceId&&!a.category&&!b.category&&!a.is_parent&&!b.is_parent&&!a.is_child&&!b.is_child,'Component conflict');sum+=a.amount;}assert.equal(sum,p.amount,'Component sum mismatch');
 const old=s.transactions.filter(t=>[o.id,l.id].includes(t.id));if(!old.length){const audit=ledger.aggregateTransferRetirements?.[o.id];assert(audit,'Missing audit');eq(audit.candidate,p,'Audit mismatch');return{action:'existing',id:o.id,legId:l.id}}
 assert.equal(old.length,2,'Missing historical leg');for(const expected of [o,l]){let t=old.find(x=>x.id===expected.id)!;for(const k of f)assert.equal(t[k]??null,expected[k]??null,'Historical mismatch '+k);assert(!t.is_parent&&!t.is_child&&!t.parent_id&&!t.subtransactions?.length&&!t.reconciled&&!t.schedule,'Invalid historical transfer')}for(const x of Object.values(ledger.records??{}))assert(![o.id,l.id].includes(x.transactionId),'Historical ledger conflict');for(const x of Object.values(ledger.cashflows??{}))assert(![o.id,l.id].includes(x.id)&&![o.id,l.id].includes(x.counterpartId),'Historical ledger conflict');return{action:'retire',id:o.id,legId:l.id};
}
