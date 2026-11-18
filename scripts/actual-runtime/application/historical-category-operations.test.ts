import test from 'node:test';
import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { amendHistoricalCategory, classifyHistoricalCategory } from './historical-category-operations.ts';
import type { HistoricalCategoryCandidate, HistoricalCategorySnapshot, HistoricalCategoryLedger } from '../domain/historical-category-policy.ts';
import type { HistoricalCategoryPorts } from './historical-category-operations.ts';

export const candidate: HistoricalCategoryCandidate = {transactionHistoricalCategoryAmendment:true,currency:'CLP',transactionId:'t',account:'a',payeeId:null,date:'2025-05-12',amount:-500000,oldCategory:'old',newCategory:'new',importedId:null,oldNotes:'no se qué es',evidence:'User authorized correction based on bank statement'};
export const snapshot = (): HistoricalCategorySnapshot => ({transactions:[{id:'t',account:'a',payee:null,date:candidate.date,amount:candidate.amount,category:'old',imported_id:null,notes:candidate.oldNotes}],accounts:[{id:'a',closed:false,offbudget:false}],categories:[{id:'old',hidden:false},{id:'new',hidden:false,is_income:false}],payees:[],balances:{a:-500000}});
export function fixture(fail = '', initial = snapshot(), ledger: HistoricalCategoryLedger = {records:{}}) {
  let current = structuredClone(initial), state = structuredClone(ledger), snapshots = 0;
  const events: unknown[] = [], artifacts: Record<string, unknown> = {};
  const counters = {writes:0,backups:0,connections:0,shutdowns:0,saves:0};
  const occurrences: Record<string, number> = {};
  const event = (name: string, detail?: unknown) => { events.push(detail === undefined ? name : [name,detail]); occurrences[name]=(occurrences[name]??0)+1;if (fail === name || fail === `${name}:${occurrences[name]}`) throw new Error(name); };
  const ports: HistoricalCategoryPorts = {
    readState:async()=>{event('readState');return structuredClone(state);},
    requireRun:async()=>{event('requireRun');return structuredClone(state);},
    connect:async(syncId)=>{event('connect',syncId);counters.connections++;return {api:{
      sync:async()=>{event('sync');},shutdown:async()=>{event('shutdown');counters.shutdowns++;},
      updateTransaction:async(id,patch)=>{event('updateTransaction',{id,patch});counters.writes++;Object.assign(current.transactions[0],patch);},
    }};},
    snapshot:async()=>{event('snapshot');snapshots++;const s=structuredClone(current);if(fail==='before-drift'&&snapshots===2)s.balances={a:1};if(fail==='after-drift'&&snapshots===3)s.balances={a:1};if(fail==='readback'&&snapshots===3)s.transactions[0].category='old';return s;},
    backup:async(_api,currency,before)=>{event('backup',{currency,before});counters.backups++;return '/backup';},
    json:async(path,value)=>{event('json',path);artifacts[path]=structuredClone(value);},
    save:async(value)=>{event('save');counters.saves++;state=structuredClone(value);},
  };
  return {ports,events,artifacts,counters,observed:()=>({current,state,events,artifacts,counters})};
}

