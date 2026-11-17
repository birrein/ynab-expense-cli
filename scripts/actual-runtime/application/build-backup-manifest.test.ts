import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBackupManifest } from './build-backup-manifest.ts';
import { createBackupManifest, sha256File } from '../adapters/backup-manifest-adapter.ts';

const timestamp = '2026-10-21T12:34:56.789Z';

test('adapter hashes binary bytes and empty files without text conversion, and composes the three-argument helper', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'actual-manifest-test-'));
  try {
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    await writeFile(join(root, 'binary.blob'), bytes);
    await writeFile(join(root, 'empty.zip'), Buffer.alloc(0));
    const binary = { size: 256, sha256: '40aff2e9d2d8922e47afd4648e6967497158785fbd1da870e7110266bf944880' };
    const empty = { size: 0, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' };
    assert.deepEqual(await sha256File(join(root, 'binary.blob')), binary);
    assert.deepEqual(await sha256File(join(root, 'empty.zip')), empty);
    const budgets = { USD: { syncId: 'synthetic-usd' }, CLP: { syncId: 'synthetic-clp' } };
    const buildManifest = createBackupManifest(() => budgets);
    assert.equal(buildManifest.length, 3);
    const paths = ['empty.zip', 'binary.blob'];
    const before = Date.now();
    const manifest = await buildManifest(root, '2026-10-21', paths);
    const after = Date.now();
    assert.deepEqual(paths, ['binary.blob', 'empty.zip']);
    assert.equal(manifest.budgets, budgets);
    assert.deepEqual(Object.keys(manifest), ['version', 'date', 'createdAt', 'budgets', 'files']);
    assert.equal(manifest.version, 1);
    assert.equal(manifest.date, '2026-10-21');
    assert.ok(Date.parse(manifest.createdAt) >= before && Date.parse(manifest.createdAt) <= after);
    assert.deepEqual(manifest.files, [{ path: 'binary.blob', ...binary }, { path: 'empty.zip', ...empty }]);
    assert.deepEqual(await readFile(join(root, 'binary.blob')), bytes);
    assert.equal((await readFile(join(root, 'empty.zip'))).length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('assembly sorts the caller array in place, preserves duplicates and awaits each hash before clock and live budgets lookup', async () => {
  const trace: string[] = [];
  const budgets = { USD: { syncId: 'synthetic-usd' }, CLP: { syncId: 'synthetic-clp' } };
  let currentBudgets: Record<string, { syncId: string }> = { old: { syncId: 'old' } };
  let release: () => void = () => { throw new Error('hash not started'); };
  const gate = new Promise<void>(resolve => { release = resolve; });
  const paths = ['z/blob', 'A.zip', 'z/blob'];
  let count = 0;
  const result = buildBackupManifest({
    async sha256File(path) {
      trace.push(`start:${path}`);
      const index = ++count;
      if (index === 1) await gate;
      trace.push(`end:${path}`);
      return { size: index, sha256: `hash-${index}` };
    },
    createdAt() { trace.push('clock'); return timestamp; },
    budgets() { trace.push('budgets'); return currentBudgets; },
  }, '/synthetic', 'unmodified-date', paths);
  assert.deepEqual(paths, ['A.zip', 'z/blob', 'z/blob']);
  assert.deepEqual(trace, [`start:${join('/synthetic', 'A.zip')}`]);
  // Lookup must be deferred, not snapshotted when assembly starts.
  const liveBudgets = budgets;
  currentBudgets = liveBudgets;
  release();
  const manifest = await result;
  assert.deepEqual(trace, paths.flatMap(path => [`start:${join('/synthetic', path)}`, `end:${join('/synthetic', path)}`]).concat('clock', 'budgets'));
  assert.equal(manifest.budgets, liveBudgets);
  assert.deepEqual(Object.keys(manifest.budgets), ['USD', 'CLP']);
  assert.deepEqual(Object.keys(manifest), ['version', 'date', 'createdAt', 'budgets', 'files']);
  for (const entry of manifest.files) assert.deepEqual(Object.keys(entry), ['path', 'size', 'sha256']);
  assert.deepEqual(manifest, {
    version: 1, date: 'unmodified-date', createdAt: timestamp, budgets: liveBudgets,
    files: paths.map((path, i) => ({ path, size: i + 1, sha256: `hash-${i + 1}` })),
  });
});

test('empty manifests still observe clock then budgets once, keeping budgets identity and order', async () => {
  const trace: string[] = [];
  const budgets = { USD: { syncId: 'usd' }, CLP: { syncId: 'clp' } };
  const manifest = await buildBackupManifest({
    async sha256File() { assert.fail('empty input must not hash'); },
    createdAt() { trace.push('clock'); return timestamp; },
    budgets() { trace.push('budgets'); return budgets; },
  }, '/synthetic', '2026-10-21', []);
  assert.deepEqual(trace, ['clock', 'budgets']);
  assert.equal(manifest.budgets, budgets);
  assert.deepEqual(Object.keys(manifest.budgets), ['USD', 'CLP']);
  assert.equal(JSON.stringify(manifest), JSON.stringify({ version: 1, date: '2026-10-21', createdAt: timestamp, budgets, files: [] }));
});

test('hash failures propagate unchanged after sorting, without later hashes, clock, budgets lookup or file mutation', async () => {
  const failure = new Error('synthetic read failure');
  const trace: string[] = [];
  const paths = ['z', 'b', 'a'];
  await assert.rejects(buildBackupManifest({
    async sha256File(path) {
      trace.push(path);
      if (path === join('/synthetic', 'b')) throw failure;
      return { size: 1, sha256: 'first' };
    },
    createdAt() { assert.fail('clock after rejected hash'); },
    budgets() { assert.fail('budgets after rejected hash'); },
  }, '/synthetic', '2026-10-21', paths), error => error === failure);
  assert.deepEqual(paths, ['a', 'b', 'z']);
  assert.deepEqual(trace, [join('/synthetic', 'a'), join('/synthetic', 'b')]);
  const root = await mkdtemp(join(await realpath(tmpdir()), 'actual-manifest-failure-'));
  try {
    await writeFile(join(root, 'a'), Buffer.from([0, 255, 128]));
    const missing = join(root, 'b');
    await assert.rejects(sha256File(missing), { code: 'ENOENT', syscall: 'open', path: missing });
    let lookups = 0;
    const buildManifest = createBackupManifest(() => { lookups++; return {}; });
    const relativePaths = ['z', 'b', 'a'];
    await assert.rejects(buildManifest(root, '2026-10-21', relativePaths), { code: 'ENOENT', syscall: 'open', path: missing });
    assert.equal(lookups, 0);
    assert.deepEqual(relativePaths, ['a', 'b', 'z']);
    assert.deepEqual(await readFile(join(root, 'a')), Buffer.from([0, 255, 128]));
  } finally { await rm(root, { recursive: true, force: true }); }
});
