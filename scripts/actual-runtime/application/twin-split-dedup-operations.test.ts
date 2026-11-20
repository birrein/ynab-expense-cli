import test from 'node:test';
import assert from 'node:assert/strict';
import {retireTwinSplitDedup} from './twin-split-dedup-operations.ts';
import type {TwinSplitDedupApplicationLedger,TwinSplitDedupPorts} from './twin-split-dedup-operations.ts';
import type {TwinSplitDedupCandidate,TwinSplitDedupSnapshot} from '../domain/twin-split-dedup-policy.ts';

const split = (id: string, date: string) => ({
 id,account:'a',date,amount:-1550000,is_parent:true,is_child:false,category:null,payee:null,
 cleared:false,reconciled:false,transfer_id:null,imported_id:null,schedule:null,
 subtransactions:[
  {id:id+'a',parent_id:id,is_child:true,account:'a',date,amount:-550000,category:'food'},
  {id:id+'b',parent_id:id,is_child:true,account:'a',date,amount:-1000000,category:'alcohol'},
 ]
});
const syncId='5c58e53d-be34-4968-b944-f5b3b8b3b874';

function fixture(options: {failDelete?: boolean; changeUnrelatedOnDelete?: boolean} = {}) {
 const old=split('old','2024-12-28'),retained=split('retained','2024-12-27');
 const p:TwinSplitDedupCandidate={confirmedTwinSplitDedup:true,currency:'CLP',oldParent:old,retainedParent:retained,statementFileId:'statement123',userConfirmation:'The user confirmed these were the same purchase.',evidence:'Statement identifies a single charge and the user confirmed one purchase.'};
 const initial:TwinSplitDedupSnapshot={accounts:[{id:'a',closed:false,offbudget:false}],transactions:structuredClone([old,retained,{id:'unrelated',account:'b',date:'2024-12-27',amount:-300,category:'other',notes:'unchanged'}]),balances:{a:-3100000,b:900},categories:[],payees:[],rules:[],schedules:[]};
 let live:TwinSplitDedupSnapshot=structuredClone(initial),saved:TwinSplitDedupApplicationLedger={};
 const events:string[]=[],artifacts:Array<{path:string;value:unknown}>=[];
 const counts={connects:0,snapshots:0,reads:0,runs:0,backups:0,deletes:0,saves:0};
 const ports:TwinSplitDedupPorts={
  async connect(id:string){events.push('connect:'+id);counts.connects++;return {api:{
   async sync(){events.push('sync')},async shutdown(){events.push('shutdown')},
   async deleteTransaction(id:string){events.push('delete:'+id);counts.deletes++;if(options.failDelete)throw new Error('interrupted');const row=live.transactions.find((t:any)=>t.id===id)!;live.balances[row.account]-=row.amount;live.transactions=live.transactions.filter((t:any)=>t.id!==id);if(options.changeUnrelatedOnDelete)live.transactions.find((t:any)=>t.id==='unrelated')!.notes='unexpected';}
  }}},
  async snapshot(){events.push('snapshot');counts.snapshots++;return structuredClone(live)},
  async backup(_api:unknown,currency:string,before:unknown){events.push('backup');counts.backups++;assert.equal(currency,'CLP');assert.deepEqual(before,live);return '/backup'},
  async requireRun(){events.push('require-run');counts.runs++;return structuredClone(saved)},
  async readState(){events.push('read-state');counts.reads++;return structuredClone(saved)},
  async save(next:Record<string,any>){events.push('save');counts.saves++;saved=structuredClone(next)},
  async json(path:string,value:unknown){events.push(path.endsWith('/after.json')?'after':'before');artifacts.push({path,value:structuredClone(value)})},
 };
 return {p,ports,events,artifacts,counts,initial,get live(){return live},get saved():TwinSplitDedupApplicationLedger & {historicalTwinSplitDeduplications:Record<string,any>}{return saved as TwinSplitDedupApplicationLedger & {historicalTwinSplitDeduplications:Record<string,any>}}};
}

test('preview reads state before connecting and performs no backup or write',async()=>{
 const h=fixture(),before=structuredClone({live:h.live,saved:h.saved});
 assert.deepEqual(await retireTwinSplitDedup(h.p,false,h.ports),{action:'retire',id:'old',retainedId:'retained',balanceDelta:1550000,candidate:h.p});
 assert.deepEqual(h.events,['read-state','connect:'+syncId,'snapshot','shutdown']);
 assert.deepEqual(h.counts,{connects:1,snapshots:1,reads:1,runs:0,backups:0,deletes:0,saves:0});
 assert.deepEqual(h.artifacts,[]);assert.deepEqual({live:h.live,saved:h.saved},before);
});

