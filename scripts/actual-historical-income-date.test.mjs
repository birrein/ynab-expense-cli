import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {correctIncomeDate} from './actual-runtime/adapters/historical-income-date-adapter.ts';
import {classifyIncomeDate} from './actual-runtime/domain/historical-income-date-policy.ts';import {BUDGETS} from './actual-runtime/domain/daily-policy.ts';
import {mkdtempSync,writeFileSync,rmSync,existsSync,readFileSync,readdirSync,mkdirSync,realpathSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {spawnSync} from 'node:child_process';import {fileURLToPath,pathToFileURL} from 'node:url';
const t={id:'income',account:'checking',date:'2024-08-30',amount:919900,payee:'dsac',category:'subscriptions',notes:'Github Copilot',cleared:false,transfer_id:null,imported_id:null};
const c={historicalIncomeStatementDate:true,currency:'CLP',oldTransaction:t,newDate:'2024-09-02',oldStatementId:'old-statement',newStatementId:'new-statement',expectedPayeeName:'DSAC',statementCounterparty:'DSAC CHILE SPA',evidence:'Both statements and the historical payer uniquely identify the same credit and bank posting date.'};
const s={accounts:[{id:'checking'}],payees:[{id:'dsac',name:'DSAC'}],transactions:[t],balances:{checking:919900},categories:[],rules:[],schedules:[]};const clone=x=>structuredClone(x);
function payrollFixture(){const p=clone(c);p.oldTransaction.date='2025-09-12';p.newDate='2025-09-15';p.oldStatementId=p.newStatementId='statement-id';p.payrollStatementEvidence={payslipId:'payslip-doc',month:'2025-09',statementFrom:'2025-08-29',statementTo:'2025-09-30'};const v=clone(s);v.transactions=[clone(p.oldTransaction)];return{p,v}}
test('accepts a uniquely evidenced same-month payroll advance and rejects ambiguity',()=>{
 const {p,v}=payrollFixture();assert.equal(classifyIncomeDate(p,v,{}).action,'correct');
 for(const mutate of [x=>x.payrollStatementEvidence.payslipId=x.oldStatementId,x=>x.payrollStatementEvidence.payslipId='bad',x=>x.payrollStatementEvidence.month='2025-08',x=>x.payrollStatementEvidence.statementFrom='2025-09-13',x=>x.payrollStatementEvidence.statementTo='2025-09-14',x=>x.newStatementId='different-statement',x=>x.newDate='2025-10-01',x=>x.payrollStatementEvidence.extra=true,x=>x.singleStatementEvidence={},x=>x.earlierPostingEvidence=true]){const q=clone(p);mutate(q);assert.throws(()=>classifyIncomeDate(q,v,{}))}
 const v2=clone(v);v2.transactions.push({...p.oldTransaction,id:'other-income',date:'2025-09-01'});assert.throws(()=>classifyIncomeDate(p,v2,{}));
});
test('payroll-evidenced correction is audited and an exact retry does not write',async()=>{
 const {p,v}=payrollFixture(),h=harness(false,v);h.d.expectedPlan=(await correctIncomeDate(p,false,h.d)).planHash;assert((await correctIncomeDate(p,true,h.d)).verified);assert.equal(h.live.transactions[0].date,p.newDate);const n=h.events.length;assert((await correctIncomeDate(p,true,h.d)).verified);assert.equal(h.events.length,n);
});
function harness(fail=false,initial=s){let live=clone(initial),ledger={},events=[];const api={async sync(){},async shutdown(){},async updateTransaction(id,patch){events.push('write');if(fail)throw Error('interrupted');Object.assign(live.transactions.find(x=>x.id===id),patch)}};return{events,get live(){return live},get ledger(){return ledger},d:{async connect(){return{api}},async snapshot(){return clone(live)},async readState(){return clone(ledger)},async requireRun(){return clone(ledger)},async save(x){ledger=clone(x);events.push('audit:'+(ledger.incomeStatementDateCorrections?.income?.status??ledger.expenseStatementDateCorrections?.income?.status))},async backup(){events.push('backup');return '/backup'},async json(){}}}}
test('previews bounded daily balance effects and binds full state',()=>{const p=classifyIncomeDate(c,s,{});assert.equal(p.action,'correct');assert.equal(p.dailyImpact.length,3);assert.equal(p.dailyImpact[0].delta,-919900);const v=clone(s);v.accounts[0].name='new';assert.notEqual(classifyIncomeDate(c,v,{}).planHash,p.planHash)});
test('rejects conflicting evidence, source, date, ownership and nearby income',()=>{for(const mutate of [p=>p.newDate='2024-09-04',p=>p.newDate='2024-08-29',p=>p.oldStatementId=p.newStatementId,p=>p.expectedPayeeName='unknown',p=>p.oldTransaction.amount=-919900,p=>p.oldTransaction.imported_id='x',p=>p.oldTransaction.reconciled=true]){const p=clone(c);mutate(p);assert.throws(()=>classifyIncomeDate(p,s,{}))}let x=clone(s);x.transactions.push({...t,id:'competitor',date:'2024-09-01'});assert.throws(()=>classifyIncomeDate(c,x,{}));assert.throws(()=>classifyIncomeDate(c,s,{cashflows:{x:{id:'income'}}}))});
test('backups, writes one date, verifies all state and retries without write',async()=>{const h=harness(),p=await correctIncomeDate(c,false,h.d);h.d.expectedPlan=p.planHash;assert((await correctIncomeDate(c,true,h.d)).verified);assert.equal(h.live.transactions[0].date,c.newDate);assert.equal(h.live.transactions[0].notes,t.notes);assert.deepEqual(h.live.balances,s.balances);assert(h.events.indexOf('audit:pending')<h.events.indexOf('write'));const n=h.events.length;assert((await correctIncomeDate(c,true,h.d)).verified);assert.equal(h.events.length,n)});
test('rejects stale plan before writing and blocks an interrupted retry',async()=>{let h=harness();h.d.expectedPlan='old';await assert.rejects(correctIncomeDate(c,true,h.d),/Plan digest changed/);assert.deepEqual(h.events,[]);h=harness(true);h.d.expectedPlan=(await correctIncomeDate(c,false,h.d)).planHash;await assert.rejects(correctIncomeDate(c,true,h.d),/interrupted/);assert.equal(h.ledger.incomeStatementDateCorrections.income.status,'pending');await assert.rejects(correctIncomeDate(c,true,h.d),/Pending/)});

function coveringCandidate(){const p=clone(c);p.oldStatementId=p.newStatementId='covering-statement';p.singleStatementEvidence={receiptId:'1937e948816c3e39',receiptDate:'2024-08-30',statementFrom:'2024-08-29',statementTo:'2024-09-30'};return p}
test('accepts one covering statement and independent receipt but rejects insufficient or owned evidence',()=>{
 const p=coveringCandidate();assert.equal(classifyIncomeDate(p,s,{}).action,'correct');
 for(const change of [x=>x.singleStatementEvidence.receiptId='bad',x=>x.singleStatementEvidence.receiptDate='2024-08-31',x=>x.singleStatementEvidence.statementFrom='2024-08-31',x=>x.singleStatementEvidence.statementTo='2024-09-01',x=>x.singleStatementEvidence.statementTo='bad',x=>x.newStatementId='other-statement',x=>x.singleStatementEvidence.extra=true]){const x=coveringCandidate();change(x);assert.throws(()=>classifyIncomeDate(x,s,{}));}
 assert.throws(()=>classifyIncomeDate(p,s,{records:{'1937e948816c3e39':{transactionId:'other'}}}));
 const other=clone(s);other.transactions.push({...t,id:'other',amount:100,notes:'https://mail.google.com/mail/u/0/#all/1937e948816c3e39'});assert.throws(()=>classifyIncomeDate(p,other,{}));
});
test('covering statement mode verifies readback, read-only retry and pending interruption',async()=>{
 const p=coveringCandidate();let h=harness();h.d.expectedPlan=(await correctIncomeDate(p,false,h.d)).planHash;assert((await correctIncomeDate(p,true,h.d)).verified);const count=h.events.length;assert((await correctIncomeDate(p,true,h.d)).verified);assert.equal(h.events.length,count);
 h=harness(true);h.d.expectedPlan=(await correctIncomeDate(p,false,h.d)).planHash;await assert.rejects(correctIncomeDate(p,true,h.d),/interrupted/);assert.equal(h.ledger.incomeStatementDateCorrections.income.status,'pending');await assert.rejects(correctIncomeDate(p,true,h.d),/pending/i);
});

function expenseFixture(){const p=coveringCandidate();delete p.historicalIncomeStatementDate;p.historicalExpenseStatementDate=true;p.oldTransaction.amount=-919900;p.singleStatementEvidence.receiptDate='2024-08-29';const v=clone(s);v.transactions=[clone(p.oldTransaction)];v.balances.checking=-919900;return {p,v}}
test('accepts a unique categorized expense and an earlier receipt with covering statement',()=>{
 const {p,v}=expenseFixture();const plan=classifyIncomeDate(p,v,{});assert.equal(plan.action,'correct');assert.equal(plan.dailyImpact[0].delta,919900);
 for(const change of [x=>x.oldTransaction.amount=100,x=>x.oldTransaction.category=null,x=>x.singleStatementEvidence.receiptDate='2024-08-28',x=>x.singleStatementEvidence.receiptDate='2024-08-31',x=>x.singleStatementEvidence.statementFrom='2024-08-30',x=>x.oldTransaction.transfer_id='other',x=>x.oldTransaction.reconciled=true,x=>delete x.singleStatementEvidence]){const q=clone(p);change(q);assert.throws(()=>classifyIncomeDate(q,v,{}))}
 const competing=clone(v);competing.transactions.push({...p.oldTransaction,id:'competitor',date:'2024-09-01'});assert.throws(()=>classifyIncomeDate(p,competing,{}));
});
test('expense correction independently verifies and leaves a blocking pending audit on failure',async()=>{
 const {p,v}=expenseFixture();let h=harness(false,v);h.d.expectedPlan=(await correctIncomeDate(p,false,h.d)).planHash;assert((await correctIncomeDate(p,true,h.d)).verified);assert.equal(h.live.transactions[0].date,p.newDate);assert.equal(h.live.transactions[0].category,p.oldTransaction.category);assert.equal(h.ledger.expenseStatementDateCorrections.income.status,'complete');const count=h.events.length;assert((await correctIncomeDate(p,true,h.d)).verified);assert.equal(h.events.length,count);
 h=harness(true,v);h.d.expectedPlan=(await correctIncomeDate(p,false,h.d)).planHash;await assert.rejects(correctIncomeDate(p,true,h.d),/interrupted/);assert.equal(h.ledger.expenseStatementDateCorrections.income.status,'pending');await assert.rejects(correctIncomeDate(p,true,h.d),/pending/i);
});
test('a pending expense correction blocks an unrelated CLI write before connecting',()=>{
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'actual-pending-expense-')),root=join(dir,'daily'),probes=join(dir,'probes');mkdirSync(root);mkdirSync(probes);try{
  const statePath=join(root,'state.json'),stateBytes=JSON.stringify({activeRun:{id:'test-run'},expenseStatementDateCorrections:{example:{status:'pending'}}});
  writeFileSync(statePath,stateBytes);
  const candidate=join(root,'candidate.json');writeFileSync(candidate,'{}');
  const preload=join(dir,'preload.mjs'),apiCounter=join(probes,'api-import'),credentialCounter=join(probes,'credential-lookup');
  writeFileSync(preload,`import {createRequire,registerHooks,syncBuiltinESMExports} from 'node:module';\nimport {appendFileSync} from 'node:fs';\nconst childProcess=createRequire(import.meta.url)('node:child_process');\nchildProcess.execFileSync=(...args)=>{appendFileSync(process.env.PROBE_CREDENTIAL_COUNTER,'attempt\\n');throw new Error('credential lookup blocked by test')};\nsyncBuiltinESMExports();\nregisterHooks({resolve(specifier,context,nextResolve){const resolved=nextResolve(specifier,context);if(resolved.url===process.env.PROBE_API_URL){appendFileSync(process.env.PROBE_API_COUNTER,'attempt\\n');return{url:'data:text/javascript,throw new Error("Actual API import blocked by test")',shortCircuit:true}}return resolved}});\n`);
  const apiUrl=new URL('./actual-runtime/node_modules/@actual-app/api/dist/index.js',import.meta.url).href;
  const nodeOptions=[process.env.NODE_OPTIONS,`--import=${pathToFileURL(preload).href}`].filter(Boolean).join(' ');
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./actual-runtime/actual-daily.ts',import.meta.url)),'apply','--file',candidate,'--run-id','test-run','--commit'],{env:{...process.env,ACTUAL_DAILY_DIR:root,PROBE_API_URL:apiUrl,PROBE_API_COUNTER:apiCounter,PROBE_CREDENTIAL_COUNTER:credentialCounter,NODE_OPTIONS:nodeOptions},encoding:'utf8'});
  assert.deepEqual({status:result.status,stdout:result.stdout,stderr:result.stderr},{status:1,stdout:'',stderr:'Pending expense statement date correction requires investigation\n'});
  assert.equal(readFileSync(statePath,'utf8'),stateBytes);
  assert.deepEqual(readdirSync(root).sort(),['candidate.json','state.json']);
  assert.deepEqual(readdirSync(probes),[]);
  assert.equal(existsSync(join(root,'write.lock')),false);assert.equal(readdirSync(root).some(name=>name.startsWith('client-')),false);assert.equal(existsSync(join(root,'backups')),false);
 }finally{rmSync(dir,{recursive:true,force:true})}
});

