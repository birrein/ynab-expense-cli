import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Exercise the native TypeScript CLI with an isolated in-memory API, never Keychain/Actual.
async function cliCase({mode='plan',dropNotes=false,duplicate=false,existing=false,split=false,reserved=false,paired=false,removeCommit=false,pairedStatus='registered-pending-category',statementStatus=null},check){
 const root=await mkdtemp(join(tmpdir(),'actual-note-creation-'));
 try{
  const candidate={currency:'CLP',account:'acct',date:'2026-11-03',amount:-10000,sourceId:'abc123',sourceIds:['abc123','def456'],payeeName:'Coffee',category:split?null:'food',notes:duplicate?'Coffee #Trip #trip':'Coffee #Trip',evidence:'Authorized trip expense',...(split?{splits:[{amount:-10000,category:'food',notes:'Coffee #café'}]}:{})};
  if((paired||statementStatus)&&mode==='remove')candidate.transactionId='tx';
  const state={activeRun:{id:'run'},records:{},runs:[],dailyThrough:'2026-11-03',backfillThrough:'2026-10-09',...(reserved?{marketplaceSaleTransfers:{other:{status:'pending',candidate:{saleMessageId:'abc123'}}}}:{}),...(paired?{crossAccountStatementRefunds:{'bank:refund':{status:pairedStatus,id:'refund',candidate:{original:{id:'tx'},originalRecord:{sourceIds:['abc123']},merchantMessageId:'fe1234'}}}}:{}),...(statementStatus?{statementCredits:{abc123:{status:statementStatus,id:'tx'}}}:{})};
  await writeFile(join(root,'candidate.json'),JSON.stringify(candidate));await writeFile(join(root,'state.json'),JSON.stringify(state));
  const api=join(root,'api.mjs');
  await writeFile(api,`
   const original=${JSON.stringify(candidate)},existing=${existing},drop=${dropNotes};
   let transactions=existing?[{id:'tx',account:'acct',date:original.date,amount:original.amount,payee:'payee',category:original.category,imported_id:'gmail:abc123',notes:'Original #Trip at end'}]:[];
   export async function init(){return {};}
   export async function downloadBudget(){}
   export async function getAccounts(){return [{id:'acct',closed:false,offbudget:false}];}
   export async function getTransactions(){return transactions;}
   export async function getAccountBalance(){return transactions.reduce((n,t)=>n+t.amount,0);}
   export async function getCategories(){return [{id:'food',hidden:false}];}
   export async function getPayees(){return [{id:'payee',name:'Coffee'}];}
   export async function getRules(){return [];}
   export async function getSchedules(){return [];}
   export async function exportBudget(){return Buffer.from('synthetic zip');}
   export async function addTransactions(account,items){transactions.push(...items.map(t=>({...t,id:'tx',account,notes:drop?'Lost tag and sources':t.notes})));}
   export async function sync(){}
   export async function shutdown(){}
  `);
  let source=await readFile(new URL('./actual-runtime/daily-operations.ts',import.meta.url),'utf8');
  source=source.replaceAll("'./adapters/daily-state-reader.ts'",JSON.stringify(new URL('./actual-runtime/adapters/daily-state-reader.ts',import.meta.url).href)).replaceAll("'./adapters/santiago-calendar-clock.ts'",JSON.stringify(new URL('./actual-runtime/adapters/santiago-calendar-clock.ts',import.meta.url).href));
  for(const file of ['actual-runtime/domain/daily-policy.ts','actual-runtime/application/daily-snapshot.ts','actual-runtime/application/daily-administrative-operations.ts','actual-runtime/application/daily-removal-operations.ts','actual-runtime/application/daily-installment-schedules.ts','actual-runtime/application/daily-expense-operations.ts','actual-runtime/application/daily-financial-dispatcher.ts','actual-runtime/domain/note-tags.ts','actual-runtime/domain/historical-audit-guards.ts','actual-runtime/domain/statement-fx-expense-policy.ts','actual-runtime/application/statement-fx-expense-operations.ts'])source=source.replaceAll("'./"+file.slice('actual-runtime/'.length)+"'",JSON.stringify(new URL('./'+file,import.meta.url).href));
  for(const file of ['actual-runtime/application/marketplace-sale-transfer-operations.ts','actual-runtime/application/cross-account-gmail-dedup-operations.ts','actual-runtime/domain/marketplace-sale-transfer-policy.ts','actual-runtime/domain/cross-account-gmail-dedup-policy.ts','actual-runtime/application/historical-tag-operations.ts','actual-runtime/application/transaction-notes-operations.ts','actual-runtime/domain/retired-uber-source-guards.ts','actual-runtime/domain/statement-credit-policy.ts','actual-runtime/application/statement-credit-operations.ts','actual-runtime/adapters/statement-credit-adapter.ts','actual-runtime/domain/linked-refund-category-policy.ts','actual-runtime/application/linked-refund-category-operations.ts','actual-runtime/adapters/linked-refund-category-adapter.ts','actual-runtime/adapters/transfer-posting-date-adapter.ts','actual-runtime/adapters/transfer-date-adapter.ts','actual-runtime/adapters/historical-income-date-adapter.ts','actual-runtime/adapters/historical-credit-transfer-adapter.ts','actual-runtime/adapters/historical-amount-adapter.ts','actual-runtime/adapters/installment-date-adapter.ts','actual-runtime/adapters/installment-series-date-adapter.ts'])source=source.replaceAll("'./"+file.slice('actual-runtime/'.length)+"'",JSON.stringify(new URL('./'+file,import.meta.url).href));
  source=source.replace(/const apiPath=.*?;/,`const apiPath=${JSON.stringify(api)};`).replace(/const token=execFileSync[^\n]+/,"const token='isolated-test';");
  const cliDir=join(root,'cli');
  const runtimeDir=join(cliDir,'actual-runtime');
  await mkdir(runtimeDir,{recursive:true});
  const entry=(await readFile(new URL('./actual-runtime/actual-daily.ts',import.meta.url),'utf8')).replaceAll("'./application/get-status.ts'",JSON.stringify(new URL('./actual-runtime/application/get-status.ts',import.meta.url).href)).replaceAll("'./adapters/daily-state-reader.ts'",JSON.stringify(new URL('./actual-runtime/adapters/daily-state-reader.ts',import.meta.url).href)).replaceAll("'./adapters/santiago-calendar-clock.ts'",JSON.stringify(new URL('./actual-runtime/adapters/santiago-calendar-clock.ts',import.meta.url).href));
  await writeFile(join(runtimeDir,'package.json'),await readFile(new URL('./actual-runtime/package.json',import.meta.url)));
  await writeFile(join(runtimeDir,'daily-operations.ts'),source);
  await writeFile(join(runtimeDir,'actual-daily.ts'),entry);
  await writeFile(join(runtimeDir,'actual-daily-dispatcher.ts'),await readFile(new URL('./actual-runtime/actual-daily-dispatcher.ts',import.meta.url)));
  const args=['--file',join(root,'candidate.json'),...(mode==='apply'||(mode==='remove'&&removeCommit)?['--commit','--run-id','run']:[])];
  const result=spawnSync(process.execPath,[join(runtimeDir,'actual-daily.ts'),mode,...args],{encoding:'utf8',env:{...process.env,ACTUAL_DAILY_DIR:root}});
  await check(result,JSON.parse(await readFile(join(root,'state.json'),'utf8')),state);
 }finally{await rm(root,{recursive:true,force:true});}
}
test('CLI creation preview includes exact leading tags and provenance without state writes',async()=>cliCase({},(r,state,initial)=>{
 assert.equal(r.status,0,r.stderr);const plan=JSON.parse(r.stdout);
 assert.equal(plan.newNotes,'#Trip\nCoffee\nhttps://mail.google.com/mail/u/0/#all/abc123\nhttps://mail.google.com/mail/u/0/#all/def456');assert.deepEqual(state,initial);
}));
test('CLI creation preview rejects duplicate tags',async()=>cliCase({duplicate:true},(r,state,initial)=>{
 assert.equal(r.status,1);assert.match(r.stderr,/Duplicate tag/);assert.deepEqual(state,initial);
}));
test('CLI creation independently rejects missing formatted notes and secondary provenance',async()=>cliCase({mode:'apply',dropNotes:true},(r,state,initial)=>{
 assert.equal(r.status,1);assert.match(r.stderr,/notes/i);assert.deepEqual(state,initial);
}));
test('CLI split creation verifies formatted parent and child notes',async()=>cliCase({mode:'apply',split:true},(r,state)=>{
 assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).verified,true);assert.equal(state.records.abc123.transactionId,'tx');
}));
test('CLI existing-source verification preserves the original note layout',async()=>cliCase({mode:'apply',existing:true},(r,state)=>{
 assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).action,'existing');assert.equal(state.records.abc123.transactionId,'tx');
}));

