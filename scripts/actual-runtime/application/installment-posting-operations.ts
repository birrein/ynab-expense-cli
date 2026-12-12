import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { classifyPosting, postingNotes, type PostingCandidate, type PostingClassification, type PostingSnapshot } from '../domain/installment-posting-policy.ts';

export interface PostingAudit extends Record<string, unknown> {
  transactionId: string; scheduleId: string; currency: string; account: string; date: string;
  amount: number; category: string; statementMessageId: string; evidence: string;
  backup: string | null; verifiedAt: string;
}
export interface PostingLedger extends Record<string, unknown> {
  installmentPostings?: Record<string, PostingAudit>;
}
export interface PostingApi {
  shutdown(): Promise<void>; sync(): Promise<void>;
  addTransactions(account: string, transactions: Array<{ date: string; amount: number; payee: string; category: string; imported_id: string; notes: string; cleared: false }>, options: { runTransfers: false; learnCategories: false }): Promise<void>;
  getTransactions(account: string, startDate: string, endDate: string): Promise<PostingSnapshot['transactions']>;
  updateTransaction(id: string, fields: { schedule: string; notes: string }): Promise<void>;
}
export interface PostingPorts {
  budgets: Readonly<Record<string, { syncId: string }>>;
  connect(syncId: string | undefined): Promise<{ api: PostingApi }>;
  snapshot(api: PostingApi): Promise<PostingSnapshot>;
  backup(api: PostingApi, currency: string, before: PostingSnapshot): Promise<string>;
  requireRun(): Promise<PostingLedger>;
  readState(): Promise<PostingLedger>;
  save(ledger: PostingLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
  equal(actual: unknown, expected: unknown, message?: string): void;
  root?: string;
}
export type PostingResult =
  | (PostingClassification & { candidate: PostingCandidate })
  | { action: 'create' | 'existing' | 'recover-link'; id: string | undefined; scheduleId: string; verified: true; backup: string | null };

export async function postInstallment(c: PostingCandidate, commit: boolean, ctx: PostingPorts): Promise<PostingResult> {
 const {connect,snapshot,backup,requireRun,readState,save,json,equal}=ctx;
 assert(ctx.budgets[c.currency],'Only configured CLP/USD budgets are supported');
 let lease=commit?await requireRun():null,{api}=await connect(ctx.budgets[c.currency]?.syncId),before:PostingSnapshot,action:PostingClassification,dir:string|undefined,id:string|undefined;
 try{
  before=await snapshot(api);action=classifyPosting(c,before);
  if(action.action==='review'||!commit)return {...action,candidate:c};
  if(action.action==='existing')id=action.id;
  else {
   dir=await backup(api,c.currency,before);
   await json(dir+'/installment-posting.json',c);
   if(action.action==='create'){
    const notes=postingNotes(c);
    await api.addTransactions(c.account,[{date:c.date,amount:c.amount,payee:c.payee,category:c.category,imported_id:c.sourceId,notes,cleared:false}],{runTransfers:false,learnCategories:false});
    const created=(await api.getTransactions(c.account,c.date,c.date)).filter(t=>t.imported_id===c.sourceId);assert.equal(created.length,1,'Expected exactly one source transaction');id=created[0].id;
   }else id=action.id;
   const t=(await api.getTransactions(c.account,c.date,c.date)).find(x=>x.id===id);
   if(t!.schedule!==c.scheduleId||t!.notes!==postingNotes(c))await api.updateTransaction(id,{schedule:c.scheduleId,notes:postingNotes(c)});
   await api.sync();
  }
 }finally{await api.shutdown();}
 ({api}=await connect(ctx.budgets[c.currency].syncId));
 try{
  const after=await snapshot(api),result=classifyPosting(c,after);assert.equal(result.action,'existing','Independent posting verification failed');assert.equal(result.id,id);
  for(const key of ['accounts','categories','rules'])equal(after[key],before[key],'Unexpected change '+key);
  assert.equal(after.schedules.length,before.schedules.length,'Unexpected schedule count');
  const schedulesAfter=new Map(after.schedules.map(x=>[x.id,x]));
  for(const original of before.schedules){
   const current=schedulesAfter.get(original.id);assert(current,'Schedule missing after posting');
   if(original.id!==c.scheduleId)equal(current,original,'Unrelated schedule changed');
   else {const old={...original},fresh={...current};delete old.completed;delete fresh.completed;equal(fresh,old,'Target schedule changed beyond completion');assert(current.completed===original.completed||current.completed===true,'Unexpected schedule completion');}
  }
  const map=new Map(after.transactions.map(t=>[t.id,t]));for(const t of before.transactions)if(t.id!==id)equal(map.get(t.id),t,'Unrelated transaction changed');
  assert.equal(after.transactions.length,before.transactions.length+(action.action==='create'?1:0));
  for(const [aid,balance] of Object.entries(before.balances))assert.equal(after.balances[aid],balance+(action.action==='create'&&aid===c.account?c.amount:0),'Balance mismatch');
  if(dir)await json(dir+'/after.json',after);
  lease=await requireRun();lease.installmentPostings??={};const previous=lease.installmentPostings[c.sourceId];
  if(action.action==='existing'&&!previous&&ctx.root){
   const base=ctx.root+'/backups';let recovered:string|null=null;
   for(const entry of (await readdir(base)).sort().reverse()){
    const path=base+'/'+entry;
    try{const saved=JSON.parse(await readFile(path+'/installment-posting.json','utf8')) as PostingCandidate;if(JSON.stringify(saved)!==JSON.stringify(c))continue;
     const old=JSON.parse(await readFile(path+'/before.json','utf8')) as PostingSnapshot;assert(!old.transactions.some(t=>t.imported_id===c.sourceId||t.schedule===c.scheduleId),'Recovery backup already contained target');
     assert.equal(after.transactions.length,old.transactions.length+1,'Recovery transaction count differs');
     const indexed=new Map(after.transactions.map(t=>[t.id,t]));for(const t of old.transactions)equal(indexed.get(t.id),t,'Recovery found unrelated transaction change');
     for(const [aid,balance] of Object.entries(old.balances))assert.equal(after.balances[aid],balance+(aid===c.account?c.amount:0),'Recovery balance differs');
     for(const k of ['accounts','categories','rules'])equal(after[k],old[k],'Recovery found unrelated '+k+' change');
     const now=new Map(after.schedules.map(x=>[x.id,x]));assert.equal(now.size,old.schedules.length);for(const sc of old.schedules){const live=now.get(sc.id);assert(live);if(sc.id!==c.scheduleId)equal(live,sc,'Recovery found unrelated schedule change');else {const a={...sc},b={...live};delete a.completed;delete b.completed;equal(a,b,'Recovery target schedule changed');}}
     recovered=path;break;
    }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')continue;throw e;}
   }
   assert(recovered,'No matching verified backup found for existing unaudited posting');dir=recovered;await json(dir+'/after.json',after);
  }
  lease.installmentPostings[c.sourceId]={transactionId:id!,scheduleId:c.scheduleId,currency:c.currency,account:c.account,date:c.date,amount:c.amount,category:c.category,statementMessageId:c.statementMessageId,evidence:c.evidence,backup:dir??previous?.backup??null,verifiedAt:new Date().toISOString()};await save(lease);
  return {action:action.action,id,scheduleId:c.scheduleId,verified:true,backup:dir??null};
 }finally{await api.shutdown();}
}
