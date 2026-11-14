import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {spawnSync} from 'node:child_process';
import * as actual from './actual-runtime/node_modules/@actual-app/api/dist/index.js';
import {classifyHeldRefund,eq,hash,heldNotes,verifyHeldRefund,verifyUnrelated} from './actual-marketplace-held-refund.mjs';
import {BUDGETS} from './actual-daily-policy.mjs';
import {reconstructMarketplaceHeldRefund} from './actual-runtime/application/marketplace-held-refund-operations.ts';
import {createMarketplaceHeldRefundAdapter} from './actual-runtime/adapters/marketplace-held-refund-adapter.ts';

const baselineRoot=process.env.MARKETPLACE_HELD_REFUND_BASELINE_ROOT;
const candidateRoot=process.env.MARKETPLACE_HELD_REFUND_CANDIDATE_ROOT;

if(baselineRoot&&candidateRoot){
 test('marketplace held-refund CLI matches the isolated baseline across apply, guards, drift, and partial failures',async t=>{
  const scratch=await mkdtemp(join(tmpdir(),'actual-held-refund-diff-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  const trees={baseline:await prepareCliTree(baselineRoot,join(scratch,'baseline')),candidate:await prepareCliTree(candidateRoot,join(scratch,'candidate'))};
  const scenarios=heldRefundScenarios();
  for(const scenario of scenarios){
   const before=await runHeldRefundScenario(trees.baseline,join(scratch,'baseline',scenario.name),scenario);
   const after=await runHeldRefundScenario(trees.candidate,join(scratch,'candidate',scenario.name),scenario);
   assert.deepEqual(after.results.map(result=>normalize(result,after.dailyRoot)),before.results.map(result=>normalize(result,before.dailyRoot)),`${scenario.name}: CLI status/stdout/stderr`);
   assert.deepEqual(normalize(after.state,after.dailyRoot),normalize(before.state,before.dailyRoot),`${scenario.name}: ledger/audit state`);
   assert.deepEqual(normalize(after.budget,after.dailyRoot),normalize(before.budget,before.dailyRoot),`${scenario.name}: budget/accounts/categories/transactions`);
   assert.deepEqual(normalize(after.dashboard,after.dailyRoot),normalize(before.dashboard,before.dailyRoot),`${scenario.name}: dashboard state`);
   assert.deepEqual(normalize(after.events,after.dailyRoot),normalize(before.events,before.dailyRoot),`${scenario.name}: API writes/order`);
   assert.deepEqual(normalizeBackupArtifacts(after.backups,after.dailyRoot),normalizeBackupArtifacts(before.backups,before.dailyRoot),`${scenario.name}: backups`);
   assert.equal(after.clientDirectories,before.clientDirectories,`${scenario.name}: client cleanup`);
  }
  assert.equal(scenarios.length,13);
 });
}


const policy={classify:classifyHeldRefund,hash,equal:eq,heldNotes,verify:verifyHeldRefund,verifyUnrelated};
const reconstructHeldRefund=(candidate,commit,dependencies)=>reconstructMarketplaceHeldRefund(candidate,commit,
  createMarketplaceHeldRefundAdapter({...dependencies,budgets:BUDGETS,policy}));

test('official Actual API preserves signed sale reversals and reciprocal temporary holds through account closure',async()=>{
 const tmp=await mkdtemp(join(tmpdir(),'actual-hold-refund-'));try{
  const rt=await actual.init({dataDir:tmp});await rt.send('create-budget',{budgetName:'Offline canceled marketplace test',avoidUpload:true});
  const wallet=await actual.createAccount({name:'Synthetic wallet',offbudget:false,closed:false});
  const payee=await actual.createPayee({name:'Synthetic marketplace'}),other=await actual.createPayee({name:'Synthetic other'});
  const group=await actual.createCategoryGroup({name:'Revenue',is_income:true}),income=await actual.createCategory({name:'Sales',group_id:group,is_income:true});
  for(const t of [{date:'2024-11-05',amount:-420000,payee,imported_id:'bank:shipping',notes:'shipping'},{date:'2024-11-09',amount:-700000,payee,imported_id:'bank:mediation',notes:'mediation'},{date:'2024-11-05',amount:-3830100,payee:other,notes:'withdrawal'},{date:'2024-11-09',amount:5000000,payee:other,notes:'deposit'},{date:'2024-11-05',amount:100,payee:other,notes:'interest'}])await actual.addTransactions(wallet,[t],{runTransfers:false,learnCategories:false});
  const snapshot=async()=>{const accounts=await actual.getAccounts(),transactions=[];for(const a of accounts)transactions.push(...await actual.getTransactions(a.id,'1900-01-01','2100-01-01'));const balances={};for(const a of accounts)balances[a.id]=await actual.getAccountBalance(a.id,'2100-01-01');return {accounts,transactions,categories:await actual.getCategories(),payees:await actual.getPayees(),rules:await actual.getRules(),schedules:await actual.getSchedules(),balances}};
  const before=await snapshot(),fees=before.transactions.filter(t=>['bank:shipping','bank:mediation'].includes(t.imported_id));assert.equal(fees.length,2);
  const record=t=>({id:t.id,type:'expense',currency:'CLP',account:wallet,date:t.date,amount:t.amount,category:null,status:'review',verifiedAt:'2026-11-01T00:00:00Z',backup:'/backup',driveFileIds:['report12345']});let ledger={cashflows:Object.fromEntries(fees.map(t=>[t.imported_id,record(t)]))};
  const p={marketplaceHeldRefund:true,currency:'CLP',wallet,holdingName:'Marketplace fondos retenidos historico',incomeCategoryName:'Ajustes de ventas canceladas',incomeGroup:group,payee,reference:'claim12345',reportId:'report12345',claimFileId:'claim123456',statementIds:['statement01','statement02','statement03'],fees:fees.map(t=>({transaction:t,record:record(t)})),sale:{date:'2024-11-05',amount:4250000,sourceId:'bank:sale'},hold:{date:'2024-11-09',releaseDate:'2024-11-11',amount:3830000,sourceId:'bank:hold',releaseSourceId:'bank:release'},settlements:[{date:'2024-11-11',amount:-470000,sourceId:'bank:settle1'},{date:'2024-11-11',amount:750000,sourceId:'bank:settle2'},{date:'2024-11-11',amount:-750000,sourceId:'bank:settle3'},{date:'2024-11-11',amount:-3780000,sourceId:'bank:settle4'}],checks:[{date:'2024-11-05',balance:0},{date:'2024-11-10',balance:470000},{date:'2024-11-11',balance:50000}],evidence:'Provider claim and reports independently checked against the account statements.',reportingEvidence:'Income and reversals use the same category and reports require signed aggregation.'};
  const api={...actual,sync:async()=>{},shutdown:async()=>{}};const d={connect:async()=>({api,rt}),readDashboard:async()=> (await actual.runQuery(actual.q('dashboard').select('*'))).data,updateWidget:async(runtime,w)=>runtime.send('dashboard-update-widget',w),snapshot,backup:async()=>'/backup',json:async()=>{},requireRun:async()=>ledger,readState:async()=>ledger,save:async x=>{ledger=x}};
  const preview=await reconstructHeldRefund(p,false,d);d.expectedPlan=preview.planHash;const result=await reconstructHeldRefund(p,true,d);assert.equal(result.verified,true);
  const after=await snapshot();assert.equal(after.accounts.find(a=>a.id===result.holdingId).closed,true);assert.equal(after.balances[result.holdingId],0);assert.equal(after.balances[wallet],before.balances[wallet]);
  const economic=after.transactions.filter(t=>[p.sale.sourceId,...p.settlements.map(x=>x.sourceId)].includes(t.imported_id));assert.equal(economic.reduce((n,x)=>n+x.amount,0),0);assert(economic.every(t=>t.category===result.categoryId));const dashboard=await d.readDashboard();const targetWidgets=dashboard.filter(w=>['cash-flow-card','spending-card'].includes(w.type)||(w.type==='summary-card'&&(w.meta?.conditions??[]).some(c=>c.field==='amount'&&['gt','lt'].includes(c.op))));assert(targetWidgets.length>=2,'Offline dashboard needs affected widgets');for(const w of targetWidgets)assert(w.meta.conditions.some(c=>c.field==='category'&&c.op==='isNot'&&c.value===result.categoryId));
  const retry=await reconstructHeldRefund(p,true,d);assert.equal(retry.action,'existing');
 }finally{try{await actual.shutdown()}catch{}await rm(tmp,{recursive:true,force:true})}
});

async function prepareCliTree(sourceRoot,destination){
 await mkdir(destination,{recursive:true});
 await cp(join(sourceRoot,'scripts'),join(destination,'scripts'),{recursive:true,filter:path=>!path.split('/').includes('node_modules')});
 const operationsPath=join(destination,'scripts','actual-daily-operations.mjs');
 const original=await readFile(operationsPath,'utf8');
 let operations=original.replace('const api=await import(apiPath);','const api=await import(process.env.ACTUAL_OFFLINE_API_PATH);');
 operations=operations.replace("const token=execFileSync('/usr/bin/security',['find-generic-password','-a','actual-server','-s','actual-budget-session-token','-w'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();","const token='synthetic-offline-token';");
 assert(operations.includes('const api=await import(process.env.ACTUAL_OFFLINE_API_PATH);'),'offline API stub missing');
 assert(operations.includes("const token='synthetic-offline-token';")&&!operations.includes("execFileSync('/usr/bin/security'"),'offline credential stub missing');
 assert.notEqual(operations,original,'offline CLI stubs must alter isolated copy');
 await writeFile(operationsPath,operations);
 const apiPath=join(destination,'scripts','offline-marketplace-held-refund-api.mjs');
 await writeFile(apiPath,marketplaceOfflineApiSource);
 return {entry:join(destination,'scripts','actual-runtime','actual-daily.ts'),apiPath};
}

function heldRefundScenarios(){
 const fees=[{id:'fee1',account:'wallet',date:'2024-11-05',amount:-420000,payee:'merchant',category:null,imported_id:'bank:shipping',notes:'source=bank:shipping',is_parent:false,is_child:false,parent_id:null,subtransactions:[],transfer_id:null,reconciled:false,schedule:null,tombstone:false},{id:'fee2',account:'wallet',date:'2024-11-09',amount:-700000,payee:'merchant',category:null,imported_id:'bank:mediation',notes:'source=bank:mediation',is_parent:false,is_child:false,parent_id:null,subtransactions:[],transfer_id:null,reconciled:false,schedule:null,tombstone:false}];
 const feeRecord=transaction=>({id:transaction.id,type:'expense',currency:'CLP',account:transaction.account,date:transaction.date,amount:transaction.amount,category:null,status:'review',verifiedAt:'2026-11-01T00:00:00Z',backup:'/backup',driveFileIds:['report12345']});
 const candidate={marketplaceHeldRefund:true,currency:'CLP',wallet:'wallet',holdingName:'Marketplace fondos retenidos - historico',incomeCategoryName:'Ajustes de ventas canceladas',incomeGroup:'income-group',payee:'merchant',reference:'claim12345',reportId:'report12345',claimFileId:'claim123456',statementIds:['statement01','statement02','statement03'],fees:fees.map(transaction=>({transaction,record:feeRecord(transaction)})),sale:{date:'2024-11-05',amount:4250000,sourceId:'bank:sale'},hold:{date:'2024-11-09',releaseDate:'2024-11-11',amount:3830000,sourceId:'bank:hold',releaseSourceId:'bank:release'},settlements:[{date:'2024-11-11',amount:-470000,sourceId:'bank:settle1'},{date:'2024-11-11',amount:750000,sourceId:'bank:settle2'},{date:'2024-11-11',amount:-750000,sourceId:'bank:settle3'},{date:'2024-11-11',amount:-3780000,sourceId:'bank:settle4'}],checks:[{date:'2024-11-05',balance:0},{date:'2024-11-10',balance:470000},{date:'2024-11-11',balance:50000}],evidence:'Provider claim and reports independently checked against the account statements.',reportingEvidence:'Income and reversals use the same category and reports require signed aggregation.'};
 const complete={status:'complete',candidate},pending={status:'pending',candidate};
 return [
  {name:'preview',candidate,calls:[{kind:'plan'}]},
  {name:'apply-retry',candidate,lease:true,calls:[{kind:'plan'},{kind:'apply',planFrom:0},{kind:'apply',planFrom:0}]},
  {name:'hash-rejection',candidate,lease:true,calls:[{kind:'plan'},{kind:'apply',expectedPlan:'changed-hash'}]},
  {name:'candidate-rejection',candidate:{...candidate,incomeCategoryName:'Incorrect category'},calls:[{kind:'plan'}]},
  {name:'prewrite-budget-drift',candidate,lease:true,calls:[{kind:'plan'},{kind:'apply',planFrom:0,mode:'budget-drift'}]},
  {name:'prewrite-dashboard-drift',candidate,lease:true,calls:[{kind:'plan'},{kind:'apply',planFrom:0,mode:'dashboard-drift'}]},
  {name:'readback-drift',candidate,lease:true,calls:[{kind:'plan'},{kind:'apply',planFrom:0,mode:'readback-drift'}]},
  ...['category','widget','account','posting'].map(stage=>({name:`partial-${stage}`,candidate,lease:true,calls:[{kind:'plan'},{kind:'apply',planFrom:0,mode:`fail-${stage}`},{kind:'apply',planFrom:0}]})),
  {name:'pending-wallet-source-guard',candidate:{account:'wallet',sourceId:'bank:unrelated'},audits:{claim12345:pending},calls:[{kind:'plan'}]},
  {name:'complete-source-guard',candidate:{sourceId:'bank:sale'},audits:{claim12345:complete},calls:[{kind:'plan'}]},
 ];
}

async function runHeldRefundScenario(tree,root,scenario){
 const dailyRoot=join(root,'daily');await mkdir(dailyRoot,{recursive:true});
 const fees=[{id:'fee1',account:'wallet',date:'2024-11-05',amount:-420000,payee:'merchant',category:null,imported_id:'bank:shipping',notes:'source=bank:shipping',is_parent:false,is_child:false,parent_id:null,subtransactions:[],transfer_id:null,reconciled:false,schedule:null,tombstone:false},{id:'fee2',account:'wallet',date:'2024-11-09',amount:-700000,payee:'merchant',category:null,imported_id:'bank:mediation',notes:'source=bank:mediation',is_parent:false,is_child:false,parent_id:null,subtransactions:[],transfer_id:null,reconciled:false,schedule:null,tombstone:false}];
 const record=transaction=>({id:transaction.id,type:'expense',currency:'CLP',account:transaction.account,date:transaction.date,amount:transaction.amount,category:null,status:'review',verifiedAt:'2026-11-01T00:00:00Z',backup:'/backup',driveFileIds:['report12345']});
 const statePath=join(dailyRoot,'state.json'),budgetPath=join(root,'budget.json'),dashboardPath=join(root,'dashboard.json'),eventsPath=join(root,'events.json'),candidatePath=join(root,'candidate.json');
 const state={...(scenario.lease?{activeRun:{id:'lease'}}:{}),cashflows:Object.fromEntries(fees.map(transaction=>[transaction.imported_id,record(transaction)])),...(scenario.audits?{marketplaceHeldRefunds:scenario.audits}:{})};
 const budget={accounts:[{id:'wallet',name:'Wallet',closed:false,offbudget:false}],categories:[{id:'income',name:'Income',group_id:'income-group',is_income:true,hidden:false}],payees:[{id:'merchant',name:'Marketplace',transfer_acct:null},{id:'toWallet',name:'Wallet',transfer_acct:'wallet'}],transactions:[...fees,{id:'out',account:'wallet',date:'2024-11-05',amount:-3830100,is_child:false,tombstone:false},{id:'deposit',account:'wallet',date:'2024-11-09',amount:5000000,is_child:false,tombstone:false},{id:'profit',account:'wallet',date:'2024-11-05',amount:100,is_child:false,tombstone:false}],rules:[],schedules:[],balances:{wallet:50000}};
 const dashboard=[{id:'income-widget',type:'summary-card',meta:{name:'Income',conditionsOp:'and',conditions:[{field:'amount',op:'gt',value:0},{field:'transfer',op:'is',value:false}]}},{id:'expense-widget',type:'summary-card',meta:{name:'Expenses',conditionsOp:'and',conditions:[{field:'amount',op:'lt',value:0},{field:'transfer',op:'is',value:false}]}},{id:'spending-widget',type:'spending-card',meta:{conditionsOp:'and',conditions:[]}},{id:'net-widget',type:'net-worth-card',meta:null}];
 await Promise.all([writeFile(statePath,JSON.stringify(state)),writeFile(budgetPath,JSON.stringify(budget)),writeFile(dashboardPath,JSON.stringify(dashboard)),writeFile(eventsPath,'[]'),writeFile(candidatePath,JSON.stringify(scenario.candidate))]);
 const results=[],plans=[];
 for(const call of scenario.calls){
  const args=call.kind==='plan'?['plan','--file',candidatePath]:['apply','--run-id','lease','--commit','--file',candidatePath,'--expected-plan',call.expectedPlan??plans[call.planFrom]??''];
  const result=spawnSync(process.execPath,[tree.entry,...args],{encoding:'utf8',env:{...process.env,ACTUAL_DAILY_DIR:dailyRoot,ACTUAL_OFFLINE_BUDGET:budgetPath,ACTUAL_OFFLINE_DASHBOARD:dashboardPath,ACTUAL_OFFLINE_EVENTS:eventsPath,ACTUAL_OFFLINE_API_PATH:tree.apiPath,ACTUAL_OFFLINE_MODE:call.mode??''}});
  results.push({status:result.status,stdout:result.stdout,stderr:result.stderr});
  if(call.kind==='plan'&&result.status===0){try{plans.push(JSON.parse(result.stdout).planHash)}catch{plans.push(undefined)}}
 }
 return {results,dailyRoot,clientDirectories:(await readdir(dailyRoot)).filter(name=>name.startsWith('client-')).length,state:JSON.parse(await readFile(statePath,'utf8')),budget:JSON.parse(await readFile(budgetPath,'utf8')),dashboard:JSON.parse(await readFile(dashboardPath,'utf8')),events:JSON.parse(await readFile(eventsPath,'utf8')),backups:await readArtifactTree(join(dailyRoot,'backups'))};
}

async function readArtifactTree(root,base=root){
 try{const entries=await readdir(root,{withFileTypes:true}),result={};for(const entry of entries){const path=join(root,entry.name);if(entry.isDirectory())Object.assign(result,await readArtifactTree(path,base));else result[relative(base,path)]=await readFile(path,'utf8')}return result}
 catch(error){if(error.code==='ENOENT')return {};throw error}
}

function normalize(value,dailyRoot){
 if(Array.isArray(value))return value.map(item=>normalize(item,dailyRoot));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,normalize(item,dailyRoot)]));
 if(typeof value!=='string')return value;
 return value.replaceAll(dailyRoot,'<daily>').replace(/\/backups\/[0-9]+-CLP/gu,'/backups/<backup>')
  .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z/gu,'<timestamp>');
}

