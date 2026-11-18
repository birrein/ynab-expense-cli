import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { amendSplitChildNote } from '../application/amend-split-child-note.ts';
import type { AmendmentLedger, AmendmentSnapshot, SplitNoteApi, SplitNotePorts } from '../application/amend-split-child-note.ts';
import { classifySplitChildNote } from '../domain/split-child-note-policy.ts';
import type { SplitNoteCandidate, SplitNoteSnapshot } from '../domain/split-child-note-policy.ts';
import type { ExclusiveLock } from '../application/begin-run.ts';
import { uberCashReservedSourceConflict } from '../domain/retired-uber-source-guards.ts';

export interface SplitNoteAdapterDependencies {
  BUDGETS: SplitNotePorts['BUDGETS'];
  root: string;
  runId: string | null | undefined;
  lock: ExclusiveLock;
  connect: SplitNotePorts['connect'];
  snapshot(api: SplitNoteApi): Promise<SplitNoteSnapshot & Record<string, unknown>>;
  backup(api: SplitNoteApi, currency: string, before: AmendmentSnapshot): Promise<string>;
  requireRun(): Promise<AmendmentLedger>;
  save(ledger: AmendmentLedger): Promise<void>;
  json(path: string, value: unknown): Promise<void>;
}
export type SplitNoteScopeGuard = (
  shadow: Record<string, unknown>, execute: () => Promise<unknown>,
) => Promise<unknown>;
const evidenceName = 'split-child-note-amendment.json';
const manifestName = 'split-child-note-integrity.json';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

// Only the configured daily root's immediate backup children are admissible.
// Owned, non-writable-by-others directories plus the existing lock protect this
// local namespace; this does not claim serialization against hostile same-UID code.
async function backupDirectory(root: string, path: string): Promise<string> {
  const base = resolve(root), backups = join(base, 'backups'), dir = resolve(path);
  assert.equal(dirname(dir), backups, 'Invalid amendment backup path');
  for (const item of [base, backups, dir]) {
    const st = await lstat(item);
    assert(st.isDirectory() && !st.isSymbolicLink() && st.uid === process.getuid?.() &&
      !(st.mode & 0o022), 'Unsafe amendment backup directory');
  }
  return dir;
}
async function ownedFile(path: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await file.stat();
    assert(st.isFile() && st.uid === process.getuid?.() && st.nlink === 1 && !(st.mode & 0o022),
      'Unsafe amendment backup file');
    return await file.readFile();
  } finally { await file.close(); }
}
async function evidence(d: SplitNoteAdapterDependencies, path: string, candidate: SplitNoteCandidate) {
  const root = d.root;
  const dir = await backupDirectory(root, path);
  const files: Record<string, string> = {};
  const zip = await ownedFile(join(dir, 'budget.zip'));
  assert(zip.subarray(0, 2).toString() === 'PK' && zip.lastIndexOf(Buffer.from('504b0506', 'hex')) >= 0,
    'Invalid amendment backup ZIP');
  files['budget.zip'] = sha(zip);
  const before = await ownedFile(join(dir, 'before.json'));
  const historical = JSON.parse(before.toString()) as AmendmentSnapshot;
  const ledger = structuredClone(await d.requireRun());
  // Validate the old approved targets with the SAME policy, not historical
  // equality against today's unrelated activity. Only this local audit is omitted.
  if (ledger.splitChildNoteAmendments) delete ledger.splitChildNoteAmendments[candidate.childId];
  const decision = classifySplitChildNote(candidate, historical, ledger, d.BUDGETS);
  files['before.json'] = sha(before);
  const approval = await ownedFile(join(dir, evidenceName));
  assert.deepEqual(JSON.parse(approval.toString()), { candidate, ...decision }, 'Backup approval mismatch');
  files[evidenceName] = sha(approval);
  return { dir, files };
}

export function createSplitChildNoteAdapter(d: SplitNoteAdapterDependencies) {
  return {
    async run(candidate: SplitNoteCandidate, commit: boolean, guard: SplitNoteScopeGuard): Promise<unknown> {
      assert(d.runId, '--run-id required'); // Before credentials/SDK, in BOTH modes.
      const shadow = { ...candidate, sourceIds: candidate.oldRecord?.sourceIds,
        sourceId: candidate.oldRecord?.sourceIds?.[0], account: candidate.oldParent?.account,
        transactionId: candidate.oldParent?.id };
      let inside = false;
      const checked = (execute: () => Promise<unknown>) => guard(shadow, async () => {
        const ledger = await d.requireRun();
        if (uberCashReservedSourceConflict(shadow, ledger as Parameters<typeof uberCashReservedSourceConflict>[1])) {
          return { action: 'review', reason: 'Source belongs to Uber Cash reconstruction' };
        }
        return execute();
      });
      const lease = async () => {
        assert(inside, 'Amendment lock scope missing');
        const ledger = await d.requireRun();
        const activeRun = ledger.activeRun as { id?: unknown } | undefined;
        assert(activeRun && activeRun.id === d.runId, 'Run lease missing or owned by another execution');
      };
      const scope = {
        assertLease: lease,
        async requireRun() {
          await lease();
          assert.equal(await checked(async () => null), null, 'Amendment source scope changed');
          return d.requireRun();
        },
        async save(ledger: AmendmentLedger) {
          await lease();
          assert.equal(await checked(async () => null), null, 'Amendment source scope changed');
          await d.save(ledger);
        },
      };
      const ports: SplitNotePorts = {
        BUDGETS: d.BUDGETS, connect: d.connect, now: () => new Date().toISOString(),
        withLockedRun: async work => { assert(inside, 'Amendment lock scope missing'); return work(scope); },
        async snapshot(api) {
          const shared = await d.snapshot(api), months = await api.getBudgetMonths();
          const monthly: AmendmentSnapshot['monthly'] = {};
          const client = api as SplitNoteApi & { getBudgetMonth(month: string): Promise<AmendmentSnapshot['monthly'][string]> };
          for (const month of months) monthly[month] = await client.getBudgetMonth(month);
          return { ...shared, months, monthly } as AmendmentSnapshot;
        },
        backup: d.backup,
        async json(path, value) {
          await d.json(path, value);
          if (path.endsWith('/' + evidenceName)) {
            const sealed = await evidence(d, dirname(path), candidate);
            const file = await open(join(sealed.dir, manifestName), constants.O_WRONLY | constants.O_CREAT |
              constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
            try { await file.writeFile(JSON.stringify(sealed.files) + '\n'); } finally { await file.close(); }
          }
        },
        async validateBackup(path) {
          const current = await evidence(d, path, candidate);
          const manifest = JSON.parse((await ownedFile(join(current.dir, manifestName))).toString());
          assert.deepEqual(current.files, manifest, 'Amendment backup integrity mismatch');
        },
      };
      const invoke = async () => {
        inside = true;
        try {
          await lease();
          return await checked(() => amendSplitChildNote(candidate, commit, ports));
        } finally { inside = false; }
      };
      // Apply already owns the dispatcher's lock; only this operation's plan
      // acquires the SAME lock. No nested acquisition or candidate-owned flag.
      return commit ? invoke() : d.lock.runExclusive(invoke);
    },
  };
}
