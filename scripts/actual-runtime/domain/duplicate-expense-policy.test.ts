import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyDuplicateExpense} from './duplicate-expense-policy.ts';
import type {DuplicateExpenseCandidate,DuplicateExpenseLedger,DuplicateExpenseSnapshot,DuplicateExpenseTransaction} from './duplicate-expense-policy.ts';

const base: DuplicateExpenseCandidate = {
  historicalDuplicateExpenseRetirement:true, currency:'CLP', oldId:'old', retainedId:'retained', account:'checking',
  amount:-1385600, oldDate:'2025-12-03', retainedDate:'2025-12-03', oldCategory:'home', oldPayee:'ali',
  oldImportedId:null, oldNotes:'Alfombrilla desk mat 80x80 cm', retainedSourceId:'bank:ali',
  statementFileId:'statement_123', evidence:'Statement and receipt establish one purchase.',
};
const retained = (extra: Record<string, unknown> = {}): DuplicateExpenseTransaction => ({
  id:'retained', account:'checking', amount:-1385600, date:'2025-12-03', imported_id:'bank:ali',
  category:'home', payee:'ali', notes:'desk mat 80x40.\nhttps://drive.google.com/file/d/statement_123/view', ...extra,
});
const old = (extra: Record<string, unknown> = {}): DuplicateExpenseTransaction => ({
  id:'old', account:'checking', amount:-1385500, date:'2025-12-03', imported_id:null,
  category:'home', payee:'ali', notes:base.oldNotes, ...extra,
});
function snapshot(oldRow: DuplicateExpenseTransaction = old()): DuplicateExpenseSnapshot {
  return {accounts:[{id:'checking',closed:false,offbudget:false}],transactions:[oldRow,retained()],balances:{checking:-2771100},categories:[],payees:[],rules:[],schedules:[]};
}

const confirmed: DuplicateExpenseCandidate = {
  ...base,
  confirmedReceiptDuplicate:{oldAmount:-1385500,receiptFileId:'receipt_123',itemText:'desk mat',userConfirmation:'The user confirmed one desk mat.'},
};
const confirmedLedger = {cashflows:{'bank:ali':{id:'retained',type:'expense',status:'registered',currency:'CLP',account:'checking',date:'2025-12-03',amount:-1385600,category:'home',driveFileIds:['statement_123'],verifiedAt:'2026-11-07T00:00:00Z'}}} satisfies DuplicateExpenseLedger;

test('accepts the confirmed receipt mode and its permitted one-peso difference',()=>{
  assert.deepEqual(classifyDuplicateExpense(confirmed,snapshot(),confirmedLedger),{action:'retire',id:'old',retainedId:'retained'});
});

test('rejects confirmed receipt evidence, identity, retained source and historical eligibility mismatches',()=>{
  for (const change of [
    {confirmedReceiptDuplicate:{...confirmed.confirmedReceiptDuplicate!,oldAmount:-1385300}},
    {confirmedReceiptDuplicate:{...confirmed.confirmedReceiptDuplicate!,receiptFileId:''}},
    {confirmedReceiptDuplicate:{...confirmed.confirmedReceiptDuplicate!,itemText:'different item'}},
    {confirmedReceiptDuplicate:{...confirmed.confirmedReceiptDuplicate!,userConfirmation:''}},
    {oldDate:'2025-12-02'}, {fxDuplicate:{} as NonNullable<DuplicateExpenseCandidate['fxDuplicate']>},
  ] as Array<Partial<DuplicateExpenseCandidate>>) assert.throws(()=>classifyDuplicateExpense({...confirmed,...change},snapshot(),confirmedLedger));
  for (const row of [old({cleared:true}),old({reconciled:true}),old({notes:'other'}),old({amount:-1385600})])
    assert.throws(()=>classifyDuplicateExpense(confirmed,snapshot(row),confirmedLedger));
  assert.throws(()=>classifyDuplicateExpense(confirmed,snapshot(),{}));
  const missingStatement={cashflows:{'bank:ali':{...confirmedLedger.cashflows['bank:ali'],driveFileIds:[]}}};
  assert.throws(()=>classifyDuplicateExpense(confirmed,snapshot(),missingStatement));
});

