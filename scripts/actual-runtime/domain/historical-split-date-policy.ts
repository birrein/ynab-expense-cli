import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';

export interface SplitDateChild extends Record<string, unknown> {
 id: string; account: string; date: string; amount: number;
 is_child?: boolean; is_parent?: boolean; parent_id?: string | null;
 category?: string | null; reconciled?: boolean; cleared?: boolean;
}
export interface SplitDateParent extends SplitDateChild {subtransactions: SplitDateChild[]}
export interface SplitDateCandidate extends Record<string, unknown> {
 historicalSplitDateCorrection: boolean; currency: string; oldParent: SplitDateParent;
 newDate: string; preserveCleared: boolean; purchaseMessageId: string; statementFileId: string; evidence: string;
}
export interface SplitDateSnapshot extends Record<string, unknown> {
 accounts: {id: string; closed?: boolean; offbudget?: boolean}[];
 transactions: SplitDateParent[];
}
export interface SplitDateAudit {
 status: 'pending' | 'complete'; candidate: SplitDateCandidate; backup?: string; verifiedAt?: string;
}
export interface SplitDateLedger extends Record<string, unknown> {
 records?: Record<string, {transactionId?: string}>;
 cashflows?: Record<string, {id?: string; counterpartId?: string; transactionId?: string}>;
 historicalSplitDateCorrections?: Record<string, SplitDateAudit>;
}
export interface SplitDateAction {action: 'existing' | 'amend-date'; id: string; oldDate: string; newDate: string}

// Canonicalize keys only: transaction and child array order remains significant.
export const canon=(v: unknown): unknown=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string, unknown>)[k])])):v;
export const eq=(a: unknown,b: unknown,m?: string): void=>assert.deepEqual(canon(a),canon(b),m);
const validDate=(x: string)=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T12:00:00Z'))&&new Date(x+'T12:00:00Z').toISOString().slice(0,10)===x;
export const corrected=(p: SplitDateCandidate): SplitDateParent=>({...structuredClone(p.oldParent),date:p.newDate,subtransactions:p.oldParent.subtransactions.map(c=>({...structuredClone(c),date:p.newDate}))});

export function classifySplitDate(p: SplitDateCandidate,s: SplitDateSnapshot,ledger: SplitDateLedger): SplitDateAction {
 assert(p&&p.historicalSplitDateCorrection===true,'Expected split date correction');
 eq(Object.keys(p).sort(),['currency','evidence','historicalSplitDateCorrection','newDate','oldParent','preserveCleared','purchaseMessageId','statementFileId'].sort(),'Unexpected candidate fields');
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');
 assert(typeof p.purchaseMessageId==='string'&&/^[a-f0-9]+$/.test(p.purchaseMessageId),'Invalid purchase message');
 assert(typeof p.statementFileId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId),'Invalid statement');
 assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30,'Missing evidence');
 const old=p.oldParent;assert(old&&typeof old.id==='string'&&old.account&&validDate(old.date)&&validDate(p.newDate),'Invalid split identity or date');
 const difference=Math.abs(Date.parse(old.date+'T12:00:00Z')-Date.parse(p.newDate+'T12:00:00Z'))/86400000;
 assert(old.date.slice(0,7)===p.newDate.slice(0,7)&&difference>=1&&difference<=7,'Date must differ by at most seven days in the same month');
 assert(old.is_parent===true&&old.is_child===false&&!old.parent_id&&!old.transfer_id&&!old.schedule&&!old.imported_id&&old.reconciled===false&&typeof p.preserveCleared==='boolean'&&old.cleared===p.preserveCleared,'Split status must be explicitly preserved and unreconciled');
 assert(Number.isSafeInteger(old.amount)&&old.amount<0&&Array.isArray(old.subtransactions)&&old.subtransactions.length>=2,'Invalid split amount or children');
 assert.equal(old.subtransactions.reduce((n,c)=>n+c.amount,0),old.amount,'Split total mismatch');
 const ids=new Set<string | undefined>([old.id]);
 for(const c of old.subtransactions){assert(c&&c.id&&!ids.has(c.id)&&c.is_child===true&&!c.is_parent&&c.parent_id===old.id&&c.account===old.account&&c.date===old.date&&Number.isSafeInteger(c.amount)&&c.amount<0&&c.category&&!c.transfer_id&&!c.schedule&&c.reconciled===false&&c.cleared===p.preserveCleared,'Invalid split child');ids.add(c.id)}
 assert(s.accounts.some(a=>a.id===old.account&&!a.closed&&!a.offbudget),'Account unavailable');
 for(const r of Object.values(ledger.records??{}))assert(!ids.has(r.transactionId),'Split belongs to ledger');
 for(const r of Object.values(ledger.cashflows??{}))assert(![r.id,r.counterpartId,r.transactionId].some(id=>ids.has(id)),'Split belongs to ledger');
 const targets=s.transactions.filter(t=>t.id===old.id);assert.equal(targets.length,1,'Split absent or duplicated');
 const target=targets[0],audit=ledger.historicalSplitDateCorrections?.[old.id];
 if(audit?.status==='pending')throw Error('Pending split date correction requires investigation');
 if(target.date===p.newDate){assert(audit?.status==='complete','Changed date without completed audit');eq(audit.candidate,p,'Audit candidate differs');eq(target,corrected(p),'Corrected split differs');return {action:'existing',id:old.id,oldDate:old.date,newDate:p.newDate}}
 assert(!audit,'Existing audit conflicts');eq(target,old,'Split identity changed');
 assert(!s.transactions.some(t=>t.id!==old.id&&t.account===old.account&&t.date===p.newDate&&t.amount===old.amount),'Possible duplicate at destination date');
 return {action:'amend-date',id:old.id,oldDate:old.date,newDate:p.newDate};
}
