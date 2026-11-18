import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, appendFile, readdir, realpath, copyFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createSplitChildNoteAdapter } from './actual-runtime/adapters/split-child-note-adapter.ts';
import { classifySplitChildNote } from './actual-runtime/domain/split-child-note-policy.ts';

// Synthetic SDK substitutes prove composition/ordering ONLY, not SDK persistence.
const root = await mkdtemp(join(await realpath(tmpdir()), 'actual-note-composition-'));
after(() => console.log('Retained owned synthetic fixture: ' + root));
const entry = fileURLToPath(new URL('./actual-runtime/actual-daily.ts', import.meta.url));
const sdkURL = new URL('./actual-runtime/node_modules/@actual-app/api/dist/index.js', import.meta.url).href;
let serial = 0;
async function fixture(linked = false) {
  const dir = join(root, String(++serial)), daily = join(dir, 'daily');
  await mkdir(daily, { recursive:true, mode:0o700 });
  await mkdir(join(dir, 'home'), { mode:0o700 });
  const flags = { cleared:false, reconciled:false, starting_balance_flag:false };
  const child = { id:'c', parent_id:'p', account:'a', date:'2026-01-01', amount:-100, category:'food',
    payee:linked?'to-b':'shop', is_child:true, sort_order:-1, schedule:null, notes:'Old description\nsource=protected\nreference=protected',
    ...flags, ...(linked?{transfer_id:'peer'}:{}) };
  const parent = { id:'p', account:'a', date:child.date, amount:-300, category:null, is_parent:true,
    imported_id:'gmail:mail', notes:'https://mail.google.com/mail/u/0/#all/mail', ...flags,
    subtransactions:[child,{...child,id:'sibling',amount:-200,payee:'shop',transfer_id:null,notes:'untouched'}] };
  const record = { transactionId:'p', currency:'CLP', account:'a', date:parent.date, amount:-300,
    category:null, status:'registered', verifiedAt:'before', sourceIds:['mail'] };
  const candidate = { splitChildNoteAmendment:true, currency:'CLP', oldParent:parent, oldRecord:record,
    childId:'c', oldText:'Old description', newText:'New $& description', evidence:'Synthetic independently approved descriptive amendment.' };
  if (linked) candidate.oldPeer = { id:'peer',account:'b',date:'2026-01-02',amount:100,category:null,
    payee:'to-a',transfer_id:'c',notes:child.notes,schedule:null,cleared:true,imported_id:'independent-peer' };
  const budget = { accounts:[{id:'a',offbudget:false,extra:'retained'},{id:'b',offbudget:true}],
    transactions:[parent,...(candidate.oldPeer?[candidate.oldPeer]:[])],
    payees:[{id:'shop',transfer_acct:null},{id:'to-a',transfer_acct:'a'},{id:'to-b',transfer_acct:'b'}],
    categories:[{id:'food'},{id:'other'}],rules:[],schedules:[],balances:{a:-300,b:linked?100:0},
    months:['2026-01','2026-02'],monthly:{'2026-01':{month:'2026-01',totalBalance:-300},'2026-02':{month:'2026-02',totalBalance:0}} };
  const state = { activeRun:{id:'lease'},records:{mail:record},untouched:{counter:42} };
  const paths = Object.fromEntries(['budget','candidate','faults','sdk','preload','events'].map(n=>[n,join(dir,n+(['sdk','preload'].includes(n)?'.mjs':'.json'))]));
  paths.state = join(daily,'state.json');
  const json = (path,value)=>writeFile(path,JSON.stringify(value),{mode:0o600});
  const load = async name=>JSON.parse(await readFile(paths[name],'utf8'));
  const event = name=>appendFile(paths.events,name+'\n');
  await Promise.all([json(paths.state,state),json(paths.budget,budget),json(paths.candidate,candidate),
    json(paths.faults,{}),writeFile(paths.events,''),writeFile(paths.sdk,sdkSource(dir)),writeFile(paths.preload,preloadSource)]);
  const env = {...process.env};
  for(const key of Object.keys(env))if(/^ACTUAL_|^(SESSION_TOKEN|AUTH_TOKEN|SERVER_URL)$/i.test(key)&&!/GUARD|CONSENT|PERMISSION/i.test(key))delete env[key];
  Object.assign(env,{HOME:join(dir,'home'),USERPROFILE:join(dir,'home'),ACTUAL_DAILY_DIR:daily,ACTUAL_SERVER_URL:'http://fixture.invalid',
    NOTE_CASE:dir,NOTE_SDK_URL:sdkURL,NOTE_STUB_URL:pathToFileURL(paths.sdk).href});
  const cli = (command, options=[])=>{
    const r=spawnSync(process.execPath,['--import',paths.preload,entry,command,'--file',paths.candidate,...options],{encoding:'utf8',timeout:5000,env});
    assert.equal(r.error,undefined);assert.equal(r.signal,null);
    return {status:r.status,stdout:r.stdout,stderr:r.stderr};
  };
  let depth=0, backups=0;
  const lock={async runExclusive(work){assert.equal(depth,0);depth++;try{return await work();}finally{depth--;}}};
  const sdk = await import(pathToFileURL(paths.sdk).href);
  const shared = async api=>({accounts:await api.getAccounts(),transactions:(await Promise.all((await api.getAccounts()).map(a=>api.getTransactions(a.id)))).flat(),
    categories:await api.getCategories(),payees:await api.getPayees(),rules:await api.getRules(),schedules:await api.getSchedules(),
    balances:Object.fromEntries(await Promise.all((await api.getAccounts()).map(async a=>[a.id,await api.getAccountBalance(a.id)])))});
  const d={root:daily,runId:'lease',BUDGETS:{CLP:{syncId:'synthetic'}},lock,snapshot:shared,
    async connect(){await sdk.init({dataDir:dir});await sdk.downloadBudget();return{api:sdk};},
    async requireRun(){assert.equal(depth,1);return load('state');},
    async save(s){await event('save');await json(paths.state,s);},json,
    async backup(api,currency,before){const dest=join(daily,'backups',String(++backups));await mkdir(dest,{recursive:true,mode:0o700});
      await writeFile(join(dest,'budget.zip'),await api.exportBudget(),{mode:0o600});await json(join(dest,'before.json'),before);return dest;},
  };
  const direct = (commit=true)=>{
    const work=()=>createSplitChildNoteAdapter(d).run(candidate,commit,async(shadow,execute)=>{
      assert.equal(depth,1);assert.deepEqual(shadow.sourceIds,candidate.oldRecord.sourceIds);return execute();});
    return commit?lock.runExclusive(work):work();
  };
  const counts=async()=>{const lines=(await readFile(paths.events,'utf8')).trim().split('\n');
    return {writes:lines.filter(x=>x==='write').length,backups:lines.filter(x=>x==='backup').length,saves:lines.filter(x=>x==='save').length};};
  return {dir,daily,paths,candidate,budget,state,json,load,cli,direct,counts,d};
}
function success(result,expected){assert.deepEqual(result,{status:0,stdout:JSON.stringify(expected,null,2)+'\n',stderr:''});}
const note='New $& description\nsource=protected\nreference=protected';
function amendedBudget(f){const b=structuredClone(f.budget);b.transactions[0].subtransactions[0].notes=note;if(f.candidate.oldPeer)b.transactions[1].notes=note;return b;}
function decision(f,action='amend'){return{action,id:'p',childId:'c',newNotes:note,...(f.candidate.oldPeer?{peerId:'peer',newPeerNotes:note}:{})};}
const preloadSource = `
import { registerHooks,syncBuiltinESMExports } from 'node:module';
import cp from 'node:child_process';import fs from 'node:fs';import fsp from 'node:fs/promises';
import net from 'node:net';import tls from 'node:tls';import http from 'node:http';import https from 'node:https';import dns from 'node:dns';
const event=n=>fs.appendFileSync(process.env.NOTE_CASE+'/events.json',n+'\\n');
const deny=()=>{event('DENIED');throw Error('Offline fixture denied process/network');};
for(const key of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])cp[key]=deny;
cp.execFileSync=(path,args)=>{if(path!=='/usr/bin/security'||JSON.stringify(args)!==JSON.stringify(['find-generic-password','-a','actual-server','-s','actual-budget-session-token','-w']))return deny();event('credential-stub');return 'synthetic-token';};
net.connect=net.createConnection=net.Socket.prototype.connect=tls.connect=http.request=http.get=https.request=https.get=dns.lookup=deny;
globalThis.fetch=deny;globalThis.WebSocket=deny;
const rename=fsp.rename;fsp.rename=async(a,b)=>{if(b===process.env.ACTUAL_DAILY_DIR+'/state.json')event('save');return rename(a,b);};
syncBuiltinESMExports();
registerHooks({resolve(s,c,next){return s===process.env.NOTE_SDK_URL?{url:process.env.NOTE_STUB_URL,shortCircuit:true}:next(s,c);}});
`;
function sdkSource(dir){return `
import {readFile,writeFile,appendFile} from 'node:fs/promises';
const root=${JSON.stringify(dir)};
const load=async()=>JSON.parse(await readFile(root+'/budget.json','utf8'));
const save=b=>writeFile(root+'/budget.json',JSON.stringify(b));
const event=n=>appendFile(root+'/events.json',n+'\\n');
const faults=async()=>JSON.parse(await readFile(root+'/faults.json','utf8'));let connections=0;
export async function init(){connections++;await event('init');return {};}
export async function downloadBudget(){await event('download');if((await faults()).readback&&connections>1){const b=await load();b.balances.a++;await save(b);}}
export async function sync(){await event('sync');const f=await faults();if(f.drift){const b=await load();b.balances.a++;await save(b);}if(f.scope){const p=root+'/daily/state.json';const s=JSON.parse(await readFile(p,'utf8'));s.providerRideDedups={external:{status:'pending'}};await writeFile(p,JSON.stringify(s));}}
export async function shutdown(){await event('shutdown');}
export async function getAccounts(){return(await load()).accounts;}
export async function getTransactions(id){return(await load()).transactions.filter(t=>t.account===id);}
export async function getAccountBalance(id){return(await load()).balances[id];}
export async function getCategories(){return(await load()).categories;}
export async function getPayees(){return(await load()).payees;}
export async function getRules(){return(await load()).rules;}
export async function getSchedules(){return(await load()).schedules;}
export async function getBudgetMonths(){return(await load()).months;}
export async function getBudgetMonth(m){return(await faults()).missingMonth?undefined:(await load()).monthly[m];}
export async function exportBudget(){await event('backup');return Buffer.from('504b0506'+'00'.repeat(18),'hex');}
export async function updateTransaction(id,fields){await event('write');const b=await load();const c=b.transactions.flatMap(t=>[t,...(t.subtransactions||[])]).find(t=>t.id===id);Object.assign(c,fields);if(c.transfer_id)b.transactions.find(t=>t.id===c.transfer_id).notes=c.notes;await save(b);}
`;}

