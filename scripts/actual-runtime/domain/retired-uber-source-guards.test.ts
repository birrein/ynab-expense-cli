import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { uberCashReservedSourceConflict as cash, hasPendingMixedComponent as pendingComponent, mixedComponentSourceConflict as component, hasPendingMixedSplit as pendingSplit, mixedSplitSourceConflict as split } from './retired-uber-source-guards.ts';

const reconstruction = { funding: { sourceIds: ['aaaa1111','bbbb2222'] }, rides: [{sourceId:'cccc3333'},{sourceId:'dddd4444'}], reference:'UBERCASH-20240917' };
const componentAudit = { status:'complete', id:'wallet-id', candidate:{receipt:'193384b35772aba9',cardTransaction:{id:'card-id'}} };
const splitAudit = { status:'complete', id:'wallet-id', childIds:['wallet-child'], candidate:{receipt:'aaaa1111',cardTransaction:{id:'card-id',subtransactions:[{id:'card-child'}]}} };
// Malformed historical values deliberately cross the static boundary without runtime normalization.
const ledger = (value: unknown) => value as Parameters<typeof cash>[1];
const candidate = (value: unknown) => value as Parameters<typeof cash>[0];

test('reconstruction reserves every grouped source and generated funding identity with exact Set matching',()=>{
 for(const status of ['pending','complete','failed',undefined,null]) {
  const l={uberCashReconstructions:{a:{status,candidate:reconstruction},nil:null}};
  for(const id of [...reconstruction.funding.sourceIds,...reconstruction.rides.map(r=>r.sourceId),'bank:uber-cash:UBERCASH-20240917:refund']) {
   assert.equal(cash({sourceIds:[id]},l),status==='pending'||status==='complete');
   assert.equal(cash({sourceId:id},l),status==='pending'||status==='complete');
   assert.equal(cash({sourceId:'prefix'+id},l),false);
  }
 }
 assert.equal(cash({sourceIds:['ffff9999']},{}),false);
 assert.equal(cash(candidate({sourceIds:'aaaa1111'}),{uberCashReconstructions:{a:{status:'complete',candidate:reconstruction}}}),false);
 for(const id of ['',0,false,null,undefined]) assert.equal(cash(candidate({sourceId:id}),ledger({uberCashReconstructions:{a:{status:'complete',candidate:{funding:{sourceIds:[id]}}}}})),false);
 assert.equal(cash({}, {uberCashReconstructions:{a:{status:'complete'}}}),false);
 assert.equal(cash({sourceId:'bank:uber-cash::refund'}, {uberCashReconstructions:{a:{status:'complete',candidate:{reference:''}}}}),false);
});

test('reconstruction preserves eager construction, malformed arrays and repeated candidate reads',()=>{
 for(const c of [{funding:{sourceIds:3}}, {rides:{}}, {rides:[null]}]) {
  assert.throws(()=>cash({sourceId:'hit'},ledger({uberCashReconstructions:{a:{status:'complete',candidate:{funding:{sourceIds:['hit']},...c}}}})),TypeError);
  assert.equal(cash({},ledger({uberCashReconstructions:{a:{status:'failed',candidate:c}}})),false);
 }
 let reads=0;
 const a={status:'complete',get candidate(){reads++;return reconstruction;}};
 cash({}, {uberCashReconstructions:{a}});
 assert.equal(reads,4);
 assert.equal(cash({sourceId:'a'},ledger({uberCashReconstructions:{a:{status:'complete',candidate:{funding:{sourceIds:'ab'}}}}})),true);
});

test('pending component includes note amendments; split pending is separate and status-exact',()=>{
 for(const status of ['pending','complete','failed',undefined,null]) {
  for(const key of ['mixedUberCashComponents','mixedUberCashNoteAmendments']) {
   const l=ledger({[key]:{a:{status},nil:null}});
   assert.equal(pendingComponent(l),status==='pending');assert.equal(pendingSplit(l),false);
  }
  const l={mixedUberCashSplits:{a:{status},nil:null}};
  assert.equal(pendingSplit(l),status==='pending');assert.equal(pendingComponent(l),false);
 }
 assert.equal(pendingComponent({}),false);assert.equal(pendingSplit({}),false);
});

test('component reserves nested substrings, keys and all three identities, but never note-only ledgers',()=>{
 for(const status of ['pending','complete','failed',undefined]) {
  const l={mixedUberCashComponents:{a:{...componentAudit,status},nil:null}};
  for(const id of ['193384b35772aba9','wallet-id','card-id']) {
   for(const c of [{sourceId:'gmail:'+id},{otherOperation:true,existing:{transactionId:id}},{[id]:0}]) assert.equal(component(c,l),status==='pending'||status==='complete');
  }
 }
 assert.equal(component({sourceId:'193384b35772aba9'},{mixedUberCashNoteAmendments:{a:componentAudit}}),false);
 assert.equal(component({other:'unrelated'},{mixedUberCashComponents:{a:componentAudit}}),false);
 assert.equal(component({value:'123'},ledger({mixedUberCashComponents:{a:{status:'complete',id:123}}})),true);
 assert.equal(component({},ledger({mixedUberCashComponents:{a:{status:'complete',id:0}}})),false);
});

