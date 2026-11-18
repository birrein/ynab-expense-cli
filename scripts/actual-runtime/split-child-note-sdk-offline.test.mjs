import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import dgram from 'node:dgram';
import dns from 'node:dns';
import childProcess from 'node:child_process';
import { writeSplitChildNote } from './adapters/split-child-note-sdk-adapter.ts';

// Install containment before importing the SDK, including its native addon.
// Never use NODE_ENV=test: Actual's test mode has different storage semantics.
async function isolate() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'actual-child-note-sdk-'));
  const home = join(root, 'home'), dataDir = join(root, 'data'), daily = join(root, 'daily');
  for (const dir of [home, dataDir, daily]) await mkdir(dir);
  const savedEnv = { ...process.env };
  for (const key of Object.keys(process.env)) {
    if (/GUARD|CONSENT|PERMISSION/i.test(key)) continue;
    if (/^ACTUAL_|^(SERVER_URL|SESSION_TOKEN|AUTH_TOKEN|YNAB_ACCESS_TOKEN|YNAB_TOKEN|NODE_ENV)$/i.test(key)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home, ACTUAL_DATA_DIR: dataDir, ACTUAL_DOCUMENT_DIR: dataDir,
    ACTUAL_DAILY_DIR: daily,
  });
  const attempts = [], restore = [];
  const deny = label => function () {
    attempts.push(label);
    throw new Error(`Offline SDK fixture denied ${label}`);
  };
  const patch = (object, key, label) => {
    const previous = object[key];
    object[key] = deny(label);
    restore.push(() => { object[key] = previous; });
  };
  for (const [object, keys, label] of [
    [net, ['connect', 'createConnection', 'createServer'], 'network'],
    [net.Socket.prototype, ['connect'], 'network'],
    [tls, ['connect', 'createServer'], 'network'],
    [http, ['request', 'get', 'createServer'], 'network'],
    [https, ['request', 'get', 'createServer'], 'network'],
    [http2, ['connect', 'createServer', 'createSecureServer'], 'network'],
    [dgram, ['createSocket'], 'network'],
    [dns, ['lookup', 'resolve', 'resolve4', 'resolve6'], 'network'],
    [dns.promises, ['lookup', 'resolve', 'resolve4', 'resolve6'], 'network'],
    [childProcess, ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'], 'process/credentials'],
    [globalThis, ['fetch', 'WebSocket'], 'network'],
  ]) for (const key of keys) patch(object, key, label);
  syncBuiltinESMExports();
  const { fromBinary, toBinary, create, SyncRequestSchema, SyncResponseSchema, Timestamp, merkle } =
    await import('./node_modules/@actual-app/crdt/dist/index.js');
  const histories = new Map(), exchanges = [], syncEvents = [];
  globalThis.fetch = async (url, options) => {
    if (url !== 'http://t12.invalid/sync/sync' || options?.method !== 'POST' ||
        new Headers(options.headers).get('Content-Type') !== 'application/actual-sync') {
      return deny('unexpected fetch')();
    }
    const request = fromBinary(SyncRequestSchema, new Uint8Array(options.body));
    assert.equal(request.keyId, '', 'only unencrypted synthetic messages');
    const key = JSON.stringify([request.fileId, request.groupId]);
    if (!histories.has(key)) histories.set(key, new Map());
    const history = histories.get(key);
    for (const envelope of request.messages) {
      assert.ok(Timestamp.parse(envelope.timestamp));
      if (history.has(envelope.timestamp)) assert.deepEqual(envelope, history.get(envelope.timestamp));
      history.set(envelope.timestamp, envelope);
    }
    const timestamps = [...history.keys()].map(value => Timestamp.parse(value));
    // Installed public merkle.build discards insert's returned immutable trie.
    // Fold the same public insert API so the response reflects actual history.
    const tree = timestamps.reduce((trie, timestamp) => merkle.insert(trie, timestamp), merkle.emptyTrie());
    const messages = [...history.values()].filter(e => e.timestamp > request.since)
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    exchanges.push({ sent: request.messages.length, returned: messages.length, stored: history.size });
    return new Response(toBinary(SyncResponseSchema, create(SyncResponseSchema, {
      messages, merkle: JSON.stringify(tree),
    })), { status: 200, headers: { 'Content-Type': 'application/actual-sync' } });
  };
  return {
    root, dataDir, attempts, exchanges, syncEvents,
    restore() {
      for (const undo of restore.reverse()) undo();
      syncBuiltinESMExports();
      for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
      Object.assign(process.env, savedEnv);
    },
  };
}

