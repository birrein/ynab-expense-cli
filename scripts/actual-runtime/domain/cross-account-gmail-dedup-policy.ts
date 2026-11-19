import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {BUDGETS} from '../../actual-daily-policy.mjs';

export interface GmailDedupTransaction extends Record<string, any> {id:string; account:string; date:string; amount:number; payee:string; category:string; notes?:string|null; imported_id?:string|null}
export interface GmailDedupCandidate extends Record<string, any> {crossAccountGmailDedup:true; currency:string; oldTransaction:GmailDedupTransaction; retainedTransaction:GmailDedupTransaction; sourceIds:string[]; oldRecords:Record<string, any>; retainedSourceId:string; retainedRecord:Record<string, any>; statementFileId:string; evidence:string}
export interface GmailDedupSnapshot extends Record<string, any> {accounts:any[]; payees:any[]; categories:any[]; transactions:GmailDedupTransaction[]; balances:Record<string,number>}
export interface GmailDedupLedger extends Record<string, any> {crossAccountGmailDuplicates?:Record<string,any>; records?:Record<string,any>; cashflows?:Record<string,any>; activeRun?:unknown}
export type GmailDedupPlan = {action:'retire';oldId:string;retainedId:string;balanceDelta:number;planHash:string};

export const canon = (v:unknown):unknown => Array.isArray(v)?v.map(canon):v&&typeof v==='object'
  ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;
export const equal = (a:unknown,b:unknown,message?:string):void => assert.deepEqual(canon(a),canon(b),message);
export const gmailDedupPlanHash = (candidate:GmailDedupCandidate,snapshot:GmailDedupSnapshot,ledger:GmailDedupLedger):string => {
  const stable=structuredClone(ledger); delete stable.activeRun;
  return createHash('sha256').update(JSON.stringify(canon({candidate,snapshot,ledger:stable}))).digest('hex');
};
const validDate=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v+'T12:00:00Z'))&&new Date(v+'T12:00:00Z').toISOString().slice(0,10)===v;
const link=(id:string):string=>`https://mail.google.com/mail/u/0/#all/${id}`;
const validId=(id:unknown):id is string=>typeof id==='string'&&/^[a-f0-9]{8,}$/.test(id);
const sameIds=(a:string[],b:string[]):void=>equal([...a].sort(),[...b].sort(),'Source aliases differ');

