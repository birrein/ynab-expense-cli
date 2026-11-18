import assert from 'node:assert/strict';
import {BUDGETS as budgets} from '../../actual-daily-policy.mjs';
import {classifySettlementReceivable,eq} from '../domain/settlement-receivable-policy.ts';
import type {SettlementCandidate,SettlementSnapshot,SettlementLedger,SettlementAction} from '../domain/settlement-receivable-policy.ts';
export {classifySettlementReceivable};
const BUDGETS:Record<string,{syncId:string}>=budgets;
export interface SettlementApi {
  sync():Promise<void>;shutdown():Promise<void>;
  createAccount(account:{name:string;offbudget:false;closed:false},amount:number):Promise<string>;
  updateTransaction(id:string,patch:{date:string;notes:string}):Promise<unknown>;
}
export interface SettlementPorts {
  requireRun():Promise<SettlementLedger>;readState():Promise<SettlementLedger>;
  connect(syncId:string):Promise<{api:SettlementApi}>;snapshot(api:SettlementApi):Promise<SettlementSnapshot>;
  backup(api:SettlementApi,currency:string,before:SettlementSnapshot):Promise<string>;
  json(path:string,value:unknown):Promise<void>;save(ledger:SettlementLedger):Promise<void>;
}
export type SettlementResult=(SettlementAction|{action:'create';id:string;openingId:string})&{
  candidate?:SettlementCandidate;checkpointOnly?:boolean;reporting?:string;verified?:boolean;backup?:string;
};
export async function settlementReceivable(c:SettlementCandidate,commit:boolean,d:SettlementPorts):Promise<SettlementResult> {
  assert(Object.hasOwn(BUDGETS, c.currency), 'Unsupported currency');
  let ledger = commit ? await d.requireRun() : await d.readState();
  let { api } = await d.connect(BUDGETS[c.currency]?.syncId), before!:SettlementSnapshot, action!:SettlementAction, dir!:string, id!:string, openingId!:string;
  try {
    before = await d.snapshot(api); action = classifySettlementReceivable(c, before, ledger);
    if (!commit) return { ...action, candidate: c, checkpointOnly: true,
      reporting: 'Starting Balances is an income category; exclude it from earned-income reports before applying. This is a partial receivable checkpoint, not historical cost, income or investment return.' };
    if (action.action === 'existing') return { ...action, verified: true, backup: ledger.settlementReceivables![c.sourceId].backup };
    dir = await d.backup(api, c.currency, before);
    await d.json(dir + '/settlement-receivable.json', { candidate: c }); await api.sync();
    eq(await d.snapshot(api), before, 'Budget changed before opening');
    ledger = await d.requireRun(); classifySettlementReceivable(c, before, ledger);
    ledger.settlementReceivables ??= {};
    ledger.settlementReceivables[c.sourceId] = { status: 'pending', candidate: c, backup: dir };
    await d.save(ledger);
    id = await api.createAccount({ name: c.name, offbudget: false, closed: false }, c.amount);
    assert(typeof id === 'string' && id, 'Missing created account ID');
    const interim = await d.snapshot(api), openings = interim.transactions.filter(t => t.account === id && t.starting_balance_flag === true);
    assert.equal(openings.length, 1, 'Expected exactly one starting balance');
    const opening = openings[0]; openingId = opening.id;
    assert.equal(opening.amount, c.amount); assert.equal(opening.category, action.openingCategory); assert.equal(opening.payee, action.startingPayee);
    await api.updateTransaction(openingId, { date: c.date, notes: action.notes });
    let updated = false;
    for (let i=0;i<50;i++) {
      const t = (await d.snapshot(api)).transactions.find(t => t.id === openingId);
      if (t?.date === c.date && t.notes === action.notes && t.starting_balance_flag === true) { updated = true; break; }
      await new Promise(r => setTimeout(r,100));
    }
    assert(updated, 'Opening update incomplete; inspect pending audit'); await api.sync();
  } finally { await api.shutdown(); }
  ({ api } = await d.connect(BUDGETS[c.currency].syncId));
  try {
    const after = await d.snapshot(api), account = after.accounts.find(a => a.id === id), t = after.transactions.find(t => t.id === openingId);
    assert(account && account.name === c.name && !account.closed && !account.offbudget);
    assert(t && t.account === id && t.date === c.date && t.amount === c.amount && t.category === action.openingCategory && t.payee === action.startingPayee && t.notes === action.notes && t.starting_balance_flag === true && t.cleared === true && !t.is_parent && !t.is_child && !t.transfer_id, 'Opening mismatch');
    assert.equal(after.balances[id], c.amount); assert.equal(after.accounts.length, before.accounts.length+1);
    assert.equal(after.transactions.length, before.transactions.length+1); assert.equal(after.payees.length, before.payees.length+1);
    const added = after.payees.filter(p => !before.payees.some(q => q.id === p.id));
    assert.equal(added.length,1); assert.equal(added[0].transfer_acct,id);
    for (const key of ['accounts','payees','transactions'] as const) {
      const map = new Map<string,unknown>(after[key].map(x => [x.id,x])); assert.equal(map.size,after[key].length);
      for (const old of before[key]) eq(map.get(old.id),old,'Existing '+key+' changed');
    }
    for (const key of ['categories','rules','schedules'] as const) eq(after[key],before[key],'Unrelated '+key+' changed');
    for (const [key,value] of Object.entries(before.balances)) assert.equal(after.balances[key],value,'Other balance changed');
    assert.equal(Object.keys(after.balances).length,Object.keys(before.balances).length+1);
    await d.json(dir+'/after.json',after); ledger=await d.requireRun();
    const audit=ledger.settlementReceivables?.[c.sourceId]!; assert.equal(audit?.status,'pending'); eq(audit.candidate,c,'Pending audit differs');
    ledger.settlementReceivables![c.sourceId]={...audit,status:'complete',id,openingId,verifiedAt:new Date().toISOString()}; await d.save(ledger);
    return { action:'create', id, openingId, verified:true, backup:dir };
  } finally { await api.shutdown(); }
}
