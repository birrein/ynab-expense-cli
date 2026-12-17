import assert from 'node:assert/strict';
import { classifyTransactionNotesAmendment, notesBudgets, replacement, type NotesAction, type NotesAudit, type NotesCandidate, type NotesLedger, type NotesSnapshot } from '../domain/transaction-notes-policy.ts';
export { classifyTransactionNotesAmendment } from '../domain/transaction-notes-policy.ts';

export interface NotesApi {
 sync():Promise<unknown>;
 shutdown():Promise<unknown>;
 updateTransaction(id:string,patch:{notes:string}):Promise<unknown>;
}
export interface NotesPorts {
 requireRun():Promise<NotesLedger>;
 readState():Promise<NotesLedger>;
 connect(syncId:string):Promise<{api:NotesApi}>;
 snapshot(api:NotesApi):Promise<NotesSnapshot>;
 backup(api:NotesApi,currency:string,before:NotesSnapshot):Promise<string>;
 json(path:string,value:unknown):Promise<unknown>;
 save(ledger:NotesLedger):Promise<unknown>;
}

export async function amendTransactionNotes(p:NotesCandidate,commit:boolean,d:NotesPorts){
 // Validate before obtaining credentials or connecting, including the budget allowlist.
 replacement(p);
 const ledger=commit?await d.requireRun():await d.readState();
 let {api}=await d.connect(notesBudgets[p.currency].syncId);
 let before:NotesSnapshot,action:NotesAction,dir:string|null=null;
 try{
  before=await d.snapshot(api);action=classifyTransactionNotesAmendment(p,before,ledger);
  if(!commit)return {...action,candidate:p};
  if(action.action!=='existing'){
   dir=await d.backup(api,p.currency,before);
   await d.json(dir+'/notes-amendment.json',{candidate:p,newNotes:action.newNotes});
   await api.sync();
   const latest=await d.snapshot(api);
   assert.deepEqual(latest,before,'Budget changed before notes amendment');
   classifyTransactionNotesAmendment(p,latest,await d.requireRun());
   await api.updateTransaction(p.transactionId,{notes:action.newNotes});
   await api.sync();
  }
 }finally{await api.shutdown();}
 // Independent download is required even when recovering a successful prior write.
 ({api}=await d.connect(notesBudgets[p.currency].syncId));
 try{
  const after=await d.snapshot(api),lease=await d.requireRun();
  const checked=classifyTransactionNotesAmendment(p,after,lease);
  assert.equal(checked.action,'existing','Notes missing from independent readback');
  const expected={...before,transactions:before.transactions.map(t=>t.id===p.transactionId?{...t,notes:action.newNotes}:t)};
  assert.deepEqual(after,expected,'Notes amendment changed unrelated budget data');
  if(dir)await d.json(dir+'/after.json',after);
  if(action.oldNotes!==action.newNotes){
   const audit:NotesAudit={oldNotes:p.oldNotes,newNotes:action.newNotes,evidence:p.evidence,verifiedAt:new Date().toISOString(),backup:dir,recovered:action.action==='existing',...(p.transactionTagAmendment?{operation:'add-tag',tag:p.tag}:p.transactionTagsPrefixAmendment?{operation:'prefix-tags'}:p.transactionNotesLineRepair?{operation:'repair-note-lines',priorNotes:p.priorNotes}:{})};
   for(const id of p.sourceIds){
    const r=lease.records[id],history=r.notesAmendments??[];
    if(!history.some(a=>a.oldNotes===audit.oldNotes&&a.newNotes===audit.newNotes))r.notesAmendments=[...history,audit];
   }
   await d.save(lease);
  }
  return {...action,verified:true,backup:dir};
 }finally{await api.shutdown();}
}
