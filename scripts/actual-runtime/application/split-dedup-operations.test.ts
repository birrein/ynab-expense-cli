import test from 'node:test';
import assert from 'node:assert/strict';
import {retireSplitDedup} from './split-dedup-operations.ts';
import type {SplitDedupCandidate, SplitDedupLedger, SplitDedupSnapshot, SplitDedupTransaction} from '../domain/split-dedup-policy.ts';
import type {SplitDedupApplicationLedger, SplitDedupPorts} from './split-dedup-operations.ts';

const oldParent = (): SplitDedupCandidate['oldParent'] => ({id:'old',account:'a',date:'2025-08-19',amount:-10000,payee:'oldbank',category:null,imported_id:null,notes:null,is_parent:true,is_child:false,transfer_id:null,reconciled:false,schedule:null,subtransactions:[{id:'c1',parent_id:'old',is_child:true,amount:-9000,category:'fees',notes:'interest'},{id:'c2',parent_id:'old',is_child:true,amount:-1000,category:'fees',notes:'tax'}]});
const candidate = (): SplitDedupCandidate => ({historicalSplitDedup:true,currency:'CLP',oldParent:oldParent(),componentIds:['n1','n2'],statementFileId:'statement123',evidence:'Statement shows interest and tax, once each.'});
const component = (id: string, amount: number, importedId: string): SplitDedupTransaction => ({id,account:'a',date:'2025-08-19',amount,category:'fees',payee:'bank',imported_id:importedId,transfer_id:null});
const snapshot = (): SplitDedupSnapshot => ({accounts:[{id:'a'}],categories:[],payees:[],rules:[],schedules:[],balances:{a:-20000,b:500},transactions:[oldParent(),component('n1',-9000,'bank:one'),component('n2',-1000,'bank:two'),{id:'unrelated',account:'b',date:'2025-08-18',amount:-500,category:'other',notes:'unchanged'}]});
const ledger = (): SplitDedupApplicationLedger => ({cashflows:{'bank:one':{id:'n1',type:'expense',account:'a',date:'2025-08-19',amount:-9000,category:'fees'},'bank:two':{id:'n2',type:'expense',account:'a',date:'2025-08-19',amount:-1000,category:'fees'}}});

function fixture(options: {failDelete?: boolean} = {}) {
 let live=structuredClone(snapshot()), saved=ledger();
 const p=candidate(), events:string[]=[], artifacts:Array<{path:string;value:unknown}>=[];
 const counts={connects:0,snapshots:0,reads:0,runs:0,backups:0,deletes:0,saves:0};
 const ports:SplitDedupPorts={
  async connect(syncId){events.push('connect:'+syncId);counts.connects++;return {api:{
   async sync(){events.push('sync')},
   async shutdown(){events.push('shutdown')},
   async deleteTransaction(id){events.push('delete:'+id);counts.deletes++;if(options.failDelete)throw new Error('interrupted');const row=live.transactions.find(t=>t.id===id)!;live.balances[row.account]!-=row.amount;live.transactions=live.transactions.filter(t=>t.id!==id)}
  }}},
  async snapshot(){events.push('snapshot');counts.snapshots++;return structuredClone(live)},
  async backup(_api,currency,before){events.push('backup');counts.backups++;assert.equal(currency,'CLP');assert.deepEqual(before,live);return '/backup'},
  async requireRun(){events.push('require-run');counts.runs++;return structuredClone(saved)},
  async readState(){events.push('read-state');counts.reads++;return structuredClone(saved)},
  async save(next){events.push('save');counts.saves++;saved=structuredClone(next)},
  async json(path,value){events.push(path.endsWith('/after.json')?'after':'before');artifacts.push({path,value:structuredClone(value)})}
 };
 return {p,ports,events,artifacts,counts,get live(){return live},get saved(){return saved},set live(next:SplitDedupSnapshot){live=next},set saved(next:SplitDedupApplicationLedger){saved=next}};
}

const syncId='5c58e53d-be34-4968-b944-f5b3b8b3b874';

