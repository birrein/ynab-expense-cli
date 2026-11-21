import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';

export interface DuplicateExpenseCandidate extends Record<string, unknown> {
 historicalDuplicateExpenseRetirement: boolean;
 currency: string;
 oldId: string;
 retainedId: string;
 account: string;
 amount: number;
 oldDate: string;
 retainedDate: string;
 oldCategory: string;
 oldPayee: string | null;
 oldImportedId: string | null;
 oldNotes: string;
 retainedSourceId: string;
 statementFileId: string;
 evidence: string;
 partialReceipt?: {oldAmount: number; receiptId: string; partialMessageId: string; finalMessageId: string};
 fxDuplicate?: {oldAmount: number; originalCurrency: string; originalAmountMinor: number};
 subscriptionReceiptDuplicate?: {oldAmount: number; receiptMessageId: string; subscriptionText: string};
 confirmedReceiptDuplicate?: {itemText: string; oldAmount: number; receiptFileId: string; userConfirmation: string};
}
export interface DuplicateExpenseTransaction extends Record<string, unknown> {
 id: string;
 account?: string;
 amount?: number;
 date?: string;
 category?: string | null;
 payee?: string | null;
 imported_id?: string | null;
 notes?: string | null;
 transfer_id?: string | null;
 is_parent?: boolean;
 is_child?: boolean;
 parent_id?: string | null;
 subtransactions?: unknown[];
 reconciled?: boolean;
 schedule?: unknown;
 cleared?: boolean;
}
export interface DuplicateExpenseSnapshot extends Record<string, unknown> {
 accounts: Array<{id: string; closed?: boolean; offbudget?: boolean}>;
 transactions: DuplicateExpenseTransaction[];
 balances: Record<string, number>;
}
export interface DuplicateExpenseLedgerRow extends Record<string, unknown> {
 transactionId?: string;
 id?: string;
 counterpartId?: string;
}
export interface DuplicateExpenseCashflow extends DuplicateExpenseLedgerRow {
 verifiedAt?: string;
 type?: string;
 status?: string;
 currency?: string;
 account?: string;
 date?: string;
 amount?: number;
 category?: string;
 driveFileIds?: string[];
 sourceIds?: string[];
}
export interface DuplicateExpenseAudit extends Record<string, unknown> {
 candidate: DuplicateExpenseCandidate;
 oldTransaction?: DuplicateExpenseTransaction | undefined;
 backup?: string;
 verifiedAt?: string;
}
export interface DuplicateExpenseLedger extends Record<string, unknown> {
 records?: Record<string, DuplicateExpenseLedgerRow>;
 cashflows?: Record<string, DuplicateExpenseCashflow>;
 historicalDuplicateExpenses?: Record<string, DuplicateExpenseAudit>;
}
export type DuplicateExpenseAction = {action: 'existing' | 'retire'; id: string; retainedId: string};

