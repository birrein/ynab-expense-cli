import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyPostingDates} from './transfer-posting-date-policy.ts';

type Transaction = {id:string;account:string;date:string;amount:number;payee:string;transfer_id:string;notes:string|null;[key:string]:unknown};
type Evidence = {receiptDate:string;originStatementDate:string;destinationStatementDate:string};
type Candidate = {historicalTransferPostingDates:boolean;currency:string;oldOrigin:Transaction;oldDestination:Transaction;originDate:string;destinationDate:string;receiptId:string;originStatementId:string;destinationStatementId?:string;evidence:string;bothStatementPostingDate?:Evidence;receiptBeforeHistorical?:boolean;priorTransferDateCorrection?:boolean;distinctTransferPeers?:Array<{oldOrigin:Transaction;oldDestination:Transaction;receiptId:string;evidence:string}>;historicalDateUnreliable?:boolean;destinationReceiptEvidence?:{receiptId:string;date:string};[key:string]:unknown};
type Snapshot = {accounts:Array<{id:string;closed?:boolean;offbudget?:boolean;[key:string]:unknown}>;payees:Array<{id:string;transfer_acct:string;[key:string]:unknown}>;transactions:Transaction[];[key:string]:unknown};
type Ledger = {transferDateCorrections?:Record<string,{status:string;candidate:Record<string,unknown>;backup?:string;verifiedAt?:string}>;transferPostingDateCorrections?:Record<string,{status:string;candidate:Candidate;backup?:string}>;[key:string]:unknown};
type Plan = {action:string;changedId?:string;changedIds?:string[];dailyImpact?:Array<{account:string;date:string;delta:number}>;planHash?:string};

const origin:Transaction={id:'origin',account:'checking',date:'2024-12-02',amount:-150000000,payee:'to-card',transfer_id:'destination',notes:null};
const destination:Transaction={id:'destination',account:'card',date:'2024-12-02',amount:150000000,payee:'to-checking',transfer_id:'origin',notes:null};
const base:Candidate={historicalTransferPostingDates:true,currency:'CLP',oldOrigin:origin,oldDestination:destination,originDate:'2024-12-02',destinationDate:'2024-11-29',receiptId:'1937a3c1ebc45fa3',originStatementId:'checking-statement',destinationStatementId:'card-statement',evidence:'The receipt and both statements uniquely establish the payment and different posting dates.'};
const snapshot:Snapshot={accounts:[{id:'checking'},{id:'card'}],payees:[{id:'to-card',transfer_acct:'card'},{id:'to-checking',transfer_acct:'checking'}],transactions:[origin,destination],balances:{checking:-150000000,card:150000000},categories:[],rules:[],schedules:[]};
const clone=<T,>(value:T):T=>structuredClone(value);
function common():Candidate{const p=clone(base);p.originDate=p.destinationDate='2024-12-05';p.bothStatementPostingDate={receiptDate:'2024-12-02',originStatementDate:'2024-12-05',destinationStatementDate:'2024-12-05'};return p}
function earlier():Candidate{const p=common();p.receiptBeforeHistorical=true;p.bothStatementPostingDate!.receiptDate='2024-12-01';return p}
function linked():Candidate{const p=clone(base);p.priorTransferDateCorrection=true;return p}
function priorLedger():Ledger{return{transferDateCorrections:{origin:{status:'complete',candidate:{historicalTransferDateCorrection:true,currency:'CLP',oldOrigin:{...origin,date:'2024-12-03'},oldDestination:{...destination,date:'2024-12-03'},newDate:'2024-12-02',receiptId:'1937a3c1ebc45fa3',statementFileId:'card-statement',evidence:'The original receipt and statements identify this payment uniquely.'},backup:'/original-backup',verifiedAt:'2026-11-08T00:00:00Z'}}}}
function peers():{p:Candidate;s:Snapshot}{const x={...origin,id:'peer-origin',account:'checking2',transfer_id:'peer-destination'},y={...destination,id:'peer-destination',payee:'to-checking2',transfer_id:'peer-origin'};const s=clone(snapshot);s.accounts.push({id:'checking2'});s.payees.push({id:'to-checking2',transfer_acct:'checking2'});s.transactions.push(x,y);const p={...clone(base),distinctTransferPeers:[{oldOrigin:x,oldDestination:y,receiptId:'191b5c3b69e232e2',evidence:'A separate provider receipt identifies the other source and the same destination.'}]};return{p,s}}
function manual():{p:Candidate;s:Snapshot}{const p=clone(base);p.oldOrigin.date=p.oldDestination.date='2024-12-24';p.originDate=p.destinationDate='2024-12-30';p.bothStatementPostingDate={receiptDate:'2024-12-30',originStatementDate:'2024-12-30',destinationStatementDate:'2024-12-30'};p.historicalDateUnreliable=true;const s=clone(snapshot);s.transactions=[clone(p.oldOrigin),clone(p.oldDestination)];return{p,s}}
function destinationReceipt():Candidate{const p=clone(base);delete p.destinationStatementId;p.originDate='2024-12-03';p.destinationDate='2024-12-02';p.destinationReceiptEvidence={receiptId:'19484a977d96c190',date:'2024-12-02'};return p}
function classify(p:Candidate,s:Snapshot=snapshot,l:Ledger={}):Plan{const before={p:clone(p),s:clone(s),l:clone(l)};const result=classifyPostingDates(p,s,l);assert.deepEqual({p,s,l},before,'classifier must not mutate its inputs');return result}
function rejection(p:Candidate,s:Snapshot=snapshot,l:Ledger={},message?:string):void{if(message===undefined)assert.throws(()=>classify(p,s,l));else assert.throws(()=>classify(p,s,l),(error:unknown)=>error instanceof assert.AssertionError&&(error.message===message||error.message.startsWith(message+'\n')))}

