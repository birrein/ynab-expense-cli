import assert from 'node:assert/strict';
import { classifyResolvedNotes, sameResolvedNotes as same, type ResolvedNoteAction, type ResolvedNoteAudit, type ResolvedNoteBudgets, type ResolvedNoteCandidate, type ResolvedNoteLedger, type ResolvedNoteSnapshot } from '../domain/resolved-notes-policy.ts';
export { classifyResolvedNotes } from '../domain/resolved-notes-policy.ts';

export interface ResolvedNoteApi {
 sync(): Promise<void>;
 shutdown(): Promise<void>;
 updateTransaction(id: string, patch: { notes: string }): Promise<unknown>;
}
export interface ResolvedNotePorts {
 BUDGETS: ResolvedNoteBudgets;
 readState(): Promise<ResolvedNoteLedger>;
 requireRun(): Promise<ResolvedNoteLedger>;
 connect(syncId: string): Promise<{ api: ResolvedNoteApi }>;
 snapshot(api: ResolvedNoteApi): Promise<ResolvedNoteSnapshot>;
 backup(api: ResolvedNoteApi, currency: string, before: ResolvedNoteSnapshot): Promise<string>;
 json(path: string, value: unknown): Promise<void>;
 save(ledger: ResolvedNoteLedger): Promise<void>;
}
export type ResolvedNoteResult = (ResolvedNoteAction & { candidate: ResolvedNoteCandidate }) | (ResolvedNoteAction & { verified: true; backup: string | null });

export async function amendResolvedNotes(p: ResolvedNoteCandidate, commit: boolean, d: ResolvedNotePorts): Promise<ResolvedNoteResult> {
 const BUDGETS = d.BUDGETS;
 assert(Object.hasOwn(BUDGETS,p.currency),'Only CLP/USD supported');
 const ledger = commit ? await d.requireRun() : await d.readState();
 let {api} = await d.connect(BUDGETS[p.currency].syncId);
 let before: ResolvedNoteSnapshot, action: ResolvedNoteAction, dir: string | null = null;
 try {
  before = await d.snapshot(api);
  action = classifyResolvedNotes(p,before,ledger,BUDGETS);
  if(!commit)return {...action,candidate:p};
  if(action.action!=='existing') {
   dir = await d.backup(api,p.currency,before);
   await d.json(dir+'/resolved-notes-amendment.json',{candidate:p,newNotes:action.newNotes});
   await api.sync();
   same(await d.snapshot(api),before,'Budget changed before amendment');
   classifyResolvedNotes(p,before,await d.requireRun(),BUDGETS);
   await api.updateTransaction(p.transactionId,{notes:action.newNotes});
   await api.sync();
  }
 } finally {
  await api.shutdown();
 }
 // A successful retry still reconnects, checks the entire graph, and saves its audit.
 ({api} = await d.connect(BUDGETS[p.currency].syncId));
 try {
  const after = await d.snapshot(api), lease = await d.requireRun();
  assert.equal(classifyResolvedNotes(p,after,lease,BUDGETS).action,'existing','Readback mismatch');
  const expected = {
   ...before,
   transactions:before.transactions.map(t=>t.id===p.transactionId?{...t,notes:action.newNotes}:t),
  };
  same(after,expected,'Unrelated data changed');
  if(dir)await d.json(dir+'/after.json',after);
  const audit: ResolvedNoteAudit = {
   oldNotes:p.oldNotes,newNotes:action.newNotes,evidence:p.evidence,
   verifiedAt:new Date().toISOString(),backup:dir,recovered:!dir,operation:'resolved-notes',
  };
  for(const id of p.sourceIds) {
   const r = lease.records![id], h = r.notesAmendments??[];
   if(!h.some(a=>a.oldNotes===audit.oldNotes&&a.newNotes===audit.newNotes))r.notesAmendments=[...h,audit];
  }
  await d.save(lease);
  return {...action,verified:true,backup:dir};
 } finally {
  await api.shutdown();
 }
}
