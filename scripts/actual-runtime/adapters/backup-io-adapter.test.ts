import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackupIO } from './backup-io-adapter.ts';
import type { BackupIOPrimitives, BackupApi } from './backup-io-adapter.ts';

function fixture() {
  const events: unknown[] = [];
  const clients = ['existing-client'];
  let token: string | undefined = ' token ';
  let budgets: Record<string, { syncId: string }> = { USD: { syncId: 'usd' }, CLP: { syncId: 'clp' } };
  let output = '';
  const api: BackupApi = {
    async init(opts) { events.push(['init', opts, [...clients]]); },
    async downloadBudget(id) { events.push(['download', id]); },
    async exportBudget() { events.push('export'); return Buffer.from('zip'); },
    async shutdown() { events.push('shutdown'); },
  };
  const primitives: BackupIOPrimitives = {
    readSessionToken() { events.push('token'); return token; },
    exists(path) { events.push(['exists', path]); return !path.startsWith('/dest'); },
    exec(file, args, options) { events.push(['exec', file, args, options]); return output; },
    async importApi(path) { events.push(['import', path]); return api; },
    async mkdtemp(prefix) { events.push(['mkdtemp', prefix]); return `${prefix}${clients.length}`; },
    async writeFile(path, data, options) { events.push(['write', path, data, options]); },
  };
  const io = createBackupIO({ apiPath: 'file:///entry/sdk.js', dailyDir: '/daily', serverURL: 'http://synthetic',
    budgets: () => { events.push('budgets'); return budgets; }, temporaryClients: clients }, primitives);
  return { io, primitives, api, events, clients, setToken(value: string | undefined) { token = value; },
    setOutput(value: string) { output = value; }, setBudgets(value: typeof budgets) { budgets = value; } };
}

const utf8 = { encoding: 'utf8' };
const security = ['exec', '/usr/bin/security',
  ['find-generic-password', '-a', 'actual-server', '-s', 'actual-budget-session-token', '-w'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }];

test('token reads live environment every call; truthiness precedes trimming; exact stubbed fallback and raw error', () => {
  const f = fixture();
  assert.equal(f.io.getSessionToken(), 'token');
  f.setToken('   ');
  assert.equal(f.io.getSessionToken(), '');
  f.setOutput(' fallback\n');
  for (const value of ['', undefined]) { f.setToken(value); assert.equal(f.io.getSessionToken(), 'fallback'); }
  assert.deepEqual(f.events, ['token', 'token', 'token', 'token', 'token', security, 'token', security]);
  const error = new Error('synthetic security failure');
  f.primitives.exec = () => { throw error; };
  assert.throws(() => f.io.getSessionToken(), e => e === error);
  assert.deepEqual(f.clients, ['existing-client']);
});

test('truthy token lookup rereads the live value, including changed, undefined and empty second reads', () => {
  const outcomes: unknown[] = [];
  for (const second of [' second ', undefined, '']) {
    const f = fixture();
    const values = [' first ', second];
    let reads = 0;
    f.primitives.readSessionToken = () => { f.events.push('token'); return values[reads++]; };
    let outcome: unknown;
    try { outcome = f.io.getSessionToken(); }
    catch (error) {
      assert.ok(error instanceof TypeError);
      outcome = { name: error.name, message: error.message };
    }
    outcomes.push({ outcome, reads, events: f.events, clients: f.clients });
  }
  assert.deepEqual(outcomes, [
    { outcome: 'second', reads: 2, events: ['token', 'token'], clients: ['existing-client'] },
    { outcome: { name: 'TypeError', message: "Cannot read properties of undefined (reading 'trim')" },
      reads: 2, events: ['token', 'token'], clients: ['existing-client'] },
    { outcome: '', reads: 2, events: ['token', 'token'], clients: ['existing-client'] },
  ]);
});

