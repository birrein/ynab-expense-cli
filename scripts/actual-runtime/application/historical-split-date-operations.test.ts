import test from 'node:test';
import assert from 'node:assert/strict';
import {classifySplitDate, correctSplitDate} from './historical-split-date-operations.ts';
import type {SplitDateCandidate, SplitDateSnapshot, SplitDateLedger} from '../domain/historical-split-date-policy.ts';
import type {SplitDatePorts} from './historical-split-date-operations.ts';

const candidate: SplitDateCandidate = {
 historicalSplitDateCorrection:true,currency:'CLP',newDate:'2024-01-18',preserveCleared:false,
 purchaseMessageId:'abcdef',statementFileId:'statement123',evidence:'Receipt and statement establish this exact purchase date.',
 oldParent:{id:'p',account:'a',date:'2024-01-14',amount:-300,is_parent:true,is_child:false,reconciled:false,cleared:false,
 subtransactions:[-100,-200].map((amount,i)=>({id:`c${i}`,account:'a',date:'2024-01-14',amount,is_child:true,is_parent:false,parent_id:'p',category:'food',reconciled:false,cleared:false}))}
};
function fixture() {
 let live: SplitDateSnapshot={accounts:[{id:'a'}],transactions:[structuredClone(candidate.oldParent)],balances:{a:-300}};
 let ledger: SplitDateLedger={}; const events: string[]=[];
 const api={async sync(){events.push('sync')},async shutdown(){events.push('shutdown')},async updateTransaction(id:string,patch:{date:string}){
  events.push('write');assert.equal(id,'p');assert.deepEqual(patch,{date:candidate.newDate});assert.equal(ledger.historicalSplitDateCorrections?.p.status,'pending');
  live.transactions[0].date=patch.date;live.transactions[0].subtransactions.forEach(c=>c.date=patch.date);
 }};
 const ports: SplitDatePorts={async connect(){events.push('connect');return {api}},async snapshot(){return structuredClone(live)},async requireRun(){return structuredClone(ledger)},async readState(){return structuredClone(ledger)},async save(s){events.push('save');ledger=structuredClone(s)},async backup(){events.push('backup');return '/synthetic-backup'},async json(path){events.push(path)}};
 return {ports,events,get live(){return live},get ledger(){return ledger}};
}
test('native date plan is read-only; apply preserves the exact graph and completes pending audit; retry is a no-op',async()=>{
 const f=fixture(),before=structuredClone(f.live);
 assert.equal((await correctSplitDate(candidate,false,f.ports)).action,'amend-date');assert.deepEqual(f.live,before);assert.deepEqual(f.ledger,{});assert.deepEqual(f.events,['connect','shutdown']);
 f.events.length=0;assert.equal((await correctSplitDate(candidate,true,f.ports)).verified,true);
 const expected=structuredClone(before);expected.transactions[0].date=candidate.newDate;expected.transactions[0].subtransactions.forEach(c=>c.date=candidate.newDate);
 assert.deepEqual(f.live,expected);assert.equal(f.ledger.historicalSplitDateCorrections?.p.status,'complete');
 assert.deepEqual(f.events,['connect','backup','/synthetic-backup/split-date-correction.json','sync','save','write','sync','shutdown','connect','/synthetic-backup/after.json','save','shutdown']);
 f.events.length=0;assert.equal((await correctSplitDate(candidate,true,f.ports)).action,'existing');assert.deepEqual(f.events,['connect','shutdown']);
});
test('native date rejection leaves state and all write counters unchanged',async()=>{
 for(const patch of [{newDate:'2024-01-22'},{preserveCleared:true},{evidence:''}]){
  const f=fixture(),before=structuredClone(f.live);await assert.rejects(correctSplitDate({...candidate,...patch},true,f.ports));assert.deepEqual(f.live,before);assert.deepEqual(f.ledger,{});assert.deepEqual(f.events,['connect','shutdown']);
 }
 const f=fixture();assert.equal(classifySplitDate(candidate,f.live,{}).action,'amend-date');
 const reversed=structuredClone(f.live);reversed.transactions[0].subtransactions.reverse();assert.throws(()=>classifySplitDate(candidate,reversed,{}),/Split identity changed/);
});