const keys=new Set(['historicalDuplicateExpenseRetirement','currency','oldId','retainedId','account','amount','oldDate','retainedDate','oldCategory','oldPayee','oldImportedId','oldNotes','retainedSourceId','statementFileId','evidence','partialReceipt','fxDuplicate','subscriptionReceiptDuplicate','confirmedReceiptDuplicate']);
const canon=(v:unknown):unknown=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(Reflect.get(v,k))])):v;
export const eq=(a:unknown,b:unknown,m?:string):void=>assert.deepEqual(canon(a),canon(b),m);
function hasUsdAmount(notes:string|null|undefined,minor:number):boolean{const whole=Math.floor(minor/100),fraction=minor%100;const amount=fraction?`${whole}[.,]${String(fraction).padStart(2,'0')}`:`${whole}(?:[.,]00)?`;return new RegExp(`(?:\\bUSD\\s*${amount}(?!\\d|[.,]\\d)|(?<![\\d.,])${amount}\\s*USD\\b)`,'i').test(notes??'')}
export function classifyDuplicateExpense(p:DuplicateExpenseCandidate,s:DuplicateExpenseSnapshot,ledger:DuplicateExpenseLedger):DuplicateExpenseAction{
 assert.equal(p.historicalDuplicateExpenseRetirement,true);for(const k of Object.keys(p))assert(keys.has(k),'Unknown field');assert(Object.hasOwn(BUDGETS,p.currency));for(const k of ['oldId','retainedId','account','oldDate','retainedDate','oldNotes','retainedSourceId','statementFileId','evidence'])assert(typeof p[k]==='string'&&p[k].trim(),'Missing '+k);assert(Object.hasOwn(p,'oldImportedId'));assert(((p.fxDuplicate||p.subscriptionReceiptDuplicate||p.confirmedReceiptDuplicate)&&p.oldImportedId===null)||(typeof p.oldImportedId==='string'&&p.oldImportedId.trim()),'Missing oldImportedId');assert(/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId));assert.notEqual(p.oldId,p.retainedId);assert(Number.isSafeInteger(p.amount)&&p.amount<0);
 for(const k of ['oldDate','retainedDate'] as const)assert(/^\d{4}-\d\d-\d\d$/.test(p[k])&&Number.isFinite(Date.parse(p[k]))&&new Date(p[k]+'T12:00:00Z').toISOString().slice(0,10)===p[k],'Invalid date');assert(Math.abs(Date.parse(p.oldDate)-Date.parse(p.retainedDate))<=7*86400000,'Dates too far apart');
 assert(s.accounts.some(x=>x.id===p.account&&!x.closed&&!x.offbudget),'Account unavailable');const retained=s.transactions.filter(t=>t.id===p.retainedId);assert.equal(retained.length,1);const r=retained[0];for(const [k,v] of Object.entries({account:p.account,amount:p.amount,date:p.retainedDate,imported_id:p.retainedSourceId}))assert.equal(r[k],v,'Retained '+k+' mismatch');assert(!r.transfer_id&&!r.is_parent&&!r.is_child&&!r.parent_id&&!r.subtransactions?.length);
 if(p.fxDuplicate!==undefined){const x=p.fxDuplicate;assert(!p.partialReceipt&&x&&typeof x==='object'&&!Array.isArray(x),'FX mode must be exclusive');assert.deepEqual(Object.keys(x).sort(),['oldAmount','originalAmountMinor','originalCurrency']);assert.equal(p.currency,'CLP');assert.equal(x.originalCurrency,'USD');assert(Number.isSafeInteger(x.originalAmountMinor)&&x.originalAmountMinor>0);assert(Number.isSafeInteger(x.oldAmount)&&x.oldAmount<0&&x.oldAmount!==p.amount);assert(Math.abs(x.oldAmount/p.amount-1)<=0.2,'Local conversions differ too much');assert.equal(p.oldDate,p.retainedDate,'FX dates differ');assert(typeof p.oldPayee==='string'&&p.oldPayee&&typeof p.oldCategory==='string'&&p.oldCategory);assert.equal(r.payee,p.oldPayee,'FX payee mismatch');assert.equal(r.category,p.oldCategory,'FX category mismatch');assert(hasUsdAmount(p.oldNotes,x.originalAmountMinor)&&hasUsdAmount(r.notes,x.originalAmountMinor),'Original USD amount absent');assert((r.notes??'').includes('https://drive.google.com/file/d/'+p.statementFileId+'/view'),'Statement absent from retained notes');const source=ledger.cashflows?.[p.retainedSourceId];assert(source&&source.verifiedAt&&source.type==='expense'&&source.id===p.retainedId&&source.currency===p.currency&&source.account===p.account&&source.date===p.retainedDate&&source.amount===p.amount&&source.category===p.oldCategory&&source.driveFileIds?.includes(p.statementFileId),'Retained bank source mismatch');}
 if(p.subscriptionReceiptDuplicate!==undefined){
  const x=p.subscriptionReceiptDuplicate;assert(!p.partialReceipt&&!p.fxDuplicate&&x&&typeof x==='object'&&!Array.isArray(x),'Subscription mode must be exclusive');assert.deepEqual(Object.keys(x).sort(),['oldAmount','receiptMessageId','subscriptionText']);assert(Number.isSafeInteger(x.oldAmount)&&x.oldAmount<0&&x.oldAmount!==p.amount);assert(typeof x.subscriptionText==='string'&&x.subscriptionText.trim().length>=8&&!/[\r\n]/.test(x.subscriptionText));assert(/^[a-f0-9]{8,}$/.test(x.receiptMessageId));assert.equal(p.oldDate,p.retainedDate,'Subscription dates differ');assert(typeof p.oldPayee==='string'&&p.oldPayee&&typeof p.oldCategory==='string'&&p.oldCategory);assert.equal(r.payee,p.oldPayee,'Subscription payee mismatch');assert.equal(r.category,p.oldCategory,'Subscription category mismatch');const norm: (v:unknown)=>string = v=>String(v??'').normalize('NFKC').toLocaleLowerCase('en-US').replace(/\s+/gu,' ').trim();assert(norm(p.oldNotes).includes(norm(x.subscriptionText))&&norm(r.notes).includes(norm(x.subscriptionText)),'Subscription identity missing');assert((r.notes??'').split('\n').includes('https://mail.google.com/mail/u/0/#all/'+x.receiptMessageId),'Receipt absent from retained notes');assert((r.notes??'').split('\n').includes('https://drive.google.com/file/d/'+p.statementFileId+'/view'),'Statement absent from retained notes');const source=ledger.cashflows?.[p.retainedSourceId];assert(source&&source.verifiedAt&&source.type==='expense'&&source.status==='registered'&&source.id===p.retainedId&&source.currency===p.currency&&source.account===p.account&&source.date===p.retainedDate&&source.amount===p.amount&&source.category===p.oldCategory&&source.sourceIds?.includes(x.receiptMessageId)&&source.driveFileIds?.includes(p.statementFileId),'Retained bank and receipt source mismatch');
 }
 if(p.confirmedReceiptDuplicate!==undefined){
  const x=p.confirmedReceiptDuplicate;assert(!p.partialReceipt&&!p.fxDuplicate&&!p.subscriptionReceiptDuplicate&&x&&typeof x==='object'&&!Array.isArray(x),'Confirmed receipt mode must be exclusive');assert.deepEqual(Object.keys(x).sort(),['itemText','oldAmount','receiptFileId','userConfirmation']);assert.equal(p.currency,'CLP');assert(Number.isSafeInteger(x.oldAmount)&&x.oldAmount<0&&x.oldAmount%100===0&&p.amount%100===0&&Math.abs(x.oldAmount-p.amount)===100,'Expected one-peso difference');assert.equal(p.oldDate,p.retainedDate,'Dates differ');assert(typeof p.oldPayee==='string'&&p.oldPayee&&typeof p.oldCategory==='string'&&p.oldCategory);assert.equal(r.payee,p.oldPayee,'Payee mismatch');assert.equal(r.category,p.oldCategory,'Category mismatch');assert(typeof x.itemText==='string'&&x.itemText.trim().length>=6&&!/[\r\n]/.test(x.itemText));assert(typeof x.userConfirmation==='string'&&x.userConfirmation.trim().length>=15&&!/[\r\n]/.test(x.userConfirmation));assert(typeof x.receiptFileId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(x.receiptFileId)&&x.receiptFileId!==p.statementFileId);const norm: (v:unknown)=>string = v=>String(v??'').normalize('NFKC').toLocaleLowerCase('en-US').replace(/\s+/gu,' ').trim();assert(norm(p.oldNotes).includes(norm(x.itemText))&&norm(r.notes).includes(norm(x.itemText)),'Item identity missing');assert((r.notes??'').split('\n').includes('https://drive.google.com/file/d/'+p.statementFileId+'/view'),'Statement absent from retained notes');const source=ledger.cashflows?.[p.retainedSourceId];assert(source&&source.verifiedAt&&source.type==='expense'&&source.status==='registered'&&source.id===p.retainedId&&source.currency===p.currency&&source.account===p.account&&source.date===p.retainedDate&&source.amount===p.amount&&source.category===p.oldCategory&&source.driveFileIds?.includes(p.statementFileId),'Retained bank source mismatch');
 }
 if(p.partialReceipt!==undefined){const x=p.partialReceipt;assert(x&&typeof x==='object'&&!Array.isArray(x));assert.deepEqual(Object.keys(x).sort(),['finalMessageId','oldAmount','partialMessageId','receiptId']);assert(Number.isSafeInteger(x.oldAmount)&&x.oldAmount<0&&x.oldAmount>p.amount,'Invalid partial amount');for(const k of ['receiptId','partialMessageId','finalMessageId'] as const)assert(typeof x[k]==='string'&&x[k].trim(),'Missing partial evidence');assert(/^[a-zA-Z0-9]+$/.test(x.partialMessageId)&&/^[a-zA-Z0-9]+$/.test(x.finalMessageId)&&x.partialMessageId!==x.finalMessageId,'Distinct Gmail sources required');assert(p.oldNotes.includes(x.receiptId),'Receipt identity absent from historical notes');assert((r.notes??'').includes('https://mail.google.com/mail/u/0/#all/'+x.finalMessageId),'Final receipt absent from retained notes');assert.equal(r.category,p.oldCategory,'Category mismatch');}
 const old=s.transactions.filter(t=>t.id===p.oldId);if(!old.length){const audit=ledger.historicalDuplicateExpenses?.[p.oldId];assert(audit,'Absent duplicate without audit');eq(audit.candidate,p,'Audit mismatch');return {action:'existing',id:p.oldId,retainedId:p.retainedId};}assert.equal(old.length,1);const t=old[0];assert(!t.transfer_id&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.subtransactions?.length&&!t.reconciled&&!t.schedule&&(!(p.fxDuplicate||p.subscriptionReceiptDuplicate||p.confirmedReceiptDuplicate)||!t.cleared),'Historical record is not eligible');for(const [k,v] of Object.entries({account:p.account,amount:p.fxDuplicate?.oldAmount??p.partialReceipt?.oldAmount??p.subscriptionReceiptDuplicate?.oldAmount??p.confirmedReceiptDuplicate?.oldAmount??p.amount,date:p.oldDate,category:p.oldCategory,payee:p.oldPayee,imported_id:p.oldImportedId,notes:p.oldNotes}))assert.equal(t[k]??null,v??null,'Historical '+k+' mismatch');
 for(const x of Object.values(ledger.records??{}))assert.notEqual(x.transactionId,t.id,'Historical record belongs to ledger');for(const x of Object.values(ledger.cashflows??{}))assert(![x.id,x.counterpartId].includes(t.id),'Historical record belongs to ledger');
 return {action:'retire',id:p.oldId,retainedId:p.retainedId};
}
