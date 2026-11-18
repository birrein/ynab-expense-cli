import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';

export interface SplitRefundTransaction extends Record<string, unknown> {
 id: string; account: string; date: string; amount: number; notes?: string; payee?: string | null;
 category?: string | null; imported_id?: string | null; parent_id?: string | null;
 is_parent?: boolean; is_child?: boolean; subtransactions?: SplitRefundTransaction[];
}
export interface SplitRefundParent extends SplitRefundTransaction {notes: string; subtransactions: SplitRefundTransaction[]}
export interface SplitRefundRecord extends Record<string, unknown> {
 transactionId: string; currency: string; account: string; date: string; amount: number;
 status: string; verifiedAt?: string; sourceIds: string[]; payee?: string | null;
}
export interface SplitRefundCandidate extends Record<string, unknown> {
 splitPurchaseRefund: boolean; currency: keyof typeof BUDGETS; oldParent: SplitRefundParent; oldRecord: SplitRefundRecord;
 childId: string; refundAmount: number; refundDate: string; refundSource: string;
 statementId: string; merchantUrl: string; evidence: string; oldText: string; newText: string;
}
export interface SplitRefundSnapshot extends Record<string, unknown> {
 accounts: {id: string; closed?: boolean; offbudget?: boolean}[];
 categories: {id: string; hidden?: boolean; is_income?: boolean}[];
 transactions: SplitRefundTransaction[]; balances?: Record<string, number>;
}
export interface SplitRefundLedger extends Record<string, unknown> {
 records: Record<string, SplitRefundRecord>;
 cashflows?: Record<string, {id?: string; counterpartId?: string}>;
 splitPurchaseRefunds?: Record<string, {candidate: SplitRefundCandidate; refundId: string; backup?: string; verifiedAt?: string}>;
}
export type SplitRefundAction={action:'existing';id:string;refundId:string} | {
 action:'reconstruct';id:string;grossAmount:number;childId:string;category:string;refundAmount:number;refundDate:string;newNotes:string;refundNotes:string;
};
export const canonical=(v: unknown): unknown=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical((v as Record<string, unknown>)[k])])):v;
export const eq=(a: unknown,b: unknown,message?: string): void=>assert.deepEqual(canonical(a),canonical(b),message);
export const expectedParent=(p: SplitRefundCandidate): SplitRefundParent=>{const t=structuredClone(p.oldParent);t.amount-=p.refundAmount;t.subtransactions.find(c=>c.id===p.childId)!.amount-=p.refundAmount;t.notes=t.notes.replace(p.oldText,p.newText);return t;};
export const refundNotes=(p: SplitRefundCandidate): string=>`${p.evidence}\n${p.merchantUrl}\nsource=${p.refundSource}\nrefundOf=${p.oldParent.id}`;
export function verifyRefund(p: SplitRefundCandidate,t: SplitRefundTransaction | undefined): void {const child=p.oldParent.subtransactions.find(c=>c.id===p.childId)!;assert(t&&!t.is_parent&&!t.is_child&&!t.transfer_id&&!t.reconciled&&!t.schedule);for(const [key,value] of Object.entries({account:p.oldParent.account,date:p.refundDate,amount:p.refundAmount,category:child.category,payee:p.oldParent.payee,imported_id:p.refundSource,notes:refundNotes(p)}))assert.equal(t[key],value,'Refund mismatch '+key);}
export function classifySplitRefund(p: SplitRefundCandidate,s: SplitRefundSnapshot,l: SplitRefundLedger): SplitRefundAction {
 eq(Object.keys(p).sort(),['splitPurchaseRefund','currency','oldParent','oldRecord','childId','refundAmount','refundDate','refundSource','statementId','merchantUrl','evidence','oldText','newText'].sort());
 assert.equal(p.splitPurchaseRefund,true);assert(BUDGETS[p.currency]);assert(/^[A-Za-z0-9_-]{8,}$/.test(p.statementId));assert(/^https:\/\/[^\s/]+\/\S+$/u.test(p.merchantUrl));assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30&&!/[\r\n]/.test(p.evidence));assert(/^bank:[A-Za-z0-9:_-]+$/.test(p.refundSource));assert(Number.isSafeInteger(p.refundAmount)&&p.refundAmount>0);assert(/^\d{4}-\d\d-\d\d$/.test(p.refundDate));
 for(const v of [p.oldText,p.newText])assert(typeof v==='string'&&v&&!/[\r\n#]|https?:|source\s*=|refundOf\s*=/i.test(v));
 const t=p.oldParent;assert(t?.id&&t.account&&t.date&&t.amount<0&&t.imported_id&&t.is_parent&&!t.is_child&&!t.transfer_id&&!t.schedule&&!t.reconciled&&t.category==null);assert(p.refundDate>=t.date);assert.equal(t.notes.split(p.oldText).length,2);assert(p.oldText!==p.newText);assert(s.accounts.some(a=>a.id===t.account&&!a.closed&&!a.offbudget));assert(Array.isArray(t.subtransactions)&&t.subtransactions.length>=2);
 let ids=new Set([t.id]);for(const c of t.subtransactions){assert(c.id&&!ids.has(c.id)&&c.is_child&&c.parent_id===t.id&&c.account===t.account&&c.date===t.date&&Number.isSafeInteger(c.amount)&&c.amount<0&&c.category&&!c.transfer_id&&!c.schedule&&!c.reconciled);assert(s.categories.some(x=>x.id===c.category&&!x.hidden&&!x.is_income));ids.add(c.id)}assert.equal(t.subtransactions.reduce((n,c)=>n+c.amount,0),t.amount);const child=t.subtransactions.find(c=>c.id===p.childId);assert(child);
 const rec=p.oldRecord;assert(rec?.verifiedAt&&rec.status==='registered'&&rec.transactionId===t.id&&rec.currency===p.currency&&rec.account===t.account&&rec.date===t.date&&rec.amount===t.amount&&Array.isArray(rec.sourceIds)&&rec.sourceIds.length>0&&t.imported_id==='gmail:'+rec.sourceIds[0]);
 const audit=l.splitPurchaseRefunds?.[t.id];const found=s.transactions.filter(x=>x.id===t.id);assert.equal(found.length,1);
 if(audit){eq(audit.candidate,p,'Audit conflict');eq(found[0],expectedParent(p),'Audited parent changed');const matches=s.transactions.filter(x=>x.imported_id===p.refundSource);assert.equal(matches.length,1);assert.equal(matches[0].id,audit.refundId);verifyRefund(p,matches[0]);for(const id of rec.sourceIds){assert.equal(l.records[id]?.amount,t.amount-p.refundAmount);assert.equal(l.records[id]?.transactionId,t.id)}assert.equal(l.records[p.refundSource]?.transactionId,audit.refundId);return {action:'existing',id:t.id,refundId:audit.refundId};}
 assert.equal(new Set(rec.sourceIds).size,rec.sourceIds.length,'Duplicate purchase sources');for(const id of rec.sourceIds)eq(l.records[id],rec,'Source ledger mismatch');for(const [id,r] of Object.entries(l.records??{}))if(r.transactionId===t.id)assert(rec.sourceIds.includes(id),'Unlisted purchase source');assert(!Object.values(l.cashflows??{}).some(r=>ids.has(r.id!)||ids.has(r.counterpartId!)),'Conflicting cashflow ledger');assert(!l.records[p.refundSource],'Refund source already in ledger');assert(!s.transactions.some(x=>x.imported_id===p.refundSource||x.notes?.split('\n').includes(`refundOf=${t.id}`)),'Existing refund requires investigation');eq(found[0],t,'Purchase changed or prior write interrupted');
 return {action:'reconstruct',id:t.id,grossAmount:t.amount-p.refundAmount,childId:p.childId,category:child.category!,refundAmount:p.refundAmount,refundDate:p.refundDate,newNotes:expectedParent(p).notes,refundNotes:refundNotes(p)};
}
