import test from 'node:test';
import assert from 'node:assert/strict';
import { runBackup } from './backup-operations.ts';
import type { BackupPorts } from './backup-operations.ts';

const day = '/dest/daily/2026-10-21';
const month = '/dest/monthly/2026-10';
const stage = `${day}.tmp-42`;
const config = { dailyDir: '/daily', serverDataDir: '/data', serverFilesDir: '/server', userFilesDir: '/user', backupDest: '/dest' };
const options = { commit: true, force: false, dateStr: '2026-10-21' };
const marker = Buffer.from(' { "lastRun": "a.js", "migrations": [1] }\n');
const files = [{ id: 'one', group_id: 'B', name: 'first' }, { id: 'absent', group_id: 'A', name: 'second' }];
const relativeFiles = ['data/.migrate', 'Finanzas-CLP.zip', 'Finanzas-USD.zip', 'state.json', 'server-files/account.sqlite', 'user-files/group-B.sqlite', 'user-files/group-A.sqlite', 'user-files/file-one.blob'];
const prefix = ['acquire', 'budgets', 'resolve:/server/account.sqlite:B,A', 'cleanup:1792627199000', 'mkdir:/dest/daily', 'mkdir:/dest/monthly'];
const staging = [`mkdir:${stage}/server-files`, `mkdir:${stage}/user-files`];
const body = ['read:/data/.migrate', `mkdir:${stage}/data`, `write:${stage}/data/.migrate`, `export:${stage}`, `copy:/daily/state.json:${stage}/state.json`, `sqlite:/server/account.sqlite:${stage}/server-files/account.sqlite`, `sqlite:/user/group-B.sqlite:${stage}/user-files/group-B.sqlite`, `sqlite:/user/group-A.sqlite:${stage}/user-files/group-A.sqlite`, `copy:/user/file-one.blob:${stage}/user-files/file-one.blob`, `manifest:${stage}:2026-10-21`, `write:${stage}/manifest.json`, `cp:${stage}:${day}`];
const expectedCommit = { mode: 'commit', date: '2026-10-21', created: true, monthlyCreated: true, waitedForIdleMs: 17, proceededWithActiveRun: false, dailyDir: day, monthlyDir: month, prunedLocal: { backups: 0, staleClients: 0, staleSnapshots: 0 }, rotatedDrive: { daily: 0, monthly: 0 } };

function fixture() {
  const calls: string[] = [];
  const existing = new Set(['/daily/state.json', '/user/group-B.sqlite', '/user/group-A.sqlite', '/user/file-one.blob']);
  const writes = new Map<string, string | Uint8Array>();
  const failure = new Error('raw port failure');
  const failAt = new Set<string>();
  let bytes: Buffer = marker;
  function record(event: string) { calls.push(event); if (failAt.has(event)) throw failure; }
  const ports: BackupPorts = {
    owner: {
      async acquire() { assert.equal(this, ports.owner); record('acquire'); return { waitedForIdleMs: 17, proceededWithActiveRun: false }; },
      async isBusy() { assert.equal(this, ports.owner); record('busy'); return true; },
    },
    budgets() { record('budgets'); return { USD: { syncId: 'B' }, CLP: { syncId: 'A' } }; },
    resolveActiveFileIds(path, ids) { record(`resolve:${path}:${ids}`); return files; },
    async collectCleanupCandidates(time) { record(`cleanup:${time}`); return { localBackupsToDelete: ['old'], staleClientsToDelete: ['client', 'other'], staleSnapshotsToDelete: [] }; },
    async collectDriveRotationCandidates(daily, monthly, days, months) { record(`rotation:${daily}:${monthly}:${days}:${months}`); return { dailyToDelete: ['old-day'], monthlyToDelete: ['old-month'] }; },
    async exportActiveBudgets(path) { record(`export:${path}`); },
    sqliteVacuumInto(src, dest) { record(`sqlite:${src}:${dest}`); },
    async buildManifest(path, date, relative) { record(`manifest:${path}:${date}`); assert.deepEqual(relative, relativeFiles); return { version: 1, date }; },
    join: (...parts) => parts.join('/'), now: () => 42,
    exists: path => existing.has(path),
    async mkdir(path, opts) { assert.deepEqual(opts, { recursive: true, mode: 0o700 }); record(`mkdir:${path}`); existing.add(path); },
    async readFile(path) { record(`read:${path}`); return bytes; },
    async writeFile(path, data, opts) { assert.deepEqual(opts, { mode: 0o600 }); record(`write:${path}`); writes.set(path, data); },
    async copyFile(src, dest) { record(`copy:${src}:${dest}`); },
    async cp(src, dest, opts) { assert.deepEqual(opts, { recursive: true }); existing.add(dest); record(`cp:${src}:${dest}`); },
    async rm(path, opts) { assert.deepEqual(opts, { recursive: true, force: true }); record(`rm:${path}`); },
  };
  return { ports, calls, existing, writes, failure, failAt, setMarker(value: Buffer) { bytes = value; } };
}

