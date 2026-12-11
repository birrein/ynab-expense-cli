import test from 'node:test';
import assert from 'node:assert/strict';
import {correctHistoricalAmount} from './actual-runtime/application/historical-amount-operations.ts';
import {classifyHistoricalAmount} from './actual-runtime/domain/historical-amount-policy.ts';
import {classifyInstallmentDate} from './actual-runtime/domain/installment-date-policy.ts';
import {amendInstallmentDate} from './actual-runtime/application/installment-date-operations.ts';

const t=(id,n,date,amount=-10000)=>({id,account:'account',date,amount,payee:'merchant',category:'cat',notes:`Camera ${n}/3 #cuotas`,imported_id:null,is_parent:false,is_child:false,parent_id:null,transfer_id:null,subtransactions:[],reconciled:false,cleared:false,schedule:null,starting_balance_flag:false,tombstone:false});
function fixture(){
 const prev=t('prev',1,'2024-01-28'),old=t('target',2,'2024-02-28'),next=t('next',3,'2024-03-28');
 const amount={historicalExpenseAmountCorrection:true,currency:'CLP',oldTransaction:old,newAmount:-10100,statementId:'statement_target',statementSeries:{purchaseStatementId:'statement_original',number:2,total:3,previous:prev,next},evidence:'Original and target statements were independently examined for this purchase.'};
 const changed={...old,amount:amount.newAmount};
 const date={historicalInstallmentDateCorrection:true,currency:'CLP',oldTransaction:changed,previous:prev,next,number:2,total:3,newDate:'2024-02-19',statementFileId:'statement_target',purchaseStatementFileId:'statement_original',evidence:'Original and target statements were independently examined for this purchase.'};
 const final={...changed,date:date.newDate};
 const ledger={historicalExpenseAmountCorrections:{target:{candidate:amount,verifiedAt:'2026-01-01T00:00:00.000Z',backup:'/backup/amount'}},historicalInstallmentDateCorrections:{target:{candidate:date,status:'complete',verifiedAt:'2026-01-02T00:00:00.000Z',backup:'/backup/date'}}};
 const snapshot={transactions:[prev,final,next],accounts:[{id:'account'}],categories:[{id:'cat'}],payees:[{id:'merchant'}]};
 return {amount,date,prev,next,final,ledger,snapshot};
}
test('completed amount retry follows a later exact verified date audit',()=>{
 const {amount,snapshot,ledger}=fixture();assert.equal(classifyHistoricalAmount(amount,snapshot,ledger).action,'existing');
});
test('completed receipt-backed installment amount retry follows a later date audit',()=>{
 const {amount,snapshot,ledger}=fixture();delete amount.statementSeries;amount.receiptId='19e7168eca723238';ledger.historicalExpenseAmountCorrections.target.candidate=structuredClone(amount);
 assert.equal(classifyHistoricalAmount(amount,snapshot,ledger).action,'existing');
});
test('completed retries follow a later exact verified neighbor change',()=>{
 const {amount,date,prev,snapshot,ledger}=fixture();let corrected={...prev,amount:-10100};snapshot.transactions[0]=corrected;
 ledger.historicalExpenseAmountCorrections.prev={candidate:{historicalExpenseAmountCorrection:true,currency:'CLP',oldTransaction:prev,newAmount:-10100},verifiedAt:'2026-01-03T00:00:00.000Z',backup:'/backup/prev'};
 assert.equal(classifyHistoricalAmount(amount,snapshot,ledger).action,'existing');assert.equal(classifyInstallmentDate(date,snapshot,ledger).action,'existing');
});
test('completed date retry follows a subsequent exact amount audit',()=>{
 const x=fixture(),original=x.amount.oldTransaction;
 x.date.oldTransaction=structuredClone(original);
 x.ledger.historicalInstallmentDateCorrections.target.candidate=structuredClone(x.date);
 x.ledger.historicalInstallmentDateCorrections.target.verifiedAt='2026-01-01T00:00:00.000Z';
 const afterDate={...original,date:x.date.newDate};
 x.ledger.historicalExpenseAmountCorrections.target.candidate.oldTransaction=afterDate;
 x.ledger.historicalExpenseAmountCorrections.target.verifiedAt='2026-01-02T00:00:00.000Z';
 assert.equal(classifyInstallmentDate(x.date,x.snapshot,x.ledger).action,'existing');
});
test('completed retry refuses a changed candidate or incomplete original audit',()=>{
 for(const mutate of [
  x=>{x.ledger.historicalExpenseAmountCorrections.target.candidate.evidence='different'},
  x=>{x.ledger.historicalExpenseAmountCorrections.target.status='pending'},
  x=>{x.ledger.historicalExpenseAmountCorrections.target.backup=''},
  x=>{x.ledger.historicalInstallmentDateCorrections.target.status='pending'},
  x=>{x.ledger.historicalInstallmentDateCorrections.target.backup=''},
 ]){const x=fixture();mutate(x);assert.throws(()=>classifyHistoricalAmount(x.amount,x.snapshot,x.ledger));}
});
test('chained retry rejects pending, nonchronological or changed snapshots',()=>{
 for(const mutate of [
  x=>{x.ledger.historicalInstallmentDateCorrections.target.status='pending'},
  x=>{x.ledger.historicalInstallmentDateCorrections.target.verifiedAt='2025-01-01T00:00:00.000Z'},
  x=>{x.ledger.historicalInstallmentDateCorrections.target.backup=''},
  x=>{x.snapshot.transactions[1].notes+=' unaudited'},
  x=>{x.ledger.historicalInstallmentDateCorrections.target.candidate.currency='USD'},
 ]){const x=fixture();mutate(x);assert.throws(()=>classifyHistoricalAmount(x.amount,x.snapshot,x.ledger));}
});
test('new amount and date corrections reject stale neighbor snapshots despite prior audits',()=>{
 const x=fixture();delete x.ledger.historicalExpenseAmountCorrections.target;delete x.ledger.historicalInstallmentDateCorrections.target;
 x.snapshot.transactions[1]=structuredClone(x.amount.oldTransaction);x.snapshot.transactions[0]={...x.prev,amount:-10100};
 x.ledger.historicalExpenseAmountCorrections.prev={candidate:{historicalExpenseAmountCorrection:true,currency:'CLP',oldTransaction:x.prev,newAmount:-10100},verifiedAt:'2026-01-03T00:00:00.000Z',backup:'/backup/prev'};
 assert.throws(()=>classifyHistoricalAmount(x.amount,x.snapshot,x.ledger));assert.throws(()=>classifyInstallmentDate(x.date,x.snapshot,x.ledger));
});
test('completed chained operations do not back up or write on commit retry',async()=>{
 const x=fixture();let writes=0,backups=0;
 const api={async shutdown(){},async updateTransaction(){writes++}};
 const d={async requireRun(){return structuredClone(x.ledger)},async connect(){return{api}},async snapshot(){return structuredClone(x.snapshot)},async backup(){backups++;throw Error('unexpected backup')}};
 assert.equal((await correctHistoricalAmount(x.amount,true,d)).action,'existing');
 assert.equal((await amendInstallmentDate(x.date,true,d)).action,'existing');
 assert.equal(writes,0);assert.equal(backups,0);
});
test('later neighbor mutation fails without a matching complete audit',()=>{
 const x=fixture();x.snapshot.transactions[0]={...x.prev,amount:-10100};
 for(const bad of [undefined,{status:'pending',candidate:{historicalExpenseAmountCorrection:true,currency:'CLP',oldTransaction:x.prev,newAmount:-10100},verifiedAt:'2026-01-03T00:00:00.000Z',backup:'/backup/prev'}]){
  if(bad)x.ledger.historicalExpenseAmountCorrections.prev=bad;
  assert.throws(()=>classifyHistoricalAmount(x.amount,x.snapshot,x.ledger));
  assert.throws(()=>classifyInstallmentDate(x.date,x.snapshot,x.ledger));
 }
});