function normalizeBackupArtifacts(artifacts,dailyRoot){
 return Object.fromEntries(Object.entries(artifacts).map(([path,contents])=>[
  path.replace(/^[0-9]+-CLP(?=\/)/u,'<backup>-CLP'),normalize(contents,dailyRoot),
 ]));
}

test('normalizes only generated backup timestamp prefixes in artifact keys',()=>{
 const first={'1794684375963-CLP/nested/after.json':'backup content','audit/1794684375963-CLP/budget.zip':'unchanged'};
 const second={'1794684375664-CLP/nested/after.json':'backup content','audit/1794684375963-CLP/budget.zip':'unchanged'};
 assert.deepEqual(normalizeBackupArtifacts(first,'/tmp/daily'),normalizeBackupArtifacts(second,'/tmp/daily'));
 assert.notDeepEqual(normalizeBackupArtifacts(first,'/tmp/daily'),normalizeBackupArtifacts({...second,'audit/1794684375664-CLP/budget.zip':'unchanged'},'/tmp/daily'));
 assert.notDeepEqual(normalizeBackupArtifacts(first,'/tmp/daily'),normalizeBackupArtifacts({...second,'<backup>-CLP/other.json':'different'},'/tmp/daily'));
 assert.notDeepEqual(normalizeBackupArtifacts(first,'/tmp/daily'),normalizeBackupArtifacts({'1794684375664-CLP/nested/before-close.json':'backup content','audit/1794684375664-CLP/budget.zip':'unchanged'},'/tmp/daily'));
 assert.notDeepEqual(normalizeBackupArtifacts(first,'/tmp/daily'),normalizeBackupArtifacts({'1794684375664-CLP/nested/after.json':'changed content','audit/1794684375664-CLP/budget.zip':'unchanged'},'/tmp/daily'));
});

