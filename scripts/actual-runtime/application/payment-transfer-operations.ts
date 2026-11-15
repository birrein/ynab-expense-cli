import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyPaymentTransfer, equalPaymentTransfer as eq, pair, type PaymentTransferCandidate, type PaymentTransferLedger, type PaymentTransferResult, type PaymentTransferSnapshot } from '../domain/payment-transfer-policy.ts';

export interface PaymentTransferApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, changes: { payee: string; category: null }): Promise<void>;
}
export interface PaymentTransferPorts {
  connect(syncId: string): Promise<{ api: PaymentTransferApi }>;
  snapshot(api: PaymentTransferApi): Promise<PaymentTransferSnapshot>;
  backup(api: PaymentTransferApi, currency: string, before: PaymentTransferSnapshot): Promise<string>;
  requireRun(): Promise<PaymentTransferLedger>;
  readState(): Promise<PaymentTransferLedger>;
  save(ledger: PaymentTransferLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
}

export async function convertPaymentTransfer(p: PaymentTransferCandidate, commit: boolean, d: PaymentTransferPorts): Promise<Record<string, unknown>> {
 assert(Object.hasOwn(BUDGETS,p.currency));let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before: PaymentTransferSnapshot,action: PaymentTransferResult,dir: string;
 try{before=await d.snapshot(api);action=classifyPaymentTransfer(p,before,ledger);if(!commit)return {...action,candidate:p};if(action.action==='existing')return {...action,verified:true,backup:ledger.paymentTransferConversions![p.transactionId]!.backup};
 dir=await d.backup(api,p.currency,before);await d.json(dir+'/payment-transfer-conversion.json',{candidate:p});await api.sync();eq(await d.snapshot(api),before,'Budget changed before conversion');classifyPaymentTransfer(p,before,await d.requireRun());await api.updateTransaction(p.transactionId,{payee:action.newPayee,category:null});
 let ready=false;for(let i=0;i<30;i++){const current=await d.snapshot(api);const t=current.transactions.find(x=>x.id===p.transactionId);if(t?.transfer_id&&t.payee===action.newPayee&&t.category===null){pair(p,current,t);ready=true;break}await new Promise(r=>setTimeout(r,200));}assert(ready,'Conversion incomplete: investigate by source and backup');await api.sync();
 }finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));try{const after=await d.snapshot(api),original=before!.transactions.find(x=>x.id===p.transactionId),t=after.transactions.find(x=>x.id===p.transactionId);assert(t);const leg=pair(p,after,t);eq(t,{...original,payee:action!.newPayee,category:null,transfer_id:leg.id},'Original transaction changed unexpectedly');
 const {transactions:at,balances:ab,...ar}=after,{transactions:bt,balances:bb,...br}=before!;eq(ar,br,'Unrelated budget state changed');assert.equal(at.length,bt.length+1);const byId=new Map(at.map(x=>[x.id,x]));assert.equal(byId.size,at.length);for(const x of bt)if(x.id!==p.transactionId)eq(byId.get(x.id),x,'Other transaction changed');for(const [id,b] of Object.entries(bb))assert.equal(ab[id],b+(id===p.destination?-p.amount:0),'Balance mismatch');
 await d.json(dir!+'/after.json',after);ledger=await d.requireRun();ledger.paymentTransferConversions??={};ledger.paymentTransferConversions[p.transactionId]={candidate:p,legId:leg.id,backup:dir!,verifiedAt:new Date().toISOString()};await d.save(ledger);return {...action!,legId:leg.id,verified:true,backup:dir!};
 }finally{await api.shutdown()}
}
