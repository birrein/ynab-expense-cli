import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifyMultipleReimbursement, changed, depositNotes, verifyDeposit, eq} from '../domain/multiple-reimbursement-policy.ts';
import type {Action, Candidate, Ports} from '../domain/multiple-reimbursement-policy.ts';
export {classifyMultipleReimbursement};
export async function reconcileMultipleReimbursement(p: Candidate,commit: boolean,d: Ports): Promise<Action & {candidate?: Candidate; verified?: boolean; backup?: string}> {
  let l=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before,action,dir;
  try {
    before=await d.snapshot(api); action=classifyMultipleReimbursement(p,before,l);
    if(!commit)return {...action,candidate:p};
    if(action.action==='existing')return {...action,verified:true,backup:l.multipleReimbursements![p.sourceId].backup};
    dir=await d.backup(api,p.currency,before); await d.json(dir+'/multiple-reimbursement.json',{candidate:p});
    await api.sync(); eq(await d.snapshot(api),before,'Budget changed');
    l=await d.requireRun(); classifyMultipleReimbursement(p,before,l); l.multipleReimbursements??={};
    l.multipleReimbursements[p.sourceId]={status:'pending',candidate:p,backup:dir}; await d.save(l);
    for(const x of p.expenses)await api.updateTransaction(x.transaction.id,{category:p.category,notes:changed(p,x).notes});
    await api.addTransactions(p.account,[{date:p.date,amount:p.amount,payee:p.payeeId,category:p.category,imported_id:p.sourceId,notes:depositNotes(p),cleared:false}],{runTransfers:false,learnCategories:false});
    await api.sync();
  } finally {await api.shutdown();}
  ({api}=await d.connect(BUDGETS[p.currency].syncId));
  try {
    const after=await d.snapshot(api),found=after.transactions.filter(t=>t.imported_id===p.sourceId);
    assert.equal(found.length,1,'Deposit missing or duplicated'); const deposit=found[0]; verifyDeposit(p,deposit);
    const expected=structuredClone(before);
    expected.transactions=expected.transactions.map(t=>{const x=p.expenses.find(v=>v.transaction.id===t.id); return x?changed(p,x):t;});
    expected.balances[p.account]+=p.amount;
    const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;
    eq(ar,br,'Unexpected budget or balances'); assert.equal(at.length,bt.length+1);
    const byId=new Map(at.map(t=>[t.id,t])); assert.equal(byId.size,at.length);
    for(const t of bt)eq(byId.get(t.id),t,'Expense or other transaction changed');
    await d.json(dir+'/after.json',after);
    l=await d.requireRun(); const audit=l.multipleReimbursements?.[p.sourceId]; assert.equal(audit?.status,'pending');
    eq(audit!.candidate,p,'Pending audit mismatch');
    for(const x of p.expenses)for(const id of x.record.sourceIds){
      eq(l.records[id],x.record,'Source ledger changed');
      l.records[id]={...x.record,category:p.category,status:'registered',reason:null,reimbursementSource:p.sourceId,reimbursementBackup:dir};
    }
    l.cashflows??={}; assert(!l.cashflows[p.sourceId]);
    l.cashflows[p.sourceId]={type:'reimbursement',id:deposit.id,currency:p.currency,account:p.account,date:p.date,amount:p.amount,category:p.category,sourceIds:p.sourceIds,driveFileIds:[p.statementId],expenseIds:p.expenses.map(x=>x.transaction.id),difference:p.difference,status:p.difference?'review':'registered',evidence:p.evidence,backup:dir,verifiedAt:new Date().toISOString()};
    l.multipleReimbursements![p.sourceId]={...audit,status:'complete',deposit,verifiedAt:new Date().toISOString()};
    await d.save(l); return {...action,depositId:deposit.id,verified:true,backup:dir};
  } finally {await api.shutdown();}
}
