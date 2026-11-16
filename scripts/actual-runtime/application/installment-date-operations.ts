import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyInstallmentDate } from '../domain/installment-date-policy.ts';

type Candidate = Parameters<typeof classifyInstallmentDate>[0];
type Snapshot = Parameters<typeof classifyInstallmentDate>[1];
type Ledger = Parameters<typeof classifyInstallmentDate>[2];
type Classification = ReturnType<typeof classifyInstallmentDate>;
type Transaction = Snapshot['transactions'][number];

interface InstallmentDateApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, changes: { date: string }): Promise<void>;
}

export interface InstallmentDateDependencies {
  connect(syncId: string): Promise<{ api: InstallmentDateApi }>;
  snapshot(api: InstallmentDateApi): Promise<Snapshot>;
  backup(api: InstallmentDateApi, currency: string, before: Snapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<Ledger>;
  requireRun(): Promise<Ledger>;
  save(state: Ledger): Promise<void>;
}

export type InstallmentDateResult = Classification & {
  candidate?: Candidate;
  verified?: boolean;
  backup?: string;
};

const canonical = (x: unknown): unknown => Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object' ?
  Object.fromEntries(Object.keys(x).sort().map(k => [k,canonical((x as Record<string, unknown>)[k])])) : x;
const equal = (a: unknown,b: unknown,msg: string): void => assert.deepEqual(canonical(a),canonical(b),msg);

export async function amendInstallmentDate(p: Candidate,commit: boolean,d: InstallmentDateDependencies): Promise<InstallmentDateResult>{
  assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');let ledger: Ledger=commit?await d.requireRun():await d.readState();
  let {api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before: Snapshot,action: Classification,dir: string;
  try{
    before=await d.snapshot(api);action=classifyInstallmentDate(p,before,ledger);
    if(!commit)return {...action,candidate:p};
    if(action.action==='existing')return {...action,verified:true,backup:ledger.historicalInstallmentDateCorrections![p.oldTransaction.id]!.backup};
    dir=await d.backup(api,p.currency,before);await d.json(dir+'/installment-date-correction.json',{candidate:p});
    await api.sync();equal(await d.snapshot(api),before,'Budget changed before correction');
    ledger=await d.requireRun();classifyInstallmentDate(p,before,ledger);ledger.historicalInstallmentDateCorrections??={};
    ledger.historicalInstallmentDateCorrections[p.oldTransaction.id]={status:'pending',candidate:p,backup:dir};await d.save(ledger);
    await api.updateTransaction(p.oldTransaction.id,{date:p.newDate});
    let ready=false;
    for(let i=0;i<30;i++){const state=await d.snapshot(api),target=state.transactions.find(t=>t.id===p.oldTransaction.id);
      if(target?.date===p.newDate){equal(target,{...p.oldTransaction,date:p.newDate},'Target changed unexpectedly');ready=true;break}
      await new Promise(resolve=>setTimeout(resolve,200));}
    assert(ready,'Date update incomplete; inspect source and backup');await api.sync();
  }finally{await api.shutdown()}
  ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));
  try{
    const after=await d.snapshot(api),byId=new Map(after.transactions.map(t=>[t.id,t]));
    assert.equal(after.transactions.length,before.transactions.length,'Unexpected transaction count');
    assert.equal(byId.size,after.transactions.length,'Duplicate transaction IDs');
    for(const t of before.transactions)equal(byId.get(t.id),t.id===p.oldTransaction.id?{...t,date:p.newDate}:t,'Transaction changed unexpectedly');
    for(const key of Object.keys(before).filter(k=>k!=='transactions'))equal((after as Record<string, unknown>)[key],(before as Record<string, unknown>)[key],`Unrelated ${key} changed`);
    await d.json(dir+'/after.json',after);ledger=await d.requireRun();
    const audit=ledger.historicalInstallmentDateCorrections?.[p.oldTransaction.id];assert.equal(audit?.status,'pending');equal(audit!.candidate,p,'Pending audit changed');
    audit!.status='complete';audit!.verifiedAt=new Date().toISOString();await d.save(ledger);
    assert.equal(classifyInstallmentDate(p,after,ledger).action,'existing');
    return {...action,verified:true,backup:dir};
  }finally{await api.shutdown()}
}
