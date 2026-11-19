import assert from 'node:assert/strict';
import {BUDGETS as budgetTable} from '../../actual-daily-policy.mjs';
import {
  classifyCrossAccountGmailDedup, equal, hasPendingGmailDedup,
  verifyCompletedGmailDedup,
  type GmailDedupCandidate, type GmailDedupLedger, type GmailDedupPlan, type GmailDedupSnapshot,
} from '../domain/cross-account-gmail-dedup-policy.ts';

export {
  classifyCrossAccountGmailDedup, gmailDedupPlanHash, gmailDedupSourceConflict,
  hasPendingGmailDedup, verifyCompletedGmailDedup, canon, equal,
} from '../domain/cross-account-gmail-dedup-policy.ts';
export type {GmailDedupCandidate, GmailDedupLedger, GmailDedupPlan, GmailDedupSnapshot} from '../domain/cross-account-gmail-dedup-policy.ts';

const BUDGETS = budgetTable as Record<string, {syncId:string}>;

export interface CrossAccountGmailDedupApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  deleteTransaction(id: string): Promise<unknown>;
}
export interface CrossAccountGmailDedupPorts {
  expectedPlan?: string | null;
  budgetSyncId(currency: string): string;
  connect(syncId: string): Promise<{api: CrossAccountGmailDedupApi}>;
  snapshot(api: CrossAccountGmailDedupApi): Promise<GmailDedupSnapshot>;
  readDashboard(api: CrossAccountGmailDedupApi): Promise<unknown>;
  readState(): Promise<GmailDedupLedger>;
  requireRun(): Promise<GmailDedupLedger>;
  save(ledger: GmailDedupLedger): Promise<void>;
  backup(api: CrossAccountGmailDedupApi, currency: string, before: GmailDedupSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
}
export type CrossAccountGmailDedupResult = GmailDedupPlan & {
  candidate?: GmailDedupCandidate; verified?: true; backup?: string;
} | {action:'existing';verified:true;backup:string;planHash:string};

async function capture(api: CrossAccountGmailDedupApi, d: CrossAccountGmailDedupPorts): Promise<GmailDedupSnapshot> {
  const snapshot = await d.snapshot(api);
  snapshot.dashboards = await d.readDashboard(api);
  return snapshot;
}

export async function retireCrossAccountGmailDedup(
  p: GmailDedupCandidate,
  commit: boolean,
  d: CrossAccountGmailDedupPorts,
): Promise<CrossAccountGmailDedupResult> {
  assert(BUDGETS[p.currency]);
  const syncId = d.budgetSyncId(p.currency);
  if (commit) assert(/^[a-f0-9]{64}$/.test(d.expectedPlan ?? ''), 'Exact plan digest required');
  let ledger = commit ? await d.requireRun() : await d.readState();
  assert(!hasPendingGmailDedup(ledger), 'Pending Gmail duplicate requires investigation');
  const existing = commit ? ledger.crossAccountGmailDuplicates?.[d.expectedPlan!] : null;
  if (existing) {
    const {api} = await d.connect(syncId);
    try {
      verifyCompletedGmailDedup(p, await capture(api, d), ledger, d.expectedPlan!);
      return {action:'existing',verified:true,backup:existing.backup,planHash:d.expectedPlan!};
    } finally { await api.shutdown(); }
  }

  let {api} = await d.connect(syncId), before!: GmailDedupSnapshot, plan!: GmailDedupPlan, dir!: string;
  try {
    before = await capture(api, d);
    plan = classifyCrossAccountGmailDedup(p, before, ledger);
    if (!commit) return {...plan,candidate:p};
    assert.equal(plan.planHash,d.expectedPlan,'Plan digest changed');
    dir = await d.backup(api,p.currency,before);
    await d.json(dir+'/cross-account-gmail-dedup.json',{candidate:p,plan});
    await api.sync();
    equal(await capture(api,d),before,'Budget changed before retirement');
    ledger = await d.requireRun();
    assert(!hasPendingGmailDedup(ledger),'Pending Gmail duplicate');
    assert.equal(classifyCrossAccountGmailDedup(p,before,ledger).planHash,d.expectedPlan,'Plan digest changed');
    ledger.crossAccountGmailDuplicates ??= {};
    assert(!ledger.crossAccountGmailDuplicates[d.expectedPlan!],'Audit already exists');
    ledger.crossAccountGmailDuplicates[d.expectedPlan!] = {status:'pending',planHash:d.expectedPlan,candidate:p,backup:dir};
    await d.save(ledger);
    await api.deleteTransaction(p.oldTransaction.id);
    await api.sync();
  } finally { await api.shutdown(); }

  ({api} = await d.connect(syncId));
  try {
    const after = await capture(api,d), expected = structuredClone(before);
    expected.transactions = expected.transactions.filter(t=>t.id!==p.oldTransaction.id);
    expected.balances[p.oldTransaction.account] -= p.oldTransaction.amount;
    const {transactions:actualTransactions,...actualState} = after;
    const {transactions:expectedTransactions,...expectedState} = expected;
    equal(actualState,expectedState,'Other budget state or balances changed');
    assert.equal(actualTransactions.length,expectedTransactions.length);
    const byId = new Map(actualTransactions.map(t=>[t.id,t]));
    assert.equal(byId.size,actualTransactions.length);
    for (const t of expectedTransactions) equal(byId.get(t.id),t,'Other transaction changed');
    await d.json(dir+'/after.json',after);
    ledger = await d.requireRun();
    const audit = ledger.crossAccountGmailDuplicates?.[d.expectedPlan!];
    assert.equal(audit?.status,'pending');
    equal(audit.candidate,p,'Pending audit changed');
    for (const id of p.sourceIds) {
      equal(ledger.records?.[id],p.oldRecords[id],'Gmail record changed during retirement');
      ledger.records![id] = {...p.oldRecords[id],status:'superseded-duplicate',
        supersededBy:p.retainedTransaction.id,supersededBySource:p.retainedSourceId};
    }
    equal(ledger.cashflows?.[p.retainedSourceId],p.retainedRecord,'Bank record changed');
    audit.status='complete'; audit.verifiedAt=new Date().toISOString();
    await d.save(ledger);
    verifyCompletedGmailDedup(p,after,ledger,d.expectedPlan!);
    return {...plan,verified:true,backup:dir};
  } finally { await api.shutdown(); }
}
