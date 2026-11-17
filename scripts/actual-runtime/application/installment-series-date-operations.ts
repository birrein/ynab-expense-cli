import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifySeriesDates } from '../domain/installment-series-date-policy.ts';

type Candidate = Parameters<typeof classifySeriesDates>[0];
type Snapshot = Parameters<typeof classifySeriesDates>[1];
type ClassifierLedger = Parameters<typeof classifySeriesDates>[2];
type Classification = ReturnType<typeof classifySeriesDates>;
type Transaction = Snapshot['transactions'][number];
type Installment = Candidate['installments'][number];
type Audit = { status?: string; candidate?: Candidate; backup?: string; verifiedAt?: string };
type Ledger = ClassifierLedger & {
  historicalInstallmentSeriesDateCorrections?: Record<string, Audit>;
};

interface InstallmentSeriesDateApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, changes: { date: string }): Promise<void>;
}

export interface InstallmentSeriesDateDependencies {
  connect(syncId: string): Promise<{ api: InstallmentSeriesDateApi }>;
  snapshot(api: InstallmentSeriesDateApi): Promise<Snapshot>;
  backup(api: InstallmentSeriesDateApi, currency: string, before: Snapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<Ledger>;
  requireRun(): Promise<Ledger>;
  save(state: Ledger): Promise<void>;
}

export type InstallmentSeriesDateResult = Classification & {
  candidate?: Candidate;
  verified?: boolean;
  backup?: string;
};

const canon = (x: unknown): unknown => Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k,canon((x as Record<string, unknown>)[k])])) : x;
const eq = (a: unknown,b: unknown,m?: string): void => assert.deepEqual(canon(a),canon(b),m);
const valid = (d: unknown): d is string => typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d+'T12:00:00Z'))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
const month = (d: string): number => Number(d.slice(0,4))*12+Number(d.slice(5,7));
const target = (row: Installment): Transaction => ({...row.oldTransaction,date:row.newDate});

export async function amendSeriesDates(p: Candidate,commit: boolean,d: InstallmentSeriesDateDependencies): Promise<InstallmentSeriesDateResult>{
 assert(BUDGETS[p.currency]);let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency].syncId),before!: Snapshot,action!: Classification,dir!: string;
 try{before=await d.snapshot(api);action=classifySeriesDates(p,before,ledger);if(!commit)return{...action,candidate:p};if(action.action==='existing')return{...action,verified:true,backup:ledger.historicalInstallmentSeriesDateCorrections![p.purchaseMessageId]!.backup};
  dir=await d.backup(api,p.currency,before);await d.json(dir+'/installment-series-dates.json',{candidate:p});await api.sync();eq(await d.snapshot(api),before,'Budget changed before correction');ledger=await d.requireRun();classifySeriesDates(p,before,ledger);ledger.historicalInstallmentSeriesDateCorrections??={};ledger.historicalInstallmentSeriesDateCorrections[p.purchaseMessageId]={status:'pending',candidate:p,backup:dir};await d.save(ledger);
  for(const row of [...p.installments].reverse()){
   await api.updateTransaction(row.oldTransaction.id,{date:row.newDate});let ready=false;
   for(let i=0;i<30;i++){const snap=await d.snapshot(api),actual=snap.transactions.find(t=>t.id===row.oldTransaction.id);if(actual?.date===row.newDate){eq(actual,target(row),'Transaction changed unexpectedly');ready=true;break}await new Promise(resolve=>setTimeout(resolve,200))}assert(ready,'Date update incomplete; inspect backup and pending audit');
  }await api.sync();
 }finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency].syncId));try{const after=await d.snapshot(api),byId=new Map(after.transactions.map(t=>[t.id,t]));assert.equal(after.transactions.length,before.transactions.length);assert.equal(byId.size,after.transactions.length);const changes=new Map(p.installments.map(r=>[r.oldTransaction.id,target(r)]));for(const t of before.transactions)eq(byId.get(t.id),changes.get(t.id)??t,'Unexpected transaction change');for(const k of Object.keys(before).filter(k=>k!=='transactions'))eq((after as Record<string, unknown>)[k],(before as Record<string, unknown>)[k],'Unexpected nontransaction change');await d.json(dir+'/after.json',after);ledger=await d.requireRun();const audit=ledger.historicalInstallmentSeriesDateCorrections?.[p.purchaseMessageId];assert.equal(audit?.status,'pending');eq(audit!.candidate,p);audit!.status='complete';audit!.verifiedAt=new Date().toISOString();await d.save(ledger);return{...action,verified:true,backup:dir};}finally{await api.shutdown()}
}
