import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRebalance, type RebalanceCandidate } from './installment-rebalance-policy.ts';

const candidate: RebalanceCandidate = {
 seriesRebalance:true,currency:'CLP',account:'a',payee:'p',category:'c',originalTotal:-30000,sourceId:'src',sourceIds:['src'],evidence:'statement',
 series:[
  {number:1,scheduleId:'s1',ruleId:'r1',date:'2026-10-23',oldAmount:-10000,newAmount:-9900,oldName:'one 100',newName:'one 99'},
  {number:2,scheduleId:'s2',ruleId:'r2',date:'2026-11-23',oldAmount:-10000,newAmount:-10000,oldName:'two',newName:'two'},
  {number:3,scheduleId:'s3',ruleId:'r3',date:'2026-12-23',oldAmount:-10000,newAmount:-10100,oldName:'three 100',newName:'three 101'},
 ],
};
const snapshot = () => ({schedules:candidate.series.map(x=>({id:x.scheduleId,rule:x.ruleId,account:'a',payee:'p',date:x.date,next_date:x.date,amount:x.oldAmount,name:x.oldName,completed:false,posts_transaction:false})),rules:candidate.series.map(x=>({id:x.ruleId,conditions:[{field:'amount',value:x.oldAmount}],actions:[{op:'link-schedule',value:x.scheduleId},{op:'set',field:'category',value:'c'}]})),transactions:[]});

test('native rebalance policy preserves decisions and exact validation diagnostics',()=>{
 assert.deepEqual(classifyRebalance(candidate,snapshot()),{action:'edit'});
 assert.deepEqual(classifyRebalance({...candidate,unexpected:true},snapshot()),{action:'review',reason:'Conflicting operation fields'});
 assert.deepEqual(classifyRebalance({...candidate,originalTotal:-29900},snapshot()),{action:'review',reason:'Series does not preserve purchase total'});
 const partial=snapshot();partial.schedules[0]!.amount=-9900;partial.schedules[0]!.name='one 99';
 assert.deepEqual(classifyRebalance(candidate,partial),{action:'review',reason:'Partial changes require the exact backed-up candidate'});
 assert.deepEqual(classifyRebalance(candidate,partial,true),{action:'recover'});
});
