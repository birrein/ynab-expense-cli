import test from 'node:test';
import assert from 'node:assert/strict';
import { amendSplitChildNote } from './amend-split-child-note.ts';
import type { AmendmentLedger, AmendmentSnapshot, SplitNoteApi, SplitNotePorts } from './amend-split-child-note.ts';
import type { SplitNoteCandidate } from '../domain/split-child-note-policy.ts';

// Port-level lifecycle tests, NOT real SDK persistence evidence.
function fixture(linked=false) {
  const flags={cleared:false,reconciled:false,starting_balance_flag:false};
  const child={id:'c',parent_id:'p',account:'a',date:'2026-01-01',amount:-100,category:'food',
    payee:linked?'to-b':'shop',is_child:true,sort_order:-1,schedule:null,
    notes:'Old description\nsource=protected\nreference=protected',...flags,...(linked?{transfer_id:'peer'}:{})};
  const parent={id:'p',account:'a',date:child.date,amount:-300,category:null,is_parent:true,
    imported_id:'gmail:mail',notes:'https://mail.google.com/mail/u/0/#all/mail',...flags,
    subtransactions:[child,{...child,id:'sibling',amount:-200,payee:'shop',transfer_id:null,notes:'untouched'}]};
  const record={transactionId:'p',currency:'CLP',account:'a',date:parent.date,amount:-300,
    category:null,status:'registered',verifiedAt:'before',sourceIds:['mail']};
  const p: SplitNoteCandidate={splitChildNoteAmendment:true,currency:'CLP',oldParent:parent,oldRecord:record,
    childId:'c',oldText:'Old description',newText:'New description',evidence:'Synthetic evidence approves this descriptive amendment.'};
  if(linked)p.oldPeer={id:'peer',account:'b',date:'2026-01-02',amount:100,category:null,
    payee:'to-a',transfer_id:'c',notes:child.notes,schedule:null,cleared:true,imported_id:'peer:source'};
  const initial: AmendmentSnapshot={accounts:[{id:'a',offbudget:false},{id:'b',offbudget:true}],
    transactions:structuredClone([parent,...(p.oldPeer?[p.oldPeer]:[])]),
    payees:[{id:'shop',transfer_acct:null},{id:'to-a',transfer_acct:'a'},{id:'to-b',transfer_acct:'b'}],
    categories:[{id:'food'}],rules:[],schedules:[],balances:{a:-300,b:linked?100:0},
    months:['2026-01'],monthly:{'2026-01':{month:'2026-01',totalBalance:-300}},extra:{unknown:'preserved'}};
  let stored: AmendmentLedger={records:{mail:record},activeRun:{id:'run'},other:{preserved:true}};
  let graph=structuredClone(initial), locked=false, connects=0, writes=0, saves=0, backups=0, lease=0;
  const events:string[]=[], artifacts:unknown[]=[], payloads:unknown[]=[];
  let readbackAlter: ((s: AmendmentSnapshot) => void) | undefined;
  const faults={at:'', leaseAt:0, drift:false, readback:false, cleanup:false, ledgerDrift:false};
  const event=(name:string)=>{events.push(name);if(faults.at===name)throw new Error('failure:'+name);};
  const d: SplitNotePorts={BUDGETS:{CLP:{syncId:'synthetic'}},
    async withLockedRun(work){event('lock');assert.equal(locked,false);locked=true;
      try{return await work({
        async requireRun(){assert(locked);event('run');if(faults.ledgerDrift&&writes===0&&backups)throw new Error('scope changed');return structuredClone(stored);},
        async assertLease(){assert(locked);event('lease');if(++lease===faults.leaseAt)throw new Error('lease expired');},
        async save(next){event('save');saves++;stored=structuredClone(next);},
      });}finally{locked=false;event('unlock');}},
    async connect(id){assert.equal(id,'synthetic');assert(locked);const n=++connects;event('connect'+n);
      const api: SplitNoteApi={
        async getBudgetMonths(){event('months'+n);return [...initial.months];},
        async sync(){event('sync'+n);if(faults.drift&&n===1)graph.balances.a!--;},
        async shutdown(){event('close'+n);if(faults.cleanup)throw new Error('cleanup');},
        async updateTransaction(id,fields){event('write');assert.equal(id,'c');writes++;payloads.push(fields);
          const live=graph.transactions[0]!.subtransactions![0]!;
          Object.assign(live,fields);if(linked)graph.transactions[1]!.notes=String(fields.notes);},
      };return{api};},
    async snapshot(api){const n=connects;event('snapshot'+n);void api;
      const copy=structuredClone(graph);if(faults.readback&&n>1)copy.monthly['2026-01']!.totalBalance=1;
      if(n>1)readbackAlter?.(copy);return copy;},
    async backup(){event('backup');backups++;return '/synthetic-backup';},
    async validateBackup(path){assert.equal(path,'/synthetic-backup');event('validate-backup');},
    async json(path,value){event(path.endsWith('/after.json')?'after':'candidate');artifacts.push(structuredClone(value));},
    now:()=> 'verified-now',
  };
  return {p,d,events,artifacts,payloads,faults,initial,
    graph:()=>graph, state:()=>structuredClone(stored), counters:()=>({writes,saves,backups}),
    alterGraph:(f:(s:AmendmentSnapshot)=>void)=>f(graph),
    setState:(s:AmendmentLedger)=>{stored=structuredClone(s);},
    alterReadback:(fn: (s: AmendmentSnapshot) => void)=>{readbackAlter=fn;},
  };
}
const planOrder=['lock','lease','run','connect1','snapshot1','months1','backup','candidate','sync1',
  'snapshot1','months1','run','lease','close1','connect2','snapshot2','months2','run','after','lease','close2','unlock'];