function earlierFixture(){const p=coveringCandidate();p.earlierPostingEvidence=true;p.oldTransaction.date='2024-09-12';p.newDate='2024-09-09';p.singleStatementEvidence.receiptDate='2024-09-06';const v=clone(s);v.transactions=[clone(p.oldTransaction)];return {p,v}}
test('previews an earlier income posting and rejects unsafe dates or evidence',()=>{
 const {p,v}=earlierFixture(),plan=classifyIncomeDate(p,v,{});assert.deepEqual(plan.dailyImpact.map(x=>[x.date,x.delta]),[['2024-09-09',919900],['2024-09-10',919900],['2024-09-11',919900]]);
 for(const mutate of [x=>delete x.earlierPostingEvidence,x=>x.earlierPostingEvidence=false,x=>x.newDate='2024-09-07',x=>x.newDate='2024-09-13',x=>x.singleStatementEvidence.receiptDate='2024-09-10',x=>x.singleStatementEvidence.receiptDate='2024-09-04',x=>x.singleStatementEvidence.statementFrom='2024-09-07',x=>x.singleStatementEvidence.statementTo='2024-09-11',x=>delete x.singleStatementEvidence,x=>x.historicalExpenseStatementDate=true]){const q=clone(p);mutate(q);assert.throws(()=>classifyIncomeDate(q,v,{}))}
 const competing=clone(v);competing.transactions.push({...p.oldTransaction,id:'other',date:'2024-09-08'});assert.throws(()=>classifyIncomeDate(p,competing,{}));assert.throws(()=>classifyIncomeDate(p,v,{records:{'1937e948816c3e39':{id:'occupied'}}}));
});
test('earlier income correction preserves fields and independently verifies idempotent readback',async()=>{
 const {p,v}=earlierFixture(),h=harness(false,v);h.d.expectedPlan=(await correctIncomeDate(p,false,h.d)).planHash;assert((await correctIncomeDate(p,true,h.d)).verified);assert.deepEqual(h.live.transactions[0],{...p.oldTransaction,date:p.newDate});assert.deepEqual(h.live.balances,v.balances);const n=h.events.length;assert((await correctIncomeDate(p,true,h.d)).verified);assert.equal(h.events.length,n);
});
test('corrects a manually dated expense only with matching receipt and covering statement',async()=>{
 const {p,v}=expenseFixture();p.oldTransaction.date='2024-08-24';p.newDate='2024-08-30';p.singleStatementEvidence.receiptDate='2024-08-30';p.singleStatementEvidence.statementFrom='2024-08-01';p.historicalDateUnreliable=true;v.transactions=[clone(p.oldTransaction)];const plan=classifyIncomeDate(p,v,{});assert.equal(plan.dailyImpact.length,6);
 for(const f of [x=>delete x.historicalDateUnreliable,x=>x.historicalDateUnreliable=false,x=>x.singleStatementEvidence.receiptDate='2024-08-29',x=>x.newDate='2024-09-01',x=>x.singleStatementEvidence.statementTo='2024-08-29']){const q=clone(p);f(q);assert.throws(()=>classifyIncomeDate(q,v,{}))}
 const competitor=clone(v);competitor.transactions.push({...p.oldTransaction,id:'other',date:'2024-08-22'});assert.throws(()=>classifyIncomeDate(p,competitor,{}));const h=harness(false,v);h.d.expectedPlan=(await correctIncomeDate(p,false,h.d)).planHash;assert((await correctIncomeDate(p,true,h.d)).verified);assert.equal(h.live.transactions[0].date,p.newDate);assert((await correctIncomeDate(p,true,h.d)).verified);
});

