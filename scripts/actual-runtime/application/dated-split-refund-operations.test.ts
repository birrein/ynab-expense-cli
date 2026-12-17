import test from 'node:test';
import assert from 'node:assert/strict';
import {registerDatedSplitRefund, classifyDatedSplitRefund,
  type DatedSplitPorts, type DatedSplitApi, type DatedSplitLedger} from './dated-split-refund-operations.ts';
import type {DatedSplitCandidate, DatedSplitSnapshot} from '../domain/dated-split-refund-policy.ts';

function fixture() {
  const p: DatedSplitCandidate={datedSplitPurchaseRefund:true,currency:'CLP',account:'card',payee:'store',
    purchaseDate:'2025-10-02',refundDate:'2025-10-03',purchaseAmount:-3831500,refundAmount:150300,
    purchaseSources:['1111111111111111','2222222222222222'],refundSources:['3333333333333333'],
    statementId:'statement123',orderId:'order12345',allocations:[{category:'food',net:2904200,refund:118600},
      {category:'care',net:777000,refund:31700}],evidence:'Verified complete receipt, initial charge and next-day refund; global discount allocated proportionally as an accounting estimate.'};
  const live: DatedSplitSnapshot={accounts:[{id:'card'},{id:'other'}],payees:[{id:'store'}],
    categories:[{id:'food'},{id:'care'}],transactions:[{id:'untouched',account:'other',date:'2024-01-01',amount:7,notes:'keep'}],
    balances:{card:0,other:7},rules:[{id:'rule'}],schedules:[]};
  const ledger: DatedSplitLedger={records:{},cashflows:{}};
  const events: string[]=[], artifacts: {path:string; value:unknown}[]=[];
  let connections=0,writes=0,saves=0,reads=0,runs=0,gets=0,snapshots=0;
  const controls: {fail?:string; delay?:boolean; after?:(s:DatedSplitSnapshot)=>void; run?:(n:number)=>void}={};
  const mark=(event:string)=>{events.push(event);if(controls.fail===event)throw Error(event);};
  const api: DatedSplitApi={
    sync:async()=>{mark('sync');},shutdown:async()=>{mark('shutdown');},
    addTransactions:async(account,rows,options)=>{
      mark('add'+(++writes));assert.deepEqual(options,{runTransfers:false,learnCategories:false});assert.equal(account,p.account);
      assert.equal(rows.length,1);const row=rows[0],id=writes===1?'purchase':'refund';
      assert.equal(row.date,writes===1?p.purchaseDate:p.refundDate);assert.equal(row.category,null);
      live.transactions.push({...row,id,account,is_child:false,transfer_id:null,reconciled:false,schedule:null,
        subtransactions:row.subtransactions.map((c,i)=>({...c,id:id+i,is_child:true,is_parent:false,parent_id:id,account,date:row.date}))});
      live.balances[account]+=row.amount;
    },
    getTransactions:async(account,start,end)=>{mark('get');gets++;assert.deepEqual([account,start,end],['card',p.purchaseDate,p.purchaseDate]);
      if(controls.delay&&gets===1)return [];
      return structuredClone(live.transactions.filter(t=>t.account===account&&t.date>=start&&t.date<=end));},
  };
  const d: DatedSplitPorts={
    connect:async id=>{assert.equal(typeof id,'string');mark('connect'+(++connections));return {api};},
    snapshot:async()=>{mark('snapshot');snapshots++;const s=structuredClone(live);if(connections===2)controls.after?.(s);return s;},
    backup:async(a,currency,before)=>{assert.equal(a,api);assert.equal(currency,p.currency);assert.deepEqual(before,live);mark('backup');return '/backup';},
    json:async(path,value)=>{mark('json:'+path);artifacts.push({path,value:structuredClone(value)});},
    requireRun:async()=>{mark('run');runs++;controls.run?.(runs);return ledger;},
    readState:async()=>{mark('read');reads++;return ledger;},
    save:async l=>{assert.equal(l,ledger);mark('save'+(++saves));},
  };
  return {p,live,ledger,events,artifacts,controls,d,counts:()=>({connections,writes,saves,reads,runs,gets,snapshots})};
}