test('split reserves receipt, card parent/children and wallet parent/children in nested values and keys',()=>{
 for(const status of ['pending','complete','failed',undefined]) {
  const l={mixedUberCashSplits:{a:{...splitAudit,status},nil:null}};
  for(const id of ['aaaa1111','card-id','card-child','wallet-id','wallet-child']) {
   for(const c of [{nested:{value:'prefix'+id+'suffix'}},{[id]:true}]) assert.equal(split(c,l),status==='pending'||status==='complete');
  }
 }
 assert.equal(split({value:'123'},ledger({mixedUberCashSplits:{a:{status:'complete',childIds:[123]}}})),true);
 assert.equal(split({},{}),false);
});

test('mixed serialization occurs before ledger reads and undefined only throws on a truthy reservation',()=>{
 for(const guard of [component,split]) {
  const cyclic: {self?:unknown}={};cyclic.self=cyclic;
  for(const c of [cyclic,1n]) assert.throws(()=>guard(c,{}),TypeError);
  assert.equal(guard(undefined,{}),false);
  const key=guard===component?'mixedUberCashComponents':'mixedUberCashSplits';
  assert.equal(guard(undefined,ledger({[key]:{a:{status:'failed',id:'hit'}}})),false);
  assert.equal(guard(undefined,ledger({[key]:{a:{status:'complete',id:''}}})),false);
  assert.throws(()=>guard(undefined,ledger({[key]:{a:{status:'complete',id:'hit'}}})),TypeError);
  const events:string[]=[];
  const l=Object.defineProperty({},key,{get(){events.push('ledger');return {};}});
  assert.equal(guard({toJSON(){events.push('serialize');return {}; }},l),false);
  assert.deepEqual(events,['serialize','ledger']);
 }
});

test('split eagerly constructs all IDs before matching; child errors and getter ordering remain intact',()=>{
 for(const bad of [{candidate:{receipt:'hit',cardTransaction:{subtransactions:[null]}}},{candidate:{receipt:'hit',cardTransaction:{subtransactions:{}}}},{candidate:{receipt:'hit'},childIds:3}]) {
  assert.throws(()=>split({value:'hit'},ledger({mixedUberCashSplits:{a:{status:'complete',...bad}}})),TypeError);
  assert.equal(split({value:'hit'},ledger({mixedUberCashSplits:{a:{status:'failed',...bad}}})),false);
 }
 const events:string[]=[];
 const a={
  status:'complete',
  get candidate(){
   events.push('candidate');
   return {
    get receipt(){events.push('receipt');return 'hit';},
    get cardTransaction(){
     events.push('card');
     return {
      get id(){events.push('card-id');return 'card';},
      get subtransactions(){events.push('children');return [{get id(){events.push('child-id');return 'child';}}];},
     };
    },
   };
  },
  get id(){events.push('wallet');return 'wallet';},
  get childIds(){events.push('wallet-children');return ['child'];},
 };
 assert.equal(split({value:'hit'},{mixedUberCashSplits:{a}}),true);
 assert.deepEqual(events,['candidate','receipt','candidate','card','card-id','candidate','card','children','child-id','wallet','wallet-children']);
});

