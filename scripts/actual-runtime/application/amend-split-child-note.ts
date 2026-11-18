import assert from 'node:assert/strict';
import { classifySplitChildNote } from '../domain/split-child-note-policy.ts';
import type { SplitNoteCandidate, SplitNoteLedger, SplitNoteSnapshot } from '../domain/split-child-note-policy.ts';
import { writeSplitChildNote } from '../adapters/split-child-note-sdk-adapter.ts';
import type { SplitChildNoteSdkPort, SplitParentSnapshot, SplitChildSnapshot } from '../adapters/split-child-note-sdk-adapter.ts';

export interface SplitNoteApi extends SplitChildNoteSdkPort {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  getBudgetMonths(): Promise<string[]>;
}
export interface AmendmentSnapshot extends SplitNoteSnapshot {
  categories: unknown[]; rules: unknown[]; schedules: unknown[];
  balances: Record<string, number>; months: string[];
  monthly: Record<string, { month: string; [key: string]: unknown }>;
  [key: string]: unknown;
}
export interface AmendmentLedger extends SplitNoteLedger { [key: string]: unknown }
export interface LockedSplitNoteRun {
  // Fresh guarded read: validates matching run identity and operation scope.
  requireRun(): Promise<AmendmentLedger>;
  assertLease(): Promise<void>;
  save(ledger: AmendmentLedger): Promise<void>;
}
export interface SplitNotePorts {
  BUDGETS: Readonly<Record<string, { syncId: string }>>;
  // Trusted composition owns the existing exclusive lock for the ENTIRE callback.
  // Apply must reuse its held lock; plan needs an operation-local wrapper. Neither
  // candidate JSON nor a boolean can supply authority. No lock algorithm here.
  withLockedRun<T>(work: (run: LockedSplitNoteRun) => Promise<T>): Promise<T>;
  // Owned client using the ORIGINAL SDK's normal sync/shutdown lifecycle.
  // Sync/service effects remain enabled. Compare and report observed drift;
  // this local lock does not serialize the server or other Actual clients.
  // Reconnect must perform independent whole-budget readback.
  connect(syncId: string): Promise<{ api: SplitNoteApi }>;
  // Entire shared financial graph PLUS every getBudgetMonth(getBudgetMonths()).
  snapshot(api: SplitNoteApi): Promise<AmendmentSnapshot>;
  backup(api: SplitNoteApi, currency: string, before: AmendmentSnapshot): Promise<string>;
  validateBackup(path: string): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
  now(): string;
}

async function owned<T>(d: SplitNotePorts, syncId: string, work: (api: SplitNoteApi) => Promise<T>): Promise<T> {
  const { api } = await d.connect(syncId);
  let failed = false;
  try { return await work(api); }
  catch (error) { failed = true; throw error; }
  finally {
    try { await api.shutdown(); }
    catch (error) { if (!failed) throw error; }
  }
}

async function capture(d: SplitNotePorts, api: SplitNoteApi): Promise<AmendmentSnapshot> {
  const s = structuredClone(await d.snapshot(api)), months = await api.getBudgetMonths();
  const message = 'Incomplete budget month coverage';
  assert(Array.isArray(s.months) && months.length > 0 && s.monthly && typeof s.monthly === 'object', message);
  assert.deepEqual([...s.months].sort(), [...months].sort(), message);
  assert.equal(new Set(months).size, months.length, message);
  assert.deepEqual(Object.keys(s.monthly).sort(), [...months].sort(), message);
  for (const month of months) assert(/^\d{4}-\d{2}$/.test(month) && s.monthly[month]?.month === month, message);
  for (const key of ['accounts','transactions','categories','payees','rules','schedules'] as const) {
    assert(Array.isArray(s[key]), 'Incomplete financial snapshot');
  }
  assert(s.balances && typeof s.balances === 'object', 'Incomplete financial snapshot');
  assert.deepEqual(Object.keys(s.balances).sort(), s.accounts.map(a => a.id).sort(), 'Incomplete account balances');
  return s;
}

