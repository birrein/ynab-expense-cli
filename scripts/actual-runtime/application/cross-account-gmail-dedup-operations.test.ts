import {test} from 'node:test';
import assert from 'node:assert/strict';
import {retireCrossAccountGmailDedup} from './cross-account-gmail-dedup-operations.ts';
import {classifyCrossAccountGmailDedup,type GmailDedupCandidate,type GmailDedupLedger,type GmailDedupSnapshot} from '../domain/cross-account-gmail-dedup-policy.ts';

function fixture(){
 const old={id:'old-id',account:'credit',date:'2026-10-03',amount:-33600000,payee:'old-payee',category:'rent',notes:'payment\nhttps://mail.google.com/mail/u/0/#all/abc12345\nhttps://mail.google.com/mail/u/0/#all/def12345',imported_id:'gmail:abc12345',cleared:false,reconciled:false,is_parent:false,is_child:false,parent_id:null,transfer_id:null,schedule:null,subtransactions:[]};
 const kept={id:'kept-id',account:'checking',date:'2026-10-05',amount:-33600000,payee:'bank-payee',category:'rent',notes:'bank\nhttps://mail.google.com/mail/u/0/#all/def12345\nhttps://drive.google.com/file/d/statement123/view\nsource=bank:check',imported_id:'bank:check',cleared:false,reconciled:false,is_parent:false,is_child:false,parent_id:null,transfer_id:null,schedule:null,subtransactions:[]};
 const record={transactionId:old.id,currency:'CLP',account:old.account,date:old.date,amount:old.amount,payee:'Asset',category:'rent',sourceIds:['abc12345','def12345'],status:'registered',verifiedAt:'2026-11-01T00:00:00Z',backup:'/backup'};
 const cash={id:kept.id,type:'expense',currency:'CLP',account:kept.account,date:kept.date,amount:kept.amount,category:kept.category,sourceIds:['def12345'],driveFileIds:['statement123'],verifiedAt:'2026-11-01T00:00:00Z',backup:'/backup'};
 const p:GmailDedupCandidate={crossAccountGmailDedup:true,currency:'CLP',oldTransaction:old,retainedTransaction:kept,sourceIds:['abc12345','def12345'],oldRecords:{abc12345:record,def12345:record},retainedSourceId:'bank:check',retainedRecord:cash,statementFileId:'statement123',evidence:'Operator checked the statement, bank notice and receipt for the same cheque and rental payment.'};
 const live:GmailDedupSnapshot={accounts:[{id:'credit',closed:false,offbudget:false},{id:'checking',closed:false,offbudget:false}],payees:[{id:'old-payee',name:'Asset'},{id:'bank-payee',name:'Rent'}],categories:[{id:'rent'}],transactions:[structuredClone(old),structuredClone(kept)],balances:{credit:-33600000,checking:-33600000},rules:[],schedules:[],dashboards:[]};
 const ledger:GmailDedupLedger={records:{abc12345:structuredClone(record),def12345:structuredClone(record)},cashflows:{'bank:check':structuredClone(cash)}};
 const events:string[]=[],artifacts:{path:string;value:unknown}[]=[];let writes=0,backups=0,saves=0,reads=0,runs=0,connections=0;const syncId='5c58e53d-be34-4968-b944-f5b3b8b3b874';
 const api={sync:async()=>{events.push('sync')},shutdown:async()=>{events.push('shutdown')},deleteTransaction:async(id:string)=>{events.push('delete:'+id);writes++;live.transactions=live.transactions.filter(t=>t.id!==id);live.balances.credit-=old.amount;}};
 const ports={expectedPlan:null as string|null,budgetSyncId:(_currency:string)=>syncId,connect:async(id:string)=>{events.push('connect:'+id);connections++;return {api}},snapshot:async()=>{events.push('snapshot');return structuredClone(live)},readDashboard:async()=>{events.push('dashboard');return structuredClone(live.dashboards)},readState:async()=>{events.push('read-state');reads++;return structuredClone(ledger)},requireRun:async()=>{events.push('lease');runs++;return structuredClone(ledger)},backup:async(_api:unknown,currency:string,before:GmailDedupSnapshot)=>{events.push('backup');backups++;assert.equal(currency,'CLP');assert.deepEqual(before,live);return '/backup/new'},json:async(path:string,value:unknown)=>{events.push(path.endsWith('/after.json')?'after':'before');artifacts.push({path,value:structuredClone(value)});},save:async(value:GmailDedupLedger)=>{events.push('save:'+Object.values(value.crossAccountGmailDuplicates??{}).at(-1)?.status);saves++;Object.assign(ledger,structuredClone(value));}};
 return {p,live,ledger,events,artifacts,api,ports,counts:()=>({writes,backups,saves,reads,runs,connections})};
}

test('preview is read-only and preserves classifier plan, candidate, dashboard capture and port order',async()=>{
 const x=fixture(),before=structuredClone({live:x.live,ledger:x.ledger});
 const expected=classifyCrossAccountGmailDedup(x.p,x.live,x.ledger);
 assert.deepEqual(await retireCrossAccountGmailDedup(x.p,false,x.ports),{...expected,candidate:x.p});
 assert.deepEqual(x.events,['read-state','connect:5c58e53d-be34-4968-b944-f5b3b8b3b874','snapshot','dashboard','shutdown']);
 assert.deepEqual(x.counts(),{writes:0,backups:0,saves:0,reads:1,runs:0,connections:1});assert.deepEqual(x.artifacts,[]);assert.deepEqual({live:x.live,ledger:x.ledger},before);
});