test('CLI blocks a marketplace-reserved Gmail source before ordinary preview or write',async()=>{for(const mode of ['plan','apply'])await cliCase({mode,reserved:true},(r,state,initial)=>{assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).action,'review');assert.deepEqual(state,initial);});});

test('CLI removal cannot delete a purchase in a pending linked refund pair',async()=>{for(const commit of [false,true])await cliCase({mode:'remove',paired:true,removeCommit:commit},(r,state,initial)=>{assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).action,'review');assert.deepEqual(state,initial)});});

test('CLI apply does not overwrite a purchase ledger owned by a pending refund pair',async()=>cliCase({mode:'apply',paired:true},(r,state,initial)=>{assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).action,'review');assert.deepEqual(state,initial)}));

test('CLI blocks purchase source while linked refund intent is pending',async()=>cliCase({mode:'apply',paired:true,pairedStatus:'pending'},(r,state,initial)=>{assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).action,'review');assert.deepEqual(state,initial)}));

test('CLI protects completed statement credits from unrelated changes and removal',async()=>{
 for(const mode of ['plan','apply','remove'])await cliCase({mode,statementStatus:'complete'},(r,state,initial)=>{
  assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).action,'review');assert.deepEqual(state,initial);
 });
});

test('CLI refuses financial writes while a statement credit is pending',async()=>{
 for(const mode of ['apply','remove'])await cliCase({mode,removeCommit:true,statementStatus:'pending'},(r,state,initial)=>{
  assert.equal(r.status,1);assert.match(r.stderr,/Pending statement credit/);assert.deepEqual(state,initial);
 });
});