// Only the temporary CLI copies replace API/credential access. Every unexpected connection
// leaves an observable marker and fails, rather than touching the SDK or Keychain.
async function publicFixture(check:(run:(command:string,c:unknown,l:object,commit?:boolean)=>Promise<SpawnSyncReturns<string>>)=>Promise<void>) {
 const root=await mkdtemp(join(tmpdir(),'actual-retired-guards-'));
 const scripts=new URL('../../',import.meta.url);
 try {
  await writeFile(join(root,'package.json'),'{"type":"module"}');
  let operations=await readFile(new URL('actual-runtime/daily-operations.ts',scripts),'utf8');
  operations=operations.replace(/const apiPath=.*?;/,"const apiPath=new URL('./api.mjs',import.meta.url).href;")
   .replace(/const token=execFileSync[^\n]+/,"const token='synthetic';")
   .replace(/(['"])\.\/((?:adapters|application|domain)\/[^'"]+)\1/g,(_m:string,_q:string,p:string)=>JSON.stringify(new URL('actual-runtime/'+p,scripts).href));
  await writeFile(join(root,'operations.ts'),operations);
  await writeFile(join(root,'api.mjs'),`import {writeFileSync} from 'node:fs'; export async function init(){writeFileSync(new URL('./connection',import.meta.url),'unexpected');throw Error('Unexpected synthetic connection');}`);
  let entry=await readFile(new URL('actual-runtime/actual-daily.ts',scripts),'utf8');
  entry=entry.replace("'./daily-operations.ts'","'./operations.ts'")
   .replace(/(['"])\.\/(?!operations\.ts)([^'"]+)\1/g,(_m:string,_q:string,p:string)=>JSON.stringify(new URL('actual-runtime/'+p,scripts).href));
  await writeFile(join(root,'cli.ts'),entry);
  const run=async(command:string,c:unknown,l:object,commit=false)=>{
   const state=JSON.stringify({activeRun:{id:'lease'},records:{retained:true},runs:[],...l});
   await writeFile(join(root,'state.json'),state);await writeFile(join(root,'candidate.json'),JSON.stringify(c));
   const files=(await readdir(root)).sort();
   const r=spawnSync(process.execPath,[join(root,'cli.ts'),command,'--file',join(root,'candidate.json'),...(commit?['--commit','--run-id','lease']:[])],{encoding:'utf8',env:{...process.env,ACTUAL_DAILY_DIR:root},timeout:5000});
   assert.equal(r.error,undefined);assert.equal(r.signal,null);
   assert.equal(await readFile(join(root,'state.json'),'utf8'),state);
   assert.deepEqual((await readdir(root)).sort(),files,'no financial writes, counters, backups, API connection, lock or client leftovers');
   return r;
  };
  await check(run);
 } finally { await rm(root,{recursive:true,force:true}); }
}
const review=(r:SpawnSyncReturns<string>,reason:string)=>{
 assert.equal(r.status,0,r.stderr);assert.equal(r.stderr,'');
 assert.equal(r.stdout,JSON.stringify({action:'review',reason},null,2)+'\n');
};

test('public reconstruction reservation precedes all six retained plan branches and removal',async()=>publicFixture(async run=>{
 const l={uberCashReconstructions:{a:{status:'complete',candidate:reconstruction}}};
 for(const branch of [{},{cashflow:true},{postInstallment:true},{installments:[{}]},{remainingInstallment:{}},{remainingInstallments:[{}]}]) {
  review(await run('plan',{sourceId:'aaaa1111',...branch},l),'Source belongs to Uber Cash reconstruction');
 }
 review(await run('remove',{currency:'CLP',account:'wallet',date:'2024-09-20',payeeName:'Uber',transactionId:'tx',sourceId:'cccc3333',sourceIds:['cccc3333'],evidence:'receipt',notes:'receipt',amount:-339000},l),'Source belongs to Uber Cash reconstruction');
}));

test('public pending component, note and split guards preserve exact apply/remove/adopt rejections',async()=>publicFixture(async run=>{
 for(const key of ['mixedUberCashComponents','mixedUberCashNoteAmendments','mixedUberCashSplits']) {
  const message=key==='mixedUberCashSplits'?'Pending mixed Uber Cash split requires investigation':'Pending mixed Uber Cash component requires investigation';
  for(const command of ['apply','remove','adopt-budgets']) {
   const r=await run(command,{}, {[key]:{a:{status:'pending'}}},true);
   assert.equal(r.status,1);assert.equal(r.stdout,'');assert.equal(r.stderr,message+'\n');
  }
 }
}));

test('public mixed reservations preserve plan/apply/remove review streams for all identities',async()=>publicFixture(async run=>{
 for(const [key,a,ids,reason] of [
  ['mixedUberCashComponents',componentAudit,['193384b35772aba9','card-id','wallet-id'],'Source or transaction belongs to mixed Uber Cash component'],
  ['mixedUberCashSplits',splitAudit,['aaaa1111','card-id','card-child','wallet-id','wallet-child'],'Source or transaction belongs to mixed Uber Cash split'],
 ] as const) {
  for(const id of ids) for(const command of ['plan','apply','remove']) review(await run(command,{transactionId:id},{[key]:{a}},command==='apply'),reason);
 }
}));

test('public unreserved plan/apply/remove and adopt preserve earlier validation and commit requirements',async()=>publicFixture(async run=>{
 for(const command of ['plan','apply','remove']) {
  const r=await run(command,{currency:'EUR'}, {},command==='apply');
  assert.equal(r.status,1);assert.equal(r.stdout,'');assert.equal(r.stderr,'Only CLP/USD supported\n');
 }
 const r=await run('adopt-budgets',{},{});
 assert.equal(r.status,1);assert.equal(r.stdout,'');assert.equal(r.stderr,'--commit required\n');
}));
