import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyTwinSplitDedup} from './twin-split-dedup-policy.ts';
import type {TwinSplitDedupCandidate,TwinSplitDedupLedger,TwinSplitDedupSnapshot} from './twin-split-dedup-policy.ts';

const split = (id: string, date: string) => ({
 id,account:'a',date,amount:-1550000,is_parent:true,is_child:false,category:null,payee:null,
 cleared:false,reconciled:false,transfer_id:null,imported_id:null,schedule:null,
 subtransactions:[
  {id:id+'a',parent_id:id,is_child:true,account:'a',date,amount:-550000,category:'food'},
  {id:id+'b',parent_id:id,is_child:true,account:'a',date,amount:-1000000,category:'alcohol'},
 ]
});
const fixture = () => {
 const old=split('old','2024-12-28'),retained=split('retained','2024-12-27');
 const p:TwinSplitDedupCandidate={confirmedTwinSplitDedup:true,currency:'CLP',oldParent:old,retainedParent:retained,statementFileId:'statement123',userConfirmation:'The user confirmed these were the same purchase.',evidence:'Statement identifies a single charge and the user confirmed one purchase.'};
 const s:TwinSplitDedupSnapshot={accounts:[{id:'a',closed:false,offbudget:false}],transactions:structuredClone([old,retained]),balances:{a:-3100000},categories:[],payees:[],rules:[],schedules:[]};
 const l:TwinSplitDedupLedger={};
 return {p,s,l};
};

test('classifies a confirmed matching twin split for retirement without changing inputs',()=>{
 const {p,s,l}=fixture(),before=structuredClone([p,s,l]);
 assert.deepEqual(classifyTwinSplitDedup(p,s,l),{action:'retire',id:'old',retainedId:'retained',balanceDelta:1550000});
 assert.deepEqual([p,s,l],before);
});

test('rejects every ambiguous or unsafe split, source, confirmation, ownership, or existing reference',()=>{
 const mutations:Array<(p:any,s:any,l:any)=>void>=[
  p=>{p.userConfirmation=''},p=>{p.statementFileId='bad'},p=>{p.retainedParent.date='2024-12-25'},p=>{p.oldParent.cleared=true},
  p=>{p.oldParent.subtransactions[0].amount=-400000},p=>{p.retainedParent.subtransactions[1].category='other'},
  p=>{p.retainedParent.subtransactions[1].category='food'},p=>{p.oldParent.imported_id='gmail:source'},
  p=>{p.oldParent.subtransactions[0].notes='https://example.com/receipt'},p=>{p.oldParent.subtransactions[0].cleared=true},
  (_p,s)=>{s.transactions.push({...structuredClone(s.transactions[0]),id:'third'})},
  (_p,s)=>{s.transactions[1].notes='changed'},
  (_p,_s,l)=>{l.records={x:{transactionId:'retained'}}},
  (_p,_s,l)=>{l.cashflows={x:{id:'olda'}}},
  (_p,_s,l)=>{l.historicalExpenseAmountCorrections={old:{verifiedAt:'2026-01-01',candidate:{oldTransaction:{id:'old'}}}}},
 ];
 for(const [index,mutate] of mutations.entries()){
  const {p,s,l}=fixture();mutate(p,s,l);const before=structuredClone([p,s,l]);
  assert.throws(()=>classifyTwinSplitDedup(p,s,l),`unsafe case ${index}`);
  assert.deepEqual([p,s,l],before,`rejected case ${index} changed inputs`);
 }
});

test('accepts only an exact completed audit after the old parent is absent',()=>{
 const {p,s,l}=fixture();s.transactions=s.transactions.filter(row=>row.id!=='old');
 l.historicalTwinSplitDeduplications={old:{status:'complete',candidate:structuredClone(p),backup:'/backup'}};
 assert.deepEqual(classifyTwinSplitDedup(p,s,l),{action:'existing',id:'old',retainedId:'retained'});
 l.historicalTwinSplitDeduplications.old.candidate.evidence='different';
 assert.throws(()=>classifyTwinSplitDedup(p,s,l));
});
