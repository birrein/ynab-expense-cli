import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyAccountRename,renameAccount} from './account-rename-operations.ts';
import type {AccountRenameCandidate,AccountRenameSnapshot,AccountRenameLedger,AccountRenamePorts} from './account-rename-operations.ts';

const c:AccountRenameCandidate={accountRename:true,currency:'CLP',account:'a',oldName:'Old',newName:'New',evidence:'Same card contract'};
const snap=():AccountRenameSnapshot=>({accounts:[{id:'a',name:'Old',closed:false,offbudget:false},{id:'b',name:'Other',closed:false,offbudget:false}],payees:[{id:'p',name:'Old',transfer_acct:'a'},{id:'q',name:'Other',transfer_acct:'b'}],transactions:[{id:'t',account:'a',amount:-20}],categories:[{id:'cat'}],rules:[],schedules:[],balances:{a:-20,b:0}});
function fixture(){
 let s=snap();const ledger:AccountRenameLedger={},events:string[]=[],files:Record<string,unknown>={};let writes=0,saves=0,backups=0,connections=0,leases=0;
 const api={sync:async()=>{events.push('sync')},shutdown:async()=>{events.push('shutdown')},updateAccount:async(id:string,fields:{name:string})=>{events.push('rename');writes++;assert.equal(id,'a');assert.deepEqual(fields,{name:'New'});s.accounts[0].name='New';s.payees[0].name='New'}};
 const ports:AccountRenamePorts={budgets:{CLP:{syncId:'budget'},USD:{syncId:'usd'}},readState:async()=>{events.push('read');return ledger},requireRun:async()=>{events.push('lease');leases++;return ledger},connect:async id=>{assert.equal(id,'budget');events.push('connect');connections++;return {api}},snapshot:async()=>{events.push('snapshot');return structuredClone(s)},backup:async()=>{events.push('backup');backups++;return '/synthetic'},json:async(path,value)=>{events.push(path.endsWith('after.json')?'after':'intent');files[path]=structuredClone(value)},equal:(a,b,m)=>assert.deepEqual(a,b,m),save:async()=>{events.push('save');saves++}};
 return {ports,ledger,events,files,get s(){return s},counts:()=>({writes,saves,backups,connections,leases})};
}
test('account rename classifier validates exact candidate, identity, names and audit replay',()=>{
 assert.deepEqual(classifyAccountRename(c,snap(),{}),{action:'rename',id:'a',oldName:'Old',newName:'New',transactionCount:1,balance:-20,transferPayeeId:'p'});
 for(const patch of [{accountRename:false},{currency:'EUR'},{account:'missing'},{oldName:'wrong'},{newName:'Other'},{evidence:''},{unexpected:true}])assert.throws(()=>classifyAccountRename({...c,...patch} as AccountRenameCandidate,snap(),{}));
 const changed=snap();changed.accounts[0].name='New';assert.throws(()=>classifyAccountRename(c,changed,{}),/matching audit/);
 const audited={accountRenames:{'CLP:a':{candidate:c,backup:'/synthetic'}}};const reversed=Object.fromEntries(Object.entries(c).reverse()) as AccountRenameCandidate;
 assert.throws(()=>classifyAccountRename(reversed,changed,audited),/audit/);
 assert.deepEqual(classifyAccountRename(c,changed,audited),{action:'existing',id:'a'});
 assert.deepEqual(classifyAccountRename(c,snap(),audited),{action:'rename',id:'a',oldName:'Old',newName:'New',transactionCount:1,balance:-20,transferPayeeId:'p'});
});
test('plan is read-only and preserves graph and balances',async()=>{
 const f=fixture(),before=structuredClone(f.s);assert.deepEqual(await renameAccount(c,false,f.ports),{action:'rename',id:'a',oldName:'Old',newName:'New',transactionCount:1,balance:-20,transferPayeeId:'p',candidate:c});
 assert.deepEqual(f.s,before);assert.deepEqual(f.ledger,{});assert.deepEqual(f.counts(),{writes:0,saves:0,backups:0,connections:1,leases:0});assert.deepEqual(f.events,['read','connect','snapshot','shutdown']);
});
test('rename backs up, revalidates, reopens, verifies graph and writes audit last; replay skips validation',async()=>{
 const f=fixture();assert.deepEqual(await renameAccount(c,true,f.ports),{action:'rename',id:'a',oldName:'Old',newName:'New',verified:true,backup:'/synthetic',transferPayeeName:'New'});
 assert.deepEqual(f.events,['lease','connect','snapshot','backup','intent','sync','snapshot','lease','rename','sync','shutdown','connect','snapshot','after','lease','save','shutdown']);assert.deepEqual(f.counts(),{writes:1,saves:1,backups:1,connections:2,leases:3});
 assert.deepEqual(f.files['/synthetic/account-rename.json'],{candidate:c});assert.deepEqual(f.files['/synthetic/after.json'],f.s);assert.equal(f.s.transactions[0].amount,-20);assert.equal(f.s.balances.a,-20);
 const before=f.events.length;assert.deepEqual(await renameAccount(c,true,f.ports),{action:'existing',id:'a',verified:true,backup:'/synthetic'});assert.deepEqual(f.events.slice(before),['lease','connect','snapshot','shutdown']);assert.equal(f.counts().writes,1);
});
test('linked payee may retain its old name; invalid payee and budget leave state untouched',async()=>{
 const f=fixture(),original=f.ports.connect;f.ports.connect=async id=>{const {api}=await original(id);return {api:{...api,updateAccount:async(_accountId,fields)=>{f.events.push('rename');f.s.accounts[0].name=fields.name;}}}};
 assert.deepEqual(await renameAccount(c,true,f.ports),{action:'rename',id:'a',oldName:'Old',newName:'New',verified:true,backup:'/synthetic',transferPayeeName:'Old'});assert.equal(f.s.payees[0].id,'p');
 const invalid=fixture();invalid.s.payees[0].name='Different legacy payee';assert.throws(()=>classifyAccountRename(c,invalid.s,{}),/payee name differs/);
 for(const currency of ['EUR','__proto__']){const before=invalid.events.length;await assert.rejects(renameAccount({...c,currency},false,invalid.ports),/Unsupported budget/);assert.equal(invalid.events.length,before)}
 assert.deepEqual(invalid.ledger,{});assert.equal(invalid.counts().writes,0);
});
// S2/S15 H25: preserved legacy rename contracts, native imports only.
test('rejects a pre-rename linked payee already using the destination name',()=>{
 const s=snap();s.payees[0].name=c.newName;
 assert.throws(()=>classifyAccountRename(c,s,{}),{name:'AssertionError',actual:c.newName,expected:c.oldName,operator:'strictEqual'});
});
test('an audit does not block a still-unrenamed account',()=>{
 const s=snap(),ledger:AccountRenameLedger={accountRenames:{'CLP:a':{candidate:c,backup:'/synthetic'}}};
 assert.deepEqual(classifyAccountRename(c,s,ledger),{action:'rename',id:'a',oldName:'Old',newName:'New',transactionCount:1,balance:-20,transferPayeeId:'p'});
});
test('existing matching audit ignores status and linked-payee name',()=>{
 const s=snap();s.accounts[0].name=c.newName;s.payees[0].name='Arbitrary historical name';
 const ledger:AccountRenameLedger={accountRenames:{'CLP:a':{candidate:c,backup:'/synthetic',status:'pending'}}};
 assert.deepEqual(classifyAccountRename(c,s,ledger),{action:'existing',id:'a'});
});
