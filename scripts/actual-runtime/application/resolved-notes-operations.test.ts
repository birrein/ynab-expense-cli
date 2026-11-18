import test from 'node:test';
import assert from 'node:assert/strict';
import { amendResolvedNotes, classifyResolvedNotes, type ResolvedNotePorts } from './resolved-notes-operations.ts';
import type { ResolvedNoteCandidate, ResolvedNoteSnapshot, ResolvedNoteLedger } from '../domain/resolved-notes-policy.ts';

const BUDGETS = { CLP: { syncId: 'clp' }, USD: { syncId: 'usd' } };
function fixture(split = false) {
 const sourceIds = ['abc123', 'def456'];
 const p: ResolvedNoteCandidate = {transactionResolvedNotesAmendment:true,currency:'CLP',transactionId:'tx',account:'acct',payeeId:'payee',date:'2026-10-29',amount:-4440000,category:split?null:'food',sourceId:sourceIds[0],sourceIds,oldNotes:'Detalle pendiente.\nhttps://mail.google.com/mail/u/0/#all/abc123',oldText:'Detalle pendiente.',newText:'Detalle confirmado.',evidence:'Verified receipt',expectedChildren:split?[{id:'a',amount:-3402000,category:'food'},{id:'b',amount:-1038000,category:'personal'}]:[]};
 const before: ResolvedNoteSnapshot = {accounts:[{id:'acct'}],categories:[{id:'food'},{id:'personal'}],payees:[{id:'payee'}],transactions:[{id:'tx',account:p.account,payee:p.payeeId,date:p.date,amount:p.amount,category:p.category,imported_id:'gmail:abc123',notes:p.oldNotes,is_parent:split,is_child:false,transfer_id:null,subtransactions:structuredClone(p.expectedChildren)}],balances:{acct:-4440000}};
 const record = {transactionId:'tx',currency:'CLP',account:'acct',date:p.date,amount:p.amount,category:p.category,sourceIds,status:'registered',verifiedAt:'date'};
 const state: ResolvedNoteLedger = {records:{abc123:structuredClone(record),def456:structuredClone(record)},activeRun:{id:'run'}};
 return {p,before,state};
}
function harness(split = false) {
 const f=fixture(split), live=structuredClone(f.before), events:string[]=[], json:Array<[string,unknown]>=[];
 let saved:ResolvedNoteLedger|undefined, connections=0;
 const api: Awaited<ReturnType<ResolvedNotePorts['connect']>>['api'] = {
  async sync(){events.push('sync')}, async shutdown(){events.push('shutdown')},
  async updateTransaction(id,patch){events.push('write');assert.equal(id,'tx');assert.deepEqual(Object.keys(patch),['notes']);live.transactions[0].notes=patch.notes},
 };
 const d:ResolvedNotePorts = {BUDGETS,async connect(id){events.push('connect:'+id);connections++;return {api}},async snapshot(){events.push('snapshot');return structuredClone(live)},async requireRun(){events.push('lease');return structuredClone(f.state)},async readState(){events.push('state');return structuredClone(f.state)},async backup(_api,currency,before){events.push('backup');assert.equal(currency,f.p.currency);assert.deepEqual(before,f.before);return '/synthetic/backup'},async json(path,value){events.push('json:'+path.split('/').at(-1));json.push([path,structuredClone(value)])},async save(s){events.push('save');saved=structuredClone(s)}};
 return {...f,live,events,json,d,get saved(){return saved},get connections(){return connections}};
}
const classify = (f:ReturnType<typeof fixture>) => classifyResolvedNotes(f.p,f.before,f.state,BUDGETS);
test('legacy accepted simple and split fixtures preserve independent source provenance and exact preview',async()=>{
 for(const split of [false,true]){const h=harness(split), action=classify(h);assert.deepEqual(action,{action:'amend-resolved-notes',id:'tx',oldNotes:h.p.oldNotes,newNotes:h.p.oldNotes.replace(h.p.oldText,h.p.newText)});assert.deepEqual(await amendResolvedNotes(h.p,false,h.d),{...action,candidate:h.p});assert.deepEqual(h.events,['state','connect:clp','snapshot','shutdown']);assert.deepEqual(h.live,h.before);assert.equal(h.saved,undefined);assert.deepEqual(h.json,[])}
});
test('commit preserves complete graph, writes parent or simple notes only, and saves both source audits',async()=>{
 for(const split of [false,true]){const h=harness(split), action=classify(h);const r=await amendResolvedNotes(h.p,true,h.d);assert.deepEqual(r,{...action,verified:true,backup:'/synthetic/backup'});assert.deepEqual(h.events,['lease','connect:clp','snapshot','backup','json:resolved-notes-amendment.json','sync','snapshot','lease','write','sync','shutdown','connect:clp','snapshot','lease','json:after.json','save','shutdown']);assert.deepEqual(h.live,{...h.before,transactions:[{...h.before.transactions[0],notes:action.newNotes}]});assert.deepEqual(h.json,[['/synthetic/backup/resolved-notes-amendment.json',{candidate:h.p,newNotes:action.newNotes}],['/synthetic/backup/after.json',h.live]]);for(const id of h.p.sourceIds){const audits=h.saved!.records![id].notesAmendments!;assert.equal(audits.length,1);const a=audits[0];assert.equal(new Date(a.verifiedAt).toISOString(),a.verifiedAt);assert.deepEqual(a,{oldNotes:h.p.oldNotes,newNotes:action.newNotes,evidence:h.p.evidence,verifiedAt:a.verifiedAt,backup:'/synthetic/backup',recovered:false,operation:'resolved-notes'})}}
});
test('existing notes reconnect and always save, recovering or deduplicating independently per source',async()=>{
 for(const audited of [0,1,2]){const h=harness(true), action=classify(h);h.live.transactions[0].notes=action.newNotes;const audit={oldNotes:h.p.oldNotes,newNotes:action.newNotes,evidence:'original',verifiedAt:'prior',backup:'/old',recovered:false,operation:'resolved-notes'};for(const id of h.p.sourceIds.slice(0,audited))h.state.records![id].notesAmendments=[structuredClone(audit)];const r=await amendResolvedNotes(h.p,true,h.d);assert.deepEqual(r,{...action,action:'existing',verified:true,backup:null});assert.deepEqual(h.events,['lease','connect:clp','snapshot','shutdown','connect:clp','snapshot','lease','save','shutdown']);for(const [i,id] of h.p.sourceIds.entries()){assert.equal(h.saved!.records![id].notesAmendments!.length,1);if(i<audited)assert.deepEqual(h.saved!.records![id].notesAmendments,[audit]);else assert.equal(h.saved!.records![id].notesAmendments![0].recovered,true)}assert.deepEqual(h.json,[])}
});
test('budget own-key guard precedes lease/connect, other malformed shape follows snapshot',async()=>{
 for(const currency of ['EUR','toString']){const h=harness();h.p.currency=currency;await assert.rejects(amendResolvedNotes(h.p,true,h.d),{message:'Only CLP/USD supported'});assert.deepEqual(h.events,[]);assert.deepEqual(h.live,h.before);assert.equal(h.saved,undefined)}
 const h=harness();h.p.transactionResolvedNotesAmendment=false;await assert.rejects(amendResolvedNotes(h.p,true,h.d),{message:'Resolved note operation required\n\nfalse !== true\n'});assert.deepEqual(h.events,['lease','connect:clp','snapshot','shutdown']);assert.deepEqual(h.live,h.before);assert.equal(h.saved,undefined);
});
test('USD uses supplied budget, not a hard-coded connection',async()=>{const h=harness();h.p.currency='USD';for(const r of Object.values(h.state.records!))r.currency='USD';await amendResolvedNotes(h.p,false,h.d);assert.deepEqual(h.events,['state','connect:usd','snapshot','shutdown'])});
const rejects:Array<[string,(f:ReturnType<typeof fixture>)=>void,string]> = [
 ['unknown field',f=>{f.p.extra=true},'Unexpected field extra'],
 ['date',f=>{f.p.date='2026-02-30'},'Invalid date'],
 ['source ledger',f=>{delete f.state.records!.def456},'Ledger source mismatch'],
 ['unverified',f=>{f.state.records!.abc123.verifiedAt=''},'Ledger source was not verified'],
 ['protected replacement',f=>{f.p.newText='#tag'},'Replacement cannot touch links or tags'],
 ['unexpected source',f=>{f.p.oldNotes+='\nhttps://mail.google.com/mail/u/0/#all/ff00'},'Unexpected source in notes'],
 ['source conflict',f=>{f.before.transactions.push({...f.before.transactions[0],id:'other',imported_id:'gmail:def456'})},'Source belongs to another transaction'],
 ['child',f=>{f.before.transactions[0].parent_id='parent'},'Child and transfer forbidden'],
 ['hidden category',f=>{f.before.categories[0].hidden=true},'Category unavailable'],
];
for(const [name,mutate,message] of rejects)test('rejects '+name+' without side effects',async()=>{const h=harness();mutate(h);const before=structuredClone(h.live),state=structuredClone(h.state);h.d.snapshot=async()=>{h.events.push('snapshot');return structuredClone(h.before)};await assert.rejects(amendResolvedNotes(h.p,true,h.d),(e:Error)=>{assert(e.message.startsWith(message));return true});assert.deepEqual(h.events,['lease','connect:clp','snapshot','shutdown']);assert.deepEqual(h.live,before);assert.deepEqual(h.state,state);assert.equal(h.saved,undefined);assert.deepEqual(h.json,[])});
test('canonical keys preserve array ordering and split sum/category guards',()=>{
 const f=fixture(true);f.before.transactions[0].subtransactions=f.p.expectedChildren.map(z=>({category:z.category,amount:z.amount,id:z.id}));assert.equal(classify(f).action,'amend-resolved-notes');f.before.transactions[0].subtransactions.reverse();assert.throws(()=>classify(f),/Split children mismatch/);
 const sum=fixture(true);sum.p.expectedChildren[0].amount--;sum.before.transactions[0].subtransactions=structuredClone(sum.p.expectedChildren);assert.throws(()=>classify(sum),/Split sum mismatch/);
 const cat=fixture(true);cat.before.categories[0].hidden=true;assert.throws(()=>classify(cat),/Split child category unavailable/);
});
test('readback protects balances, sibling/peer notes, unrelated fields and array order, including retries',async()=>{
 for(const existing of [false,true])for(const drift of ['balances','sibling','peer','array','account']){
  const h=harness(true),action=classify(h);
  h.before.transactions.push({...h.before.transactions[0],id:'unrelated',imported_id:'other',notes:'keep'});
  h.before.accounts.push({id:'second'});h.live.transactions=structuredClone(h.before.transactions);h.live.accounts=structuredClone(h.before.accounts);
  if(existing)h.live.transactions[0].notes=action.newNotes;
  const snapshot=h.d.snapshot;let n=0;h.d.snapshot=async api=>{const s=await snapshot(api);if(++n===(existing?2:3)){if(drift==='balances')s.balances={acct:0};if(drift==='sibling')s.transactions[0].subtransactions![0].notes='changed';if(drift==='peer')s.transactions[1].notes='changed';if(drift==='array')s.accounts.reverse();if(drift==='account')s.accounts[1].closed=true}return s};
  await assert.rejects(amendResolvedNotes(h.p,true,h.d),drift==='sibling'?/Split children mismatch/:/Unrelated data changed/);
  assert.equal(h.saved,undefined);assert.equal(h.events.at(-1),'shutdown');assert.equal(h.events.filter(e=>e==='connect:clp').length,2);assert.equal(h.events.includes('save'),false);assert.equal(h.events.filter(e=>e==='write').length,existing?0:1);assert.equal(h.json.some(([path])=>path.endsWith('/after.json')),false);assert.deepEqual(h.state,fixture(true).state);
 }
});
test('failures retain shutdown, mutation boundaries, and no saved audit',async()=>{
 for(const stage of ['backup','prewrite drift','lease','write','sync','readback','graph','readback lease','save']){
  const h=harness(), oldSnapshot=h.d.snapshot, oldLease=h.d.requireRun, oldSave=h.d.save;let snapshots=0,leases=0,syncs=0;
  h.d.snapshot=async api=>{const s=await oldSnapshot(api);snapshots++;if(stage==='prewrite drift'&&snapshots===2)s.balances={acct:1};if(stage==='readback'&&snapshots===3)s.transactions[0].notes=h.p.oldNotes;if(stage==='graph'&&snapshots===3)s.extra=true;return s};
  h.d.requireRun=async()=>{leases++;if((stage==='lease'&&leases===2)||(stage==='readback lease'&&leases===3))throw Error(stage);return oldLease()};
  h.d.backup=async()=>{h.events.push('backup');if(stage==='backup')throw Error(stage);return '/synthetic/backup'};
  const {api}=await h.d.connect('clp');h.events.length=0;
  const update=api.updateTransaction;api.updateTransaction=async(id,patch)=>{if(stage==='write'){h.events.push('write');throw Error(stage)}await update(id,patch)};
  api.sync=async()=>{h.events.push('sync');if(stage==='sync'&&++syncs===2)throw Error(stage)};
  h.d.save=async s=>{if(stage==='save'){h.events.push('save');throw Error(stage)}await oldSave(s)};
  await assert.rejects(amendResolvedNotes(h.p,true,h.d));assert.equal(h.events.at(-1),'shutdown');assert.equal(h.saved,undefined);assert.deepEqual(h.state,fixture().state);
  assert.equal(h.events.filter(e=>e==='connect:clp').length,['readback','graph','readback lease','save'].includes(stage)?2:1);
  if(['backup','prewrite drift','lease','write'].includes(stage))assert.deepEqual(h.live,h.before);else assert.equal(h.live.transactions[0].notes,h.p.oldNotes.replace(h.p.oldText,h.p.newText));
 }
});

test('literal recovered notes preserve absent-link ledger source and save deduplicated audit', async () => {
 const h = harness();
 h.p.newText = 'Tea $&';
 const newNotes = 'Tea $&\nhttps://mail.google.com/mail/u/0/#all/abc123';
 h.live.transactions[0].notes = newNotes;
 const audit = {
  oldNotes: h.p.oldNotes, newNotes, evidence: 'original', verifiedAt: 'prior',
  backup: '/old', recovered: false, operation: 'resolved-notes',
 };
 for (const id of h.p.sourceIds) h.state.records![id].notesAmendments = [structuredClone(audit)];
 const before = structuredClone(h.live);
 const result = await amendResolvedNotes(h.p, true, h.d);
 assert.deepEqual(result, { action: 'existing', id: 'tx', oldNotes: h.p.oldNotes, newNotes, verified: true, backup: null });
 assert.deepEqual(h.events, ['lease', 'connect:clp', 'snapshot', 'shutdown', 'connect:clp', 'snapshot', 'lease', 'save', 'shutdown']);
 assert.equal(h.connections, 2);
 assert.deepEqual(h.saved, h.state);
 assert.deepEqual(h.live, before);
 assert.deepEqual(h.json, []);
});
