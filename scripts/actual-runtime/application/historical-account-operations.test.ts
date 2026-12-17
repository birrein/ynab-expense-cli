import test from 'node:test';
import assert from 'node:assert/strict';
import * as native from './historical-account-operations.ts';
import type { AccountCandidate, AccountSnapshot, AccountLedger } from '../domain/historical-account-policy.ts';
import type { AccountPorts } from './historical-account-operations.ts';

function fixture(split: boolean): {p: AccountCandidate; s: AccountSnapshot} {
 const old={id:'expense',account:'old',date:'2026-01-09',amount:-100,payee:null,notes:'Original note',is_parent:split,is_child:false,subtransactions:split?[
  {id:'child-1',parent_id:'expense',account:'old',date:'2026-01-09',amount:-60,is_child:true,category:'food',payee:'one',notes:'First'},
  {id:'child-2',parent_id:'expense',account:'old',date:'2026-01-09',amount:-40,is_child:true,category:'food',payee:'two',notes:'Second'}]:[]};
 const evidence={currency:'CLP',targetAccount:'new',oldStatementId:'oldstatement',targetStatementId:'newstatement',receiptUrl:'https://mail.google.com/mail/u/0/#all/abc123',evidence:'Independent statement evidence covering both accounts.'};
 const p: AccountCandidate=split?{...evidence,historicalSplitAccountCorrection:true,oldParent:old}:{...evidence,historicalSimpleAccountCorrection:true,oldTransaction:old};
 return {p,s:{accounts:[{id:'old'},{id:'new'}],transactions:[old,{id:'unrelated',account:'other',date:old.date,amount:1,notes:'Untouched'}],balances:{old:-100,new:30,other:1},categories:[{id:'food'}],payees:[],rules:[],schedules:[]}};
}
function harness(split: boolean, failure='') {
 const {p,s}=fixture(split);let live=structuredClone(s),ledger: AccountLedger={},snapshots=0;
 const events: unknown[]=[];
 const api: AccountPorts['connect'] extends (id: string)=>Promise<{api: infer A}>?A:never={
  async sync(){events.push('sync')},async shutdown(){events.push('shutdown')},
  async getTransactions(...args){events.push(['poll',...args]);return structuredClone(live.transactions)},
  async updateTransaction(id,patch){events.push(['write',id,patch]);if(failure==='write')throw Error('write failed');
   const t=live.transactions[0];t.account=patch.account;for(const c of t.subtransactions??[])c.account=patch.account;
   live.balances.old+=100;live.balances.new-=100;
  }
 };
 const d: AccountPorts={async connect(id){events.push(['connect',id]);return {api}},async snapshot(){snapshots++;const result=structuredClone(live);if(failure==='drift'&&snapshots===3)result.categories=[{id:'drift'}];return result},async readState(){return structuredClone(ledger)},async requireRun(){return structuredClone(ledger)},async backup(){events.push('backup');if(failure==='backup')throw Error('backup failed');return '/synthetic/backup'},async json(path,value){events.push(['json',path,value])},async save(value){ledger=structuredClone(value);events.push(['save',structuredClone(ledger)])}};
 return {p,d,events,get live(){return live},get ledger(){return ledger}};
}
function normalize(value: unknown): unknown {
 if(Array.isArray(value))return value.map(normalize);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==='verifiedAt'?'<time>':normalize(v)]));
 return value;
}
for(const split of [true,false]) {
 const classify=split?native.classifySplitAccount:native.classifySimpleAccount;
 const correct=split?native.correctSplitAccount:native.correctSimpleAccount;
 test(`${split?'split':'simple'}: exact candidate, evidence, ownership and duplicate-window parity`,()=>{
  const {p,s}=fixture(split);
  assert.deepEqual(classify(p,s,{}),{action:'correct',id:'expense',from:'old',to:'new'});
  for(const candidate of [{...p,extra:true},{...p,receiptUrl:''},{...p,evidence:'short'},{...p,oldStatementId:p.targetStatementId}])assert.throws(()=>classify(candidate,s,{}));
  assert.throws(()=>classify(p,s,{records:{x:{transactionId:'expense'}}}),{message:'Ledger owned'});
  assert.throws(()=>classify(p,{...s,accounts:[{id:'old'},{id:'new',closed:true}]},{}),{message:'Account unavailable'});
  assert.throws(()=>classify(p,{...s,transactions:s.transactions.map(t=>({...t,notes:'Changed'}))},{}),new RegExp(split?'Split identity mismatch or unverified previous write':'Expense identity mismatch or unverified previous write'));
  for(const offset of [0,1,7,8,-7,-8]){
   const date=new Date(Date.UTC(2026,0,9+offset)).toISOString().slice(0,10);
   const snapshot={...s,transactions:[...s.transactions,{id:'duplicate',account:'new',date,amount:-100}]};
   if(split?offset===0:Math.abs(offset)<=7)assert.throws(()=>classify(p,snapshot,{}),{message:'Possible destination duplicate'});
   else assert.equal(classify(p,snapshot,{}).action,'correct');
  }
  assert.deepEqual(s,fixture(split).s);
  assert.deepEqual(p,fixture(split).p);
 });
 test(`${split?'split':'simple'}: plan, write payload, balances, full graph, audit and retry parity`,async()=>{
  const a=harness(split);
  assert.deepEqual(await correct(a.p,false,a.d),{action:'correct',id:'expense',from:'old',to:'new',candidate:a.p});
  assert.deepEqual(a.live,fixture(split).s);assert.deepEqual(a.ledger,{});
  assert.deepEqual(await correct(a.p,true,a.d),{action:'correct',id:'expense',from:'old',to:'new',verified:true,backup:'/synthetic/backup'});
  assert.deepEqual(await correct(a.p,true,a.d),{action:'existing',id:'expense',verified:true,backup:'/synthetic/backup'});
  const key=split?'historicalSplitAccountCorrections':'historicalSimpleAccountCorrections';
  assert.deepEqual(normalize(a.ledger),{[key]:{expense:{candidate:a.p,backup:'/synthetic/backup',verifiedAt:'<time>',...(!split?{status:'complete'}:{})}}});
  assert.deepEqual(a.events.filter(e=>typeof e==='string'),['shutdown','backup','sync','sync','shutdown','shutdown','shutdown']);
  const saves=a.events.filter((e):e is [string,AccountLedger]=>Array.isArray(e)&&e[0]==='save');
  assert.equal(saves.length,split?1:2);
  if(!split)assert.equal(saves[0][1][key]?.expense.status,'pending');
  const expected=fixture(split).s;expected.transactions[0].account='new';for(const c of expected.transactions[0].subtransactions??[])c.account='new';expected.balances.old=0;expected.balances.new=-70;
  assert.deepEqual(a.live,expected);
  assert.equal(a.events.filter(e=>Array.isArray(e)&&e[0]==='write').length,1);
  assert.deepEqual(a.events.find(e=>Array.isArray(e)&&e[0]==='write'),['write','expense',{account:'new',payee:null}]);
 });
 for(const failure of ['backup','write','drift'])test(`${split?'split':'simple'}: ${failure} fails closed with original diagnostics and audit`,async()=>{
  const a=harness(split,failure);
  const message=failure==='drift'?'Unrelated state or balances changed':`${failure} failed`;
  await assert.rejects(correct(a.p,true,a.d),new RegExp(message));
  assert.equal(a.events.at(-1),'shutdown');
  const key=split?'historicalSplitAccountCorrections':'historicalSimpleAccountCorrections';
  if(split||failure==='backup')assert.deepEqual(a.ledger,{});
  else assert.deepEqual(a.ledger,{[key]:{expense:{status:'pending',candidate:a.p,backup:'/synthetic/backup'}}});
  if(failure!=='drift')assert.deepEqual(a.live,fixture(split).s);
  if(failure==='backup')assert.equal(a.events.filter(e=>Array.isArray(e)&&e[0]==='write').length,0);
  if(!split&&failure!=='backup'){
   await assert.rejects(correct(a.p,true,a.d),/Pending audit requires inspection/);
   assert.equal(a.events.filter(e=>Array.isArray(e)&&e[0]==='write').length,1);
  }
 });
}
