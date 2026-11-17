import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { collectCleanupCandidates, collectDriveRotationCandidates } from './collect-backup-candidates.ts';
import type { BackupInventoryPort } from './collect-backup-candidates.ts';

const day = 86400 * 1000;
const now = Date.parse('2026-10-21T23:59:59Z');
const cutoff = now - 7 * day;
const root = '/synthetic/daily';

function fixture(entries: Record<string, string[]>, times: Record<string, number> = {}) {
  const calls: string[] = [];
  const port: BackupInventoryPort = {
    exists(path) { calls.push(`exists:${path}`); return Object.hasOwn(entries, path); },
    async readdir(path) { calls.push(`read:${path}`); return entries[path]!; },
    async stat(path) {
      calls.push(`stat:${path}`);
      assert.ok(Object.hasOwn(times, path), `unexpected stat: ${path}`);
      return { mtimeMs: times[path]! };
    },
  };
  return { port, calls };
}

test('cleanup preserves traversal order, strict cutoff, name timestamps, hidden skips and live own-client exclusion', async () => {
  const backups = join(root, 'backups');
  const names = ['fallback-z', `${cutoff}-CLP`, '.hidden', `${cutoff - 1}-USD`, 'fallback-a', `${cutoff + 1}-CLP`];
  const daily = ['client-z', 'snapshot-USD-1.json', 'client-owned', 'client-boundary', 'snapshot-CLP-2.json', 'candidate.json', 'snapshot-EUR-3.json', 'client-a'];
  const entries = { [backups]: names, [root]: daily };
  const own: string[] = [];
  const f = fixture(entries, {
    [join(backups, 'fallback-z')]: cutoff - 1,
    [join(backups, 'fallback-a')]: cutoff,
    [join(root, 'client-z')]: cutoff - 1,
    [join(root, 'snapshot-USD-1.json')]: cutoff - 1,
    [join(root, 'client-boundary')]: cutoff,
    [join(root, 'snapshot-CLP-2.json')]: cutoff + 1,
    [join(root, 'client-a')]: cutoff - 2,
  });
  // The adapter/application must retain the live collection, not snapshot it.
  own.push(join(root, 'client-owned'));
  const before = structuredClone({ entries, own });
  assert.deepEqual(await collectCleanupCandidates(f.port, root, own, now), {
    localBackupsToDelete: [join(backups, 'fallback-z'), join(backups, `${cutoff - 1}-USD`)],
    staleClientsToDelete: [join(root, 'client-z'), join(root, 'client-a')],
    staleSnapshotsToDelete: [join(root, 'snapshot-USD-1.json')],
  });
  assert.deepEqual(f.calls, [
    `exists:${backups}`, `read:${backups}`, `stat:${join(backups, 'fallback-z')}`, `stat:${join(backups, 'fallback-a')}`,
    `exists:${root}`, `read:${root}`, ...['client-z', 'snapshot-USD-1.json', 'client-boundary', 'snapshot-CLP-2.json', 'client-a'].map(n => `stat:${join(root, n)}`),
  ]);
  assert.deepEqual({ entries, own }, before);
});

test('missing roots are lazy and stat/read failures propagate before later observations', async () => {
  const absent = fixture({});
  assert.deepEqual(await collectCleanupCandidates(absent.port, root, [], now), {
    localBackupsToDelete: [], staleClientsToDelete: [], staleSnapshotsToDelete: [],
  });
  assert.deepEqual(absent.calls, [`exists:${join(root, 'backups')}`, `exists:${root}`]);
  assert.deepEqual(await collectDriveRotationCandidates(absent.port, '/days', '/months'), { dailyToDelete: [], monthlyToDelete: [] });
  assert.deepEqual(absent.calls.slice(2), ['exists:/days', 'exists:/months']);
  for (const operation of ['read', 'stat']) {
    const calls: string[] = [];
    const error = new Error(operation);
    const port: BackupInventoryPort = {
      exists(path) { calls.push(path); return true; },
      async readdir() { if (operation === 'read') throw error; return ['fallback']; },
      async stat() { throw error; },
    };
    await assert.rejects(collectCleanupCandidates(port, root, [], now), e => e === error);
    assert.deepEqual(calls, [join(root, 'backups')]);
    calls.length = 0;
    if (operation === 'read') {
      await assert.rejects(collectDriveRotationCandidates(port, '/days', '/months'), e => e === error);
      assert.deepEqual(calls, ['/days']);
    }
  }
});

test('rotation sorts date-shaped names only, defaults to 30/12, never stats or mutates directory lists', async () => {
  const days = Array.from({ length: 32 }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`).reverse();
  const months = Array.from({ length: 14 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`).reverse();
  // Names are syntactic, not calendar validation; even regular files count.
  days.push('.2020-01-01', '2020-1-01', 'unrelated');
  months.push('2020-1', '.2020-01');
  const entries = { '/days': days, '/months': months };
  const before = structuredClone(entries);
  const f = fixture(entries);
  assert.deepEqual(await collectDriveRotationCandidates(f.port, '/days', '/months'), {
    dailyToDelete: ['/days/2026-10-01', '/days/2026-10-02'],
    monthlyToDelete: ['/months/2026-01', '/months/2026-02'],
  });
  assert.deepEqual(f.calls, ['exists:/days', 'read:/days', 'exists:/months', 'read:/months']);
  assert.deepEqual(entries, before);
  assert.deepEqual(await collectDriveRotationCandidates(f.port, '/days', '/months', 32, 14), { dailyToDelete: [], monthlyToDelete: [] });
  assert.deepEqual(await collectDriveRotationCandidates(f.port, '/days', '/months', 31, 13), {
    dailyToDelete: ['/days/2026-10-01'], monthlyToDelete: ['/months/2026-01'],
  });
});
