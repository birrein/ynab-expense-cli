import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface DebtReminderItem {
  number: number;
  total: number;
  date: string;
  amount: number;
  [key: string]: unknown;
}

export interface DebtReminderCandidate {
  debtReminderSeries: unknown;
  currency: string;
  account: string;
  payeeName: string;
  description: string;
  seriesKey: string;
  sourceId: string;
  evidence: string;
  items: DebtReminderItem[];
  [key: string]: unknown;
}

export interface DebtReminderSnapshot {
  accounts: Array<{ id: string; closed?: unknown; offbudget?: unknown }>;
  payees: Array<{ id: string; name?: string; transfer_acct?: unknown }>;
  schedules: Array<{ id: string; name?: string; rule?: string; account?: string; payee?: string; date?: string; amount?: number; posts_transaction?: unknown }>;
  rules: Array<{ id: string; actions?: Array<{ op: string; field?: string; value?: unknown }> }>;
}

export type DebtReminderResult =
  | { action: 'create'; scheduleNames: string[]; payeeId: string }
  | { action: 'review'; reason: string }
  | { action: 'existing'; scheduleNames: string[]; scheduleIds: string[]; payeeId: string };

const fields=new Set(['debtReminderSeries','currency','account','payeeName','description','seriesKey','sourceId','evidence','items']);
const name=(p: DebtReminderCandidate,i: DebtReminderItem)=>`${p.description}; cuota ${i.number}/${i.total}; capital/interés por conciliar; series=${p.seriesKey}; fuente Gmail ${p.sourceId}`;

export function classifyDebtReminders(p: DebtReminderCandidate,s: DebtReminderSnapshot): DebtReminderResult {
 assert.equal(p.debtReminderSeries,true,'Expected debt reminder series');for(const k of Object.keys(p))assert(fields.has(k),`Unexpected field ${k}`);assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');
 for(const k of ['account','payeeName','description','seriesKey','sourceId','evidence'])assert(typeof p[k]==='string'&&(p[k] as string).trim(),`Missing ${k}`);assert(/^[a-z0-9-]{1,80}$/.test(p.seriesKey),'Invalid series key');assert(/^[a-f0-9]+$/.test(p.sourceId),'Invalid source ID');assert(!/[\r\n;]/.test(p.description),'Invalid description');
 assert(s.accounts.some(a=>a.id===p.account&&!a.closed&&!a.offbudget),'Account unavailable');const payees=s.payees.filter(x=>x.name===p.payeeName&&!x.transfer_acct);assert.equal(payees.length,1,'Payee missing or ambiguous');assert(Array.isArray(p.items)&&p.items.length>0&&p.items.length<=36,'Invalid item count');
 const numbers=new Set<number>(),dates=new Set<string>();for(const i of p.items){assert(Object.keys(i).every(k=>['number','total','date','amount'].includes(k)),'Unexpected item field');assert(Number.isInteger(i.number)&&Number.isInteger(i.total)&&i.number>=1&&i.number<=i.total&&i.total<=120,'Invalid number');assert(/^\d{4}-\d{2}-\d{2}$/.test(i.date)&&!Number.isNaN(Date.parse(i.date))&&new Date(i.date+'T12:00:00Z').toISOString().slice(0,10)===i.date,'Invalid date');assert(Number.isSafeInteger(i.amount)&&i.amount<0,'Invalid amount');assert(!numbers.has(i.number)&&!dates.has(i.date),'Duplicate installment');numbers.add(i.number);dates.add(i.date);}
 assert(p.items.every(x=>x.total===p.items[0].total),'Inconsistent total');const names=p.items.map(i=>name(p,i)),related=s.schedules.filter(x=>x.name?.includes(`series=${p.seriesKey};`));if(related.length===0)return{action:'create',scheduleNames:names,payeeId:payees[0].id};
 if(related.length!==names.length||!names.every(n=>related.filter(x=>x.name===n).length===1))return{action:'review',reason:'Partial or conflicting debt reminder series'};
 for(const [ix,n] of names.entries()){const sc=related.find(x=>x.name===n)!,i=p.items[ix],r=s.rules.find(x=>x.id===sc.rule);if(sc.account!==p.account||sc.payee!==payees[0].id||sc.date!==i.date||sc.amount!==i.amount||sc.posts_transaction!==false||!r||r.actions?.some(a=>a.op==='set'&&a.field==='category')||!r.actions?.some(a=>a.op==='link-schedule'&&a.value===sc.id))return{action:'review',reason:'Existing debt reminder differs'};}
 return{action:'existing',scheduleNames:names,scheduleIds:names.map(n=>related.find(x=>x.name===n)!.id),payeeId:payees[0].id};
}
