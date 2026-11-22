import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface SplitInstallmentChild extends Record<string, unknown> {
  id: string;
  parent_id: string;
  account: string;
  date: string;
  amount: number;
  category: string;
  payee: string;
  notes: string;
}

export interface SplitInstallmentParent extends Record<string, unknown> {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string;
  notes: string;
  category?: unknown;
  is_parent: unknown;
  is_child: unknown;
  parent_id?: unknown;
  transfer_id?: unknown;
  schedule?: unknown;
  reconciled?: unknown;
  cleared?: unknown;
  imported_id?: unknown;
  starting_balance_flag?: unknown;
  tombstone?: unknown;
  error?: unknown;
  subtransactions: SplitInstallmentChild[];
}

export interface SplitInstallmentAllocation extends Record<string, unknown> {
  childId: string;
  amount: number;
}

export interface SplitInstallment extends Record<string, unknown> {
  number: number;
  date: string;
  amount: number;
  statementId: string;
  sourceId: string;
  allocations: SplitInstallmentAllocation[];
}

export interface SplitInstallmentReplacementCandidate extends Record<string, unknown> {
  historicalSplitInstallmentReplacement: boolean;
  currency: string;
  oldParent: SplitInstallmentParent;
  purchaseMessageId: string;
  evidence: string;
  installments: SplitInstallment[];
}

export interface SplitInstallmentTransaction extends Record<string, unknown> {
  id: string;
  account: string;
  date: string;
  amount: number;
  imported_id?: unknown;
  is_parent?: unknown;
  is_child?: unknown;
  parent_id?: unknown;
  transfer_id?: unknown;
  schedule?: unknown;
  reconciled?: unknown;
  cleared?: unknown;
  subtransactions?: SplitInstallmentChild[] | null;
}

export interface SplitInstallmentSnapshot extends Record<string, unknown> {
  accounts: Array<{ id: string; closed?: unknown; offbudget?: unknown }>;
  payees: Array<{ id: string; transfer_acct?: unknown }>;
  categories: Array<{ id: string; hidden?: unknown; is_income?: unknown }>;
  transactions: SplitInstallmentTransaction[];
  schedules?: Array<{ account?: unknown; payee?: unknown; amount?: unknown; date?: string; next_date: string }>;
}

export interface SplitInstallmentAudit extends Record<string, unknown> {
  status: string;
  candidate?: SplitInstallmentReplacementCandidate;
  backup?: string;
  verifiedAt?: string;
  ids?: string[];
  transactions?: SplitInstallmentTransaction[];
}

export interface SplitInstallmentLedger extends Record<string, unknown> {
  records?: Record<string, { transactionId: string }>;
  cashflows?: Record<string, { id: string; counterpartId?: string }>;
  historicalSplitInstallmentReplacements?: Record<string, SplitInstallmentAudit>;
}

export type SplitInstallmentReplacementAction =
  | { action: 'existing'; id: string; ids: string[] }
  | { action: 'replace'; id: string; allocations: Array<{ number: number; date: string; amount: number; allocations: SplitInstallmentAllocation[] }> };

const canon = (x: unknown): unknown => Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canon((x as Record<string, unknown>)[k])])) : x;
export const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canon(a),canon(b),m);
const dateOk = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x) && Number.isFinite(Date.parse(x + 'T12:00:00Z')) && new Date(x + 'T12:00:00Z').toISOString().slice(0, 10) === x;
const month = (x: string): number => Number(x.slice(0, 4)) * 12 + Number(x.slice(5, 7));
export const itemKey = (x: Pick<SplitInstallmentChild, 'category' | 'payee' | 'notes'>): string => JSON.stringify([x.category, x.payee, x.notes]);
const abs = (x: bigint): bigint => x < 0n ? -x : x;
const fields=['historicalSplitInstallmentReplacement','currency','oldParent','purchaseMessageId','evidence','installments'];

