import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyForeignReference,repairForeignReference} from './foreign-reference-operations.ts';
import type {ForeignReferenceCandidate,ForeignReferenceSnapshot,ForeignReferenceLedger} from '../domain/foreign-reference-policy.ts';
import type {ForeignReferencePorts} from './foreign-reference-operations.ts';
function fixture(): {p:ForeignReferenceCandidate;s:ForeignReferenceSnapshot;l:ForeignReferenceLedger} {
 const url='https://mail.google.com/mail/u/0/#all/bbbb';
 const target={id:'tip',account:'a',date:'2026-02-20',amount:-15000,payee:'tip-payee',category:'food',imported_id:'gmail:aaaa',notes:`Tip. Pedido ${url}\nhttps://mail.google.com/mail/u/0/#all/aaaa`,is_parent:false,is_child:false,transfer_id:null,subtransactions:[]};
 const owner={id:'meal',account:'a',date:'2026-02-20',amount:-1389000,imported_id:'gmail:cccc',notes:`Food\n${url}\nhttps://mail.google.com/mail/u/0/#all/cccc`};
 const own={transactionId:'tip',currency:'CLP',account:'a',date:'2026-02-20',amount:-15000,sourceIds:['aaaa'],status:'registered',verifiedAt:'yes'};
 const other={transactionId:'meal',currency:'CLP',account:'a',date:'2026-02-20',amount:-1389000,sourceIds:['cccc','bbbb'],status:'registered',verifiedAt:'yes'};
 const p={foreignReferenceRemoval:true,currency:'CLP',target,owner,ownRecord:own,ownerRecord:other,foreignId:'bbbb',oldText:` Pedido ${url}`,newText:' Pedido asociado al cargo principal.',evidence:'Two distinct card charges; the receipt belongs to the food charge.'};
 return {p,s:{accounts:[{id:'a'}],transactions:[target,owner],balances:{a:-1404000},categories:[{id:'food'}]},l:{records:{aaaa:own,bbbb:other,cccc:other},history:['preserve']}};
}
function harness(failure='') {
 const {p,s,l}=fixture();let live=structuredClone(s),ledger=structuredClone(l),snapshots=0,runs=0;
 const events:unknown[]=[];
 const api:Awaited<ReturnType<ForeignReferencePorts['connect']>>['api']={
  async sync(){events.push('sync')},async shutdown(){events.push('shutdown')},
  async updateTransaction(id,patch){events.push(['write',id,patch]);if(failure==='write')throw Error('write failed');Object.assign(live.transactions.find(t=>t.id===id)!,patch)}
 };
 const d:ForeignReferencePorts={
  async connect(id){events.push(['connect',id]);return {api}},
  async snapshot(){snapshots++;const v=structuredClone(live);if(failure==='before'&&snapshots===2)v.balances={a:1};if(failure==='after'&&snapshots===3)v.categories=[{id:'drift'}];return v},
  async requireRun(){runs++;const v=structuredClone(ledger);if(failure==='ownership'&&runs===3)v.records.aaaa={...v.records.aaaa,transactionId:'wrong'};return v},
  async readState(){return structuredClone(ledger)},
  async backup(){events.push('backup');if(failure==='backup')throw Error('backup failed');return '/synthetic/backup'},
  async json(path,value){events.push(['json',path,structuredClone(value)])},
  async save(value){events.push('save');ledger=structuredClone(value)}
 };
 return {p,d,events,get live(){return live},get ledger(){return ledger}};
}
test('plan preserves provenance, financial graph, ledger and write counters',async()=>{
 const h=harness(),{p,s,l}=fixture();
 const result={action:'repair',id:'tip',newNotes:p.target.notes.replace(p.oldText,p.newText)};
 assert.deepEqual(classifyForeignReference(p,s,l),result);
 assert.deepEqual(await repairForeignReference(h.p,false,h.d),{...result,candidate:p});
 assert.deepEqual(h.live,s);assert.deepEqual(h.ledger,l);assert.deepEqual(h.events.filter(e=>typeof e==='string'),['shutdown']);
});
test('notes-only write, independent readback, full audit/history and idempotent retry',async()=>{
 const h=harness(),{p,s,l}=fixture();
 const newNotes=p.target.notes.replace(p.oldText,p.newText);
 assert.deepEqual(await repairForeignReference(h.p,true,h.d),{action:'repair',id:'tip',newNotes,verified:true,backup:'/synthetic/backup'});
 const expected=structuredClone(s);expected.transactions[0].notes=newNotes;assert.deepEqual(h.live,expected);
 const audit=h.ledger.foreignReferenceRepairs!.tip;assert(!Number.isNaN(Date.parse(audit.verifiedAt)));
 assert.deepEqual(h.ledger,{...l,foreignReferenceRepairs:{tip:{candidate:p,backup:'/synthetic/backup',verifiedAt:audit.verifiedAt}}});
 assert.deepEqual(h.events.filter(e=>typeof e==='string'),['backup','sync','sync','shutdown','save','shutdown']);
 assert.deepEqual(h.events.filter(e=>Array.isArray(e)&&e[0]==='write'),[['write','tip',{notes:newNotes}]]);
 assert.deepEqual(h.events.filter(e=>Array.isArray(e)&&e[0]==='json'),[['json','/synthetic/backup/foreign-reference-repair.json',{candidate:p}],['json','/synthetic/backup/after.json',expected]]);
 const stored=structuredClone(h.ledger);
 assert.deepEqual(await repairForeignReference(h.p,true,h.d),{action:'existing',id:'tip',newNotes,verified:true,backup:'/synthetic/backup'});
 assert.deepEqual(h.ledger,stored);assert.equal(h.events.filter(e=>Array.isArray(e)&&e[0]==='write').length,1);
});
const invalid: [string,(p:ForeignReferenceCandidate,s:ForeignReferenceSnapshot,l:ForeignReferenceLedger)=>void,RegExp?][]=[
 ['extra field',p=>{p.extra=true}],['flag',p=>{p.foreignReferenceRemoval=false}],['foreign id',p=>{p.foreignId='AAAA'}],
 ['evidence',p=>{p.evidence='short'}],['newline',p=>{p.newText+='\n'}],['replacement link',p=>{p.newText='https://evil.test/'}],
 ['replacement tag',p=>{p.newText='#tag'}],['replacement source',p=>{p.newText='source = other'}],['replacement refund',p=>{p.newText='refundOf=other'}],
 ['old text',p=>{p.oldText='not a link'}],['split',p=>{p.target.is_child=true}],['closed account',(_p,s)=>{s.accounts[0].closed=true}],
 ['ledger identity',p=>{p.ownRecord.amount--},/Ledger identity mismatch amount/],
 ['target ownership',(_p,_s,l)=>{l.records.aaaa={...l.records.aaaa,transactionId:'wrong'}},/Target source ownership mismatch/],
 ['owner ownership',(_p,_s,l)=>{l.records.bbbb={...l.records.bbbb,transactionId:'wrong'}},/Owner source ownership mismatch/],
 ['unlisted target',(_p,_s,l)=>{l.records.extra={...l.records.aaaa}},/Unlisted target source/],
 ['unlisted owner',(_p,_s,l)=>{l.records.extra={...l.records.bbbb}},/Unlisted owner source/],
 ['owner snapshot',(_p,s)=>{s.transactions[1]={...s.transactions[1],amount:1}},/Owner mismatch/],
 ['target snapshot',(_p,s)=>{s.transactions[0]={...s.transactions[0],amount:1}},/Target mismatch or previous write interrupted/],
 ['duplicate target',(_p,s)=>{s.transactions.push(structuredClone(s.transactions[0]))}],
 ['unaudited write',(p,s)=>{s.transactions[0]={...s.transactions[0],notes:p.target.notes.replace(p.oldText,p.newText)}},/previous write interrupted/]
];
for(const [name,change,message] of invalid)test(`rejects ${name} without mutation`,()=>{
 const {p,s,l}=fixture();change(p,s,l);const before=structuredClone({p,s,l});
 if(message)assert.throws(()=>classifyForeignReference(p,s,l),message);else assert.throws(()=>classifyForeignReference(p,s,l));
 assert.deepEqual({p,s,l},before);
});
for(const [failure,message] of [['backup','backup failed'],['before','Budget changed'],['write','write failed'],['after','Unrelated state changed'],['ownership','Expected values to be strictly deep-equal']])test(`${failure}: fails closed, shuts down, preserves ledger`,async()=>{
 const h=harness(failure),{s,l}=fixture();await assert.rejects(repairForeignReference(h.p,true,h.d),new RegExp(message));
 assert.deepEqual(h.ledger,l);assert.equal(h.events.at(-1),'shutdown');assert(!h.events.includes('save'));
 const writes=h.events.filter(e=>Array.isArray(e)&&e[0]==='write');assert.equal(writes.length,['backup','before'].includes(failure)?0:1);
 if(['backup','before','write'].includes(failure))assert.deepEqual(h.live,s);
});
