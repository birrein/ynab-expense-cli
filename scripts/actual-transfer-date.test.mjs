import test from 'node:test';
import assert from 'node:assert/strict';
import {AssertionError} from 'node:assert';
import {BUDGETS} from './actual-runtime/domain/daily-policy.ts';
import {classifyTransferDate} from './actual-runtime/domain/transfer-date-policy.ts';
import {correctTransferDate} from './actual-runtime/adapters/transfer-date-adapter.ts';

const row=(id,account,amount,payee,transfer_id,cleared)=>({id,account,amount,payee,transfer_id,cleared,date:'2024-06-05',category:null,notes:null,imported_id:null,reconciled:false,is_parent:false,is_child:false,parent_id:null,subtransactions:[],schedule:null});
const oldOrigin=row('o','a',-4000000,'pb','d',false),oldDestination=row('d','b',4000000,'pa','o',true);
const candidate={historicalTransferDateCorrection:true,currency:'CLP',oldOrigin,oldDestination,newDate:'2024-06-04',receiptId:'18fe3ec88f5aafb2',statementFileId:'statement123',evidence:'Receipt and both statement accounts independently identify this transfer.'};
const snapshot={accounts:[{id:'a'},{id:'b'}],payees:[{id:'pa',transfer_acct:'a'},{id:'pb',transfer_acct:'b'}],categories:[],rules:[],schedules:[],balances:{a:-4000000,b:4000000},transactions:[oldOrigin,oldDestination]};
test('plans the evidenced one-day correction with different cleared states',()=>assert.equal(classifyTransferDate(candidate,snapshot,{}).action,'correct'));
test('rejects changed legs, duplicate candidates, sources and pending audit',()=>{for(const f of [p=>p.oldDestination.cleared=false,p=>p.newDate='2024-06-02',p=>p.receiptId='bad',p=>p.oldOrigin.amount--,p=>p.evidence='']){const p=structuredClone(candidate);f(p);assert.throws(()=>classifyTransferDate(p,snapshot,{}));}const s=structuredClone(snapshot);s.transactions.push({...oldOrigin,id:'extra',date:'2024-06-04'});assert.throws(()=>classifyTransferDate(candidate,s,{}));assert.throws(()=>classifyTransferDate(candidate,snapshot,{transferDateCorrections:{o:{status:'pending'}}}));});
function harness(failAt=0){let live=structuredClone(snapshot),ledger={},events=[],n=0;const api={async sync(){},async shutdown(){},async updateTransaction(id,changes){events.push('update:'+id);if(++n===failAt)throw Error('interrupted');Object.assign(live.transactions.find(x=>x.id===id),changes)}};return{events,api,get live(){return live},get ledger(){return ledger},d:{async connect(){return{api}},async snapshot(){return structuredClone(live)},async requireRun(){return structuredClone(ledger)},async readState(){return structuredClone(ledger)},async backup(){events.push('backup');return '/backup'},async json(){},async save(x){ledger=structuredClone(x);events.push('audit:'+ledger.transferDateCorrections?.o?.status)}}};}
test('changes exactly two dates and preserves clearing, balances and idempotency',async()=>{const h=harness(),r=await correctTransferDate(candidate,true,h.d);assert(r.verified);assert.deepEqual(h.live.transactions,snapshot.transactions.map(t=>({...t,date:'2024-06-04'})));assert.deepEqual(h.live.balances,snapshot.balances);assert(h.events.indexOf('audit:pending')<h.events.indexOf('update:o'));const n=h.events.length;assert((await correctTransferDate(candidate,true,h.d)).verified);assert.equal(h.events.length,n)});
test('interruption blocks all further automatic updates',async()=>{const h=harness(2);await assert.rejects(()=>correctTransferDate(candidate,true,h.d),/interrupted/);assert.equal(h.ledger.transferDateCorrections.o.status,'pending');const n=h.events.length;await assert.rejects(()=>correctTransferDate(candidate,true,h.d),/Pending/);assert.equal(h.events.length,n)});

