import assert from 'node:assert/strict';
import {BUDGETS} from './actual-daily-policy.mjs';
export {classifyPaymentTransfer,pair} from './actual-runtime/domain/payment-transfer-policy.ts';
export {convertPaymentTransfer} from './actual-runtime/adapters/payment-transfer-adapter.ts';
import {classifyHistoricalCreditTransfer} from './actual-runtime/domain/historical-credit-transfer-policy.ts';
export {classifyHistoricalCreditTransfer};
const canon=v=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
const eq=(a,b,m)=>assert.deepEqual(canon(a),canon(b),m);
export async function convertHistoricalCreditTransfer(p,commit,d){
 let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before,action,dir;
 try{before=await d.snapshot(api);action=classifyHistoricalCreditTransfer(p,before,ledger);if(!commit)return{...action,candidate:p};if(action.action==='existing')return{...action,verified:true,backup:ledger.historicalCreditTransferConversions[p.oldTransaction.id].backup};
 dir=await d.backup(api,p.currency,before);await d.json(dir+'/historical-credit-transfer.json',{candidate:p});await api.sync();eq(await d.snapshot(api),before,'Budget changed before conversion');ledger=await d.requireRun();classifyHistoricalCreditTransfer(p,before,ledger);ledger.historicalCreditTransferConversions??={};ledger.historicalCreditTransferConversions[p.oldTransaction.id]={status:'pending',candidate:p,backup:dir};await d.save(ledger);
 await api.updateTransaction(p.oldTransaction.id,{payee:action.newPayee,category:null,notes:p.notes});let settled=false;for(let i=0;i<50;i++){let current=await d.snapshot(api),t=current.transactions.find(x=>x.id===p.oldTransaction.id),leg=current.transactions.find(x=>x.id===t?.transfer_id);if(t?.payee===action.newPayee&&t.notes===p.notes&&leg?.transfer_id===t.id){settled=true;break}await new Promise(r=>setTimeout(r,100));}assert(settled,'Conversion incomplete: inspect pending audit and backup');await api.sync();
 }finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));try{const after=await d.snapshot(api),old=p.oldTransaction,t=after.transactions.find(x=>x.id===old.id),leg=after.transactions.find(x=>x.id===t?.transfer_id);assert(leg);eq(t,{...old,payee:action.newPayee,category:null,notes:p.notes,transfer_id:leg.id},'Credit changed unexpectedly');assert.equal(leg.account,p.originAccount);assert.equal(leg.amount,-old.amount);assert.equal(leg.date,old.date);assert.equal(leg.transfer_id,old.id);assert.equal(leg.payee,after.payees.find(x=>x.transfer_acct===old.account)?.id);assert.equal(leg.category??null,null);assert.equal(leg.imported_id??null,null);assert.equal(leg.notes,p.notes);
 const {transactions:at,balances:ab,...ar}=after,{transactions:bt,balances:bb,...br}=before;eq(ar,br,'Unrelated budget state changed');assert.equal(at.length,bt.length+1);const byId=new Map(at.map(x=>[x.id,x]));assert.equal(byId.size,at.length);for(const x of bt)if(x.id!==old.id)eq(byId.get(x.id),x,'Other transaction changed');for(const [id,b] of Object.entries(bb))assert.equal(ab[id],b+(id===p.originAccount?-old.amount:0),'Balance mismatch');
 await d.json(dir+'/after.json',after);ledger=await d.requireRun();const audit=ledger.historicalCreditTransferConversions?.[old.id];assert.equal(audit?.status,'pending');eq(audit.candidate,p);ledger.historicalCreditTransferConversions[old.id]={...audit,status:'complete',legId:leg.id,verifiedAt:new Date().toISOString()};await d.save(ledger);return{...action,legId:leg.id,verified:true,backup:dir};
 }finally{await api.shutdown()}
}
