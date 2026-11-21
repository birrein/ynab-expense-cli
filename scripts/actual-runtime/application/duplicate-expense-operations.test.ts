import test from 'node:test';
import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {retireDuplicateExpense} from './duplicate-expense-operations.ts';

const candidate={
  historicalDuplicateExpenseRetirement:true,currency:'CLP',oldId:'old',retainedId:'retained',account:'checking',
  amount:-1385600,oldDate:'2025-12-03',retainedDate:'2025-12-03',oldCategory:'home',oldPayee:'ali',
  oldImportedId:null,oldNotes:'Alfombrilla desk mat 80x80 cm',retainedSourceId:'bank:ali',
  statementFileId:'statement_123',evidence:'Statement and receipt establish one purchase.',
  confirmedReceiptDuplicate:{oldAmount:-1385500,receiptFileId:'receipt_123',itemText:'desk mat',userConfirmation:'The user confirmed one desk mat.'},
};
function initialSnapshot(){return {
  accounts:[{id:'checking',closed:false,offbudget:false},{id:'savings',closed:false,offbudget:false}],
  transactions:[
    {id:'old',account:'checking',amount:-1385500,date:'2025-12-03',category:'home',payee:'ali',imported_id:null,notes:candidate.oldNotes,cleared:false},
    {id:'retained',account:'checking',amount:-1385600,date:'2025-12-03',category:'home',payee:'ali',imported_id:'bank:ali',notes:'desk mat 80x40.\nhttps://drive.google.com/file/d/statement_123/view'},
    {id:'unrelated',account:'savings',amount:900,date:'2025-12-01',category:'other',payee:null,imported_id:null,notes:'keep exactly'},
  ],balances:{checking:-2771100,savings:900},categories:[],payees:[],rules:[],schedules:[],
};}
const clone=<T>(value:T):T=>structuredClone(value);
function harness(){
  let live=initialSnapshot();
  let ledger:Record<string,unknown>={cashflows:{'bank:ali':{id:'retained',type:'expense',status:'registered',currency:'CLP',account:'checking',date:'2025-12-03',amount:-1385600,category:'home',driveFileIds:['statement_123'],verifiedAt:'2026-11-07T00:00:00Z'}}};
  const events:string[]=[],artifacts:Array<{path:string;value:unknown}>=[];
  const counts={connects:0,snapshots:0,reads:0,leases:0,backups:0,deletes:0,saves:0};
  const api={
    async sync(){events.push('sync');}, async shutdown(){events.push('shutdown');},
    async deleteTransaction(id:string){events.push(`delete:${id}`);counts.deletes++;assert.equal(id,'old');
      live.transactions=live.transactions.filter(row=>row.id!==id);live.balances.checking!+=1385500;},
  };
  const ports={
    async connect(syncId:string){events.push(`connect:${syncId}`);counts.connects++;return {api};},
    async snapshot(_api:typeof api){events.push('snapshot');counts.snapshots++;return clone(live);},
    async backup(_api:typeof api,currency:string,before:unknown){events.push('backup');counts.backups++;assert.equal(currency,'CLP');assert.deepEqual(before,live);return '/synthetic/backup';},
    async json(path:string,value:unknown){events.push(path.endsWith('/after.json')?'after':'before');artifacts.push({path,value:clone(value)});},
    async readState(){events.push('read-state');counts.reads++;return clone(ledger);},
    async requireRun(){events.push('lease');counts.leases++;return clone(ledger);},
    async save(value:Record<string,unknown>){events.push('save');counts.saves++;ledger=clone(value);},
  };
  return {ports,events,artifacts,counts,initial:initialSnapshot(),get live(){return live;},get ledger(){return ledger;}};
}

test('preview reads ledger and snapshot, then shuts down without writes or artifacts',async()=>{
  const h=harness(),before=clone({live:h.live,ledger:h.ledger});
  assert.deepEqual(await retireDuplicateExpense(candidate,false,h.ports),{action:'retire',id:'old',retainedId:'retained',candidate});
  assert.deepEqual(h.events,['read-state',`connect:${BUDGETS.CLP.syncId}`,'snapshot','shutdown']);
  assert.deepEqual(h.counts,{connects:1,snapshots:1,reads:1,leases:0,backups:0,deletes:0,saves:0});
  assert.deepEqual(h.artifacts,[]);assert.deepEqual({live:h.live,ledger:h.ledger},before);
});

