import assert from 'node:assert/strict';
import type {AccountRenameAction,AccountRenameCandidate,AccountRenameLedger,AccountRenameSnapshot} from '../domain/account-rename-policy.ts';
import {classifyAccountRename as classify} from '../domain/account-rename-policy.ts';
export {classifyAccountRename} from '../domain/account-rename-policy.ts';
export type {AccountRenameAction,AccountRenameCandidate,AccountRenameLedger,AccountRenameSnapshot} from '../domain/account-rename-policy.ts';
export interface AccountRenameApi{sync():Promise<void>;shutdown():Promise<void>;updateAccount(id:string,fields:{name:string}):Promise<void>}
export interface AccountRenamePorts{
 budgets:Record<string,{syncId:string}>;readState():Promise<AccountRenameLedger>;requireRun():Promise<AccountRenameLedger>;
 connect(syncId:string):Promise<{api:AccountRenameApi}>;snapshot(api:AccountRenameApi):Promise<AccountRenameSnapshot>;
 backup(api:AccountRenameApi,currency:string,before:AccountRenameSnapshot):Promise<string>;json(path:string,value:unknown):Promise<void>;
 equal(actual:unknown,expected:unknown,message:string):void;save(ledger:AccountRenameLedger):Promise<void>;
}
export type AccountRenameResult={action:'existing';id:string;candidate?:AccountRenameCandidate;verified?:boolean;backup?:string}|{action:'rename';id:string;oldName:string;newName:string;transactionCount?:number;balance?:number;transferPayeeId?:string;candidate?:AccountRenameCandidate;verified?:boolean;backup?:string;transferPayeeName?:string};
export async function renameAccount(c:AccountRenameCandidate,commit:boolean,d:AccountRenamePorts):Promise<AccountRenameResult>{
 assert(Object.hasOwn(d.budgets,c.currency),'Unsupported budget');let ledger=commit?await d.requireRun():await d.readState();
 let {api}=await d.connect(d.budgets[c.currency].syncId),before!:AccountRenameSnapshot,plan!:AccountRenameAction,dir='';
 try{
  before=await d.snapshot(api);plan=classify(c,before,ledger);if(!commit)return {...plan,candidate:c};
  if(plan.action==='existing')return {...plan,verified:true,backup:ledger.accountRenames![c.currency+':'+c.account].backup};
  dir=await d.backup(api,c.currency,before);await d.json(dir+'/account-rename.json',{candidate:c});await api.sync();d.equal(await d.snapshot(api),before,'Budget changed before account rename');classify(c,before,await d.requireRun());
  await api.updateAccount(c.account,{name:c.newName});await api.sync();
 }finally{await api.shutdown();}
 ({api}=await d.connect(d.budgets[c.currency].syncId));
 try{
  const after=await d.snapshot(api),byId=(items:Array<Record<string,any>>)=>new Map(items.map(x=>[x.id,x]));
  for(const key of ['accounts','payees'] as const){const actual=byId(after[key]);assert.equal(actual.size,before[key].length,'Unexpected '+key+' count');for(const original of before[key]){const found=actual.get(original.id);assert(found,'Missing '+key+' record');let expected=original;if(key==='accounts'&&original.id===c.account)expected={...original,name:c.newName};if(key==='payees'&&original.transfer_acct===c.account){assert([c.oldName,c.newName].includes(found.name),'Unexpected transfer payee name');expected={...original,name:found.name};}d.equal(found,expected,'Unexpected '+key+' change');}}
  for(const key of ['transactions','categories','rules','schedules','balances'] as const)d.equal(after[key],before[key],'Unexpected '+key+' change');
  await d.json(dir+'/after.json',after);ledger=await d.requireRun();ledger.accountRenames??={};ledger.accountRenames[c.currency+':'+c.account]={candidate:c,backup:dir,verifiedAt:new Date().toISOString()};await d.save(ledger);
  return {action:'rename',id:c.account,oldName:c.oldName,newName:c.newName,verified:true,backup:dir,transferPayeeName:after.payees.find(p=>p.transfer_acct===c.account)!.name};
 }finally{await api.shutdown();}
}
