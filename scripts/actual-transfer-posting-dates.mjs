import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {BUDGETS} from './actual-daily-policy.mjs';
import {classifyOwnedPostingDate, verifyTransferPostingDateAfter} from './actual-runtime/domain/owned-transfer-posting-date-policy.ts';
import {correctOwnedPostingDate as runOwnedPostingDate} from './actual-runtime/application/owned-transfer-posting-date-operations.ts';
import {createOwnedPostingDateAdapter} from './actual-runtime/adapters/owned-transfer-posting-date-adapter.ts';
import {classifyPostingDates} from './actual-runtime/domain/transfer-posting-date-policy.ts';
export {classifyOwnedPostingDate, classifyPostingDates};

const canon=v=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
const eq=(a,b,m)=>assert.deepEqual(canon(a),canon(b),m);
const validDate=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
const expectedLegs=p=>[{...p.oldOrigin,date:p.originDate},{...p.oldDestination,date:p.destinationDate}];


const verifyAfter=verifyTransferPostingDateAfter;
export {verifyAfter};

export function correctOwnedPostingDate(p,commit,d){return runOwnedPostingDate(p,commit,createOwnedPostingDateAdapter(d,eq,BUDGETS));}

export async function correctPostingDates(p,commit,d){
 let l=commit?await d.requireRun():await d.readState(),prior=l.transferPostingDateCorrections?.[p.oldOrigin?.id];
 if(prior){assert.equal(prior.status,'complete','Pending correction requires investigation');assert.equal(prior.planHash,d.expectedPlan,'Plan hash differs');const {api}=await d.connect(BUDGETS[p.currency].syncId);try{const s=await d.snapshot(api);classifyPostingDates(p,s,l);return{action:'existing',verified:true,backup:prior.backup}}finally{await api.shutdown()}}
 let api,before,plan,dir;({api}=await d.connect(BUDGETS[p.currency].syncId));try{before=await d.snapshot(api);if(d.readDashboard)before.dashboards=await d.readDashboard(api);plan=classifyPostingDates(p,before,l);if(!commit)return{...plan,candidate:p};assert.equal(plan.planHash,d.expectedPlan,'Plan digest changed');dir=await d.backup(api,p.currency,before);await d.json(dir+'/transfer-posting-dates.json',{candidate:p,plan});await api.sync();const current=await d.snapshot(api);if(d.readDashboard)current.dashboards=await d.readDashboard(api);eq(current,before,'Budget changed before write');l=await d.requireRun();assert.equal(classifyPostingDates(p,current,l).planHash,d.expectedPlan,'Plan digest changed');l.transferPostingDateCorrections??={};l.transferPostingDateCorrections[p.oldOrigin.id]={status:'pending',candidate:p,planHash:plan.planHash,backup:dir};await d.save(l);await d.requireRun();for(const id of plan.changedIds){const targetDate=id===p.oldOrigin.id?p.originDate:p.destinationDate;await api.updateTransaction(id,{date:targetDate});let observed=false;for(let i=0;i<50;i++){const x=await d.snapshot(api);if(x.transactions.find(t=>t.id===id)?.date===targetDate){observed=true;break}await new Promise(r=>setTimeout(r,100))}assert(observed,'Update incomplete; inspect pending audit')}await api.sync()}finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));try{const after=await d.snapshot(api);if(d.readDashboard)after.dashboards=await d.readDashboard(api);verifyAfter(p,before,after);await d.json(dir+'/after.json',after);l=await d.requireRun();const a=l.transferPostingDateCorrections?.[p.oldOrigin.id];assert.equal(a?.status,'pending');eq(a.candidate,p,'Pending audit changed');a.status='complete';a.verifiedAt=new Date().toISOString();await d.save(l);return{action:'correct',id:plan.changedId,ids:plan.changedIds,backup:dir,verified:true}}finally{await api.shutdown()}
}