test('preview uses read state and closes without artifacts, leases or writes; classifier reexport is native',async()=>{
  const x=fixture(),before=structuredClone({live:x.live,ledger:x.ledger});
  assert.deepEqual(await registerDatedSplitRefund(x.p,false,x.d),{...classifyDatedSplitRefund(x.p,x.live,x.ledger),candidate:x.p});
  assert.deepEqual(x.events,['read','connect1','snapshot','shutdown']);assert.deepEqual(x.artifacts,[]);
  assert.deepEqual({live:x.live,ledger:x.ledger},before);
});

test('apply preserves write/lease/backup sequence, exact artifacts, linked audit and idempotent replay',async()=>{
  const x=fixture();x.controls.delay=true;
  const result=await registerDatedSplitRefund(x.p,true,x.d);
  assert.deepEqual(x.events,['run','connect1','snapshot','backup','json:/backup/dated-split-refund.json','sync',
    'snapshot','run','save1','run','add1','get','get','run','add2','sync','shutdown','connect2','snapshot',
    'json:/backup/after.json','run','save2','shutdown']);
  assert.deepEqual(x.counts(),{connections:2,writes:2,saves:2,reads:0,runs:5,gets:2,snapshots:3});
  assert.deepEqual(result,{...classifyDatedSplitRefund(x.p,fixture().live,fixture().ledger),purchaseId:'purchase',refundId:'refund',verified:true,backup:'/backup'});
  assert.deepEqual(x.artifacts,[{path:'/backup/dated-split-refund.json',value:{candidate:x.p}},{path:'/backup/after.json',value:x.live}]);
  assert.deepEqual(x.live.balances,{card:-3681200,other:7});
  const audit=x.ledger.datedSplitRefunds![x.p.purchaseSources[0]],now=audit.verifiedAt;
  assert.equal(typeof now,'string');assert.equal(new Date(now!).toISOString(),now);
  assert.deepEqual(audit,{status:'complete',candidate:x.p,backup:'/backup',purchaseId:'purchase',refundId:'refund',verifiedAt:now});
  for(const [sources,id,date,amount] of [[x.p.purchaseSources,'purchase',x.p.purchaseDate,x.p.purchaseAmount],
    [x.p.refundSources,'refund',x.p.refundDate,x.p.refundAmount]] as const) for(const source of sources) {
    assert.deepEqual(x.ledger.records![source],{transactionId:id,currency:'CLP',account:'card',date,amount,payee:'store',category:null,
      sourceIds:sources,...(id==='refund'?{refundOf:'purchase'}:{}),status:'registered',verifiedAt:now,backup:'/backup'});
  }
  const before=structuredClone({live:x.live,ledger:x.ledger,artifacts:x.artifacts});x.events.length=0;
  assert.deepEqual(await registerDatedSplitRefund(x.p,true,x.d),{action:'existing',purchaseId:'purchase',refundId:'refund',verified:true,backup:'/backup'});
  assert.deepEqual(x.events,['run','connect3','snapshot','shutdown']);
  assert.deepEqual({live:x.live,ledger:x.ledger,artifacts:x.artifacts},before);assert.equal(x.counts().writes,2);
});

test('invalid budget precedes state/connection; rejected preview closes without mutation',async()=>{
  const x=fixture();x.p.currency='bad';await assert.rejects(registerDatedSplitRefund(x.p,true,x.d),{message:'Unsupported budget'});assert.deepEqual(x.events,[]);
  x.p.currency='CLP';x.p.evidence='short';const before=structuredClone({live:x.live,ledger:x.ledger});
  await assert.rejects(registerDatedSplitRefund(x.p,true,x.d),{message:'Evidence required'});
  assert.deepEqual(x.events,['run','connect1','snapshot','shutdown']);assert.deepEqual({live:x.live,ledger:x.ledger},before);
});

