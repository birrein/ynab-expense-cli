import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface TransferDestinationCandidate {
  transferDestinationAmendment: unknown;
  currency: string;
  originId: string;
  legId: string;
  downstreamId: string;
  downstreamLegId: string;
  originAccount: string;
  oldDestination: string;
  newDestination: string;
  date: string;
  amount: number;
  evidence: string;
  sourceIds: string[];
  [key: string]: unknown;
}

export interface TransferDestinationTransaction {
  id: string;
  account?: string;
  payee?: string | null;
  transfer_id?: string | null;
  date?: string;
  amount?: number;
  notes?: string | null;
  imported_id?: string | null;
  category?: unknown;
  is_parent?: unknown;
  is_child?: unknown;
  parent_id?: unknown;
  subtransactions?: unknown[] | null;
  reconciled?: unknown;
  [key: string]: unknown;
}

export interface TransferDestinationSnapshot {
  accounts: Array<{ id: string; closed?: unknown; offbudget?: unknown; [key: string]: unknown }>;
  payees: Array<{ id: string; transfer_acct?: string | null; [key: string]: unknown }>;
  transactions: TransferDestinationTransaction[];
  balances: Record<string, number>;
  [key: string]: unknown;
}

export interface TransferDestinationLedger {
  records?: Record<string, { transactionId: string; [key: string]: unknown }>;
  cashflows?: Record<string, { id: string; counterpartId: string; [key: string]: unknown }>;
  historicalTransferAmendments?: Record<string, Array<{
    legId: string;
    oldDestination: string;
    newDestination: string;
    sourceIds: string[];
    evidence: string;
    verifiedAt: string;
    backup: string | null;
    recovered: boolean;
  }>>;
  [key: string]: unknown;
}

export interface TransferDestinationResult {
  action: 'change-destination' | 'existing';
  id: string;
  legId: string;
  oldDestination: string;
  newDestination: string;
  newPayee: string;
}

const fields=new Set(['transferDestinationAmendment','currency','originId','legId','downstreamId','downstreamLegId','originAccount','oldDestination','newDestination','date','amount','evidence','sourceIds']);
const canon=(v: unknown): unknown=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;
const equal=(a: unknown,b: unknown,m?: string): void=>assert.deepEqual(canon(a),canon(b),m);

export function classifyTransferDestination(p: TransferDestinationCandidate,s: TransferDestinationSnapshot,ledger: TransferDestinationLedger): TransferDestinationResult {
 assert.equal(p.transferDestinationAmendment,true,'Expected transfer destination amendment');for(const k of Object.keys(p))assert(fields.has(k),`Unexpected field ${k}`);
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported budget');for(const k of ['originId','legId','downstreamId','downstreamLegId','originAccount','oldDestination','newDestination','date','evidence'] as const)assert(typeof p[k]==='string'&&p[k].trim(),`Missing ${k}`);
 assert(/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&!Number.isNaN(Date.parse(p.date))&&new Date(p.date+'T12:00:00Z').toISOString().slice(0,10)===p.date,'Invalid date');
 assert(Number.isSafeInteger(p.amount)&&p.amount<0,'Invalid amount');assert.equal(new Set([p.originAccount,p.oldDestination,p.newDestination]).size,3,'Distinct accounts required');assert.equal(new Set([p.originId,p.legId,p.downstreamId,p.downstreamLegId]).size,4,'Distinct transactions required');
 assert(Array.isArray(p.sourceIds)&&p.sourceIds.length>=2&&new Set(p.sourceIds).size===p.sourceIds.length&&p.sourceIds.every(x=>typeof x==='string'&&/^[a-f0-9]+$/.test(x)),'Bank evidence source IDs required');
 for(const id of [p.originAccount,p.oldDestination,p.newDestination])assert(s.accounts.some(a=>a.id===id&&!a.closed&&!a.offbudget),'Account unavailable');
 const payee=(id: string)=>{const matches=s.payees.filter(x=>x.transfer_acct===id);assert.equal(matches.length,1,'Transfer payee unavailable or ambiguous');return matches[0]!.id};
 const [pa,pb,pc]=[p.originAccount,p.oldDestination,p.newDestination].map(payee);
 const get=(id: string): TransferDestinationTransaction=>{let ts=s.transactions.filter(t=>t.id===id);assert.equal(ts.length,1,'Transaction missing or ambiguous');return ts[0]!};const o=get(p.originId),l=get(p.legId),d=get(p.downstreamId),dl=get(p.downstreamLegId);
 for(const t of [o,l,d,dl]){assert(!t.is_parent&&!t.is_child&&!t.parent_id&&!t.subtransactions?.length&&!t.reconciled,'Only unreconciled simple transfers');assert.equal(t.category??null,null,'Transfer category mismatch');assert.equal(t.date,p.date,'Transfer date mismatch');}
 for(const t of [o,l]){assert.equal(t.imported_id??null,null,'Only historical unimported transfers supported');assert.equal(t.notes??null,null,'Historical transfer notes must be empty');}
 for(const x of Object.values(ledger.records??{}))assert(![p.originId,p.legId].includes(x.transactionId),'Transaction belongs to source ledger');
 for(const x of Object.values(ledger.cashflows??{}))assert(![p.originId,p.legId].includes(x.id)&&![p.originId,p.legId].includes(x.counterpartId),'Transfer belongs to cashflow ledger');
 assert.equal(o.account,p.originAccount);assert.equal(o.amount,p.amount);assert.equal(o.transfer_id,l.id);assert.equal(l.transfer_id,o.id);assert.equal(l.amount,-p.amount);assert.equal(l.payee,pa);
 assert.equal(d.account,p.newDestination);assert.equal(d.payee,pb);assert.equal(d.amount,p.amount);assert.equal(d.transfer_id,dl.id);assert.equal(dl.account,p.oldDestination);assert.equal(dl.payee,pc);assert.equal(dl.amount,-p.amount);assert.equal(dl.transfer_id,d.id);
 const before=o.payee===pb&&l.account===p.oldDestination,after=o.payee===pc&&l.account===p.newDestination;assert(before||after,'Transfer destination or payee mismatch');
 assert(!s.transactions.some(t=>t.id!==l.id&&t.account===p.newDestination&&t.date===p.date&&t.amount===-p.amount),'Possible duplicate destination credit');
 return {action:after?'existing':'change-destination',id:o.id,legId:l.id,oldDestination:p.oldDestination,newDestination:p.newDestination,newPayee:pc};
}

export { equal as equalTransferDestination };