test('apply preserves lease, exact backup, pending-before-delete, sync, ordered graph readback and completed audit',async()=>{
 const x=fixture(),plan=classifyCrossAccountGmailDedup(x.p,x.live,x.ledger);x.ports.expectedPlan=plan.planHash;
 const result=await retireCrossAccountGmailDedup(x.p,true,x.ports);
 assert.deepEqual(x.events,['lease','connect:5c58e53d-be34-4968-b944-f5b3b8b3b874','snapshot','dashboard','backup','before','sync','snapshot','dashboard','lease','save:pending','delete:old-id','sync','shutdown','connect:5c58e53d-be34-4968-b944-f5b3b8b3b874','snapshot','dashboard','after','lease','save:complete','shutdown']);
 assert.deepEqual(x.counts(),{writes:1,backups:1,saves:2,reads:0,runs:3,connections:2});
 assert.deepEqual(result,{...plan,verified:true,backup:'/backup/new'});
 assert.deepEqual(x.artifacts,[{path:'/backup/new/cross-account-gmail-dedup.json',value:{candidate:x.p,plan}},{path:'/backup/new/after.json',value:{...x.live,dashboards:[]}}]);
 assert.deepEqual(x.live.transactions,[x.p.retainedTransaction]);assert.deepEqual(x.live.balances,{credit:0,checking:-33600000});
 assert.deepEqual(x.ledger.crossAccountGmailDuplicates?.[plan.planHash],{status:'complete',planHash:plan.planHash,candidate:x.p,backup:'/backup/new',verifiedAt:x.ledger.crossAccountGmailDuplicates?.[plan.planHash].verifiedAt});
 for(const id of x.p.sourceIds)assert.deepEqual(x.ledger.records?.[id],{...x.p.oldRecords[id],status:'superseded-duplicate',supersededBy:x.p.retainedTransaction.id,supersededBySource:x.p.retainedSourceId});
 assert.deepEqual(x.ledger.cashflows?.['bank:check'],x.p.retainedRecord);
});

test('completed exact-plan replay verifies readback and performs no backup, save or deletion',async()=>{
 const x=fixture(),plan=classifyCrossAccountGmailDedup(x.p,x.live,x.ledger);x.ports.expectedPlan=plan.planHash;
 await retireCrossAccountGmailDedup(x.p,true,x.ports);const before=structuredClone({live:x.live,ledger:x.ledger,artifacts:x.artifacts});x.events.length=0;
 assert.deepEqual(await retireCrossAccountGmailDedup(x.p,true,x.ports),{action:'existing',verified:true,backup:'/backup/new',planHash:plan.planHash});
 assert.deepEqual(x.events,['lease','connect:5c58e53d-be34-4968-b944-f5b3b8b3b874','snapshot','dashboard','shutdown']);assert.deepEqual({live:x.live,ledger:x.ledger,artifacts:x.artifacts},before);assert.equal(x.counts().writes,1);
});

test('unsupported currency preserves the exact legacy assertion before any port or ledger change',async()=>{
 const x=fixture(),before=structuredClone(x.ledger);x.p.currency='INVALID';
 x.ports.budgetSyncId=(currency:string)=>{x.events.push('budget:'+currency);return 'unused';};
 await assert.rejects(retireCrossAccountGmailDedup(x.p,false,x.ports),{
  name:'AssertionError',message:'The expression evaluated to a falsy value:\n\n  assert(BUDGETS[p.currency])\n',
 });
 assert.deepEqual(x.events,[]);assert.deepEqual(x.ledger,before);
});

test('pending guard, stale plan, backup interruption and rejected readback preserve durable state and counters',async()=>{
 const pending=fixture();pending.ports.expectedPlan='0'.repeat(64);pending.ledger.crossAccountGmailDuplicates={old:{status:'pending'}};
 await assert.rejects(retireCrossAccountGmailDedup(pending.p,true,pending.ports),{message:'Pending Gmail duplicate requires investigation'});
 assert.deepEqual(pending.events,['lease']);assert.deepEqual(pending.counts(),{writes:0,backups:0,saves:0,reads:0,runs:1,connections:0});
 const stale=fixture();stale.ports.expectedPlan='0'.repeat(64);
 await assert.rejects(retireCrossAccountGmailDedup(stale.p,true,stale.ports),/Plan digest changed/);
 assert.equal(stale.counts().backups,0);assert.equal(stale.counts().writes,0);assert.deepEqual(stale.ledger.records,fixture().ledger.records);
 const broken=fixture();broken.ports.expectedPlan=classifyCrossAccountGmailDedup(broken.p,broken.live,broken.ledger).planHash;
 broken.ports.backup=async()=>{throw Error('backup failed')};await assert.rejects(retireCrossAccountGmailDedup(broken.p,true,broken.ports),{message:'backup failed'});
 assert.deepEqual(broken.events.slice(-1),['shutdown']);assert.equal(broken.counts().writes,0);assert.deepEqual(broken.ledger,fixture().ledger);
 const drift=fixture();drift.ports.expectedPlan=classifyCrossAccountGmailDedup(drift.p,drift.live,drift.ledger).planHash;
 drift.api.deleteTransaction=async(id:string)=>{drift.events.push('delete:'+id);drift.counts().writes;drift.live.transactions=[];};
 await assert.rejects(retireCrossAccountGmailDedup(drift.p,true,drift.ports),/Other budget state or balances changed/);
 assert.equal(drift.ledger.crossAccountGmailDuplicates?.[drift.ports.expectedPlan]?.status,'pending');assert.deepEqual(drift.ledger.records,fixture().ledger.records);
});