test('ordinary distinct-statement correction preserves the exact plan and canonical hash',()=>{
 const result=classify(clone(base));assert.deepEqual(result,{action:'correct',changedId:'destination',changedIds:['destination'],dailyImpact:[{account:'card',date:'2024-11-29',delta:150000000},{account:'card',date:'2024-11-30',delta:150000000},{account:'card',date:'2024-12-01',delta:150000000}],planHash:'6896e36406185f85d03382f326fbb8476cf475e05db78980c7992b329997b715'});
 const withActiveRun:Ledger={activeRun:{id:'volatile'}};assert.equal(classify(clone(base),snapshot,withActiveRun).planHash,result.planHash);
});
test('both-statement and one-day-earlier receipt modes retain exclusive evidence and exact impact',()=>{
 const commonResult=classify(common());assert.equal(commonResult.action,'correct');assert.deepEqual(commonResult.changedIds,['origin','destination']);assert.deepEqual(commonResult.dailyImpact,[{account:'checking',date:'2024-12-02',delta:150000000},{account:'checking',date:'2024-12-03',delta:150000000},{account:'checking',date:'2024-12-04',delta:150000000},{account:'card',date:'2024-12-02',delta:-150000000},{account:'card',date:'2024-12-03',delta:-150000000},{account:'card',date:'2024-12-04',delta:-150000000}]);assert.match(commonResult.planHash!,/^[a-f0-9]{64}$/);
 const result=classify(earlier());assert.deepEqual(result.changedIds,['origin','destination']);assert.equal(result.dailyImpact?.length,6);
 for(const mutate of [(p:Candidate)=>p.receiptBeforeHistorical=false,(p:Candidate)=>delete p.bothStatementPostingDate,(p:Candidate)=>{p.bothStatementPostingDate!.receiptDate='2024-11-30'},(p:Candidate)=>p.historicalDateUnreliable=true,(p:Candidate)=>p.priorTransferDateCorrection=true,(p:Candidate)=>p.distinctTransferPeers=[]]){const p=earlier();mutate(p);assert.throws(()=>classifyPostingDates(p,snapshot,{}))}
});
test('linked prior correction requires the exact completed audit; existing result omits plan fields',()=>{
 const p=linked(),ledger=priorLedger();assert.equal(classify(p,snapshot,ledger).action,'correct');rejection(p,snapshot,{},'Prior audit required');ledger.transferDateCorrections!.origin!.status='pending';rejection(p,snapshot,ledger,'Prior audit pending');
 const existingLedger:Ledger={transferPostingDateCorrections:{origin:{status:'complete',candidate:clone(base),backup:'/backup'}}};const after=clone(snapshot);after.transactions[1]!.date=base.destinationDate;assert.deepEqual(classify(clone(base),after,existingLedger),{action:'existing',changedIds:['destination']});
});
test('distinct peer transfers require complete reciprocal peer and collision coverage',()=>{
 const {p,s}=peers();assert.equal(classify(p,s).action,'correct');rejection(clone(base),s,{},'Possible duplicate transfer or invalid peer coverage');const extra=clone(s);extra.transactions.push({...p.distinctTransferPeers![0].oldDestination,id:'undeclared'});rejection(p,extra,{},'Possible duplicate transfer or invalid peer coverage');
});
test('manual historical-date mode requires matching receipt/statements and exact date impact',()=>{
 const {p,s}=manual(),result=classify(p,s);assert.deepEqual(result.changedIds,['origin','destination']);assert.equal(result.dailyImpact?.length,12);for(const mutate of [(x:Candidate)=>delete x.historicalDateUnreliable,(x:Candidate)=>x.historicalDateUnreliable=false,(x:Candidate)=>{x.bothStatementPostingDate!.receiptDate='2024-12-24'},(x:Candidate)=>x.originDate=x.destinationDate='2025-01-01']){const q=manual();mutate(q.p);assert.throws(()=>classifyPostingDates(q.p,q.s,{}))}
});
test('destination receipt mode is exclusive and leaves destination leg unchanged',()=>{
 const p=destinationReceipt(),result=classify(p);assert.deepEqual(result.changedIds,['origin']);assert.deepEqual(result.dailyImpact,[{account:'checking',date:'2024-12-02',delta:150000000}]);const extra=clone(p);extra.destinationStatementId='duplicate-statement';rejection(extra,snapshot,{},'Unexpected candidate fields');const date=clone(p);date.destinationReceiptEvidence!.date='2024-12-03';rejection(date,snapshot,{},'Destination receipt date differs');
});
test('collision, ownership, reciprocal snapshots, and malformed dates reject without mutation',()=>{
 const competitor=clone(snapshot);competitor.transactions.push({...origin,id:'competitor',transfer_id:'other'});rejection(clone(base),competitor,{},'Possible duplicate transfer or invalid peer coverage');rejection(clone(base),snapshot,{records:{x:{transactionId:'destination'}}},'Ledger ownership conflict');const bad=clone(base);bad.originDate='2024-02-30';rejection(bad,snapshot,{},'Invalid date');
});
test('preserves first guard diagnostics and implicit assertion metadata',()=>{
 const malformed={...clone(base),unexpected:true};rejection(malformed,snapshot,{},'Unexpected candidate fields');const missing={...clone(base),oldOrigin:null as unknown as Transaction};rejection(missing,snapshot,{},'Distinct legs required');
});

