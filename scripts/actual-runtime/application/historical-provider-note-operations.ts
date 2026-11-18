import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifyHistoricalProviderNote,corrected,equal} from '../domain/historical-provider-note-policy.ts';
import type {HistoricalProviderNoteCandidate,HistoricalProviderNoteSnapshot,HistoricalProviderNoteLedger,HistoricalProviderNoteAction} from '../domain/historical-provider-note-policy.ts';
export {classifyHistoricalProviderNote};

export interface HistoricalProviderNoteApi {
 sync(): Promise<void>;
 shutdown(): Promise<void>;
 updateTransaction(id: string,patch: {notes: string}): Promise<unknown>;
}
export interface HistoricalProviderNotePorts {
 readState(): Promise<HistoricalProviderNoteLedger>;
 requireRun(): Promise<HistoricalProviderNoteLedger>;
 connect(syncId: string): Promise<{api: HistoricalProviderNoteApi}>;
 snapshot(api: HistoricalProviderNoteApi): Promise<HistoricalProviderNoteSnapshot>;
 backup(api: HistoricalProviderNoteApi,currency: string,before: HistoricalProviderNoteSnapshot): Promise<string>;
 json(path: string,value: unknown): Promise<void>;
 save(ledger: HistoricalProviderNoteLedger): Promise<void>;
}
export type HistoricalProviderNoteResult = HistoricalProviderNoteAction & {
 candidate?: HistoricalProviderNoteCandidate; verified?: boolean; backup?: string;
};

// Composition remains parent-owned: retain the dispatcher's existing ports.
export async function amendHistoricalProviderNote(p: HistoricalProviderNoteCandidate,commit: boolean,d: HistoricalProviderNotePorts): Promise<HistoricalProviderNoteResult> {
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');
 let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before!: HistoricalProviderNoteSnapshot,action!: HistoricalProviderNoteAction,dir!: string;
 try{
  before=await d.snapshot(api);action=classifyHistoricalProviderNote(p,before,ledger);
  if(!commit)return {...action,candidate:p};
  if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalProviderNotes![p.oldTransaction.id].backup};
  dir=await d.backup(api,p.currency,before);await d.json(dir+'/historical-provider-note.json',{candidate:p});
  await api.sync();const latest=await d.snapshot(api);equal(latest,before,'Budget changed before note correction');classifyHistoricalProviderNote(p,latest,await d.requireRun());
  await api.updateTransaction(p.oldTransaction.id,{notes:corrected(p).notes});await api.sync();
 }finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));
 try{
  const after=await d.snapshot(api),expected=structuredClone(before);expected.transactions=expected.transactions.map(t=>t.id===p.oldTransaction.id?corrected(p):t);
  const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;equal(ar,br,'Unrelated state or balances changed');assert.equal(at.length,bt.length,'Transaction count changed');
  const byId=new Map(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length,'Duplicate transaction ID');for(const t of bt)equal(byId.get(t.id),t,'Transaction differs');
  await d.json(dir+'/after.json',after);ledger=await d.requireRun();ledger.historicalProviderNotes??={};assert(!ledger.historicalProviderNotes[p.oldTransaction.id],'Audit appeared concurrently');ledger.historicalProviderNotes[p.oldTransaction.id]={candidate:p,backup:dir,verifiedAt:new Date().toISOString()};await d.save(ledger);
  return {...action,verified:true,backup:dir};
 }finally{await api.shutdown();}
}
