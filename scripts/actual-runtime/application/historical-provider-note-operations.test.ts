import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyHistoricalProviderNote,amendHistoricalProviderNote,type HistoricalProviderNotePorts} from './historical-provider-note-operations.ts';
import type {HistoricalProviderNoteCandidate,HistoricalProviderNoteSnapshot,HistoricalProviderNoteLedger} from '../domain/historical-provider-note-policy.ts';
function fixture(){
 const p:HistoricalProviderNoteCandidate={historicalProviderNote:true,currency:'CLP',oldTransaction:{id:'tx',account:'a',date:'2025-09-08',amount:-100,payee:'p',category:'c',notes:'Provider 10USD cost',cleared:false,imported_id:null},oldText:'10USD',newText:'USD 9,33',statementId:'statement_123',providerReceiptId:'receipt_123',evidence:'Synthetic operator matched statement and provider receipt.'};
 const before:HistoricalProviderNoteSnapshot={accounts:[{id:'a'}],categories:[{id:'c'}],payees:[{id:'p'}],transactions:[structuredClone(p.oldTransaction)],balances:{a:-100}};
 return {p,before};
}
function harness(){
 const {p,before}=fixture();let live=structuredClone(before),state:HistoricalProviderNoteLedger={},fault='';const events:string[]=[],artifacts:{path:string;value:unknown}[]=[];
 const api={async sync(){events.push('sync');},async shutdown(){events.push('shutdown');},async updateTransaction(id:string,patch:{notes:string}){events.push('update:'+id);live.transactions[0].notes=patch.notes;if(fault==='readback')live.balances={a:0};if(fault==='duplicate')live.transactions.push(structuredClone(live.transactions[0]));if(fault==='reorder')live.transactions.reverse();}};
 const d:HistoricalProviderNotePorts={async readState(){events.push('read');return structuredClone(state);},async requireRun(){events.push('lease');if(fault==='lease'&&events.includes('backup'))return {cashflows:{x:{counterpartId:'tx'}}};if(fault==='audit'&&events.includes('update:tx'))return {historicalProviderNotes:{tx:{candidate:p,backup:'concurrent',verifiedAt:'now'}}};return structuredClone(state);},async connect(){events.push('connect');return {api};},async snapshot(){events.push('snapshot');return structuredClone(live);},async backup(){events.push('backup');if(fault==='backup')throw Error('backup failed');if(fault==='drift')live.balances={a:0};return '/synthetic/provider';},async json(path,value){events.push('json:'+path);artifacts.push({path,value:structuredClone(value)});},async save(value){events.push('save');state=structuredClone(value);}};
 return {p,before,d,events,artifacts,get live(){return live;},get state(){return state;},set fault(value:string){fault=value;}};
}
test('preserves JS replacement-string semantics, not literal substitution',()=>{
 for(const replacement of ['$&','$$',"$`","$'",'USD 9,33']){const {p,before}=fixture();p.newText=replacement;const result=classifyHistoricalProviderNote(p,before,{});assert.deepEqual(result,{action:'amend-note',id:'tx',oldNotes:p.oldTransaction.notes,newNotes:p.oldTransaction.notes.replace(p.oldText,replacement)});}
});
test('guards, protected text and first errors preserve exact diagnostics without mutation',()=>{
 const cases:((p:HistoricalProviderNoteCandidate,s:HistoricalProviderNoteSnapshot,l:HistoricalProviderNoteLedger)=>void)[]=[p=>{p.extra=true;p.historicalProviderNote=false;},p=>{p.historicalProviderNote=false;},p=>{p.currency='BAD';},p=>{p.statementId='bad';},p=>{p.providerReceiptId=p.statementId;},p=>{p.evidence='short';},p=>{p.oldTransaction.notes='';},p=>{p.newText=p.oldText;},p=>{p.newText='#tag';},p=>{p.newText='source=x';},p=>{p.newText='refundOf=x';},p=>{p.newText='https://example.test';},p=>{p.newText='www.example.test';},p=>{p.newText='line\nline';},p=>{p.oldText='missing';},p=>{p.oldTransaction.notes='10USD 10USD';},p=>{p.oldTransaction.amount=0;},p=>{p.oldTransaction.date='2025-02-30';},p=>{p.oldTransaction.reconciled=true;},p=>{p.oldTransaction.imported_id='manual:x';},(_,s)=>{s.accounts[0].closed=true;},(_,s)=>{s.categories=[];},(_,s)=>{s.payees[0].transfer_acct='a';},(_,__,l)=>{l.records={x:{transactionId:'tx'}};},(_,__,l)=>{l.cashflows={x:{id:'tx'}};},(_,__,l)=>{l.cashflows={x:{counterpartId:'tx'}};},(_,s)=>{s.transactions=[];},(_,s)=>{s.transactions[0].notes='already changed';}];
 // Exact diagnostics captured before removing the legacy implementation.
 const expected = [
  {"name":"AssertionError","message":"Unexpected candidate fields\n+ actual - expected\n\n  [\n    'currency',\n    'evidence',\n+   'extra',\n    'historicalProviderNote',\n    'newText',\n    'oldText',\n    'oldTransaction',\n    'providerReceiptId',\n"},
  {"name":"AssertionError","message":"Historical note operation required\n\nfalse !== true\n"},
  {"name":"AssertionError","message":"Unsupported currency"},
  {"name":"AssertionError","message":"Invalid Drive evidence ID"},
  {"name":"AssertionError","message":"Distinct evidence required"},
  {"name":"AssertionError","message":"Evidence required"},
  {"name":"AssertionError","message":"Historical expense and note required"},
  {"name":"AssertionError","message":"Distinct nonempty text required"},
  {"name":"AssertionError","message":"Protected note content"},
  {"name":"AssertionError","message":"Protected note content"},
  {"name":"AssertionError","message":"Protected note content"},
  {"name":"AssertionError","message":"Protected note content"},
  {"name":"AssertionError","message":"Protected note content"},
  {"name":"AssertionError","message":"Protected note content"},
  {"name":"AssertionError","message":"Old text must occur exactly once\n\n1 !== 2\n"},
  {"name":"AssertionError","message":"Old text must occur exactly once\n\n3 !== 2\n"},
  {"name":"AssertionError","message":"Categorized historical expense required"},
  {"name":"AssertionError","message":"Invalid date"},
  {"name":"AssertionError","message":"Unsupported historical transaction"},
  {"name":"AssertionError","message":"Unsupported historical transaction"},
  {"name":"AssertionError","message":"Account unavailable"},
  {"name":"AssertionError","message":"Category unavailable"},
  {"name":"AssertionError","message":"Payee unavailable"},
  {"name":"AssertionError","message":"Transaction belongs to source ledger"},
  {"name":"AssertionError","message":"Transaction belongs to cashflow ledger"},
  {"name":"AssertionError","message":"Transaction belongs to cashflow ledger"},
  {"name":"AssertionError","message":"Transaction is not unique\n\n0 !== 1\n"},
  {"name":"AssertionError","message":"Transaction identity mismatch or unaudited previous write\n+ actual - expected\n... Skipped lines\n\n  {\n    account: 'a',\n    amount: -100,\n    category: 'c',\n    cleared: false,\n...\n    imported_id: null,\n+   notes: 'already changed',\n-   notes: 'Provider 10USD cost',\n    payee: 'p'\n  }\n"},
 ];
 assert.equal(cases.length,expected.length);
 for(const [i,change] of cases.entries()){const {p,before}=fixture(),l:HistoricalProviderNoteLedger={};change(p,before,l);const original=structuredClone({p,before,l});assert.throws(()=>classifyHistoricalProviderNote(p,before,l),expected[i]);assert.deepEqual({p,before,l},original);}
});
test('preview, write, full artifacts and audited retry preserve distinct lifecycle',async()=>{
 const h=harness();assert.deepEqual(await amendHistoricalProviderNote(h.p,false,h.d),{...classifyHistoricalProviderNote(h.p,h.before,{}),candidate:h.p});assert.deepEqual(h.events,['read','connect','snapshot','shutdown']);h.events.length=0;
 assert.deepEqual(await amendHistoricalProviderNote(h.p,true,h.d),{action:'amend-note',id:'tx',oldNotes:h.p.oldTransaction.notes,newNotes:'Provider USD 9,33 cost',verified:true,backup:'/synthetic/provider'});
 assert.deepEqual(h.events,['lease','connect','snapshot','backup','json:/synthetic/provider/historical-provider-note.json','sync','snapshot','lease','update:tx','sync','shutdown','connect','snapshot','json:/synthetic/provider/after.json','lease','save','shutdown']);
 assert.deepEqual(h.artifacts,[{path:'/synthetic/provider/historical-provider-note.json',value:{candidate:h.p}},{path:'/synthetic/provider/after.json',value:h.live}]);
 const audit=h.state.historicalProviderNotes!.tx;assert.deepEqual({...audit,verifiedAt:'TIME'},{candidate:h.p,backup:'/synthetic/provider',verifiedAt:'TIME'});assert(Number.isFinite(Date.parse(audit.verifiedAt)));
 h.events.length=0;assert.deepEqual(await amendHistoricalProviderNote(h.p,true,h.d),{action:'existing',id:'tx',oldNotes:h.p.oldTransaction.notes,newNotes:'Provider USD 9,33 cost',verified:true,backup:'/synthetic/provider'});assert.deepEqual(h.events,['lease','connect','snapshot','shutdown']);
 h.p.evidence+=' changed';assert.throws(()=>classifyHistoricalProviderNote(h.p,h.live,h.state),/Audit conflict/);
});
test('unaudited write cannot recover; failures never save audit',async()=>{
 const unaudited=harness();unaudited.live.transactions[0].notes='Provider USD 9,33 cost';await assert.rejects(amendHistoricalProviderNote(unaudited.p,true,unaudited.d),/Transaction identity mismatch or unaudited previous write/);assert.deepEqual(unaudited.events,['lease','connect','snapshot','shutdown']);assert.deepEqual(unaudited.state,{});
 for(const fault of ['backup','drift','lease','readback','duplicate','audit']){const h=harness();h.fault=fault;await assert.rejects(amendHistoricalProviderNote(h.p,true,h.d),fault==='backup'?/backup failed/:fault==='drift'?/Budget changed before note correction/:fault==='lease'?/Transaction belongs to cashflow ledger/:fault==='readback'?/Unrelated state or balances changed/:fault==='duplicate'?/Transaction count changed/:/Audit appeared concurrently/);assert.deepEqual(h.state,{});assert.equal(h.events.filter(x=>x==='update:tx').length,['readback','duplicate','audit'].includes(fault)?1:0);assert.equal(h.events.at(-1),'shutdown');}
});
test('readback permits order differences but compares every transaction field',async()=>{
 const h=harness();h.live.transactions.push({...h.p.oldTransaction,id:'other'});h.fault='reorder';await amendHistoricalProviderNote(h.p,true,h.d);assert.equal(h.state.historicalProviderNotes!.tx.backup,'/synthetic/provider');
});