test('failure boundaries shut down and preserve pending intent; retry refuses a second write',async()=>{
  for(const [fail,writes,pending] of [['backup',0,false],['json:/backup/dated-split-refund.json',0,false],
    ['save1',0,true],['add1',1,true],['add2',2,true],['connect2',2,true],['json:/backup/after.json',2,true]] as const) {
    const x=fixture();x.controls.fail=fail;
    await assert.rejects(registerDatedSplitRefund(x.p,true,x.d),{message:fail});assert.equal(x.counts().writes,writes);
    assert.equal(x.events.filter(e=>e==='shutdown').length,1+(fail==='json:/backup/after.json'?1:0));
    assert.deepEqual(x.ledger.records,{});assert.equal(x.ledger.datedSplitRefunds?.[x.p.purchaseSources[0]]?.status,pending?'pending':undefined);
    if(pending){x.controls.fail=undefined;await assert.rejects(registerDatedSplitRefund(x.p,true,x.d),/Pending split purchase\/refund requires investigation/);assert.equal(x.counts().writes,writes);}
  }
});

test('fresh lease checks occur before intent, each write and final audit',async()=>{
  for(const [run,writes,saves] of [[2,0,0],[3,0,1],[4,1,1],[5,2,1]]) {
    const x=fixture();x.controls.run=n=>{if(n===run)throw Error('lease');};
    await assert.rejects(registerDatedSplitRefund(x.p,true,x.d),{message:'lease'});
    assert.equal(x.counts().writes,writes);assert.equal(x.counts().saves,saves);assert.deepEqual(x.ledger.records,{});
    assert.equal(x.events.at(-1),'shutdown');
  }
});

test('complete readback rejects unrelated graph, balance, identity and linked split drift before auditing',async()=>{
  const mutations: ((s:DatedSplitSnapshot)=>void)[]=[
    s=>{s.rules=['changed'];},s=>{s.balances.card++;},s=>{s.balances.other++;},s=>{s.balances.extra=0;},
    s=>{s.transactions[0].notes='changed';},s=>{s.transactions.push({...s.transactions[0]});},
    s=>{s.transactions[0].id='purchase';},s=>{s.transactions[1].notes='changed';},
    s=>{s.transactions[2].notes='refundOf=other';},s=>{s.transactions[2].subtransactions![0].amount++;},
    s=>{s.transactions[2].date='2025-10-04';},
  ];
  for(const mutate of mutations){const x=fixture();x.controls.after=mutate;
    await assert.rejects(registerDatedSplitRefund(x.p,true,x.d));assert.equal(x.counts().writes,2);assert.equal(x.counts().saves,1);
    assert.deepEqual(x.ledger.records,{});assert.equal(x.ledger.datedSplitRefunds![x.p.purchaseSources[0]].status,'pending');
    assert.equal(x.artifacts.length,1);assert.equal(x.events.at(-1),'shutdown');
  }
});

test('prewrite budget/revalidation drift and final intent/source drift fail closed',async()=>{
  for(const mode of ['budget','preview','intent','source']) {
    const x=fixture();
    if(mode==='budget')x.d.snapshot=async()=>{const s=structuredClone(x.live);if(x.events.includes('sync'))s.rules=['changed'];return s;};
    x.controls.run=n=>{if(mode==='preview'&&n===2)x.ledger.records![x.p.purchaseSources[0]]={transactionId:'other'};
      if(n===5&&mode==='intent')x.ledger.datedSplitRefunds![x.p.purchaseSources[0]].backup='/other';
      if(n===5&&mode==='source')x.ledger.records![x.p.refundSources[0]]={transactionId:'other'};};
    await assert.rejects(registerDatedSplitRefund(x.p,true,x.d));
    assert.equal(x.counts().writes,mode==='budget'||mode==='preview'?0:2);
    assert.equal(x.counts().saves,mode==='budget'||mode==='preview'?0:1);assert.equal(x.events.at(-1),'shutdown');
  }
});
