import test from 'node:test';
import assert from 'node:assert/strict';
import {correctPostingDates} from './transfer-posting-date-operations.ts';
import {verifyTransferPostingDateAfter} from '../domain/owned-transfer-posting-date-policy.ts';
import {BUDGETS} from '../../actual-daily-policy.mjs';

const copy=<T,>(value:T):T=>structuredClone(value);
const origin={id:'origin',account:'checking',date:'2024-12-02',amount:-150000000,payee:'to-card',transfer_id:'destination',notes:null};
const destination={id:'destination',account:'card',date:'2024-12-02',amount:150000000,payee:'to-checking',transfer_id:'origin',notes:null};
const candidate={historicalTransferPostingDates:true,currency:'CLP',oldOrigin:origin,oldDestination:destination,originDate:'2024-12-02',destinationDate:'2024-11-29',receiptId:'1937a3c1ebc45fa3',originStatementId:'checking-statement',destinationStatementId:'card-statement',evidence:'The receipt and both statements uniquely establish the payment and different posting dates.'};
const snapshot={accounts:[{id:'checking'},{id:'card'}],payees:[{id:'to-card',transfer_acct:'card'},{id:'to-checking',transfer_acct:'checking'}],transactions:[origin,destination],balances:{checking:-150000000,card:150000000},categories:[],rules:[],schedules:[]};
function harness(initial:Record<string,unknown>={},failWrite=0,initialSnapshot=snapshot){
 let state=copy(initial),live=copy(initialSnapshot),writes:string[]=[],events:string[]=[],connections=0,shutdowns=0;
 const api={async sync(){events.push('sync')},async shutdown(){shutdowns++;events.push('shutdown')},async updateTransaction(id:string,changes:{date:string}){events.push(`write:${id}`);writes.push(id);if(writes.length===failWrite)throw Error('interrupted');Object.assign(live.transactions.find(t=>t.id===id)!,changes)}};
 const deps:{expectedPlan:string|undefined,readState:()=>Promise<Record<string,unknown>>,requireRun:()=>Promise<Record<string,unknown>>,connect:(syncId:string)=>Promise<{api:typeof api}>,snapshot:(receiver:typeof api)=>Promise<typeof snapshot>,readDashboard:(receiver:typeof api)=>Promise<unknown[]>,backup:(receiver:typeof api,currency:string,before:unknown)=>Promise<string>,json:(path:string,value:unknown)=>Promise<void>,save:(value:Record<string,unknown>)=>Promise<void>,equal:(actual:unknown,expected:unknown,message?:string)=>void}={expectedPlan:undefined,
  async readState(){events.push('readState');return copy(state)},async requireRun(){events.push('requireRun');return copy(state)},
  async connect(syncId:string){connections++;events.push(`connect:${syncId}`);return{api}},async snapshot(receiver:typeof api){assert.equal(receiver,api);events.push('snapshot');return copy(live)},
  async readDashboard(receiver:typeof api){assert.equal(receiver,api);events.push('dashboard');return [{id:'widget'}]},
  async backup(receiver:typeof api,currency:string,before:unknown){assert.equal(receiver,api);assert.equal(currency,'CLP');assert.ok(before);events.push('backup');return'/backup'},
  async json(path:string,_value:unknown){events.push(path.endsWith('/after.json')?'after':'before')},
  async save(value:Record<string,unknown>){state=copy(value);events.push(`save:${(state.transferPostingDateCorrections as Record<string,{status:string}>)?.origin?.status}`)},
  equal(actual:unknown,expected:unknown,message?:string){assert.deepEqual(actual,expected,message)},
 };
 return{deps,events,writes,get state(){return state},get live(){return live},get connections(){return connections},get shutdowns(){return shutdowns}};
}

test('native historical posting-date preview reads state then classifies one dashboard-enriched snapshot without writes',async()=>{
 const h=harness();const result=await correctPostingDates(candidate,false,h.deps);
 assert.equal(result.action,'correct');assert.equal(result.candidate,candidate);
 assert.deepEqual(h.events,['readState','connect:'+BUDGETS.CLP.syncId,'snapshot','dashboard','shutdown']);
 assert.deepEqual(h.writes,[]);assert.deepEqual(h.state,{});
});

test('native commit preserves backup, pending audit, ordered writes, readback, and completion sequence',async()=>{
 const h=harness();const preview=await correctPostingDates(candidate,false,h.deps);h.deps.expectedPlan=preview.planHash as string;
 const result=await correctPostingDates(candidate,true,h.deps);
 assert.equal(result.action,'correct');assert.equal(result.id,'destination');assert.deepEqual(result.ids,['destination']);assert.equal(result.backup,'/backup');assert.equal(result.verified,true);
 const events=h.events.slice(h.events.indexOf('requireRun'));
 assert.deepEqual(events,['requireRun','connect:'+BUDGETS.CLP.syncId,'snapshot','dashboard','backup','before','sync','snapshot','dashboard','requireRun','save:pending','requireRun','write:destination','snapshot','sync','shutdown','connect:'+BUDGETS.CLP.syncId,'snapshot','dashboard','after','requireRun','save:complete','shutdown']);
 assert.deepEqual(h.writes,['destination']);assert.equal((h.state.transferPostingDateCorrections as Record<string,{status:string}>)?.origin?.status,'complete');
 assert.equal(h.live.transactions[0].date,'2024-12-02');assert.equal(h.live.transactions[1].date,'2024-11-29');
});