test('preview preserves exact result/property order and reads inventory without destination writes', async () => {
  const f = fixture();
  const before = [...f.existing];
  const result = await runBackup(config, f.ports, { ...options, commit: false });
  assert.equal(JSON.stringify(result), JSON.stringify({ mode: 'dry-run', date: '2026-10-21', targetDailyDir: day, targetMonthlyDir: month, activeFiles: files, cleanup: { localBackupsCount: 1, staleClientsCount: 2, staleSnapshotsCount: 0 }, rotation: { dailyToDelete: ['old-day'], monthlyToDelete: ['old-month'] } }));
  assert.deepEqual(f.calls, ['busy', 'budgets', 'resolve:/server/account.sqlite:B,A', 'cleanup:1792627199000', 'rotation:/dest/daily:/dest/monthly:30:12']);
  assert.deepEqual([...f.existing], before); assert.equal(f.writes.size, 0);
});

test('commit preserves ordered ports, raw marker bytes, manifest formatting and zero pruning', async () => {
  const f = fixture();
  assert.equal(JSON.stringify(await runBackup(config, f.ports, options)), JSON.stringify(expectedCommit));
  assert.deepEqual(f.calls, [...prefix, ...staging, ...body, `rm:${stage}`, `cp:${day}:${month}`]);
  assert.equal(f.writes.get(`${stage}/data/.migrate`), marker);
  assert.equal(f.writes.get(`${stage}/manifest.json`), '{\n  "version": 1,\n  "date": "2026-10-21"\n}\n');
});

test('invalid date precedes owner and every read/write', async () => {
  const f = fixture();
  await assert.rejects(runBackup(config, f.ports, { ...options, dateStr: 'bad' }), { message: 'Invalid --date: bad' });
  assert.deepEqual(f.calls, []); assert.equal(f.writes.size, 0);
});

for (const [name, bytes, diagnostic] of [
  ['JSON', Buffer.from('{'), 'parse'],
  ['lastRun', Buffer.from('{"lastRun":"","migrations":[1]}'), "assert(typeof migration.lastRun === 'string' && migration.lastRun.length > 0)"],
  ['migrations', Buffer.from('{"lastRun":"a","migrations":[]}'), 'assert(Array.isArray(migration.migrations) && migration.migrations.length > 0)'],
] as const) {
  test(`marker ${name} wraps original cause and cleans staging only`, async () => {
    const f = fixture(); f.setMarker(bytes);
    await assert.rejects(runBackup(config, f.ports, options), (error: Error & { cause?: unknown }) => {
      assert.equal(error.message, 'Missing or invalid Actual server migration marker');
      assert.ok(error.cause instanceof Error);
      if (diagnostic === 'parse') assert.ok(error.cause instanceof SyntaxError);
      else assert.equal(error.cause.message, `The expression evaluated to a falsy value:\n\n  ${diagnostic}\n`);
      return true;
    });
    assert.deepEqual(f.calls, [...prefix, ...staging, 'read:/data/.migrate', `rm:${stage}`]);
    assert.equal(f.writes.size, 0); assert.ok(!f.existing.has(day));
  });
}

