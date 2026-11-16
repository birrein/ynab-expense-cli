import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('historical credit unsupported budget preserves the observed pre-connect failure and isolated state', () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'actual-historical-credit-cli-'));
  const home = join(root, 'home'), cache = join(root, 'cache'), probes = join(root, 'probes');
  const daily = join(root, 'daily');
  for (const directory of [home, cache, probes, daily]) mkdirSync(directory);
  try {
    const state = join(daily, 'state.json'), candidate = join(daily, 'candidate.json');
    const stateBytes = '{}';
    writeFileSync(state, stateBytes);
    writeFileSync(candidate, JSON.stringify({ historicalCreditTransferConversion: true, currency: 'NOT_A_BUDGET' }));
    const preload = join(root, 'preload.mjs');
    writeFileSync(preload, `import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
const childProcess = createRequire(import.meta.url)('node:child_process');
childProcess.execFileSync = (...args) => { appendFileSync(process.env.PROBE_CREDENTIAL_COUNTER, 'attempt\\n'); throw new Error('credential lookup blocked by test'); };
syncBuiltinESMExports();
registerHooks({ resolve(specifier, context, nextResolve) {
  const resolved = nextResolve(specifier, context);
  if (resolved.url === process.env.PROBE_API_URL) {
    appendFileSync(process.env.PROBE_API_COUNTER, 'attempt\\n');
    return { url: 'data:text/javascript,throw new Error("Actual API import blocked by test")', shortCircuit: true };
  }
  return resolved;
} });
`);
    const apiUrl = new URL('./actual-runtime/node_modules/@actual-app/api/dist/index.js', import.meta.url).href;
    const entry = fileURLToPath(new URL('./actual-runtime/actual-daily.ts', import.meta.url));
    const result = spawnSync(process.execPath, [entry, 'plan', '--file', candidate], {
      encoding: 'utf8', timeout: 10000,
      env: {
        ...process.env, HOME: home, NODE_COMPILE_CACHE: cache, NO_UPDATE_NOTIFIER: '1', ACTUAL_DAILY_DIR: daily,
        NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`].filter(Boolean).join(' '),
        PROBE_API_URL: apiUrl, PROBE_API_COUNTER: join(probes, 'api-import'),
        PROBE_CREDENTIAL_COUNTER: join(probes, 'credential-lookup'),
      },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, "Cannot read properties of undefined (reading 'syncId')\n");
    assert.equal(readFileSync(state, 'utf8'), stateBytes);
    assert.deepEqual(readdirSync(daily).sort(), ['candidate.json', 'state.json']);
    assert.deepEqual(readdirSync(probes), []);
    assert.deepEqual(readdirSync(root).sort(), ['cache', 'daily', 'home', 'preload.mjs', 'probes']);
    assert.equal(existsSync(join(daily, 'write.lock')), false);
    assert.equal(existsSync(join(daily, 'backups')), false);
    assert.equal(readdirSync(daily).some(name => name.startsWith('client-')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
