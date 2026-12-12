import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyPaymentTransfer} from './actual-runtime/domain/payment-transfer-policy.ts';
import {classifyHistoricalCreditTransfer} from './actual-runtime/domain/historical-credit-transfer-policy.ts';
import {convertPaymentTransfer} from './actual-runtime/adapters/payment-transfer-adapter.ts';
import {convertHistoricalCreditTransfer} from './actual-runtime/adapters/historical-credit-transfer-adapter.ts';
const p={paymentTransferConversion:true,currency:'CLP',transactionId:'t',account:'a',destination:'b',date:'2026-07-02',statementDate:'2026-07-03',amount:-100,oldPayee:'ordinary',oldCategory:'cat',importedId:'source',oldNotes:'original',driveFileIds:['file-one-123','file-two-456'],evidence:'Both statements show principal payment.'};
const s={accounts:[{id:'a'},{id:'b'}],payees:[{id:'to-a',transfer_acct:'a'},{id:'to-b',transfer_acct:'b'}],categories:[],rules:[],schedules:[],balances:{a:-100,b:0},transactions:[{id:'t',account:'a',date:p.date,amount:p.amount,payee:p.oldPayee,category:p.oldCategory,imported_id:p.importedId,notes:p.oldNotes,transfer_id:null}]};
test('plans exact historical payment and rejects conflicting destination',()=>{assert.equal(classifyPaymentTransfer(p,s,{}).action,'convert');const x=structuredClone(s);x.transactions.push({id:'x',account:'b',date:p.date,amount:100});assert.throws(()=>classifyPaymentTransfer(p,x,{}),/duplicate/i)});
test('rejects altered identity, source, ledger and posting date',()=>{for(const patch of [{oldNotes:'different'},{statementDate:'2026-07-05'},{driveFileIds:['one']},{importedId:'bad'}])assert.throws(()=>classifyPaymentTransfer({...p,...patch},s,{}));assert.throws(()=>classifyPaymentTransfer(p,s,{records:{id:{transactionId:'t'}}}),/ledger/i)});
test('backup, convert, verify all data, audit and retry',async()=>{let live=structuredClone(s),ledger={},events=[];const api={async sync(){},async shutdown(){},async updateTransaction(id,patch){events.push('write');Object.assign(live.transactions[0],patch,{transfer_id:'leg'});live.transactions.push({id:'leg',account:'b',date:p.date,amount:100,payee:'to-a',category:null,imported_id:null,notes:p.oldNotes,transfer_id:'t'});live.balances.b=100}};let d={async connect(){return {api}},async snapshot(){return structuredClone(live)},async readState(){return structuredClone(ledger)},async requireRun(){return structuredClone(ledger)},async backup(){events.push('backup');return '/backup'},async json(){},async save(v){ledger=structuredClone(v)}};let r=await convertPaymentTransfer(p,true,d);assert(r.verified);assert.deepEqual(events,['backup','write']);assert.equal(r.legId,'leg');r=await convertPaymentTransfer(p,true,d);assert(r.verified);assert.deepEqual(events,['backup','write']);});
test('unaudited converted transaction fails closed',()=>{let x=structuredClone(s);Object.assign(x.transactions[0],{payee:'to-b',category:null,transfer_id:'leg'});assert.throws(()=>classifyPaymentTransfer(p,x,{}),/audit/i)});

