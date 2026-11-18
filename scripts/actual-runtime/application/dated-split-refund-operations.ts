import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifyDatedSplitRefund,eq,purchaseNotes,refundNotes,purchaseSplits,refundSplits,verifySplit} from '../domain/dated-split-refund-policy.ts';
import type {DatedSplitCandidate,DatedSplitSnapshot,DatedSplitLedger as PolicyLedger,DatedSplitAction,DatedSplitPayload,DatedSplitTransaction} from '../domain/dated-split-refund-policy.ts';
export {classifyDatedSplitRefund};
export interface DatedSplitRecord extends Record<string, unknown> {transactionId?: string; refundOf?: string}
export interface DatedSplitLedger extends PolicyLedger {records?: Record<string, DatedSplitRecord>}
export interface DatedSplitAddition {
  date: string; amount: number; payee: string; category: null; imported_id: string;
  notes: string; cleared: boolean; is_parent: boolean; subtransactions: DatedSplitPayload[];
}
export interface DatedSplitApi {
  sync(): Promise<void>; shutdown(): Promise<void>;
  addTransactions(account: string,rows: DatedSplitAddition[],options: {runTransfers: boolean; learnCategories: boolean}): Promise<unknown>;
  getTransactions(account: string,start: string,end: string): Promise<DatedSplitTransaction[]>;
}
export interface DatedSplitPorts {
  requireRun(): Promise<DatedSplitLedger>; readState(): Promise<DatedSplitLedger>; save(ledger: DatedSplitLedger): Promise<void>;
  connect(syncId: string): Promise<{api: DatedSplitApi}>; snapshot(api: DatedSplitApi): Promise<DatedSplitSnapshot>;
  backup(api: DatedSplitApi,currency: string,before: DatedSplitSnapshot): Promise<string>;
  json(path: string,value: unknown): Promise<void>;
}
export type DatedSplitResult = DatedSplitAction & {
  candidate?: DatedSplitCandidate; purchaseId?: string; refundId?: string; verified?: boolean; backup?: string;
};

export async function registerDatedSplitRefund(p: DatedSplitCandidate,commit: boolean,d: DatedSplitPorts): Promise<DatedSplitResult> {
  assert(BUDGETS[p.currency as keyof typeof BUDGETS],'Unsupported budget');
  let l=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId);
  let before: DatedSplitSnapshot,action: DatedSplitAction,dir: string,purchaseId: string;
  try {
    before=await d.snapshot(api);action=classifyDatedSplitRefund(p,before,l);
    if(!commit)return {...action,candidate:p};
    if(action.action==='existing')return {...action,verified:true,backup:l.datedSplitRefunds![p.purchaseSources[0]].backup};
    dir=await d.backup(api,p.currency,before);
    await d.json(dir+'/dated-split-refund.json',{candidate:p});
    await api.sync();eq(await d.snapshot(api),before,'Budget changed');
    l=await d.requireRun();eq(classifyDatedSplitRefund(p,before,l),action,'Preview changed');
    l.datedSplitRefunds??={};l.datedSplitRefunds[p.purchaseSources[0]]={status:'pending',candidate:p,backup:dir};
    await d.save(l);await d.requireRun();
    await api.addTransactions(p.account,[{date:p.purchaseDate,amount:p.purchaseAmount,payee:p.payee,category:null,
      imported_id:'gmail:'+p.purchaseSources[0],notes:purchaseNotes(p),cleared:false,is_parent:true,
      subtransactions:purchaseSplits(p)}],{runTransfers:false,learnCategories:false});
    let matches: DatedSplitTransaction[]=[];
    for(let i=0;i<50;i++) {
      matches=(await api.getTransactions(p.account,p.purchaseDate,p.purchaseDate)).filter(t=>t.imported_id==='gmail:'+p.purchaseSources[0]);
      if(matches.length)break;
      await new Promise(r=>setTimeout(r,100));
    }
    assert.equal(matches.length,1,'Purchase missing or duplicated');
    verifySplit(p,matches[0],'purchase');purchaseId=matches[0].id;await d.requireRun();
    await api.addTransactions(p.account,[{date:p.refundDate,amount:p.refundAmount,payee:p.payee,category:null,
      imported_id:'gmail:'+p.refundSources[0],notes:refundNotes(p,purchaseId),cleared:false,is_parent:true,
      subtransactions:refundSplits(p)}],{runTransfers:false,learnCategories:false});
    await api.sync();
  } finally {await api.shutdown()}
  ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));
  try {
    const after=await d.snapshot(api),a=after.transactions.filter(x=>x.imported_id==='gmail:'+p.purchaseSources[0]),
      b=after.transactions.filter(x=>x.imported_id==='gmail:'+p.refundSources[0]);
    assert.equal(a.length,1);assert.equal(b.length,1);assert.equal(a[0].id,purchaseId);
    verifySplit(p,a[0],'purchase');verifySplit(p,b[0],'refund',purchaseId);
    const {transactions:at,balances:ab,...ar}=after,{transactions:bt,balances:bb,...br}=before;
    eq(ar,br,'Unrelated state changed');assert.equal(at.length,bt.length+2);
    const byId=new Map(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length);
    for(const t of bt)eq(byId.get(t.id),t,'Other transaction changed');
    eq(Object.keys(ab).sort(),Object.keys(bb).sort(),'Accounts changed');
    for(const [id,v] of Object.entries(bb))assert.equal(ab[id],v+(id===p.account?p.purchaseAmount+p.refundAmount:0),'Unexpected balance');
    await d.json(dir+'/after.json',after);l=await d.requireRun();
    eq(l.datedSplitRefunds?.[p.purchaseSources[0]],{status:'pending',candidate:p,backup:dir},'Intent changed');
    for(const id of [...p.purchaseSources,...p.refundSources])assert(!l.records?.[id],'Ledger source changed');
    l.records??={};const now=new Date().toISOString();
    for(const id of p.purchaseSources)l.records[id]={transactionId:a[0].id,currency:p.currency,account:p.account,
      date:p.purchaseDate,amount:p.purchaseAmount,payee:p.payee,category:null,sourceIds:p.purchaseSources,
      status:'registered',verifiedAt:now,backup:dir};
    for(const id of p.refundSources)l.records[id]={transactionId:b[0].id,currency:p.currency,account:p.account,
      date:p.refundDate,amount:p.refundAmount,payee:p.payee,category:null,sourceIds:p.refundSources,refundOf:a[0].id,
      status:'registered',verifiedAt:now,backup:dir};
    l.datedSplitRefunds![p.purchaseSources[0]]={status:'complete',candidate:p,backup:dir,purchaseId:a[0].id,refundId:b[0].id,verifiedAt:now};
    await d.save(l);return {...action,purchaseId:a[0].id,refundId:b[0].id,verified:true,backup:dir};
  } finally {await api.shutdown()}
}