test('earlier expense posting requires explicit mode, exact receipt and covering statement and verifies the date-only update',async()=>{
 const {p,v}=expenseFixture();p.earlierExpensePostingEvidence=true;p.oldTransaction.date='2024-09-12';p.newDate='2024-09-09';p.singleStatementEvidence.receiptDate='2024-09-09';p.singleStatementEvidence.statementFrom='2024-09-01';p.singleStatementEvidence.statementTo='2024-09-30';v.transactions=[clone(p.oldTransaction)];
 const plan=classifyIncomeDate(p,v,{});assert.deepEqual(plan.dailyImpact.map(x=>[x.date,x.delta]),[['2024-09-09',-919900],['2024-09-10',-919900],['2024-09-11',-919900]]);
 for(const change of [x=>delete x.earlierExpensePostingEvidence,x=>x.earlierExpensePostingEvidence=false,x=>x.newDate='2024-09-07',x=>x.newDate='2024-09-13',x=>x.singleStatementEvidence.receiptDate='2024-09-08',x=>x.singleStatementEvidence.statementFrom='2024-09-10',x=>x.oldTransaction.category=null,x=>x.oldTransaction.reconciled=true,x=>x.earlierPostingEvidence=true,x=>x.historicalDateUnreliable=true]){const q=clone(p);change(q);assert.throws(()=>classifyIncomeDate(q,v,{}));}
 const competitor=clone(v);competitor.transactions.push({...p.oldTransaction,id:'other',date:'2024-09-10'});assert.throws(()=>classifyIncomeDate(p,competitor,{}));assert.throws(()=>classifyIncomeDate(p,v,{records:{'1937e948816c3e39':{id:'owned'}}}));
 let h=harness(false,v);h.d.expectedPlan=(await correctIncomeDate(p,false,h.d)).planHash;assert((await correctIncomeDate(p,true,h.d)).verified);assert.deepEqual(h.live.transactions[0],{...p.oldTransaction,date:p.newDate});assert.deepEqual(h.live.balances,v.balances);const n=h.events.length;assert((await correctIncomeDate(p,true,h.d)).verified);assert.equal(h.events.length,n);
 h=harness(true,v);h.d.expectedPlan=(await correctIncomeDate(p,false,h.d)).planHash;await assert.rejects(correctIncomeDate(p,true,h.d),/interrupted/);assert.equal(h.ledger.expenseStatementDateCorrections.income.status,'pending');await assert.rejects(correctIncomeDate(p,true,h.d),/pending/i);
});