const fx: DuplicateExpenseCandidate = {
  ...base, amount:-957600, oldDate:'2025-02-23', retainedDate:'2025-02-23', oldPayee:'github',
  oldNotes:'Github Copilot 10USD', retainedSourceId:'bank:fx:github', statementFileId:'statement_fx',
  fxDuplicate:{oldAmount:-979000,originalCurrency:'USD',originalAmountMinor:1000},
};
const fxState = (): DuplicateExpenseSnapshot => ({accounts:[{id:'checking'}],transactions:[
  {id:'old',account:'checking',amount:-979000,date:'2025-02-23',category:'home',payee:'github',imported_id:null,notes:'Github Copilot 10USD'},
  {id:'retained',account:'checking',amount:-957600,date:'2025-02-23',category:'home',payee:'github',imported_id:'bank:fx:github',notes:'GitHub USD 10. https://drive.google.com/file/d/statement_fx/view'},
],balances:{checking:-1936600},categories:[],payees:[],rules:[],schedules:[]});
const fxLedger = {cashflows:{'bank:fx:github':{id:'retained',type:'expense',currency:'CLP',account:'checking',date:'2025-02-23',amount:-957600,category:'home',driveFileIds:['statement_fx'],verifiedAt:'2026-11-05T00:00:00Z'}}} satisfies DuplicateExpenseLedger;

test('accepts FX identity only with the recorded USD amount, statement and verified bank source',()=>{
  assert.deepEqual(classifyDuplicateExpense(fx,fxState(),fxLedger),{action:'retire',id:'old',retainedId:'retained'});
});

test('rejects FX amount, currency, notes, payee, date, and source mismatches',()=>{
  for (const change of [
    {fxDuplicate:{...fx.fxDuplicate!,originalAmountMinor:1100}}, {fxDuplicate:{...fx.fxDuplicate!,oldAmount:-979001}},
    {fxDuplicate:{...fx.fxDuplicate!,originalCurrency:'EUR'}}, {currency:'USD'}, {partialReceipt:{} as NonNullable<DuplicateExpenseCandidate['partialReceipt']>},
  ] as Array<Partial<DuplicateExpenseCandidate>>) assert.throws(()=>classifyDuplicateExpense({...fx,...change},fxState(),fxLedger));
  for (const [rowIndex,key,value] of [
    [0,'payee','other'],[1,'payee','other'],[1,'category','other'],[0,'date','2025-02-22'],
    [0,'cleared',true],[0,'notes','Github Copilot USD 11'],[1,'notes','GitHub USD 100.'],[0,'imported_id','other'],
  ] as const) {
    const state=fxState(); Object.assign(state.transactions[rowIndex],{[key]:value});
    assert.throws(()=>classifyDuplicateExpense(fx,state,fxLedger));
  }
  assert.throws(()=>classifyDuplicateExpense(fx,fxState(),{}));
});

const subscription: DuplicateExpenseCandidate = {
  ...base, amount:-1085000, oldDate:'2025-06-02', retainedDate:'2025-06-02', oldPayee:'google',
  oldNotes:'Google AI PRO', retainedSourceId:'bank:google-ai', statementFileId:'statement_sub',
  subscriptionReceiptDuplicate:{oldAmount:-2085000,subscriptionText:'Google AI Pro',receiptMessageId:'19731c6a1fb409f9'},
};
const subscriptionState=(): DuplicateExpenseSnapshot=>({accounts:[{id:'checking'}],transactions:[
  {id:'old',account:'checking',amount:-2085000,date:'2025-06-02',category:'home',payee:'google',imported_id:null,notes:'Google AI PRO',cleared:false},
  {id:'retained',account:'checking',amount:-1085000,date:'2025-06-02',category:'home',payee:'google',imported_id:'bank:google-ai',notes:'Suscripción Google AI Pro 2 TB.\nhttps://mail.google.com/mail/u/0/#all/19731c6a1fb409f9\nhttps://drive.google.com/file/d/statement_sub/view'},
],balances:{checking:-3170000},categories:[],payees:[],rules:[],schedules:[]});
const subscriptionLedger={cashflows:{'bank:google-ai':{id:'retained',type:'expense',status:'registered',currency:'CLP',account:'checking',date:'2025-06-02',amount:-1085000,category:'home',sourceIds:['19731c6a1fb409f9'],driveFileIds:['statement_sub'],verifiedAt:'2026-11-05T00:00:00Z'}}} satisfies DuplicateExpenseLedger;

test('accepts a subscription receipt with matching text, receipt, statement, and registered source',()=>{
  assert.deepEqual(classifyDuplicateExpense(subscription,subscriptionState(),subscriptionLedger),{action:'retire',id:'old',retainedId:'retained'});
});

