import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifySplitRefund,eq,expectedParent,refundNotes,verifyRefund} from '../domain/split-refund-policy.ts';
import type {SplitRefundCandidate,SplitRefundSnapshot,SplitRefundLedger,SplitRefundAction,SplitRefundTransaction,SplitRefundParent} from '../domain/split-refund-policy.ts';
export {classifySplitRefund};
export interface SplitRefundAddition {
 date: string; amount: number; payee?: string | null; category?: string | null; imported_id: string; notes: string; cleared: boolean;
}
export interface SplitRefundApi {
 sync(): Promise<void>; shutdown(): Promise<void>;
 updateTransaction(id: string,patch: Pick<SplitRefundParent,'amount'|'payee'|'notes'|'subtransactions'>): Promise<unknown>;
 getTransactions(account: string,since: string,until: string): Promise<SplitRefundTransaction[]>;
 addTransactions(account: string,transactions: SplitRefundAddition[],options: {runTransfers: boolean; learnCategories: boolean}): Promise<unknown>;
}
export interface SplitRefundPorts {
 readState(): Promise<SplitRefundLedger>; requireRun(): Promise<SplitRefundLedger>; save(ledger: SplitRefundLedger): Promise<void>;
 connect(syncId: string): Promise<{api: SplitRefundApi}>; snapshot(api: SplitRefundApi): Promise<SplitRefundSnapshot>;
 backup(api: SplitRefundApi,currency: string,before: SplitRefundSnapshot): Promise<string>; json(path: string,value: unknown): Promise<void>;
}
export type SplitRefundResult=SplitRefundAction & {candidate?: SplitRefundCandidate; verified?: boolean; backup?: string; refundId?: string};
export async function reconstructSplitRefund(p: SplitRefundCandidate,commit: boolean,d: SplitRefundPorts): Promise<SplitRefundResult> {
 let l=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before: SplitRefundSnapshot,action: SplitRefundAction,dir: string,refundId: string;
 try{before=await d.snapshot(api);action=classifySplitRefund(p,before,l);if(!commit)return {...action,candidate:p};if(action.action==='existing')return {...action,verified:true,backup:l.splitPurchaseRefunds![p.oldParent.id].backup};
  dir=await d.backup(api,p.currency,before);await d.json(dir+'/split-purchase-refund.json',{candidate:p});await api.sync();eq(await d.snapshot(api),before,'Budget changed');classifySplitRefund(p,before,await d.requireRun());
  const target=expectedParent(p);await api.updateTransaction(target.id,{amount:target.amount,payee:target.payee,notes:target.notes,subtransactions:target.subtransactions});
  let modified;for(let i=0;i<50;i++){modified=(await api.getTransactions(target.account,target.date,target.date)).find(t=>t.id===target.id);if(modified?.amount===target.amount)break;await new Promise(r=>setTimeout(r,100))}eq(modified,target,'Purchase write differs; inspect backup and live state');
  await api.addTransactions(target.account,[{date:p.refundDate,amount:p.refundAmount,payee:target.payee,category:target.subtransactions.find(c=>c.id===p.childId)!.category,imported_id:p.refundSource,notes:refundNotes(p),cleared:false}],{runTransfers:false,learnCategories:false});await api.sync();
 }finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));try{const after=await d.snapshot(api),refunds=after.transactions.filter(x=>x.imported_id===p.refundSource);assert.equal(refunds.length,1,'Refund missing or duplicated; inspect backup');verifyRefund(p,refunds[0]);refundId=refunds[0].id;const target=expectedParent(p);eq(after.transactions.find(x=>x.id===target.id),target,'Purchase readback mismatch');const {transactions:at,...ar}=after,{transactions:bt,...br}=before;eq(ar,br,'Other data or net balances changed');assert.equal(at.length,bt.length+1);const byId=new Map(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length);for(const t of bt)if(t.id!==target.id)eq(byId.get(t.id),t,'Other transaction changed '+t.id);
  await d.json(dir+'/after.json',after);l=await d.requireRun();for(const id of p.oldRecord.sourceIds)eq(l.records[id],p.oldRecord,'Ledger changed');assert(!l.records[p.refundSource]);for(const id of p.oldRecord.sourceIds)l.records[id]={...p.oldRecord,amount:target.amount,splitRefundBackup:dir};l.records[p.refundSource]={transactionId:refundId,currency:p.currency,account:target.account,date:p.refundDate,amount:p.refundAmount,payee:p.oldRecord.payee,category:target.subtransactions.find(c=>c.id===p.childId)!.category,sourceIds:[p.refundSource],refundOf:target.id,status:'registered',verifiedAt:new Date().toISOString(),backup:dir};l.splitPurchaseRefunds??={};l.splitPurchaseRefunds[target.id]={candidate:p,refundId,backup:dir,verifiedAt:new Date().toISOString()};await d.save(l);return {...action,refundId,verified:true,backup:dir};
 }finally{await api.shutdown()}
}