test('preview returns the classified candidate without backup, artifacts, or writes',async()=>{
 const h=fixture(),before=structuredClone({live:h.live,saved:h.saved});
 assert.deepEqual(await retireSplitDedup(h.p,false,h.ports),{action:'retire',id:'old',retainedIds:['n1','n2'],candidate:h.p});
 assert.deepEqual(h.events,['read-state','connect:'+syncId,'snapshot','shutdown']);
 assert.deepEqual(h.counts,{connects:1,snapshots:1,reads:1,runs:0,backups:0,deletes:0,saves:0});
 assert.deepEqual(h.artifacts,[]);
 assert.deepEqual({live:h.live,saved:h.saved},before);
});

test('apply backs up, retires only the parent, independently verifies state, and records audit',async()=>{
 const h=fixture(),before=structuredClone(h.live);
 assert.deepEqual(await retireSplitDedup(h.p,true,h.ports),{action:'retire',id:'old',retainedIds:['n1','n2'],verified:true,backup:'/backup'});
 assert.deepEqual(h.events,['require-run','connect:'+syncId,'snapshot','backup','before','sync','snapshot','require-run','delete:old','sync','shutdown','connect:'+syncId,'snapshot','after','require-run','save','shutdown']);
 assert.deepEqual(h.counts,{connects:2,snapshots:3,reads:0,runs:3,backups:1,deletes:1,saves:1});
 assert.deepEqual(h.live.balances,{...before.balances,a:-10000});
 assert.deepEqual(h.live.transactions,before.transactions.filter(t=>t.id!=='old'));
 assert.deepEqual(h.artifacts,[{path:'/backup/split-dedup.json',value:{candidate:h.p}},{path:'/backup/after.json',value:h.live}]);
 const audit=h.saved.historicalSplitDeduplications?.old;
 assert.deepEqual(audit,{candidate:h.p,backup:'/backup',verifiedAt:audit?.verifiedAt});
 assert.equal(typeof audit?.verifiedAt,'string');
});

test('completed retry returns the verified backup without repeating retirement effects',async()=>{
 const h=fixture();await retireSplitDedup(h.p,true,h.ports);
 const before=structuredClone({live:h.live,saved:h.saved,artifacts:h.artifacts,counts:h.counts}),eventCount=h.events.length;
 assert.deepEqual(await retireSplitDedup(h.p,true,h.ports),{action:'existing',id:'old',verified:true,backup:'/backup'});
 assert.deepEqual(h.events.slice(eventCount),['require-run','connect:'+syncId,'snapshot','shutdown']);
 assert.deepEqual({live:h.live,saved:h.saved,artifacts:h.artifacts,counts:h.counts},{...before,counts:{...before.counts,connects:before.counts.connects+1,snapshots:before.counts.snapshots+1,runs:before.counts.runs+1}});
});

test('delete interruption preserves the failure and skips reconnect, readback, and audit',async()=>{
 const h=fixture({failDelete:true}),before=structuredClone({live:h.live,saved:h.saved});
 await assert.rejects(()=>retireSplitDedup(h.p,true,h.ports),{message:'interrupted'});
 assert.deepEqual(h.events,['require-run','connect:'+syncId,'snapshot','backup','before','sync','snapshot','require-run','delete:old','shutdown']);
 assert.equal(h.counts.deletes,1);assert.equal(h.counts.saves,0);assert.equal(h.counts.connects,1);
 assert.deepEqual({live:h.live,saved:h.saved},before);
 assert.deepEqual(h.artifacts,[{path:'/backup/split-dedup.json',value:{candidate:h.p}}]);
});

test('fresh ledger revalidation rejects a changed component before delete or audit',async()=>{
 const h=fixture(),requireRun=h.ports.requireRun;
 h.ports.requireRun=async()=>{if(h.counts.runs===1)h.saved.cashflows!['bank:one']!.id='changed';return requireRun()};
 await assert.rejects(()=>retireSplitDedup(h.p,true,h.ports),{name:'AssertionError',message:'Component missing verified ledger'});
 assert.deepEqual(h.events,['require-run','connect:'+syncId,'snapshot','backup','before','sync','snapshot','require-run','shutdown']);
 assert.equal(h.counts.deletes,0);assert.equal(h.counts.saves,0);
 assert.deepEqual(h.live,snapshot());
 assert.deepEqual(h.artifacts,[{path:'/backup/split-dedup.json',value:{candidate:h.p}}]);
});
