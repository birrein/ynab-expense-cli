import assert from 'node:assert/strict';
import {BUDGETS as budgets} from '../../actual-daily-policy.mjs';
const BUDGETS:Record<string,{syncId:string;name:string}>=budgets;
export interface ForeignReferenceTransaction extends Record<string,unknown> {
 id:string;account:string;date:string;amount:number;notes:string;imported_id:string;
 is_parent?:boolean;is_child?:boolean;transfer_id?:string|null;subtransactions?:unknown[];
}
export interface ForeignReferenceRecord extends Record<string,unknown> {
 transactionId:string;currency:string;account:string;date:string;amount:number;
 sourceIds:string[];status:string;verifiedAt:string;
}
export interface ForeignReferenceCandidate extends Record<string,unknown> {
 foreignReferenceRemoval:boolean;currency:string;target:ForeignReferenceTransaction;owner:ForeignReferenceTransaction;
 ownRecord:ForeignReferenceRecord;ownerRecord:ForeignReferenceRecord;foreignId:string;oldText:string;newText:string;evidence:string;
}
export interface ForeignReferenceSnapshot extends Record<string,unknown> {
 accounts:{id:string;closed?:boolean;offbudget?:boolean}[];transactions:ForeignReferenceTransaction[];
}
export interface ForeignReferenceLedger extends Record<string,unknown> {
 records:Record<string,ForeignReferenceRecord>;
 foreignReferenceRepairs?:Record<string,{candidate:ForeignReferenceCandidate;backup:string;verifiedAt:string}>;
}
export interface ForeignReferenceAction {action:'repair'|'existing';id:string;newNotes:string}
const canon=(v:unknown):unknown=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;
export const eq=(a:unknown,b:unknown,m?:string):void=>assert.deepEqual(canon(a),canon(b),m);
const url=(id:string)=>`https://mail.google.com/mail/u/0/#all/${id}`;
export function corrected(p:ForeignReferenceCandidate):ForeignReferenceTransaction{const t=structuredClone(p.target);t.notes=t.notes.replace(p.oldText,p.newText);return t;}
export function classifyForeignReference(p:ForeignReferenceCandidate,s:ForeignReferenceSnapshot,l:ForeignReferenceLedger):ForeignReferenceAction{
 eq(Object.keys(p).sort(),['foreignReferenceRemoval','currency','target','owner','ownRecord','ownerRecord','foreignId','oldText','newText','evidence'].sort());assert.equal(p.foreignReferenceRemoval,true);assert(BUDGETS[p.currency]);assert(/^[a-f0-9]+$/.test(p.foreignId));assert(typeof p.evidence==='string'&&p.evidence.length>=30);assert(typeof p.oldText==='string'&&typeof p.newText==='string'&&!/[\r\n]/.test(p.oldText+p.newText));assert(!/https?:|#|source\s*=|refundOf\s*=/i.test(p.newText));const link=url(p.foreignId);assert.equal(p.oldText.split(link).length,2);assert(!/https?:|#|source\s*=|refundOf\s*=/i.test(p.oldText.replace(link,'')));
 const t=p.target,o=p.owner;assert(t?.id&&o?.id&&t.id!==o.id&&t.account&&t.notes&&o.notes&&t.imported_id&&o.imported_id);assert(!t.is_parent&&!t.is_child&&!t.transfer_id&&!t.subtransactions?.length);assert.equal(t.notes.split(p.oldText).length,2);assert.equal(t.notes.split(link).length,2);assert(o.notes.split('\n').includes(link));assert(s.accounts.some(a=>a.id===t.account&&!a.closed&&!a.offbudget));
 const own=p.ownRecord,other=p.ownerRecord;assert(own?.transactionId===t.id&&own.status==='registered'&&own.verifiedAt&&Array.isArray(own.sourceIds));assert(other?.transactionId===o.id&&other.status==='registered'&&other.verifiedAt&&Array.isArray(other.sourceIds)&&other.sourceIds.includes(p.foreignId));for(const [rec,tx] of [[own,t],[other,o]] as const)for(const k of ['account','date','amount'])assert.equal(rec[k],tx[k],'Ledger identity mismatch '+k);assert.equal(own.currency,p.currency);assert.equal(other.currency,p.currency);assert(!own.sourceIds.includes(p.foreignId));assert(own.sourceIds.length>0&&t.imported_id==='gmail:'+own.sourceIds[0]);assert(other.sourceIds.length>0&&o.imported_id==='gmail:'+other.sourceIds[0]);for(const id of own.sourceIds){eq(l.records[id],own,'Target source ownership mismatch');assert(t.notes.split('\n').includes(url(id)))}for(const id of other.sourceIds)eq(l.records[id],other,'Owner source ownership mismatch');
 for(const [id,r] of Object.entries(l.records??{})){if(r.transactionId===t.id)assert(own.sourceIds.includes(id),'Unlisted target source');if(r.transactionId===o.id)assert(other.sourceIds.includes(id),'Unlisted owner source')}
 eq(s.transactions.find(x=>x.id===o.id),o,'Owner mismatch');const found=s.transactions.filter(x=>x.id===t.id);assert.equal(found.length,1);const audit=l.foreignReferenceRepairs?.[t.id];if(audit){eq(audit.candidate,p,'Audit conflict');eq(found[0],corrected(p),'Audited target mismatch');return {action:'existing',id:t.id,newNotes:corrected(p).notes};}eq(found[0],t,'Target mismatch or previous write interrupted');return{action:'repair',id:t.id,newNotes:corrected(p).notes};
}
