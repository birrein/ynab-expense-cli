import assert from 'node:assert/strict';import { BUDGETS } from './actual-daily-policy.mjs';
import { classifyDebtReminders } from './actual-runtime/domain/debt-reminder-policy.ts';
export { classifyDebtReminders };
const canon=v=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;const equal=(a,b,m)=>assert.deepEqual(canon(a),canon(b),m);
export async function createDebtReminders(p,commit,d){
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before,action,dir=null,ids=[];
 try{before=await d.snapshot(api);action=classifyDebtReminders(p,before);if(!commit||action.action==='review')return {...action,candidate:p};if(action.action==='create'){
  assert(p.items.every(i=>i.date>d.today()),'Only future reminders may be created');dir=await d.backup(api,p.currency,before);await d.json(dir+'/debt-reminders.json',{candidate:p});await api.sync();equal(await d.snapshot(api),before,'Budget changed before reminders');await d.requireRun();
  for(const [ix,i] of p.items.entries())ids.push(await api.createSchedule({name:action.scheduleNames[ix],posts_transaction:false,payee:action.payeeId,account:p.account,amount:i.amount,amountOp:'is',date:i.date}));await api.sync();
 }}finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));try{const after=await d.snapshot(api),lease=await d.requireRun(),checked=classifyDebtReminders(p,after);assert.equal(checked.action,'existing','Reminder readback mismatch');if(action.action==='create')assert.deepEqual(checked.scheduleIds,ids,'Reminder IDs mismatch');
  for(const k of ['accounts','transactions','categories','payees','balances'])equal(after[k],before[k],`Reminder creation changed ${k}`);
  for(const k of ['rules','schedules']){const byId=new Map(after[k].map(x=>[x.id,x]));for(const old of before[k])equal(byId.get(old.id),old,`Existing ${k} changed`);assert.equal(after[k].length,before[k].length+(action.action==='create'?p.items.length:0),`Unexpected ${k} count`);}
  if(dir)await d.json(dir+'/after.json',after);lease.debtReminderSeries??={};const prior=lease.debtReminderSeries[p.seriesKey];if(prior)assert.deepEqual(prior.scheduleIds,checked.scheduleIds,'Existing audit conflict');lease.debtReminderSeries[p.seriesKey]={scheduleIds:checked.scheduleIds,sourceId:p.sourceId,status:'review',evidence:p.evidence,verifiedAt:new Date().toISOString(),backup:dir??prior?.backup??null};await d.save(lease);return {...action,scheduleIds:checked.scheduleIds,verified:true,backup:dir??prior?.backup??null,status:'review'};
 }finally{await api.shutdown();}
}
