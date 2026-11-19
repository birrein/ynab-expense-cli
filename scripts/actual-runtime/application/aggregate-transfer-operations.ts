import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyAggregateTransfer } from '../domain/aggregate-transfer-policy.ts';
import type { AggregateTransferCandidate, AggregateTransferLedger, AggregateTransferSnapshot, AggregateTransferAction, AggregateTransferRow } from '../domain/aggregate-transfer-policy.ts';

export { classifyAggregateTransfer } from '../domain/aggregate-transfer-policy.ts';

export interface AggregateTransferApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  deleteTransaction(id: string): Promise<void>;
}
export interface AggregateTransferPorts {
  connect(syncId: string): Promise<{ api: AggregateTransferApi }>;
  snapshot(api: AggregateTransferApi): Promise<AggregateTransferSnapshot>;
  backup(api: AggregateTransferApi, currency: string, before: AggregateTransferSnapshot): Promise<string>;
  requireRun(): Promise<AggregateTransferLedger>;
  readState(): Promise<AggregateTransferLedger>;
  save(ledger: AggregateTransferLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
}

const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canon(a), canon(b), m);

export async function retireAggregateTransfer(p: AggregateTransferCandidate, commit: boolean, d: AggregateTransferPorts): Promise<Record<string, unknown>> {
  assert(Object.hasOwn(BUDGETS,p.currency)); let ledger = commit ? await d.requireRun() : await d.readState(); let { api } = await d.connect(BUDGETS[p.currency].syncId), before!: AggregateTransferSnapshot, action!: AggregateTransferAction, dir!: string;
  try {
    before = await d.snapshot(api); action = classifyAggregateTransfer(p,before,ledger);
    if (!commit) return { ...action,candidate:p };
    if (action.action === 'existing') return { ...action,verified:true,backup:ledger.aggregateTransferRetirements![p.oldOrigin.id].backup };
    dir = await d.backup(api,p.currency,before);
    await d.json(dir + '/aggregate-transfer-dedup.json',{ candidate:p,oldTransactions:before.transactions.filter(t => [p.oldOrigin.id,p.oldDestination.id].includes(t.id)) });
    await api.sync(); eq(await d.snapshot(api),before,'Budget changed before retirement');
    classifyAggregateTransfer(p,before,await d.requireRun());
    await api.deleteTransaction(p.oldOrigin.id); await api.deleteTransaction(p.oldDestination.id); await api.sync();
  } finally { await api.shutdown(); }
  ({ api } = await d.connect(BUDGETS[p.currency].syncId));
  try {
    const after = await d.snapshot(api);
    assert(!after.transactions.some(t => [p.oldOrigin.id,p.oldDestination.id].includes(t.id)),'Both legs must be absent');
    const expected = { ...before,transactions:before.transactions.filter(t => ![p.oldOrigin.id,p.oldDestination.id].includes(t.id)),balances:{ ...before.balances,[p.originAccount]:before.balances[p.originAccount]-p.amount,[p.destination]:before.balances[p.destination]+p.amount } };
    const { transactions:at,...ar } = after, { transactions:bt,...br } = expected;
    eq(ar,br,'Unrelated state changed'); assert.equal(at.length,bt.length);
    const byId = new Map(at.map((t): [string,AggregateTransferRow] => [t.id,t])); assert.equal(byId.size,at.length); for (const t of bt) eq(byId.get(t.id),t,'Other transaction changed');
    await d.json(dir + '/after.json',after); ledger = await d.requireRun(); ledger.aggregateTransferRetirements ??= {};
    ledger.aggregateTransferRetirements[p.oldOrigin.id] = { candidate:p,oldTransactions:before.transactions.filter(t => [p.oldOrigin.id,p.oldDestination.id].includes(t.id)),backup:dir,verifiedAt:new Date().toISOString() };
    await d.save(ledger); return { ...action,verified:true,backup:dir };
  } finally { await api.shutdown(); }
}
