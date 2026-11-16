import assert from 'node:assert/strict';
import {BUDGETS} from './actual-daily-policy.mjs';
import {classifyHistoricalAmount} from './actual-runtime/domain/historical-amount-policy.ts';
export {classifyHistoricalAmount};

const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const equal=(a,b,message)=>assert.deepEqual(canonical(a),canonical(b),message);
const corrected=p=>({...structuredClone(p.oldTransaction),amount:p.newAmount});


export async function correctHistoricalAmount(p,commit,d){
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');
 let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before,action,dir;
 try{
  before=await d.snapshot(api);action=classifyHistoricalAmount(p,before,ledger);
  if(!commit)return {...action,candidate:p};
  if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalExpenseAmountCorrections[p.oldTransaction.id].backup};
  dir=await d.backup(api,p.currency,before);await d.json(dir+'/historical-amount-correction.json',{candidate:p});
  await api.sync();const latest=await d.snapshot(api);equal(latest,before,'Budget changed before correction');classifyHistoricalAmount(p,latest,await d.requireRun());
  await api.updateTransaction(p.oldTransaction.id,{amount:p.newAmount});
  let updated;for(let i=0;i<50;i++){updated=(await api.getTransactions(p.oldTransaction.account,p.oldTransaction.date,p.oldTransaction.date)).find(t=>t.id===p.oldTransaction.id);if(updated&&updated.amount===p.newAmount)break;await new Promise(r=>setTimeout(r,100));}
  equal(updated,corrected(p),'Updated transaction differs; inspect backup and live state');await api.sync();
 }finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));
 try{
  const after=await d.snapshot(api),expected=structuredClone(before),old=p.oldTransaction;
  expected.transactions=expected.transactions.map(t=>t.id===old.id?corrected(p):t);expected.balances[old.account]+=p.newAmount-old.amount;
  const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;equal(ar,br,'Unrelated state or balances changed');assert.equal(at.length,bt.length,'Transaction count changed');
  const byId=new Map(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length,'Duplicate transaction ID');for(const t of bt)equal(byId.get(t.id),t,'Transaction differs');
  await d.json(dir+'/after.json',after);ledger=await d.requireRun();ledger.historicalExpenseAmountCorrections??={};assert(!ledger.historicalExpenseAmountCorrections[old.id],'Audit appeared concurrently');ledger.historicalExpenseAmountCorrections[old.id]={candidate:p,backup:dir,verifiedAt:new Date().toISOString()};await d.save(ledger);
  return {...action,verified:true,backup:dir};
 }finally{await api.shutdown();}
}
