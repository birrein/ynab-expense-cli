import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifySplitAmount,corrected,eq} from '../domain/historical-split-amount-policy.ts';
import type {SplitAmountCandidate,SplitAmountSnapshot,SplitAmountLedger,SplitAmountAction,SplitAmountParent,SplitAmountChild} from '../domain/historical-split-amount-policy.ts';
export {classifySplitAmount};
export interface SplitAmountApi {
 sync(): Promise<void>; shutdown(): Promise<void>;
 updateTransaction(id: string, patch: {amount: number; payee?: unknown; subtransactions: SplitAmountChild[]}): Promise<unknown>;
 getTransactions(account: string,since: string,until: string): Promise<SplitAmountParent[]>;
}
export interface SplitAmountPorts {
 readState(): Promise<SplitAmountLedger>; requireRun(): Promise<SplitAmountLedger>; save(ledger: SplitAmountLedger): Promise<void>;
 connect(syncId: string): Promise<{api: SplitAmountApi}>; snapshot(api: SplitAmountApi): Promise<SplitAmountSnapshot>;
 backup(api: SplitAmountApi,currency: string,before: SplitAmountSnapshot): Promise<string>; json(path: string,value: unknown): Promise<void>;
}
export type SplitAmountResult=SplitAmountAction & {candidate?: SplitAmountCandidate; verified?: boolean; backup?: string};

export async function correctSplitAmount(p: SplitAmountCandidate,commit: boolean,d: SplitAmountPorts): Promise<SplitAmountResult> {
 let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before: SplitAmountSnapshot,action: SplitAmountAction,dir: string;
 try{before=await d.snapshot(api);action=classifySplitAmount(p,before,ledger);if(!commit)return {...action,candidate:p};if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalSplitAmountCorrections![p.oldParent.id].backup};
  dir=await d.backup(api,p.currency,before);await d.json(dir+'/split-amount-correction.json',{candidate:p});await api.sync();eq(await d.snapshot(api),before,'Budget changed');classifySplitAmount(p,before,await d.requireRun());
  const target=corrected(p);await api.updateTransaction(target.id,{amount:target.amount,payee:target.payee,subtransactions:target.subtransactions});let updated;for(let i=0;i<50;i++){updated=(await api.getTransactions(target.account,target.date,target.date)).find(t=>t.id===target.id);if(updated&&updated.amount===target.amount)break;await new Promise(r=>setTimeout(r,100))}eq(updated,target,'Updated split differs; inspect backup and live state');await api.sync();
 }finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));try{const after=await d.snapshot(api),expected=structuredClone(before),old=p.oldParent;expected.transactions=expected.transactions.map(t=>t.id===old.id?corrected(p):t);expected.balances[old.account]+=p.newParentAmount-old.amount;
  const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;eq(ar,br,'Unrelated state or balances changed');assert.equal(at.length,bt.length);const byId=new Map(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length);for(const t of bt)eq(byId.get(t.id),t,'Transaction differs');
  await d.json(dir+'/after.json',after);ledger=await d.requireRun();ledger.historicalSplitAmountCorrections??={};ledger.historicalSplitAmountCorrections[old.id]={candidate:p,backup:dir,verifiedAt:new Date().toISOString()};await d.save(ledger);return {...action,verified:true,backup:dir};
 }finally{await api.shutdown()}
}