const creditFixture=()=>{
 const old={id:'old-credit',account:'b',date:'2025-03-03',amount:10000000,payee:null,category:null,notes:'Pending origin',imported_id:null,transfer_id:null,cleared:false,reconciled:false};
 return {p:{historicalCreditTransferConversion:true,currency:'CLP',oldTransaction:old,originAccount:'a',receiptMessageId:'abcdef1234567890',statementFileId:'statement123',notes:'Own transfer\nhttps://mail.google.com/mail/u/0/#all/abcdef1234567890\nhttps://drive.google.com/file/d/statement123/view',evidence:'Sender receipt and receiving bank statement were independently reviewed.'},s:{...structuredClone(s),transactions:[structuredClone(old)],balances:{a:0,b:10000000}},ledger:{}};
};
test('native historical incoming transfer classifier returns the exact conversion plan',()=>{const {p,s,ledger}=creditFixture();assert.deepEqual(classifyHistoricalCreditTransfer(p,s,ledger),{action:'convert',id:'old-credit',newPayee:'to-a'})});
test('incoming transfer rejects identity, source, duplication and pending audit',()=>{for(const mutate of [
 ({p})=>p.receiptMessageId='bad',({p})=>p.statementFileId='bad',({p})=>p.notes='missing links',({p})=>p.originAccount='b',({s})=>s.transactions[0].notes='changed',({s})=>s.transactions.push({id:'elsewhere',account:'a',date:'2024-01-01',amount:-1,notes:'https://mail.google.com/mail/u/0/#all/abcdef1234567890'}),({s})=>s.transactions[0].cleared=true,({s})=>s.transactions.push({id:'duplicate',account:'a',date:'2025-03-03',amount:-10000000}),({ledger})=>ledger.historicalCreditTransferConversions={'old-credit':{status:'pending'}},({ledger})=>ledger.records={'abcdef1234567890':{transactionId:'other'}},({ledger})=>ledger.cashflows={'bank:other':{id:'other',sourceIds:['abcdef1234567890']}}
 ]){const x=creditFixture();mutate(x);assert.throws(()=>classifyHistoricalCreditTransfer(x.p,x.s,x.ledger))}});
test('pending conversion audit takes precedence over conflicting receipt ownership without mutation',()=>{
 const x=creditFixture();x.ledger.historicalCreditTransferConversions={[x.p.oldTransaction.id]:{status:'pending'}};x.ledger.records={[x.p.receiptMessageId]:{transactionId:'other'}};const before=structuredClone(x);
 assert.throws(()=>classifyHistoricalCreditTransfer(x.p,x.s,x.ledger),error=>{assert.equal(error.name,'AssertionError');assert.equal(error.code,'ERR_ASSERTION');assert.equal(error.actual,'pending');assert.equal(error.expected,'complete');assert.equal(error.operator,'strictEqual');assert.equal(error.generatedMessage,false);assert(error.message.startsWith('Pending conversion requires investigation\n'));return true});
 assert.deepEqual(x,before);
});

test('origin duplicate window includes four days and excludes five-day child rows',()=>{
 const x=creditFixture(),old=x.p.oldTransaction,day=Date.parse(old.date+'T00:00:00Z'),child={id:'nearby-child',account:x.p.originAccount,date:new Date(day-4*86400000).toISOString().slice(0,10),amount:-old.amount,is_child:true};x.s.transactions.push(child);const before=structuredClone(x);
 assert.throws(()=>classifyHistoricalCreditTransfer(x.p,x.s,x.ledger),error=>{assert.equal(error.name,'AssertionError');assert.equal(error.message,'Possible duplicate origin');assert.equal(error.actual,false);assert.equal(error.expected,true);assert.equal(error.operator,'==');assert.equal(error.code,'ERR_ASSERTION');assert.equal(error.generatedMessage,false);return true});
 assert.deepEqual(x,before);
 const outside=creditFixture(),outsideDay=Date.parse(outside.p.oldTransaction.date+'T00:00:00Z');outside.s.transactions.push({...child,date:new Date(outsideDay-5*86400000).toISOString().slice(0,10)});const outsideBefore=structuredClone(outside);const originPayee=outside.s.payees.find(payee=>payee.transfer_acct===outside.p.originAccount)?.id;assert.equal(typeof originPayee,'string');
 assert.deepEqual(classifyHistoricalCreditTransfer(outside.p,outside.s,outside.ledger),{action:'convert',id:outside.p.oldTransaction.id,newPayee:originPayee});assert.deepEqual(outside,outsideBefore);
});