// Preserve complete public records, including fields this adapter does not know.
// Sorting record lists avoids treating incidental API enumeration order as data.
function ordered(rows) {
  return rows.map(row => row.subtransactions
    ? { ...row, subtransactions: ordered(row.subtransactions) } : row)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
}
async function snapshot(api) {
  const accounts = ordered(await api.getAccounts());
  const transactions = {}, balances = {};
  for (const account of accounts) {
    transactions[account.id] = ordered(await api.getTransactions(account.id, '1900-01-01', '2100-01-01'));
    balances[account.id] = await api.getAccountBalance(account.id);
  }
  const months = (await api.getBudgetMonths()).sort();
  const monthly = {};
  for (const month of months) monthly[month] = await api.getBudgetMonth(month);
  return {
    accounts, transactions, balances, months, monthly,
    accountGroups: ordered(await api.getAccountGroups()),
    categoryGroups: ordered(await api.getCategoryGroups()),
    categories: ordered(await api.getCategories()), payees: ordered(await api.getPayees()),
    rules: ordered(await api.getRules()), schedules: ordered(await api.getSchedules()),
    preferences: await api.getPreferences(),
  };
}

async function seed(api) {
  const account = await api.createAccount({ name: 'Synthetic card', offbudget: false, closed: false });
  const otherAccount = await api.createAccount({ name: 'Synthetic cash', offbudget: false, closed: false });
  const offAccount = await api.createAccount({ name: 'Synthetic external', offbudget: true, closed: false });
  const group = await api.createCategoryGroup({ name: 'Synthetic expenses', is_income: false });
  const categories = [];
  for (const name of ['Cleaning', 'Cycling']) {
    categories.push(await api.createCategory({ name, group_id: group, is_income: false }));
  }
  const payees = [];
  for (const name of ['Synthetic shop', 'Synthetic seller']) payees.push(await api.createPayee({ name }));
  for (const cleared of [false, true]) {
    await api.addTransactions(account, [{
      date: cleared ? '2026-01-15' : '2026-02-15', amount: -7300,
      payee: payees[0], cleared, is_parent: true, notes: `parent ${cleared}`,
      imported_id: `synthetic:parent:${cleared}`, imported_payee: 'Synthetic source',
      subtransactions: [
        { amount: -5100, category: categories[0], payee: payees[0], notes: 'original child\nsource:synthetic:one' },
        { amount: -2200, category: categories[1], payee: payees[1], notes: 'untouched sibling\nsource:synthetic:two' },
      ],
    }], { runTransfers: false, learnCategories: false });
  }
  await api.addTransactions(otherAccount, [{
    date: '2026-01-10', amount: 50000, notes: 'unrelated deposit', imported_id: 'synthetic:deposit',
  }], { runTransfers: false, learnCategories: false });
  const transferPayee = (await api.getPayees()).find(p => p.transfer_acct === otherAccount);
  assert.ok(transferPayee, 'public transfer payee exists');
  await api.addTransactions(account, [{
    date: '2026-02-16', amount: -1000, payee: transferPayee.id,
    notes: 'unrelated transfer', imported_id: 'synthetic:transfer',
  }], { runTransfers: true, learnCategories: false });
  const offPayee = (await api.getPayees()).find(p => p.transfer_acct === offAccount);
  assert.ok(offPayee);
  for (const direction of [-1, 1]) {
    await api.addTransactions(account, [{
      date: '2026-02-17', amount: direction * 7300, cleared: direction > 0,
      payee: payees[0], is_parent: true, notes: `linked parent ${direction}`,
      imported_id: `synthetic:linked:${direction}`,
      subtransactions: [
        { amount: direction * 5100, category: categories[0], payee: offPayee.id,
          imported_id: `synthetic:linked-child:${direction}`,
          notes: `Original transfer ${direction}\nsource=synthetic-linked-${direction}\nreference=synthetic-ref-${direction}` },
        { amount: direction * 2200, category: categories[1], payee: payees[1], notes: 'protected linked sibling' },
      ],
    }], { runTransfers: true, learnCategories: false });
  }
  await api.setBudgetAmount('2026-01', categories[0], 12000);
  await api.setBudgetAmount('2026-02', categories[1], 9000);
  return { account, otherAccount, offAccount, categories, payees };
}

