import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BUDGETS } from '../../actual-daily-policy.mjs';

type Transaction = {
  id: string; account: string; date: string; amount: number; payee?: unknown; category?: unknown;
  notes?: unknown; transfer_id?: unknown; imported_id?: unknown; reconciled?: unknown;
  is_parent?: unknown; is_child?: unknown; parent_id?: unknown; schedule?: unknown;
  subtransactions?: unknown[] | null; starting_balance_flag?: unknown; tombstone?: unknown;
  [key: string]: unknown;
};
type Candidate = {
  historicalIncomeStatementDate?: unknown; historicalExpenseStatementDate?: unknown;
  singleStatementEvidence?: { receiptId: string; receiptDate: string; statementFrom: string; statementTo: string; [key: string]: unknown };
  payrollStatementEvidence?: { payslipId: string; month: string; statementFrom: string; statementTo: string; [key: string]: unknown };
  earlierPostingEvidence?: unknown; earlierExpensePostingEvidence?: unknown; historicalDateUnreliable?: unknown;
  currency: string; oldTransaction: Transaction; newDate: string; oldStatementId: string; newStatementId: string;
  expectedPayeeName: string; statementCounterparty: string; evidence: string; [key: string]: unknown;
};
type Account = { id: string; closed?: unknown; offbudget?: unknown; [key: string]: unknown };
type Payee = { id: string; name: string; [key: string]: unknown };
type Snapshot = { accounts: Account[]; payees: Payee[]; transactions: Transaction[]; [key: string]: unknown };
type Audit = { status?: unknown; candidate?: unknown; [key: string]: unknown };
type Ledger = {
  activeRun?: unknown; runs?: unknown; records?: Record<string, unknown>; cashflows?: unknown;
  incomeStatementDateCorrections?: Record<string, Audit>; expenseStatementDateCorrections?: Record<string, Audit>;
  [key: string]: unknown;
};
type DailyImpact = { account: string; date: string; delta: number };
export type IncomeDateClassification =
  | { action: 'existing' }
  | { action: 'correct'; id: string; dailyImpact: DailyImpact[]; planHash: string };

const fields=['historicalIncomeStatementDate','currency','oldTransaction','newDate','oldStatementId','newStatementId','expectedPayeeName','statementCounterparty','evidence'].sort();
const validDate=(d: unknown): d is string => typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
const auditKey=(c: Candidate): 'incomeStatementDateCorrections' | 'expenseStatementDateCorrections' => Object.hasOwn(c,'historicalExpenseStatementDate')?'expenseStatementDateCorrections':'incomeStatementDateCorrections';
const canon=(v: unknown): unknown => Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;
const eq=(a: unknown,b: unknown,m?: string): void => assert.deepEqual(canon(a),canon(b),m);

