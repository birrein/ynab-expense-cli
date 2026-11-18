import test from 'node:test';
import assert from 'node:assert/strict';
import {settlementReceivable, classifySettlementReceivable, type SettlementApi, type SettlementPorts} from './settlement-receivable-operations.ts';
import type {SettlementCandidate,SettlementLedger,SettlementSnapshot} from '../domain/settlement-receivable-policy.ts';
const c:SettlementCandidate={settlementReceivableOpening:true,currency:'CLP',name:'Liquidación por cobrar Example',date:'2026-05-18',bankDate:'2026-05-18',amount:4292800,sourceId:'checkpoint:settlement:example:20260518',settlementFileId:'settlement12345',bankStatementFileId:'bankstatement12345',confirmationMessageId:'abcdef1234567890',evidence:'The vendor document and bank statement identify the same person, amount and settlement.',reportingEvidence:'The income widget excludes the Starting Balances category and other reports need review.',limitations:'This is only the net receivable checkpoint; historical cost, promotion and other assets remain unresolved.'};
const base=():SettlementSnapshot=>({accounts:[{id:'old',name:'Bank',closed:false,offbudget:false}],payees:[{id:'start',name:'Starting Balance'},{id:'oldpayee',name:'Bank',transfer_acct:'old'}],categories:[{id:'openingcat',name:'Starting Balances',is_income:true,hidden:false}],transactions:[],balances:{old:0},rules:[],schedules:[]});
function harness(){
  const live=base(),events:string[]=[],artifacts:{path:string;value:unknown}[]=[];
  let ledger:SettlementLedger={},creates=0,connections=0,saves=0;
  const controls:{fail?:string;after?:(s:SettlementSnapshot)=>void;delay?:boolean;reads?:number}={};
  const mark=(e:string)=>{events.push(e);if(controls.fail===e)throw Error(e);};
  const api:SettlementApi={
    sync:async()=>{mark('sync');},shutdown:async()=>{mark('shutdown');},
    createAccount:async(a,amount)=>{
      mark('create');assert.equal(ledger.settlementReceivables?.[c.sourceId].status,'pending');
      assert.deepEqual(a,{name:c.name,offbudget:false,closed:false});assert.equal(amount,c.amount);creates++;
      live.accounts.push({id:'new',...a});live.payees.push({id:'newpayee',name:a.name,transfer_acct:'new'});
      live.transactions.push({id:'opening',account:'new',date:'2026-11-07',amount,payee:'start',category:'openingcat',notes:null,
        starting_balance_flag:true,is_parent:false,is_child:false,transfer_id:null,cleared:true});live.balances.new=amount;return 'new';
    },
    updateTransaction:async(id,patch)=>{mark('update');assert.equal(id,'opening');
      assert.deepEqual(patch,{date:c.date,notes:(classifySettlementReceivable(c,base(),{}) as {notes:string}).notes});
      if(controls.fail!=='timeout')Object.assign(live.transactions[0],patch);},
  };
  const d:SettlementPorts={connect:async id=>{assert.equal(typeof id,'string');mark('connect'+(++connections));return {api};},
    snapshot:async()=>{mark('snapshot');const s=structuredClone(live);if(connections===2)controls.after?.(s);
      if(controls.delay&&connections===1&&s.transactions.length&&(controls.reads=(controls.reads??0)+1)===2)s.transactions[0].date='2026-11-07';return s;},
    readState:async()=>{mark('read');return structuredClone(ledger);},requireRun:async()=>{mark('run');return structuredClone(ledger);},
    save:async l=>{mark('save'+(++saves));ledger=structuredClone(l);},backup:async()=>{mark('backup');return '/backup';},
    json:async(path,value)=>{mark('json:'+path);artifacts.push({path,value:structuredClone(value)});},
  };
  return {live,d,events,artifacts,controls,get:()=>({ledger,creates,connections,saves})};
}
test('preview, create and exact retry preserve payloads, pending-before-write, lifecycle and full readback',async()=>{
  const x=harness(),before=structuredClone({live:x.live,ledger:x.get().ledger});
  const plan=await settlementReceivable(c,false,x.d);assert.equal(plan.action,'create');assert.equal(plan.checkpointOnly,true);
  assert.equal(plan.reporting,'Starting Balances is an income category; exclude it from earned-income reports before applying. This is a partial receivable checkpoint, not historical cost, income or investment return.');
  assert.deepEqual(x.events,['read','connect1','snapshot','shutdown']);assert.deepEqual(x.artifacts,[]);
  assert.deepEqual({live:x.live,ledger:x.get().ledger},before);
  const y=harness();y.controls.delay=true;y.controls.reads=0;
  assert.deepEqual(await settlementReceivable(c,true,y.d),{action:'create',id:'new',openingId:'opening',verified:true,backup:'/backup'});
  assert.deepEqual(y.events,['run','connect1','snapshot','backup','json:/backup/settlement-receivable.json','sync','snapshot','run','save1',
    'create','snapshot','update','snapshot','snapshot','sync','shutdown','connect2','snapshot','json:/backup/after.json','run','save2','shutdown']);
  assert.deepEqual(y.artifacts,[{path:'/backup/settlement-receivable.json',value:{candidate:c}},{path:'/backup/after.json',value:y.live}]);
  const audit=y.get().ledger.settlementReceivables![c.sourceId];assert.equal(new Date(audit.verifiedAt!).toISOString(),audit.verifiedAt);
  assert.deepEqual(audit,{status:'complete',candidate:c,backup:'/backup',id:'new',openingId:'opening',verifiedAt:audit.verifiedAt});
  y.events.length=0;const saved=structuredClone(y.get().ledger);
  assert.deepEqual(await settlementReceivable(c,true,y.d),{action:'existing',id:'new',openingId:'opening',verified:true,backup:'/backup'});
  assert.deepEqual(y.events,['run','connect3','snapshot','shutdown']);assert.deepEqual(y.get().ledger,saved);assert.equal(y.get().creates,1);
});
test('prewrite rejection and interrupted writes fail closed with shutdown and no duplicate account',async()=>{
  for(const failure of ['run','backup','sync','update','connect2']){
    const x=harness();x.controls.fail=failure;
    await assert.rejects(settlementReceivable(c,true,x.d),{message:failure});
    if(failure==='run'){assert.deepEqual(x.events,['run']);assert.deepEqual(x.get(),{ledger:{},creates:0,connections:0,saves:0});continue;}
    assert(x.events.includes('shutdown'));const pending=failure==='update'||failure==='connect2';
    assert.equal(x.get().creates,pending?1:0);assert.equal(x.get().saves,pending?1:0);
    if(pending){x.controls.fail=undefined;const before=structuredClone(x.get());
      await assert.rejects(settlementReceivable(c,true,x.d),e=>e instanceof Error&&e.message.startsWith('Pending investment opening requires investigation'));
      assert.deepEqual(x.get(),{...before,connections:before.connections+1});}
    else assert.deepEqual(x.get().ledger,{});
  }
  const x=harness();await assert.rejects(settlementReceivable({...c,currency:'bad'},true,x.d),{message:'Unsupported currency'});assert.deepEqual(x.events,[]);
  x.d.backup=async()=>{x.live.accounts[0].name='changed';return '/backup';};
  await assert.rejects(settlementReceivable(c,true,x.d),/Budget changed before opening/);assert.equal(x.get().creates,0);assert.deepEqual(x.get().ledger,{});
});
test('the unsettled opening uses exactly fifty 100ms polls then leaves pending audit and shuts down',async()=>{
  const x=harness();x.controls.fail='timeout';const originalSleep=globalThis.setTimeout;let sleeps=0;
  globalThis.setTimeout=((handler:TimerHandler,_timeout?:number,...args:unknown[])=>{sleeps++;if(typeof handler==='function')handler(...args);return 0 as unknown as NodeJS.Timeout;}) as unknown as typeof setTimeout;
  try{await assert.rejects(settlementReceivable(c,true,x.d),{message:'Opening update incomplete; inspect pending audit'});}
  finally{globalThis.setTimeout=originalSleep;}
  assert.equal(sleeps,50);assert.equal(x.get().ledger.settlementReceivables![c.sourceId].status,'pending');
  assert.equal(x.get().creates,1);assert.equal(x.get().saves,1);assert.equal(x.events.at(-1),'shutdown');assert(!x.events.includes('connect2'));
});
test('independent readback rejects financial, simple-opening and graph drift without completing the audit',async()=>{
  const mutations:((s:SettlementSnapshot)=>void)[]=[s=>{s.transactions[0].amount++;},s=>{s.transactions[0].cleared=false;},
    s=>{s.transactions[0].is_parent=true;},s=>{s.transactions[0].transfer_id='peer';},s=>{s.balances.old++;},
    s=>{s.accounts[0].name='changed';},s=>{s.categories[0].hidden=true;},s=>{s.rules.push({id:'unexpected'});},
    s=>{s.schedules.push({id:'unexpected'});},s=>{s.payees[0].name='changed';},s=>{s.payees.push(s.payees[0]);}];
  for(const mutate of mutations){const x=harness();x.controls.after=mutate;await assert.rejects(settlementReceivable(c,true,x.d));
    assert.equal(x.get().ledger.settlementReceivables![c.sourceId].status,'pending');assert.equal(x.get().saves,1);assert.equal(x.events.at(-1),'shutdown');}
  const x=harness();await settlementReceivable(c,true,x.d);x.live.transactions[0].amount++;
  const before=structuredClone(x.get().ledger);await assert.rejects(settlementReceivable(c,true,x.d),{message:'Audited opening differs'});
  assert.deepEqual(x.get().ledger,before);assert.equal(x.get().creates,1);
});
