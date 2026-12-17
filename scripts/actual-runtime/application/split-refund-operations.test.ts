import test from 'node:test';
import assert from 'node:assert/strict';
import {classifySplitRefund,reconstructSplitRefund} from './split-refund-operations.ts';
import type {SplitRefundCandidate,SplitRefundSnapshot,SplitRefundLedger,SplitRefundTransaction} from '../domain/split-refund-policy.ts';
import type {SplitRefundPorts,SplitRefundApi} from './split-refund-operations.ts';

function fixture(){
 const parent={id:'p',account:'a',date:'2026-03-07',amount:-900,is_parent:true,is_child:false,category:null,transfer_id:null,schedule:null,reconciled:false,imported_id:'gmail:source',payee:'merchant',notes:'Net purchase',subtransactions:[{id:'food',parent_id:'p',account:'a',date:'2026-03-07',amount:-600,is_child:true,category:'food',transfer_id:null,schedule:null,reconciled:false},{id:'alcohol',parent_id:'p',account:'a',date:'2026-03-07',amount:-300,is_child:true,category:'alcohol',transfer_id:null,schedule:null,reconciled:false}]};
 const rec={transactionId:'p',account:'a',date:parent.date,amount:-900,currency:'CLP',status:'registered',verifiedAt:'date',sourceIds:['source','receipt']};
 const p: SplitRefundCandidate={splitPurchaseRefund:true,currency:'CLP',oldParent:parent,oldRecord:rec,childId:'food',refundAmount:100,refundDate:'2026-03-09',refundSource:'bank:refund:123',statementId:'statement123',merchantUrl:'https://example.com/order',evidence:'Bank statement and itemized purchase verify the refund.',oldText:'Net purchase',newText:'Gross purchase; refund separately'};
 const s: SplitRefundSnapshot={accounts:[{id:'a',closed:false,offbudget:false}],categories:[{id:'food',hidden:false},{id:'alcohol',hidden:false}],transactions:[structuredClone(parent)],balances:{a:-900},metadata:{unchanged:true}};
 const l: SplitRefundLedger={records:{source:structuredClone(rec),receipt:structuredClone(rec)}};
 return {p,s,l};
}
function harness(){
 const {p,s,l}=fixture(),events: string[]=[],payloads: unknown[]=[];
 let reads=0;
 const api: SplitRefundApi={sync:async()=>{events.push('sync')},shutdown:async()=>{events.push('shutdown')},getTransactions:async()=>{events.push('poll');return s.transactions},updateTransaction:async(id,patch)=>{events.push('update');payloads.push(structuredClone(patch));Object.assign(s.transactions.find(t=>t.id===id)!,structuredClone(patch));s.balances!.a-=100},addTransactions:async(a,txs,options)=>{events.push('add');payloads.push(structuredClone({a,txs,options}));s.transactions.push({id:'refund',is_parent:false,is_child:false,transfer_id:null,reconciled:false,schedule:null,account:a,...txs[0]});s.balances!.a+=100}};
 const d: SplitRefundPorts={connect:async()=>{events.push('connect');return {api}},snapshot:async()=>{events.push('snapshot');return structuredClone(s)},backup:async()=>{events.push('backup');return '/backup'},json:async(path)=>{events.push(path)},readState:async()=>{events.push('readState');return l},requireRun:async()=>{events.push('requireRun');reads++;return l},save:async()=>{events.push('save')}};
 return {p,s,l,events,payloads,api,d,get reads(){return reads}};
}
test('native preview preserves candidate, gross amount, category and read-only boundary',async()=>{
 const h=harness(),before=structuredClone({s:h.s,l:h.l});
 assert.deepEqual(await reconstructSplitRefund(h.p,false,h.d),{action:'reconstruct',id:'p',grossAmount:-1000,childId:'food',category:'food',refundAmount:100,refundDate:'2026-03-09',newNotes:'Gross purchase; refund separately',refundNotes:'Bank statement and itemized purchase verify the refund.\nhttps://example.com/order\nsource=bank:refund:123\nrefundOf=p',candidate:h.p});
 assert.deepEqual(h.events,['readState','connect','snapshot','shutdown']);assert.deepEqual({s:h.s,l:h.l},before);
});
test('native commit retains identities, exact SDK payloads, ordering, ledger totals and idempotent retry',async()=>{
 const h=harness(),old=structuredClone(h.p.oldParent),notes='Bank statement and itemized purchase verify the refund.\nhttps://example.com/order\nsource=bank:refund:123\nrefundOf=p';
 const result=await reconstructSplitRefund(h.p,true,h.d);
 assert.equal(result.verified,true);assert.equal(result.refundId,'refund');assert.equal(result.backup,'/backup');
 const target=structuredClone(old);target.amount=-1000;target.subtransactions[0].amount=-700;target.notes=h.p.newText;
 assert.deepEqual(h.payloads,[{amount:-1000,payee:'merchant',notes:h.p.newText,subtransactions:target.subtransactions},{a:'a',txs:[{date:h.p.refundDate,amount:100,payee:'merchant',category:'food',imported_id:h.p.refundSource,notes,cleared:false}],options:{runTransfers:false,learnCategories:false}}]);
 assert.deepEqual(h.events,['requireRun','connect','snapshot','backup','/backup/split-purchase-refund.json','sync','snapshot','requireRun','update','poll','add','sync','shutdown','connect','snapshot','/backup/after.json','requireRun','save','shutdown']);
 assert.deepEqual(h.s.transactions[0],target);assert.deepEqual(h.p.oldParent,old);assert.equal(h.s.balances!.a,-900);
 assert.equal(h.l.records.source.amount,-1000);assert.deepEqual(h.l.records.source,h.l.records.receipt);assert.equal(h.l.records[h.p.refundSource].amount,100);assert.equal(h.l.records[h.p.refundSource].refundOf,'p');assert.equal(h.l.records.source.amount+h.l.records[h.p.refundSource].amount,-900);
 h.events.length=0;assert.deepEqual(await reconstructSplitRefund(h.p,true,h.d),{action:'existing',id:'p',refundId:'refund',verified:true,backup:'/backup'});assert.deepEqual(h.events,['requireRun','connect','snapshot','shutdown']);assert.equal(h.payloads.length,2);
});
test('native validation rejects stale, conflicting and malformed input without side effects',async()=>{
 const mutations: ((h: ReturnType<typeof harness>)=>void)[]=[h=>{h.l.records.source.amount--},h=>{h.s.transactions[0].amount--},h=>{h.s.transactions.push({id:'other',imported_id:h.p.refundSource} as SplitRefundTransaction)},h=>{h.p.refundDate='2026-03-06'},h=>{h.p.childId='missing'},h=>{h.p.refundAmount=0},h=>{h.p.oldParent.reconciled=true},h=>{h.p.oldRecord.sourceIds.push('source')},h=>{h.l.records.extra={...h.p.oldRecord}},h=>{h.l.cashflows={x:{id:'food'}}}];
 for(const mutate of mutations){const h=harness();mutate(h);const before=structuredClone({s:h.s,l:h.l});await assert.rejects(reconstructSplitRefund(h.p,true,h.d));assert.deepEqual({s:h.s,l:h.l},before);assert.deepEqual(h.payloads,[]);assert.deepEqual(h.events,['requireRun','connect','snapshot','shutdown'])}
});
test('native interruption preserves unaudited gross purchase and refuses silent retry',async()=>{
 const h=harness(),ledger=structuredClone(h.l);h.api.addTransactions=async()=>{throw Error('interrupted')};
 await assert.rejects(reconstructSplitRefund(h.p,true,h.d),{message:'interrupted'});assert.deepEqual(h.l,ledger);assert.equal(h.s.transactions[0].amount,-1000);
 await assert.rejects(reconstructSplitRefund(h.p,true,h.d),/Purchase changed or prior write interrupted/);assert.equal(h.payloads.length,1);assert.equal(h.events.filter(e=>e==='shutdown').length,2);assert(!h.events.includes('save'));
});
test('native readback checks whole graph, duplicate ids, refund fields and net balances before audit',async()=>{
 const mutations: ((h: ReturnType<typeof harness>)=>void)[]=[h=>{h.s.balances!.a++},h=>{h.s.transactions[0].subtransactions![1].amount--},h=>{h.s.transactions[1].notes='wrong'},h=>{h.s.transactions.push(structuredClone(h.s.transactions[1]))},h=>{h.s.metadata={unchanged:false}}];
 for(const mutate of mutations){const h=harness(),ledger=structuredClone(h.l),add=h.api.addTransactions;h.api.addTransactions=async(...args)=>{await add(...args);mutate(h)};await assert.rejects(reconstructSplitRefund(h.p,true,h.d));assert.deepEqual(h.l,ledger);assert(!h.events.includes('save'));assert.equal(h.events.filter(e=>e==='shutdown').length,2)}
});
test('native polling retains all 50 attempts and each 100ms delay before exact failure',async(t)=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=harness(),ledger=structuredClone(h.l);let polls=0;
 h.api.getTransactions=async()=>{polls++;return []};
 const pending=assert.rejects(reconstructSplitRefund(h.p,true,h.d),/Purchase write differs; inspect backup and live state/);
 for(let i=0;i<50;i++){
  await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(polls,i+1);
  t.mock.timers.tick(99);await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(polls,i+1);
  t.mock.timers.tick(1);
 }
 await pending;assert.equal(polls,50);assert.deepEqual(h.l,ledger);assert.equal(h.payloads.length,1);
 assert(!h.events.includes('add'));assert(!h.events.includes('save'));assert.equal(h.events.filter(e=>e==='shutdown').length,1);
});
test('native backup, sync snapshot and run revalidation gates precede mutations',async()=>{
 for(const gate of ['backup','snapshot','ledger']){
  const h=harness(),before=structuredClone(h.s),ledger=structuredClone(h.l),snapshot=h.d.snapshot;let snapshots=0;
  if(gate==='backup')h.d.backup=async()=>{throw Error('backup denied')};
  if(gate==='snapshot')h.d.snapshot=async(api)=>{const s=await snapshot(api);if(++snapshots===2)s.metadata={drift:true};return s};
  // Use the sync boundary to expose fresh ledger drift without changing the original candidate.
  if(gate==='ledger'){
   let runs=0;h.d.requireRun=async()=>{runs++;return runs===1?h.l:{...h.l,records:{...h.l.records,source:{...h.l.records.source,amount:-901}}}};
  }
  await assert.rejects(reconstructSplitRefund(h.p,true,h.d),gate==='backup'?/backup denied/:gate==='snapshot'?/Budget changed/:/Source ledger mismatch/);
  assert.deepEqual(h.s,before);assert.deepEqual(h.l,ledger);assert.equal(h.payloads.length,0);assert(!h.events.includes('save'));assert.equal(h.events.filter(e=>e==='shutdown').length,1);
 }
});
test('native policy keeps audited-candidate and source ledger guards',async()=>{
 const h=harness();await reconstructSplitRefund(h.p,true,h.d);
 assert.equal(classifySplitRefund(h.p,h.s,h.l).action,'existing');
 h.l.records.receipt.amount--;assert.throws(()=>classifySplitRefund(h.p,h.s,h.l));h.l.records.receipt.amount++;
 h.l.splitPurchaseRefunds!.p.candidate={...h.p,refundAmount:1};assert.throws(()=>classifySplitRefund(h.p,h.s,h.l),/Audit conflict/);
});
