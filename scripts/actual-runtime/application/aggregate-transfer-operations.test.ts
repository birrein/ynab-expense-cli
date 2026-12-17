import test from 'node:test';
import assert from 'node:assert/strict';
import { retireAggregateTransfer } from './aggregate-transfer-operations.ts';
import type { AggregateTransferCandidate, AggregateTransferLedger, AggregateTransferSnapshot, AggregateTransferRow } from '../domain/aggregate-transfer-policy.ts';
import type { AggregateTransferPorts } from './aggregate-transfer-operations.ts';

const row = (id: string, account: string, amount: number, payee: string, transfer_id: string, notes: string | null, imported_id: string | null): AggregateTransferRow => ({
  id, account, date: '2021-07-05', amount, payee, transfer_id, category: null, notes, imported_id,
});
const candidate: AggregateTransferCandidate = {
  aggregateTransferRetirement: true, currency: 'CLP', originAccount: 'a', destination: 'b', date: '2021-07-05', amount: -240,
  oldOrigin: row('orig','a',-240,'to-b','leg','historical-origin','historical-origin'),
  oldDestination: row('leg','b',240,'to-a','orig','historical-leg','historical-leg'),
  components: [{ originId:'o1',destinationId:'l1',sourceId:'bank:one' },{ originId:'o2',destinationId:'l2',sourceId:'bank:two' }],
  statementFileId:'statement123',evidence:'One aggregate is the same two sourced transfers.',
};
const initial = (): AggregateTransferSnapshot => ({
  accounts:[{id:'a',name:'Origin'},{id:'b',name:'Destination'}] as unknown as AggregateTransferSnapshot['accounts'], payees:[{id:'to-a',transfer_acct:'a'},{id:'to-b',transfer_acct:'b'}],
  categories:[{id:'keep'}],rules:[{id:'keep'}],schedules:[{id:'keep'}],balances:{a:-480,b:480},transactions:[
    row('orig','a',-240,'to-b','leg','historical-origin','historical-origin'),row('leg','b',240,'to-a','orig','historical-leg','historical-leg'),
    row('o1','a',-200,'to-b','l1',null,'bank:one'),row('l1','b',200,'to-a','o1',null,null),row('o2','a',-40,'to-b','l2',null,'bank:two'),row('l2','b',40,'to-a','o2',null,null),
  ],
});
const initialLedger = (): AggregateTransferLedger => ({cashflows:{
  'bank:one':{type:'transfer',id:'o1',counterpartId:'l1'},
  'bank:two':{type:'transfer',id:'o2',counterpartId:'l2'},
}});
function fixture(failDelete = false) {
  let live = structuredClone(initial()), saved: AggregateTransferLedger = initialLedger();
  const events: string[] = [], artifacts: Array<{path:string;value:unknown}> = [];
  const counts = { deletes:0,backups:0,saves:0,connects:0,snapshots:0,reads:0,runs:0 };
  const api = {
    async sync() { events.push('sync'); }, async shutdown() { events.push('shutdown'); },
    async deleteTransaction(id: string) {
      events.push('delete:' + id); counts.deletes++; if (failDelete) throw new Error('interrupted');
      const target = live.transactions.find(t => t.id === id)!; live.balances[target.account] -= target.amount; live.transactions = live.transactions.filter(t => t.id !== id);
    },
  };
  const ports: AggregateTransferPorts = {
    connect: async syncId => { events.push('connect:' + syncId); counts.connects++; return {api}; },
    snapshot: async () => { events.push('snapshot'); counts.snapshots++; return structuredClone(live); },
    backup: async (_api,currency,before) => { events.push('backup'); counts.backups++; assert.equal(currency,'CLP'); assert.deepEqual(before,live); return '/backup'; },
    requireRun: async () => { events.push('require-run'); counts.runs++; return structuredClone(saved); },
    readState: async () => { events.push('read-state'); counts.reads++; return structuredClone(saved); },
    save: async next => { events.push('save'); counts.saves++; saved = structuredClone(next); },
    json: async (path,value) => { events.push(path.endsWith('/after.json') ? 'after' : 'before'); artifacts.push({path,value:structuredClone(value)}); },
  };
  return {ports,events,artifacts,counts,get live(){return live;},get ledger(){return saved;}};
}

