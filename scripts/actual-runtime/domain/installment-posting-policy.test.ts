import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyPosting, type PostingCandidate, type PostingSnapshot } from './installment-posting-policy.ts';

const candidate: PostingCandidate={currency:'CLP',account:'acc',scheduleId:'s1',ruleId:'r1',payee:'p1',date:'2026-10-23',amount:-10000,billedAmount:-10000,category:'cat',sourceId:'statement:oct:ref1',statementMessageId:'abc',evidence:'Bank statement line 1'};
const snapshot=(): PostingSnapshot=>({accounts:[{id:'acc',closed:false,offbudget:false}],categories:[{id:'cat',hidden:false}],transactions:[],schedules:[{id:'s1',rule:'r1',account:'acc',payee:'p1',date:'2026-10-23',next_date:'2026-10-23',amount:-10000,completed:false,posts_transaction:false}],rules:[{id:'r1',actions:[{op:'set',field:'category',value:'cat'},{op:'link-schedule',value:'s1'}]}],balances:{acc:100000}});

test('classifies a uniquely verified schedule for creation',()=>assert.deepEqual(classifyPosting(candidate,snapshot()),{action:'create'}));
test('rejects a billed and scheduled amount mismatch',()=>assert.deepEqual(classifyPosting({...candidate,billedAmount:-9900},snapshot()),{action:'review',reason:'Billed amount or source mismatch'}));
test('rejects an unrelated same-amount transaction near the date',()=>{const s=snapshot();s.transactions.push({id:'other',account:'acc',date:'2026-10-23',amount:-10000});assert.deepEqual(classifyPosting(candidate,s),{action:'review',reason:'Possible duplicate in account'})});
test('recovers the same already linked installment',()=>{const s=snapshot();s.transactions.push({id:'t1',account:'acc',payee:'p1',date:'2026-10-23',amount:-10000,category:'cat',schedule:'s1',imported_id:'statement:oct:ref1',notes:'Fuente cartola: https://mail.google.com/mail/u/0/#all/abc\nReferencia: statement:oct:ref1'});assert.deepEqual(classifyPosting(candidate,s),{action:'existing',id:'t1'})});
test('rejects any other linked installment transaction',()=>{const s=snapshot();s.transactions.push({id:'t2',account:'acc',date:'2026-10-23',schedule:'s1',amount:-1});assert.deepEqual(classifyPosting(candidate,s),{action:'review',reason:'Existing transaction conflicts'})});
test('rejects candidates mixed with other operation flags',()=>assert.deepEqual(classifyPosting({...candidate,transactionNotesAmendment:true},snapshot()),{action:'review',reason:'Conflicting operation'}));
test('returns link-only recovery for an unlinked sourced transaction',()=>{const s=snapshot();s.transactions.push({id:'t1',account:'acc',payee:'p1',date:'2026-10-23',amount:-10000,category:'cat',imported_id:'statement:oct:ref1',notes:'Fuente cartola: https://mail.google.com/mail/u/0/#all/abc\nReferencia: statement:oct:ref1'});assert.deepEqual(classifyPosting(candidate,s),{action:'recover-link',id:'t1'})});
