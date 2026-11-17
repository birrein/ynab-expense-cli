import assert from 'node:assert/strict';
import {BUDGETS} from './actual-daily-policy.mjs';
import {classifySeriesDates} from './actual-runtime/domain/installment-series-date-policy.ts';
export {classifySeriesDates};
export {amendSeriesDates} from './actual-runtime/application/installment-series-date-operations.ts';
const canon=x=>Array.isArray(x)?x.map(canon):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canon(x[k])])):x;
const eq=(a,b,m)=>assert.deepEqual(canon(a),canon(b),m);
const valid=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d+'T12:00:00Z'))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
const month=d=>Number(d.slice(0,4))*12+Number(d.slice(5,7));
const target=row=>({...row.oldTransaction,date:row.newDate});
// A pending audit can be finalized only after an independent full-budget comparison.
// This path deliberately never calls an Actual transaction mutation API.
export async function recoverSeriesAudit(c,commit,d){
 eq(Object.keys(c).sort(),['recoverInstallmentSeriesAudit','currency','purchaseMessageId','originalCandidate'].sort());
 assert.equal(c.recoverInstallmentSeriesAudit,true);assert(BUDGETS[c.currency]);
 const p=c.originalCandidate;assert.equal(p?.currency,c.currency);assert.equal(p?.purchaseMessageId,c.purchaseMessageId);
 let ledger=commit?await d.requireRun():await d.readState();
 const audit=ledger.historicalInstallmentSeriesDateCorrections?.[c.purchaseMessageId];
 assert(audit&&['pending','complete'].includes(audit.status),'Matching series audit missing');eq(audit.candidate,p,'Original candidate differs from audit');
 const {before,candidate}=await d.readSeriesBackup(audit.backup,c.currency);eq(candidate,p,'Backup candidate differs from audit');
 const initialLedger=structuredClone(ledger);delete initialLedger.historicalInstallmentSeriesDateCorrections[c.purchaseMessageId];
 assert.equal(classifySeriesDates(p,before,initialLedger).action,'amend-series-dates','Backup is not the original series');
 const {api}=await d.connect(BUDGETS[c.currency].syncId);let after;
 try{after=await d.snapshot(api)}finally{await api.shutdown()}
 const prior=new Map(before.transactions.map(t=>[t.id,t])),live=new Map(after.transactions.map(t=>[t.id,t]));
 assert.equal(prior.size,before.transactions.length,'Duplicate original transaction IDs');assert.equal(live.size,after.transactions.length,'Duplicate current transaction IDs');assert.equal(live.size,prior.size,'Transaction count changed');
 const expected=new Map(p.installments.map(r=>[r.oldTransaction.id,target(r)]));
 for(const [id,t] of prior){assert(live.has(id),'Transaction missing');eq(live.get(id),expected.get(id)??t,'Unexpected transaction change')}
 eq(Object.keys(after).sort(),Object.keys(before).sort(),'Budget structure changed');
 for(const k of Object.keys(before).filter(k=>k!=='transactions'))eq(after[k],before[k],'Unexpected nontransaction change');
 if(audit.status==='complete'){assert(audit.recovered===true&&audit.verifiedAt,'Audit was not recovered');return{action:'existing',verified:true,backup:audit.backup}}
 if(!commit)return{action:'recover-series-audit',purchaseMessageId:c.purchaseMessageId,ids:p.installments.map(r=>r.oldTransaction.id),backup:audit.backup};
 await d.writeRecoverySnapshot(audit.backup,after);
 ledger=await d.requireRun();eq(ledger.historicalInstallmentSeriesDateCorrections?.[c.purchaseMessageId],audit,'Pending audit changed during recovery');
 ledger.historicalInstallmentSeriesDateCorrections[c.purchaseMessageId]={...audit,status:'complete',verifiedAt:new Date().toISOString(),recovered:true};await d.save(ledger);
 return{action:'recovered-series-audit',verified:true,ids:p.installments.map(r=>r.oldTransaction.id),backup:audit.backup};
}