test('marker read wraps the identical raw cause', async () => {
  const f = fixture(); f.failAt.add('read:/data/.migrate');
  await assert.rejects(runBackup(config, f.ports, options), (error: Error & { cause?: unknown }) => {
    assert.equal(error.message, 'Missing or invalid Actual server migration marker'); assert.equal(error.cause, f.failure); return true;
  });
  assert.deepEqual(f.calls, [...prefix, ...staging, 'read:/data/.migrate', `rm:${stage}`]);
});

for (const [event, expected] of [
  ...prefix.map((event, i) => [event, prefix.slice(0, i + 1)] as const),
  ...staging.map((event, i) => [event, [...prefix, ...staging.slice(0, i + 1)]] as const),
  ...body.slice(1).map((event, i) => [event, [...prefix, ...staging, ...body.slice(0, i + 2), `rm:${stage}`]] as const),
  [`rm:${stage}`, [...prefix, ...staging, ...body, `rm:${stage}`]],
  [`cp:${day}:${month}`, [...prefix, ...staging, ...body, `rm:${stage}`, `cp:${day}:${month}`]],
] as const) {
  test(`raw failure order: ${event}`, async () => {
    const f = fixture(); f.failAt.add(event);
    await assert.rejects(runBackup(config, f.ports, options), error => error === f.failure);
    assert.deepEqual(f.calls, expected);
    assert.equal(f.existing.has(day), event === `cp:${stage}:${day}` || event === `rm:${stage}` || event === `cp:${day}:${month}`);
  });
}

test('staging cleanup failure overrides export error and prevents monthly promotion', async () => {
  const f = fixture(); const cleanupError = new Error('cleanup overrides');
  f.failAt.add(`export:${stage}`);
  f.ports.rm = async () => { f.calls.push(`rm:${stage}`); throw cleanupError; };
  await assert.rejects(runBackup(config, f.ports, options), error => error === cleanupError);
  assert.deepEqual(f.calls, [...prefix, ...staging, ...body.slice(0, 4), `rm:${stage}`]);
});

for (const [existing, force, message] of [
  [day, true, 'Refusing to overwrite existing backup'], [month, true, 'Refusing to overwrite existing backup'],
  [day, false, 'Existing daily backup incomplete'], [month, false, 'Existing monthly backup incomplete'],
] as const) {
  test(`guard preserves partial directories: ${existing}, force=${force}`, async () => {
    const f = fixture(); f.existing.add(existing);
    await assert.rejects(runBackup(config, f.ports, { ...options, force }), { message });
    assert.deepEqual(f.calls, prefix); assert.ok(f.existing.has(existing));
    assert.ok(f.existing.has('/dest/daily')); assert.ok(f.existing.has('/dest/monthly')); assert.equal(f.writes.size, 0);
  });
}

for (const monthlyExists of [false, true]) {
  test(`existing daily manifest skips exports, monthly exists=${monthlyExists}`, async () => {
    const f = fixture(); f.existing.add(day); f.existing.add(`${day}/manifest.json`);
    if (monthlyExists) { f.existing.add(month); f.existing.add(`${month}/manifest.json`); }
    assert.equal(JSON.stringify(await runBackup(config, f.ports, options)), JSON.stringify({ ...expectedCommit, created: false, monthlyCreated: !monthlyExists }));
    assert.deepEqual(f.calls, [...prefix, ...monthlyExists ? [] : [`cp:${day}:${month}`]]); assert.equal(f.writes.size, 0);
  });
}

test('missing state and group retain exact assertions after export, with staging cleanup', async () => {
  for (const [path, message, count] of [['/daily/state.json', 'Missing state.json at /daily/state.json', 4], ['/user/group-B.sqlite', 'Missing group-B.sqlite in /user', 6]] as const) {
    const f = fixture(); f.existing.delete(path);
    await assert.rejects(runBackup(config, f.ports, options), { message });
    assert.deepEqual(f.calls, [...prefix, ...staging, ...body.slice(0, count), `rm:${stage}`]);
    assert.ok(!f.existing.has(day));
  }
});
