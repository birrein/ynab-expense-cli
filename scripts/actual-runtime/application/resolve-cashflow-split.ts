import assert from 'node:assert/strict';
import {
  classifyCashflowSplit,
  eqCashflowSplitValues,
  verifyCashflowSplit,
  type CashflowSplitAction,
  type CashflowSplitCandidate,
  type CashflowSplitLedger,
  type CashflowSplitSnapshot,
} from '../domain/cashflow-split-policy.ts';

export interface CashflowSplitApi {
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  updateTransaction(id: string, changes: { notes: string; category: null; is_parent: true; subtransactions: CashflowSplitCandidate['splits'] }): Promise<void>;
  getTransactions(account: string, startDate: string, endDate: string): Promise<CashflowSplitSnapshot['transactions']>;
}

export interface CashflowSplitPorts {
  BUDGETS: Readonly<Record<string, { syncId: string }>>;
  connect(syncId: string): Promise<{ api: CashflowSplitApi }>;
  snapshot(api: CashflowSplitApi): Promise<CashflowSplitSnapshot>;
  backup(api: CashflowSplitApi, currency: string, before: CashflowSplitSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<CashflowSplitLedger>;
  requireRun(): Promise<CashflowSplitLedger>;
  save(ledger: CashflowSplitLedger): Promise<void>;
}

export async function resolveCashflowSplit(p: CashflowSplitCandidate,commit: boolean,d: CashflowSplitPorts): Promise<Record<string,unknown>> {const BUDGETS=d.BUDGETS;let l=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before:CashflowSplitSnapshot,action:CashflowSplitAction,dir:string;
 try{before=await d.snapshot(api);action=classifyCashflowSplit(p,before,l,BUDGETS);if(!commit)return {...action,candidate:p};if(action.action==='existing')return {...action,verified:true,backup:l.cashflowSplitResolutions![p.oldTransaction.id].backup};dir=await d.backup(api,p.currency,before);await d.json(dir+'/cashflow-split-resolution.json',{candidate:p});await api.sync();eqCashflowSplitValues(await d.snapshot(api),before,'Budget changed');classifyCashflowSplit(p,before,await d.requireRun(),BUDGETS);await api.updateTransaction(p.oldTransaction.id,{notes:action.newNotes,category:null,is_parent:true,subtransactions:p.splits});let resolved:CashflowSplitSnapshot['transactions'][number]|undefined;for(let i=0;i<50;i++){resolved=(await api.getTransactions(p.oldTransaction.account,p.oldTransaction.date,p.oldTransaction.date)).find(t=>t.id===p.oldTransaction.id&&t.is_parent);if(resolved)break;await new Promise(r=>setTimeout(r,100))}assert(resolved,'Update did not settle');verifyCashflowSplit(p,resolved);await api.sync()}finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));try{const after=await d.snapshot(api);verifyCashflowSplit(p,after.transactions.find(t=>t.id===p.oldTransaction.id)!);let {transactions:at,...ar}=after,{transactions:bt,...br}=before!;eqCashflowSplitValues(ar,br,'Unrelated state or balances changed');assert.equal(at.length,bt.length);const byId=new Map(at.map(t=>[t.id,t]));for(const t of bt)if(t.id!==p.oldTransaction.id)eqCashflowSplitValues(byId.get(t.id),t,'Unrelated transaction changed');await d.json(dir!+'/after.json',after);l=await d.requireRun();l.cashflowSplitResolutions??={};l.cashflowSplitResolutions[p.oldTransaction.id]={candidate:p,backup:dir!,verifiedAt:new Date().toISOString()};l.cashflows[p.sourceId]={...l.cashflows[p.sourceId],status:'registered',category:null,categoryReason:null,splits:p.splits,splitResolutionBackup:dir!};await d.save(l);return {...action!,verified:true,backup:dir!}}finally{await api.shutdown()}}
