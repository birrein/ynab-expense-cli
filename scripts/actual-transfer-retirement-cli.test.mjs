import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

test('historical transfer retirement rejects an unsupported budget before state or Actual access', async t => {
  const tempRoot = await realpath(tmpdir());
  const root = await mkdtemp(join(tempRoot, 'actual-transfer-retirement-cli-'));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home'), scratch = join(root, 'tmp'), cache = join(root, 'cache');
  await Promise.all([mkdir(home), mkdir(scratch), mkdir(cache)]);
  const state = join(root, 'state.json'), candidateFile = join(root, 'candidate.json');
  const stateBytes = '{}';
  await writeFile(state, stateBytes);
  await writeFile(candidateFile, JSON.stringify({ historicalTransferRetirement: true, currency: 'NOT_A_BUDGET' }));
  const entry = fileURLToPath(new URL('./actual-runtime/actual-daily.ts', import.meta.url));
  const result = spawnSync(process.execPath, [entry, 'plan', '--file', candidateFile], {
    encoding: 'utf8', timeout: 4000,
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: scratch, NODE_COMPILE_CACHE: cache,
      NO_UPDATE_NOTIFIER: '1', ACTUAL_DAILY_DIR: root },
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'Unsupported budget\n');
  assert.equal(await readFile(state, 'utf8'), stateBytes);
  assert.deepEqual((await readdir(root)).sort(), ['cache', 'candidate.json', 'home', 'state.json', 'tmp']);
});