export function classifySplitInstallmentReplacement(p: SplitInstallmentReplacementCandidate, s: SplitInstallmentSnapshot, l: SplitInstallmentLedger, asOf: string): SplitInstallmentReplacementAction {
 assert(p&&p.historicalSplitInstallmentReplacement===true,'Expected split replacement');
 eq(Object.keys(p).sort(),fields.slice().sort(),'Unexpected candidate fields');
 assert(Object.hasOwn(BUDGETS,p.currency)&&dateOk(asOf),'Invalid currency or date');
 assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30,'Missing evidence');
 assert(typeof p.purchaseMessageId==='string'&&/^[a-f0-9]+$/.test(p.purchaseMessageId),'Invalid receipt');
 const old=p.oldParent;
 assert(old&&typeof old.id==='string'&&old.id&&dateOk(old.date)&&Number.isSafeInteger(old.amount)&&old.amount<0,'Invalid parent');
 assert(old.is_parent&&!old.is_child&&!old.parent_id&&!old.transfer_id&&!old.schedule&&!old.reconciled&&!old.cleared&&!old.imported_id&&!old.starting_balance_flag&&!old.tombstone&&!old.error&&old.category==null,'Parent is not an eligible historical split');
 assert(typeof old.notes==='string'&&/#cuotas\b/i.test(old.notes),'Original installment evidence missing');
 assert(s.accounts.some(a=>a.id===old.account&&!a.closed&&!a.offbudget),'Account unavailable');
 assert(s.payees.some(a=>a.id===old.payee&&!a.transfer_acct),'Payee unavailable');
 assert(Array.isArray(old.subtransactions)&&old.subtransactions.length>=2&&old.subtransactions.length<=30,'Invalid split children');
 const children=old.subtransactions,childIds=new Set<string>(),keys=new Set<string>(),unit=p.currency==='CLP'?100:1;
 for(const child of children){
  assert(child&&typeof child.id==='string'&&child.id&&!childIds.has(child.id),'Duplicate child');childIds.add(child.id);
  assert(child.is_child&&!child.is_parent&&child.parent_id===old.id&&child.account===old.account&&child.date===old.date&&!child.transfer_id&&!child.schedule&&!child.reconciled&&!child.cleared&&!child.imported_id&&!child.tombstone&&!child.error,'Ineligible child');
  assert(Number.isSafeInteger(child.amount)&&child.amount<0&&child.amount%unit===0&&typeof child.notes==='string'&&child.notes.trim(),'Invalid child');
  assert(s.categories.some(c=>c.id===child.category&&!c.hidden&&!c.is_income),'Category unavailable');
  assert(s.payees.some(a=>a.id===child.payee&&!a.transfer_acct),'Child payee unavailable');
  assert(!keys.has(itemKey(child)),'Ambiguous child identity');keys.add(itemKey(child));
 }
 assert.equal(children.reduce((n,c)=>n+c.amount,0),old.amount,'Original child total mismatch');
 assert(Array.isArray(p.installments)&&p.installments.length>=2&&p.installments.length<=99,'Incomplete series');
 let sum=0,first=undefined as unknown as number;const sources=new Set<string>(),statements=new Set<string>(),columns=new Map<string,number>(children.map(c=>[c.id,0] as [string,number]));
 for(const [i,x] of p.installments.entries()){
  eq(Object.keys(x).sort(),['number','date','amount','statementId','sourceId','allocations'].sort(),'Unexpected installment fields');
  assert.equal(x.number,i+1,'Nonconsecutive installment');assert(dateOk(x.date)&&x.date<=asOf,'Invalid or future installment date');
  if(i===0){first=month(x.date);assert(first-month(old.date)>=0&&first-month(old.date)<=1,'First installment month conflicts');}
  assert.equal(month(x.date),first+i,'Nonconsecutive billing months');
  assert(Number.isSafeInteger(x.amount)&&x.amount<0&&x.amount%unit===0,'Invalid installment amount');sum+=x.amount;
  assert(typeof x.statementId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(x.statementId)&&!statements.has(x.statementId),'Invalid statement');statements.add(x.statementId);
  assert(typeof x.sourceId==='string'&&/^bank:[A-Za-z0-9:_-]+$/.test(x.sourceId)&&!sources.has(x.sourceId),'Invalid source');sources.add(x.sourceId);
  assert(Array.isArray(x.allocations)&&x.allocations.length===children.length,'Incomplete allocation');let row=0;
  for(const [j,z] of x.allocations.entries()){
   eq(Object.keys(z).sort(),['childId','amount'].sort(),'Unexpected allocation fields');assert.equal(z.childId,children[j].id,'Child allocation order or identity mismatch');
   assert(Number.isSafeInteger(z.amount)&&z.amount<0&&z.amount%unit===0,'Invalid child allocation');row+=z.amount;columns.set(z.childId,columns.get(z.childId)!+z.amount);
   assert(abs(BigInt(z.amount)*BigInt(old.amount)-BigInt(children[j].amount)*BigInt(x.amount))<BigInt(-old.amount)*BigInt(unit),'Allocation is not proportional');
  }
  assert.equal(row,x.amount,'Installment allocation mismatch');
 }
 assert.equal(sum,old.amount,'Installments differ from original');
 for(const child of children)assert.equal(columns.get(child.id),child.amount,'Original child allocation mismatch');
 for(const r of Object.values(l.records??{}))assert(![old.id,...childIds].includes(r.transactionId),'Original belongs to ledger');
 for(const r of Object.values(l.cashflows??{}))assert(![old.id,...childIds].some(id=>[r.id,r.counterpartId].includes(id)),'Original belongs to ledger');
 const audit=l.historicalSplitInstallmentReplacements?.[old.id];
 if(audit?.status==='pending')throw Error('Pending replacement requires manual investigation');
 if(audit){
  assert.equal(audit.status,'complete','Invalid audit status');assert(audit.backup&&audit.verifiedAt,'Incomplete audit');eq(audit.candidate,p,'Audit candidate mismatch');
  assert(Array.isArray(audit.ids)&&audit.ids.length===p.installments.length&&new Set(audit.ids).size===audit.ids.length&&audit.ids[0]===old.id,'Invalid audited IDs');
  assert(Array.isArray(audit.transactions)&&audit.transactions.length===audit.ids.length,'Audited series missing');
  for(const [i,t] of audit.transactions.entries()){assert.equal(t.id,audit.ids[i]);const found=s.transactions.filter(x=>x.id===t.id);assert.equal(found.length,1,'Audited installment missing');eq(found[0],t,'Audited installment changed');}
  return {action:'existing',id:old.id,ids:audit.ids};
 }
 const found=s.transactions.filter(t=>t.id===old.id);assert.equal(found.length,1,'Original missing');eq(found[0],old,'Original changed');
 for(const x of p.installments){
  assert(!s.transactions.some(t=>t.id!==old.id&&(t.imported_id===x.sourceId||(t.account===old.account&&t.amount===x.amount&&Math.abs(Date.parse(t.date)-Date.parse(x.date))<=4*86400000))),'Possible duplicate installment');
  assert(!(s.schedules??[]).some(t=>t.account===old.account&&t.payee===old.payee&&t.amount===x.amount&&dateOk(t.next_date??t.date)&&Math.abs(Date.parse(t.next_date??t.date)-Date.parse(x.date))<=4*86400000),'Possible duplicate schedule');
  assert(!l.cashflows?.[x.sourceId]&&!l.records?.[x.sourceId],'Installment source already owned');
 }
 return {action:'replace',id:old.id,allocations:p.installments.map(x=>({number:x.number,date:x.date,amount:x.amount,allocations:x.allocations}))};
}