test('currency guard rejects before lease, state reads, connection, and classifier work',async()=>{
  const h=harness(),before=clone({live:h.live,ledger:h.ledger});
  await assert.rejects(()=>retireDuplicateExpense({...candidate,currency:'EUR'},true,h.ports),{name:'AssertionError'});
  assert.deepEqual(h.events,[]);assert.deepEqual(h.counts,{connects:0,snapshots:0,reads:0,leases:0,backups:0,deletes:0,saves:0});
  assert.deepEqual({live:h.live,ledger:h.ledger},before);
});

test('apply backs up and records candidate before sync, deletes only old row, verifies balance delta and unrelated state, then audits after readback',async()=>{
  const h=harness(),verifiedAt='2026-11-08T12:34:56.000Z',realDate=globalThis.Date;
  const fixedDate=new Proxy(realDate,{construct(target,args,newTarget){return Reflect.construct(target,args.length===0?[verifiedAt]:args,newTarget);}});
  let result:Record<string,unknown>;
  globalThis.Date=fixedDate;
  try{result=await retireDuplicateExpense(candidate,true,h.ports);}finally{globalThis.Date=realDate;}
  assert.deepEqual(result,{action:'retire',id:'old',retainedId:'retained',verified:true,backup:'/synthetic/backup'});
  assert.deepEqual(h.events,[
    'lease',`connect:${BUDGETS.CLP.syncId}`,'snapshot','backup','before','sync','snapshot','lease','delete:old','sync','shutdown',
    `connect:${BUDGETS.CLP.syncId}`,'snapshot','after','lease','save','shutdown',
  ]);
  assert.deepEqual(h.counts,{connects:2,snapshots:3,reads:0,leases:3,backups:1,deletes:1,saves:1});
  assert.deepEqual(h.live.balances,{checking:-1385600,savings:900});
  assert.deepEqual(h.live.transactions,h.initial.transactions.filter(row=>row.id!=='old'));
  assert.deepEqual(h.artifacts,[
    {path:'/synthetic/backup/historical-duplicate-expense.json',value:{candidate,oldTransaction:h.initial.transactions[0]}},
    {path:'/synthetic/backup/after.json',value:h.live},
  ]);
  assert.deepEqual(h.ledger,{cashflows:{'bank:ali':{id:'retained',type:'expense',status:'registered',currency:'CLP',account:'checking',date:'2025-12-03',amount:-1385600,category:'home',driveFileIds:['statement_123'],verifiedAt:'2026-11-07T00:00:00Z'}},historicalDuplicateExpenses:{old:{candidate,oldTransaction:h.initial.transactions[0],backup:'/synthetic/backup',verifiedAt}}});
});

test('completed audit retry returns its backup without a second backup, deletion, artifact, or audit write',async()=>{
  const h=harness();await retireDuplicateExpense(candidate,true,h.ports);
  const before=clone({live:h.live,ledger:h.ledger,artifacts:h.artifacts,counts:h.counts}),offset=h.events.length;
  assert.deepEqual(await retireDuplicateExpense(candidate,true,h.ports),{action:'existing',id:'old',retainedId:'retained',verified:true,backup:'/synthetic/backup'});
  assert.deepEqual(h.events.slice(offset),['lease',`connect:${BUDGETS.CLP.syncId}`,'snapshot','shutdown']);
  assert.deepEqual({live:h.live,ledger:h.ledger,artifacts:h.artifacts,counts:h.counts},{...before,counts:{...before.counts,connects:before.counts.connects+1,snapshots:before.counts.snapshots+1,leases:before.counts.leases+1}});
});

test('classifier rejection happens before backup or deletion and preserves state and lease count',async()=>{
  const h=harness(),before=clone({live:h.live,ledger:h.ledger});
  const wrong={...candidate,confirmedReceiptDuplicate:{...candidate.confirmedReceiptDuplicate,oldAmount:-1385300}};
  await assert.rejects(()=>retireDuplicateExpense(wrong,true,h.ports),{name:'AssertionError'});
  assert.deepEqual(h.events,['lease',`connect:${BUDGETS.CLP.syncId}`,'snapshot','shutdown']);
  assert.deepEqual(h.counts,{connects:1,snapshots:1,reads:0,leases:1,backups:0,deletes:0,saves:0});
  assert.deepEqual(h.artifacts,[]);assert.deepEqual({live:h.live,ledger:h.ledger},before);
});