test('vacuum preserves full paths, quoting, SQL order and integrity trimming', () => {
  const f = fixture();
  f.setOutput(' ok\n');
  f.io.sqliteVacuumInto('/source/db.sqlite', "/dest/it's.sqlite");
  assert.deepEqual(f.events, [['exists', '/source/db.sqlite'], ['exists', "/dest/it's.sqlite"],
    ['exec', '/usr/bin/sqlite3', ['/source/db.sqlite', "VACUUM INTO '/dest/it''s.sqlite';"], utf8],
    ['exec', '/usr/bin/sqlite3', ["/dest/it's.sqlite", 'PRAGMA integrity_check;'], utf8]]);
});

test('vacuum rejects missing source/existing destination before execution; exact integrity error and raw process errors', () => {
  const f = fixture();
  f.primitives.exists = path => { f.events.push(['exists', path]); return false; };
  assert.throws(() => f.io.sqliteVacuumInto('/missing', '/dest'), { message: 'Missing SQLite file: /missing' });
  assert.deepEqual(f.events, [['exists', '/missing']]);
  f.events.length = 0;
  f.primitives.exists = path => { f.events.push(['exists', path]); return true; };
  assert.throws(() => f.io.sqliteVacuumInto('/source', '/dest'), { message: 'Destination SQLite file already exists: /dest' });
  assert.deepEqual(f.events, [['exists', '/source'], ['exists', '/dest']]);
  f.primitives.exists = path => path === '/source';
  f.setOutput(' corrupt\n');
  assert.throws(() => f.io.sqliteVacuumInto('/source', '/dest'), e => e instanceof Error &&
    e.message === "SQLite integrity check failed for /dest: corrupt\n\n'corrupt' !== 'ok'\n");
  for (const failingCall of [1, 2]) {
    let calls = 0;
    const error = new Error(`sqlite failure ${failingCall}`);
    f.primitives.exec = () => { if (++calls === failingCall) throw error; return 'ok'; };
    assert.throws(() => f.io.sqliteVacuumInto('/source', '/dest'), e => e === error);
    assert.equal(calls, failingCall);
  }
  assert.deepEqual(f.clients, ['existing-client']);
});

test('active files retain group order/quotes, exact JSON argv, trimmed JSON and empty output', () => {
  const f = fixture();
  const rows = [{ id: 'file', group_id: "b'b", name: 'Synthetic' }];
  f.setOutput(` \n${JSON.stringify(rows)}\n`);
  assert.deepEqual(f.io.resolveActiveFileIds('/full/account.sqlite', ["b'b", 'a']), rows);
  assert.deepEqual(f.events, [['exists', '/full/account.sqlite'], ['exec', '/usr/bin/sqlite3',
    ['-json', '/full/account.sqlite', "SELECT id, group_id, name FROM files WHERE deleted = 0 AND group_id IN ('b''b','a');"], utf8]]);
  f.setOutput(' \n');
  assert.deepEqual(f.io.resolveActiveFileIds('/full/account.sqlite', []), []);
  assert.deepEqual(f.events.at(-1), ['exec', '/usr/bin/sqlite3', ['-json', '/full/account.sqlite',
    'SELECT id, group_id, name FROM files WHERE deleted = 0 AND group_id IN ();'], utf8]);
});

test('active files preserve missing-file assertion, raw process exception and JSON parse exception', () => {
  const f = fixture();
  f.primitives.exists = () => false;
  assert.throws(() => f.io.resolveActiveFileIds('/missing', ['a']), { message: 'Missing account.sqlite at /missing' });
  assert.deepEqual(f.events, []);
  f.primitives.exists = () => true;
  f.setOutput('{bad');
  let expected: unknown;
  try { JSON.parse('{bad'); } catch (e) { expected = e; }
  assert.throws(() => f.io.resolveActiveFileIds('/account', ['a']), e => e instanceof SyntaxError &&
    expected instanceof SyntaxError && e.message === expected.message);
  const error = new Error('synthetic query failure');
  f.primitives.exec = () => { throw error; };
  assert.throws(() => f.io.resolveActiveFileIds('/account', ['a']), e => e === error);
  assert.deepEqual(f.clients, ['existing-client']);
});