test('public income policy keeps cross-year daily impact and active-run-only hash omission',()=>{
 const t={id:'txn',account:'a',date:'2024-12-31',amount:12300,payee:'p',category:null};
 const c={historicalIncomeStatementDate:true,currency:'CLP',oldTransaction:t,newDate:'2025-01-02',oldStatementId:'old-statement',newStatementId:'new-statement',expectedPayeeName:'Payer',statementCounterparty:'Bank payer',evidence:'Independent statement evidence uniquely identifies this historical credit and date.'};
 const s={accounts:[{id:'a'}],payees:[{id:'p',name:'Payer'}],transactions:[{...t}],dashboards:[{id:'widget'}]};const l={};
 const canon=v=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
 const before=structuredClone({candidate:c,snapshot:s,ledger:l});
 const plan=classifyIncomeDate(c,s,l);
 assert.deepEqual(plan.dailyImpact,[{account:'a',date:'2024-12-31',delta:-12300},{account:'a',date:'2025-01-01',delta:-12300}]);
 const expectedHash=createHash('sha256').update(JSON.stringify(canon({candidate:c,snapshot:s,ledger:l}))).digest('hex');
 assert.equal(plan.planHash,expectedHash);
 assert.equal(classifyIncomeDate(c,s,{activeRun:{id:'volatile'}}).planHash,plan.planHash);
 assert.notEqual(classifyIncomeDate(c,s,{records:{}}).planHash,plan.planHash);
 assert.notEqual(classifyIncomeDate(c,s,{runs:{id:'stable'}}).planHash,plan.planHash);
 const changedDashboard=structuredClone(s);changedDashboard.dashboards[0].name='changed';
 assert.notEqual(classifyIncomeDate(c,changedDashboard,l).planHash,plan.planHash);
 assert.deepEqual({candidate:c,snapshot:s,ledger:l},before);
});

