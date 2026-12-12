import test from 'node:test';
import assert from 'node:assert/strict';
import { amendTransactionNotes, classifyTransactionNotesAmendment } from './transaction-notes-operations.ts';
import type { NotesCandidate, NotesLedger, NotesSnapshot } from '../domain/transaction-notes-policy.ts';

const flags=['transactionNotesAmendment','transactionTagAmendment','transactionTagsPrefixAmendment','transactionNotesLineRepair'] as const;
function fixture(kind=0){
 const priorNotes='Coffee #Trip\nhttps://mail.google.com/mail/u/0/#all/abc';
 const p:NotesCandidate={currency:'CLP',transactionId:'tx',account:'acct',payeeId:'payee',date:'2026-11-02',amount:-100,category:'food',sourceId:'abc',sourceIds:['abc'],oldNotes:priorNotes,evidence:'confirmed',[flags[kind]]:true};
 if(kind===0)Object.assign(p,{oldText:'Coffee',newText:"Tea $& $` $'"});
 if(kind===1){p.tag='#New';}
 if(kind===3){p.priorNotes=priorNotes;p.oldNotes=priorNotes.replaceAll('\n','');}
 const state:NotesLedger={records:{abc:{transactionId:'tx',currency:'CLP',account:'acct',date:p.date,amount:-100,category:'food',status:'registered',sourceIds:['abc'],...(kind===3?{notesAmendments:[{operation:'add-tag',tag:'#Trip',newNotes:priorNotes,backup:'prior',verifiedAt:'prior'}]}:{})}}};
 const before:NotesSnapshot={accounts:[{id:'acct'}],categories:[{id:'food'}],payees:[{id:'payee'}],transactions:[{id:'tx',account:'acct',payee:'payee',date:p.date,amount:-100,category:'food',imported_id:'gmail:abc',notes:p.oldNotes}],balances:{acct:-100}};
 const events:string[]=[];let live=structuredClone(before),saved:NotesLedger|null=null;
 const api={async sync(){events.push('sync');},async shutdown(){events.push('shutdown');},async updateTransaction(id:string,patch:{notes:string}){events.push('update');assert.equal(id,'tx');assert.deepEqual(Object.keys(patch),['notes']);live.transactions[0].notes=patch.notes;}};
 const deps={async readState(){events.push('read');return structuredClone(state);},async requireRun(){events.push('lease');return structuredClone(state);},async connect(){events.push('connect');return {api};},async snapshot(){events.push('snapshot');return structuredClone(live);},async backup(){events.push('backup');return '/backup';},async json(path:string){events.push(path);},async save(s:NotesLedger){events.push('save');saved=s;}};
 return {p,state,before,events,deps,get live(){return live;},get saved(){return saved;}};
}
for(let kind=0;kind<4;kind++){
 test(`${flags[kind]} plan, apply and recovery retain exact notes-only sequencing`,async()=>{
  const r=fixture(kind),a=classifyTransactionNotesAmendment(r.p,r.before,r.state);
  const plan=await amendTransactionNotes(r.p,false,r.deps);assert.deepEqual(plan,{...a,candidate:r.p});
  assert.deepEqual(r.events,['read','connect','snapshot','shutdown']);r.events.length=0;
  const applied=await amendTransactionNotes(r.p,true,r.deps);
  assert.deepEqual(applied,{...a,verified:true,backup:'/backup'});
  assert.deepEqual(r.events,['lease','connect','snapshot','backup','/backup/notes-amendment.json','sync','snapshot','lease','update','sync','shutdown','connect','snapshot','lease','/backup/after.json','save','shutdown']);
  assert.deepEqual(r.live,{...r.before,transactions:[{...r.before.transactions[0],notes:a.newNotes}]});
  const history=r.saved!.records.abc.notesAmendments!,audit=history.at(-1)!;
  assert.deepEqual(Object.keys(audit).sort(),['oldNotes','newNotes','evidence','verifiedAt','backup','recovered',...(kind===1?['operation','tag']:kind===2?['operation']:kind===3?['operation','priorNotes']:[])].sort());
  assert.equal(audit.recovered,false);assert.equal(audit.backup,'/backup');assert.equal(audit.newNotes,a.newNotes);
  assert.equal(audit.operation,[undefined,'add-tag','prefix-tags','repair-note-lines'][kind]);assert.equal(typeof audit.verifiedAt,'string');
  assert.deepEqual({...r.saved!.records.abc,notesAmendments:undefined},{...r.state.records.abc,notesAmendments:undefined});
  Object.assign(r.state,r.saved);r.events.length=0;
  const recovered=await amendTransactionNotes(r.p,true,r.deps);assert.equal(recovered.action,'existing');
  assert.deepEqual(r.events,['lease','connect','snapshot','shutdown','connect','snapshot','lease','save','shutdown']);
  assert.equal(r.saved!.records.abc.notesAmendments!.length,history.length);
 });
 for(const other of flags.filter(f=>f!==flags[kind]))test(`${flags[kind]} rejects extra false ${other} before I/O`,async()=>{
  const r=fixture(kind);r.p[other]=false;const original=structuredClone(r.state);
  await assert.rejects(amendTransactionNotes(r.p,true,r.deps),{message:'Expected exactly one transaction notes amendment operation'});
  assert.deepEqual(r.events,[]);assert.deepEqual(r.state,original);assert.deepEqual(r.live,r.before);
 });
}
test('literal replacement and protected fragments preserve metadata',()=>{
 const r=fixture();assert.equal(classifyTransactionNotesAmendment(r.p,r.before,r.state).newNotes,"Tea $& $` $' #Trip\nhttps://mail.google.com/mail/u/0/#all/abc");
 for(const oldText of ['Trip','abc']){r.p.oldText=oldText;assert.throws(()=>classifyTransactionNotesAmendment(r.p,r.before,r.state),{message:'Replacement overlaps protected metadata'});}
});
for(const kind of [1,2])test(`no-op ${flags[kind]} never backs up, mutates or audits`,async()=>{
 const r=fixture(kind);r.p.oldNotes='#Trip\nCoffee\nhttps://mail.google.com/mail/u/0/#all/abc';r.live.transactions[0].notes=r.p.oldNotes;if(kind===1)r.p.tag='#trip';
 const a=await amendTransactionNotes(r.p,true,r.deps);assert.equal(a.action,'existing');assert.equal(a.newNotes,r.p.oldNotes);
 assert.deepEqual(r.events,['lease','connect','snapshot','shutdown','connect','snapshot','lease','shutdown']);assert.equal(r.saved,null);
});
test('repair exception requires the exact prior verified add-tag audit',async()=>{
 const r=fixture(3);delete r.state.records.abc.notesAmendments;
 await assert.rejects(amendTransactionNotes(r.p,true,r.deps),{message:'Repair needs matching previously verified add-tag audit'});
 assert.deepEqual(r.events,['lease','connect','snapshot','shutdown']);assert.deepEqual(r.live,r.before);assert.equal(r.saved,null);
});
for(const stage of ['backup','update','readback'])test(`${stage} failure never saves success and shuts down`,async()=>{
 const r=fixture(),original=r.deps.snapshot;let snapshots=0;
 if(stage==='backup')r.deps.backup=async()=>{throw Error('backup failed');};
 if(stage==='update')r.deps.connect=async()=>({api:{async sync(){},async shutdown(){r.events.push('shutdown');},async updateTransaction(){throw Error('update failed');}}});
 if(stage==='readback')r.deps.snapshot=async()=>{const s=await original();if(++snapshots===3)s.balances={acct:0};return s;};
 await assert.rejects(amendTransactionNotes(r.p,true,r.deps));assert.equal(r.saved,null);assert.equal(r.events.at(-1),'shutdown');
});


test('prefix amendment rejects Unicode duplicates and glued tags before I/O', async () => {
 for (const [notes, message] of [
  ['Receipt #𐐀\n#𐐨', 'Duplicate tag occurrences require review\n\n1 !== 2\n'],
  ['Receipt #Cafe\u0301#Other', 'Ambiguous glued hashtag tokens require review'],
 ]) {
  for (const commit of [false, true]) {
   const r = fixture(2);
   r.p.oldNotes = notes + '\nhttps://mail.google.com/mail/u/0/#all/abc';
   r.live.transactions[0].notes = r.p.oldNotes;
   const ledger = JSON.stringify(r.state), budget = JSON.stringify(r.live);
   await assert.rejects(amendTransactionNotes(r.p, commit, r.deps), {
    name:'AssertionError', code:'ERR_ASSERTION', message,
   });
   assert.deepEqual(r.events, []);
   assert.equal(JSON.stringify(r.state), ledger);
   assert.equal(JSON.stringify(r.live), budget);
   assert.equal(r.saved, null);
  }
 }
});
