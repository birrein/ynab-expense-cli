import assert from 'node:assert/strict';
import {BUDGETS as budgets} from '../../actual-daily-policy.mjs';
import {classifyCreditLineAccount} from '../domain/credit-line-account-policy.ts';
import type {CreditLineCandidate,CreditLineSnapshot,CreditLineLedger,CreditLineAction} from '../domain/credit-line-account-policy.ts';
export {classifyCreditLineAccount};
const BUDGETS:Record<string,{syncId:string;name:string}>=budgets;
export interface CreditLineApi {
 sync():Promise<void>;shutdown():Promise<void>;
 createAccount(account:{name:string;offbudget:boolean;closed:boolean},openingBalance:number):Promise<string>;
}
export interface CreditLinePorts {
 readState():Promise<CreditLineLedger>;requireRun():Promise<CreditLineLedger>;
 connect(syncId:string):Promise<{api:CreditLineApi}>;snapshot(api:CreditLineApi):Promise<CreditLineSnapshot>;
 backup(api:CreditLineApi,currency:string,before:CreditLineSnapshot):Promise<string>;
 json(path:string,value:unknown):Promise<void>;save(ledger:CreditLineLedger):Promise<void>;
}
export type CreditLineResult=CreditLineAction&{candidate?:CreditLineCandidate;id?:string;verified?:boolean;backup?:string};
export async function createVerifiedCreditLine(c:CreditLineCandidate,commit:boolean,d:CreditLinePorts):Promise<CreditLineResult>{
 assert(Object.hasOwn(BUDGETS,c.currency),'Unsupported budget');
 let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[c.currency]?.syncId),before!:CreditLineSnapshot,action:CreditLineAction,id!:string,dir!:string;
 try{
  before=await d.snapshot(api);action=classifyCreditLineAccount(c,before,ledger);if(!commit)return {...action,candidate:c};
  if(action.action==='existing')return {...action,verified:true,backup:ledger.creditLineAccounts![c.statementFileId].backup};
  dir=await d.backup(api,c.currency,before);await d.json(dir+'/credit-line-account.json',{candidate:c});await api.sync();assert.deepEqual(await d.snapshot(api),before,'Budget changed before account creation');classifyCreditLineAccount(c,before,await d.requireRun());
  id=await api.createAccount({name:c.name,offbudget:false,closed:false},0);assert(typeof id==='string'&&id,'Missing account ID');await api.sync();
 }finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[c.currency].syncId));
 try{
  const after=await d.snapshot(api),created=after.accounts.filter(a=>a.id===id);assert.equal(created.length,1);assert.equal(created[0].name,c.name);assert(!created[0].closed&&!created[0].offbudget);assert.equal(after.balances[id],0);assert(!after.transactions.some(t=>t.account===id),'New account has transactions');
  assert.equal(after.accounts.length,before.accounts.length+1);assert.equal(after.payees.length,before.payees.length+1);const added=after.payees.filter(p=>!before.payees.some(q=>q.id===p.id));assert.equal(added.length,1);assert.equal(added[0].transfer_acct,id);assert.equal(added[0].name,c.name);
  for(const key of ['accounts','payees','transactions'] as const){const byId=new Map(after[key].map(x=>[x.id,x]));assert.equal(byId.size,after[key].length);for(const x of before[key])assert.deepEqual(byId.get(x.id),x,'Existing '+key+' changed');}
  assert.equal(after.transactions.length,before.transactions.length);for(const key of ['categories','rules','schedules'] as const)assert.deepEqual(after[key],before[key],'Unrelated '+key+' changed');for(const [a,b] of Object.entries(before.balances))assert.equal(after.balances[a],b,'Existing balance changed');assert.equal(Object.keys(after.balances).length,Object.keys(before.balances).length+1);
  await d.json(dir+'/after.json',after);ledger=await d.requireRun();ledger.creditLineAccounts??={};ledger.creditLineAccounts[c.statementFileId]={candidate:c,id,backup:dir,verifiedAt:new Date().toISOString()};await d.save(ledger);return {action:'create',id,verified:true,backup:dir};
 }finally{await api.shutdown();}
}