export function classifyIncomeDate(c: Candidate,s: Snapshot,l: Ledger): IncomeDateClassification {
 const expense=Object.hasOwn(c,'historicalExpenseStatementDate'),single=Object.hasOwn(c,'singleStatementEvidence'),payroll=Object.hasOwn(c,'payrollStatementEvidence'),earlier=Object.hasOwn(c,'earlierPostingEvidence'),earlierExpense=Object.hasOwn(c,'earlierExpensePostingEvidence'),manual=Object.hasOwn(c,'historicalDateUnreliable'),key=auditKey(c),base=expense?fields.filter(x=>x!=='historicalIncomeStatementDate').concat('historicalExpenseStatementDate'):fields;eq(Object.keys(c).sort(),[...base,...(single?['singleStatementEvidence']:[]),...(payroll?['payrollStatementEvidence']:[]),...(earlier?['earlierPostingEvidence']:[]),...(earlierExpense?['earlierExpensePostingEvidence']:[]),...(manual?['historicalDateUnreliable']:[])].sort(),'Unexpected candidate fields');assert.equal(expense?c.historicalExpenseStatementDate:c.historicalIncomeStatementDate,true);assert(!expense||single,'Expense requires a covering statement and receipt');if(payroll)assert(!expense&&!single&&!earlier&&!earlierExpense&&!manual,'Payroll evidence cannot be combined with other modes');if(earlier){assert.equal(c.earlierPostingEvidence,true);assert(!expense&&single&&!earlierExpense,'Earlier posting requires income and covering statement')}if(earlierExpense){assert.equal(c.earlierExpensePostingEvidence,true);assert(expense&&single&&!earlier&&!manual,'Earlier expense requires its own mode and covering statement')}if(manual){assert.equal(c.historicalDateUnreliable,true);assert(expense&&single&&!earlier&&!earlierExpense,'Manual date mode requires expense and statement')}assert(Object.hasOwn(BUDGETS,c.currency));const t=c.oldTransaction;assert(t?.id&&validDate(t.date)&&validDate(c.newDate),'Invalid transaction or date');const delta=Date.parse(c.newDate)-Date.parse(t.date);assert((earlier||earlierExpense)?(delta<=-86400000&&delta>=-4*86400000):(delta>=86400000&&delta<=(manual?7:4)*86400000),'Invalid posting delay');
 assert(Number.isSafeInteger(t.amount)&&(expense?t.amount<0&&!!t.category:t.amount>0)&&!t.transfer_id&&!t.imported_id&&!t.reconciled&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.schedule&&!t.subtransactions?.length&&!t.starting_balance_flag&&!t.tombstone,'Invalid historical transaction');assert(s.accounts.some(x=>x.id===t.account&&!x.closed&&!x.offbudget),'Account unavailable');
 for(const id of [c.oldStatementId,c.newStatementId])assert(typeof id==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(id),'Statement required');
 if(payroll){const e=c.payrollStatementEvidence;assert(e&&typeof e==='object'&&!Array.isArray(e),'Payroll evidence required');eq(Object.keys(e).sort(),['payslipId','month','statementFrom','statementTo'].sort(),'Unexpected payroll evidence');assert.equal(c.oldStatementId,c.newStatementId,'One covering statement required');assert(typeof e.payslipId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(e.payslipId)&&e.payslipId!==c.oldStatementId,'Distinct payslip required');assert(typeof e.month==='string'&&/^\d{4}-\d{2}$/.test(e.month)&&validDate(e.month+'-01')&&t.date.slice(0,7)===e.month&&c.newDate.slice(0,7)===e.month,'Payroll month differs');assert(validDate(e.statementFrom)&&validDate(e.statementTo)&&[t.date,c.newDate].every(d=>e.statementFrom<=d&&d<=e.statementTo),'Statement does not cover dates');for(const x of s.transactions)assert(!(x.id!==t.id&&!x.is_child&&!x.tombstone&&x.account===t.account&&x.amount===t.amount&&x.date?.slice(0,7)===e.month),'Possible competing monthly income')}
 if(single){const e=c.singleStatementEvidence;assert(e&&typeof e==='object'&&!Array.isArray(e),'Receipt evidence required');eq(Object.keys(e).sort(),['receiptId','receiptDate','statementFrom','statementTo'].sort(),'Unexpected receipt evidence');assert.equal(c.oldStatementId,c.newStatementId,'One covering statement required');assert(/^[a-f0-9]{16}$/.test(e.receiptId),'Receipt required');assert(validDate(e.receiptDate),'Invalid receipt date');const receiptGap=Date.parse(t.date)-Date.parse(e.receiptDate),postingGap=Date.parse(c.newDate)-Date.parse(e.receiptDate);assert((manual||earlierExpense)?postingGap===0:earlier?(postingGap>=0&&postingGap<=4*86400000):expense?(receiptGap===0||receiptGap===86400000):receiptGap===0,'Receipt date differs');assert(validDate(e.statementFrom)&&validDate(e.statementTo)&&[e.receiptDate,t.date,c.newDate].every(d=>e.statementFrom<=d&&d<=e.statementTo),'Statement does not cover all dates');assert(!l.records?.[e.receiptId]&&!JSON.stringify(l.cashflows??{}).includes(e.receiptId),'Receipt already owned');for(const x of s.transactions)assert(!String(x.notes??'').includes(e.receiptId),'Receipt already linked');for(const auditName of ['incomeStatementDateCorrections','expenseStatementDateCorrections'] as const)for(const [id,a] of Object.entries(l[auditName]??{}))if(id!==t.id||auditName!==key)assert(!JSON.stringify(a).includes(e.receiptId),'Receipt already used in another audit')}
 else if(!payroll)assert.notEqual(c.oldStatementId,c.newStatementId,'Distinct statements required');assert(typeof c.expectedPayeeName==='string'&&c.expectedPayeeName.trim());assert(typeof c.statementCounterparty==='string'&&c.statementCounterparty.trim().length>=3);assert(typeof c.evidence==='string'&&c.evidence.trim().length>=40,'Evidence required');assert.equal(s.payees.find(x=>x.id===t.payee)?.name,c.expectedPayeeName,'Payee differs');
 const audit=l[key]?.[t.id];if(audit){assert.equal(audit.status,'complete','Pending correction requires investigation');eq(audit.candidate,c,'Candidate differs');eq(s.transactions.find(x=>x.id===t.id),{...t,date:c.newDate},'Corrected transaction differs');return{action:'existing'}}
 const found=s.transactions.filter(x=>x.id===t.id);assert.equal(found.length,1);eq(found[0],t,'Historical snapshot changed');
 for(const [k,v] of Object.entries(l))if(!['activeRun','runs',key].includes(k))assert(!JSON.stringify(v)?.includes(t.id),'Ledger ownership conflict');
 for(const x of s.transactions){if(x.id===t.id||x.is_child||!x.date)continue;const near=[t.date,c.newDate].some(date=>Math.abs(Date.parse(x.date)-Date.parse(date))<=4*86400000);assert(!(near&&x.account===t.account&&x.amount===t.amount),'Possible competing income')}
 const dailyImpact: DailyImpact[]=[];for(let day=Math.min(Date.parse(t.date),Date.parse(c.newDate));day<Math.max(Date.parse(t.date),Date.parse(c.newDate));day+=86400000)dailyImpact.push({account:t.account,date:new Date(day).toISOString().slice(0,10),delta:delta<0?t.amount:-t.amount});const stable=structuredClone(l);delete stable.activeRun;
 return{action:'correct',id:t.id,dailyImpact,planHash:createHash('sha256').update(JSON.stringify(canon({candidate:c,snapshot:s,ledger:stable}))!).digest('hex')};
}