function postingFixture(){
 const p=structuredClone(candidate);p.oldOrigin.date='2024-07-01';p.oldDestination.date='2024-07-01';p.newDate='2024-06-29';p.postingDateEvidence={originStatementId:'checking_statement_123',postingDate:'2024-07-01'};
 const s=structuredClone(snapshot);s.transactions=[structuredClone(p.oldOrigin),structuredClone(p.oldDestination)];return {p,s};
}
test('plans cross-month correction supported by receipt and distinct bank statements',()=>{const {p,s}=postingFixture();assert.equal(classifyTransferDate(p,s,{}).action,'correct')});
test('accepts a fully evidenced four-day cross-month posting delay',()=>{const {p,s}=postingFixture();p.oldOrigin.date=p.oldDestination.date='2024-11-04';p.newDate='2024-10-31';p.postingDateEvidence.postingDate='2024-11-04';s.transactions=[structuredClone(p.oldOrigin),structuredClone(p.oldDestination)];assert.equal(classifyTransferDate(p,s,{}).action,'correct')});
test('rejects bad cross-month posting evidence and unbounded or ambiguous dates',()=>{
 for(const mutate of [p=>p.postingDateEvidence.originStatementId=p.statementFileId,p=>p.postingDateEvidence.originStatementId='bad',p=>p.postingDateEvidence.postingDate='2024-06-30',p=>p.postingDateEvidence.extra=true,p=>p.newDate='2024-06-26',p=>p.newDate='2024-07-02',p=>p.newDate='2024-07-01',p=>p.newDate='2024-07-02',p=>p.receiptId='bad']){
  const {p,s}=postingFixture();mutate(p);assert.throws(()=>classifyTransferDate(p,s,{}));
 }
 const {p,s}=postingFixture();s.transactions.push({...p.oldOrigin,id:'duplicate',date:'2024-06-29'});assert.throws(()=>classifyTransferDate(p,s,{}));
});
test('cross-month correction preserves the pair and completed retry is read-only',async()=>{
 const {p,s}=postingFixture();let live=structuredClone(s),ledger={},events=[];const api={async sync(){},async shutdown(){},async updateTransaction(id,changes){events.push('write');Object.assign(live.transactions.find(t=>t.id===id),changes)}};
 const d={async connect(){return{api}},async snapshot(){return structuredClone(live)},async requireRun(){return structuredClone(ledger)},async readState(){return structuredClone(ledger)},async backup(){events.push('backup');return '/backup'},async json(){},async save(x){ledger=structuredClone(x)}};
 assert((await correctTransferDate(p,true,d)).verified);assert.deepEqual(live.transactions,s.transactions.map(t=>({...t,date:p.newDate})));assert.deepEqual(live.balances,s.balances);assert((await correctTransferDate(p,true,d)).verified);assert.deepEqual(events,['backup','write','write']);
});

function sameMonthFixture(){
 const p=structuredClone(candidate);p.oldOrigin.date=p.oldDestination.date='2024-06-07';p.newDate='2024-06-05';p.sameMonthEvidence={receiptDate:'2024-06-05',statementDate:'2024-06-05'};
 const s=structuredClone(snapshot);s.transactions=[structuredClone(p.oldOrigin),structuredClone(p.oldDestination)];return {p,s};
}
test('plans same-month delay with agreeing destination receipt and origin statement',()=>{const {p,s}=sameMonthFixture();assert.equal(classifyTransferDate(p,s,{}).action,'correct')});
test('rejects conflicting same-month evidence, insufficient gaps and mixed evidence modes',()=>{
 for(const mutate of [p=>p.sameMonthEvidence.receiptDate='2024-06-04',p=>p.sameMonthEvidence.statementDate='2024-06-04',p=>p.sameMonthEvidence.extra=true,p=>p.newDate='2024-06-02',p=>p.newDate='2024-07-01',p=>p.newDate='2024-06-08',p=>p.newDate='2024-06-06',p=>p.postingDateEvidence={originStatementId:'other_statement_123',postingDate:p.oldOrigin.date}]){const {p,s}=sameMonthFixture();mutate(p);assert.throws(()=>classifyTransferDate(p,s,{}))}
 const {p,s}=sameMonthFixture();s.transactions.push({...p.oldOrigin,id:'competing',date:p.newDate});assert.throws(()=>classifyTransferDate(p,s,{}));
});
test('same-month correction preserves data and repeat is read-only',async()=>{
 const {p,s}=sameMonthFixture();let live=structuredClone(s),ledger={},events=[];const api={async sync(){},async shutdown(){},async updateTransaction(id,changes){events.push('write');Object.assign(live.transactions.find(t=>t.id===id),changes)}};
 const d={async connect(){return{api}},async snapshot(){return structuredClone(live)},async requireRun(){return structuredClone(ledger)},async readState(){return structuredClone(ledger)},async backup(){events.push('backup');return '/backup'},async json(){},async save(x){ledger=structuredClone(x)}};
 assert((await correctTransferDate(p,true,d)).verified);assert.deepEqual(live.transactions,s.transactions.map(t=>({...t,date:p.newDate})));assert.deepEqual(live.balances,s.balances);assert((await correctTransferDate(p,true,d)).verified);assert.deepEqual(events,['backup','write','write']);
});

