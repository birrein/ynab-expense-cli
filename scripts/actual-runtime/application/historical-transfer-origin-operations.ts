import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyTransferOrigin, transferOriginEqual as eq } from '../domain/historical-transfer-origin-policy.ts';
import type { TransferOriginCandidate, TransferOriginSnapshot, TransferOriginLedger, TransferOriginAction } from '../domain/historical-transfer-origin-policy.ts';
export { classifyTransferOrigin };

export interface TransferOriginApi {
 sync(): Promise<void>;
 shutdown(): Promise<void>;
 updateTransaction(id: string, patch: {payee: string}): Promise<unknown>;
}
export interface TransferOriginPorts {
 requireRun(): Promise<TransferOriginLedger>;
 readState(): Promise<TransferOriginLedger>;
 connect(syncId: string): Promise<{api: TransferOriginApi}>;
 snapshot(api: TransferOriginApi): Promise<TransferOriginSnapshot>;
 backup(api: TransferOriginApi, currency: string, before: TransferOriginSnapshot): Promise<string>;
 json(path: string, value: unknown): Promise<void>;
 save(ledger: TransferOriginLedger): Promise<void>;
}
export type TransferOriginResult = TransferOriginAction & {candidate?: TransferOriginCandidate; verified?: boolean; backup?: string};

export async function correctTransferOrigin(p: TransferOriginCandidate,commit: boolean,ctx: TransferOriginPorts): Promise<TransferOriginResult> {
 assert(Object.hasOwn(BUDGETS,p.currency));let ledger=commit?await ctx.requireRun():await ctx.readState(),{api}=await ctx.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before: TransferOriginSnapshot,dir: string,action: TransferOriginAction;
 try{before=await ctx.snapshot(api);action=classifyTransferOrigin(p,before,ledger);if(!commit)return{...action,candidate:p};if(action.action==='existing')return{...action,verified:true,backup:ledger.transferOriginCorrections![p.oldOrigin.id].backup};
  dir=await ctx.backup(api,p.currency,before);await ctx.json(dir+'/transfer-origin-correction.json',{candidate:p});await api.sync();eq(await ctx.snapshot(api),before,'Budget changed before correction');ledger=await ctx.requireRun();classifyTransferOrigin(p,before,ledger);ledger.transferOriginCorrections??={};ledger.transferOriginCorrections[p.oldOrigin.id]={status:'pending',candidate:p,backup:dir};await ctx.save(ledger);
  await api.updateTransaction(p.oldDestination.id,{payee:action.newPayee});let done=false;for(let i=0;i<50;i++){const s=await ctx.snapshot(api),a=s.transactions.find(t=>t.id===p.oldOrigin.id),b=s.transactions.find(t=>t.id===p.oldDestination.id);if(a?.account===p.newOrigin&&b?.payee===action.newPayee){done=true;break}await new Promise(r=>setTimeout(r,100))}assert(done,'Update incomplete: inspect pending audit and backup');await api.sync();
 }finally{await api.shutdown()}
 ({api}=await ctx.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));try{const after=await ctx.snapshot(api),expected={...before,transactions:before.transactions.map(t=>t.id===p.oldOrigin.id?{...t,account:p.newOrigin}:t.id===p.oldDestination.id?{...t,payee:action.newPayee}:t),balances:{...before.balances}};expected.balances[p.oldOrigin.account]-=p.oldOrigin.amount;expected.balances[p.newOrigin]+=p.oldOrigin.amount;
  const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;eq(ar,br,'Other state or balances changed');assert.equal(at.length,bt.length);const byId=new Map(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length);for(const t of bt)eq(byId.get(t.id),t,'Transaction changed unexpectedly');await ctx.json(dir+'/after.json',after);ledger=await ctx.requireRun();const audit=ledger.transferOriginCorrections?.[p.oldOrigin.id];assert.equal(audit?.status,'pending');eq(audit.candidate,p);ledger.transferOriginCorrections![p.oldOrigin.id]={...audit,status:'complete',verifiedAt:new Date().toISOString()};await ctx.save(ledger);return{...action,verified:true,backup:dir};
 }finally{await api.shutdown()}
}
