import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyHistoricalCategory } from '../domain/historical-category-policy.ts';
import type { HistoricalCategoryCandidate, HistoricalCategorySnapshot, HistoricalCategoryLedger, HistoricalCategoryAction } from '../domain/historical-category-policy.ts';
export { classifyHistoricalCategory };

export interface HistoricalCategoryApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, patch: {category: string}): Promise<unknown>;
}
export interface HistoricalCategoryPorts {
  readState(): Promise<HistoricalCategoryLedger>;
  requireRun(): Promise<HistoricalCategoryLedger>;
  connect(syncId: string): Promise<{api: HistoricalCategoryApi}>;
  snapshot(api: HistoricalCategoryApi): Promise<HistoricalCategorySnapshot>;
  backup(api: HistoricalCategoryApi, currency: string, before: HistoricalCategorySnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  save(ledger: HistoricalCategoryLedger): Promise<void>;
}
export type HistoricalCategoryResult = HistoricalCategoryAction & {
  candidate?: HistoricalCategoryCandidate; verified?: boolean; backup?: string | null;
};

// actual-daily-operations.mjs: import amendHistoricalCategory from
// './actual-runtime/application/historical-category-operations.ts'; retain its
// {connect,snapshot,backup,requireRun,readState:state,save,json} ports unchanged.
// Tests import both exports here, or classify directly from domain.
export async function amendHistoricalCategory(p: HistoricalCategoryCandidate,commit: boolean,d: HistoricalCategoryPorts): Promise<HistoricalCategoryResult> {
 assert(Object.hasOwn(BUDGETS,p.currency),'Only CLP/USD supported');
 let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before!: HistoricalCategorySnapshot,action!: HistoricalCategoryAction,dir: string | null=null;
 try{before=await d.snapshot(api);action=classifyHistoricalCategory(p,before,ledger);if(!commit)return {...action,candidate:p};
  if(action.action!=='existing'){
   dir=await d.backup(api,p.currency,before);await d.json(dir+'/historical-category-amendment.json',{candidate:p});
   await api.sync();const latest=await d.snapshot(api);assert.deepEqual(latest,before,'Budget changed before category amendment');
   classifyHistoricalCategory(p,latest,await d.requireRun());await api.updateTransaction(p.transactionId,{category:p.newCategory});await api.sync();
  }
 }finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));
 try{const after=await d.snapshot(api),lease=await d.requireRun();assert.equal(classifyHistoricalCategory(p,after,lease).action,'existing','Category readback mismatch');
  const expected={...before,transactions:before.transactions.map(t=>t.id===p.transactionId?{...t,category:p.newCategory}:t)};assert.deepEqual(after,expected,'Unrelated budget changed');
  if(dir)await d.json(dir+'/after.json',after);
  lease.historicalCategoryAmendments??={};const h=lease.historicalCategoryAmendments[p.transactionId]??=[];
  if(!h.some(x=>x.oldCategory===p.oldCategory&&x.newCategory===p.newCategory))h.push({oldCategory:p.oldCategory,newCategory:p.newCategory,evidence:p.evidence,verifiedAt:new Date().toISOString(),backup:dir,recovered:!dir});
  lease.historicalCategoryAmendments[p.transactionId]=h;await d.save(lease);
  return {...action,verified:true,backup:dir};
 }finally{await api.shutdown();}
}
