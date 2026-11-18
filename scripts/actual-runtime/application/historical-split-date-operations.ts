import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifySplitDate,corrected,eq} from '../domain/historical-split-date-policy.ts';
import type {SplitDateCandidate,SplitDateSnapshot,SplitDateLedger,SplitDateAction} from '../domain/historical-split-date-policy.ts';
export {classifySplitDate};
export interface SplitDateApi {
 sync(): Promise<void>; shutdown(): Promise<void>;
 updateTransaction(id: string, patch: {date: string}): Promise<unknown>;
}
export interface SplitDatePorts {
 readState(): Promise<SplitDateLedger>; requireRun(): Promise<SplitDateLedger>; save(ledger: SplitDateLedger): Promise<void>;
 connect(syncId: string): Promise<{api: SplitDateApi}>; snapshot(api: SplitDateApi): Promise<SplitDateSnapshot>;
 backup(api: SplitDateApi,currency: string,before: SplitDateSnapshot): Promise<string>; json(path: string,value: unknown): Promise<void>;
}
export type SplitDateResult=SplitDateAction & {candidate?: SplitDateCandidate; verified?: boolean; backup?: string};

export async function correctSplitDate(p: SplitDateCandidate,commit: boolean,d: SplitDatePorts): Promise<SplitDateResult> {
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');let ledger=commit?await d.requireRun():await d.readState();let {api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before: SplitDateSnapshot,action: SplitDateAction,dir: string;
 try{
  before=await d.snapshot(api);action=classifySplitDate(p,before,ledger);if(!commit)return {...action,candidate:p};
  if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalSplitDateCorrections![p.oldParent.id].backup};
  dir=await d.backup(api,p.currency,before);await d.json(dir+'/split-date-correction.json',{candidate:p});await api.sync();eq(await d.snapshot(api),before,'Budget changed before correction');
  ledger=await d.requireRun();classifySplitDate(p,before,ledger);ledger.historicalSplitDateCorrections??={};ledger.historicalSplitDateCorrections[p.oldParent.id]={status:'pending',candidate:p,backup:dir};await d.save(ledger);
  await api.updateTransaction(p.oldParent.id,{date:p.newDate});let ready=false;
  for(let i=0;i<30;i++){const target=(await d.snapshot(api)).transactions.find(t=>t.id===p.oldParent.id);if(target?.date===p.newDate){eq(target,corrected(p),'Split changed unexpectedly');ready=true;break}await new Promise(resolve=>setTimeout(resolve,200))}
  assert(ready,'Split date update incomplete; inspect source and backup');await api.sync();
 }finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));try{
  const after=await d.snapshot(api),byId=new Map(after.transactions.map(t=>[t.id,t]));assert.equal(after.transactions.length,before.transactions.length,'Transaction count changed');assert.equal(byId.size,after.transactions.length,'Duplicate transaction IDs');
  for(const t of before.transactions)eq(byId.get(t.id),t.id===p.oldParent.id?corrected(p):t,'Transaction changed unexpectedly');
  for(const k of Object.keys(before).filter(k=>k!=='transactions'))eq(after[k],before[k],`Unrelated ${k} changed`);
  await d.json(dir+'/after.json',after);ledger=await d.requireRun();const audit=ledger.historicalSplitDateCorrections?.[p.oldParent.id];assert.equal(audit?.status,'pending');eq(audit!.candidate,p,'Pending audit differs');audit!.status='complete';audit!.verifiedAt=new Date().toISOString();await d.save(ledger);
  assert.equal(classifySplitDate(p,after,ledger).action,'existing');return {...action,verified:true,backup:dir};
 }finally{await api.shutdown()}
}