test('public income policy retains own undefined-mode assertion metadata and raw account errors',()=>{
 const t={id:'txn',account:'a',date:'2024-12-31',amount:12300,payee:'p',category:null};
 const c={historicalIncomeStatementDate:true,currency:'CLP',oldTransaction:t,newDate:'2025-01-02',oldStatementId:'old-statement',newStatementId:'new-statement',expectedPayeeName:'Payer',statementCounterparty:'Bank payer',evidence:'Independent statement evidence uniquely identifies this historical credit and date.',earlierPostingEvidence:undefined};
 const s={accounts:[{id:'a'}],payees:[{id:'p',name:'Payer'}],transactions:[{...t}]};const l={};const before=structuredClone({candidate:c,snapshot:s,ledger:l});
 assert.throws(()=>classifyIncomeDate(c,s,l),{name:'AssertionError',code:'ERR_ASSERTION',message:`Expected values to be strictly equal:${'\n'}+ actual - expected${'\n\n'}+ undefined${'\n'}- true${'\n'}`,actual:undefined,expected:true,operator:'strictEqual',generatedMessage:true});
 assert.deepEqual({candidate:c,snapshot:s,ledger:l},before);delete c.earlierPostingEvidence;s.accounts={};
 const malformedBefore=structuredClone({candidate:c,snapshot:s,ledger:l});
 assert.throws(()=>classifyIncomeDate(c,s,l),{name:'TypeError',message:'s.accounts.some is not a function'});
 assert.deepEqual({candidate:c,snapshot:s,ledger:l},malformedBefore);
});