function assertDiversity(before, ids) {
  assert.equal(before.accounts.length, 3);
  assert.equal(before.accounts.find(a => a.id === ids.offAccount).offbudget, true);
  assert.ok(before.months.includes('2026-01') && before.months.includes('2026-02'));
  const parents = before.transactions[ids.account].filter(t => t.is_parent && t.imported_id?.startsWith('synthetic:parent:'));
  assert.equal(parents.length, 2);
  assert.deepEqual(new Set(parents.map(t => t.cleared)), new Set([false, true]));
  for (const parent of parents) {
    assert.equal(parent.amount, -7300);
    assert.equal(parent.error, null);
    assert.equal(parent.subtransactions.length, 2);
    assert.deepEqual(new Set(parent.subtransactions.map(t => t.category)), new Set(ids.categories));
    assert.deepEqual(new Set(parent.subtransactions.map(t => t.payee)), new Set(ids.payees));
    assert.ok(parent.subtransactions.every(t => t.cleared === parent.cleared));
    assert.ok(parent.imported_id.startsWith('synthetic:parent:'));
  }
  assert.ok(Object.values(before.transactions).flat().some(t => t.transfer_id));
  assert.ok(before.transactions[ids.otherAccount].some(t => t.imported_id === 'synthetic:deposit'));
  return parents;
}