test('adapter captures all months, preserves exact paired/unlinked graph and validates replay evidence',async()=>{
  for(const linked of [false,true]){
    const f=await fixture(linked),p=structuredClone(f.candidate);
    const plan=await f.direct(false);assert.deepEqual(plan,{...decision(f),verified:true,backup:plan.backup,candidate:p});
    assert.deepEqual(await f.load('budget'),f.budget);assert.deepEqual(await f.load('state'),f.state);
    assert.deepEqual(await f.counts(),{writes:0,backups:1,saves:0});
    const applied=await f.direct();assert.deepEqual(applied,{...decision(f),verified:true,backup:applied.backup});
    assert.deepEqual(await f.load('budget'),amendedBudget(f));assert.deepEqual(f.candidate,p);
    const before=await f.counts(),state=await f.load('state');
    const later=await f.load('budget');later.balances.b=999;await f.json(f.paths.budget,later);
    assert.deepEqual(await f.direct(),{...decision(f,'existing'),verified:true,backup:applied.backup});
    assert.deepEqual(await f.counts(),before);assert.deepEqual(await f.load('state'),state);assert.deepEqual(await f.load('budget'),later);
    const saved=JSON.parse(await readFile(join(applied.backup,'before.json'),'utf8'));
    assert.deepEqual(saved.months,f.budget.months);assert.deepEqual(saved.monthly,f.budget.monthly);
  }
});

