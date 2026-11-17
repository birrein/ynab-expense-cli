import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as facade from './actual-installment-series-date.mjs';
import { classifySeriesDates } from './actual-runtime/domain/installment-series-date-policy.ts';
import { amendSeriesDates } from './actual-runtime/application/installment-series-date-operations.ts';
import { validateCandidate } from './actual-daily-policy.mjs';

const dailyEntry = fileURLToPath(new URL('./actual-runtime/actual-daily.ts', import.meta.url));
const recoveryCandidate = {
  recoverInstallmentSeriesAudit: true,
  currency: 'CLP',
  purchaseMessageId: 'synthetic-recovery-case',
  originalCandidate: { historicalInstallmentSeriesDateCorrection: true },
};

test('the public facade keeps classifier and amendment identities but retires manual recovery', () => {
  assert.equal(facade.classifySeriesDates, classifySeriesDates);
  assert.equal(facade.amendSeriesDates, amendSeriesDates);
  assert.equal(facade.recoverSeriesAudit, undefined);
});

test('ordinary public candidate validation rejects the retired shape through its existing fallback', () => {
  assert.throws(() => validateCandidate(recoveryCandidate), {
    name: 'AssertionError',
    message: 'Invalid date',
  });
});

test('daily plan and apply reject the retired shape without touching ledger or backups', async t => {
  const tempRoot = await realpath(tmpdir());
  const inheritedTmpdir = process.env.TMPDIR;
  const root = await mkdtemp(join(tempRoot, 'actual-series-recovery-retirement-'));
  assert.equal(await realpath(root), root);
  const rootRelative = relative(tempRoot, root);
  assert(rootRelative && rootRelative !== '..' && !rootRelative.startsWith(`..${sep}`));
  assert.equal(process.env.TMPDIR, inheritedTmpdir);
  t.diagnostic(`synthetic scratch intentionally retained (cleanup is not authorized): ${root}`);

  const backup = join(root, 'backups', '1234567890-CLP');
  await mkdir(backup, { recursive: true });
  const state = {
    activeRun: { id: 'synthetic-valid-lease', windows: { daily: { from: '2026-01-01', to: '2026-01-01' } } },
    records: { seed: { count: 7, retained: true } },
    runs: [{ id: 'prior-run', counter: 3 }],
    historicalInstallmentSeriesDateCorrections: {
      'synthetic-recovery-case': { status: 'pending', backup, candidate: { retained: true } },
    },
  };
  const stateBytes = JSON.stringify(state);
  const candidateBytes = JSON.stringify(recoveryCandidate);
  const backupFiles = new Map([
    ['budget.zip', Buffer.from([0, 1, 2, 255])],
    ['before.json', Buffer.from('{"transactions":[{"id":"seed"}]}\n')],
    ['installment-series-dates.json', Buffer.from('{"candidate":{"retained":true}}\n')],
  ]);
  await writeFile(join(root, 'state.json'), stateBytes);
  const candidatePath = join(root, 'candidate.json');
  await writeFile(candidatePath, candidateBytes);
  for (const [name, bytes] of backupFiles) await writeFile(join(backup, name), bytes);

  async function backupSnapshot() {
    const names = (await readdir(backup)).sort();
    const snapshot = [];
    for (const name of names) {
      const path = join(backup, name);
      assert.equal((await lstat(path)).isSymbolicLink(), false);
      snapshot.push([name, await readFile(path)]);
    }
    return snapshot;
  }
  const expectedBackup = await backupSnapshot();
  const expectedRootEntries = ['backups', 'candidate.json', 'state.json'];

  for (const args of [
    ['plan', '--file', candidatePath],
    ['apply', '--file', candidatePath, '--run-id', 'synthetic-valid-lease', '--commit'],
  ]) {
    const result = spawnSync(process.execPath, [dailyEntry, ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ACTUAL_DAILY_DIR: root },
    });
    assert.equal(result.status, 1, `${args[0]} should reject the retired recovery candidate`);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'Invalid date\n');
    assert.equal(await readFile(join(root, 'state.json'), 'utf8'), stateBytes);
    assert.equal(await readFile(candidatePath, 'utf8'), candidateBytes);
    assert.deepEqual(await backupSnapshot(), expectedBackup);
    assert.deepEqual((await readdir(root)).sort(), expectedRootEntries);
  }
});
