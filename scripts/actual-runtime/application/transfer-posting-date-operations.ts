import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import {
  classifyPostingDates,
  type PostingDateCandidate,
  type PostingDateLedger,
  type PostingDateSnapshot,
  type PostingDateClassification,
} from '../domain/transfer-posting-date-policy.ts';
import {
  verifyTransferPostingDateAfter,
  type OwnedPostingDateCandidate,
  type OwnedPostingDateSnapshot,
} from '../domain/owned-transfer-posting-date-policy.ts';

export interface TransferPostingDateApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, changes: { date: string }): Promise<void>;
}

export interface TransferPostingDatePorts {
  connect(syncId: string): Promise<{ api: TransferPostingDateApi }>;
  snapshot(api: TransferPostingDateApi): Promise<PostingDateSnapshot>;
  backup(api: TransferPostingDateApi, currency: string, before: PostingDateSnapshot): Promise<string>;
  requireRun(): Promise<PostingDateLedger>;
  readState(): Promise<PostingDateLedger>;
  save(ledger: PostingDateLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
  expectedPlan: string | undefined;
  readDashboard?: (api: TransferPostingDateApi) => Promise<unknown[]>;
}

const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canon(a), canon(b), m);

export async function correctPostingDates(p: PostingDateCandidate, commit: boolean, d: TransferPostingDatePorts): Promise<Record<string, unknown>> {
 let l=commit?await d.requireRun():await d.readState(),prior=l.transferPostingDateCorrections?.[p.oldOrigin?.id];
 if(prior){assert.equal(prior.status,'complete','Pending correction requires investigation');assert.equal(prior.planHash,d.expectedPlan,'Plan hash differs');const {api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId);try{const s=await d.snapshot(api);classifyPostingDates(p,s,l);return{action:'existing',verified:true,backup:prior.backup}}finally{await api.shutdown()}}
 let api:TransferPostingDateApi,before:PostingDateSnapshot,plan:PostingDateClassification&{planHash?:string;changedId?:string;changedIds:string[]},dir:string;({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));try{before=await d.snapshot(api);if(d.readDashboard)before.dashboards=await d.readDashboard(api);plan=classifyPostingDates(p,before,l);if(!commit)return{...plan,candidate:p};assert.equal(plan.planHash,d.expectedPlan,'Plan digest changed');dir=await d.backup(api,p.currency,before);await d.json(dir+'/transfer-posting-dates.json',{candidate:p,plan});await api.sync();const current=await d.snapshot(api);if(d.readDashboard)current.dashboards=await d.readDashboard(api);eq(current,before,'Budget changed before write');l=await d.requireRun();assert.equal((classifyPostingDates(p,current,l) as PostingDateClassification&{planHash?:string}).planHash,d.expectedPlan,'Plan digest changed');l.transferPostingDateCorrections??={};l.transferPostingDateCorrections[p.oldOrigin.id]={status:'pending',candidate:p,planHash:plan.planHash,backup:dir};await d.save(l);await d.requireRun();for(const id of plan.changedIds){const targetDate=id===p.oldOrigin.id?p.originDate:p.destinationDate;await api.updateTransaction(id,{date:targetDate});let observed=false;for(let i=0;i<50;i++){const x=await d.snapshot(api);if(x.transactions.find(t=>t.id===id)?.date===targetDate){observed=true;break}await new Promise(r=>setTimeout(r,100))}assert(observed,'Update incomplete; inspect pending audit')}await api.sync()}finally{await api.shutdown()}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));try{const after=await d.snapshot(api);if(d.readDashboard)after.dashboards=await d.readDashboard(api);verifyTransferPostingDateAfter(p as unknown as OwnedPostingDateCandidate,before! as unknown as OwnedPostingDateSnapshot,after as unknown as OwnedPostingDateSnapshot);await d.json(dir!+'/after.json',after);l=await d.requireRun();const a=l.transferPostingDateCorrections?.[p.oldOrigin.id];assert.equal(a?.status,'pending');eq(a.candidate,p,'Pending audit changed');a.status='complete';a.verifiedAt=new Date().toISOString();await d.save(l);return{action:'correct',id:plan!.changedId,ids:plan!.changedIds,backup:dir,verified:true}}finally{await api.shutdown()}
}
