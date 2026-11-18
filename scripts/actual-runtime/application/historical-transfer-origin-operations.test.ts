import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyTransferOrigin, correctTransferOrigin } from './historical-transfer-origin-operations.ts';
import type { TransferOriginCandidate, TransferOriginSnapshot, TransferOriginLedger } from '../domain/historical-transfer-origin-policy.ts';
import type { TransferOriginPorts } from './historical-transfer-origin-operations.ts';

const row = (id: string, account: string, amount: number, payee: string, transfer_id: string, cleared = false) => ({id, account, amount, payee, transfer_id, cleared, date:'2025-10-02', category:null, notes:null, imported_id:null, reconciled:false, is_parent:false, is_child:false, parent_id:null, subtransactions:[], schedule:null, starting_balance_flag:false, tombstone:false});
const oldOrigin = row('o','credit',-1000,'pm','d'), oldDestination = row('d','mach',1000,'pc','o',true);
const candidate: TransferOriginCandidate = {historicalTransferOriginCorrection:true, currency:'CLP', oldOrigin, oldDestination, newOrigin:'checking', receiptId:'199a4b39d6fbbd25', originStatementId:'originStatement123', destinationStatementId:'destinationStatement123', evidence:'The bank receipt and two statements identify a single transfer and the destination account.'};
const snapshot: TransferOriginSnapshot = {accounts:[{id:'credit'},{id:'checking'},{id:'mach'}], payees:[{id:'pc',transfer_acct:'credit'},{id:'pn',transfer_acct:'checking'},{id:'pm',transfer_acct:'mach'}], categories:[], rules:[], schedules:[], balances:{credit:-1000,checking:0,mach:1000}, transactions:[oldOrigin,oldDestination]};
function harness(options: {interrupt?: boolean; prewriteDrift?: boolean; readbackDrift?: boolean; revalidation?: boolean; reorder?: boolean; incomplete?: boolean; auditDrift?: boolean} = {}) {
 let live = structuredClone(snapshot), ledger: TransferOriginLedger = {}, snapshots = 0, leases = 0, connections = 0;
 const events: string[] = [], payloads: unknown[] = [];
 const api = {
  async sync() { events.push('sync'); },
  async shutdown() { events.push('shutdown'); },
  async updateTransaction(id: string, patch: {payee: string}) {
   events.push('write'); payloads.push({id,patch});
   assert.equal(ledger.transferOriginCorrections?.o.status,'pending');
   if (options.interrupt) throw Error('interrupted');
   if (options.incomplete) return;
   live.transactions.find(t=>t.id==='o')!.account='checking';
   live.transactions.find(t=>t.id==='d')!.payee='pn';
   live.balances.credit+=1000; live.balances.checking-=1000;
  },
 };
 const ctx: TransferOriginPorts = {
  async connect() { connections++; events.push('connect'); return {api}; },
  async snapshot() {
   snapshots++; events.push('snapshot'); const value=structuredClone(live);
   if (options.prewriteDrift && snapshots===2) value.balances.mach++;
   if (options.readbackDrift && connections===2) value.transactions[1].amount++;
   if (options.reorder && connections===2) value.transactions.reverse();
   return value;
  },
  async requireRun() {
   leases++; events.push('lease'); const value=structuredClone(ledger);
   if (options.revalidation && leases===2) value.records={source:{transactionId:'o'}};
   if (options.auditDrift && leases===3) value.transferOriginCorrections!.o.candidate={...candidate,evidence:'changed'};
   return value;
  },
  async readState() { events.push('state'); return structuredClone(ledger); },
  async backup() { events.push('backup'); return '/synthetic-backup'; },
  async json(path, value) { events.push('json:'+path); payloads.push(value); },
  async save(value) { ledger=structuredClone(value); events.push('audit:'+ledger.transferOriginCorrections?.o.status); },
 };
 return {ctx,events,payloads,get ledger(){return ledger;},get live(){return live;},get snapshots(){return snapshots;}};
}
test('native plan preserves reciprocal pair and returns exact candidate without writes',async()=>{
 const h=harness(); assert.deepEqual(classifyTransferOrigin(candidate,snapshot,{}),{action:'correct',newPayee:'pn'});
 assert.deepEqual(await correctTransferOrigin(candidate,false,h.ctx),{action:'correct',newPayee:'pn',candidate});
 assert.deepEqual(h.events,['state','connect','snapshot','shutdown']); assert.deepEqual(h.live,snapshot); assert.deepEqual(h.ledger,{}); assert.deepEqual(h.payloads,[]);
});
test('policy rejects exact evidence, pair, account, snapshot and reservation violations without mutation',()=>{
 const cases: Array<[string,(p: TransferOriginCandidate,s: TransferOriginSnapshot,l: TransferOriginLedger)=>void]> = [
  ['Unexpected or missing field',p=>{p.extra=true;}],
  ['Distinct accounts required',p=>{p.newOrigin='credit';}],
  ['Invalid date',p=>{p.oldOrigin.date='2025-02-30';p.oldDestination.date='2025-02-30';}],
  ['Invalid reciprocal pair',p=>{p.oldOrigin.transfer_id='other';}],
  ['Invalid reciprocal pair',p=>{p.oldDestination.amount++;}],
  ['Receipt ID required',p=>{p.receiptId='INVALID';}],
  ['Statement ID required',p=>{p.originStatementId='short';}],
  ['Evidence required',p=>{p.evidence=' '.repeat(30);}],
  ['Invalid historical leg',p=>{p.oldDestination.reconciled=true;}],
  ['Account unavailable',(_p,s)=>{s.accounts[0].closed=true;}],
  ['Ambiguous transfer payee',(_p,s)=>{s.payees.push({id:'extra',transfer_acct:'checking'});}],
  ['Missing or duplicate leg',(_p,s)=>{s.transactions.push({...s.transactions[0]});}],
  ['Historical snapshot changed',(_p,s)=>{s.transactions[0].cleared=true;}],
  ['Ledger ownership conflict',(_p,_s,l)=>{l.records={source:{transactionId:'d'}};}],
  ['Receipt already owned',(p,_s,l)=>{l.records={[p.receiptId]:{transactionId:'unrelated'}};}],
  ['Ledger source conflict',(_p,_s,l)=>{l.cashflows={source:{counterpartId:'d'}};}],
  ['Ledger source conflict',(p,_s,l)=>{l.cashflows={source:{sourceIds:[p.receiptId]}};}],
  ['Receipt linked elsewhere',(p,s)=>{s.transactions.push({...oldOrigin,id:'other',notes:'https://mail.google.com/mail/u/0/#all/'+p.receiptId});}],
  ['Pending correction requires investigation',(_p,_s,l)=>{l.transferOriginCorrections={o:{status:'pending',candidate,backup:'/synthetic-backup'}};}],
 ];
 for(const [message,mutate] of cases){const p=structuredClone(candidate),s=structuredClone(snapshot),l: TransferOriginLedger={};mutate(p,s,l);const before=structuredClone({p,s,l});assert.throws(()=>classifyTransferOrigin(p,s,l),error=>error instanceof assert.AssertionError && error.message.split('\n')[0]===message,message);assert.deepEqual({p,s,l},before);}
});
test('duplicate window includes both four-day boundaries and all three account roles, excludes day five',()=>{
 for(const [account,amount] of [['credit',-1000],['checking',-1000],['mach',1000]] as const) for(const date of ['2025-09-28','2025-10-06','2025-09-27','2025-10-07']) {
  const s=structuredClone(snapshot);s.transactions.push({...oldOrigin,id:'duplicate',account,amount,date});
  if(['2025-09-28','2025-10-06'].includes(date)) assert.throws(()=>classifyTransferOrigin(candidate,s,{}),{message:'Possible duplicate transfer'});
  else assert.deepEqual(classifyTransferOrigin(candidate,s,{}),{action:'correct',newPayee:'pn'});
 }
});
test('native apply preserves exact state, payload, backup/pending/sync/reopen order and idempotency',async()=>{
 const h=harness({reorder:true}); assert.deepEqual(await correctTransferOrigin(candidate,true,h.ctx),{action:'correct',newPayee:'pn',verified:true,backup:'/synthetic-backup'});
 assert.deepEqual(h.live,{...snapshot,transactions:[{...oldOrigin,account:'checking'},{...oldDestination,payee:'pn'}],balances:{credit:0,checking:-1000,mach:1000}});
 assert.deepEqual(h.events,['lease','connect','snapshot','backup','json:/synthetic-backup/transfer-origin-correction.json','sync','snapshot','lease','audit:pending','write','snapshot','sync','shutdown','connect','snapshot','json:/synthetic-backup/after.json','lease','audit:complete','shutdown']);
 assert.deepEqual(h.payloads,[{candidate},{id:'d',patch:{payee:'pn'}},{...h.live,transactions:[...h.live.transactions].reverse()}]);
 assert.equal(h.ledger.transferOriginCorrections?.o.status,'complete');assert.match(h.ledger.transferOriginCorrections!.o.verifiedAt!,/^\d{4}-/);
 const n=h.events.length;assert.deepEqual(await correctTransferOrigin(candidate,true,h.ctx),{action:'existing',newPayee:'pn',verified:true,backup:'/synthetic-backup'});assert.deepEqual(h.events.slice(n),['lease','connect','snapshot','shutdown']);
});
test('interrupted writes retain pending audit and block retry before another backup or write',async()=>{
 const h=harness({interrupt:true});await assert.rejects(()=>correctTransferOrigin(candidate,true,h.ctx),{message:'interrupted'});assert.deepEqual(h.live,snapshot);assert.equal(h.ledger.transferOriginCorrections?.o.status,'pending');
 const n=h.events.length;await assert.rejects(()=>correctTransferOrigin(candidate,true,h.ctx),error=>error instanceof assert.AssertionError && error.message.split('\n')[0]==='Pending correction requires investigation');assert.deepEqual(h.events.slice(n),['lease','connect','snapshot','shutdown']);assert.equal(h.events.filter(e=>e==='write').length,1);
});
test('prewrite snapshot and lease revalidation reject without a pending audit or SDK write',async()=>{
 for(const options of [{prewriteDrift:true},{revalidation:true}]){const h=harness(options);await assert.rejects(()=>correctTransferOrigin(candidate,true,h.ctx),error=>error instanceof assert.AssertionError && error.message.split('\n')[0]===(options.prewriteDrift?'Budget changed before correction':'Ledger ownership conflict'));assert.deepEqual(h.live,snapshot);assert.deepEqual(h.ledger,{});assert(!h.events.includes('write'));assert.equal(h.events.at(-1),'shutdown');}
});
test('independent readback and pending-candidate validation cannot complete a drifted correction',async()=>{
 for(const options of [{readbackDrift:true},{auditDrift:true}]){const h=harness(options);await assert.rejects(()=>correctTransferOrigin(candidate,true,h.ctx));assert.equal(h.ledger.transferOriginCorrections?.o.status,'pending');assert.equal(h.events.filter(e=>e==='connect').length,2);assert.equal(h.events.at(-1),'shutdown');assert(!h.events.includes('audit:complete'));}
});
test('polling retains fifty snapshots and 100ms delays before incomplete error',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const h=harness({incomplete:true});
 const result=assert.rejects(()=>correctTransferOrigin(candidate,true,h.ctx),{message:'Update incomplete: inspect pending audit and backup'});
 for(let i=0;i<200;i++) await Promise.resolve();
 for(let i=0;i<50;i++){const count=h.snapshots;t.mock.timers.tick(99);for(let j=0;j<10;j++)await Promise.resolve();assert.equal(h.snapshots,count);t.mock.timers.tick(1);for(let j=0;j<10;j++)await Promise.resolve();}
 await result;assert.equal(h.snapshots,52);assert.equal(h.ledger.transferOriginCorrections?.o.status,'pending');assert.equal(h.events.filter(e=>e==='connect').length,1);assert.equal(h.events.at(-1),'shutdown');
});
