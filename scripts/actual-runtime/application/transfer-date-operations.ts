import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import {
  classifyTransferDate,
  type TransferDateCandidate,
  type TransferDateClassification,
  type TransferDateLedger,
  type TransferDateSnapshot,
} from '../domain/transfer-date-policy.ts';

export interface TransferDateApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, changes: { date: string }): Promise<void>;
}

export interface TransferDateContext {
  connect(syncId: string): Promise<{ api: TransferDateApi }>;
  snapshot(api: TransferDateApi): Promise<TransferDateSnapshot>;
  backup(api: TransferDateApi, currency: string, before: TransferDateSnapshot): Promise<string>;
  requireRun(): Promise<TransferDateLedger>;
  readState(): Promise<TransferDateLedger>;
  save(ledger: TransferDateLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
}

const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(Reflect.get(v, k))])) : v;
const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canon(a),canon(b),m);

export async function correctTransferDate(p: TransferDateCandidate, commit: boolean, ctx: TransferDateContext): Promise<Record<string, unknown>> {
  assert(Object.hasOwn(BUDGETS,p.currency));
  let ledger = commit ? await ctx.requireRun() : await ctx.readState(), { api } = await ctx.connect(BUDGETS[p.currency].syncId), before: TransferDateSnapshot, dir: string, action: TransferDateClassification;
  try {
    before = await ctx.snapshot(api);
    action = classifyTransferDate(p, before, ledger);
    if (!commit) return { ...action, candidate: p };
    if (action.action === 'existing') return { ...action, verified: true, backup: ledger.transferDateCorrections![p.oldOrigin.id]!.backup };
    dir = await ctx.backup(api, p.currency, before);
    await ctx.json(dir + '/transfer-date-correction.json', { candidate: p });
    await api.sync();
    eq(await ctx.snapshot(api), before, 'Budget changed before correction');
    ledger = await ctx.requireRun();
    classifyTransferDate(p, before, ledger);
    ledger.transferDateCorrections ??= {};
    ledger.transferDateCorrections![p.oldOrigin.id] = { status: 'pending', candidate: p, backup: dir };
    await ctx.save(ledger);
    for (const old of [p.oldOrigin, p.oldDestination]) {
      await api.updateTransaction(old.id, { date: p.newDate });
      let done = false;
      for (let i = 0; i < 50; i++) {
        const s = await ctx.snapshot(api);
        if (s.transactions.find(t => t.id === old.id)?.date === p.newDate) { done = true; break; }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert(done,'Update incomplete: inspect audit and backup');
    }
    await api.sync();
  } finally {
    await api.shutdown();
  }
  ({ api } = await ctx.connect(BUDGETS[p.currency].syncId));
  try {
    const after = await ctx.snapshot(api), expected = { ...before!, transactions: before!.transactions.map(t => [p.oldOrigin.id, p.oldDestination.id].includes(t.id) ? { ...t, date: p.newDate } : t) };
    const { transactions: at, ...ar } = after, { transactions: bt, ...br } = expected;
    eq(ar, br, 'Other state or balances changed');
    assert.equal(at.length,bt.length);
    const byId = new Map(at.map(t => [t.id, t]));
    assert.equal(byId.size,at.length);
    for (const t of bt) eq(byId.get(t.id), t, 'Transaction changed unexpectedly');
    await ctx.json(dir! + '/after.json', after);
    ledger = await ctx.requireRun();
    const audit = ledger.transferDateCorrections?.[p.oldOrigin.id];
    assert.equal(audit?.status,'pending');
    eq(audit!.candidate, p);
    ledger.transferDateCorrections![p.oldOrigin.id] = { ...audit!, status: 'complete', verifiedAt: new Date().toISOString() };
    await ctx.save(ledger);
    return { ...action, verified: true, backup: dir };
  } finally {
    await api.shutdown();
  }
}
