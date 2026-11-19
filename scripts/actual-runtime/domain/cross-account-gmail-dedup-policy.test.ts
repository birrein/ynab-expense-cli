import {test} from 'node:test';
import assert from 'node:assert/strict';
import {classifyCrossAccountGmailDedup, gmailDedupSourceConflict, hasPendingGmailDedup} from './cross-account-gmail-dedup-policy.ts';
import type {GmailDedupCandidate, GmailDedupLedger, GmailDedupSnapshot} from './cross-account-gmail-dedup-policy.ts';

const old = {id:'old-id',account:'credit',date:'2026-10-03',amount:-33600000,payee:'old-payee',category:'rent',notes:'payment\nhttps://mail.google.com/mail/u/0/#all/abc12345\nhttps://mail.google.com/mail/u/0/#all/def12345',imported_id:'gmail:abc12345',cleared:false,reconciled:false,is_parent:false,is_child:false,parent_id:null,transfer_id:null,schedule:null,subtransactions:[]};
const kept = {id:'kept-id',account:'checking',date:'2026-10-05',amount:-33600000,payee:'bank-payee',category:'rent',notes:'bank\nhttps://mail.google.com/mail/u/0/#all/def12345\nhttps://drive.google.com/file/d/statement123/view\nsource=bank:check',imported_id:'bank:check',cleared:false,reconciled:false,is_parent:false,is_child:false,parent_id:null,transfer_id:null,schedule:null,subtransactions:[]};
const record = {transactionId:old.id,currency:'CLP',account:old.account,date:old.date,amount:old.amount,payee:'Asset',category:'rent',sourceIds:['abc12345','def12345'],status:'registered',verifiedAt:'2026-11-01T00:00:00Z',backup:'/backup'};
const cash = {id:kept.id,type:'expense',currency:'CLP',account:kept.account,date:kept.date,amount:kept.amount,category:kept.category,sourceIds:['def12345'],driveFileIds:['statement123'],verifiedAt:'2026-11-01T00:00:00Z',backup:'/backup'};
const candidate: GmailDedupCandidate = {crossAccountGmailDedup:true,currency:'CLP',oldTransaction:old,retainedTransaction:kept,sourceIds:['abc12345','def12345'],oldRecords:{abc12345:record,def12345:record},retainedSourceId:'bank:check',retainedRecord:cash,statementFileId:'statement123',evidence:'Operator checked the statement, bank notice and receipt for the same cheque and rental payment.'};
const snapshot = (): GmailDedupSnapshot => ({accounts:[{id:'credit',closed:false,offbudget:false},{id:'checking',closed:false,offbudget:false}],payees:[{id:'old-payee',name:'Asset'},{id:'bank-payee',name:'Rent'}],categories:[{id:'rent'}],transactions:[structuredClone(old),structuredClone(kept)],balances:{credit:-33600000,checking:-33600000},rules:[],schedules:[],dashboards:[]});
const ledger = (): GmailDedupLedger => ({records:{abc12345:structuredClone(record),def12345:structuredClone(record)},cashflows:{'bank:check':structuredClone(cash)}});

test('classifies exact evidence, stable plan digest, graph, and duplicate guards', () => {
 const s=snapshot(), l=ledger(), p=structuredClone(candidate), result=classifyCrossAccountGmailDedup(p,s,l);
 assert.equal(result.action,'retire'); assert.equal(result.oldId,old.id); assert.equal(result.retainedId,kept.id); assert.equal(result.balanceDelta,33600000); assert.match(result.planHash,/^[a-f0-9]{64}$/);
 assert.equal(classifyCrossAccountGmailDedup(p,s,l).planHash,result.planHash);
 const cases:[(p:GmailDedupCandidate,s:GmailDedupSnapshot,l:GmailDedupLedger)=>void,string][]=[
  [(p)=>{p.oldTransaction.account='checking'},'Distinct expenses and accounts required'],[(p)=>{p.oldTransaction.amount=-1},'Expense amounts differ'],[(p)=>{p.oldTransaction.cleared=true},'Unsupported transaction'],[(p)=>{p.retainedTransaction.category='other'},'Categories differ'],[(p)=>{p.sourceIds.pop()},'Source aliases differ'],[(p)=>{p.statementFileId='bad'},'Statement ID required'],[(p)=>{p.retainedRecord.sourceIds=[]},'Bank record changed'],[(p)=>{p.oldTransaction.notes=''},'Transaction changed'],[(p)=>{p.evidence='x'},'Detailed evidence required'],[(p,_s,l)=>{l.records!.extra={...record,transactionId:old.id}},'Undeclared Gmail alias'],[(p,s)=>{s.transactions.push({...old,id:'unrelated-third',imported_id:null,notes:'another payment'})},'Additional nearby same-amount expense requires review'],
 ];
 for(const [mutate,message] of cases){const p=structuredClone(candidate),s=snapshot(),l=ledger();mutate(p,s,l);const before=[structuredClone(p),structuredClone(s),structuredClone(l)];assert.throws(()=>classifyCrossAccountGmailDedup(p,s,l),new RegExp(message));assert.deepEqual([p,s,l],before,message+' must not mutate stored inputs');}
});

test('source reservations and pending status retain legacy traversal and exact state gates',()=>{
 const l=ledger(); l.crossAccountGmailDuplicates={key:{status:'complete',candidate}};
 assert(gmailDedupSourceConflict({sourceIds:['abc12345']},l)); assert(gmailDedupSourceConflict({notes:'https://mail.google.com/mail/u/0/#all/def12345'},l));
 assert(!gmailDedupSourceConflict({sourceIds:['feedbeef']},l)); assert(!hasPendingGmailDedup(l)); l.crossAccountGmailDuplicates.key.status='pending'; assert(hasPendingGmailDedup(l));
 assert(gmailDedupSourceConflict({nested:[{id:'old-id'}]},l)); assert(!gmailDedupSourceConflict({sourceIds:['abc12345']},{crossAccountGmailDuplicates:{key:{status:'ignored',candidate}}}));
});