test('SDK import precedes live token/budgets; original client array registers before init; ordered writes and shutdown', async () => {
  const f = fixture();
  f.primitives.importApi = async path => {
    f.events.push(['import', path]); f.setToken(' updated ');
    f.setBudgets({ EUR: { syncId: 'eur' }, CLP: { syncId: 'clp' } }); return f.api;
  };
  await f.io.exportActiveBudgets('/target');
  assert.deepEqual(f.events, [['import', 'file:///entry/sdk.js'], 'token', 'token', 'budgets',
    ['mkdtemp', '/daily/client-backup-'],
    ['init', { serverURL: 'http://synthetic', sessionToken: 'updated', dataDir: '/daily/client-backup-1' }, ['existing-client', '/daily/client-backup-1']],
    ['download', 'eur'], 'export', ['write', '/target/Finanzas-EUR.zip', Buffer.from('zip'), { mode: 0o600 }], 'shutdown',
    ['mkdtemp', '/daily/client-backup-'],
    ['init', { serverURL: 'http://synthetic', sessionToken: 'updated', dataDir: '/daily/client-backup-2' }, ['existing-client', '/daily/client-backup-1', '/daily/client-backup-2']],
    ['download', 'clp'], 'export', ['write', '/target/Finanzas-CLP.zip', Buffer.from('zip'), { mode: 0o600 }], 'shutdown']);
  assert.deepEqual(f.clients, ['existing-client', '/daily/client-backup-1', '/daily/client-backup-2']);
  f.events.length = 0;
  f.primitives.importApi = async path => { f.events.push(['import', path]); return f.api; };
  f.setBudgets({});
  await f.io.exportActiveBudgets('/target');
  assert.deepEqual(f.events, [['import', 'file:///entry/sdk.js'], 'token', 'token', 'budgets']);
});

for (const stage of ['import', 'token', 'mkdtemp', 'init', 'download', 'export', 'write', 'shutdown']) {
  test(`SDK ${stage} failure retains exact prefix, raw error and baseline shutdown boundary`, async () => {
    const f = fixture();
    const error = new Error(`synthetic ${stage}`);
    const fail = () => { f.events.push(stage); throw error; };
    const prefix: unknown[] = [['import', 'file:///entry/sdk.js'], 'token', 'token', 'budgets', ['mkdtemp', '/daily/client-backup-'],
      ['init', { serverURL: 'http://synthetic', sessionToken: 'token', dataDir: '/daily/client-backup-1' }, ['existing-client', '/daily/client-backup-1']],
      ['download', 'usd'], 'export', ['write', '/target/Finanzas-USD.zip', Buffer.from('zip'), { mode: 0o600 }], 'shutdown'];
    const index = { import: 0, token: 1, mkdtemp: 4, init: 5, download: 6, export: 7, write: 8, shutdown: 9 }[stage]!;
    if (stage === 'import') f.primitives.importApi = fail;
    if (stage === 'token') f.primitives.readSessionToken = fail;
    if (stage === 'mkdtemp') f.primitives.mkdtemp = fail;
    if (stage === 'init') f.api.init = fail;
    if (stage === 'download') f.api.downloadBudget = fail;
    if (stage === 'export') f.api.exportBudget = fail;
    if (stage === 'write') f.primitives.writeFile = fail;
    if (stage === 'shutdown') f.api.shutdown = fail;
    await assert.rejects(f.io.exportActiveBudgets('/target'), e => e === error);
    assert.deepEqual(f.events, [...prefix.slice(0, index), stage, ...(['download', 'export', 'write'].includes(stage) ? ['shutdown'] : [])]);
    assert.deepEqual(f.clients, index >= 5 ? ['existing-client', '/daily/client-backup-1'] : ['existing-client']);
  });
}

test('shutdown failure overrides download failure exactly as the original finally', async () => {
  const f = fixture();
  const error = new Error('shutdown');
  f.api.downloadBudget = async () => { f.events.push('download'); throw new Error('download'); };
  f.api.shutdown = async () => { f.events.push('shutdown'); throw error; };
  await assert.rejects(f.io.exportActiveBudgets('/target'), e => e === error);
  assert.deepEqual(f.events.slice(-2), ['download', 'shutdown']);
  assert.deepEqual(f.clients, ['existing-client', '/daily/client-backup-1']);
});