test('completed conversion accepts extra leg metadata but rejects own undefined credit fields',()=>{
 const x=creditFixture(),old=x.p.oldTransaction,originPayee=x.s.payees.find(payee=>payee.transfer_acct===x.p.originAccount)?.id,creditAccountPayee=x.s.payees.find(payee=>payee.transfer_acct===old.account)?.id;assert.equal(typeof originPayee,'string');assert.equal(typeof creditAccountPayee,'string');
 const credit={...old,payee:originPayee,category:null,notes:x.p.notes,transfer_id:'leg'};const leg={id:'leg',account:x.p.originAccount,date:old.date,amount:-old.amount,payee:creditAccountPayee,category:null,imported_id:null,notes:x.p.notes,transfer_id:old.id,is_child:true};x.s.transactions=[credit,leg];x.ledger.historicalCreditTransferConversions={[old.id]:{status:'complete',candidate:structuredClone(x.p),legId:'leg'}};const before=structuredClone(x);
 assert.deepEqual(classifyHistoricalCreditTransfer(x.p,x.s,x.ledger),{action:'existing',id:old.id,legId:'leg',newPayee:originPayee});assert.deepEqual(x,before);
 x.s.transactions[0].extra=undefined;const malformedBefore=structuredClone(x);
 assert.throws(()=>classifyHistoricalCreditTransfer(x.p,x.s,x.ledger),error=>{assert.equal(error.name,'AssertionError');assert.equal(error.code,'ERR_ASSERTION');assert.equal(error.operator,'deepStrictEqual');assert.equal(error.generatedMessage,false);assert(error.message.startsWith('Converted credit differs\n'));assert.equal(Object.hasOwn(error.actual,'extra'),true);assert.equal(error.actual.extra,undefined);assert.equal(Object.hasOwn(error.expected,'extra'),false);return true});
 assert.deepEqual(x,malformedBefore);
});

test('incoming transfer backs up, audits pending, converts once and verifies retry',async()=>{const {p,s}=creditFixture();let live=structuredClone(s),ledger={},events=[];let api={async sync(){},async shutdown(){},async updateTransaction(id,patch){assert.equal(ledger.historicalCreditTransferConversions[id].status,'pending');events.push('write');Object.assign(live.transactions[0],patch,{transfer_id:'leg'});live.transactions.push({id:'leg',account:'a',date:p.oldTransaction.date,amount:-p.oldTransaction.amount,payee:'to-b',category:null,imported_id:null,notes:p.notes,transfer_id:id});live.balances.a=-10000000}};const d={async connect(){return{api}},async snapshot(){return structuredClone(live)},async readState(){return structuredClone(ledger)},async requireRun(){return structuredClone(ledger)},async backup(){events.push('backup');return'/backup'},async json(){},async save(x){ledger=structuredClone(x)}};assert((await convertHistoricalCreditTransfer(p,true,d)).verified);assert.equal(ledger.historicalCreditTransferConversions[p.oldTransaction.id].status,'complete');assert((await convertHistoricalCreditTransfer(p,true,d)).verified);assert.deepEqual(events,['backup','write'])});

test('independent execution preserves receivers, live budget reads and complete-audit retry', async () => {
 const convert=convertHistoricalCreditTransfer;
 const {BUDGETS}=await import('./actual-runtime/domain/daily-policy.ts');
 const {p,s}=creditFixture();let live=structuredClone(s),ledger={sentinel:{notes:'keep'}},pending,reads=0,backups=0,writes=0,saves=0;
 const descriptor=Object.getOwnPropertyDescriptor(BUDGETS.CLP,'syncId');
 Object.defineProperty(BUDGETS.CLP,'syncId',{configurable:true,get(){return `sync-${++reads}`}});
 let d;const api=Object.create({async sync(){assert.equal(this,api)},async shutdown(){assert.equal(this,api)},async updateTransaction(id,patch){assert.equal(this,api);writes++;pending=ledger.historicalCreditTransferConversions[id];assert.equal(pending.status,'pending');assert.equal(pending.candidate,p);assert.deepEqual(patch,{payee:'to-a',category:null,notes:p.notes});Object.assign(live.transactions[0],patch,{transfer_id:'leg'});live.transactions.push({id:'leg',account:'a',date:p.oldTransaction.date,amount:-p.oldTransaction.amount,payee:'to-b',category:null,imported_id:null,notes:p.notes,transfer_id:id});live.balances.a=-p.oldTransaction.amount}});
 d=Object.create({async requireRun(){assert.equal(this,d);if(pending)pending.extra='retain';return ledger},async connect(id){assert.equal(this,d);assert.equal(id,`sync-${reads}`);return {api}},async snapshot(a){assert.equal(this,d);assert.equal(a,api);return structuredClone(live)},async backup(){assert.equal(this,d);backups++;return '/backup'},async json(){assert.equal(this,d)},async save(value){assert.equal(this,d);assert.equal(value,ledger);saves++}});
 Object.defineProperty(d,'budgets',{get(){throw Error('unused port read')}});
 try{
  assert.equal(convert.length,3);const result=await convert(p,true,d);assert.equal(result.verified,true);assert.equal(reads,2);assert.equal(ledger.historicalCreditTransferConversions[p.oldTransaction.id].extra,'retain');assert.notEqual(ledger.historicalCreditTransferConversions[p.oldTransaction.id],pending);assert.deepEqual(ledger.sentinel,{notes:'keep'});
  delete ledger.historicalCreditTransferConversions[p.oldTransaction.id].backup;const bytes=JSON.stringify(ledger);const retry=await convert(p,true,d);assert.equal(retry.action,'existing');assert.equal(Object.hasOwn(retry,'backup'),true);assert.equal(retry.backup,undefined);assert.equal(reads,3);assert.equal(backups,1);assert.equal(writes,1);assert.equal(saves,2);assert.equal(JSON.stringify(ledger),bytes);
 }finally{Object.defineProperty(BUDGETS.CLP,'syncId',descriptor)}
});

