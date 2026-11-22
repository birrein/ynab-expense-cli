import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifySplitInstallmentReplacement, eq, itemKey } from '../domain/split-installment-replacement-policy.ts';
import type { SplitInstallmentAudit, SplitInstallmentChild, SplitInstallmentLedger, SplitInstallmentReplacementAction, SplitInstallmentReplacementCandidate, SplitInstallmentSnapshot, SplitInstallmentTransaction } from '../domain/split-installment-replacement-policy.ts';

export interface SplitInstallmentReplacementApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, fields: Record<string, unknown>): Promise<unknown>;
  addTransactions(account: string, items: Array<Record<string, unknown>>, options: { runTransfers: false; learnCategories: false }): Promise<unknown>;
}

export interface SplitInstallmentReplacementPorts {
  connect(syncId: string): Promise<{ api: SplitInstallmentReplacementApi }>;
  snapshot(api: SplitInstallmentReplacementApi): Promise<SplitInstallmentSnapshot>;
  backup(api: SplitInstallmentReplacementApi, currency: string, before: SplitInstallmentSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  requireRun(): Promise<SplitInstallmentLedger>;
  readState(): Promise<SplitInstallmentLedger>;
  save(state: SplitInstallmentLedger): Promise<void>;
  today(): string;
}

export type SplitInstallmentReplacementResult =
  | { action: 'existing'; id: string; ids: string[]; candidate?: SplitInstallmentReplacementCandidate; verified?: boolean; backup?: string }
  | { action: 'replace'; id: string; allocations?: Array<{ number: number; date: string; amount: number; allocations: SplitInstallmentReplacementCandidate['installments'][number]['allocations'] }>; ids?: string[]; candidate?: SplitInstallmentReplacementCandidate; verified?: boolean; backup?: string };

type SplitInstallmentNoteCandidate = SplitInstallmentReplacementCandidate;
type SplitInstallmentNoteRow = SplitInstallmentReplacementCandidate['installments'][number];

const notes=(p:SplitInstallmentNoteCandidate,x:SplitInstallmentNoteRow):string=>`${p.oldParent.notes}\nCuota ${x.number}/${p.installments.length}; distribución proporcional de artículos.\nhttps://mail.google.com/mail/u/0/#all/${p.purchaseMessageId}\nhttps://drive.google.com/file/d/${x.statementId}/view\nsource=${x.sourceId}`;
const expectedFirst=(p:SplitInstallmentNoteCandidate):SplitInstallmentTransaction=>{const x=p.installments[0]!;return {...p.oldParent,date:x.date,amount:x.amount,notes:notes(p,x),imported_id:x.sourceId,
 subtransactions:p.oldParent.subtransactions.map((child,i)=>({...child,date:x.date,amount:x.allocations[i]!.amount}))};};
function verifyAdded(p:SplitInstallmentNoteCandidate,x:SplitInstallmentNoteRow,t:SplitInstallmentTransaction):void{
 const old=p.oldParent;assert(t&&t.id!==old.id&&t.is_parent&&!t.is_child&&!t.parent_id&&!t.transfer_id&&!t.schedule&&!t.reconciled&&!t.cleared,'Invalid new parent');
 assert.equal(t.account,old.account);assert.equal(t.payee,old.payee);assert.equal(t.category??null,null);assert.equal(t.date,x.date);assert.equal(t.amount,x.amount);assert.equal(t.notes,notes(p,x));assert.equal(t.imported_id,x.sourceId);
 assert(Array.isArray(t.subtransactions)&&t.subtransactions.length===old.subtransactions.length,'Child count differs');
 const keys=new Set<string>();for(const [i,child] of old.subtransactions.entries()){
  const found: SplitInstallmentChild[]=t.subtransactions.filter(c=>itemKey(c)===itemKey(child));assert.equal(found.length,1,'Child identity differs');const c=found[0]!;
  assert(c.id&&!keys.has(c.id)&&!old.subtransactions.some(z=>z.id===c.id)&&c.is_child&&!c.is_parent&&c.parent_id===t.id&&!c.transfer_id&&!c.schedule&&!c.reconciled&&!c.cleared,'Invalid new child');keys.add(c.id);
  assert.equal(c.account,old.account);assert.equal(c.date,x.date);assert.equal(c.amount,x.allocations[i].amount);
 }
}

export async function replaceSplitInstallments(p: SplitInstallmentReplacementCandidate,commit: boolean,d: SplitInstallmentReplacementPorts): Promise<SplitInstallmentReplacementResult>{
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported budget');let l=commit?await d.requireRun():await d.readState();
 let {api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before!:SplitInstallmentSnapshot,action!:SplitInstallmentReplacementAction,dir!:string;
 try{
  before=await d.snapshot(api);action=classifySplitInstallmentReplacement(p,before,l,d.today());if(!commit)return {...action,candidate:p};
  if(action.action==='existing')return {...action,verified:true,backup:l.historicalSplitInstallmentReplacements![p.oldParent.id].backup};
  dir=await d.backup(api,p.currency,before);await d.json(dir+'/historical-split-installment-replacement.json',{candidate:p});
  await api.sync();eq(await d.snapshot(api),before,'Budget changed before replacement');l=await d.requireRun();classifySplitInstallmentReplacement(p,before,l,d.today());
  l.historicalSplitInstallmentReplacements??={};l.historicalSplitInstallmentReplacements[p.oldParent.id]={status:'pending',candidate:p,backup:dir};await d.save(l);
  const first=expectedFirst(p);await api.updateTransaction(first.id,{date:first.date,amount:first.amount,payee:first.payee,notes:first.notes,imported_id:first.imported_id,subtransactions:first.subtransactions});
  let updated: SplitInstallmentTransaction | undefined;for(let i=0;i<50;i++){updated=(await d.snapshot(api)).transactions.find(t=>t.id===first.id);if(updated?.date===first.date&&updated.amount===first.amount)break;await new Promise(r=>setTimeout(r,200));}
  eq(updated,first,'First split differs; inspect pending audit and backup');await d.requireRun();
  const rest=p.installments.slice(1).map(x=>({date:x.date,amount:x.amount,payee:p.oldParent.payee,category:null,is_parent:true,imported_id:x.sourceId,notes:notes(p,x),cleared:false,
   subtransactions:p.oldParent.subtransactions.map((c,i)=>({amount:x.allocations[i]!.amount,category:c.category,payee:c.payee,notes:c.notes}))}));
  await api.addTransactions(p.oldParent.account,rest,{runTransfers:false,learnCategories:false});await api.sync();
 }finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));
 try{
  const after=await d.snapshot(api),ids:string[]=[p.oldParent.id],tx:SplitInstallmentTransaction[]=[];const first=after.transactions.filter(t=>t.id===p.oldParent.id);assert.equal(first.length,1);eq(first[0],expectedFirst(p),'First split differs');tx.push(first[0]!);
  for(const x of p.installments.slice(1)){const found=after.transactions.filter(t=>t.imported_id===x.sourceId);assert.equal(found.length,1,'New installment missing or duplicated');verifyAdded(p,x,found[0]!);assert(!ids.includes(found[0].id),'Duplicate installment ID');ids.push(found[0]!.id);tx.push(found[0]!);}
  assert.equal(after.transactions.length,before.transactions.length+p.installments.length-1,'Unexpected transaction count');const byId=new Map<string,SplitInstallmentTransaction>(after.transactions.map(t=>[t.id,t] as [string,SplitInstallmentTransaction]));assert.equal(byId.size,after.transactions.length);
  for(const t of before.transactions)if(t.id!==p.oldParent.id)eq(byId.get(t.id),t,'Unrelated transaction changed');
  for(const k of Object.keys(before).filter(k=>k!=='transactions'))eq(after[k],before[k],`Unrelated ${k} changed`);
  await d.json(dir+'/after.json',after);l=await d.requireRun();const audit=l.historicalSplitInstallmentReplacements?.[p.oldParent.id] as SplitInstallmentAudit;assert.equal(audit?.status,'pending');eq(audit.candidate,p,'Pending audit changed');
  Object.assign(audit,{status:'complete',ids,transactions:tx,verifiedAt:new Date().toISOString()});assert.equal(classifySplitInstallmentReplacement(p,after,l,d.today()).action,'existing');await d.save(l);
  return {action:'replace',id:p.oldParent.id,ids,verified:true,backup:dir};
 }finally{await api.shutdown();}
}