test('only activeRun is excluded from the ledger digest',()=>{
 const plain=classify(clone(base)).planHash;
 assert.equal(classify(clone(base),snapshot,{activeRun:{id:'volatile'}}).planHash,plain);
 const stable:Ledger={records:{}};
 const digest=classify(clone(base),snapshot,stable).planHash;
 assert.equal(digest,'9a13ec50fa35c81235200d3a39d2d1759de63fe1e2290916e4bfe66ab0387627');
 assert.notEqual(digest,plain);
 assert.equal(classify(clone(base),snapshot,{...stable,activeRun:{id:'volatile'}}).planHash,digest);
});

test('linked pending audit preserves exact assertion metadata',()=>{
 const l=priorLedger();
 l.transferDateCorrections!.origin!.status='pending';
 assert.throws(()=>classify(linked(),snapshot,l),{
  name:'AssertionError',code:'ERR_ASSERTION',
  message:"Prior audit pending\n+ actual - expected\n\n+ 'pending'\n- 'complete'\n",
  actual:'pending',expected:'complete',operator:'strictEqual',generatedMessage:false,
 });
});

test('completed audit requires the corrected snapshot',()=>{
 const l:Ledger={transferPostingDateCorrections:{origin:{status:'complete',candidate:clone(base),backup:'/backup'}}};
 rejection(clone(base),snapshot,l,'Completed transfer differs');
 const after=clone(snapshot);after.transactions[1]!.date=base.destinationDate;
 assert.deepEqual(classify(clone(base),after,l),{action:'existing',changedIds:['destination']});
});