const applyOrder=[...planOrder.slice(0,13),'write','sync1',...planOrder.slice(13,20),'save',...planOrder.slice(20)];

for(const linked of [false,true])for(const commit of [false,true])test(`${linked?'paired':'ordinary'} ${commit?'apply':'plan'} exact lifecycle`,async()=>{
  const f=fixture(linked), candidate=structuredClone(f.p), oldState=f.state();
  const result=await amendSplitChildNote(f.p,commit,f.d);
  assert.deepEqual(f.events,commit?applyOrder:planOrder);
  assert.deepEqual(f.p,candidate);
  const newNotes='New description\nsource=protected\nreference=protected';
  const decision={action:'amend',id:'p',childId:'c',newNotes,...(linked?{peerId:'peer',newPeerNotes:newNotes}:{})};
  assert.deepEqual(result,{...decision,verified:true,backup:'/synthetic-backup',...(!commit?{candidate}:{})});
  const expected=structuredClone(f.initial);
  if(commit){expected.transactions[0]!.subtransactions![0]!.notes='New description\nsource=protected\nreference=protected';
    if(linked)expected.transactions[1]!.notes=expected.transactions[0]!.subtransactions![0]!.notes;
    assert.deepEqual(f.state(),{...oldState,splitChildNoteAmendments:{c:{candidate,backup:'/synthetic-backup',verifiedAt:'verified-now'}}});
    assert.deepEqual(f.payloads,[{...candidate.oldParent.subtransactions[0],notes:expected.transactions[0]!.subtransactions![0]!.notes}]);
  }else assert.deepEqual(f.state(),oldState);
  assert.deepEqual(f.graph(),expected);assert.deepEqual(f.counters(),{writes:commit?1:0,saves:commit?1:0,backups:1});
  assert.deepEqual(f.artifacts,[{candidate,...decision},expected]);
});

test('completed replay tolerates unrelated later activity without writes/backups/audit increments',async()=>{
  const f=fixture(true);await amendSplitChildNote(f.p,true,f.d);
  f.alterGraph(s=>{s.balances.b=999;s.monthly['2026-01']!.totalBalance=888;});
  const before=structuredClone(f.graph()), state=f.state(), counts=f.counters(), artifacts=f.artifacts.length;
  const result=await amendSplitChildNote(f.p,true,f.d);
  assert.equal(result.action,'existing');assert.deepEqual(f.counters(),counts);assert.equal(f.artifacts.length,artifacts);
  assert.deepEqual(f.graph(),before);assert.deepEqual(f.state(),state);
  assert(f.events.includes('validate-backup'));
});

for(const [name,configure,message] of [
  ['missing lease',(f:ReturnType<typeof fixture>)=>{f.faults.leaseAt=1;},'lease expired'],
  ['expired before write',(f:ReturnType<typeof fixture>)=>{f.faults.leaseAt=2;},'lease expired'],
  ['backup failure',(f:ReturnType<typeof fixture>)=>{f.faults.at='backup';},'failure:backup'],
  ['artifact failure',(f:ReturnType<typeof fixture>)=>{f.faults.at='candidate';},'failure:candidate'],
  ['scope refresh',(f:ReturnType<typeof fixture>)=>{f.faults.ledgerDrift=true;},'scope changed'],
  ['sync drift',(f:ReturnType<typeof fixture>)=>{f.faults.drift=true;},'Budget changed before amendment'],
  ['missing month',(f:ReturnType<typeof fixture>)=>{f.alterGraph(s=>{delete s.monthly['2026-01'];});},'Incomplete budget month coverage'],
  ['unlisted month',(f:ReturnType<typeof fixture>)=>{f.alterGraph(s=>{s.months=[];s.monthly={};});},'Incomplete budget month coverage'],
] as const)for(const commit of [false,true])test(`${name} fails closed in ${commit?'apply':'plan'}`,async()=>{
  const f=fixture();configure(f);const state=f.state(),p=structuredClone(f.p),graph=structuredClone(f.graph());
  await assert.rejects(amendSplitChildNote(f.p,commit,f.d),(e:unknown)=>{assert(e instanceof Error);assert.equal(e.message.split('\n')[0],message);return true;});
  assert.deepEqual(f.state(),state);assert.deepEqual(f.p,p);assert.equal(f.counters().writes,0);assert.equal(f.counters().saves,0);
  if(!f.faults.drift)assert.deepEqual(f.graph(),graph);
  const last=({'missing lease':1,'expired before write':12,'backup failure':6,'artifact failure':7,
    'scope refresh':11,'sync drift':10,'missing month':5,'unlisted month':5} as const)[name];
  assert.deepEqual(f.events,[...planOrder.slice(0,last+1),...(last>1?['close1']:[]),'unlock']);
  assert.equal(f.counters().backups,['expired before write','artifact failure','scope refresh','sync drift'].includes(name)?1:0);
});