test('completed receipt audit keeps legacy duplicate-readback omission and cross-audit conflict',()=>{
 const t={id:'txn',account:'a',date:'2024-12-31',amount:12300,payee:'p',category:null};
 const c={historicalIncomeStatementDate:true,currency:'CLP',oldTransaction:t,newDate:'2025-01-02',oldStatementId:'covering-statement',newStatementId:'covering-statement',expectedPayeeName:'Payer',statementCounterparty:'Bank payer',evidence:'Independent statement evidence uniquely identifies this historical credit and date.',singleStatementEvidence:{receiptId:'abcdef0123456789',receiptDate:'2024-12-31',statementFrom:'2024-12-01',statementTo:'2025-01-31'}};
 const corrected={...t,date:c.newDate};const s={accounts:[{id:'a'}],payees:[{id:'p',name:'Payer'}],transactions:[{...corrected},{...corrected}]};
 const l={incomeStatementDateCorrections:{txn:{status:'complete',candidate:structuredClone(c)}}};const before=structuredClone({candidate:c,snapshot:s,ledger:l});
 assert.deepEqual(classifyIncomeDate(c,s,l),{action:'existing'});
 l.expenseStatementDateCorrections={other:{receiptId:c.singleStatementEvidence.receiptId}};
 const conflictBefore=structuredClone({candidate:c,snapshot:s,ledger:l});
 assert.throws(()=>classifyIncomeDate(c,s,l),{name:'AssertionError',code:'ERR_ASSERTION',message:'Receipt already used in another audit',actual:false,expected:true,operator:'==',generatedMessage:false});
 assert.deepEqual({candidate:c,snapshot:s,ledger:l},conflictBefore);
 assert.deepEqual({candidate:c,snapshot:s,ledger:{incomeStatementDateCorrections:before.ledger.incomeStatementDateCorrections}},before);
});