test('backup reuse rejects tampering, wrong approved targets and outside/symlink paths without mutations',async()=>{
  for(const kind of ['zip','before','candidate','manifest','outside','symlink-dir','symlink-file']){
    const f=await fixture(true),applied=await f.direct(),state=await f.load('state');
    if(kind==='zip')await appendFile(join(applied.backup,'budget.zip'),'corruption');
    if(kind==='before'){const b=JSON.parse(await readFile(join(applied.backup,'before.json'),'utf8'));b.transactions[0].amount=-301;await f.json(join(applied.backup,'before.json'),b);}
    if(kind==='candidate'){const p=JSON.parse(await readFile(join(applied.backup,'split-child-note-amendment.json'),'utf8'));p.newNotes='tampered';await f.json(join(applied.backup,'split-child-note-amendment.json'),p);}
    if(kind==='manifest')await f.json(join(applied.backup,'split-child-note-integrity.json'),{});
    if(kind==='outside')state.splitChildNoteAmendments.c.backup=f.dir;
    if(kind==='symlink-dir'){const path=join(f.daily,'backups','link');await symlink(f.dir,path);state.splitChildNoteAmendments.c.backup=path;}
    if(kind==='symlink-file'){
      const dest=join(f.daily,'backups','linked-file');await mkdir(dest,{mode:0o700});
      for(const n of ['before.json','split-child-note-amendment.json','split-child-note-integrity.json'])await copyFile(join(applied.backup,n),join(dest,n));
      await symlink(join(applied.backup,'budget.zip'),join(dest,'budget.zip'));state.splitChildNoteAmendments.c.backup=dest;
    }
    await f.json(f.paths.state,state);const graph=await f.load('budget'),counts=await f.counts();
    await assert.rejects(f.direct());assert.deepEqual(await f.counts(),counts);
    assert.deepEqual(await f.load('state'),state);assert.deepEqual(await f.load('budget'),graph);
  }
});

