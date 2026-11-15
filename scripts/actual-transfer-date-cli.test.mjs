import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

test('unsupported historical transfer-date budget fails safely through public plan and apply commands', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'actual-transfer-date-cli-'));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home'), cache = join(root, 'cache');
  await Promise.all([mkdir(home), mkdir(cache)]);
  const state = join(root, 'state.json'), candidateFile = join(root, 'candidate.json');
  const stateBytes = JSON.stringify({ activeRun: { id: 'synthetic-run' } });
  await writeFile(state, stateBytes);
  await writeFile(candidateFile, JSON.stringify({ historicalTransferDateCorrection: true, currency: 'NOT_A_BUDGET' }));
  const entry = fileURLToPath(new URL('./actual-runtime/actual-daily.ts', import.meta.url));
  const common = {
    encoding: 'utf8', timeout: 10000,
    env: { ...process.env, HOME: home, NODE_COMPILE_CACHE: cache, NO_UPDATE_NOTIFIER: '1', ACTUAL_DAILY_DIR: root },
  };
  for (const args of [
    ['plan', '--file', candidateFile],
    ['apply', '--file', candidateFile, '--run-id', 'synthetic-run', '--commit'],
  ]) {
    const result = spawnSync(process.execPath, [entry, ...args], common);
    assert.equal(result.status, 1, `${args[0]} exit status`);
    assert.equal(result.stdout, '', `${args[0]} stdout`);
    assert.equal(result.stderr, 'The expression evaluated to a falsy value:\n\n  assert(Object.hasOwn(BUDGETS,p.currency))\n\n', `${args[0]} stderr`);
    assert.equal(await readFile(state, 'utf8'), stateBytes, `${args[0]} state bytes`);
    assert.deepEqual((await readdir(root)).sort(), ['cache', 'candidate.json', 'home', 'state.json'], `${args[0]} must leave no lock, client, or backup artifacts`);
  }
});
