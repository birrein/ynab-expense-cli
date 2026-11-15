import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import {
  classifyTransferDestination,
  equalTransferDestination as equal,
  type TransferDestinationCandidate,
  type TransferDestinationLedger,
  type TransferDestinationResult,
  type TransferDestinationSnapshot,
} from '../domain/transfer-destination-policy.ts';

export interface TransferDestinationApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, changes: { payee: string }): Promise<void>;
}

export interface TransferDestinationPorts {
  connect(syncId: string): Promise<{ api: TransferDestinationApi }>;
  snapshot(api: TransferDestinationApi): Promise<TransferDestinationSnapshot>;
  backup(api: TransferDestinationApi, currency: string, before: TransferDestinationSnapshot): Promise<string>;
  requireRun(): Promise<TransferDestinationLedger>;
  readState(): Promise<TransferDestinationLedger>;
  save(ledger: TransferDestinationLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
}

export async function correctTransferDestination(p: TransferDestinationCandidate,commit: boolean,d: TransferDestinationPorts): Promise<Record<string, unknown>> {
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported budget');let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before: TransferDestinationSnapshot,action: TransferDestinationResult,dir: string|null=null;
 try{before=await d.snapshot(api);action=classifyTransferDestination(p,before,ledger);if(!commit)return {...action,candidate:p};
  if(action.action!=='existing'){dir=await d.backup(api,p.currency,before);await d.json(dir+'/transfer-destination-amendment.json',{candidate:p});await api.sync();equal(await d.snapshot(api),before,'Budget changed before transfer correction');classifyTransferDestination(p,before,await d.requireRun());await api.updateTransaction(p.originId,{payee:action.newPayee});await api.sync();}
 }finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));
 try{const after=await d.snapshot(api),lease=await d.requireRun();assert.equal(classifyTransferDestination(p,after,lease).action,'existing','Corrected transfer did not verify');
  const expected={...before!,transactions:before!.transactions.map(t=>t.id===p.originId?{...t,payee:action!.newPayee}:t.id===p.legId?{...t,account:p.newDestination}:t),balances:{...before!.balances}};
  if(action!.action!=='existing'){expected.balances[p.oldDestination]+=p.amount;expected.balances[p.newDestination]-=p.amount;}
  const {transactions:afterTransactions,...afterRest}=after,{transactions:expectedTransactions,...expectedRest}=expected;equal(afterRest,expectedRest,'Unrelated budget data or balances changed');assert.equal(afterTransactions.length,expectedTransactions.length,'Transaction count changed');const byId=new Map(afterTransactions.map(t=>[t.id,t]));assert.equal(byId.size,afterTransactions.length,'Duplicate transaction IDs');for(const t of expectedTransactions)equal(byId.get(t.id),t,'Unrelated transaction changed '+t.id);if(dir)await d.json(dir+'/after.json',after);
  lease.historicalTransferAmendments??={};const h=lease.historicalTransferAmendments[p.originId]??=[];if(!h.some(x=>x.legId===p.legId&&x.oldDestination===p.oldDestination&&x.newDestination===p.newDestination))h.push({legId:p.legId,oldDestination:p.oldDestination,newDestination:p.newDestination,sourceIds:p.sourceIds,evidence:p.evidence,verifiedAt:new Date().toISOString(),backup:dir,recovered:!dir});lease.historicalTransferAmendments[p.originId]=h;await d.save(lease);return {...action!,verified:true,backup:dir};
 }finally{await api.shutdown();}
}