import {assertAuditedLineage as lineagePublicHelper} from './actual-runtime/domain/shared-installment-lineage-policy.ts';

const lineageContractTransaction=(id,n,date,amount=-10000)=>({
 id,account:'account',date,amount,payee:'merchant',category:'cat',
 notes:`Camera ${n}/3 #cuotas`,imported_id:null,is_parent:false,
 is_child:false,parent_id:null,transfer_id:null,subtransactions:[],
 reconciled:false,cleared:false,schedule:null,
 starting_balance_flag:false,tombstone:false,
});
function lineageContractFixture(order='amount-date',neighbor=false){
 const prev=lineageContractTransaction('prev',1,'2024-01-28'),
 old=lineageContractTransaction('target',2,'2024-02-28'),
 next=lineageContractTransaction('next',3,'2024-03-28');
 const amount={
  historicalExpenseAmountCorrection:true,currency:'CLP',
  oldTransaction:structuredClone(old),newAmount:-10100,
  statementId:'statement_target',
  statementSeries:{
   purchaseStatementId:'statement_original',number:2,total:3,
   previous:structuredClone(prev),next:structuredClone(next),
  },
  evidence:'Original and target statements were independently examined for this purchase.',
 };
 const date={
  historicalInstallmentDateCorrection:true,currency:'CLP',
  oldTransaction:structuredClone(old),previous:structuredClone(prev),
  next:structuredClone(next),number:2,total:3,newDate:'2024-02-19',
  statementFileId:'statement_target',
  purchaseStatementFileId:'statement_original',evidence:amount.evidence,
 };
 if(order==='amount-date')date.oldTransaction.amount=amount.newAmount;
 else amount.oldTransaction.date=date.newDate;
 const final={...old,amount:amount.newAmount,date:date.newDate};
 const ledger={
  historicalExpenseAmountCorrections:{target:{
   candidate:structuredClone(amount),
   verifiedAt:order==='amount-date'
    ?'2026-01-01T00:00:00.000Z':'2026-01-02T00:00:00.000Z',
   backup:'/backup/amount',
  }},
  historicalInstallmentDateCorrections:{target:{
   candidate:structuredClone(date),status:'complete',
   verifiedAt:order==='amount-date'
    ?'2026-01-02T00:00:00.000Z':'2026-01-01T00:00:00.000Z',
   backup:'/backup/date',
  }},
 };
 const snapshot={
  transactions:[prev,final,next],accounts:[{id:'account'}],
  categories:[{id:'cat'}],payees:[{id:'merchant'}],
  balances:{account:-30100},rules:[],schedules:[],
 };
 if(neighbor){
  const mid={...prev,...(order==='amount-date'
   ?{amount:-10200}:{date:'2024-01-20'})};
  snapshot.transactions[0]={...prev,amount:-10200,date:'2024-01-20'};
  ledger.historicalExpenseAmountCorrections.prev={
   candidate:{
    historicalExpenseAmountCorrection:true,currency:'CLP',
    oldTransaction:structuredClone(order==='amount-date'?prev:mid),
    newAmount:-10200,
   },
   verifiedAt:order==='amount-date'
    ?'2026-01-03T00:00:00.000Z':'2026-01-04T00:00:00.000Z',
   backup:'/backup/prev-amount',
  };
  ledger.historicalInstallmentDateCorrections.prev={
   candidate:{
    historicalInstallmentDateCorrection:true,currency:'CLP',
    oldTransaction:structuredClone(order==='amount-date'?mid:prev),
    newDate:'2024-01-20',
   },
   verifiedAt:order==='amount-date'
    ?'2026-01-04T00:00:00.000Z':'2026-01-03T00:00:00.000Z',
   status:'complete',backup:'/backup/prev-date',
  };
  snapshot.balances.account-=200;
 }
 return {amount,date,prev,next,final,ledger,snapshot};
}