function incomeExecutionDurabilityHarness({lostAck=false,duplicateReadback=false,dashboard=false}={}){
 const root=mkdtempSync(join(realpathSync(tmpdir()),'income-execution-durability-')),ledgerPath=join(root,'ledger.json'),budgetPath=join(root,'budget.json');
 const initialLedger={records:{keep:{amount:20200,nested:{untouched:true}}}},budget=clone(s);budget.transactions.push({id:'unrelated',account:'checking',date:'2024-01-01',amount:3100,notes:'immutable unrelated notes'});
 const events=[],artifacts=[];let expectedPlan='',connects=0,saves=0,dashboardReads=0,retainedLedger,retainedAudit,d;
 const readJSON=path=>JSON.parse(readFileSync(path,'utf8'));
 const writeJSON=(path,value)=>writeFileSync(path,JSON.stringify(value));
 writeJSON(ledgerPath,initialLedger);writeJSON(budgetPath,budget);
 const api={
  async sync(){assert.equal(this,api);events.push('sync')},
  async shutdown(){assert.equal(this,api);events.push('shutdown')},
  async updateTransaction(id,patch){
   assert.equal(this,api);events.push('write');assert.deepEqual(patch,{date:c.newDate});
   assert.equal(readJSON(ledgerPath).incomeStatementDateCorrections?.income?.status,'pending');
   const state=readJSON(budgetPath),transaction=state.transactions.find(item=>item.id===id);assert.ok(transaction);Object.assign(transaction,patch);writeJSON(budgetPath,state);
   if(lostAck)throw Error('date acknowledgement lost');
  },
 };
 const ports={
  connect(syncId){assert.equal(this,d);assert.equal(syncId,BUDGETS.CLP.syncId);events.push('connect');connects++;return{api}},
  snapshot(){assert.equal(this,d);events.push('snapshot');const state=readJSON(budgetPath);if(duplicateReadback&&connects===3)state.transactions[1]=clone(state.transactions[0]);return state},
  readState(){assert.equal(this,d);events.push('readState');return readJSON(ledgerPath)},
  requireRun(){assert.equal(this,d);events.push('requireRun');const state=readJSON(ledgerPath);retainedLedger=state;retainedAudit=state.incomeStatementDateCorrections?.income;return state},
  save(state){assert.equal(this,d);saves++;events.push('save:'+state.incomeStatementDateCorrections?.income?.status);if(state.incomeStatementDateCorrections?.income?.status==='complete'){assert.equal(state,retainedLedger);assert.equal(state.incomeStatementDateCorrections.income,retainedAudit)}writeJSON(ledgerPath,state)},
  backup(_api,currency){assert.equal(this,d);assert.equal(currency,'CLP');events.push('backup');return '/backup'},
  json(path){assert.equal(this,d);events.push('json');artifacts.push(path)},
 };
 Object.defineProperty(ports,'budgets',{get(){assert.fail('unused budget port read')}});
 d=Object.create(ports);
 Object.defineProperty(d,'expectedPlan',{get(){events.push('expectedPlan');return expectedPlan}});
 if(dashboard)Object.defineProperty(d,'readDashboard',{get(){dashboardReads++;events.push('dashboard:get');return async function(api){assert.equal(this,d);assert.equal(api,apiObject);events.push('dashboard:call');return[{id:'unchanged-dashboard'}]}}});
 const apiObject=api;
 function bytes(){return createHash('sha256').update(readFileSync(ledgerPath)).update(readFileSync(budgetPath)).digest('hex')}
 async function preview(){const result=await correctIncomeDate(c,false,d);expectedPlan=result.planHash;events.length=0;dashboardReads=0;return result}
 function dispose(){rmSync(root,{recursive:true,force:true})}
 return{d,events,artifacts,initialLedger,budget,bytes,preview,dispose,get connects(){return connects},get saves(){return saves},get dashboardReads(){return dashboardReads},readLedger(){return readJSON(ledgerPath)},readBudget(){return readJSON(budgetPath)}};
}

