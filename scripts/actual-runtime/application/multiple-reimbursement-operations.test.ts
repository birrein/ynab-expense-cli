import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyMultipleReimbursement, reconcileMultipleReimbursement} from './multiple-reimbursement-operations.ts';
import type {Candidate, Snapshot, Ledger, Ports, Transaction} from '../domain/multiple-reimbursement-policy.ts';
function fixture() {
  const make = (id: string, source: string, amount: number): Transaction => ({id, account:'credit', date:'2026-03-07', amount, category:null, imported_id:'gmail:'+source, notes:`Pending ${id}\nhttps://mail.google.com/mail/u/0/#all/${source}`, is_parent:false, is_child:false, transfer_id:null, reconciled:false, cleared:false, schedule:null, subtransactions:[]});
  const tx1=make('a','aaaa',-1200), tx2=make('b','bbbb',-1900);
  const rec = (t: Transaction) => ({transactionId:t.id, currency:'CLP', account:t.account, date:t.date, amount:t.amount, category:null, status:'pending-category', sourceIds:[t.imported_id!.slice(6)], verifiedAt:'yes'});
  const r1=rec(tx1), r2=rec(tx2);
  const p: Candidate = {multipleExpenseReimbursement:true,currency:'CLP',account:'checking',date:'2026-03-13',amount:3200,category:'loans',payeeId:'karla',sourceId:'bank:bch:123',sourceIds:['cccc'],statementId:'statement123',evidence:'Bank transfer and explicit user confirmation connect both purchases.',difference:100,expenses:[{transaction:tx1,record:r1,oldText:'Pending a',newText:'Purchase for Karla, reimbursed.'},{transaction:tx2,record:r2,oldText:'Pending b',newText:'Purchase for Karla, reimbursed.'}],notes:'Reimbursement of two purchases; difference 100 pending explanation.'};
  const s: Snapshot = {accounts:[{id:'credit'},{id:'checking'}],categories:[{id:'loans',is_income:false}],payees:[{id:'karla'}],transactions:[tx1,tx2],balances:{credit:-3100,checking:0}};
  const l: Ledger = {records:{aaaa:r1,bbbb:r2}};
  return {p,s,l};
}
function harness() {
  const {p,s,l}=fixture(), live=structuredClone(s), events: string[]=[], artifacts: Record<string,unknown>={};
  let writes=0, interrupt=false;
  const d: Ports = {
    connect:async()=>{events.push('connect'); return {api:{
      sync:async()=>{events.push('sync');}, shutdown:async()=>{events.push('shutdown');},
      updateTransaction:async(id,v)=>{events.push('update:'+id); writes++; if(interrupt&&writes===2)throw Error('interrupted'); Object.assign(live.transactions.find(t=>t.id===id)!,v);},
      addTransactions:async(account,txs,options)=>{events.push('deposit'); assert.deepEqual(options,{runTransfers:false,learnCategories:false}); writes++; live.transactions.push({id:'deposit',account,is_parent:false,is_child:false,transfer_id:null,reconciled:false,schedule:null,...txs[0]}); live.balances[account]+=txs[0].amount;}
    }};},
    snapshot:async()=>{events.push('snapshot'); return structuredClone(live);},
    backup:async()=>{events.push('backup'); return '/backup';},
    json:async(path,value)=>{events.push(path); artifacts[path]=structuredClone(value);},
    requireRun:async()=>{events.push('requireRun'); return l;}, readState:async()=>{events.push('readState'); return l;},
    save:async()=>{events.push('save:'+l.multipleReimbursements![p.sourceId].status);}
  };
  return {p,s,l,live,d,events,artifacts,writes:()=>writes,interrupt:()=>{interrupt=true;}};
}
test('native preview preserves explicit excess and is read-only',async()=>{
  const h=harness(), before=structuredClone({s:h.live,l:h.l});
  const a=classifyMultipleReimbursement(h.p,h.s,h.l);
  assert.equal(a.action,'reconcile'); assert.equal(a.difference,100);
  assert.deepEqual(await reconcileMultipleReimbursement(h.p,false,h.d),{...a,candidate:h.p});
  assert.deepEqual(h.events,['readState','connect','snapshot','shutdown']);
  assert.deepEqual({s:h.live,l:h.l},before); assert.equal(h.writes(),0);
});
test('native rejection preserves state and never writes',async()=>{
  const mutations: ((p: Candidate,s: Snapshot,l: Ledger)=>void)[] = [p=>{p.difference=0;},p=>{p.amount=0;},(p,s)=>{s.transactions.push({id:'duplicate',account:'checking',amount:3200,date:'2026-03-13',notes:''});},(p,s)=>{s.categories[0].is_income=true;},(p,s)=>{s.transactions[0]={...s.transactions[0],amount:-1};},(p,s,l)=>{l.records.aaaa={...l.records.aaaa,status:'registered'};},p=>{p.expenses[1].transaction.id='a';}];
  for(const mutate of mutations){
    const h=harness(); mutate(h.p,h.live,h.l); const before=structuredClone({s:h.live,l:h.l});
    assert.throws(()=>classifyMultipleReimbursement(h.p,h.live,h.l));
    await assert.rejects(reconcileMultipleReimbursement(h.p,true,h.d));
    assert.deepEqual({s:h.live,l:h.l},before); assert.equal(h.writes(),0);
    assert.deepEqual(h.events,['requireRun','connect','snapshot','shutdown']);
  }
});
test('native commit independently verifies once, preserving payloads and intent ordering',async()=>{
  const h=harness(), a=await reconcileMultipleReimbursement(h.p,true,h.d);
  assert.equal(a.verified,true); assert.equal(a.depositId,'deposit'); assert.equal(h.writes(),3);
  assert.deepEqual(h.events,['requireRun','connect','snapshot','backup','/backup/multiple-reimbursement.json','sync','snapshot','requireRun','save:pending','update:a','update:b','deposit','sync','shutdown','connect','snapshot','/backup/after.json','requireRun','save:complete','shutdown']);
  assert.deepEqual(h.artifacts['/backup/multiple-reimbursement.json'],{candidate:h.p}); assert.deepEqual(h.artifacts['/backup/after.json'],h.live);
  assert.equal(h.live.balances.checking,3200); assert.equal(h.live.balances.credit,-3100);
  for(const x of h.p.expenses)assert.deepEqual(h.live.transactions.find(t=>t.id===x.transaction.id),{...x.transaction,category:h.p.category,notes:x.transaction.notes.replace(x.oldText,x.newText)});
  assert.deepEqual(h.live.transactions[2],{id:'deposit',account:'checking',is_parent:false,is_child:false,transfer_id:null,reconciled:false,schedule:null,date:h.p.date,amount:3200,payee:'karla',category:'loans',imported_id:h.p.sourceId,notes:`${h.p.notes}\nhttps://mail.google.com/mail/u/0/#all/cccc\nhttps://drive.google.com/file/d/statement123/view\nsource=bank:bch:123\nreimburses=a\nreimburses=b`,cleared:false});
  for(const x of h.p.expenses)for(const id of x.record.sourceIds)assert.deepEqual(h.l.records[id],{...x.record,category:h.p.category,status:'registered',reason:null,reimbursementSource:h.p.sourceId,reimbursementBackup:'/backup'});
  const flow=h.l.cashflows![h.p.sourceId]; assert.equal(typeof flow.verifiedAt,'string');
  assert.deepEqual(flow,{type:'reimbursement',id:'deposit',currency:'CLP',account:'checking',date:h.p.date,amount:3200,category:'loans',sourceIds:['cccc'],driveFileIds:['statement123'],expenseIds:['a','b'],difference:100,status:'review',evidence:h.p.evidence,backup:'/backup',verifiedAt:flow.verifiedAt});
  const audit=h.l.multipleReimbursements![h.p.sourceId]; assert.equal(typeof audit.verifiedAt,'string');
  assert.deepEqual(audit,{status:'complete',candidate:h.p,backup:'/backup',deposit:h.live.transactions[2],verifiedAt:audit.verifiedAt});
  const b=await reconcileMultipleReimbursement(h.p,true,h.d); assert.equal(b.action,'existing'); assert.equal(h.writes(),3);
});
test('native revalidation and independent readback failures preserve audit timing and close connections',async()=>{
  for(const phase of ['revalidate','readback']){
    const h=harness(), snapshot=h.d.snapshot; let reads=0;
    h.d.snapshot=async api=>{const s=await snapshot(api); reads++; if(reads===(phase==='revalidate'?2:3))s.balances.credit++; return s;};
    await assert.rejects(reconcileMultipleReimbursement(h.p,true,h.d),phase==='revalidate'?/Budget changed/:/Unexpected budget or balances/);
    assert.equal(h.events.at(-1),'shutdown');
    assert.equal(h.writes(),phase==='revalidate'?0:3);
    assert.equal(h.l.multipleReimbursements?.[h.p.sourceId]?.status,phase==='revalidate'?undefined:'pending');
    assert.equal(h.l.cashflows,undefined); assert.equal(h.l.records.aaaa.status,'pending-category');
    assert.equal(h.artifacts['/backup/after.json'],undefined);
  }
});
test('native interrupted operation retains pending intent and blocks retry',async()=>{
  const h=harness(); h.interrupt();
  await assert.rejects(reconcileMultipleReimbursement(h.p,true,h.d),/interrupted/);
  assert.equal(h.l.multipleReimbursements![h.p.sourceId].status,'pending');
  const before=structuredClone({s:h.live,l:h.l});
  await assert.rejects(reconcileMultipleReimbursement(h.p,true,h.d),{message:'Pending reimbursement needs inspection'});
  assert.equal(h.writes(),2); assert.deepEqual({s:h.live,l:h.l},before);
});
