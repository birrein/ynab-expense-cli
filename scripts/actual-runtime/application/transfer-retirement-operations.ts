import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import {
  classifyTransferRetirement,
  equalTransferRetirement as equal,
  type TransferRetirementCandidate,
  type TransferRetirementLedger,
  type TransferRetirementResult,
  type TransferRetirementSnapshot,
} from '../domain/transfer-retirement-policy.ts';

export interface TransferRetirementApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  deleteTransaction(id: string): Promise<void>;
}

export interface TransferRetirementPorts {
  connect(syncId: string): Promise<{ api: TransferRetirementApi }>;
  snapshot(api: TransferRetirementApi): Promise<TransferRetirementSnapshot>;
  backup(api: TransferRetirementApi, currency: string, before: TransferRetirementSnapshot): Promise<string>;
  requireRun(): Promise<TransferRetirementLedger>;
  readState(): Promise<TransferRetirementLedger>;
  save(ledger: TransferRetirementLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
}

export async function retireHistoricalTransfer(p: TransferRetirementCandidate, commit: boolean, d: TransferRetirementPorts): Promise<Record<string, unknown>> {
  assert(Object.hasOwn(BUDGETS, p.currency), 'Unsupported budget');
  let ledger = commit ? await d.requireRun() : await d.readState(), { api } = await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId), before: TransferRetirementSnapshot, action: TransferRetirementResult, dir: string | null = null;
  try {
    before = await d.snapshot(api);
    action = classifyTransferRetirement(p, before, ledger);
    if (!commit) return { ...action, candidate: p };
    if (action.action === 'existing') return { ...action, verified: true, backup: ledger.historicalTransferRetirements![p.originId]!.backup };
    dir = await d.backup(api, p.currency, before);
    await d.json(dir + '/historical-transfer-retirement.json', { candidate: p });
    await api.sync();
    equal(await d.snapshot(api), before, 'Budget changed before transfer retirement');
    classifyTransferRetirement(p, before, await d.requireRun());
    await api.deleteTransaction(p.originId);
    await api.deleteTransaction(p.legId);
    await api.sync();
  } finally {
    await api.shutdown();
  }
  ({ api } = await d.connect(BUDGETS[p.currency as keyof typeof BUDGETS].syncId));
  try {
    const after = await d.snapshot(api);
    assert(!after.transactions.some(t => [p.originId, p.legId].includes(t.id)), 'Both transfer legs must be absent after deletion');
    const expected = { ...before!, transactions: before!.transactions.filter(t => ![p.originId, p.legId].includes(t.id)), balances: { ...before!.balances } };
    expected.balances[p.originAccount]! -= p.amount;
    expected.balances[p.destination]! += p.amount;
    const { transactions: actualTransactions, ...actualRest } = after, { transactions: expectedTransactions, ...expectedRest } = expected;
    equal(actualRest, expectedRest, 'Unrelated budget data or balances changed');
    assert.equal(actualTransactions.length, expectedTransactions.length, 'Unexpected transaction count');
    const byId = new Map(actualTransactions.map(t => [t.id, t]));
    assert.equal(byId.size, actualTransactions.length, 'Duplicate transaction IDs');
    for (const t of expectedTransactions) equal(byId.get(t.id), t, 'Unrelated transaction changed ' + t.id);
    await d.json(dir + '/after.json', after);
    ledger = await d.requireRun();
    ledger.historicalTransferRetirements ??= {};
    ledger.historicalTransferRetirements[p.originId] = { candidate: p, legId: p.legId, backup: dir, verifiedAt: new Date().toISOString() };
    await d.save(ledger);
    return { ...action!, verified: true, backup: dir };
  } finally {
    await api.shutdown();
  }
}
