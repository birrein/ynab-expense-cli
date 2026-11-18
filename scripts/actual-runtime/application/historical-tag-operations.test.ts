import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyHistoricalTag, amendHistoricalTag, type HistoricalTagPorts } from './historical-tag-operations.ts';
import type { HistoricalTagCandidate, HistoricalTagSnapshot, HistoricalTagLedger } from '../domain/historical-tag-policy.ts';

function fixture() {
 const p: HistoricalTagCandidate={transactionHistoricalTagAmendment:true,currency:'CLP',transactionId:'tx',account:'a',payeeId:'p',date:'2025-12-19',amount:-100,category:'c',importedId:null,oldNotes:'Cost $& $` $\' $$\nhttps://example.test/#Trip\nsource=#Trip\n#Other',tag:'#Trip',evidence:'Synthetic operator request'};
 const before: HistoricalTagSnapshot={accounts:[{id:'a'}],categories:[{id:'c'}],payees:[{id:'p'}],transactions:[{id:'tx',account:'a',payee:'p',date:p.date,amount:-100,category:'c',imported_id:null,notes:p.oldNotes}],balances:{a:-100}};
 return {p,before};
}
function harness() {
 const {p,before}=fixture();let live=structuredClone(before),state: HistoricalTagLedger={records:{}};
 const events: string[]=[],artifacts: {path:string;value:unknown}[]=[];
 let fault='';
 const api={async sync(){events.push('sync');},async shutdown(){events.push('shutdown');},async updateTransaction(id:string,patch:{notes:string}){events.push('update:'+id);live.transactions[0].notes=patch.notes;if(fault==='readback')live.balances={a:0};}};
 const d: HistoricalTagPorts={async readState(){events.push('read');return structuredClone(state);},async requireRun(){events.push('lease');if(fault==='lease'&&events.includes('backup'))return {records:{x:{transactionId:'tx'}}};return structuredClone(state);},async connect(){events.push('connect');return {api};},async snapshot(){events.push('snapshot');return structuredClone(live);},async backup(){events.push('backup');if(fault==='backup')throw Error('backup failed');if(fault==='drift')live.balances={a:0};return '/synthetic/tag';},async json(path,value){events.push('json:'+path);artifacts.push({path,value:structuredClone(value)});},async save(value){events.push('save');state=structuredClone(value);}};
 return {p,before,d,events,artifacts,get live(){return live;},get state(){return state;},set fault(value:string){fault=value;}};
}
test('literal prefix preserves protected provenance and replacement metacharacters',()=>{
 const {p,before}=fixture();const result=classifyHistoricalTag(p,before,{});
 assert.deepEqual(result,{action:'add-historical-tag',id:'tx',oldNotes:p.oldNotes,newNotes:'#Trip\n'+p.oldNotes,tag:'#Trip'});
 for(const notes of ['#tRiP\noriginal','original #Trip']){p.oldNotes=notes;before.transactions[0].notes=notes;assert.equal(classifyHistoricalTag(p,before,{}).action,'existing');}
});
test('validation order, identity and helper failures preserve exact diagnostics without mutations',()=>{
 const cases: ((p:HistoricalTagCandidate,s:HistoricalTagSnapshot,l:HistoricalTagLedger)=>void)[]=[
 p=>{p.transactionHistoricalTagAmendment=false;p.extra=true;},p=>{p.extra=true;p.currency='BAD';},p=>{p.currency='BAD';},p=>{p.oldNotes='';},p=>{p.date='2025-02-30';},p=>{p.amount=0;},p=>{p.importedId='gmail:x';},p=>{p.tag='#1';},p=>{p.oldNotes='#Trip #trip';},p=>{p.oldNotes='#Trip#Other';},(_,s)=>{s.transactions.push(structuredClone(s.transactions[0]));},(_,s)=>{s.transactions[0].is_child=true;},(_,s)=>{s.transactions[0].amount=-1;},(_,s)=>{s.accounts[0].closed=true;},(_,s)=>{s.categories[0].hidden=true;},(_,s)=>{s.payees[0].transfer_acct='a';},(_,__,l)=>{l.records={x:{transactionId:'tx'}};},(_,s)=>{s.transactions[0].notes='changed';}
 ];
 // Exact diagnostics captured before removing the legacy implementation.
 const expected = [
  {"name":"AssertionError","message":"Historical tag operation required\n\nfalse !== true\n"},
  {"name":"AssertionError","message":"Unexpected field extra"},
  {"name":"AssertionError","message":"Only CLP/USD supported"},
  {"name":"AssertionError","message":"Missing oldNotes"},
  {"name":"AssertionError","message":"Invalid date"},
  {"name":"AssertionError","message":"Expected expense amount"},
  {"name":"AssertionError","message":"Invalid historical imported ID"},
  {"name":"AssertionError","message":"Invalid tag"},
  {"name":"AssertionError","message":"Duplicate tag"},
  {"name":"AssertionError","message":"Ambiguous glued hashtag tokens require review"},
  {"name":"AssertionError","message":"Historical transaction not unique\n\n2 !== 1\n"},
  {"name":"AssertionError","message":"Expected simple non-transfer expense"},
  {"name":"AssertionError","message":"Identity mismatch amount\n\n-1 !== -100\n"},
  {"name":"AssertionError","message":"Account unavailable"},
  {"name":"AssertionError","message":"Category unavailable"},
  {"name":"AssertionError","message":"Payee unavailable"},
  {"name":"AssertionError","message":"Transaction belongs to source ledger"},
  {"name":"AssertionError","message":"Notes changed since preview"},
 ];
 assert.equal(cases.length,expected.length);
 for(const [i,change] of cases.entries()){const {p,before}=fixture(),l:HistoricalTagLedger={};change(p,before,l);const original=structuredClone({p,before,l});assert.throws(()=>classifyHistoricalTag(p,before,l),expected[i]);assert.deepEqual({p,before,l},original);}
});
test('preview is read-only and commit preserves ordering, artifacts and recovered audit',async()=>{
 const h=harness();assert.deepEqual(await amendHistoricalTag(h.p,false,h.d),{...classifyHistoricalTag(h.p,h.before,{}),candidate:h.p});assert.deepEqual(h.events,['read','connect','snapshot','shutdown']);h.events.length=0;
 const result=await amendHistoricalTag(h.p,true,h.d);assert.deepEqual(result,{...classifyHistoricalTag(h.p,h.before,{}),verified:true,backup:'/synthetic/tag'});
 assert.deepEqual(h.events,['lease','connect','snapshot','backup','json:/synthetic/tag/historical-tag-amendment.json','sync','snapshot','lease','update:tx','sync','shutdown','connect','snapshot','lease','json:/synthetic/tag/after.json','save','shutdown']);
 assert.deepEqual(h.artifacts,[{path:'/synthetic/tag/historical-tag-amendment.json',value:{candidate:h.p,newNotes:'#Trip\n'+h.p.oldNotes}},{path:'/synthetic/tag/after.json',value:h.live}]);
 const audit=h.state.historicalTagAmendments!.tx[0];assert.deepEqual({...audit,verifiedAt:'TIME'},{oldNotes:h.p.oldNotes,newNotes:'#Trip\n'+h.p.oldNotes,tag:'#Trip',evidence:h.p.evidence,verifiedAt:'TIME',backup:'/synthetic/tag',recovered:false});assert(Number.isFinite(Date.parse(audit.verifiedAt)));
 h.events.length=0;await amendHistoricalTag(h.p,true,h.d);assert.deepEqual(h.events,['lease','connect','snapshot','shutdown','connect','snapshot','lease','save','shutdown']);assert.equal(h.state.historicalTagAmendments!.tx.length,1);
 const recovery=harness();recovery.live.transactions[0].notes='#Trip\n'+recovery.p.oldNotes;await amendHistoricalTag(recovery.p,true,recovery.d);assert.equal(recovery.state.historicalTagAmendments!.tx[0].recovered,true);assert.equal(recovery.state.historicalTagAmendments!.tx[0].backup,null);
});
test('backup, fresh lease, drift and complete readback failures cannot audit',async()=>{
 for(const fault of ['backup','lease','drift','readback']){const h=harness();h.fault=fault;await assert.rejects(amendHistoricalTag(h.p,true,h.d),fault==='backup'?/backup failed/:fault==='lease'?/Transaction belongs to source ledger/:fault==='drift'?/Budget changed before historical amendment/:/Unrelated budget changed/);assert.deepEqual(h.state,{records:{}});assert.equal(h.events.filter(x=>x==='update:tx').length,fault==='readback'?1:0);assert.equal(h.events.at(-1),'shutdown');}
});