test('nested source reservations use the original approved identity without changing candidate keys',async()=>{
  const f=await fixture(),p=structuredClone(f.candidate),state={...f.state,uberCashReconstructions:{old:{status:'complete',candidate:{rides:[{sourceId:'mail'}]}}}};
  await f.json(f.paths.state,state);
  assert.deepEqual(await f.direct(false),{action:'review',reason:'Source belongs to Uber Cash reconstruction'});
  assert.deepEqual(f.candidate,p);assert.deepEqual(await f.load('state'),state);
  assert.deepEqual(await f.counts(),{writes:0,backups:0,saves:0});
});
const argsFor=command=>['--run-id','lease',...(command==='apply'?['--commit']:[])];
function snapshotValue(b){return{accounts:b.accounts,transactions:b.transactions,categories:b.categories,payees:b.payees,rules:b.rules,schedules:b.schedules,balances:b.balances,months:b.months,monthly:b.monthly};}
function errorText(fn){try{fn();}catch(e){return e.message+'\n';}assert.fail('Expected oracle rejection');}

// Public CLI integration

for(const linked of [false,true])test(`public CLI ${linked?'paired':'ordinary'} plan/apply/replay uses original candidate and exact artifacts`,async()=>{
  const f=await fixture(linked),p=structuredClone(f.candidate);
  const planned=f.cli('plan',argsFor('plan'));assert.equal(planned.status,0,planned.stderr);
  const plan=JSON.parse(planned.stdout);success(planned,{...decision(f),verified:true,backup:plan.backup,candidate:p});
  assert.deepEqual(await f.load('state'),f.state);assert.deepEqual(await f.load('budget'),f.budget);
  assert.deepEqual(await f.counts(),{writes:0,backups:1,saves:0});
  const applied=f.cli('apply',argsFor('apply'));assert.equal(applied.status,0,applied.stderr);
  const result=JSON.parse(applied.stdout);success(applied,{...decision(f),verified:true,backup:result.backup});
  const state=await f.load('state'),audit=state.splitChildNoteAmendments.c;
  assert.deepEqual(state,{...f.state,splitChildNoteAmendments:{c:{candidate:p,backup:result.backup,verifiedAt:audit.verifiedAt}}});
  assert(Number.isFinite(Date.parse(audit.verifiedAt)));assert.deepEqual(await f.load('budget'),amendedBudget(f));
  assert.deepEqual(JSON.parse(await readFile(join(result.backup,'split-child-note-amendment.json'),'utf8')),{candidate:p,...decision(f)});
  const before=JSON.parse(await readFile(join(result.backup,'before.json'),'utf8')),after=JSON.parse(await readFile(join(result.backup,'after.json'),'utf8'));
  assert.deepEqual(before,snapshotValue(f.budget));assert.deepEqual(after,snapshotValue(amendedBudget(f)));
  const later=amendedBudget(f);later.balances.b=999;await f.json(f.paths.budget,later);
  const counts=await f.counts(),files=await readdir(join(f.daily,'backups'));
  success(f.cli('apply',argsFor('apply')),{...decision(f,'existing'),verified:true,backup:result.backup});
  assert.deepEqual(await f.counts(),counts);assert.deepEqual(await readdir(join(f.daily,'backups')),files);
  assert.deepEqual(await f.load('state'),state);assert.deepEqual(await f.load('budget'),later);
  assert.equal((await readFile(f.paths.events,'utf8')).includes('DENIED'),false);
  assert.deepEqual(await f.load('candidate'),p);
});

