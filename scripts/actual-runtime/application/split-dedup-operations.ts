import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifySplitDedup, eq} from '../domain/split-dedup-policy.ts';
import type {SplitDedupAction, SplitDedupCandidate, SplitDedupLedger, SplitDedupSnapshot} from '../domain/split-dedup-policy.ts';

export interface SplitDedupApplicationLedger extends SplitDedupLedger {}

interface SplitDedupApi {
 sync(): Promise<void>;
 deleteTransaction(id: string): Promise<void>;
 shutdown(): Promise<void>;
}

export interface SplitDedupPorts {
 readState(): Promise<SplitDedupApplicationLedger>;
 requireRun(): Promise<SplitDedupApplicationLedger>;
 connect(syncId: string): Promise<{api: SplitDedupApi}>;
 snapshot(api: SplitDedupApi): Promise<SplitDedupSnapshot>;
 backup(api: SplitDedupApi, currency: SplitDedupCandidate['currency'], before: SplitDedupSnapshot): Promise<string>;
 json(path: string, value: unknown): Promise<void>;
 save(ledger: SplitDedupApplicationLedger): Promise<void>;
}

export async function retireSplitDedup(p: SplitDedupCandidate,commit: boolean,d: SplitDedupPorts) {
 assert(BUDGETS[p.currency]);let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before!:SplitDedupSnapshot,action!:SplitDedupAction,dir!:string;
 try{before=await d.snapshot(api);action=classifySplitDedup(p,before,ledger);if(!commit)return {...action,candidate:p};if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalSplitDeduplications![p.oldParent.id]!.backup};dir=await d.backup(api,p.currency,before);await d.json(dir+'/split-dedup.json',{candidate:p});await api.sync();eq(await d.snapshot(api),before,'Budget changed before retirement');classifySplitDedup(p,before,await d.requireRun());await api.deleteTransaction(p.oldParent.id);await api.sync()}finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));try{const after=await d.snapshot(api),old=p.oldParent;assert(!after.transactions.some(t=>t.id===old.id),'Split remains');const expected={...before,transactions:before.transactions.filter(t=>t.id!==old.id),balances:{...before.balances,[old.account]:before.balances[old.account]-old.amount}};const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;eq(ar,br,'Unrelated state changed');assert.equal(at.length,bt.length);const byId=new Map(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length);for(const t of bt)eq(byId.get(t.id),t,'Unrelated transaction changed');await d.json(dir+'/after.json',after);ledger=await d.requireRun();ledger.historicalSplitDeduplications??={};ledger.historicalSplitDeduplications[old.id]={candidate:p,backup:dir,verifiedAt:new Date().toISOString()};await d.save(ledger);return {...action,verified:true,backup:dir}}finally{await api.shutdown()}
}
