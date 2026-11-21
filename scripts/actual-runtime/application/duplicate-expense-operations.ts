import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifyDuplicateExpense,eq} from '../domain/duplicate-expense-policy.ts';
import type {DuplicateExpenseAction,DuplicateExpenseCandidate,DuplicateExpenseLedger,DuplicateExpenseSnapshot,DuplicateExpenseTransaction} from '../domain/duplicate-expense-policy.ts';

export interface DuplicateExpenseApi {
 sync():Promise<void>;
 shutdown():Promise<void>;
 deleteTransaction(id:string):Promise<void>;
}
export interface DuplicateExpensePorts {
 connect(syncId:string):Promise<{api:DuplicateExpenseApi}>;
 snapshot(api:DuplicateExpenseApi):Promise<DuplicateExpenseSnapshot>;
 backup(api:DuplicateExpenseApi,currency:string,before:DuplicateExpenseSnapshot):Promise<string>;
 requireRun():Promise<DuplicateExpenseLedger>;
 readState():Promise<DuplicateExpenseLedger>;
 save(ledger:DuplicateExpenseLedger):Promise<void>;
 json(path:string,value:unknown):Promise<void>;
}

export async function retireDuplicateExpense(p:DuplicateExpenseCandidate,commit:boolean,d:DuplicateExpensePorts):Promise<Record<string,unknown>>{assert(Object.hasOwn(BUDGETS,p.currency));let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before!:DuplicateExpenseSnapshot,action!:DuplicateExpenseAction,dir!:string;
 try{before=await d.snapshot(api);action=classifyDuplicateExpense(p,before,ledger);if(!commit)return {...action,candidate:p};if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalDuplicateExpenses![p.oldId].backup};dir=await d.backup(api,p.currency,before);await d.json(dir+'/historical-duplicate-expense.json',{candidate:p,oldTransaction:before.transactions.find(t=>t.id===p.oldId)});await api.sync();eq(await d.snapshot(api),before,'Budget changed before retirement');classifyDuplicateExpense(p,before,await d.requireRun());await api.deleteTransaction(p.oldId);await api.sync();}finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));try{const after=await d.snapshot(api);assert(!after.transactions.some(t=>t.id===p.oldId),'Duplicate remains');const expected={...before,transactions:before.transactions.filter(t=>t.id!==p.oldId),balances:{...before.balances,[p.account]:before.balances[p.account]-(p.fxDuplicate?.oldAmount??p.partialReceipt?.oldAmount??p.subscriptionReceiptDuplicate?.oldAmount??p.confirmedReceiptDuplicate?.oldAmount??p.amount)}};const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;eq(ar,br,'Unrelated state changed');assert.equal(at.length,bt.length);const byId=new Map<string,DuplicateExpenseTransaction>(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length);for(const t of bt)eq(byId.get(t.id),t,'Unrelated transaction changed');await d.json(dir+'/after.json',after);ledger=await d.requireRun();ledger.historicalDuplicateExpenses??={};ledger.historicalDuplicateExpenses[p.oldId]={candidate:p,oldTransaction:before.transactions.find(t=>t.id===p.oldId),backup:dir,verifiedAt:new Date().toISOString()};await d.save(ledger);return {...action,verified:true,backup:dir}}finally{await api.shutdown()}
}
