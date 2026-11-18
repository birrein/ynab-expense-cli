import assert from 'node:assert/strict';
import {BUDGETS as budgets} from '../../actual-daily-policy.mjs';
import {classifyForeignReference,corrected,eq} from '../domain/foreign-reference-policy.ts';
import type {ForeignReferenceCandidate,ForeignReferenceSnapshot,ForeignReferenceLedger,ForeignReferenceAction} from '../domain/foreign-reference-policy.ts';
export {classifyForeignReference};
const BUDGETS:Record<string,{syncId:string;name:string}>=budgets;
export interface ForeignReferenceApi {
 sync():Promise<void>;shutdown():Promise<void>;
 updateTransaction(id:string,patch:{notes:string}):Promise<unknown>;
}
export interface ForeignReferencePorts {
 requireRun():Promise<ForeignReferenceLedger>;readState():Promise<ForeignReferenceLedger>;
 connect(syncId:string):Promise<{api:ForeignReferenceApi}>;
 snapshot(api:ForeignReferenceApi):Promise<ForeignReferenceSnapshot>;
 backup(api:ForeignReferenceApi,currency:string,before:ForeignReferenceSnapshot):Promise<string>;
 json(path:string,value:unknown):Promise<void>;save(ledger:ForeignReferenceLedger):Promise<void>;
}
export type ForeignReferenceResult=ForeignReferenceAction&{candidate?:ForeignReferenceCandidate;verified?:boolean;backup?:string};
export async function repairForeignReference(p:ForeignReferenceCandidate,commit:boolean,d:ForeignReferencePorts):Promise<ForeignReferenceResult>{
 let l=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before!:ForeignReferenceSnapshot,action!:ForeignReferenceAction,dir!:string;
 try{
  before=await d.snapshot(api);action=classifyForeignReference(p,before,l);
  if(!commit)return {...action,candidate:p};
  if(action.action==='existing')return {...action,verified:true,backup:l.foreignReferenceRepairs![p.target.id].backup};
  dir=await d.backup(api,p.currency,before);await d.json(dir+'/foreign-reference-repair.json',{candidate:p});
  await api.sync();eq(await d.snapshot(api),before,'Budget changed');
  classifyForeignReference(p,before,await d.requireRun());
  await api.updateTransaction(p.target.id,{notes:action.newNotes});await api.sync();
 }finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));
 try{
  const after=await d.snapshot(api),expected=structuredClone(before);
  expected.transactions=expected.transactions.map(t=>t.id===p.target.id?corrected(p):t);
  const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;
  eq(ar,br,'Unrelated state changed');assert.equal(at.length,bt.length);
  const byId=new Map(at.map(x=>[x.id,x]));for(const t of bt)eq(byId.get(t.id),t,'Transaction changed '+t.id);
  await d.json(dir+'/after.json',after);l=await d.requireRun();
  for(const id of p.ownRecord.sourceIds)eq(l.records[id],p.ownRecord);
  for(const id of p.ownerRecord.sourceIds)eq(l.records[id],p.ownerRecord);
  l.foreignReferenceRepairs??={};l.foreignReferenceRepairs[p.target.id]={candidate:p,backup:dir,verifiedAt:new Date().toISOString()};
  await d.save(l);return {...action,verified:true,backup:dir};
 }finally{await api.shutdown()}
}