test('completed retry validates stored plan before connecting and remains read-only',async()=>{
 const initial={transferPostingDateCorrections:{origin:{status:'complete',candidate,planHash:'plan',backup:'/backup'}}};
 const after=copy(snapshot);after.transactions[1]!.date='2024-11-29';
 const h=harness(initial,0,after);h.deps.expectedPlan='plan';
 const result=await correctPostingDates(candidate,true,h.deps);
 assert.deepEqual(result,{action:'existing',verified:true,backup:'/backup'});
 assert.deepEqual(h.events,['requireRun','connect:'+BUDGETS.CLP.syncId,'snapshot','shutdown']);assert.deepEqual(h.writes,[]);
});

test('pending prior audit rejects before connecting and leaves ledger and client counters unchanged',async()=>{
 const initial={transferPostingDateCorrections:{origin:{status:'pending'}}},h=harness(initial),before=copy(h.state);
 await assert.rejects(correctPostingDates(candidate,true,h.deps),/Pending correction requires investigation/);
 assert.deepEqual(h.events,['requireRun']);assert.deepEqual(h.state,before);assert.equal(h.connections,0);assert.equal(h.shutdowns,0);assert.deepEqual(h.writes,[]);
});

test('a partial multi-leg update leaves pending audit and never reconnects for verification',async()=>{
 const both={...candidate,originDate:'2024-12-05',destinationDate:'2024-12-05',bothStatementPostingDate:{receiptDate:'2024-12-02',originStatementDate:'2024-12-05',destinationStatementDate:'2024-12-05'}};
 const h=harness({},2),preview=await correctPostingDates(both,false,h.deps);h.deps.expectedPlan=preview.planHash as string;h.events.length=0;h.writes.length=0;
 await assert.rejects(correctPostingDates(both,true,h.deps),{message:'interrupted'});
 assert.deepEqual(h.writes,['origin','destination']);assert.equal((h.state.transferPostingDateCorrections as Record<string,{status:string}>)?.origin?.status,'pending');assert.equal(h.connections,2);assert.equal(h.shutdowns,2);
 assert.ok(h.events.indexOf('save:pending')<h.events.indexOf('write:origin'));assert.ok(h.events.indexOf('write:origin')<h.events.indexOf('write:destination'));
});

test('native application reuses the public native post-write verifier',()=>{
 assert.equal(typeof verifyTransferPostingDateAfter,'function');
});

test('preview ignores budget overrides and unreadable budget getters while preserving connect receiver and error identity',async t=>{
 const before=copy(candidate);
 for(const override of ['own','prototype','getter-null','getter-undefined','getter-throws'] as const)await t.test(override,async()=>{
  const h=harness(),sentinel=new Error(`connect sentinel ${override}`);let budgetReads=0;
  if(override==='own')Object.defineProperty(h.deps,'budgets',{configurable:true,value:{CLP:{syncId:'injected-own'}}});
  if(override==='prototype')Object.setPrototypeOf(h.deps,{budgets:{CLP:{syncId:'injected-prototype'}}});
  if(override.startsWith('getter-'))Object.defineProperty(h.deps,'budgets',{configurable:true,get(){budgetReads++;if(override==='getter-throws')throw sentinel;if(override==='getter-null')return null;return undefined}});
  h.deps.connect=async function(this:unknown,syncId:string){assert.equal(this,h.deps);assert.equal(syncId,BUDGETS.CLP.syncId);h.events.push('connect-sentinel');throw sentinel};
  await assert.rejects(correctPostingDates(candidate,false,h.deps),error=>error===sentinel);
  assert.deepEqual(h.events,['readState','connect-sentinel']);assert.deepEqual(candidate,before);assert.equal(budgetReads,0,`${override} budget getter must not be read`);
 });
});

test('completed retry ignores budget getter and uses imported budget with original receiver',async()=>{
 const initial={transferPostingDateCorrections:{origin:{status:'complete',candidate,planHash:'plan',backup:'/backup'}}};
 const after=copy(snapshot);after.transactions[1]!.date='2024-11-29';const h=harness(initial,0,after);h.deps.expectedPlan='plan';let budgetReads=0;const candidateBefore=copy(candidate);
 Object.defineProperty(h.deps,'budgets',{configurable:true,get(){budgetReads++;throw new Error('budget getter must not be read')}});
 const connect=h.deps.connect;h.deps.connect=async function(this:unknown,syncId:string){assert.equal(this,h.deps);assert.equal(syncId,BUDGETS.CLP.syncId);return connect.call(h.deps,syncId)};
 assert.deepEqual(await correctPostingDates(candidate,true,h.deps),{action:'existing',verified:true,backup:'/backup'});
 assert.equal(budgetReads,0);assert.deepEqual(h.events,['requireRun','connect:'+BUDGETS.CLP.syncId,'snapshot','shutdown']);assert.deepEqual(candidate,candidateBefore);
});
