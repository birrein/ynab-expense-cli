import assert from 'node:assert/strict';
import {BUDGETS as budgets} from '../../actual-daily-policy.mjs';
import {classifySplitAccount,classifySimpleAccount,corrected,eq} from '../domain/historical-account-policy.ts';
import type {AccountCandidate,AccountSnapshot,AccountLedger,AccountAction,AccountTransaction} from '../domain/historical-account-policy.ts';
export {classifySplitAccount,classifySimpleAccount};
const BUDGETS: Record<string,{syncId:string;name:string}>=budgets;
export interface AccountApi {
 sync():Promise<void>;shutdown():Promise<void>;
 updateTransaction(id:string,patch:{account:string;payee?:string|null}):Promise<unknown>;
 getTransactions(account:string,start:string,end:string):Promise<AccountTransaction[]>;
}
export interface AccountPorts {
 readState():Promise<AccountLedger>;requireRun():Promise<AccountLedger>;
 connect(syncId:string):Promise<{api:AccountApi}>;snapshot(api:AccountApi):Promise<AccountSnapshot>;
 backup(api:AccountApi,currency:string,before:AccountSnapshot):Promise<string>;
 json(path:string,value:unknown):Promise<void>;save(ledger:AccountLedger):Promise<void>;
}
export type AccountResult=AccountAction&{candidate?:AccountCandidate;verified?:boolean;backup?:string};
// Dispatcher and legacy test imports move here at integration; retain existing port keys.
export async function correctSplitAccount(p:AccountCandidate,commit:boolean,d:AccountPorts):Promise<AccountResult>{
 let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before!:AccountSnapshot,action!:AccountAction,dir!:string;
 try{before=await d.snapshot(api);action=classifySplitAccount(p,before,ledger);if(!commit)return {...action,candidate:p};if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalSplitAccountCorrections![p.oldParent!.id].backup};dir=await d.backup(api,p.currency,before);await d.json(dir+'/split-account-correction.json',{candidate:p});await api.sync();eq(await d.snapshot(api),before,'Budget changed');classifySplitAccount(p,before,await d.requireRun());await api.updateTransaction(p.oldParent!.id,{account:p.targetAccount,payee:p.oldParent!.payee});let moved;for(let i=0;i<50;i++){moved=(await api.getTransactions(p.targetAccount,p.oldParent!.date,p.oldParent!.date)).find(t=>t.id===p.oldParent!.id);if(moved)break;await new Promise(r=>setTimeout(r,100))}assert(moved,'Account update did not settle; inspect backup and current state');eq(moved,corrected(p),'Updated split differs');await api.sync()}finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));try{const after=await d.snapshot(api),expected=structuredClone(before),old=p.oldParent!;expected.transactions=expected.transactions.map(t=>t.id===old.id?corrected(p):t);expected.balances[old.account]-=old.amount;expected.balances[p.targetAccount]+=old.amount;const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;eq(ar,br,'Unrelated state or balances changed');assert.equal(at.length,bt.length);let byId=new Map(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length);for(const t of bt)eq(byId.get(t.id),t,'Transaction differs');await d.json(dir+'/after.json',after);ledger=await d.requireRun();ledger.historicalSplitAccountCorrections??={};ledger.historicalSplitAccountCorrections[old.id]={candidate:p,backup:dir,verifiedAt:new Date().toISOString()};await d.save(ledger);return {...action,verified:true,backup:dir}}finally{await api.shutdown()}
}
export async function correctSimpleAccount(p:AccountCandidate,commit:boolean,d:AccountPorts):Promise<AccountResult>{
 let ledger=commit?await d.requireRun():await d.readState();
 let {api}=await d.connect(BUDGETS[p.currency].syncId),before!:AccountSnapshot,action!:AccountAction,dir!:string;
 try{
  before=await d.snapshot(api);action=classifySimpleAccount(p,before,ledger);
  if(!commit)return {...action,candidate:p};
  if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalSimpleAccountCorrections![p.oldTransaction!.id].backup};
  dir=await d.backup(api,p.currency,before);
  await d.json(dir+'/simple-account-correction.json',{candidate:p});
  await api.sync();eq(await d.snapshot(api),before,'Budget changed');
  ledger=await d.requireRun();classifySimpleAccount(p,before,ledger);
  ledger.historicalSimpleAccountCorrections??={};
  ledger.historicalSimpleAccountCorrections[p.oldTransaction!.id]={status:'pending',candidate:p,backup:dir};
  await d.save(ledger);
  await api.updateTransaction(p.oldTransaction!.id,{account:p.targetAccount,payee:p.oldTransaction!.payee});
  let moved;
  for(let i=0;i<50;i++){
   moved=(await api.getTransactions(p.targetAccount,p.oldTransaction!.date,p.oldTransaction!.date)).find(t=>t.id===p.oldTransaction!.id);
   if(moved)break;await new Promise(r=>setTimeout(r,100));
  }
  assert(moved,'Account update did not settle; inspect backup and current state');
  eq(moved,{...p.oldTransaction,account:p.targetAccount},'Updated expense differs');
  await api.sync();
 }finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));
 try{
  const after=await d.snapshot(api),expected=structuredClone(before),old=p.oldTransaction!;
  expected.transactions=expected.transactions.map(t=>t.id===old.id?{...old,account:p.targetAccount}:t);
  expected.balances[old.account]-=old.amount;expected.balances[p.targetAccount]+=old.amount;
  const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;eq(ar,br,'Unrelated state or balances changed');
  assert.equal(at.length,bt.length);let byId=new Map(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length);
  for(const t of bt)eq(byId.get(t.id),t,'Transaction differs');
  await d.json(dir+'/after.json',after);
  ledger=await d.requireRun();const audit=ledger.historicalSimpleAccountCorrections?.[old.id]!;
  assert.equal(audit?.status,'pending');eq(audit.candidate,p,'Audit differs');
  audit.status='complete';audit.verifiedAt=new Date().toISOString();await d.save(ledger);
  return {...action,verified:true,backup:dir};
 }finally{await api.shutdown()}
}