test('apply backs up, writes pending before deleting only old parent, and verifies complete readback',async()=>{
 const h=fixture();
 assert.deepEqual(await retireTwinSplitDedup(h.p,true,h.ports),{action:'retire',id:'old',retainedId:'retained',balanceDelta:1550000,verified:true,backup:'/backup'});
 assert.deepEqual(h.events,['require-run','connect:'+syncId,'snapshot','backup','before','sync','snapshot','require-run','save','require-run','delete:old','sync','shutdown','connect:'+syncId,'snapshot','after','require-run','save','shutdown']);
 assert.deepEqual(h.counts,{connects:2,snapshots:3,reads:0,runs:4,backups:1,deletes:1,saves:2});
 assert.deepEqual(h.live.balances,{a:-1550000,b:900});assert.deepEqual(h.live.transactions,h.initial.transactions.filter((t:any)=>t.id!=='old'));
 assert.deepEqual(h.artifacts,[{path:'/backup/twin-split-dedup.json',value:{candidate:h.p}},{path:'/backup/after.json',value:h.live}]);
 const audit=h.saved.historicalTwinSplitDeduplications.old;assert.equal(audit.status,'complete');assert.deepEqual(audit.candidate,h.p);assert.equal(audit.backup,'/backup');assert.equal(typeof audit.verifiedAt,'string');
});

test('completed retry returns its backup without repeating retirement or write effects',async()=>{
 const h=fixture();await retireTwinSplitDedup(h.p,true,h.ports);
 const before=structuredClone({live:h.live,saved:h.saved,artifacts:h.artifacts,counts:h.counts}),offset=h.events.length;
 assert.deepEqual(await retireTwinSplitDedup(h.p,true,h.ports),{action:'existing',id:'old',retainedId:'retained',verified:true,backup:'/backup'});
 assert.deepEqual(h.events.slice(offset),['require-run','connect:'+syncId,'snapshot','shutdown']);
 assert.deepEqual({live:h.live,saved:h.saved,artifacts:h.artifacts,counts:h.counts},{...before,counts:{...before.counts,connects:before.counts.connects+1,snapshots:before.counts.snapshots+1,runs:before.counts.runs+1}});
});

test('interrupted deletion leaves pending audit and skips reconnect and readback',async()=>{
 const h=fixture({failDelete:true}),before=structuredClone({live:h.live,saved:h.saved});
 await assert.rejects(()=>retireTwinSplitDedup(h.p,true,h.ports),{message:'interrupted'});
 assert.deepEqual(h.events,['require-run','connect:'+syncId,'snapshot','backup','before','sync','snapshot','require-run','save','require-run','delete:old','shutdown']);
 assert.equal(h.counts.deletes,1);assert.equal(h.counts.saves,1);assert.equal(h.counts.connects,1);
 assert.equal(h.saved.historicalTwinSplitDeduplications.old.status,'pending');assert.deepEqual({live:h.live,saved:h.saved},{live:before.live,saved:{historicalTwinSplitDeduplications:{old:{status:'pending',candidate:h.p,backup:'/backup'}}}});
 assert.deepEqual(h.artifacts,[{path:'/backup/twin-split-dedup.json',value:{candidate:h.p}}]);
});

test('unrelated readback drift is rejected and leaves the persisted audit pending',async()=>{
 const h=fixture({changeUnrelatedOnDelete:true});
 await assert.rejects(()=>retireTwinSplitDedup(h.p,true,h.ports),{name:'AssertionError',message:/^Unrelated transaction changed\n\+ actual - expected\n\n  \{\n    account: 'b',\n    amount: -300,\n    category: 'other',\n    date: '2024-12-27',\n    id: 'unrelated',\n\+   notes: 'unexpected'\n-   notes: 'unchanged'\n  \}\n$/});
 assert.equal(h.saved.historicalTwinSplitDeduplications.old.status,'pending');assert.equal(h.counts.saves,1);assert.equal(h.counts.connects,2);
 assert.deepEqual(h.artifacts,[{path:'/backup/twin-split-dedup.json',value:{candidate:h.p}}]);
});
