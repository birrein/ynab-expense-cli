import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { classifyRebalance, type RebalanceCandidate, type RebalanceClassification, type RebalanceRule, type RebalanceSnapshot } from '../domain/installment-rebalance-policy.ts';

interface RebalanceApi {
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  updateSchedule(id: string, fields: { name: string; amount: number }, learnCategories: boolean): Promise<void>;
  updateRule(rule: RebalanceRule): Promise<void>;
}
interface BudgetSnapshot extends RebalanceSnapshot {
  accounts: unknown[];
  categories: unknown[];
  payees: unknown[];
  balances: Record<string, number>;
  [field: string]: unknown;
}
interface SourceRecord {
  amount: number;
  account: string;
  category: string;
  sourceIds: string[];
  scheduleIds: string[];
  ruleIds: string[];
}
interface RebalanceAudit {
  scheduleIds: string[];
  oldAmounts: number[];
  newAmounts: number[];
  total: number;
  evidence: string;
  backup: string;
  verifiedAt: string;
}
interface RebalanceState {
  records: Record<string, SourceRecord | undefined>;
  seriesRebalances?: Record<string, RebalanceAudit> | null;
  [field: string]: unknown;
}
export interface RebalanceDependencies {
  budgets: Readonly<Record<'CLP' | 'USD', { syncId: string }>>;
  root?: string;
  connect(syncId: string): Promise<{ api: RebalanceApi }>;
  snapshot(api: RebalanceApi): Promise<BudgetSnapshot>;
  backup(api: RebalanceApi, currency: string, before: BudgetSnapshot): Promise<string>;
  requireRun(): Promise<RebalanceState>;
  save(state: RebalanceState): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
  equal(a: unknown, b: unknown, message?: string): void;
}
type RebalanceResult =
  | (RebalanceClassification & { candidate: RebalanceCandidate })
  | { action: 'edit' | 'recover'; verified: true; backup: string; total: number };

export async function rebalanceSeries(c: RebalanceCandidate, commit: boolean, ctx: RebalanceDependencies): Promise<RebalanceResult> {
 const {connect,snapshot,backup,requireRun,save,json,equal}=ctx;assert(ctx.budgets[c.currency as keyof typeof ctx.budgets],'Unsupported budget');let lease: RebalanceState | null=commit?await requireRun():null;
 let {api}=await connect(ctx.budgets[c.currency as keyof typeof ctx.budgets].syncId),before!: BudgetSnapshot,original!: BudgetSnapshot,dir!: string,action!: RebalanceClassification;
 try{
  before=await snapshot(api);let originalDir: string | null=null;
  if(commit){lease=await requireRun();for(const id of c.sourceIds){const rec: SourceRecord | undefined=lease.records[id];assert(rec,'Missing source ledger');assert.equal(rec.amount,c.originalTotal);assert.equal(rec.account,c.account);assert.equal(rec.category,c.category);equal(rec.sourceIds,c.sourceIds,'Ledger sources mismatch');equal(rec.scheduleIds,c.series.map(x=>x.scheduleId),'Ledger schedules mismatch');equal(rec.ruleIds,c.series.map(x=>x.ruleId),'Ledger rules mismatch');}}
  action=classifyRebalance(c,before);
  if(action.action==='review'&&action.reason==='Partial changes require the exact backed-up candidate'&&ctx.root){
   for(const e of (await readdir(ctx.root+'/backups')).sort().reverse()){
    const p=ctx.root+'/backups/'+e;try{const saved=JSON.parse(await readFile(p+'/series-rebalance.json','utf8'));if(JSON.stringify(saved)===JSON.stringify(c)){original=JSON.parse(await readFile(p+'/before.json','utf8'));originalDir=p;break}}catch(err){if((err as NodeJS.ErrnoException).code!=='ENOENT')throw err}
   }
   if(originalDir){assert.equal(classifyRebalance(c,original).action,'edit','Recovery backup is invalid');action=classifyRebalance(c,before,true)}
  }
  if(action.action==='review'||!commit)return {...action,candidate:c};
  if(originalDir)dir=originalDir;else {original=before;dir=await backup(api,c.currency,before);await json(dir+'/series-rebalance.json',c)}
  for(const x of c.series){
   if(x.oldAmount===x.newAmount)continue;
   const sc=before.schedules.find(z=>z.id===x.scheduleId)!,rule=before.rules.find(z=>z.id===x.ruleId)!;
   if(sc.amount!==x.newAmount||sc.name!==x.newName)await api.updateSchedule(x.scheduleId,{name:x.newName,amount:x.newAmount},false);
   if(rule.conditions!.find(z=>z.field==='amount')!.value!==x.newAmount)await api.updateRule({...rule,conditions:rule.conditions!.map(z=>z.field==='amount'?{...z,value:x.newAmount}:z)});
  }
  await api.sync();
 }finally{await api.shutdown()}
 ({api}=await connect(ctx.budgets[c.currency as keyof typeof ctx.budgets].syncId));
 try{
  const after=await snapshot(api);assert.equal(after.transactions.length,original.transactions.length);for(const t of original.transactions)equal(after.transactions.find(x=>x.id===t.id),t,'Transaction changed');
  for(const k of ['accounts','categories','payees','balances'])equal(after[k],original[k],'Unexpected '+k+' change');
  assert.equal(after.schedules.length,original.schedules.length);assert.equal(after.rules.length,original.rules.length);
  for(const sc of original.schedules){const item=c.series.find(x=>x.scheduleId===sc.id),live=after.schedules.find(x=>x.id===sc.id);assert(live);equal(live,item?{...sc,name:item.newName,amount:item.newAmount}:sc,'Unexpected schedule change')}
  for(const rule of original.rules){const item=c.series.find(x=>x.ruleId===rule.id),live=after.rules.find(x=>x.id===rule.id);assert(live);const expected=item?{...rule,conditions:rule.conditions!.map(z=>z.field==='amount'?{...z,value:item.newAmount}:z)}:rule;equal(live,expected,'Unexpected rule change')}
  await json(dir+'/after.json',after);lease=await requireRun();lease.seriesRebalances??={};lease.seriesRebalances[c.sourceId]={scheduleIds:c.series.map(x=>x.scheduleId),oldAmounts:c.series.map(x=>x.oldAmount),newAmounts:c.series.map(x=>x.newAmount),total:c.originalTotal,evidence:c.evidence,backup:dir,verifiedAt:new Date().toISOString()};await save(lease);
  return {action:action.action,verified:true,backup:dir,total:c.originalTotal};
 }finally{await api.shutdown()}
}
