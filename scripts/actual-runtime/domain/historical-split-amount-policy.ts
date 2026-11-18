import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
export interface SplitAmountChild extends Record<string, unknown> {
 id: string; account: string; date: string; amount: number; parent_id?: string | null;
 is_child?: boolean; is_parent?: boolean; category?: string | null;
}
export interface SplitAmountParent extends SplitAmountChild {subtransactions: SplitAmountChild[]}
export interface SplitAmountEdit {childId: string; newAmount: number}
export interface SplitAmountCandidate extends Record<string, unknown> {
 historicalSplitAmountCorrection: boolean; currency: keyof typeof BUDGETS; oldParent: SplitAmountParent;
 newParentAmount: number; statementId: string; merchantUrl: string; evidence: string;
 childAmounts?: SplitAmountEdit[]; childId?: string; newChildAmount?: number;
}
export interface SplitAmountSnapshot extends Record<string, unknown> {
 accounts: {id: string; closed?: boolean; offbudget?: boolean}[];
 transactions: SplitAmountParent[]; balances: Record<string, number>;
}
export interface SplitAmountLedger extends Record<string, unknown> {
 cashflows?: Record<string, {id?: string; counterpartId?: string}>;
 records?: Record<string, {transactionId?: string}>;
 historicalSplitAmountCorrections?: Record<string, {candidate: SplitAmountCandidate; backup?: string; verifiedAt?: string}>;
}
export type SplitAmountAction={action:'existing';id:string} | {
 action:'correct';id:string;oldParentAmount:number;newParentAmount:number;
 childAmounts?: {childId:string;oldAmount:number;newAmount:number}[];
 childId?:string;oldChildAmount?:number;newChildAmount?:number;
};
export const canonical=(v: unknown): unknown=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical((v as Record<string, unknown>)[k])])):v;
export const eq=(a: unknown,b: unknown,m?: string): void=>assert.deepEqual(canonical(a),canonical(b),m);
export function changes(p: SplitAmountCandidate): SplitAmountEdit[]{return p.childAmounts??[{childId:p.childId!,newAmount:p.newChildAmount!}]}
export function corrected(p: SplitAmountCandidate): SplitAmountParent {const t=structuredClone(p.oldParent);t.amount=p.newParentAmount;for(const c of changes(p))t.subtransactions.find(x=>x.id===c.childId)!.amount=c.newAmount;return t}

export function classifySplitAmount(p: SplitAmountCandidate,s: SplitAmountSnapshot,ledger: SplitAmountLedger): SplitAmountAction {
 const multi=Object.hasOwn(p,'childAmounts');eq(Object.keys(p).sort(),['currency','evidence','historicalSplitAmountCorrection','merchantUrl','newParentAmount','oldParent','statementId',...(multi?['childAmounts']:['childId','newChildAmount'])].sort());
 assert.equal(p.historicalSplitAmountCorrection,true);assert(BUDGETS[p.currency]);assert(/^[A-Za-z0-9_-]{8,}$/.test(p.statementId));assert(/^https:\/\/[^\s/]+\/\S+$/u.test(p.merchantUrl));assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30);
 const old=p.oldParent;assert(old?.id&&old.account&&old.date&&Number.isSafeInteger(old.amount)&&old.amount<0);assert(old.is_parent&&!old.is_child&&!old.transfer_id&&!old.reconciled&&!old.schedule&&!old.imported_id&&old.category==null);assert(Array.isArray(old.subtransactions)&&old.subtransactions.length>=2);
 let ids=new Set<string | undefined>([old.id]);for(const c of old.subtransactions){assert(c.id&&c.is_child&&c.parent_id===old.id&&c.account===old.account&&c.date===old.date&&c.category&&!c.transfer_id&&!c.schedule&&!c.reconciled&&Number.isSafeInteger(c.amount)&&c.amount<0&&!ids.has(c.id));ids.add(c.id)}
 assert.equal(old.subtransactions.reduce((n,c)=>n+c.amount,0),old.amount);if(multi)assert(Array.isArray(p.childAmounts)&&p.childAmounts.length>=2);const edits=changes(p),seen=new Set<string>();let calculated=old.amount;for(const c of edits){eq(Object.keys(c).sort(),['childId','newAmount']);const child=old.subtransactions.find(x=>x.id===c.childId);assert(child&&!seen.has(c.childId)&&Number.isSafeInteger(c.newAmount)&&c.newAmount<0&&c.newAmount!==child.amount);seen.add(c.childId);calculated+=c.newAmount-child.amount;assert(Number.isSafeInteger(calculated))}assert(Number.isSafeInteger(p.newParentAmount)&&p.newParentAmount<0);assert.equal(p.newParentAmount,calculated);
 assert(s.accounts.some(a=>a.id===old.account&&!a.closed&&!a.offbudget));for(const r of Object.values(ledger.cashflows??{}))assert(![r.id,r.counterpartId].some(id=>ids.has(id)),'Ledger owned');for(const r of Object.values(ledger.records??{}))assert(!ids.has(r.transactionId),'Ledger owned');
 const found=s.transactions.filter(t=>t.id===old.id);assert.equal(found.length,1);const audit=ledger.historicalSplitAmountCorrections?.[old.id];if(audit){eq(audit.candidate,p,'Audit conflict');eq(found[0],corrected(p),'Corrected split differs');return {action:'existing',id:old.id}}
 eq(found[0],old,'Split identity mismatch or unverified previous write');const details=edits.map(c=>({childId:c.childId,oldAmount:old.subtransactions.find(x=>x.id===c.childId)!.amount,newAmount:c.newAmount}));return multi?{action:'correct',id:old.id,oldParentAmount:old.amount,newParentAmount:p.newParentAmount,childAmounts:details}:{action:'correct',id:old.id,childId:p.childId,oldParentAmount:old.amount,newParentAmount:p.newParentAmount,oldChildAmount:details[0].oldAmount,newChildAmount:p.newChildAmount};
}