test('both public completed retries accept exact two-link neighbors in either order without effects',async()=>{
 for(const order of ['amount-date','date-amount']){
  const x=lineageContractFixture(order,true),before=structuredClone(x);
  assert.deepEqual(classifyHistoricalAmount(x.amount,x.snapshot,x.ledger),{
   action:'existing',id:'target',oldAmount:-10000,newAmount:-10100,
  });
  assert.deepEqual(classifyInstallmentDate(x.date,x.snapshot,x.ledger),{
   action:'existing',id:'target',oldDate:'2024-02-28',newDate:'2024-02-19',
  });
  for(const commit of [false,true])
  for(const [candidate,execute]of [
   [x.amount,correctHistoricalAmount],[x.date,amendInstallmentDate],
  ]){
   const events=[];
   const d={
    async readState(){events.push('read');return structuredClone(x.ledger)},
    async requireRun(){events.push('require');return structuredClone(x.ledger)},
    async connect(){
     events.push('connect');
     return {api:{
      async shutdown(){events.push('shutdown')},
      async updateTransaction(){assert.fail('retry wrote')},
     }};
    },
    async snapshot(){events.push('snapshot');return structuredClone(x.snapshot)},
    async backup(){assert.fail('retry backed up')},
    async save(){assert.fail('retry saved')},
   };
   assert.equal((await execute(candidate,commit,d)).action,'existing');
   assert.deepEqual(events,[
    commit?'require':'read','connect','snapshot','shutdown',
   ]);
  }
  assert.deepEqual(x,before);
 }
});

