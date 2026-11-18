import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyCreditLineAccount,createVerifiedCreditLine} from './credit-line-account-operations.ts';
import type {CreditLineCandidate,CreditLineSnapshot,CreditLineLedger} from '../domain/credit-line-account-policy.ts';
import type {CreditLinePorts} from './credit-line-account-operations.ts';
const c:CreditLineCandidate={verifiedCreditLineAccount:true,currency:'CLP',name:'Credit Line',statementFileId:'statement_123',openingDate:'2026-05-01',evidence:'Bank statement identifies account and zero initial utilization.'};
const snapshot=():CreditLineSnapshot=>({accounts:[{id:'old',name:'Old'}],payees:[{id:'p',name:'Old'}],transactions:[{id:'t',account:'old',amount:-10}],balances:{old:-10},categories:[{id:'cat'}],rules:[],schedules:[]});
function fixture(){
 let s=snapshot();const ledger:CreditLineLedger={},events:string[]=[],files:Record<string,unknown>={};
 let writes=0,saves=0,backups=0,connections=0,leases=0;
 const api={sync:async()=>{events.push('sync')},shutdown:async()=>{events.push('shutdown')},createAccount:async(account:{name:string;offbudget:boolean;closed:boolean},amount:number)=>{
  events.push('create');assert.deepEqual(account,{name:c.name,offbudget:false,closed:false});assert.equal(amount,0);writes++;
  s.accounts.push({id:'new',...account});s.payees.push({id:'new-p',name:account.name,transfer_acct:'new'});s.balances.new=0;return 'new';
 }};
 const d:CreditLinePorts={readState:async()=>{events.push('read');return ledger},requireRun:async()=>{events.push('lease');leases++;return ledger},connect:async id=>{assert.equal(typeof id,'string');events.push('connect');connections++;return {api}},snapshot:async()=>{events.push('snapshot');return structuredClone(s)},backup:async()=>{events.push('backup');backups++;return '/synthetic-backup'},json:async(path,value)=>{events.push(path.endsWith('after.json')?'after':'intent');files[path]=structuredClone(value)},save:async()=>{events.push('save');saves++}};
 return {d,ledger,events,files,get s(){return s},set s(value){s=value},counts:()=>({writes,saves,backups,connections,leases})};
}
test('classifier preserves evidence, field/error ordering, dates and case-insensitive collision',()=>{
 assert.deepEqual(classifyCreditLineAccount(c,snapshot(),{}),{action:'create'});
 for(const patch of [{currency:'USD'},{openingDate:'2024-02-29'},{evidence:'x'}])assert.equal(classifyCreditLineAccount({...c,...patch},snapshot(),{}).action,'create');
 for(const patch of [{currency:'EUR'},{name:' '},{statementFileId:'short'},{statementFileId:'invalid.id'},{evidence:''},{openingDate:'2026-02-30'},{openingDate:'2026-5-01'}])assert.throws(()=>classifyCreditLineAccount({...c,...patch},snapshot(),{}),/^Error: Invalid credit line evidence$/);
 assert.throws(()=>classifyCreditLineAccount({...c,verifiedCreditLineAccount:false,other:true},snapshot(),{}),/^Error: Expected verified credit line$/);
 assert.throws(()=>classifyCreditLineAccount({...c,currency:'EUR',other:true},snapshot(),{}),/^Error: Unexpected credit line field$/);
 const s=snapshot();s.accounts.push({id:'collision',name:c.name.toUpperCase(),closed:true});assert.throws(()=>classifyCreditLineAccount(c,s,{}),/^Error: Credit line account name already exists without audit$/);
});
test('native plan shuts down with no writes or audit',async()=>{
 const f=fixture(),before=structuredClone(f.s);assert.deepEqual(await createVerifiedCreditLine(c,false,f.d),{action:'create',candidate:c});
 assert.deepEqual(f.s,before);assert.deepEqual(f.ledger,{});assert.deepEqual(f.files,{});assert.deepEqual(f.counts(),{writes:0,saves:0,backups:0,connections:1,leases:0});assert.deepEqual(f.events,['read','connect','snapshot','shutdown']);
});
test('unsupported budget precedes state, lease, connection and evidence checks',async()=>{
 for(const commit of [false,true]){const f=fixture();await assert.rejects(createVerifiedCreditLine({...c,currency:'EUR',verifiedCreditLineAccount:false},commit,f.d),/Unsupported budget/);assert.deepEqual(f.events,[]);assert.deepEqual(f.ledger,{});assert.equal(f.counts().writes,0)}
});
test('invalid evidence closes connection without backups, mutations or audit',async()=>{
 const f=fixture(),before=structuredClone(f.s);await assert.rejects(createVerifiedCreditLine({...c,evidence:''},true,f.d),/^Error: Invalid credit line evidence$/);assert.deepEqual(f.s,before);assert.deepEqual(f.ledger,{});assert.deepEqual(f.files,{});assert.deepEqual(f.counts(),{writes:0,saves:0,backups:0,connections:1,leases:1});assert.equal(f.events.at(-1),'shutdown');
});
test('create backs up, revalidates lease, creates zero opening, reopens and only then audits',async()=>{
 const f=fixture();assert.deepEqual(await createVerifiedCreditLine(c,true,f.d),{action:'create',id:'new',verified:true,backup:'/synthetic-backup'});
 assert.deepEqual(f.events,['lease','connect','snapshot','backup','intent','sync','snapshot','lease','create','sync','shutdown','connect','snapshot','after','lease','save','shutdown']);
 assert.deepEqual(f.counts(),{writes:1,saves:1,backups:1,connections:2,leases:3});assert.equal(f.s.transactions.length,1);assert.equal(f.s.balances.new,0);
 const audit=f.ledger.creditLineAccounts![c.statementFileId];assert.deepEqual(audit.candidate,c);assert.equal(audit.id,'new');assert.equal(audit.backup,'/synthetic-backup');assert.equal(typeof audit.verifiedAt,'string');assert.equal(Object.hasOwn(audit,'status'),false);
 assert.deepEqual(f.files['/synthetic-backup/credit-line-account.json'],{candidate:c});assert.deepEqual(f.files['/synthetic-backup/after.json'],f.s);
 assert.deepEqual(await createVerifiedCreditLine(c,true,f.d),{action:'existing',id:'new',verified:true,backup:'/synthetic-backup'});assert.equal(f.counts().writes,1);assert.equal(f.counts().saves,1);assert.equal(f.counts().backups,1);
 assert.deepEqual(await createVerifiedCreditLine(c,false,f.d),{action:'existing',id:'new',candidate:c});
});
test('audit candidate comparison retains JSON property order and exactly one transfer payee',async()=>{
 const f=fixture();await createVerifiedCreditLine(c,true,f.d);
 const reversed=Object.fromEntries(Object.entries(c).reverse()) as CreditLineCandidate;
 assert.throws(()=>classifyCreditLineAccount(reversed,f.s,f.ledger),/^Error: Credit line audit conflict$/);
 for(const mutate of [(s:CreditLineSnapshot)=>{s.accounts.find(a=>a.id==='new')!.closed=true},(s:CreditLineSnapshot)=>{s.accounts.find(a=>a.id==='new')!.offbudget=true},(s:CreditLineSnapshot)=>{s.payees.push({id:'extra',name:c.name,transfer_acct:'new'})},(s:CreditLineSnapshot)=>{s.payees=s.payees.filter(p=>p.transfer_acct!=='new')}]){const s=structuredClone(f.s);mutate(s);assert.throws(()=>classifyCreditLineAccount(c,s,f.ledger),/^Error: Credit line audit conflict$/)}
});
test('drift, revoked lease and write failure leave no pending audit',async()=>{
 for(const kind of ['drift','lease','write']){
  const f=fixture(),original=f.d.snapshot;let n=0;
  if(kind==='drift')f.d.snapshot=async api=>{const s=await original(api);if(++n===2)s.rules.push({id:'drift'});return s};
  if(kind==='lease'){const requireRun=f.d.requireRun;let leases=0;f.d.requireRun=async()=>{if(++leases===2)throw Error('Lease lost');return requireRun()}}
  if(kind==='write'){const connect=f.d.connect;f.d.connect=async id=>{const {api}=await connect(id);return {api:{...api,createAccount:async()=>{throw Error('Write failed')}}}}}
  await assert.rejects(createVerifiedCreditLine(c,true,f.d),kind==='drift'?/Budget changed before account creation/:kind==='lease'?/Lease lost/:/Write failed/);
  assert.deepEqual(f.ledger,{});assert.equal(f.counts().saves,0);assert.equal(f.counts().writes,0);assert.equal(f.events.at(-1),'shutdown');
 }
});
test('independent readback rejects graph drift, opening transactions and extra payees before audit',async()=>{
 const mutations:Array<(s:CreditLineSnapshot)=>void>=[s=>{s.balances.new=1},s=>{s.transactions.push({id:'opening',account:'new'})},s=>{s.payees.push({id:'extra',name:c.name,transfer_acct:'new'})},s=>{s.transactions[0].amount=-11},s=>{s.categories.push({id:'extra'})},s=>{s.accounts.push({...s.accounts[0]})},s=>{s.balances.old=0}];
 for(const mutate of mutations){const f=fixture(),original=f.d.snapshot;let n=0;f.d.snapshot=async api=>{const s=await original(api);if(++n===3)mutate(s);return s};await assert.rejects(createVerifiedCreditLine(c,true,f.d));assert.deepEqual(f.ledger,{});assert.equal(f.counts().saves,0);assert.equal(f.counts().writes,1);assert.equal(f.events.at(-1),'shutdown');assert.equal(Object.hasOwn(f.files,'/synthetic-backup/after.json'),false)}
});