const marketplaceOfflineApiSource=`
import {readFile,writeFile} from 'node:fs/promises';
const budget=async()=>JSON.parse(await readFile(process.env.ACTUAL_OFFLINE_BUDGET,'utf8'));
const saveBudget=async value=>writeFile(process.env.ACTUAL_OFFLINE_BUDGET,JSON.stringify(value));
const dashboard=async()=>JSON.parse(await readFile(process.env.ACTUAL_OFFLINE_DASHBOARD,'utf8'));
const saveDashboard=async value=>writeFile(process.env.ACTUAL_OFFLINE_DASHBOARD,JSON.stringify(value));
const event=async name=>{const path=process.env.ACTUAL_OFFLINE_EVENTS,list=JSON.parse(await readFile(path,'utf8'));list.push(name);await writeFile(path,JSON.stringify(list));};
let nextId=0,drifted=false;
export async function init(){return {async send(name,value){if(name!=='dashboard-update-widget')throw Error('unexpected runtime command '+name);await event('widget:'+value.id);if(process.env.ACTUAL_OFFLINE_MODE==='fail-widget')throw Error('offline interrupted widget');const widgets=await dashboard(),index=widgets.findIndex(widget=>widget.id===value.id);widgets[index]=value;await saveDashboard(widgets)}}}
export async function downloadBudget(){}
export async function shutdown(){await event('shutdown')}
export async function sync(){await event('sync');if(process.env.ACTUAL_OFFLINE_MODE==='readback-drift'&&!drifted){const current=await budget(),sale=current.transactions.find(transaction=>transaction.imported_id==='bank:sale');if(sale){sale.amount++;drifted=true;await saveBudget(current)}}}
export async function getAccounts(){return (await budget()).accounts}
export async function getTransactions(account,start,end){return (await budget()).transactions.filter(transaction=>transaction.account===account&&transaction.date>=start&&transaction.date<=end)}
export async function getAccountBalance(account){return (await budget()).balances[account]}
export async function getCategories(){return (await budget()).categories}
export async function getPayees(){return (await budget()).payees}
export async function getRules(){return (await budget()).rules}
export async function getSchedules(){return (await budget()).schedules}
export function q(table){return {table,select(){return this}}}
export async function runQuery(query){if(query.table==='dashboard')return {data:await dashboard()};throw Error('unexpected query '+query.table)}
export async function exportBudget(){await event('backup');if(process.env.ACTUAL_OFFLINE_MODE==='budget-drift'){const current=await budget();current.categories.push({id:'drift'});await saveBudget(current)}if(process.env.ACTUAL_OFFLINE_MODE==='dashboard-drift'){const current=await dashboard();current[0].meta.name='drift';await saveDashboard(current)}return Buffer.from('synthetic-budget')}
export async function createCategory(value){await event('category');if(process.env.ACTUAL_OFFLINE_MODE==='fail-category')throw Error('offline interrupted category');const current=await budget();current.categories.push({id:'cancelled-category',...value,hidden:false});await saveBudget(current);return 'cancelled-category'}
export async function createAccount(value){await event('account');if(process.env.ACTUAL_OFFLINE_MODE==='fail-account')throw Error('offline interrupted account');const current=await budget(),id='held';current.accounts.push({id,name:value.name,offbudget:false,closed:false});current.payees.push({id:'toHeld',name:value.name,transfer_acct:id});current.balances[id]=0;await saveBudget(current);return id}
export async function addTransactions(account,rows,options){const current=await budget();for(const row of rows){if(process.env.ACTUAL_OFFLINE_MODE==='fail-posting')throw Error('offline interrupted posting');await event('post:'+row.imported_id);const id='created-'+(++nextId),transaction={id,account,...row,is_parent:false,is_child:false,parent_id:null,subtransactions:[],transfer_id:null,reconciled:false,schedule:null,tombstone:false,starting_balance_flag:false};if(options.runTransfers){const destination=current.payees.find(payee=>payee.id===row.payee).transfer_acct,toWallet=current.payees.find(payee=>payee.transfer_acct===account);const leg={...transaction,id:'leg-'+nextId,account:destination,amount:-row.amount,payee:toWallet.id,imported_id:null,transfer_id:id};transaction.transfer_id=leg.id;current.transactions.push(leg);current.balances[destination]+=leg.amount}current.transactions.push(transaction);current.balances[account]+=transaction.amount}await saveBudget(current)}
export async function closeAccount(id){await event('close-account');const current=await budget();current.accounts.find(account=>account.id===id).closed=true;await saveBudget(current)}
`;
