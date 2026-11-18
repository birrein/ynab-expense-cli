import assert from 'node:assert/strict';
import {BUDGETS as budgets} from '../../actual-daily-policy.mjs';
const BUDGETS: Record<string,{syncId:string;name:string}>=budgets;
export interface AccountTransaction extends Record<string,unknown> {
 id:string;account:string;date:string;amount:number;payee?:string|null;
 is_parent?:boolean;is_child?:boolean;parent_id?:string;category?:string|null;
 transfer_id?:string|null;reconciled?:boolean;schedule?:string|null;imported_id?:string|null;
 subtransactions?:AccountTransaction[];
}
export interface AccountCandidate extends Record<string,unknown> {
 currency:string;targetAccount:string;oldStatementId:string;targetStatementId:string;receiptUrl:string;evidence:string;
 historicalSplitAccountCorrection?:boolean;historicalSimpleAccountCorrection?:boolean;
 oldParent?:AccountTransaction;oldTransaction?:AccountTransaction;
}
export interface AccountSnapshot extends Record<string,unknown> {
 accounts:{id:string;closed?:boolean;offbudget?:boolean}[];
 transactions:AccountTransaction[];balances:Record<string,number>;
}
export interface AccountAudit {candidate:AccountCandidate;backup:string;verifiedAt?:string;status?:'pending'|'complete'}
export interface AccountLedger extends Record<string,unknown> {
 cashflows?:Record<string,{id?:string;counterpartId?:string;transactionId?:string}>;
 records?:Record<string,{transactionId?:string}>;
 historicalSplitAccountCorrections?:Record<string,AccountAudit>;
 historicalSimpleAccountCorrections?:Record<string,AccountAudit>;
}
export interface AccountAction {action:'existing'|'correct';id:string;from?:string;to?:string}
const canon=(v:unknown):unknown=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;
export const eq=(a:unknown,b:unknown,m?:string)=>assert.deepEqual(canon(a),canon(b),m);
const idPattern=/^[A-Za-z0-9_-]{8,}$/;
export function corrected(p:AccountCandidate){const t=structuredClone(p.oldParent!);t.account=p.targetAccount;for(const c of t.subtransactions!)c.account=p.targetAccount;return t}
export function classifySplitAccount(p:AccountCandidate,s:AccountSnapshot,ledger:AccountLedger):AccountAction{
 assert.equal(p.historicalSplitAccountCorrection,true);eq(Object.keys(p).sort(),['currency','evidence','historicalSplitAccountCorrection','oldParent','oldStatementId','receiptUrl','targetAccount','targetStatementId'].sort());assert(BUDGETS[p.currency]);assert(idPattern.test(p.oldStatementId)&&idPattern.test(p.targetStatementId)&&p.oldStatementId!==p.targetStatementId);assert(/^https:\/\/mail\.google\.com\/mail\/u\/0\/#all\/[a-f0-9]+$/.test(p.receiptUrl));assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30);
 const old=p.oldParent;assert(old?.id&&old.account&&p.targetAccount&&old.account!==p.targetAccount&&old.date&&Number.isSafeInteger(old.amount)&&old.amount<0);assert(old.is_parent&&!old.is_child&&!old.transfer_id&&!old.reconciled&&!old.schedule&&!old.imported_id);assert(Array.isArray(old.subtransactions)&&old.subtransactions.length>=2);assert.equal(old.subtransactions.reduce((n,c)=>n+c.amount,0),old.amount);let ids=new Set<string|undefined>([old.id]);for(const c of old.subtransactions){assert(c.is_child&&c.parent_id===old.id&&c.account===old.account&&c.date===old.date&&c.category&&c.amount<0&&!ids.has(c.id));ids.add(c.id)}
 for(const id of [old.account,p.targetAccount])assert(s.accounts.some(a=>a.id===id&&!a.closed&&!a.offbudget),'Account unavailable');for(const r of Object.values(ledger.cashflows??{}))assert(![r.id,r.counterpartId].some(id=>ids.has(id)),'Ledger owned');for(const r of Object.values(ledger.records??{}))assert(!ids.has(r.transactionId),'Ledger owned');
 const t=s.transactions.filter(t=>t.id===old.id);assert.equal(t.length,1);const audit=ledger.historicalSplitAccountCorrections?.[old.id];if(audit){eq(audit.candidate,p,'Audit differs');eq(t[0],corrected(p),'Corrected split differs');return {action:'existing',id:old.id}}
 eq(t[0],old,'Split identity mismatch or unverified previous write');assert(!s.transactions.some(t=>t.id!==old.id&&t.account===p.targetAccount&&t.date===old.date&&t.amount===old.amount),'Possible destination duplicate');return {action:'correct',id:old.id,from:old.account,to:p.targetAccount};
}
export function classifySimpleAccount(p:AccountCandidate,s:AccountSnapshot,ledger:AccountLedger):AccountAction{
 assert.equal(p.historicalSimpleAccountCorrection,true);
 eq(Object.keys(p).sort(),['currency','evidence','historicalSimpleAccountCorrection','oldTransaction','oldStatementId','receiptUrl','targetAccount','targetStatementId'].sort());
 assert(BUDGETS[p.currency]);
 assert(idPattern.test(p.oldStatementId)&&idPattern.test(p.targetStatementId)&&p.oldStatementId!==p.targetStatementId);
 assert(/^https:\/\/mail\.google\.com\/mail\/u\/0\/#all\/[a-f0-9]+$/.test(p.receiptUrl));
 assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30);
 const old=p.oldTransaction;
 assert(old?.id&&old.account&&p.targetAccount&&old.account!==p.targetAccount&&/^\d{4}-\d{2}-\d{2}$/.test(old.date)&&Number.isSafeInteger(old.amount)&&old.amount<0);
 assert(!old.is_parent&&!old.is_child&&!old.transfer_id&&!old.reconciled&&!old.schedule&&!old.imported_id&&(!old.subtransactions||old.subtransactions.length===0));
 for(const id of [old.account,p.targetAccount])assert(s.accounts.some(a=>a.id===id&&!a.closed&&!a.offbudget),'Account unavailable');
 for(const r of Object.values(ledger.cashflows??{}))assert(![r.id,r.counterpartId,r.transactionId].includes(old.id),'Ledger owned');
 for(const r of Object.values(ledger.records??{}))assert(r.transactionId!==old.id,'Ledger owned');
 const found=s.transactions.filter(t=>t.id===old.id);assert.equal(found.length,1);
 const audit=ledger.historicalSimpleAccountCorrections?.[old.id];
 if(audit){eq(audit.candidate,p,'Audit differs');assert.equal(audit.status,'complete','Pending audit requires inspection');eq(found[0],{...old,account:p.targetAccount},'Corrected expense differs');return {action:'existing',id:old.id}}
 eq(found[0],old,'Expense identity mismatch or unverified previous write');
 const stamp=Date.parse(old.date+'T00:00:00Z');assert(Number.isFinite(stamp));
 assert(!s.transactions.some(t=>t.id!==old.id&&t.account===p.targetAccount&&!t.is_child&&t.amount===old.amount&&Math.abs(Date.parse(t.date+'T00:00:00Z')-stamp)<=7*86400000),'Possible destination duplicate');
 return {action:'correct',id:old.id,from:old.account,to:p.targetAccount};
}