test('preview returns the classified candidate without backup or mutations', async () => {
  const h=fixture(), before=structuredClone({live:h.live,ledger:h.ledger});
  assert.deepEqual(await retireAggregateTransfer(candidate,false,h.ports),{action:'retire',id:'orig',legId:'leg',candidate});
  assert.deepEqual(h.events,['read-state','connect:5c58e53d-be34-4968-b944-f5b3b8b3b874','snapshot','shutdown']);
  assert.deepEqual(h.counts,{deletes:0,backups:0,saves:0,connects:1,snapshots:1,reads:1,runs:0}); assert.deepEqual(h.artifacts,[]); assert.deepEqual({live:h.live,ledger:h.ledger},before);
});

test('apply preserves backup artifact, sync/readback order, financial effects and full audit', async () => {
  const h=fixture();
  assert.deepEqual(await retireAggregateTransfer(candidate,true,h.ports),{action:'retire',id:'orig',legId:'leg',verified:true,backup:'/backup'});
  assert.deepEqual(h.events,['require-run','connect:5c58e53d-be34-4968-b944-f5b3b8b3b874','snapshot','backup','before','sync','snapshot','require-run','delete:orig','delete:leg','sync','shutdown','connect:5c58e53d-be34-4968-b944-f5b3b8b3b874','snapshot','after','require-run','save','shutdown']);
  assert.deepEqual(h.counts,{deletes:2,backups:1,saves:1,connects:2,snapshots:3,reads:0,runs:3});
  assert.deepEqual(h.live.balances,{a:-240,b:240}); assert.deepEqual(h.live.transactions.map(t=>t.id),['o1','l1','o2','l2']);
  assert.deepEqual(h.artifacts,[
    {path:'/backup/aggregate-transfer-dedup.json',value:{candidate,oldTransactions:initial().transactions.slice(0,2)}},
    {path:'/backup/after.json',value:h.live},
  ]);
  assert.deepEqual(h.ledger.aggregateTransferRetirements?.orig,{candidate,oldTransactions:initial().transactions.slice(0,2),backup:'/backup',verifiedAt:h.ledger.aggregateTransferRetirements?.orig?.verifiedAt});
  assert.deepEqual(h.ledger.cashflows,initialLedger().cashflows);
  const oldEvents=h.events.length, oldState=structuredClone({live:h.live,ledger:h.ledger,artifacts:h.artifacts,counts:h.counts});
  assert.deepEqual(await retireAggregateTransfer(candidate,true,h.ports),{action:'existing',id:'orig',legId:'leg',verified:true,backup:'/backup'});
  assert.deepEqual(h.events.slice(oldEvents),['require-run','connect:5c58e53d-be34-4968-b944-f5b3b8b3b874','snapshot','shutdown']);
  assert.deepEqual({live:h.live,ledger:h.ledger,artifacts:h.artifacts,counts:{...h.counts,connects:oldState.counts.connects,snapshots:oldState.counts.snapshots,runs:oldState.counts.runs}},oldState);
});

test('failed first delete retains original failure and performs no post-write audit', async () => {
  const h=fixture(true);
  await assert.rejects(()=>retireAggregateTransfer(candidate,true,h.ports),{message:'interrupted'});
  assert.deepEqual(h.events,['require-run','connect:5c58e53d-be34-4968-b944-f5b3b8b3b874','snapshot','backup','before','sync','snapshot','require-run','delete:orig','shutdown']);
  assert.equal(h.counts.deletes,1); assert.equal(h.counts.saves,0); assert.deepEqual(h.artifacts,[{path:'/backup/aggregate-transfer-dedup.json',value:{candidate,oldTransactions:initial().transactions.slice(0,2)}}]);
  assert.deepEqual(h.ledger,initialLedger()); assert.deepEqual(h.live,initial());
});
