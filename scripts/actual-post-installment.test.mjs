import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const candidate={currency:'CLP',account:'acc',scheduleId:'s1',ruleId:'r1',payee:'p1',date:'2026-10-23',amount:-10000,billedAmount:-10000,category:'cat',sourceId:'statement:oct:ref1',statementMessageId:'abc',evidence:'Bank statement line 1'};
const snapshot=()=>({accounts:[{id:'acc',closed:false,offbudget:false}],categories:[{id:'cat',hidden:false}],transactions:[],schedules:[{id:'s1',rule:'r1',account:'acc',payee:'p1',date:'2026-10-23',next_date:'2026-10-23',amount:-10000,completed:false,posts_transaction:false}],rules:[{id:'r1',actions:[{op:'set',field:'category',value:'cat'},{op:'link-schedule',value:'s1'}]}]});

test('commit links a single transaction and preserves unrelated data on retry',async()=>{
 const {postInstallment}=await import('./actual-runtime/application/installment-posting-operations.ts');
 const state=snapshot();state.balances={acc:100000};state.transactions.push({id:'unrelated',account:'acc',date:'2026-09-01',amount:-2000});let ledger={},writes=0;
 const api={shutdown:async()=>{},sync:async()=>{},addTransactions:async(account,arr)=>{writes++;state.transactions.push({id:'t1',account,...arr[0]});state.balances.acc+=arr[0].amount},getTransactions:async()=>state.transactions,updateTransaction:async(id,fields)=>Object.assign(state.transactions.find(t=>t.id===id),fields)};
 const ctx={budgets:{CLP:{syncId:'budget'}},connect:async()=>({api}),snapshot:async()=>structuredClone(state),backup:async()=>'/backup',requireRun:async()=>ledger,save:async()=>{},json:async()=>{},equal:(a,b)=>assert.deepEqual(a,b)};
 const first=await postInstallment(candidate,true,ctx);assert.equal(first.verified,true);assert.equal(state.transactions.find(t=>t.id==='t1').schedule,'s1');assert.equal(state.balances.acc,90000);
 const retry=await postInstallment(candidate,true,ctx);assert.equal(retry.verified,true);assert.equal(writes,1);assert.equal(state.transactions.length,2);assert.equal(ledger.installmentPostings[candidate.sourceId].transactionId,'t1');
});

test('a failed link is recovered without posting a second charge',async()=>{
 const {postInstallment}=await import('./actual-runtime/application/installment-posting-operations.ts');const state=snapshot();state.balances={acc:100000};let fail=true,writes=0,ledger={};
 const api={shutdown:async()=>{},sync:async()=>{},addTransactions:async(account,arr)=>{writes++;state.transactions.push({id:'t1',account,...arr[0]});state.balances.acc+=arr[0].amount},getTransactions:async()=>state.transactions,updateTransaction:async(id,fields)=>{if(fail){fail=false;throw Error('link failed')}Object.assign(state.transactions.find(t=>t.id===id),fields)}};
 const ctx={budgets:{CLP:{syncId:'budget'}},connect:async()=>({api}),snapshot:async()=>structuredClone(state),backup:async()=>'/backup',requireRun:async()=>ledger,save:async()=>{},json:async()=>{},equal:(a,b)=>assert.deepEqual(a,b)};
 await assert.rejects(postInstallment(candidate,true,ctx),/link failed/);const result=await postInstallment(candidate,true,ctx);assert.equal(result.verified,true);assert.equal(writes,1);assert.equal(state.transactions[0].schedule,'s1');
});

test('verified posting accepts automatic completion of the target schedule and reordering',async()=>{
 const {postInstallment}=await import('./actual-runtime/application/installment-posting-operations.ts');const state=snapshot();state.balances={acc:100000};state.schedules.push({id:'s2',completed:false});let ledger={};
 const api={shutdown:async()=>{},sync:async()=>{state.schedules.find(s=>s.id==='s1').completed=true;state.schedules.reverse()},addTransactions:async(account,arr)=>{state.transactions.push({id:'t1',account,...arr[0]});state.balances.acc+=arr[0].amount},getTransactions:async()=>state.transactions,updateTransaction:async(id,fields)=>Object.assign(state.transactions.find(t=>t.id===id),fields)};
 const ctx={budgets:{CLP:{syncId:'budget'}},connect:async()=>({api}),snapshot:async()=>structuredClone(state),backup:async()=>'/backup',requireRun:async()=>ledger,save:async()=>{},json:async()=>{},equal:(a,b)=>assert.deepEqual(a,b)};
 const result=await postInstallment(candidate,true,ctx);assert.equal(result.verified,true);assert.equal(state.schedules.find(s=>s.id==='s1').completed,true);
});

for (const fault of ['audit failure', 'readback drift']) {
 test(`posting handles ${fault} without duplicating or prematurely auditing`, async t => {
  const {postInstallment}=await import('./actual-runtime/application/installment-posting-operations.ts');
  const root=await mkdtemp(join(tmpdir(),'posting-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'backups','01');
  const state=snapshot();
  state.balances={acc:100000};
  const unrelated={id:'other',account:'acc',date:'2026-09-01',amount:-2000};
  state.transactions.push(structuredClone(unrelated));
  const before=JSON.stringify(state);
  let ledger={keep:true}, adds=0, saves=0, backups=0, reads=0;
  const api={
   shutdown:async()=>{},sync:async()=>{},
   addTransactions:async(account,[row])=>{
    adds++;
    state.transactions.push({id:'t1',account,...row});
    state.balances.acc+=row.amount;
   },
   getTransactions:async()=>state.transactions,
   updateTransaction:async(id,fields)=>Object.assign(state.transactions.find(x=>x.id===id),fields),
  };
  const json=(file,value)=>writeFile(file,JSON.stringify(value));
  const ctx={
   root,budgets:{CLP:{syncId:'fixture'}},connect:async()=>({api}),json,
   snapshot:async()=>{
    const copy=structuredClone(state);
    if (++reads===2 && fault==='readback drift') copy.transactions[0].amount--;
    return copy;
   },
   backup:async(_api,_currency,prior)=>{
    backups++;
    await mkdir(dir,{recursive:true});
    await json(join(dir,'before.json'),prior);
    return dir;
   },
   equal:assert.deepEqual,requireRun:async()=>structuredClone(ledger),
   save:async value=>{
    if (++saves===1 && fault==='audit failure') throw Error('synthetic audit failure');
    ledger=structuredClone(value);
   },
  };
  const post=()=>postInstallment(candidate,true,ctx);
  await assert.rejects(post,fault==='audit failure'
   ? {message:'synthetic audit failure'}
   : {code:'ERR_ASSERTION',message:/^Unrelated transaction changed/});
  assert.deepEqual(ledger,{keep:true});
  assert.equal(await readFile(join(dir,'before.json'),'utf8'),before);
  assert.equal(await readFile(join(dir,'installment-posting.json'),'utf8'),JSON.stringify(candidate));
  if (fault==='audit failure') {
   assert.deepEqual(await post(),{action:'existing',id:'t1',scheduleId:'s1',verified:true,backup:dir});
   assert.equal(ledger.installmentPostings[candidate.sourceId].backup,dir);
   assert.equal(saves,2);
  } else {
   assert.equal(saves,0);
   assert.deepEqual((await readdir(dir)).sort(),['before.json','installment-posting.json']);
  }
  assert.deepEqual({adds,backups,balance:state.balances.acc},{adds:1,backups:1,balance:90000});
  assert.deepEqual(state.transactions[0],unrelated);
 });
}