test('both public retries reject a second neighbor link that is not the exact intermediate clone',()=>{
 for(const order of ['amount-date','date-amount']){
  const x=lineageContractFixture(order,true);
  const map=order==='amount-date'
   ?'historicalInstallmentDateCorrections'
   :'historicalExpenseAmountCorrections';
  x.ledger[map].prev.candidate.oldTransaction.notes+=' unaudited';
  const before=structuredClone(x);
  for(const [candidate,classify]of [
   [x.amount,classifyHistoricalAmount],[x.date,classifyInstallmentDate],
  ]){
   assert.throws(()=>classify(candidate,x.snapshot,x.ledger),e=>{
    assert.equal(e.name,'AssertionError');
    assert.equal(e.code,'ERR_ASSERTION');
    assert.equal(e.message,
     'Neighbor changed: missing or ambiguous verified link\n\n0 !== 1\n');
    assert.equal(e.actual,0);
    assert.equal(e.expected,1);
    assert.equal(e.operator,'strictEqual');
    return true;
   });
   assert.deepEqual(x,before);
  }
 }
});

test('public lineage fast path precedes cloning and used maps still read candidate then verifiedAt',()=>{
 const o={id:'x',amount:-1000,date:'2024-01-01',uncloneable(){}};
 assert.equal(lineagePublicHelper(
  o,{...o},
  new Proxy({},{get(){assert.fail('fast path read ledger')}}),
  'CLP','bad','retry',
 ),undefined);
 const original={id:'x',amount:-1000,date:'2024-01-01'},
 middle={...original,amount:-1100},
 current={...middle,date:'2024-01-02'},events=[];
 let reads=0;
 const amount={
  candidate:{
   historicalExpenseAmountCorrection:true,currency:'CLP',
   oldTransaction:original,newAmount:-1100,
  },
  verifiedAt:'2026-01-01T00:00:00.000Z',backup:'/backup/amount',
 };
 const used={
  get candidate(){events.push('used candidate');return amount.candidate},
  get verifiedAt(){events.push('used time');throw Error('used audit getter')},
 };
 const ledger={
  get historicalExpenseAmountCorrections(){
   return {x:++reads===1?amount:used};
  },
  historicalInstallmentDateCorrections:{x:{
   candidate:{
    historicalInstallmentDateCorrection:true,currency:'CLP',
    oldTransaction:middle,newDate:'2024-01-02',
   },
   status:'complete',backup:'/backup/date',
   verifiedAt:'2026-01-02T00:00:00.000Z',
  }},
 };
 assert.throws(()=>lineagePublicHelper(
  original,current,ledger,'CLP','2025-01-01T00:00:00.000Z','retry',
 ),{name:'Error',message:'used audit getter'});
 assert.deepEqual(events,['used candidate','used time']);
 assert.deepEqual(original,{id:'x',amount:-1000,date:'2024-01-01'});
});
