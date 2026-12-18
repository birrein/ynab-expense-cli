import assert from 'node:assert/strict';
import { prefixNoteTags } from './note-tags.ts';
import { nextWindows } from './daily-windows.ts';

export interface DailyBudget {
 syncId: string;
 name: string;
}

export interface DailyState {
 dailyThrough: string;
 backfillThrough: string;
 dailyStart: string;
 [key: string]: unknown;
}

export interface DateWindow {
 from: string;
 to: string;
}

export interface DailyWindows {
 daily: DateWindow | null;
 backfill: DateWindow | null;
}

type Currency = 'CLP' | 'USD';
type CandidateSplit = { amount: number; category: string; notes?: string };
type Candidate = {
 currency: Currency; account: string; date: string; amount: number; sourceId: string; sourceIds: string[];
 payeeName: string; category?: string | null; notes: string; evidence: string; categoryReason?: string;
 sourceType?: 'gmail' | 'manual'; refundOf?: string; refundSplitParent?: RefundSplitParent;
 crossAccountRefund?: CrossAccountRefund; distinctPurchaseReason?: string; splits?: CandidateSplit[];
 resolveId?: string;
 splitFromCategory?: string;
};
type CrossAccountRefund = { originalAccount: string; bankSourceId: string; merchantSourceId: string };
type Transaction = {
 id: string; account?: string; date?: string; amount: number; category?: string | null; imported_id?: string | null;
 notes?: string; transfer_id?: string | null; is_parent?: boolean; is_child?: boolean; reconciled?: boolean;
 schedule?: string | null; subtransactions?: Transaction[]; parent_id?: string;
 payee?: string | null; payee_name?: string; [key: string]: unknown;
};
type RefundSplitParent = { oldParent: Transaction; statementFileId: string; merchantSourceId: string };
type Installment = { number: number; total: number; date: string; amount: number };
type BilledInstallment = { number: number; total: number; statementDate: string; amount: number };
type InstallmentPlan = {
 currency: Currency; account: string; payeeName: string; category: string; purchaseDate: string; billingDay: number;
 originalTotal: number; sourceIds: string[]; sourceId: string; notes: string; evidence: string; seriesKey: string;
};
type FullInstallmentPlan = InstallmentPlan & { roundingAdjustment: number; installments: Installment[] };
type RemainingInstallmentPlan = InstallmentPlan & { remainingInstallment: true; billedInstallments: BilledInstallment[]; installment: Installment };
type RemainingInstallmentsPlan = InstallmentPlan & { remainingInstallments: true; billedInstallments: BilledInstallment[]; futureInstallments: Installment[] };
type ScheduleRecord = { id: string; name?: string; account?: string; date?: string; amount?: number; posts_transaction?: boolean; rule?: string; payee?: string };
type RuleRecord = { id: string; tombstone?: boolean; conditionsOp?: string; conditions?: RuleCondition[]; actions?: RuleAction[] };
type RuleCondition = { field: string; value?: string | number; op?: string; type?: string };
type RuleAction = { op: string; field?: string; value?: string; type?: string };
type PayeeRecord = { id: string; name: string; transfer_acct?: string | null };
type ScheduleSeriesItem = { number: number; scheduleId: string; ruleId: string; date: string; amount: number };
type Amendment = {
 currency: Currency; account: string; payeeName: string; category: string; seriesKey: string; sourceId: string;
 sourceIds: string[]; scheduleId: string; ruleId: string; date: string; targetNumber: number; oldAmount: number;
 newAmount: number; originalTotal: number; scheduleName: string; newScheduleName: string; evidence: string; notes: string;
 series: ScheduleSeriesItem[];
};
type NotesAmendment = { currency: Currency; account: string; payeeName: string; category: string; seriesKey: string; sourceId: string; sourceIds: string[]; notesBase: string; evidence: string; series: ScheduleSeriesItem[] };
export { nextWindows };
export function assertReviewedWindow(value: unknown): asserts value is 'daily' | 'backfill' {
 const kind=value as string;
 assert(['daily','backfill'].includes(kind));
}
export const BUDGETS: Record<Currency, DailyBudget> = {
 CLP:{syncId:'5c58e53d-be34-4968-b944-f5b3b8b3b874',name:'Finanzas CLP'},
 USD:{syncId:'da939d35-040a-4a5a-9309-f83aa809a1c6',name:'Finanzas USD'},
};
const dateOK=(d: unknown): d is string=>typeof d==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
export const candidateImportedId=(c: Candidate,id: string=c.sourceId): string=>c.sourceType==='manual'?id:`gmail:${id}`;
export const candidateSourceNotes=(c: Candidate): string=>[...c.sourceIds.map(id=>c.sourceType==='manual'?`source=${id}`:`https://mail.google.com/mail/u/0/#all/${id}`),...(c.refundOf?[`refundOf=${c.refundOf}`]:[])].join('\n');
export const candidateTransactionNotes=(c: Candidate): string=>prefixNoteTags(c.notes)+'\n'+candidateSourceNotes(c);
export function validateCandidate(c: Candidate): Candidate {
 assert(BUDGETS[c.currency],'Only CLP/USD supported');
 assert(dateOK(c.date),'Invalid date');
 assert(Number.isSafeInteger(c.amount)&&(c.refundOf?c.amount>0:c.amount<0),'Expense must be negative; explicit refund must be positive integer cents');
 if(c.refundOf!==undefined){
  assert(typeof c.refundOf==='string'&&c.refundOf.trim(),'Refund needs original transaction ID');
  assert(typeof c.category==='string'&&c.category&&!c.splits&&!c.resolveId,'Refund needs an explicit category and cannot resolve or split a transaction');
 }
 if(c.refundSplitParent!==undefined)assert(c.refundOf&&!c.crossAccountRefund,'Split child refund requires a same-account refund');
 for(const k of ['account','sourceId','payeeName','evidence','notes'] as const) assert(typeof c[k]==='string'&&c[k].trim(),`Missing ${k}`);
 assert(Array.isArray(c.sourceIds)&&c.sourceIds.length>0&&c.sourceIds.includes(c.sourceId)&&c.sourceIds.every(x=>typeof x==='string'&&x.trim()),'Missing source IDs');
 if(c.crossAccountRefund!==undefined){
  const x=c.crossAccountRefund;
  assert(c.refundOf&&x&&typeof x==='object'&&!Array.isArray(x),'Cross-account evidence requires a refund');
  assert(typeof x.originalAccount==='string'&&x.originalAccount&&x.originalAccount!==c.account,'Invalid original account');
  assert(typeof x.bankSourceId==='string'&&typeof x.merchantSourceId==='string'&&x.bankSourceId!==x.merchantSourceId&&c.sourceIds.includes(x.bankSourceId)&&c.sourceIds.includes(x.merchantSourceId),'Separate bank and merchant sources required');
  assert(c.sourceType===undefined||c.sourceType==='gmail','Cross-account evidence requires Gmail sources');
 }
 assert(c.sourceType===undefined||c.sourceType==='gmail'||c.sourceType==='manual','Unsupported source type');
 if(c.sourceType==='manual')assert(c.sourceIds.length===1&&/^manual:[a-z0-9:_-]+$/.test(c.sourceId),'Manual source needs one stable manual: ID');
 if(c.distinctPurchaseReason!==undefined) assert(typeof c.distinctPurchaseReason==='string'&&c.distinctPurchaseReason.trim(),'Invalid distinct purchase reason');
 assert(c.category==null||typeof c.category==='string','Invalid category');
 if(Object.hasOwn(c,'resolveId')) assert(typeof c.resolveId==='string'&&c.resolveId.trim(),'Resolution needs an existing transaction ID');
 if(c.splitFromCategory!==undefined) assert(c.splits?.every(split=>split.notes===undefined||typeof split.notes==='string'),'Invalid split notes');
 if(c.splitFromCategory!==undefined) assert(c.resolveId&&c.splits?.length===2&&c.splits.some(split=>split.category===c.splitFromCategory)&&c.splits.some(split=>split.category!==c.splitFromCategory),'A categorized expense split must retain part of its original category');
 if(c.splits){
  assert(c.category==null,'Split parent must not have category');
  assert(c.splits.length>0&&c.splits.every(x=>Number.isSafeInteger(x.amount)&&x.amount<0&&typeof x.category==='string'&&x.category),'Invalid splits');
  assert.equal(c.splits.reduce((s,x)=>s+x.amount,0),c.amount,'Split amounts differ from total');
 }else if(!c.category) assert(typeof c.categoryReason==='string'&&c.categoryReason.trim(),'Explain pending category');
 return c;
}
export function validateRefund(c: Candidate,transactions: Transaction[]): void {
 if(!c.refundOf)return;
 let original;
 if(c.refundSplitParent){
  const x=c.refundSplitParent,expected=x.oldParent;
  assert(expected?.id&&expected.is_parent&&!expected.is_child&&!expected.transfer_id&&!expected.reconciled&&!expected.schedule&&expected.imported_id==null,'Refund requires an unreconciled historical split');
  assert(typeof x.statementFileId==='string'&&x.statementFileId.trim()&&c.notes.includes(`https://drive.google.com/file/d/${x.statementFileId}/view`),'Missing statement evidence');
  assert(typeof x.merchantSourceId==='string'&&x.merchantSourceId&&c.sourceIds.includes(x.merchantSourceId)&&c.sourceType!=='manual','Missing merchant evidence');
  const matches=transactions.filter(t=>t.id===expected.id);assert.equal(matches.length,1,'Split parent missing or ambiguous');
  assert.deepEqual(matches[0],expected,'Historical split changed');
  assert(Array.isArray(expected.subtransactions)&&expected.subtransactions.length>=2&&expected.amount<0&&expected.category==null,'Invalid historical split');
  assert.equal(expected.subtransactions.reduce((sum,t)=>sum+t.amount,0),expected.amount,'Split total mismatch');
  assert.equal(new Set(expected.subtransactions.map(t=>t.id)).size,expected.subtransactions.length,'Duplicate split child');
  for(const t of expected.subtransactions)assert(t.id&&t.is_child&&!t.is_parent&&t.parent_id===expected.id&&t.account===expected.account&&t.date===expected.date&&t.amount<0&&t.category&&!t.transfer_id,'Invalid split child');
  const children=expected.subtransactions.filter(t=>t.id===c.refundOf);assert.equal(children.length,1,'Refunded child missing or ambiguous');original=children[0];
  assert(!transactions.some(t=>t.notes?.split('\n').includes(`refundOf=${expected.id}`)),'Ambiguous prior refund of split parent');
 }else{
  original=transactions.find(t=>t.id===c.refundOf);
  assert(original&&original.amount<0&&!original.transfer_id&&!original.is_parent&&!original.is_child&&!original.subtransactions?.length,'Refund requires an existing simple expense');
 }
 if(c.crossAccountRefund)assert.equal(original.account,c.crossAccountRefund.originalAccount,'Original account differs from evidence');
 else assert.equal(original.account,c.account,'Refund account differs from original');
 assert.equal(original.category,c.category,'Refund category differs from original');
 assert(c.date>=original.date!,'Refund predates original expense');
 const prior=transactions.filter(t=>t.imported_id!==candidateImportedId(c)&&t.notes?.split('\n').includes(`refundOf=${c.refundOf}`));
 assert(prior.every(t=>t.amount>0&&t.category===c.category),'Existing refund link is inconsistent');
 assert(prior.reduce((sum,t)=>sum+t.amount,0)+c.amount<=-original.amount,'Refunds exceed original expense');
}
export function installmentScheduleName(plan: InstallmentPlan, installment: Installment): string {
 return `${plan.payeeName}; cuota ${installment.number}/${installment.total}; monto CLP${Math.abs(installment.amount)/100}; total CLP${Math.abs(plan.originalTotal)/100}; series=${plan.seriesKey}; source=Gmail ${plan.sourceIds.join('/')}; source=actual-daily`;
}
export function validateInstallmentPlan(p: FullInstallmentPlan): FullInstallmentPlan {
 assert(BUDGETS[p.currency],'Only CLP/USD supported');
 for(const k of ['account','payeeName','sourceId','evidence','notes','seriesKey'] as const)assert(typeof p[k]==='string'&&p[k].trim(),`Missing ${k}`);
 assert(dateOK(p.purchaseDate),'Invalid purchase date');
 assert(Number.isInteger(p.billingDay)&&p.billingDay>=1&&p.billingDay<=31,'Invalid billing day');
 assert(Number.isSafeInteger(p.originalTotal)&&p.originalTotal<0,'Invalid original total');
 assert(Number.isSafeInteger(p.roundingAdjustment),'Invalid rounding adjustment');
 assert(Array.isArray(p.sourceIds)&&p.sourceIds.length>0&&p.sourceIds.includes(p.sourceId),'Missing source IDs');
 assert(typeof p.category==='string'&&p.category.trim(),'Installments need a resolved category');
 assert(Array.isArray(p.installments)&&p.installments.length>0,'Missing installments');
 const total=p.installments.length;let sum=0;const numbers=new Set(),dates=new Set();
 for(const i of p.installments){
  assert(Number.isInteger(i.number)&&i.number>=1&&i.number<=total&&i.total===total,'Invalid installment numbering');
  assert(!numbers.has(i.number),'Duplicate installment number');numbers.add(i.number);
  assert(dateOK(i.date)&&i.date>p.purchaseDate,'Installment must be future-dated');
  assert(Number(i.date.slice(8,10))===p.billingDay,'Installment date is not on billing day');
  assert(!dates.has(i.date),'Duplicate installment date');dates.add(i.date);
  assert(Number.isSafeInteger(i.amount)&&i.amount<0,'Invalid installment amount');sum+=i.amount;
 }
 assert.equal(numbers.size,total,'Missing installment number');
 assert.equal(sum,p.originalTotal+p.roundingAdjustment,'Installments total does not match documented rounding');
 return p;
}
export function classifyInstallmentPlan(p: FullInstallmentPlan,schedules: ScheduleRecord[]){
 validateInstallmentPlan(p);
 const scheduleNames=p.installments.map(i=>installmentScheduleName(p,i));
 const matches=schedules.filter(s=>scheduleNames.includes(s.name as string));
 if(matches.length===0)return {action:'create',label:'Actual/Registered',scheduleNames};
 if(matches.length===scheduleNames.length&&new Set(matches.map(s=>s.name)).size===scheduleNames.length){
  return {action:'existing',label:'Actual/Registered',scheduleIds:scheduleNames.map(name=>matches.find(s=>s.name===name)!.id)};
 }
 return {action:'review',label:'Actual/Review',reason:'Partial or duplicated installment schedule already exists',scheduleIds:matches.map(s=>s.id)};
}
export function validateRemainingInstallmentPlan(p: RemainingInstallmentPlan): RemainingInstallmentPlan {
 assert(p.remainingInstallment===true,'Not a remaining installment plan');
 assert(BUDGETS[p.currency],'Only CLP/USD supported');
 for(const k of ['account','payeeName','sourceId','evidence','notes','seriesKey'] as const)assert(typeof p[k]==='string'&&p[k].trim(),`Missing ${k}`);
 assert(dateOK(p.purchaseDate),'Invalid purchase date');
 assert(Number.isInteger(p.billingDay)&&p.billingDay>=1&&p.billingDay<=31,'Invalid billing day');
 assert(Number.isSafeInteger(p.originalTotal)&&p.originalTotal<0,'Invalid original total');
 assert(Array.isArray(p.sourceIds)&&p.sourceIds.length>0&&p.sourceIds.includes(p.sourceId),'Missing source IDs');
 assert(typeof p.category==='string'&&p.category.trim(),'Remaining installments need a resolved category');
 assert(Array.isArray(p.billedInstallments)&&p.billedInstallments.length>0,'Missing billed installments');
 assert(p.installment&&typeof p.installment==='object','Missing remaining installment');
 const total=p.installment.total;
 assert(Number.isInteger(total)&&total>1,'Invalid installment total');
 assert(Number.isInteger(p.installment.number)&&p.installment.number>1&&p.installment.number<=total,'Invalid remaining installment number');
 assert(Number.isInteger(p.installment.number)===true,'Invalid remaining installment number');
 const numbers=new Set(),dates=new Set();let billedSum=0;
 for(const i of p.billedInstallments){
  assert(Number.isInteger(i.number)&&i.number>=1&&i.number<p.installment.number&&i.total===total,'Invalid billed installment numbering');
  assert(!numbers.has(i.number),'Duplicate billed installment number');numbers.add(i.number);
  assert(dateOK(i.statementDate),'Billed installment statement date is invalid');
  assert(!dates.has(i.statementDate),'Duplicate billed installment statement date');dates.add(i.statementDate);
  assert(Number.isSafeInteger(i.amount)&&i.amount<0,'Invalid billed installment amount');billedSum+=i.amount;
 }
 assert.equal(numbers.size,p.installment.number-1,'Missing billed installment number');
 assert(dateOK(p.installment.date)&&p.installment.date>p.purchaseDate,'Remaining installment must be future-dated');
 assert(Number(p.installment.date.slice(8,10))===p.billingDay,'Remaining installment date is not on billing day');
 assert(!dates.has(p.installment.date),'Remaining installment date duplicates a billed installment');
 assert(Number.isSafeInteger(p.installment.amount)&&p.installment.amount<0,'Invalid remaining installment amount');
 assert.equal(billedSum+p.installment.amount,p.originalTotal,'Billed and remaining installments do not match purchase total');
 return p;
}
export function classifyRemainingInstallmentPlan(p: RemainingInstallmentPlan,schedules: ScheduleRecord[]){
 validateRemainingInstallmentPlan(p);
 const name=installmentScheduleName(p,p.installment);
 const related=schedules.filter(s=>typeof s.name==='string'&&s.name.includes(`series=${p.seriesKey}`));
 const matches=related.filter(s=>s.name===name);
 if(related.length===0)return {action:'create',label:'Actual/Registered',scheduleNames:[name]};
 if(related.length===1&&matches.length===1)return {action:'existing',label:'Actual/Registered',scheduleIds:[matches[0].id]};
 return {action:'review',label:'Actual/Review',reason:'Conflicting or duplicated remaining installment schedule already exists',scheduleIds:related.map(s=>s.id)};
}
export function validateRemainingInstallmentsPlan(p: RemainingInstallmentsPlan): RemainingInstallmentsPlan {
 assert(p.remainingInstallments===true,'Not a remaining installments plan');
 assert(BUDGETS[p.currency],'Only CLP/USD supported');
 for(const k of ['account','payeeName','sourceId','evidence','notes','seriesKey'] as const)assert(typeof p[k]==='string'&&p[k].trim(),`Missing ${k}`);
 assert(dateOK(p.purchaseDate),'Invalid purchase date');
 assert(Number.isInteger(p.billingDay)&&p.billingDay>=1&&p.billingDay<=31,'Invalid billing day');
 assert(Number.isSafeInteger(p.originalTotal)&&p.originalTotal<0,'Invalid original total');
 assert(Array.isArray(p.sourceIds)&&p.sourceIds.length>0&&p.sourceIds.includes(p.sourceId),'Missing source IDs');
 assert(typeof p.category==='string'&&p.category.trim(),'Remaining installments need a resolved category');
 assert(Array.isArray(p.billedInstallments)&&p.billedInstallments.length>0,'Missing billed installments');
 assert(Array.isArray(p.futureInstallments)&&p.futureInstallments.length>0,'Missing future installments');
 const total=p.futureInstallments[0]?.total;assert(Number.isInteger(total)&&total>1,'Invalid installment total');
 const billedNumbers=new Set(),futureNumbers=new Set(),statementDates=new Set(),futureDates=new Set();let sum=0;
 for(const i of p.billedInstallments){
  assert(Number.isInteger(i.number)&&i.number>=1&&i.number<total&&i.total===total,'Invalid billed installment numbering');
  assert(!billedNumbers.has(i.number),'Duplicate billed installment number');billedNumbers.add(i.number);
  assert(dateOK(i.statementDate),'Billed installment statement date is invalid');
  assert(!statementDates.has(i.statementDate),'Duplicate billed installment statement date');statementDates.add(i.statementDate);
  assert(Number.isSafeInteger(i.amount)&&i.amount<0,'Invalid billed installment amount');sum+=i.amount;
 }
 for(const i of p.futureInstallments){
  assert(Number.isInteger(i.number)&&i.number>=1&&i.number<=total&&i.total===total,'Invalid future installment numbering');
  assert(!billedNumbers.has(i.number)&&!futureNumbers.has(i.number),'Duplicate installment number');futureNumbers.add(i.number);
  assert(dateOK(i.date)&&i.date>p.purchaseDate,'Future installment must be future-dated');
  assert(Number(i.date.slice(8,10))===p.billingDay,'Future installment date is not on billing day');
  assert(!statementDates.has(i.date)&&!futureDates.has(i.date),'Duplicate installment date');futureDates.add(i.date);
  assert(Number.isSafeInteger(i.amount)&&i.amount<0,'Invalid future installment amount');sum+=i.amount;
 }
 assert.equal(billedNumbers.size+futureNumbers.size,total,'Missing installment number');
 for(let n=1;n<=total;n++)assert(billedNumbers.has(n)||futureNumbers.has(n),`Missing installment number ${n}`);
 assert.equal(sum,p.originalTotal,'Billed and future installments do not match purchase total');
 return p;
}
export function classifyRemainingInstallmentsPlan(p: RemainingInstallmentsPlan,schedules: ScheduleRecord[]){
 validateRemainingInstallmentsPlan(p);
 const names=p.futureInstallments.map(i=>installmentScheduleName(p,i));
 const related=schedules.filter(s=>typeof s.name==='string'&&s.name.includes(`series=${p.seriesKey}`));
 const matches=related.filter(s=>names.includes(s.name as string));
 if(related.length===0)return {action:'create',label:'Actual/Registered',scheduleNames:names};
 if(related.length===names.length&&new Set(matches.map(s=>s.name)).size===names.length)return {action:'existing',label:'Actual/Registered',scheduleIds:names.map(name=>matches.find(s=>s.name===name)!.id)};
 return {action:'review',label:'Actual/Review',reason:'Conflicting or duplicated remaining installment schedules already exist',scheduleIds:related.map(s=>s.id)};
}
export function validateScheduleAmendment(p: Amendment): Amendment {
 assert(BUDGETS[p.currency],'Only CLP/USD supported');
 for(const k of ['account','payeeName','category','seriesKey','sourceId','scheduleId','ruleId','date','scheduleName','newScheduleName','evidence','notes'] as const)assert(typeof p[k]==='string'&&p[k].trim(),`Missing ${k}`);
 assert(dateOK(p.date),'Invalid amendment date');
 assert(Number.isInteger(p.targetNumber)&&p.targetNumber>=1,'Invalid target installment number');
 for(const k of ['oldAmount','newAmount','originalTotal'] as const)assert(Number.isSafeInteger(p[k])&&p[k]<0,`Invalid ${k}`);
 assert.notEqual(p.oldAmount,p.newAmount,'Amendment must change the amount');
 assert(Array.isArray(p.sourceIds)&&p.sourceIds.length>0&&p.sourceIds.includes(p.sourceId)&&p.sourceIds.every(x=>typeof x==='string'&&x.trim()),'Missing source IDs');
 assert(Array.isArray(p.series)&&p.series.length>0,'Missing schedule series');
 const total=p.series.length,numbers=new Set(),scheduleIds=new Set(),ruleIds=new Set(),dates=new Set();
 for(const item of p.series){
  assert(Number.isInteger(item.number)&&item.number>=1&&item.number<=total,'Invalid series number');
  assert(!numbers.has(item.number),'Duplicate series number');numbers.add(item.number);
  for(const k of ['scheduleId','ruleId','date'] as const)assert(typeof item[k]==='string'&&item[k].trim(),`Missing series ${k}`);
  assert(dateOK(item.date),'Invalid series date');
  assert(!dates.has(item.date),'Duplicate series date');dates.add(item.date);
  assert(!scheduleIds.has(item.scheduleId),'Duplicate schedule ID');scheduleIds.add(item.scheduleId);
  assert(!ruleIds.has(item.ruleId),'Duplicate rule ID');ruleIds.add(item.ruleId);
  assert(Number.isSafeInteger(item.amount)&&item.amount<0,'Invalid series amount');
 }
 assert.equal(numbers.size,total,'Missing series number');
 const target=p.series.find(item=>item.number===p.targetNumber);
 assert(target,'Target installment is not in series');
 assert.equal(target.scheduleId,p.scheduleId,'Target schedule mismatch');
 assert.equal(target.ruleId,p.ruleId,'Target rule mismatch');
 assert.equal(target.date,p.date,'Target date mismatch');
 assert.equal(target.amount,p.oldAmount,'Target old amount mismatch');
 const sum=p.series.reduce((value,item)=>value+(item.number===p.targetNumber?p.newAmount:item.amount),0);
 assert.equal(sum,p.originalTotal,'Amended series total does not match purchase total');
 return p;
}
const condition=(rule: RuleRecord | undefined,field: string)=>rule?.conditions?.find(item=>item.field===field);
const action=(rule: RuleRecord | undefined,field: string)=>rule?.actions?.find(item=>item.op==='set'&&item.field===field);
const links=(rule: RuleRecord | undefined,scheduleId: string)=>rule?.actions?.some(item=>item.op==='link-schedule'&&item.value===scheduleId);
function validScheduleAmendmentRule(rule: RuleRecord,item: ScheduleSeriesItem,category: string) {
 return condition(rule,'amount')?.value===item.amount&&links(rule,item.scheduleId)&&action(rule,'category')?.value===category;
}
export function classifyScheduleAmendment(p: Amendment,schedules: ScheduleRecord[],rules: RuleRecord[]){
 validateScheduleAmendment(p);
 const scheduleById=new Map(schedules.map(item=>[item.id,item])),ruleById=new Map(rules.map(item=>[item.id,item]));
 for(const item of p.series){
  const schedule=scheduleById.get(item.scheduleId),rule=ruleById.get(item.ruleId);
  if(!schedule||!rule)return {action:'review',label:'Actual/Review',reason:'Amendment series is missing a schedule or rule',scheduleId:p.scheduleId,ruleId:p.ruleId};
  if(schedule.account!==p.account||schedule.date!==item.date||schedule.amount!==item.amount||schedule.posts_transaction!==false||schedule.rule!==item.ruleId||schedule.payee!==scheduleById.get(p.scheduleId)?.payee){
   return {action:'review',label:'Actual/Review',reason:'Existing schedule series does not match the expected amounts or linkage',scheduleId:p.scheduleId,ruleId:p.ruleId};
  }
  if(!validScheduleAmendmentRule(rule,item,p.category))return {action:'review',label:'Actual/Review',reason:'Existing schedule rule does not match the expected category or amount',scheduleId:p.scheduleId,ruleId:p.ruleId};
 }
 const target=scheduleById.get(p.scheduleId);
 if(target!.name!==p.scheduleName)return {action:'review',label:'Actual/Review',reason:'Target schedule name does not match the requested source series',scheduleId:p.scheduleId,ruleId:p.ruleId};
 return {action:'edit',label:'Actual/Registered',scheduleId:p.scheduleId,ruleId:p.ruleId,newAmount:p.newAmount,total:p.originalTotal};
}
export function validateScheduleNotesAmendment(p: NotesAmendment): NotesAmendment {
 assert(BUDGETS[p.currency],'Only CLP/USD supported');
 for(const k of ['account','payeeName','category','seriesKey','sourceId','notesBase','evidence'] as const)assert(typeof p[k]==='string'&&p[k].trim(),`Missing ${k}`);
 assert(Array.isArray(p.sourceIds)&&p.sourceIds.length>0&&p.sourceIds.includes(p.sourceId)&&p.sourceIds.every(x=>typeof x==='string'&&x.trim()),'Missing source IDs');
 assert(Array.isArray(p.series)&&p.series.length>0,'Missing schedule series');
 const numbers=new Set(),scheduleIds=new Set(),ruleIds=new Set();
 for(const item of p.series){
  assert(Number.isInteger(item.number)&&item.number>=1&&item.number<=p.series.length,'Invalid series number');
  assert(!numbers.has(item.number),'Duplicate series number');numbers.add(item.number);
  for(const k of ['scheduleId','ruleId','date'] as const)assert(typeof item[k]==='string'&&item[k].trim(),`Missing series ${k}`);
  assert(dateOK(item.date),'Invalid series date');
  assert(!scheduleIds.has(item.scheduleId),'Duplicate schedule ID');scheduleIds.add(item.scheduleId);
  assert(!ruleIds.has(item.ruleId),'Duplicate rule ID');ruleIds.add(item.ruleId);
  assert(Number.isSafeInteger(item.amount)&&item.amount<0,'Invalid series amount');
 }
 assert.equal(numbers.size,p.series.length,'Missing series number');
 return p;
}
export function classifyScheduleNotesAmendment(p: NotesAmendment,schedules: ScheduleRecord[],rules: RuleRecord[]){
 validateScheduleNotesAmendment(p);
 const scheduleById=new Map(schedules.map(item=>[item.id,item])),ruleById=new Map(rules.map(item=>[item.id,item]));
 for(const item of p.series){
  const schedule=scheduleById.get(item.scheduleId),rule=ruleById.get(item.ruleId),payee=scheduleById.get(p.series[0].scheduleId)?.payee;
  if(!schedule||!rule)return {action:'review',label:'Actual/Review',reason:'Notes series is missing a schedule or rule'};
  if(schedule.account!==p.account||schedule.date!==item.date||schedule.amount!==item.amount||schedule.posts_transaction!==false||schedule.rule!==item.ruleId||schedule.payee!==payee)return {action:'review',label:'Actual/Review',reason:'Existing schedule series changed unexpectedly'};
  if(!validScheduleAmendmentRule(rule,item,p.category))return {action:'review',label:'Actual/Review',reason:'Existing schedule rule changed unexpectedly'};
 }
 return {action:'edit-notes',label:'Actual/Registered',scheduleIds:p.series.map(item=>item.scheduleId),ruleIds:p.series.map(item=>item.ruleId)};
}
export function applySimplePayeeCategoryRule(c: Candidate,payees: PayeeRecord[],rules: RuleRecord[]){
 if(c.category||c.splits)return {candidate:c,ruleId:null};
 const payee=payees.find(p=>p.name.toLowerCase()===c.payeeName.toLowerCase()&&!p.transfer_acct);
 if(!payee)return {candidate:c,ruleId:null};
 const matches=rules.filter(r=>!r.tombstone&&r.conditionsOp==='and'&&r.conditions?.length===1&&r.actions?.length===1&&
  r.conditions[0].op==='is'&&r.conditions[0].field==='payee'&&r.conditions[0].value===payee.id&&r.conditions[0].type==='id'&&
  r.actions[0].op==='set'&&r.actions[0].field==='category'&&r.actions[0].type==='id'&&typeof r.actions[0].value==='string'&&r.actions[0].value);
 if(matches.length!==1)return {candidate:c,ruleId:null};
 const {categoryReason,...candidate}=c;
 return {candidate:{...candidate,category:matches[0].actions![0].value},ruleId:matches[0].id};
}
export function classifyCandidate(c: Candidate,transactions: Transaction[]){
 validateCandidate(c);
 const label=c.sourceType==='manual'?null:c.category||c.splits?'Actual/Registered':'Actual/Review';
 const sameSource=transactions.filter(t=>c.sourceIds.some(id=>t.imported_id===candidateImportedId(c,id)||(c.sourceType==='manual'?t.notes?.split('\n').includes(`source=${id}`):(c.splitFromCategory?t.notes?.split('\n').includes(`https://mail.google.com/mail/u/0/#all/${id}`):t.notes?.includes(`https://mail.google.com/mail/u/0/#all/${id}`)))));
 assert(sameSource.length<=1,'Multiple transactions for source; manual review required');
 if(sameSource.length) return {action:'existing',label,id:sameSource[0].id};
 assert(!c.resolveId,'No existing transaction matches the resolution source');
 const similar=transactions.filter(t=>t.account===c.account&&t.amount===c.amount&&dateOK(t.date)&&Math.abs(Date.parse(t.date)-Date.parse(c.date))<=3*86400000);
 if(similar.length) return {action:'create',label,similarIds:similar.map(t=>t.id)};
 return {action:'create',label};
}
export function verifyTransaction(c: Candidate,t: Transaction): void {
 assert(t,'Transaction missing after download');
 for(const k of ['account','date','amount'] as const) assert.equal(t[k],c[k],`Readback mismatch ${k}`);
 assert.equal(t.imported_id,candidateImportedId(c),'Readback source mismatch');
 if(c.refundOf)assert(t.notes?.split('\n').includes(`refundOf=${c.refundOf}`),'Readback refund link mismatch');
 if(c.splits){
  assert.equal(t.subtransactions?.length,c.splits.length,'Split count mismatch');
  const canonical=(xs: { amount: number; category?: string | null }[])=>xs.map(x=>`${x.amount}:${x.category}`).sort();
  assert.deepEqual(canonical(t.subtransactions),canonical(c.splits));
 }else assert.equal(t.category??null,c.category??null,'Readback category mismatch');
}
export function validateResolution(c: Candidate,t: Transaction,transactions: Transaction[]=[]){
 validateCandidate(c);
 assert(typeof c.resolveId==='string'&&c.resolveId.trim(),'Resolution needs an existing transaction ID');
 assert(t&&t.id===c.resolveId,'Resolution transaction mismatch');
 if(c.splitFromCategory===undefined) assert(!t.category&&!t.is_parent&&!t.is_child&&!t.transfer_id&&!t.subtransactions?.length,'Only a simple uncategorized transaction can be resolved');
 if(c.splitFromCategory!==undefined) {
  assert(!t.is_parent&&!t.is_child&&!t.transfer_id&&!t.subtransactions?.length,'Only a simple uncategorized transaction can be resolved');
  assert(!transactions.some(item=>item.notes?.split('\n').includes(`refundOf=${t.id}`)),'Existing refund links to this transaction');
  assert(t.category===c.splitFromCategory,'Original category differs from split request');
  assert(!t.reconciled&&!t.schedule,'Cannot split a reconciled or scheduled expense');
  const expectedSources=c.sourceIds.map(id=>c.sourceType==='manual'?`source=${id}`:`https://mail.google.com/mail/u/0/#all/${id}`);
  const foundSources=(t.notes??'').split('\n').filter(line=>line.startsWith('https://mail.google.com/mail/u/0/#all/')||line.startsWith('source='));
  assert.deepEqual([...foundSources].sort(),[...expectedSources].sort(),'Original source set does not match transaction provenance');
 }
 const base={...c};delete base.resolveId;delete base.splits;delete base.splitFromCategory;base.category=c.splitFromCategory??null;
 verifyTransaction(base,t);
 if(c.splits)return {kind:'split',id:t.id};
 assert(c.category&&!c.splits,'Resolution needs one category or a verified split');
 return {kind:'category',id:t.id};
}
export function locateCreatedTransaction(c: Candidate,transactions: Transaction[]): string {
 const found=transactions.filter(t=>t.imported_id===candidateImportedId(c));
 assert.equal(found.length,1,'Expected exactly one transaction for source');
 return found[0].id;
}