test('execution durability: dashboard commit and audited retry retain identity, exact results, and no retry writes',async()=>{
 const h=incomeExecutionDurabilityHarness({dashboard:true});
 try{
  await h.preview();
  assert.deepEqual(await correctIncomeDate(c,true,h.d),{action:'correct',id:'income',verified:true,backup:'/backup'});
  assert.equal(h.dashboardReads,6);assert.equal(h.events.filter(event=>event==='dashboard:call').length,3);assert.equal(h.saves,2);assert.deepEqual(h.readLedger().records,h.initialLedger.records);assert.equal(h.readLedger().incomeStatementDateCorrections.income.status,'complete');
  assert.deepEqual(h.readBudget().transactions[0],{...c.oldTransaction,date:c.newDate});
  const beforeRetry=h.bytes(),readsBeforeRetry=h.dashboardReads;h.events.length=0;
  assert.deepEqual(await correctIncomeDate(c,true,h.d),{action:'existing',verified:true,backup:'/backup'});
  assert.deepEqual(h.events,['requireRun','expectedPlan','connect','snapshot','shutdown']);assert.equal(h.dashboardReads,readsBeforeRetry);assert.equal(h.saves,2);assert.equal(h.bytes(),beforeRetry);
 }finally{h.dispose()}
});

test('execution durability: lost acknowledgement leaves pending audit and refuses retry without more effects',async()=>{
 const h=incomeExecutionDurabilityHarness({lostAck:true});
 try{
  await h.preview();
  await assert.rejects(correctIncomeDate(c,true,h.d),{name:'Error',message:'date acknowledgement lost'});
  assert.equal(h.saves,1);assert.equal(h.readLedger().incomeStatementDateCorrections.income.status,'pending');assert.deepEqual(h.readBudget().transactions[0],{...c.oldTransaction,date:c.newDate});assert.deepEqual(h.artifacts,['/backup/income-statement-date.json']);
  const beforeRetry=h.bytes();h.events.length=0;
  await assert.rejects(correctIncomeDate(c,true,h.d),{name:'AssertionError',code:'ERR_ASSERTION',actual:'pending',expected:'complete',operator:'strictEqual',generatedMessage:false,message:"Pending correction requires investigation\n+ actual - expected\n\n+ 'pending'\n- 'complete'\n"});
  assert.deepEqual(h.events,['requireRun']);assert.equal(h.saves,1);assert.equal(h.bytes(),beforeRetry);
 }finally{h.dispose()}
});

test('execution durability: duplicate readback IDs preserve pending audit and refuse completion',async()=>{
 const h=incomeExecutionDurabilityHarness({duplicateReadback:true});
 try{
  await h.preview();
  await assert.rejects(correctIncomeDate(c,true,h.d),{name:'AssertionError',code:'ERR_ASSERTION',actual:1,expected:2,operator:'strictEqual',generatedMessage:true,message:'Expected values to be strictly equal:\n\n1 !== 2\n'});
  assert.equal(h.connects,3);assert.equal(h.saves,1);assert.equal(h.readLedger().incomeStatementDateCorrections.income.status,'pending');assert.deepEqual(h.artifacts,['/backup/income-statement-date.json']);assert.deepEqual(h.readBudget().transactions[0],{...c.oldTransaction,date:c.newDate});assert.equal(h.events.at(-1),'shutdown');
 }finally{h.dispose()}
});
