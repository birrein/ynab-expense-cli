import assert from 'node:assert/strict';
import { BUDGETS } from './actual-daily-policy.mjs';
import { classifyTransferDestination } from './actual-runtime/domain/transfer-destination-policy.ts';
import { correctTransferDestination } from './actual-runtime/adapters/transfer-destination-adapter.ts';
export { classifyTransferDestination, correctTransferDestination };
const canon=v=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
const equal=(a,b,m)=>assert.deepEqual(canon(a),canon(b),m);

const retirementFields=new Set(['historicalTransferRetirement','currency','originId','legId','originAccount','destination','date','amount','driveFileIds','evidence']);
export function classifyTransferRetirement(p,s,ledger){
 assert.equal(p.historicalTransferRetirement,true,'Expected historical transfer retirement');
 for(const k of Object.keys(p))assert(retirementFields.has(k),`Unexpected field ${k}`);
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported budget');
 for(const k of ['originId','legId','originAccount','destination','date','evidence'])assert(typeof p[k]==='string'&&p[k].trim(),`Missing ${k}`);
 assert(/^\d{4}-\d{2}-\d{2}$/.test(p.date)&&!Number.isNaN(Date.parse(p.date))&&new Date(p.date+'T12:00:00Z').toISOString().slice(0,10)===p.date,'Invalid date');
 assert(Number.isSafeInteger(p.amount)&&p.amount<0,'Invalid amount');assert.notEqual(p.originId,p.legId);assert.notEqual(p.originAccount,p.destination);
 assert(Array.isArray(p.driveFileIds)&&p.driveFileIds.length===2&&new Set(p.driveFileIds).size===2&&p.driveFileIds.every(x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(x)),'Two distinct verified statement IDs required');
 for(const id of [p.originAccount,p.destination])assert(s.accounts.some(a=>a.id===id&&!a.closed&&!a.offbudget),'Account unavailable');
 const legs=s.transactions.filter(t=>[p.originId,p.legId].includes(t.id));
 if(!legs.length){const audit=ledger.historicalTransferRetirements?.[p.originId];assert(audit,'Missing pair without completed audit');equal(audit.candidate,p,'Retirement audit mismatch');return {action:'existing',id:p.originId,legId:p.legId};}
 assert.equal(legs.length,2,'Transfer pair missing or ambiguous');
 const o=legs.find(t=>t.id===p.originId),l=legs.find(t=>t.id===p.legId);assert(o&&l,'Transfer pair missing');
 for(const t of [o,l]){assert(!t.is_parent&&!t.is_child&&!t.parent_id&&!t.subtransactions?.length&&!t.reconciled&&!t.schedule,'Only unreconciled unscheduled simple transfers');assert.equal(t.category??null,null);assert.equal(t.imported_id??null,null);assert.equal(t.notes??null,null);assert.equal(t.date,p.date);}
 for(const x of Object.values(ledger.records??{}))assert(![p.originId,p.legId].includes(x.transactionId),'Transaction belongs to source ledger');
 for(const x of Object.values(ledger.cashflows??{}))assert(![p.originId,p.legId].includes(x.id)&&![p.originId,p.legId].includes(x.counterpartId),'Transaction belongs to cashflow ledger');
 const payee=id=>{const a=s.payees.filter(x=>x.transfer_acct===id);assert.equal(a.length,1,'Transfer payee unavailable or ambiguous');return a[0].id};
 assert.equal(o.account,p.originAccount);assert.equal(o.amount,p.amount);assert.equal(o.payee,payee(p.destination));assert.equal(o.transfer_id,l.id);
 assert.equal(l.account,p.destination);assert.equal(l.amount,-p.amount);assert.equal(l.payee,payee(p.originAccount));assert.equal(l.transfer_id,o.id);
 return {action:'retire',id:o.id,legId:l.id};
}
export async function retireHistoricalTransfer(p,commit,d){
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported budget');let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before,action,dir=null;
 try{
  before=await d.snapshot(api);action=classifyTransferRetirement(p,before,ledger);if(!commit)return {...action,candidate:p};
  if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalTransferRetirements[p.originId].backup};
  dir=await d.backup(api,p.currency,before);await d.json(dir+'/historical-transfer-retirement.json',{candidate:p});
  await api.sync();equal(await d.snapshot(api),before,'Budget changed before transfer retirement');classifyTransferRetirement(p,before,await d.requireRun());
  await api.deleteTransaction(p.originId);await api.deleteTransaction(p.legId);await api.sync();
 }finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));
 try{
  const after=await d.snapshot(api);assert(!after.transactions.some(t=>[p.originId,p.legId].includes(t.id)),'Both transfer legs must be absent after deletion');
  const expected={...before,transactions:before.transactions.filter(t=>![p.originId,p.legId].includes(t.id)),balances:{...before.balances}};
  expected.balances[p.originAccount]-=p.amount;expected.balances[p.destination]+=p.amount;
  const {transactions:actualTransactions,...actualRest}=after,{transactions:expectedTransactions,...expectedRest}=expected;
  equal(actualRest,expectedRest,'Unrelated budget data or balances changed');assert.equal(actualTransactions.length,expectedTransactions.length,'Unexpected transaction count');
  const byId=new Map(actualTransactions.map(t=>[t.id,t]));assert.equal(byId.size,actualTransactions.length,'Duplicate transaction IDs');for(const t of expectedTransactions)equal(byId.get(t.id),t,'Unrelated transaction changed '+t.id);
  await d.json(dir+'/after.json',after);ledger=await d.requireRun();ledger.historicalTransferRetirements??={};ledger.historicalTransferRetirements[p.originId]={candidate:p,legId:p.legId,backup:dir,verifiedAt:new Date().toISOString()};await d.save(ledger);
  return {...action,verified:true,backup:dir};
 }finally{await api.shutdown();}
}
