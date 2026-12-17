import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../actual-daily.ts', import.meta.url));
const noExternalPorts = `data:text/javascript,${encodeURIComponent(`
  import cp from 'node:child_process';
  import net from 'node:net';
  import { registerHooks, syncBuiltinESMExports } from 'node:module';
  const deny = () => { throw Error('Unexpected external I/O'); };
  cp.execFileSync = net.connect = net.createConnection = globalThis.fetch = deny;
  syncBuiltinESMExports();
  registerHooks({ resolve(specifier, context, next) {
    if (specifier.includes('@actual-app/api')) deny();
    return next(specifier, context);
  } });
`)}`;

test('split-child plan checks retired routes and leases before entering the operation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'daily-dispatch-precedence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const statePath = join(root, 'state.json');
  const file = join(root, 'candidate.json');
  const state = '{"activeRun":{"id":"lease"},"records":{"unrelated":{"keep":true}}}';
  await writeFile(statePath, state);
  for (const [candidate, lease, message] of [
    [{ splitChildNoteAmendment: true, historicalDuplicateExpenseRetirement: false }, [], 'Retired historical operation: historicalDuplicateExpenseRetirement'],
    [{ splitChildNoteAmendment: true }, [], '--run-id required'],
    [{ splitChildNoteAmendment: true }, ['--run-id', 'wrong'], 'Run lease missing or owned by another execution'],
  ] as const) {
    const input = JSON.stringify(candidate);
    await writeFile(file, input);
    const r = spawnSync(process.execPath, ['--import', noExternalPorts, entry, 'plan', '--file', file, ...lease], {
      encoding: 'utf8', env: { ACTUAL_DAILY_DIR: root, HOME: root }, timeout: 5000,
    });
    assert.equal(r.error, undefined);
    assert.equal(r.signal, null);
    assert.deepEqual([r.status, r.stdout, r.stderr], [1, '', message + '\n']);
    assert.equal(await readFile(file, 'utf8'), input);
    assert.equal(await readFile(statePath, 'utf8'), state);
    assert.deepEqual((await readdir(root)).sort(), ['candidate.json', 'state.json']);
  }
});
