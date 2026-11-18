import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyHistoricalTag } from '../domain/historical-tag-policy.ts';
import type {HistoricalTagCandidate,HistoricalTagSnapshot,HistoricalTagLedger,HistoricalTagAction} from '../domain/historical-tag-policy.ts';
export { classifyHistoricalTag };

export interface HistoricalTagApi {
 sync(): Promise<void>;
 shutdown(): Promise<void>;
 updateTransaction(id: string,patch: {notes: string}): Promise<unknown>;
}
export interface HistoricalTagPorts {
 readState(): Promise<HistoricalTagLedger>;
 requireRun(): Promise<HistoricalTagLedger>;
 connect(syncId: string): Promise<{api: HistoricalTagApi}>;
 snapshot(api: HistoricalTagApi): Promise<HistoricalTagSnapshot>;
 backup(api: HistoricalTagApi,currency: string,before: HistoricalTagSnapshot): Promise<string>;
 json(path: string,value: unknown): Promise<void>;
 save(ledger: HistoricalTagLedger): Promise<void>;
}
export type HistoricalTagResult = HistoricalTagAction & {
 candidate?: HistoricalTagCandidate; verified?: boolean; backup?: string | null;
};

// Composition remains parent-owned: the existing dispatcher supplies these ports.
export async function amendHistoricalTag(p: HistoricalTagCandidate,commit: boolean,d: HistoricalTagPorts): Promise<HistoricalTagResult> {
 assert(Object.hasOwn(BUDGETS,p.currency),'Only CLP/USD supported');
 let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS]?.syncId),before!: HistoricalTagSnapshot,action!: HistoricalTagAction,dir: string | null=null;
 try{before=await d.snapshot(api);action=classifyHistoricalTag(p,before,ledger);if(!commit)return {...action,candidate:p};
  if(action.action!=='existing'){
   dir=await d.backup(api,p.currency,before);await d.json(dir+'/historical-tag-amendment.json',{candidate:p,newNotes:action.newNotes});
   await api.sync();assert.deepEqual(await d.snapshot(api),before,'Budget changed before historical amendment');
   classifyHistoricalTag(p,before,await d.requireRun());await api.updateTransaction(p.transactionId,{notes:action.newNotes});await api.sync();
  }
 }finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));
 try{let after=await d.snapshot(api),lease=await d.requireRun();assert.equal(classifyHistoricalTag(p,after,lease).action,'existing','Readback mismatch');
  let expected={...before,transactions:before.transactions.map(t=>t.id===p.transactionId?{...t,notes:action.newNotes}:t)};assert.deepEqual(after,expected,'Unrelated budget changed');
  if(dir)await d.json(dir+'/after.json',after);
  if(p.oldNotes!==action.newNotes){lease.historicalTagAmendments??={};let h=lease.historicalTagAmendments[p.transactionId]??=[];if(!h.some(x=>x.oldNotes===p.oldNotes&&x.newNotes===action.newNotes))h.push({oldNotes:p.oldNotes,newNotes:action.newNotes,tag:p.tag,evidence:p.evidence,verifiedAt:new Date().toISOString(),backup:dir,recovered:!dir});lease.historicalTagAmendments[p.transactionId]=h;await d.save(lease);}
  return {...action,verified:true,backup:dir};
 }finally{await api.shutdown();}
}
