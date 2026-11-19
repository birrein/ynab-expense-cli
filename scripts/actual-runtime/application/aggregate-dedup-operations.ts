import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifyAggregateDedup} from '../domain/aggregate-dedup-policy.ts';
import type {AggregateDedupAction, AggregateDedupCandidate, AggregateDedupCashflow, AggregateDedupLedger, AggregateDedupSnapshot, AggregateDedupTransaction} from '../domain/aggregate-dedup-policy.ts';

export interface AggregateDedupApi {
 sync(): Promise<void>;
 shutdown(): Promise<void>;
 deleteTransaction(id: string): Promise<void>;
}
export interface AggregateDedupRetirementAudit extends Record<string, unknown> {
 candidate: AggregateDedupCandidate; aggregate: AggregateDedupTransaction | undefined; originalLedger: AggregateDedupCashflow | null; backup?: string; verifiedAt?: string;
}
export interface AggregateDedupApplicationLedger extends AggregateDedupLedger {
 aggregateDuplicateRetirements?: Record<string, AggregateDedupRetirementAudit>;
}
export interface AggregateDedupPorts {
 connect(syncId: string): Promise<{api: AggregateDedupApi}>;
 snapshot(api: AggregateDedupApi): Promise<AggregateDedupSnapshot>;
 backup(api: AggregateDedupApi, currency: string, before: AggregateDedupSnapshot): Promise<string>;
 requireRun(): Promise<AggregateDedupApplicationLedger>;
 readState(): Promise<AggregateDedupApplicationLedger>;
 save(ledger: AggregateDedupApplicationLedger): Promise<void>;
 json(path: string, value: unknown): Promise<void>;
}

const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canon(a),canon(b),m);

export async function retireAggregateDedup(p: AggregateDedupCandidate, commit: boolean, d: AggregateDedupPorts): Promise<Record<string, unknown>> {
 assert(Object.hasOwn(BUDGETS,p.currency));let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before:AggregateDedupSnapshot,action:AggregateDedupAction,dir:string;
 try{before=await d.snapshot(api);action=classifyAggregateDedup(p,before,ledger);if(!commit)return {...action,candidate:p};if(action.action==='existing')return {...action,verified:true,backup:ledger.aggregateDuplicateRetirements![p.aggregateId].backup};dir=await d.backup(api,p.currency,before);await d.json(dir+'/aggregate-dedup.json',{candidate:p,aggregate:before.transactions.find(t=>t.id===p.aggregateId),ledger:ledger.cashflows?.[p.sourceId]??null});await api.sync();eq(await d.snapshot(api),before,'Budget changed before retirement');classifyAggregateDedup(p,before,await d.requireRun());await api.deleteTransaction(p.aggregateId);await api.sync();}finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));try{const after=await d.snapshot(api);assert(!after.transactions.some(t=>t.id===p.aggregateId),'Aggregate remains');const expected={...before,transactions:before.transactions.filter(t=>t.id!==p.aggregateId),balances:{...before.balances,[p.account]:before.balances[p.account]-p.amount}};const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;eq(ar,br,'Unrelated state changed');assert.equal(at.length,bt.length);const byId=new Map<string,AggregateDedupTransaction>(at.map((t):[string,AggregateDedupTransaction]=>[t.id,t]));assert.equal(byId.size,at.length);for(const t of bt)eq(byId.get(t.id),t,'Other transaction changed');await d.json(dir+'/after.json',after);ledger=await d.requireRun();ledger.aggregateDuplicateRetirements??={};ledger.aggregateDuplicateRetirements[p.aggregateId]={candidate:p,aggregate:before.transactions.find(t=>t.id===p.aggregateId),originalLedger:ledger.cashflows?.[p.sourceId]??null,backup:dir,verifiedAt:new Date().toISOString()};if(!p.historicalAggregate)ledger.cashflows![p.sourceId]={...ledger.cashflows![p.sourceId],status:'superseded-duplicate',retainedIds:p.components.map(t=>t.id),retirementBackup:dir};await d.save(ledger);return {...action,verified:true,backup:dir}}finally{await api.shutdown()}
}
