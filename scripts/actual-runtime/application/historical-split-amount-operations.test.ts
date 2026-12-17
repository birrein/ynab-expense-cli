import test from 'node:test';
import assert from 'node:assert/strict';
import {classifySplitAmount,correctSplitAmount} from './historical-split-amount-operations.ts';
import type {SplitAmountCandidate,SplitAmountSnapshot,SplitAmountLedger} from '../domain/historical-split-amount-policy.ts';
import type {SplitAmountPorts} from './historical-split-amount-operations.ts';
const candidate: SplitAmountCandidate={historicalSplitAmountCorrection:true,currency:'CLP',childId:'c0',newChildAmount:-150,newParentAmount:-350,statementId:'statement123',merchantUrl:'https://example.test/order/1',evidence:'Receipt and statement establish these exact item amounts.',oldParent:{id:'p',account:'a',date:'2024-01-14',amount:-300,payee:'merchant',category:null,is_parent:true,is_child:false,reconciled:false,subtransactions:[-100,-200].map((amount,i)=>({id:`c${i}`,account:'a',date:'2024-01-14',amount,is_child:true,parent_id:'p',category:'food',notes:`item ${i}`}))}};
function fixture(p:SplitAmountCandidate){
 let live:SplitAmountSnapshot={accounts:[{id:'a'}],transactions:[structuredClone(p.oldParent)],balances:{a:-300}},ledger:SplitAmountLedger={};const events:string[]=[];
 const api={async sync(){events.push('sync')},async shutdown(){events.push('shutdown')},async updateTransaction(id:string,patch:{amount:number;payee?:unknown;subtransactions:typeof p.oldParent.subtransactions}){
  events.push('write');assert.equal(id,'p');assert.deepEqual(Object.keys(patch),['amount','payee','subtransactions']);assert.equal(patch.payee,'merchant');assert.deepEqual(ledger,{});
  live.transactions[0]={...live.transactions[0],...patch};live.balances.a+=p.newParentAmount-p.oldParent.amount;
 },async getTransactions(account:string,since:string,until:string){assert.deepEqual([account,since,until],['a',p.oldParent.date,p.oldParent.date]);return structuredClone(live.transactions)}};
 const ports:SplitAmountPorts={async connect(){events.push('connect');return{api}},async snapshot(){return structuredClone(live)},async requireRun(){return structuredClone(ledger)},async readState(){return structuredClone(ledger)},async save(s){events.push('save');ledger=structuredClone(s)},async backup(){events.push('backup');return '/synthetic-backup'},async json(path){events.push(path)}};
 return {ports,events,get live(){return live},get ledger(){return ledger}};
}
test('native single and multi-child amount writes preserve identity and exact balance delta without a pending audit',async()=>{
 const {childId,newChildAmount,...base}=candidate;
 const multi:SplitAmountCandidate={...base,childAmounts:[{childId:'c0',newAmount:-110},{childId:'c1',newAmount:-220}],newParentAmount:-330};
 for(const p of [candidate,multi]){
  const f=fixture(p),before=structuredClone(f.live);assert.equal((await correctSplitAmount(p,false,f.ports)).action,'correct');assert.deepEqual(f.live,before);assert.deepEqual(f.ledger,{});assert.deepEqual(f.events,['connect','shutdown']);
  f.events.length=0;assert.equal((await correctSplitAmount(p,true,f.ports)).verified,true);
  const expected=structuredClone(before);expected.balances.a+=p.newParentAmount-p.oldParent.amount;expected.transactions[0].amount=p.newParentAmount;
  for(const edit of p.childAmounts??[{childId:p.childId,newAmount:p.newChildAmount}])expected.transactions[0].subtransactions.find(c=>c.id===edit.childId)!.amount=edit.newAmount!;
  assert.deepEqual(f.live,expected);assert(f.ledger.historicalSplitAmountCorrections?.p.verifiedAt);
  assert.deepEqual(f.events,['connect','backup','/synthetic-backup/split-amount-correction.json','sync','write','sync','shutdown','connect','/synthetic-backup/after.json','save','shutdown']);
  f.events.length=0;assert.equal((await correctSplitAmount(p,true,f.ports)).action,'existing');assert.deepEqual(f.events,['connect','shutdown']);
 }
});
test('native amount rejection preserves stored state and counters; child array order remains significant',async()=>{
 const invalidCurrency={...candidate,currency:'BAD' as SplitAmountCandidate['currency']};
 assert.throws(()=>classifySplitAmount(invalidCurrency,fixture(candidate).live,{}),{message:'The expression evaluated to a falsy value:\n\n  assert(BUDGETS[p.currency])\n'});
 for(const patch of [{newParentAmount:-351},{childId:'absent'},{evidence:''}]){
  const f=fixture(candidate),before=structuredClone(f.live);await assert.rejects(correctSplitAmount({...candidate,...patch},true,f.ports));assert.deepEqual(f.live,before);assert.deepEqual(f.ledger,{});assert.deepEqual(f.events,['connect','shutdown']);
 }
 const f=fixture(candidate);assert.equal(classifySplitAmount(candidate,f.live,{}).action,'correct');const reversed=structuredClone(f.live);reversed.transactions[0].subtransactions.reverse();assert.throws(()=>classifySplitAmount(candidate,reversed,{}),/Split identity mismatch/);
});
