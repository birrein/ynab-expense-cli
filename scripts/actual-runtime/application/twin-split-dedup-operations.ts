import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifyTwinSplitDedup,eq} from '../domain/twin-split-dedup-policy.ts';
import type {TwinSplitDedupAction,TwinSplitDedupCandidate,TwinSplitDedupLedger,TwinSplitDedupSnapshot} from '../domain/twin-split-dedup-policy.ts';

export interface TwinSplitDedupApi {
 sync():Promise<void>;
 shutdown():Promise<void>;
 deleteTransaction(id:string):Promise<void>;
}
export interface TwinSplitDedupApplicationLedger extends TwinSplitDedupLedger {
 historicalTwinSplitDeduplications?:Record<string,any>;
}
export interface TwinSplitDedupPorts {
 connect(syncId:string):Promise<{api:TwinSplitDedupApi}>;
 snapshot(api:TwinSplitDedupApi):Promise<TwinSplitDedupSnapshot>;
 backup(api:TwinSplitDedupApi,currency:string,before:TwinSplitDedupSnapshot):Promise<string>;
 requireRun():Promise<TwinSplitDedupApplicationLedger>;
 readState():Promise<TwinSplitDedupApplicationLedger>;
 save(ledger:TwinSplitDedupApplicationLedger):Promise<void>;
 json(path:string,value:unknown):Promise<void>;
}

export async function retireTwinSplitDedup(p:TwinSplitDedupCandidate,commit:boolean,d:TwinSplitDedupPorts):Promise<Record<string,unknown>>{
 assert(p&&Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');
 let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before!:TwinSplitDedupSnapshot,action!:TwinSplitDedupAction,dir!:string;
 try{
  before=await d.snapshot(api);action=classifyTwinSplitDedup(p,before,ledger);
  if(!commit)return {...action,candidate:p};
  if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalTwinSplitDeduplications![p.oldParent.id].backup};
  dir=await d.backup(api,p.currency,before);await d.json(dir+'/twin-split-dedup.json',{candidate:p});await api.sync();eq(await d.snapshot(api),before,'Budget changed before retirement');
  ledger=await d.requireRun();classifyTwinSplitDedup(p,before,ledger);ledger.historicalTwinSplitDeduplications??={};assert(!ledger.historicalTwinSplitDeduplications[p.oldParent.id],'Audit appeared concurrently');ledger.historicalTwinSplitDeduplications[p.oldParent.id]={status:'pending',candidate:p,backup:dir};await d.save(ledger);
  await d.requireRun();await api.deleteTransaction(p.oldParent.id);await api.sync();
 }finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));
 try{
  const after=await d.snapshot(api),old=p.oldParent;assert(!after.transactions.some(t=>t.id===old.id),'Old split remains');
  const expected={...before,transactions:before.transactions.filter(t=>t.id!==old.id),balances:{...before.balances,[old.account]:before.balances[old.account]-old.amount}};
  const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;eq(ar,br,'Unrelated state changed');assert.equal(at.length,bt.length);const byId=new Map<string,any>(at.map((t):[string,any]=>[t.id,t]));assert.equal(byId.size,at.length);for(const t of bt)eq(byId.get(t.id),t,'Unrelated transaction changed');
  await d.json(dir+'/after.json',after);ledger=await d.requireRun();const audit=ledger.historicalTwinSplitDeduplications?.[old.id];assert.equal(audit?.status,'pending');eq(audit.candidate,p,'Pending audit changed');audit.status='complete';audit.verifiedAt=new Date().toISOString();await d.save(ledger);
  return {...action,verified:true,backup:dir};
 }finally{await api.shutdown();}
}