test('subscription mode is exclusive and rejects missing identity or registered-source evidence',()=>{
  for (const change of [
    {subscriptionReceiptDuplicate:{...subscription.subscriptionReceiptDuplicate!,oldAmount:-2085001}},
    {subscriptionReceiptDuplicate:{...subscription.subscriptionReceiptDuplicate!,subscriptionText:'bad'}},
    {subscriptionReceiptDuplicate:{...subscription.subscriptionReceiptDuplicate!,receiptMessageId:'BAD'}},
    {fxDuplicate:{} as NonNullable<DuplicateExpenseCandidate['fxDuplicate']>}, {partialReceipt:{} as NonNullable<DuplicateExpenseCandidate['partialReceipt']>},
  ] as Array<Partial<DuplicateExpenseCandidate>>) assert.throws(()=>classifyDuplicateExpense({...subscription,...change},subscriptionState(),subscriptionLedger));
  const state=subscriptionState();state.transactions[1].notes='Google AI Pro';assert.throws(()=>classifyDuplicateExpense(subscription,state,subscriptionLedger));
  const noReceipt={cashflows:{'bank:google-ai':{...subscriptionLedger.cashflows['bank:google-ai'],sourceIds:[]}}};
  assert.throws(()=>classifyDuplicateExpense(subscription,subscriptionState(),noReceipt));
});

const partial: DuplicateExpenseCandidate={
  ...base, oldImportedId:'financisto-id', oldNotes:'Receipt ING-42', partialReceipt:{oldAmount:-3200,receiptId:'ING-42',partialMessageId:'partial123',finalMessageId:'final123'},
};
const partialState=(): DuplicateExpenseSnapshot=>({accounts:[{id:'checking'}],transactions:[
  {id:'old',account:'checking',amount:-3200,date:partial.oldDate,category:'home',payee:'ali',imported_id:'financisto-id',notes:'Receipt ING-42'},
  {id:'retained',account:'checking',amount:-1385600,date:partial.retainedDate,category:'home',payee:'ali',imported_id:'bank:ali',notes:'https://mail.google.com/mail/u/0/#all/final123'},
],balances:{checking:-1388800},categories:[],payees:[],rules:[],schedules:[]});

test('accepts partial receipt evidence and rejects wrong amount, receipt, or non-distinct Gmail sources',()=>{
  assert.deepEqual(classifyDuplicateExpense(partial,partialState(),{}),{action:'retire',id:'old',retainedId:'retained'});
  for (const change of [
    {oldAmount:-5000}, {receiptId:'wrong'}, {partialMessageId:'final123'}, {finalMessageId:'missing123'},
  ] as Array<Partial<NonNullable<DuplicateExpenseCandidate['partialReceipt']>>>) assert.throws(()=>classifyDuplicateExpense({...partial,partialReceipt:{...partial.partialReceipt,...change}} as DuplicateExpenseCandidate,partialState(),{}));
  const state=partialState();state.transactions[1].category='other';assert.throws(()=>classifyDuplicateExpense(partial,state,{}));
});

test('requires exact retained and historical rows, known candidate fields, available account, and ledger separation',()=>{
  const ordinary={...base,oldImportedId:'financisto-id'};
  const ordinaryState=()=>snapshot(old({...old(),amount:-1385600,imported_id:'financisto-id'}));
  assert.deepEqual(classifyDuplicateExpense(ordinary,ordinaryState(),{}),{action:'retire',id:'old',retainedId:'retained'});
  for (const change of [
    {unknownField:true}, {currency:'EUR'}, {historicalDuplicateExpenseRetirement:false}, {oldId:'retained'},
    {amount:-1}, {oldDate:'2025-13-40'}, {retainedDate:'2026-01-01'}, {oldImportedId:'different'},
  ] as Array<Partial<DuplicateExpenseCandidate>>) assert.throws(()=>classifyDuplicateExpense({...ordinary,...change},ordinaryState(),{}));
  for (const state of [
    {...ordinaryState(),accounts:[{id:'checking',closed:true}]},
    snapshot(old({...old(),amount:-1385600,imported_id:'financisto-id',transfer_id:'transfer'})),
  ]) assert.throws(()=>classifyDuplicateExpense(ordinary,state,{}));
  assert.throws(()=>classifyDuplicateExpense(ordinary,ordinaryState(),{records:{x:{transactionId:'old'}}}),/ledger/i);
  assert.throws(()=>classifyDuplicateExpense(ordinary,ordinaryState(),{cashflows:{x:{id:'old'}}}),/ledger/i);
});

test('an absent old row is accepted only with its exact historical audit record',()=>{
  const ordinary={...base,oldImportedId:'financisto-id'};
  const state=snapshot();state.transactions=state.transactions.filter(row=>row.id!=='old');
  const ledger={historicalDuplicateExpenses:{old:{candidate:ordinary,backup:'/synthetic/backup'}}};
  assert.deepEqual(classifyDuplicateExpense(ordinary,state,ledger),{action:'existing',id:'old',retainedId:'retained'});
  ledger.historicalDuplicateExpenses.old.candidate={...ordinary,evidence:'changed'};
  assert.throws(()=>classifyDuplicateExpense(ordinary,state,ledger));
  assert.throws(()=>classifyDuplicateExpense(ordinary,state,{}),/Absent duplicate without audit/);
});