export async function amendSplitChildNote(p: SplitNoteCandidate, commit: boolean, d: SplitNotePorts): Promise<Record<string, unknown>> {
  const candidate = structuredClone(p);
  assert(Object.hasOwn(d.BUDGETS, candidate.currency), 'Unsupported currency');
  const syncId = d.BUDGETS[candidate.currency]!.syncId;
  return d.withLockedRun(async run => {
    await run.assertLease();
    const ledger = structuredClone(await run.requireRun());
    const prepared = await owned(d, syncId, async api => {
      const before = await capture(d, api);
      const decision = classifySplitChildNote(candidate, before, ledger, d.BUDGETS);
      const replay = decision.action === 'existing';
      let dir: string;
      if (replay) {
        dir = ledger.splitChildNoteAmendments![candidate.childId]!.backup!;
        await d.validateBackup(dir);
      } else {
        dir = await d.backup(api, candidate.currency, structuredClone(before));
        assert(typeof dir === 'string' && dir, 'Backup missing');
        await d.json(dir + '/split-child-note-amendment.json', { candidate, ...decision });
      }
      await api.sync();
      const fresh = await capture(d, api);
      assert.deepEqual(fresh, before, 'Budget changed before amendment');
      const currentLedger = await run.requireRun();
      assert.deepEqual(currentLedger, ledger, 'Ledger changed before amendment');
      assert.deepEqual(classifySplitChildNote(candidate, fresh, currentLedger, d.BUDGETS), decision, 'Amendment changed');
      const expected = structuredClone(before);
      const change = (rows: typeof expected.transactions): void => {
        for (const t of rows) {
          if (t.id === decision.childId) t.notes = decision.newNotes;
          if (decision.peerId && t.id === decision.peerId) t.notes = decision.newPeerNotes!;
          if (t.subtransactions) change(t.subtransactions);
        }
      };
      if (commit && !replay) change(expected.transactions);
      const parent = fresh.transactions.find(t => t.id === decision.id)!;
      assert(Array.isArray(parent.subtransactions));
      // Policy has validated every parent link; narrow only the verified CURRENT
      // snapshot to the SDK adapter's structural port, never candidate payloads.
      assert(parent.subtransactions.every(c => typeof c.parent_id === 'string'));
      const verifiedParent = parent as SplitParentSnapshot;
      const child = verifiedParent.subtransactions.find(c => c.id === decision.childId)! as SplitChildSnapshot;
      await run.assertLease();
      if (commit && !replay) {
        await writeSplitChildNote(api, verifiedParent, child, decision.newNotes);
        await api.sync();
      }
      return { decision, before, expected, dir, replay };
    }); // Genuine close precedes the independent connection, including plan/replay.
    return owned(d, syncId, async api => {
      const after = await capture(d, api);
      assert.deepEqual(after, prepared.expected, 'Unrelated budget state changed');
      const latest = await run.requireRun();
      assert.deepEqual(latest, ledger, 'Ledger changed before audit');
      if (!prepared.replay) await d.json(prepared.dir + '/after.json', after);
      await run.assertLease();
      if (commit && !prepared.replay) {
        const completed = structuredClone(latest);
        completed.splitChildNoteAmendments ??= {};
        completed.splitChildNoteAmendments[candidate.childId] = {
          candidate, backup: prepared.dir, verifiedAt: d.now(),
        };
        // Changed notes require the prospective completed audit, not the old
        // unaudited ledger. No persisted pending/partial record or silent repair.
        assert.equal(classifySplitChildNote(candidate, after, completed, d.BUDGETS).action, 'existing');
        await run.save(completed);
      } else {
        assert.deepEqual(classifySplitChildNote(candidate, after, latest, d.BUDGETS), prepared.decision);
      }
      return { ...prepared.decision, verified: true, backup: prepared.dir,
        ...(!commit ? { candidate } : {}) };
    });
  });
}
