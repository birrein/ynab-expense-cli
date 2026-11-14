import assert from 'node:assert/strict';
import {
  classifyCashflowNotes,
  type CashflowNoteAction,
  type CashflowNoteCandidate,
  type CashflowNoteLedger,
  type CashflowNoteSnapshot,
} from '../domain/cashflow-note-policy.ts';

export interface CashflowNoteApi {
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  updateTransaction(id: string, changes: { notes: string }): Promise<void>;
}

export interface CashflowNotePorts {
  BUDGETS: Readonly<Record<string, { syncId: string }>>;
  connect(syncId: string): Promise<{ api: CashflowNoteApi }>;
  snapshot(api: CashflowNoteApi): Promise<CashflowNoteSnapshot>;
  backup(api: CashflowNoteApi, currency: string, before: CashflowNoteSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<CashflowNoteLedger>;
  requireRun(): Promise<CashflowNoteLedger>;
  save(ledger: CashflowNoteLedger): Promise<void>;
}

export async function amendCashflowNotes(p: CashflowNoteCandidate, commit: boolean, d: CashflowNotePorts): Promise<Record<string, unknown>> {
 const BUDGETS=d.BUDGETS;assert(BUDGETS[p.currency]);let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before:CashflowNoteSnapshot,action:CashflowNoteAction,dir:string;
 try{before=await d.snapshot(api);action=classifyCashflowNotes(p,before,ledger,BUDGETS);if(!commit)return {...action,candidate:p};if(action.action==='existing')return {...action,verified:true,backup:ledger.cashflowNotesAmendments?.[p.oldTransaction.id].backup};dir=await d.backup(api,p.currency,before);await d.json(dir+'/cashflow-notes-amendment.json',{candidate:p,newNotes:action.newNotes});await api.sync();eq(await d.snapshot(api),before,'Budget changed before amendment');classifyCashflowNotes(p,before,await d.requireRun(),BUDGETS);await api.updateTransaction(p.oldTransaction.id,{notes:action.newNotes});await api.sync()}finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));try{const after=await d.snapshot(api),expected={...before!,transactions:before!.transactions.map(t=>t.id===p.oldTransaction.id?{...t,notes:action!.newNotes}:t)};eq(after,expected,'Unrelated budget state changed');await d.json(dir!+'/after.json',after);ledger=await d.requireRun();ledger.cashflowNotesAmendments??={};ledger.cashflowNotesAmendments[p.oldTransaction.id]={candidate:p,backup:dir!,verifiedAt:new Date().toISOString()};await d.save(ledger);return {...action!,verified:true,backup:dir!}}finally{await api.shutdown()}}

function canon(v: unknown): unknown {return Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;}
function eq(a: unknown,b: unknown,m: string): void {assert.deepEqual(canon(a),canon(b),m);}