export const gmailDedupBudgetSyncId=(currency:string):string|undefined=>BUDGETS[currency as keyof typeof BUDGETS]?.syncId;
export const hasPendingGmailDedup=(ledger:GmailDedupLedger):boolean=>Object.values(ledger.crossAccountGmailDuplicates??{}).some(x=>x?.status==='pending');
export function gmailDedupSourceConflict(candidate:unknown,ledger:GmailDedupLedger):boolean {
 const values:string[]=[];const visit=(v:unknown):void=>{if(typeof v==='string')values.push(v);else if(Array.isArray(v))v.forEach(visit);else if(v&&typeof v==='object')Object.values(v).forEach(visit);};visit(candidate);
 return Object.values(ledger.crossAccountGmailDuplicates??{}).some(a=>['pending','complete'].includes(a?.status)&&((a.candidate?.sourceIds??[]).some((id:string)=>values.some(v=>v===id||v===`gmail:${id}`||v.includes(link(id))))||[a.candidate?.oldTransaction?.id,a.candidate?.retainedTransaction?.id].filter(Boolean).some((id:string)=>values.includes(id))));
}
export function classifyCrossAccountGmailDedup(p:GmailDedupCandidate,s:GmailDedupSnapshot,ledger:GmailDedupLedger):GmailDedupPlan {
 equal(Object.keys(p).sort(),['crossAccountGmailDedup','currency','oldTransaction','retainedTransaction','sourceIds','oldRecords','retainedSourceId','retainedRecord','statementFileId','evidence'].sort(),'Unexpected candidate fields');
 assert.equal(p.crossAccountGmailDedup,true);assert.equal(p.currency,'CLP');assert(BUDGETS[p.currency as keyof typeof BUDGETS]);assert(typeof p.evidence==='string'&&p.evidence.trim().length>=40,'Detailed evidence required');assert(typeof p.statementFileId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId),'Statement ID required');
 const old=p.oldTransaction,kept=p.retainedTransaction;assert(old&&kept&&old.id!==kept.id&&old.account!==kept.account,'Distinct expenses and accounts required');assert(Number.isSafeInteger(old.amount)&&old.amount<0&&old.amount%100===0&&old.amount===kept.amount,'Expense amounts differ');assert(old.category&&old.category===kept.category,'Categories differ');assert(validDate(old.date)&&validDate(kept.date)&&Math.abs(Date.parse(old.date)-Date.parse(kept.date))<=7*86400000,'Dates differ');
 for(const t of [old,kept]){assert(s.accounts.some(a=>a.id===t.account&&!a.closed&&!a.offbudget),'Account unavailable');assert(s.payees.some(a=>a.id===t.payee&&!a.transfer_acct),'Payee unavailable');assert(s.categories.some(c=>c.id===t.category),'Category unavailable');assert(!t.is_parent&&!t.is_child&&!t.parent_id&&!t.transfer_id&&!t.schedule&&!t.reconciled&&!t.cleared&&!t.starting_balance_flag&&!t.tombstone&&!t.subtransactions?.length,'Unsupported transaction');const rows=s.transactions.filter(x=>x.id===t.id);assert.equal(rows.length,1,'Transaction unavailable');equal(rows[0],t,'Transaction changed');}
 assert(Array.isArray(p.sourceIds)&&p.sourceIds.length>0&&new Set(p.sourceIds).size===p.sourceIds.length&&p.sourceIds.every(validId),'Invalid Gmail sources');assert(old.imported_id?.startsWith('gmail:')&&p.sourceIds.includes(old.imported_id.slice(6)),'Gmail import mismatch');sameIds(Object.keys(p.oldRecords??{}),p.sourceIds);
 const payee=s.payees.find(x=>x.id===old.payee);for(const id of p.sourceIds){assert(old.notes?.split('\n').includes(link(id)),'Missing Gmail evidence in old notes');const r=ledger.records?.[id];equal(r,p.oldRecords[id],'Gmail record changed');assert(r&&r.transactionId===old.id&&r.currency===p.currency&&r.account===old.account&&r.date===old.date&&r.amount===old.amount&&r.category===old.category&&r.payee===payee.name&&r.status==='registered'&&r.verifiedAt&&r.backup,'Gmail record mismatch');sameIds(r.sourceIds,p.sourceIds);}
 assert(typeof p.retainedSourceId==='string'&&p.retainedSourceId.startsWith('bank:')&&kept.imported_id===p.retainedSourceId,'Bank source mismatch');const r=ledger.cashflows?.[p.retainedSourceId];equal(r,p.retainedRecord,'Bank record changed');assert(r&&r.id===kept.id&&r.type==='expense'&&r.currency===p.currency&&r.account===kept.account&&r.date===kept.date&&r.amount===kept.amount&&r.category===kept.category&&r.verifiedAt&&r.backup&&(!r.status||r.status==='registered'),'Bank record mismatch');assert(Array.isArray(r.driveFileIds)&&r.driveFileIds.includes(p.statementFileId)&&kept.notes?.includes(`https://drive.google.com/file/d/${p.statementFileId}/view`),'Statement linkage missing');assert(Array.isArray(r.sourceIds)&&r.sourceIds.some((id:string)=>p.sourceIds.includes(id)),'Independent shared receipt required');
 for(const t of s.transactions){if([old.id,kept.id].includes(t.id))continue;for(const id of p.sourceIds)assert(t.imported_id!==`gmail:${id}`&&!t.notes?.includes(link(id)),'Source belongs to another transaction');assert(t.imported_id!==p.retainedSourceId,'Bank source repeated');assert(!(t.amount===old.amount&&t.category===old.category&&[old.account,kept.account].includes(t.account)&&validDate(t.date)&&Math.abs(Date.parse(t.date)-Date.parse(old.date))<=7*86400000),'Additional nearby same-amount expense requires review');}
 for(const [id,r2] of Object.entries(ledger.records??{}))if(r2.transactionId===old.id)assert(p.sourceIds.includes(id),'Undeclared Gmail alias');
 return {action:'retire',oldId:old.id,retainedId:kept.id,balanceDelta:-old.amount,planHash:gmailDedupPlanHash(p,s,ledger)};
}
export function verifyCompletedGmailDedup(p:GmailDedupCandidate,s:GmailDedupSnapshot,ledger:GmailDedupLedger,key:string):void {
 const a=ledger.crossAccountGmailDuplicates?.[key];assert(a?.status==='complete'&&a.backup&&a.verifiedAt&&a.planHash===key,'Audit incomplete');equal(a.candidate,p,'Audit candidate mismatch');assert(!s.transactions.some(t=>t.id===p.oldTransaction.id),'Retired expense reappeared');const retained=s.transactions.filter(t=>t.id===p.retainedTransaction.id);assert.equal(retained.length,1);equal(retained[0],p.retainedTransaction,'Retained transaction changed');equal(ledger.cashflows?.[p.retainedSourceId],p.retainedRecord,'Bank ledger changed');
 for(const id of p.sourceIds)equal(ledger.records?.[id],{...p.oldRecords[id],status:'superseded-duplicate',supersededBy:p.retainedTransaction.id,supersededBySource:p.retainedSourceId},'Retired Gmail record changed');
}
