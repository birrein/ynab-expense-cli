import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyDebtReminders } from '../domain/debt-reminder-policy.ts';
import type { DebtReminderCandidate, DebtReminderSnapshot, DebtReminderResult } from '../domain/debt-reminder-policy.ts';

export type DebtReminderOperationSnapshot = DebtReminderSnapshot & {
  transactions: unknown[];
  categories: unknown[];
  balances: Record<string, number>;
};
export interface DebtReminderAudit {
  scheduleIds: string[];
  sourceId: string;
  status: 'review';
  evidence: string;
  verifiedAt: string;
  backup: string | null;
}
export interface DebtReminderLedger {
  debtReminderSeries?: Record<string, DebtReminderAudit>;
  [key: string]: unknown;
}
export interface DebtReminderScheduleInput {
  name: string;
  posts_transaction: false;
  payee: string;
  account: string;
  amount: number;
  amountOp: 'is';
  date: string;
}
export interface DebtReminderApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  createSchedule(schedule: DebtReminderScheduleInput): Promise<string>;
}
export interface DebtReminderDependencies {
  today(): string;
  readState(): Promise<DebtReminderLedger>;
  requireRun(): Promise<DebtReminderLedger>;
  connect(syncId: string): Promise<{ api: DebtReminderApi }>;
  snapshot(api: DebtReminderApi): Promise<DebtReminderOperationSnapshot>;
  backup(api: DebtReminderApi, currency: string, before: DebtReminderOperationSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  save(ledger: DebtReminderLedger): Promise<void>;
}
export type DebtReminderOperationResult = DebtReminderResult & {
  candidate?: DebtReminderCandidate;
  scheduleIds?: string[];
  verified?: boolean;
  backup?: string | null;
  status?: 'review';
};

const canon=(v: unknown): unknown=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string, unknown>)[k])])):v;const equal=(a: unknown,b: unknown,m: string): void=>assert.deepEqual(canon(a),canon(b),m);
export async function createDebtReminders(p: DebtReminderCandidate,commit: boolean,d: DebtReminderDependencies): Promise<DebtReminderOperationResult>{
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');let ledger=commit?await d.requireRun():await d.readState(),{api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId),before!: DebtReminderOperationSnapshot,action!: DebtReminderResult,dir: string | null=null,ids: string[]=[];
 try{before=await d.snapshot(api);action=classifyDebtReminders(p,before);if(!commit||action.action==='review')return {...action,candidate:p};if(action.action==='create'){
  assert(p.items.every(i=>i.date>d.today()),'Only future reminders may be created');dir=await d.backup(api,p.currency,before);await d.json(dir+'/debt-reminders.json',{candidate:p});await api.sync();equal(await d.snapshot(api),before,'Budget changed before reminders');await d.requireRun();
  for(const [ix,i] of p.items.entries())ids.push(await api.createSchedule({name:action.scheduleNames[ix],posts_transaction:false,payee:action.payeeId,account:p.account,amount:i.amount,amountOp:'is',date:i.date}));await api.sync();
 }}finally{await api.shutdown();}
 ({api}=await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));try{const after=await d.snapshot(api),lease=await d.requireRun(),checked=classifyDebtReminders(p,after);assert.equal(checked.action,'existing','Reminder readback mismatch');if(action.action==='create')assert.deepEqual(checked.scheduleIds,ids,'Reminder IDs mismatch');
  for(const k of ['accounts','transactions','categories','payees','balances'] as const)equal(after[k],before[k],`Reminder creation changed ${k}`);
  for(const k of ['rules','schedules'] as const){const byId=new Map(after[k].map(x=>[x.id,x]));for(const old of before[k])equal(byId.get(old.id),old,`Existing ${k} changed`);assert.equal(after[k].length,before[k].length+(action.action==='create'?p.items.length:0),`Unexpected ${k} count`);}
  if(dir)await d.json(dir+'/after.json',after);lease.debtReminderSeries??={};const prior=lease.debtReminderSeries[p.seriesKey];if(prior)assert.deepEqual(prior.scheduleIds,checked.scheduleIds,'Existing audit conflict');lease.debtReminderSeries[p.seriesKey]={scheduleIds:checked.scheduleIds,sourceId:p.sourceId,status:'review',evidence:p.evidence,verifiedAt:new Date().toISOString(),backup:dir??prior?.backup??null};await d.save(lease);return {...action,scheduleIds:checked.scheduleIds,verified:true,backup:dir??prior?.backup??null,status:'review'};
 }finally{await api.shutdown();}
}
