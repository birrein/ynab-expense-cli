import test from 'node:test';
import assert from 'node:assert/strict';
import {classifySplitDedup} from './split-dedup-policy.ts';
import type {SplitDedupCandidate, SplitDedupLedger, SplitDedupSnapshot} from './split-dedup-policy.ts';

const old: SplitDedupCandidate['oldParent'] = {id:'old',account:'a',date:'2025-08-19',amount:-10000,payee:'oldbank',category:null,imported_id:null,notes:null,is_parent:true,is_child:false,transfer_id:null,reconciled:false,schedule:null,subtransactions:[{id:'c1',parent_id:'old',is_child:true,amount:-9000,category:'fees',notes:'interest'},{id:'c2',parent_id:'old',is_child:true,amount:-1000,category:'fees',notes:'tax'}]};
const c1 = {id:'n1',account:'a',date:old.date,amount:-9000,category:'fees',payee:'bank',imported_id:'bank:one',transfer_id:null};
const c2 = {...c1,id:'n2',amount:-1000,imported_id:'bank:two'};
const p = (): SplitDedupCandidate => ({historicalSplitDedup:true,currency:'CLP',oldParent:structuredClone(old),componentIds:['n1','n2'],statementFileId:'statement123',evidence:'Statement shows interest and tax, once each.'});
const snapshot = (): SplitDedupSnapshot => ({accounts:[{id:'a'}],categories:[],payees:[],rules:[],schedules:[],balances:{a:-20000},transactions:[structuredClone(old),c1,c2]});
const ledger = (): SplitDedupLedger => ({cashflows:{'bank:one':{id:'n1',type:'expense',account:'a',date:old.date,amount:-9000,category:'fees'},'bank:two':{id:'n2',type:'expense',account:'a',date:old.date,amount:-1000,category:'fees'}}});

test('accepts exact split and unique verified components',()=>assert.equal(classifySplitDedup(p(),snapshot(),ledger()).action,'retire'));
test('rejects altered, reconciled, partially matched and owned parent',()=>{const mutations: Array<(q: SplitDedupCandidate) => void> = [q=>q.oldParent.subtransactions[0]!.amount--,q=>q.oldParent.reconciled=true,q=>q.componentIds=['n1','n1'],q=>q.componentIds=['n1'],q=>q.statementFileId=''];for(const f of mutations){const q=p();f(q);assert.throws(()=>classifySplitDedup(q,snapshot(),ledger()))}assert.throws(()=>classifySplitDedup(p(),snapshot(),{records:{x:{transactionId:'old'}},cashflows:ledger().cashflows}));assert.throws(()=>classifySplitDedup(p(),{...snapshot(),transactions:[c1,c2]},ledger()))});

test('rejects ineligible split and mismatched or unverified components without changing inputs',()=>{
 const cases: Array<(candidate: SplitDedupCandidate, state: SplitDedupSnapshot, run: SplitDedupLedger) => void> = [
  q=>{q.oldParent.is_parent=false},
  q=>{q.oldParent.amount++},
  q=>{q.oldParent.subtransactions[0].amount++},
  q=>{q.componentIds[0]='missing'},
  (_q,state)=>{state.accounts[0]!.closed=true},
  (_q,_state,run)=>{delete run.cashflows},
 ];
 for(const mutate of cases){const candidate=p(),state=snapshot(),run=ledger();mutate(candidate,state,run);const before=structuredClone([candidate,state,run]);assert.throws(()=>classifySplitDedup(candidate,state,run));assert.deepEqual([candidate,state,run],before)}
});

test('recognizes only a matching prior audit when the split is absent',()=>{
 const candidate=p(),state=snapshot(),run=ledger();state.transactions=state.transactions.filter(row=>row.id!=='old');run.historicalSplitDeduplications={old:{candidate:structuredClone(candidate),backup:'/backup'}};
 assert.deepEqual(classifySplitDedup(candidate,state,run),{action:'existing',id:'old'});
 run.historicalSplitDeduplications.old.candidate.evidence='different';
 assert.throws(()=>classifySplitDedup(candidate,state,run));
});