test('independent execution lost update acknowledgment leaves pending and refuses another write', async () => {
 const convert=convertHistoricalCreditTransfer;
 const {p,s}=creditFixture();let live=structuredClone(s),ledger={},backups=0,writes=0,shutdowns=0;
 const api={async sync(){},async shutdown(){shutdowns++},async updateTransaction(id,patch){writes++;assert.equal(ledger.historicalCreditTransferConversions[id].status,'pending');Object.assign(live.transactions[0],patch,{transfer_id:'leg'});live.transactions.push({id:'leg',account:'a',date:p.oldTransaction.date,amount:-p.oldTransaction.amount,payee:'to-b',category:null,imported_id:null,notes:p.notes,transfer_id:id});live.balances.a=-p.oldTransaction.amount;throw Error('lost update acknowledgment')}};
 const d={async requireRun(){return structuredClone(ledger)},async connect(){return {api}},async snapshot(){return structuredClone(live)},async backup(){backups++;return '/backup'},async json(){},async save(value){ledger=structuredClone(value)}};
 await assert.rejects(convert(p,true,d),{name:'Error',message:'lost update acknowledgment'});assert.equal(ledger.historicalCreditTransferConversions[p.oldTransaction.id].status,'pending');const stateBytes=JSON.stringify(ledger),budgetBytes=JSON.stringify(live);
 await assert.rejects(convert(p,true,d),error=>{assert.equal(error.name,'AssertionError');assert.equal(error.code,'ERR_ASSERTION');assert.equal(error.actual,'pending');assert.equal(error.expected,'complete');assert.equal(error.operator,'strictEqual');assert.equal(error.generatedMessage,false);assert.equal(error.message,'Pending conversion requires investigation\n+ actual - expected\n\n+ \'pending\'\n- \'complete\'\n');return true});
 assert.equal(JSON.stringify(ledger),stateBytes);assert.equal(JSON.stringify(live),budgetBytes);assert.equal(backups,1);assert.equal(writes,1);assert.equal(shutdowns,2);
});

test('independent execution same-count duplicate readback cannot produce after artifact or complete audit', async () => {
 const convert=convertHistoricalCreditTransfer;
 const {p,s}=creditFixture();s.transactions.push({id:'other-one',account:'b',date:'2024-01-01',amount:1,notes:'one'},{id:'other-two',account:'b',date:'2024-01-02',amount:2,notes:'two'});s.balances.b+=3;
 let live=structuredClone(s),ledger={},connects=0;const artifacts=[];
 const api={async sync(){},async shutdown(){},async updateTransaction(id,patch){Object.assign(live.transactions[0],patch,{transfer_id:'leg'});live.transactions.push({id:'leg',account:'a',date:p.oldTransaction.date,amount:-p.oldTransaction.amount,payee:'to-b',category:null,imported_id:null,notes:p.notes,transfer_id:id});live.balances.a=-p.oldTransaction.amount}};
 const d={async requireRun(){return structuredClone(ledger)},async connect(){if(++connects===2)live.transactions[2]={...live.transactions[1]};return {api}},async snapshot(){return structuredClone(live)},async backup(){return '/backup'},async json(path){artifacts.push(path)},async save(value){ledger=structuredClone(value)}};
 await assert.rejects(convert(p,true,d),{name:'AssertionError',code:'ERR_ASSERTION',actual:3,expected:4,operator:'strictEqual',generatedMessage:true,message:'Expected values to be strictly equal:\n\n3 !== 4\n'});
 assert.equal(live.transactions.length,s.transactions.length+1);assert.deepEqual(artifacts,['/backup/historical-credit-transfer.json']);assert.equal(ledger.historicalCreditTransferConversions[p.oldTransaction.id].status,'pending');
});
