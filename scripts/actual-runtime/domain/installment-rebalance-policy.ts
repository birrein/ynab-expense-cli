const review = (reason: string) => ({ action: 'review' as const, reason });

export interface RebalanceEntry {
  number: number; scheduleId: string; ruleId: string; date: string;
  oldAmount: number; newAmount: number; oldName: string; newName: string;
}
export interface RebalanceCandidate {
  seriesRebalance: true; currency: string; account: string; payee: string; category: string;
  originalTotal: number; sourceId: string; sourceIds: string[]; evidence: string; series: RebalanceEntry[];
  [key: string]: unknown;
}
interface RebalanceSchedule {
  id: string;
  account: string;
  payee: string;
  rule: string;
  date: string;
  next_date: string;
  amount: number;
  name: string;
  completed: boolean;
  posts_transaction: boolean;
  [field: string]: unknown;
}
interface RebalanceRuleCondition {
  field: string;
  value: unknown;
  [field: string]: unknown;
}
interface RebalanceRuleAction {
  op: string;
  field?: string;
  value: unknown;
  [field: string]: unknown;
}
export interface RebalanceRule {
  id: string;
  conditions?: RebalanceRuleCondition[];
  actions?: RebalanceRuleAction[];
  [field: string]: unknown;
}
interface RebalanceTransaction {
  id: string;
  schedule?: string | null;
  [field: string]: unknown;
}
export interface RebalanceSnapshot {
  schedules: RebalanceSchedule[];
  rules: RebalanceRule[];
  transactions: RebalanceTransaction[];
}
export type RebalanceClassification = ReturnType<typeof classifyRebalance>;

export function classifyRebalance(c: RebalanceCandidate, s: RebalanceSnapshot, recovery = false) {
 const permitted=new Set(['seriesRebalance','currency','account','payee','category','originalTotal','sourceId','sourceIds','series','evidence']);
 if(Object.keys(c).some(k=>!permitted.has(k)))return review('Conflicting operation fields');
 for(const k of ['currency','account','payee','category','sourceId','evidence'])if(typeof c[k]!=='string'||!c[k].trim())return review('Missing '+k);
 if(!['CLP','USD'].includes(c.currency)||!Array.isArray(c.sourceIds)||!c.sourceIds.includes(c.sourceId)||!Array.isArray(c.series)||c.series.length<2)return review('Invalid series provenance');
 if(!Number.isSafeInteger(c.originalTotal)||c.originalTotal>=0)return review('Invalid total');
 const ids=new Set(),rules=new Set(),nums=new Set();let old=0,newTotal=0,changed=0,partial=false;
 for(const x of c.series){
  if(!Number.isInteger(x.number)||x.number<1||x.number>c.series.length||nums.has(x.number)||ids.has(x.scheduleId)||rules.has(x.ruleId))return review('Duplicate series identity');
  nums.add(x.number);ids.add(x.scheduleId);rules.add(x.ruleId);
  if(!Number.isSafeInteger(x.oldAmount)||x.oldAmount>=0||!Number.isSafeInteger(x.newAmount)||x.newAmount>=0||![x.scheduleId,x.ruleId,x.date,x.oldName,x.newName].every(v=>typeof v==='string'&&v.trim()))return review('Invalid series entry');
  old+=x.oldAmount;newTotal+=x.newAmount;if(x.oldAmount!==x.newAmount)changed++;
  const sc=s.schedules.find(z=>z.id===x.scheduleId),rule=s.rules.find(z=>z.id===x.ruleId);
  if(!sc||!rule||sc.account!==c.account||sc.payee!==c.payee||sc.rule!==x.ruleId||sc.date!==x.date||sc.next_date!==x.date||sc.completed||sc.posts_transaction!==false||s.transactions.some(t=>t.schedule===x.scheduleId))return review('Series identity, completion or posting mismatch');
  const condition=rule.conditions?.filter(z=>z.field==='amount');
  if(condition?.length!==1||!rule.actions?.some(z=>z.op==='link-schedule'&&z.value===x.scheduleId)||!rule.actions?.some(z=>z.op==='set'&&z.field==='category'&&z.value===c.category))return review('Series rule mismatch');
  const scheduleOld=sc.amount===x.oldAmount&&sc.name===x.oldName,scheduleNew=sc.amount===x.newAmount&&sc.name===x.newName;
  const ruleOld=condition[0].value===x.oldAmount,ruleNew=condition[0].value===x.newAmount;
  if((!scheduleOld&&!scheduleNew)||(!ruleOld&&!ruleNew))return review('Unexpected amount or name');
  if(!scheduleOld||!ruleOld)partial=true;
 }
 if(old!==c.originalTotal||newTotal!==c.originalTotal||changed<2)return review('Series does not preserve purchase total');
 if(partial&&!recovery)return review('Partial changes require the exact backed-up candidate');
 return {action:partial?'recover' as const:'edit' as const};
}