test('malformed containers preserve receiver diagnostics and rejected inputs',()=>{
 for(const [field,message] of [
  ['accounts','s.accounts.some is not a function'],
  ['payees','s.payees.filter is not a function'],
  ['transactions','s.transactions is not iterable'],
 ] as const){
  const s=clone(snapshot);(s as unknown as Record<string,unknown>)[field]={};const before=clone(s);
  assert.throws(()=>classifyPostingDates(clone(base),s,{}),{name:'TypeError',message});
  assert.deepEqual(s,before);
 }
 for(const [field,member] of [['records','transactionId'],['cashflows','id']] as const){
  const l={[field]:{entry:null}},before=clone(l);
  assert.throws(()=>classifyPostingDates(clone(base),snapshot,l),{
   name:'TypeError',message:`Cannot read properties of null (reading '${member}')`,
  });
  assert.deepEqual(l,before);
 }
});

test('destination receipts remain protected by dynamic ledger fields',()=>{
 const p=destinationReceipt();
 for(const source of [p.receiptId,p.destinationReceiptEvidence!.receiptId]){
  const l={futureOperation:{source}},before=clone(l);
  assert.throws(()=>classifyPostingDates(p,snapshot,l),{
   name:'AssertionError',code:'ERR_ASSERTION',message:'Receipt already used in ledger',
   actual:false,expected:true,operator:'==',generatedMessage:false,
  });
  assert.deepEqual(l,before);
 }
 const plain=classify(p).planHash;
 assert.equal(classify(p,snapshot,{activeRun:{source:p.receiptId}}).planHash,plain);
 assert.notEqual(classify(p,snapshot,{runs:{source:p.receiptId}}).planHash,plain);
});

test('ledger reads stay ordered and common results retain own undefined changedId',()=>{
 const reads:string[]=[];
 const l=Object.defineProperties({},Object.fromEntries([
  ['transferDateCorrections','prior',undefined],['transferPostingDateCorrections','posting',undefined],
  ['records','records',{}],['cashflows','cashflows',{}],['activeRun','activeRun',{id:'volatile'}],
 ].map(([key,label,value])=>[key as string,{enumerable:true,get(){reads.push(label as string);return value}}])));
 const result=classifyPostingDates(common(),snapshot,l);
 assert.deepEqual(reads,['prior','posting','records','records','cashflows','prior','posting','records','cashflows','activeRun']);
 assert(result.action==='correct');
 assert.deepEqual(Object.keys(result),['action','changedId','changedIds','dailyImpact','planHash']);
 assert(Object.hasOwn(result,'changedId'));assert.equal(result.changedId,undefined);
 assert.deepEqual(result.changedIds,['origin','destination']);
});
