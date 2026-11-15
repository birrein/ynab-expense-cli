import assert from 'node:assert/strict';
import type { OwnedPostingDateCandidate, OwnedPostingDateLedger, OwnedPostingDateSnapshot, OwnedPostingDateTransaction } from '../domain/owned-transfer-posting-date-policy.ts';
import type { OwnedPostingDateResult } from '../domain/owned-transfer-posting-date-policy.ts';

export interface OwnedPostingDateApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, changes: { date: string }): Promise<void>;
}
export interface OwnedPostingDatePorts {
  budgets: Record<string, { syncId: string }>;
  connect(syncId: string): Promise<{ api: OwnedPostingDateApi }>;
  snapshot(api: OwnedPostingDateApi): Promise<OwnedPostingDateSnapshot>;
  backup(api: OwnedPostingDateApi, currency: string, before: OwnedPostingDateSnapshot): Promise<string>;
  requireRun(): Promise<OwnedPostingDateLedger>;
  readState(): Promise<OwnedPostingDateLedger>;
  save(ledger: OwnedPostingDateLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
  expectedPlan: string | undefined;
  readDashboard?: (api: OwnedPostingDateApi) => Promise<unknown[]>;
  classify(candidate: OwnedPostingDateCandidate, snapshot: OwnedPostingDateSnapshot, ledger: OwnedPostingDateLedger): OwnedPostingDateResult;
  verify(candidate: OwnedPostingDateCandidate, before: OwnedPostingDateSnapshot, after: OwnedPostingDateSnapshot): void;
  equal(actual: unknown, expected: unknown, message?: string): void;
}

export async function correctOwnedPostingDate(p: OwnedPostingDateCandidate, commit: boolean, d: OwnedPostingDatePorts): Promise<Record<string, unknown>> {
  let l = commit ? await d.requireRun() : await d.readState(), prior = l.ownedTransferPostingDateCorrections?.[p.oldOrigin?.id];
  if (prior) {
    assert.equal(prior.status, 'complete', 'Pending owned correction requires investigation');
    assert.equal(prior.planHash, d.expectedPlan, 'Plan hash differs');
    const { api } = await d.connect(d.budgets[p.currency].syncId);
    try {
      const s = await d.snapshot(api); d.classify(p, s, l);
      return { action: 'existing', verified: true, backup: prior.backup };
    } finally { await api.shutdown(); }
  }
  let api: OwnedPostingDateApi, before: OwnedPostingDateSnapshot, plan: OwnedPostingDateResult & { planHash?: string }, dir: string;
  ({ api } = await d.connect(d.budgets[p.currency].syncId));
  try {
    before = await d.snapshot(api); if (d.readDashboard) before.dashboards = await d.readDashboard(api);
    plan = d.classify(p, before, l); if (!commit) return { ...plan, candidate: p };
    assert.equal(plan.planHash, d.expectedPlan, 'Plan digest changed');
    dir = await d.backup(api, p.currency, before); await d.json(dir + '/owned-transfer-posting-date.json', { candidate: p, plan });
    await api.sync(); const current = await d.snapshot(api); if (d.readDashboard) current.dashboards = await d.readDashboard(api);
    d.equal(current, before, 'Budget changed before write'); l = await d.requireRun();
    const refreshed = d.classify(p, current, l);
    assert.equal(refreshed.action === 'correct' ? refreshed.planHash : undefined, d.expectedPlan, 'Plan digest changed');
    l.ownedTransferPostingDateCorrections ??= {};
    assert(!l.ownedTransferPostingDateCorrections[p.oldOrigin.id], 'Correction already exists');
    l.ownedTransferPostingDateCorrections[p.oldOrigin.id] = { status: 'pending', candidate: p, planHash: plan.planHash, backup: dir };
    await d.save(l); await d.requireRun();
    for (const id of plan.changedIds ?? [p.oldOrigin.id]) {
      const date = id === p.oldOrigin.id ? p.originDate : p.destinationDate as string;
      await api.updateTransaction(id, { date }); let observed = false;
      for (let i = 0; i < 50; i++) { const current = await d.snapshot(api); if (current.transactions.find(t => t.id === id)?.date === date) { observed = true; break; } await new Promise(r => setTimeout(r, 100)); }
      assert(observed, 'Update incomplete; inspect pending audit');
    }
    await api.sync();
  } finally { await api.shutdown(); }
  ({ api } = await d.connect(d.budgets[p.currency].syncId));
  try {
    const after = await d.snapshot(api); if (d.readDashboard) after.dashboards = await d.readDashboard(api);
    d.verify(p, before!, after); await d.json(dir! + '/after.json', after); l = await d.requireRun();
    d.equal(l.cashflows?.[p.sourceId], p.oldRecord, 'Original ledger changed');
    const a = l.ownedTransferPostingDateCorrections?.[p.oldOrigin.id]; assert.equal(a?.status, 'pending');
    d.equal(a.candidate, p, 'Pending audit changed'); assert.equal(a.planHash, plan!.planHash); assert.equal(a.backup, dir!);
    a.status = 'complete'; a.verifiedAt = new Date().toISOString(); await d.save(l);
    return { action: 'correct', id: p.oldOrigin.id, backup: dir, verified: true };
  } finally { await api.shutdown(); }
}