test('public plan/apply acquire/reuse lock and enforce fresh leases, pending scopes and nested reservations before SDK',async()=>{
  for(const command of ['plan','apply'])for(const kind of ['missing','wrong','lock','pending','pending-mixed','pending-debt','statement-reserved','mixed-reserved','reserved']){
    const f=await fixture(),options=kind==='missing'?(command==='apply'?['--commit']:[]):argsFor(command);
    let expected={status:1,stdout:'',stderr:'--run-id required\n'};
    if(kind==='wrong'){options[1]='other';expected.stderr='Run lease missing or owned by another execution\n';}
    if(kind==='lock'){await mkdir(join(f.daily,'write.lock'));expected.stderr=`EEXIST: file already exists, mkdir '${join(f.daily,'write.lock')}'\n`;}
    if(kind==='pending'){await f.json(f.paths.state,{...f.state,providerRideDedups:{p:{status:'pending'}}});expected.stderr='Pending provider ride retirement requires investigation\n';}
    if(kind==='pending-mixed'){await f.json(f.paths.state,{...f.state,mixedUberCashComponents:{p:{status:'pending'}}});expected.stderr='Pending mixed Uber Cash component requires investigation\n';}
    if(kind==='pending-debt'){await f.json(f.paths.state,{...f.state,crossCurrencyDebtTransfers:{p:{status:'pending'}}});expected.stderr='Pending cross-currency debt transfer requires investigation\n';}
    if(kind==='statement-reserved'){await f.json(f.paths.state,{...f.state,statementCredits:{mail:{status:'complete'}}});
      expected={status:0,stdout:JSON.stringify({action:'review',reason:'Source or transaction belongs to statement credit'},null,2)+'\n',stderr:''};}
    if(kind==='mixed-reserved'){await f.json(f.paths.state,{...f.state,mixedUberCashComponents:{p:{status:'complete',candidate:{cardTransaction:{id:'p'}}}}});
      expected={status:0,stdout:JSON.stringify({action:'review',reason:'Source or transaction belongs to mixed Uber Cash component'},null,2)+'\n',stderr:''};}
    if(kind==='reserved'){await f.json(f.paths.state,{...f.state,uberCashReconstructions:{old:{status:'complete',candidate:{rides:[{sourceId:'mail'}]}}}});
      expected={status:0,stdout:JSON.stringify({action:'review',reason:'Source belongs to Uber Cash reconstruction'},null,2)+'\n',stderr:''};}
    const state=await f.load('state');assert.deepEqual(f.cli(command,options),expected);
    assert.deepEqual(await f.load('state'),state);assert.deepEqual(await f.load('budget'),f.budget);
    assert.deepEqual(await f.counts(),{writes:0,backups:0,saves:0});assert.equal(await readFile(f.paths.events,'utf8'),'');
    assert.deepEqual((await readdir(f.daily)).sort(),kind==='lock'?['state.json','write.lock']:['state.json']);
  }
});

test('public policy/month rejections preserve stored state/budget/counters, with exact diagnostics',async()=>{
  for(const command of ['plan','apply'])for(const kind of ['metadata','normalization','months']){
    const f=await fixture(true),originalBudget=await f.load('budget');let stderr='Incomplete budget month coverage\n';
    if(kind==='months')await f.json(f.paths.faults,{missingMonth:true});
    else{
      if(kind==='metadata')f.candidate.oldText='reference=protected';else f.candidate.oldParent.subtransactions[1].cleared=true;
      await f.json(f.paths.candidate,f.candidate);
      stderr=errorText(()=>classifySplitChildNote(f.candidate,f.budget,f.state,{CLP:{}}));
    }
    assert.deepEqual(f.cli(command,argsFor(command)),{status:1,stdout:'',stderr});
    assert.deepEqual(await f.load('state'),f.state);assert.deepEqual(await f.load('budget'),originalBudget);
    assert.deepEqual(await f.counts(),{writes:0,backups:0,saves:0});
  }
});

test('public normal-sync drift/readback conflicts abort audit without rollback or hidden comparisons',async()=>{
  for(const command of ['plan','apply'])for(const kind of ['drift','readback','scope']){
    const f=await fixture(true);await f.json(f.paths.faults,{[kind]:true});
    const expected=kind==='readback'&&command==='apply'?amendedBudget(f):structuredClone(f.budget);
    const actual=structuredClone(expected);if(kind!=='scope')actual.balances.a++;
    const message=kind==='drift'?'Budget changed before amendment':'Unrelated budget state changed';
    const stderr=kind==='scope'?'Pending provider ride retirement requires investigation\n'
      :errorText(()=>assert.deepEqual(snapshotValue(actual),snapshotValue(expected),message));
    assert.deepEqual(f.cli(command,argsFor(command)),{status:1,stdout:'',stderr});
    assert.deepEqual(await f.load('state'),kind==='scope'?{...f.state,providerRideDedups:{external:{status:'pending'}}}:f.state);
    assert.deepEqual(await f.load('budget'),actual);
    assert.deepEqual(await f.counts(),{writes:kind==='readback'&&command==='apply'?1:0,backups:1,saves:0});
  }
});