test('readback failure and after-artifact failure cannot complete audit; primary errors survive close failures',async()=>{
  for(const at of ['readback','after','sync1','snapshot1','close1','connect2','save']){
    const f=fixture(true), state=f.state();
    if(at==='readback')f.faults.readback=true;else f.faults.at=at;
    if(at==='snapshot1')f.faults.cleanup=true;
    await assert.rejects(amendSplitChildNote(f.p,true,f.d),at==='readback'?/Unrelated budget state changed/:new RegExp('failure:'+at));
    assert.deepEqual(f.state(),state);assert.equal(f.counters().saves,0);
    assert.equal(f.events.at(-1),'unlock');assert(f.events.some(x=>x.startsWith('close')));
  }
});

test('lease expiry after independent readback never completes audit in either mode',async()=>{
  for(const commit of [false,true]){
    const f=fixture(true),state=f.state();f.faults.leaseAt=3;
    await assert.rejects(amendSplitChildNote(f.p,commit,f.d),{message:'lease expired'});
    assert.deepEqual(f.state(),state);assert.deepEqual(f.counters(),{writes:commit?1:0,saves:0,backups:1});
    assert.deepEqual(f.events.slice(-4),['after','lease','close2','unlock']);
  }
});

test('whole readback detects every kind of unrelated field drift without audit',async()=>{
  for(const drift of [
    (s:AmendmentSnapshot)=>{s.transactions[0]!.subtransactions![1]!.notes='drift';},
    (s:AmendmentSnapshot)=>{s.transactions[1]!.imported_id='drift';},
    (s:AmendmentSnapshot)=>{s.balances.a=1;},
    (s:AmendmentSnapshot)=>{s.categories.push({id:'drift'});},
    (s:AmendmentSnapshot)=>{s.rules.push({id:'drift'});},
    (s:AmendmentSnapshot)=>{s.schedules.push({id:'drift'});},
    (s:AmendmentSnapshot)=>{s.extra='drift';},
  ]){
    const f=fixture(true),state=f.state();f.alterReadback(drift);
    await assert.rejects(amendSplitChildNote(f.p,true,f.d),/Unrelated budget state changed/);
    assert.deepEqual(f.state(),state);assert.deepEqual(f.counters(),{writes:1,saves:0,backups:1});
  }
});

test('replay rejects invalid prior backup without new effects',async()=>{
  const f=fixture();await amendSplitChildNote(f.p,true,f.d);
  const state=f.state(),graph=structuredClone(f.graph()),counts=f.counters(),artifacts=f.artifacts.length;
  f.faults.at='validate-backup';
  await assert.rejects(amendSplitChildNote(f.p,true,f.d),{message:'failure:validate-backup'});
  assert.deepEqual(f.state(),state);assert.deepEqual(f.graph(),graph);
  assert.deepEqual(f.counters(),counts);assert.equal(f.artifacts.length,artifacts);
});

test('invalid policy, partial audit and unaudited prior writes do not reach mutation',async()=>{
  for(const commit of [false,true])for(const kind of ['normalization','reference','audit','unaudited']){
    const f=fixture(true), state=f.state();
    if(kind==='normalization')f.p.oldParent.subtransactions[1]!.cleared=true;
    if(kind==='reference'){f.p.oldText='protected';}
    if(kind==='audit')f.setState({...state,splitChildNoteAmendments:{c:{candidate:f.p}}});
    if(kind==='unaudited')f.alterGraph(s=>{s.transactions[0]!.subtransactions![0]!.notes='New description';});
    const stored=f.state(), graph=structuredClone(f.graph()),p=structuredClone(f.p);
    await assert.rejects(amendSplitChildNote(f.p,commit,f.d));
    assert.deepEqual(f.state(),stored);assert.deepEqual(f.graph(),graph);assert.deepEqual(f.p,p);
    assert.deepEqual(f.counters(),{writes:0,saves:0,backups:0});
  }
});

test('paired application preserves literal dollar text and protected references', async () => {
  const f = fixture(true);
  f.p.newText = 'New $& description';
  const expected = structuredClone(f.initial);
  const note = 'New $& description\nsource=protected\nreference=protected';
  expected.transactions[0]!.subtransactions![0]!.notes = note;
  expected.transactions[1]!.notes = note;

  const result = await amendSplitChildNote(f.p, true, f.d);

  assert.equal(result.newNotes, note);
  assert.equal(result.newPeerNotes, note);
  assert.deepEqual(f.graph(), expected);
  assert.deepEqual(f.counters(), { writes: 1, saves: 1, backups: 1 });
});