test('exact identity, nullable fields, existing category and prior fixture guards',()=>{
  assert.deepEqual(classifyHistoricalCategory(candidate,snapshot(),{}),{action:'amend-category',id:'t',oldCategory:'old',newCategory:'new'});
  const s=snapshot();s.transactions[0].category='new';assert.equal(classifyHistoricalCategory(candidate,s,{}).action,'existing');
  for(const mutate of [(s:HistoricalCategorySnapshot)=>{s.transactions[0].amount++;},(s:HistoricalCategorySnapshot)=>{s.transactions[0].notes='changed';},(s:HistoricalCategorySnapshot)=>{s.transactions[0].transfer_id='x';},(s:HistoricalCategorySnapshot)=>{s.categories[1].hidden=true;},(s:HistoricalCategorySnapshot)=>{s.transactions[0].category='other';}]){const s=snapshot();mutate(s);assert.throws(()=>classifyHistoricalCategory(candidate,s,{}));}
  assert.throws(()=>classifyHistoricalCategory(candidate,snapshot(),{records:{x:{transactionId:'t'}}}),/Transaction belongs to source ledger/);
});
test('preview is read-only and closes its sole connection',async()=>{
  const f=fixture();assert.deepEqual(await amendHistoricalCategory(candidate,false,f.ports),{action:'amend-category',id:'t',oldCategory:'old',newCategory:'new',candidate});
  assert.deepEqual(f.counters,{writes:0,backups:0,connections:1,shutdowns:1,saves:0});assert.deepEqual(f.artifacts,{});assert.deepEqual(f.observed().state,{records:{}});
});
test('category-only write, exact artifacts, lease order, two shutdowns and idempotent audit',async()=>{
  const f=fixture();assert.deepEqual(await amendHistoricalCategory(candidate,true,f.ports),{action:'amend-category',id:'t',oldCategory:'old',newCategory:'new',verified:true,backup:'/backup'});
  assert.deepEqual(f.events.map(e=>Array.isArray(e)?e[0]:e),['requireRun','connect','snapshot','backup','json','sync','snapshot','requireRun','updateTransaction','sync','shutdown','connect','snapshot','requireRun','json','save','shutdown']);
  assert.deepEqual(f.events.find(e=>Array.isArray(e)&&e[0]==='updateTransaction'),['updateTransaction',{id:'t',patch:{category:'new'}}]);
  const expected=snapshot();expected.transactions[0].category='new';assert.deepEqual(f.observed().current,expected);
  assert.deepEqual(f.artifacts,{'/backup/historical-category-amendment.json':{candidate},'/backup/after.json':expected});
  const audit=f.observed().state.historicalCategoryAmendments!.t;assert.equal(audit.length,1);assert.deepEqual({...audit[0],verifiedAt:'time'},{oldCategory:'old',newCategory:'new',evidence:candidate.evidence,verifiedAt:'time',backup:'/backup',recovered:false});assert(!Number.isNaN(Date.parse(audit[0].verifiedAt)));
  assert.equal((await amendHistoricalCategory(candidate,true,f.ports)).action,'existing');assert.deepEqual(f.counters,{writes:1,backups:1,connections:4,shutdowns:4,saves:2});assert.deepEqual(f.observed().state.historicalCategoryAmendments!.t,audit);
});
test('recovery records null backup and no write; rejected input leaves data and counters unchanged',async()=>{
  const s=snapshot();s.transactions[0].category='new';const f=fixture('',s);await amendHistoricalCategory(candidate,true,f.ports);assert.deepEqual(f.counters,{writes:0,backups:0,connections:2,shutdowns:2,saves:1});assert.equal(f.observed().state.historicalCategoryAmendments!.t[0].recovered,true);assert.equal(f.observed().state.historicalCategoryAmendments!.t[0].backup,null);assert.deepEqual(f.artifacts,{});
  const rejected=fixture();await assert.rejects(amendHistoricalCategory({...candidate,importedId:'gmail:x'},true,rejected.ports),/Source-ledger imports unsupported/);assert.deepEqual(rejected.observed().current,snapshot());assert.deepEqual(rejected.observed().state,{records:{}});assert.deepEqual(rejected.counters,{writes:0,backups:0,connections:1,shutdowns:1,saves:0});assert.deepEqual(rejected.artifacts,{});
});
test('both budget identities and nullable identity use the existing composition',async()=>{
  for(const currency of ['CLP','USD'] as const){const p={...candidate,currency,oldNotes:null,importedId:'historical:id'},s=snapshot();s.transactions[0].notes=null;s.transactions[0].imported_id=p.importedId;const f=fixture('',s);await amendHistoricalCategory(p,true,f.ports);assert.deepEqual(f.events.filter(e=>Array.isArray(e)&&e[0]==='connect'),[['connect',BUDGETS[currency].syncId],['connect',BUDGETS[currency].syncId]]);}
});
test('failures at write and save boundaries retain persisted ledger and release connections',async()=>{
  for(const [failure,writes,connections] of [['backup',0,1],['json:1',0,1],['sync:1',0,1],['requireRun:2',0,1],['updateTransaction',0,1],['sync:2',1,1],['snapshot:3',1,2],['requireRun:3',1,2],['json:2',1,2],['save',1,2]] as const){const f=fixture(failure);await assert.rejects(amendHistoricalCategory(candidate,true,f.ports),{message:failure.split(':')[0]});assert.equal(f.counters.writes,writes);assert.equal(f.counters.connections,connections);assert.equal(f.counters.shutdowns,connections);assert.equal(f.counters.saves,0);assert.deepEqual(f.observed().state,{records:{}});const expected=snapshot();if(writes)expected.transactions[0].category='new';assert.deepEqual(f.observed().current,expected);}
});
test('prewrite and independent readback drift prevent saves and close every opened connection',async()=>{
  for(const [failure,message,writes,connections] of [['before-drift','Budget changed before category amendment',0,1],['after-drift','Unrelated budget changed',1,2],['readback','Category readback mismatch',1,2]] as const){const f=fixture(failure);await assert.rejects(amendHistoricalCategory(candidate,true,f.ports),new RegExp(message));assert.equal(f.counters.writes,writes);assert.equal(f.counters.connections,connections);assert.equal(f.counters.shutdowns,connections);assert.equal(f.counters.saves,0);assert.deepEqual(f.observed().state,{records:{}});}
});