test('real SDK persists selected child and reciprocal transfer notes only across genuine close/reopen', async t => {
  assert.equal(process.versions.node, '24.22.3');
  const fixture = await isolate();
  t.diagnostic(`Synthetic fixture retained (no deletion authority): ${fixture.root}`);
  let api, reopenCount = 0;
  try {
    const pkg = JSON.parse(await readFile(new URL('./node_modules/@actual-app/api/package.json', import.meta.url), 'utf8'));
    assert.equal(pkg.version, '26.10.0');
    api = await import('./node_modules/@actual-app/api/dist/index.js');
    const config = { dataDir: fixture.dataDir, serverURL: 'http://t12.invalid' };
    const runtime = await api.init(config);
    runtime.on('sync', event => fixture.syncEvents.push(event));
    await runtime.send('create-budget', { budgetName: 'Synthetic split child note proof', avoidUpload: true });
    const ids = await seed(api);
    const budgets = await api.getBudgets();
    assert.equal(budgets.length, 1);
    const budgetId = budgets[0].id;
    // Materialize every public budget month before establishing the persisted
    // baseline: spreadsheet cache persistence changes newly computed -0 to 0.
    // No values are normalized or omitted from the strict comparison below.
    await snapshot(api);
    const reopen = async () => {
      await api.sync();
      await api.shutdown();
      await api.init(config);
      await api.loadBudget(budgetId);
      reopenCount++;
    };
    await reopen();
    t.diagnostic(`Actual SDK ${pkg.version} native SQLite seed persisted and reloaded`);

    // Ordinary children plus categorized on-budget/off-budget child transfers
    // in both monetary directions. No financial SDK method is substituted.
    for (const scenario of ['ordinary:false', 'ordinary:true', 'linked:-1', 'linked:1']) {
      const before = await snapshot(api);
      const ordinary = assertDiversity(before, ids);
      const linked = scenario.startsWith('linked:');
      const suffix = scenario.split(':')[1];
      const parent = linked
        ? before.transactions[ids.account].find(p => p.imported_id === `synthetic:linked:${suffix}`)
        : ordinary.find(p => p.cleared === (suffix === 'true'));
      assert.ok(parent);
      assert.equal(parent.error, null);
      const child = parent.subtransactions.find(c => c.category === ids.categories[0]);
      const original = structuredClone({ parent, child });
      let peer;
      if (linked) {
        assert.equal(parent.subtransactions.length, 2);
        assert.equal(child.amount, Number(suffix) * 5100);
        assert.equal(child.imported_id, `synthetic:linked-child:${suffix}`);
        peer = before.transactions[ids.offAccount].find(p => p.id === child.transfer_id);
        assert.ok(peer, 'selected child points to the off-budget peer');
        assert.equal(peer.transfer_id, child.id, 'peer points back to selected child');
        assert.equal(peer.amount, -child.amount);
        assert.equal(peer.notes, child.notes, 'fixture has identical protected provenance on both sides');
        assert.ok(child.notes.includes(`source=synthetic-linked-${suffix}\nreference=synthetic-ref-${suffix}`));
      } else assert.equal(child.transfer_id, null);
      // Full replacement preserves every existing source marker/reference here.
      // Distinct peer provenance needs application preflight, not blind SDK copy.
      const note = `Replacement ${scenario}\n${child.notes.split('\n').slice(1).join('\n')}\nUnicode: descripción`;
      const expected = structuredClone(before);
      expected.transactions[ids.account].find(p => p.id === parent.id)
        .subtransactions.find(c => c.id === child.id).notes = note;
      if (peer) expected.transactions[ids.offAccount].find(p => p.id === peer.id).notes = note;
      await writeSplitChildNote(api, parent, child, note);
      assert.deepEqual({ parent, child }, original, 'adapter does not mutate its verified snapshot');
      await reopen();
      const persisted = await snapshot(api);
      assert.deepEqual(persisted, expected, `${scenario}: only exact selected/linked note fields may change`);
      if (peer) {
        assert.equal(persisted.transactions[ids.offAccount].find(p => p.id === peer.id).notes, note);
      }
      const currentParent = persisted.transactions[ids.account].find(p => p.id === parent.id);
      const currentChild = currentParent.subtransactions.find(c => c.id === child.id);
      await writeSplitChildNote(api, currentParent, currentChild, note);
      await reopen();
      assert.deepEqual(await snapshot(api), expected, `${scenario}: same-note replay preserves complete graph`);
      const exchangesBeforeReject = fixture.exchanges.length;
      const envelopesBeforeReject = Math.max(...fixture.exchanges.map(e => e.stored));
      for (const rejectedChild of [
        { ...currentChild, parent_id: 'wrong' },
        { ...currentChild, id: 'not-a-child-of-this-parent' },
      ]) {
        await assert.rejects(writeSplitChildNote(api, currentParent, rejectedChild, 'rejected'),
          { message: 'Selected child does not belong to the verified parent' });
      }
      assert.equal(fixture.exchanges.length, exchangesBeforeReject, 'rejections initiate no sync');
      assert.deepEqual(await snapshot(api), expected, 'rejections leave public graph unchanged');
      await reopen();
      assert.deepEqual(await snapshot(api), expected, `${scenario}: rejected writes remain absent after reopen`);
      assert.equal(Math.max(...fixture.exchanges.map(e => e.stored)), envelopesBeforeReject,
        'rejected writes and replay create no new persisted message envelopes');
    }
    assert.deepEqual(fixture.attempts, [], 'no outbound or process/credential effects');
  } finally {
    try { if (api) await api.shutdown(); }
    finally {
      fixture.restore();
      t.diagnostic(`Genuine reopen cycles: ${reopenCount}; denied attempts: ${fixture.attempts.length}`);
      t.diagnostic(`Genuine sync: ${fixture.exchanges.length} protocol exchanges, ` +
        `${fixture.syncEvents.filter(e => e.type === 'success').length} SDK successes; ` +
        `${Math.max(0, ...fixture.exchanges.map(e => e.stored))} retained message envelopes`);
      assert.ok(fixture.exchanges.some(e => e.sent > 0 && e.returned > 0));
      assert.ok(fixture.syncEvents.some(e => e.type === 'success'));
      assert.ok(!fixture.syncEvents.some(e => e.type === 'error'));
      assert.deepEqual(fixture.attempts, [], 'including genuine shutdown: no outbound effects');
    }
  }
});

test('S9 rejects invalid parent-child membership before invoking the SDK', async () => {
  let calls = 0;
  const sdk = {
    async updateTransaction() {
      calls++;
      throw new Error('Unexpected SDK invocation');
    },
  };
  const child = {
    id: 'selected',
    parent_id: 'parent',
    notes: 'Description\nsource=protected\nreference=protected',
  };
  const parent = {
    id: 'parent',
    subtransactions: [child],
  };
  const original = structuredClone({ parent, child });

  for (const [p, c] of [
    [parent, { ...child, parent_id: 'not-parent' }],
    [parent, { ...child, id: 'not-member' }],
    [{ ...parent, subtransactions: [] }, child],
  ]) {
    await assert.rejects(
      writeSplitChildNote(sdk, p, c, 'Rejected'),
      { message: 'Selected child does not belong to the verified parent' },
    );
  }

  assert.equal(calls, 0);
  assert.deepEqual({ parent, child }, original);
});