test('ignores own, inherited and throwing unused budgets while retaining ctx receiver and late snapshot lookup',async()=>{
 for(const mode of ['own','inherited','getter']){
  const h=harness();let prototype=h.d;
  if(mode==='inherited'){prototype=Object.create(h.d);Object.defineProperty(prototype,'budgets',{value:{CLP:{syncId:'injected-inherited'}}})}
  const ctx=Object.create(prototype);let budgetReads=0;
  if(mode==='own')Object.defineProperty(ctx,'budgets',{value:{CLP:{syncId:'injected-own'}}});
  if(mode==='getter')Object.defineProperty(ctx,'budgets',{get(){budgetReads++;throw Error('unused budget getter')}});
  ctx.readState=async function(){assert.equal(this,ctx);h.events.push('readState');return h.d.readState.call(ctx)};
  ctx.connect=async function(syncId){assert.equal(this,ctx);h.events.push('connect:'+syncId);assert.equal(syncId,BUDGETS.CLP.syncId);const connection=await h.d.connect.call(ctx,syncId);Object.defineProperty(ctx,'snapshot',{configurable:true,get(){return async function(api){assert.equal(this,ctx);h.events.push('snapshot');return h.d.snapshot.call(ctx,api)}}});h.api.shutdown=async function(){h.events.push('shutdown')};return connection};
  assert.equal((await correctTransferDate(candidate,false,ctx)).action,'correct');
  assert.deepEqual(h.events,['readState','connect:'+BUDGETS.CLP.syncId,'snapshot','shutdown']);
  assert.deepEqual(h.ledger,{});assert.equal(budgetReads,0);
 }
});

test('lost acknowledgement after the destination write leaves both changes pending and retry refuses without more writes',async()=>{
 const h=harness(),artifacts=[],update=h.api.updateTransaction;let writes=0;
 h.api.updateTransaction=async function(id,changes){writes++;await update.call(this,id,changes);if(id==='d')throw Error('lost acknowledgement')};
 h.d.json=async path=>artifacts.push(path);
 await assert.rejects(correctTransferDate(candidate,true,h.d),{message:'lost acknowledgement'});
 assert.deepEqual(h.live.transactions.map(t=>t.date),[candidate.newDate,candidate.newDate]);
 assert.equal(h.ledger.transferDateCorrections.o.status,'pending');
 assert(h.events.indexOf('audit:pending')<h.events.indexOf('update:o'));
 assert.equal(writes,2);assert.equal(h.events.filter(event=>event==='backup').length,1);assert.equal(artifacts.some(path=>path.endsWith('/after.json')),false);
 const stateBytes=JSON.stringify({live:h.live,ledger:h.ledger}),events=h.events.length,artifactCount=artifacts.length;
 await assert.rejects(correctTransferDate(candidate,true,h.d),error=>error instanceof AssertionError&&error.code==='ERR_ASSERTION'&&error.actual==='pending'&&error.expected==='complete'&&error.operator==='strictEqual'&&error.generatedMessage===false&&error.message.startsWith('Pending correction requires investigation'));
 assert.equal(JSON.stringify({live:h.live,ledger:h.ledger}),stateBytes);assert.equal(writes,2);assert.equal(h.events.filter(event=>event==='backup').length,1);assert.equal(artifacts.length,artifactCount);
});

test('duplicate transaction IDs on second-connection readback stop before after artifact and completed audit',async()=>{
 const h=harness();h.live.transactions.push({...oldOrigin,id:'unrelated',amount:100,date:'2023-01-01'});
 const balances=structuredClone(h.live.balances);let connections=0;const connect=h.d.connect,snapshot=h.d.snapshot,artifacts=[];
 h.d.connect=async function(syncId){connections++;return connect.call(this,syncId)};
 h.d.snapshot=async function(api){const state=await snapshot.call(this,api);if(connections===2)state.transactions[2]={...state.transactions[0]};return state};
 h.d.json=async path=>artifacts.push(path);h.api.shutdown=async function(){h.events.push('shutdown')};
 await assert.rejects(correctTransferDate(candidate,true,h.d),error=>error instanceof AssertionError&&error.code==='ERR_ASSERTION'&&error.actual===2&&error.expected===3&&error.operator==='strictEqual'&&error.generatedMessage===true);
 assert.equal(h.ledger.transferDateCorrections.o.status,'pending');assert.deepEqual(h.live.balances,balances);
 assert.equal(artifacts.some(path=>path.endsWith('/after.json')),false);assert.deepEqual(h.events.filter(event=>event.startsWith('audit:')),['audit:pending']);assert.equal(h.events.at(-1),'shutdown');assert.equal(h.events.filter(event=>event==='backup').length,1);
});
