import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const entryURL = new URL('./actual-runtime/actual-daily.ts', import.meta.url);
const operationsURL = new URL('./actual-runtime/daily-operations.ts', import.meta.url);

test('H29 legacy module is absent after native migration', async () => {
  await assert.rejects(stat(new URL('./actual-split-dedup.mjs', import.meta.url)), { code: 'ENOENT' });
});
const retiredCompatibilityModules = [
  'actual-historical-amount.mjs', 'actual-historical-income-date.mjs',
  'actual-installment-date.mjs', 'actual-installment-lineage.mjs', 'actual-installment-series-date.mjs',
  'actual-payment-transfer.mjs', 'actual-split-child-note.mjs', 'actual-transfer-date.mjs',
  'actual-transfer-destination.mjs', 'actual-transfer-posting-dates.mjs',
];

for (const file of retiredCompatibilityModules) {
  test(`retired TypeScript compatibility module ${file} is absent`, async () => {
    await assert.rejects(stat(new URL(`./${file}`, import.meta.url)), { code: 'ENOENT' });
  });
}

const retiredOperations = ['splitIncidentRecovery', 'providerRideDedup', 'uberSplitDuplicate', 'uberCashReconstruction', 'mixedUberCashSplit', 'mixedUberCashComponent', 'mixedUberCashNoteAmendment', 'unbilledBundledSubscriptionRetirement'];
const retiredHistoricalOperations = [
  'historicalDuplicateExpenseRetirement', 'historicalSplitInstallmentReplacement',
  'historicalCardTotalReplacement', 'installmentTotalRetirement',
  'historicalPartialAccountMigration', 'partialHistoricalIncomeDedup',
  'crossAccountRefundOverlap',
];
const unbilledCandidate = {
  unbilledBundledSubscriptionRetirement: true, currency: 'CLP',
  old: { id: 'historical-standalone', account: 'synthetic-account', payee: 'synthetic-merchant', category: 'subscription', date: '2025-12-10', amount: -400, cleared: true, notes: 'Standalone service' },
  bundle: { id: 'historical-bundle', account: 'synthetic-account', payee: 'synthetic-merchant', category: 'subscription', date: '2025-12-11', amount: -900, cleared: true, notes: 'Bundle including the standalone service' },
  standaloneText: 'Standalone service', bundleText: 'Bundle', includedText: 'standalone service',
  receiptId: 'ddbbaa0011223344', providerOrderId: 'synthetic-order-1', statementIds: ['synthetic-statement-one', 'synthetic-statement-two'],
  evidence: 'Synthetic provider purchase history and consecutive bank statements show the standalone service was included in the bundle and was not charged on its own.',
};

// Only entry/composition copies run in the child. Relative imports retain their
// original source identities; the SDK and credential/process/network boundary
// is intercepted before imports. No production credential logic is rewritten.
async function fixture(t, candidate, pendingLedger = null, historicalAudits = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'actual-operational-retirement-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const daily = join(root, 'daily');
  const copyScripts = join(root, 'scripts');
  const copyEntry = join(copyScripts, 'actual-runtime', 'actual-daily.ts');
  const copyOperations = join(dirname(copyEntry), 'daily-operations.ts');
  const events = join(root, 'events.log');
  const preload = join(root, 'preload.mjs');
  const sdk = join(root, 'sdk.mjs');
  const backup = join(daily, 'backups', '1234567890-CLP');
  await mkdir(dirname(copyEntry), { recursive: true });
  await mkdir(backup, { recursive: true });
  const parent = {
    id: 'synthetic-parent', account: 'synthetic-account', amount: -1000, sort_order: 9, error: null,
    subtransactions: [
      { id: 'synthetic-child', amount: -700, category: 'food', notes: 'net', sort_order: 0 },
      { id: 'synthetic-sibling', amount: -300, category: 'other', notes: 'unchanged', sort_order: -1 },
    ],
  };
  const budget = { transactions: [parent], balances: { 'synthetic-account': -1000 }, accounts: [] };
  const incident = {
    splitChildNoteAmendment: true, currency: 'CLP', oldParent: parent,
    childId: 'synthetic-child', oldText: 'net', newText: 'gross',
    oldRecord: { sourceIds: ['synthetic-source'], transactionId: parent.id, status: 'registered' },
  };
  const damaged = structuredClone(budget);
  Object.assign(damaged.transactions[0].subtransactions[0], { amount: 0, category: null, notes: 'gross', sort_order: 9 });
  damaged.transactions[0].error = { type: 'SplitTransactionError', version: 1, difference: -700 };
  damaged.balances['synthetic-account'] = -300;
  const state = {
    version: 1, dailyStart: '2026-01-01', dailyThrough: '2026-01-02', backfillThrough: '2025-12-31',
    activeRun: { id: 'synthetic-lease', windows: { daily: { from: '2026-01-03', to: '2026-01-03' } } },
    records: { 'synthetic-source': incident.oldRecord },
    runs: [{ id: 'historical-run', report: { completeSearch: true, counter: 7 } }],
    checkpoints: { synthetic: 11 }, counters: { runs: 4, writes: 8 },
    splitIncidentRecoveries: {
      'synthetic-child': { parent: parent.id, preIncidentBackup: backup, recoveryBackup: backup, verifiedAt: '2026-01-01T00:00:00.000Z' },
    },
  };
  if (Object.hasOwn(candidate, 'unbilledBundledSubscriptionRetirement')) {
    state.unbilledBundledSubscriptions = {
      [unbilledCandidate.old.id]: { status: 'complete', candidate: unbilledCandidate, old: unbilledCandidate.old, backup, verifiedAt: '2026-01-01T00:00:00.000Z' },
      'historical-pending': { status: 'pending', backup, old: { ...unbilledCandidate.old, id: 'historical-pending' } },
    };
  }
  const mixedCard = {
    id: 'historical-mixed-card', account: 'historical-card', date: '2025-12-10',
    amount: -500, payee: 'historical-uber', category: 'transport',
  };
  const mixedCardRecord = {
    status: 'registered', verifiedAt: '2026-01-01T00:00:00.000Z', type: 'expense',
    id: mixedCard.id, account: mixedCard.account, date: mixedCard.date,
    amount: mixedCard.amount, category: mixedCard.category, sourceIds: ['cccc4444'],
  };
  const historicalSplit = {
    ...parent, id: 'historical-card-split', account: 'historical-card', date: '2025-12-11',
    payee: 'historical-uber-eats', category: null, is_parent: true,
    imported_id: 'gmail:dddd1111', notes: '/dddd1111 /synthetic-statement',
    subtransactions: parent.subtransactions.map(child => ({
      ...child, id: 'historical-' + child.id, account: 'historical-card',
      parent_id: 'historical-card-split', is_child: true,
    })),
  };
  const historicalSplitRecord = {
    status: 'registered', verifiedAt: '2026-01-01T00:00:00.000Z', currency: 'CLP',
    transactionId: historicalSplit.id, account: historicalSplit.account,
    date: historicalSplit.date, amount: historicalSplit.amount, category: null, sourceIds: ['dddd1111'],
  };
  state.cashflows = { 'bank:historical-mixed-card': mixedCardRecord };
  state.records.dddd1111 = historicalSplitRecord;
  const componentCard = {
    ...mixedCard, id: 'historical-component-card', imported_id: 'bank:historical-component-card',
    notes: 'Parte de Uber Cash pendiente\nhttps://mail.google.com/mail/u/0/#all/eeee1111\nhttps://drive.google.com/file/d/synthetic-component-statement/view',
  };
  const componentRecord = {
    ...mixedCardRecord, id: componentCard.id, sourceIds: ['eeee1111'],
    driveFileIds: ['synthetic-component-statement'],
  };
  state.cashflows[componentCard.imported_id] = componentRecord;
  const historicalCandidates = {
    mixedUberCashComponent: {
      mixedUberCashComponent: true, currency: 'CLP', wallet: 'historical-wallet', receipt: 'eeee1111',
      statementFileId: 'synthetic-component-statement', cardSourceKey: componentCard.imported_id,
      cardTransaction: componentCard, cardRecord: componentRecord, amount: -400, total: -900,
      evidence: 'Synthetic historical receipt and matching card statement establish the wallet component.',
    },
    mixedUberCashNoteAmendment: {
      mixedUberCashNoteAmendment: true, currency: 'CLP', receipt: 'eeee1111',
      oldText: 'Parte de Uber Cash pendiente', newText: 'Parte de Uber Cash registrada',
      evidence: 'Synthetic verified component group establishes the shared receipt and card note amendment.',
    },
    uberCashReconstruction: {
      uberCashReconstruction: true, currency: 'CLP', reference: 'UBERCASH-SYNTHETIC',
      cardAccount: mixedCard.account, walletName: 'Uber Cash - historial parcial',
      payee: mixedCard.payee, category: mixedCard.category, statementFileId: 'synthetic-statement',
      funding: { date: '2025-12-01', amount: -1000, sourceIds: ['cccc0001', 'cccc0002'] },
      rides: [
        { date: '2025-12-02', amount: -100, sourceId: 'cccc1111' },
        { date: '2025-12-03', amount: -200, sourceId: 'cccc2222' },
        { date: '2025-12-04', amount: -300, sourceId: 'cccc3333' },
        { date: mixedCard.date, amount: -400, sourceId: 'cccc4444', total: -900,
          cardSourceKey: 'bank:historical-mixed-card', cardTransaction: mixedCard, cardRecord: mixedCardRecord },
      ],
      evidence: 'Synthetic historical funding and four independently evidenced rides.',
    },
    mixedUberCashSplit: {
      mixedUberCashSplit: true, currency: 'CLP', wallet: 'historical-wallet', receipt: 'dddd1111',
      statementFileId: 'synthetic-statement', cardTransaction: historicalSplit, cardRecord: historicalSplitRecord,
      amount: -1000, total: -2000,
      categoryWeights: [{ category: 'food', weight: 7 }, { category: 'other', weight: 3 }],
      evidence: 'Synthetic historical receipt and independently verified card split.',
    },
    providerRideDedup: {
      providerRideDedup: true, currency: 'CLP',
      old: { id: 'synthetic-old-ride', account: parent.account, amount: -1000, date: '2025-12-20', cleared: false },
      retained: { id: 'synthetic-kept-ride', account: parent.account, amount: -1000, date: '2025-12-10', cleared: true },
      providerArchive: join(backup, 'synthetic-provider.zip'), providerSha256: 'c'.repeat(64),
      trip: { timestamp: '2025-12-10 12:00:00', amount: -1000, currency: 'CLP', cardLast4: '0000' },
      statementIds: ['synthetic-statement-one', 'synthetic-statement-two'], receiptMessageId: 'aaaaaaaa',
      routeToken: 'synthetic route', evidence: 'Synthetic provider ride evidence for a historical audit.',
    },
    uberSplitDuplicate: {
      uberSplitDuplicate: true, currency: 'CLP', oldParent: { ...parent, id: 'synthetic-old-split' },
      retainedParent: parent, retainedRecord: incident.oldRecord,
      receiptMessageId: 'bbbbbbbb', statementFileId: 'synthetic-statement',
      providerArchive: join(backup, 'synthetic-provider.zip'), providerSha256: 'c'.repeat(64),
      order: { id: 'synthetic-order', merchant: 'Synthetic merchant', timestamp: '2025-12-10 12:00:00',
        item: 'Synthetic food item', itemQuantity: 1, itemAmount: 700,
        oldChildId: 'synthetic-child', noteToken: 'Synthetic food' },
      evidence: 'Synthetic split duplicate evidence for a historical audit.',
    },
  };
  for (const [ledger, operation, digit] of [
    ['providerRideDedups', 'providerRideDedup', 'a'],
    ['uberSplitDuplicates', 'uberSplitDuplicate', 'b'],
    ['uberCashReconstructions', 'uberCashReconstruction', 'c'],
    ['mixedUberCashSplits', 'mixedUberCashSplit', 'd'],
    ['mixedUberCashComponents', 'mixedUberCashComponent', 'e'],
    ['mixedUberCashNoteAmendments', 'mixedUberCashNoteAmendment', 'f'],
  ]) {
    const planHash = digit.repeat(64);
    state[ledger] = {
      [historicalCandidates[operation].reference ?? historicalCandidates[operation].receipt ?? planHash]: {
        ...(operation === 'uberCashReconstruction' ? {
          stage: 'verified', walletId: 'historical-wallet',
          ids: ['historical-funding', 'historical-transfer', 'historical-ride-1', 'historical-ride-2', 'historical-ride-3', 'historical-ride-4'],
        } : operation === 'mixedUberCashSplit' ? {
          id: 'historical-wallet-split', childIds: ['historical-wallet-child-1', 'historical-wallet-child-2'],
          walletSplits: [{ category: 'food', amount: -700 }, { category: 'other', amount: -300 }],
        } : operation === 'mixedUberCashComponent' ? {
          id: 'historical-wallet-component',
        } : operation === 'mixedUberCashNoteAmendment' ? {
          groupPlanHash: 'e'.repeat(64), walletId: 'historical-wallet-component',
          oldNotes: componentCard.notes,
          newNotes: componentCard.notes.replace('Parte de Uber Cash pendiente', 'Parte de Uber Cash registrada'),
        } : {}),
        status: ledger === pendingLedger ? 'pending' : 'complete',
        candidate: historicalCandidates[operation],
        planHash, backup, verifiedAt: '2026-01-01T00:00:00.000Z',
      },
    };
  }
  Object.assign(state, historicalAudits);
  const seeds = {
    'state.json': JSON.stringify(state),
    'candidate.json': JSON.stringify(candidate),
    'budget.json': JSON.stringify(damaged),
    'dashboard.json': '{"widgets":[{"id":"synthetic-widget","amount":1000}]}\n',
    'counters.json': '{"credential":2,"api":3,"write":5,"sync":7,"backup":11}\n',
    'backups/1234567890-CLP/budget.zip': Buffer.from([0, 1, 2, 255]),
    'backups/1234567890-CLP/synthetic-provider.zip': Buffer.from([80, 75, 0, 255]),
    'backups/1234567890-CLP/before.json': JSON.stringify(budget),
    'backups/1234567890-CLP/split-child-note.json': JSON.stringify({ candidate: incident }),
    'backups/1234567890-CLP/after.json': JSON.stringify(damaged),
    'backups/1234567890-CLP/provider-ride-dedup.json': JSON.stringify({
      candidate: state.providerRideDedups['a'.repeat(64)].candidate,
      plan: { action: 'retire', planHash: 'a'.repeat(64) },
    }),
    'backups/1234567890-CLP/uber-cash-reconstruction.json': JSON.stringify({
      candidate: historicalCandidates.uberCashReconstruction,
      plan: { action: 'reconstruct', funding: 1000, expenses: 1000, cardDelta: -1000, walletDelta: 0, planHash: 'c'.repeat(64) },
    }),
    'backups/1234567890-CLP/mixed-uber-split.json': JSON.stringify({
      candidate: historicalCandidates.mixedUberCashSplit,
      plan: { action: 'create', walletSplits: state.mixedUberCashSplits.dddd1111.walletSplits, planHash: 'd'.repeat(64) },
    }),
    'backups/1234567890-CLP/mixed-uber-component.json': JSON.stringify({
      candidate: historicalCandidates.mixedUberCashComponent,
      plan: { action: 'create', planHash: 'e'.repeat(64) },
    }),
    'backups/1234567890-CLP/mixed-note-amendment.json': JSON.stringify({
      candidate: historicalCandidates.mixedUberCashNoteAmendment,
      plan: {
        action: 'amend', id: componentCard.id, planHash: 'f'.repeat(64),
        oldNotes: state.mixedUberCashNoteAmendments.eeee1111.oldNotes,
        newNotes: state.mixedUberCashNoteAmendments.eeee1111.newNotes,
      },
    }),
    'backups/1234567890-CLP/uber-split-duplicate.json': JSON.stringify({
      candidate: state.uberSplitDuplicates['b'.repeat(64)].candidate,
      plan: { action: 'retire', planHash: 'b'.repeat(64) },
    }),
  };
  if (state.unbilledBundledSubscriptions) {
    seeds['backups/1234567890-CLP/unbilled-subscription.json'] = JSON.stringify({ candidate: unbilledCandidate, old: unbilledCandidate.old });
  }
  await Promise.all([
    writeFile(copyEntry, await readFile(entryURL)),
    writeFile(join(dirname(copyEntry), 'package.json'), await readFile(new URL('./actual-runtime/package.json', import.meta.url))),
    writeFile(copyOperations, await readFile(operationsURL)),
    writeFile(events, ''), writeFile(preload, preloadSource), writeFile(sdk, sdkSource),
    ...Object.entries(seeds).map(([name, bytes]) => writeFile(join(daily, name), bytes, { mode: 0o600 })),
  ]);
  async function snapshot(directory = daily, prefix = '') {
    const result = [[prefix || '/', 'directory', (await stat(directory)).mode & 0o7777]];
    for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix + item.name;
      assert.equal(item.isSymbolicLink(), false, name);
      if (item.isDirectory()) result.push(...await snapshot(join(directory, item.name), name + '/'));
      else {
        assert.equal(item.isFile(), true, name);
        result.push([name, 'file', (await stat(join(directory, item.name))).mode & 0o7777, await readFile(join(directory, item.name))]);
      }
    }
    return result;
  }
  const before = await snapshot();
  return {
    async check(command, expectedStderr, expectedStdout = '', expectedStatus = 1, runId = 'synthetic-lease') {
      const args = [command, '--file', join(daily, 'candidate.json')];
      if (command === 'apply') args.push('--run-id', runId, '--commit');
      const result = spawnSync(process.execPath, ['--import', preload, copyEntry, ...args], {
        encoding: 'utf8', timeout: 5000,
        env: {
          PATH: dirname(process.execPath), ACTUAL_DAILY_DIR: daily,
          RETIREMENT_EVENTS: events, RETIREMENT_DAILY: daily,
          RETIREMENT_ENTRY_ORIGINAL: entryURL.href, RETIREMENT_ENTRY_COPY: pathToFileURL(copyEntry).href,
          RETIREMENT_OPERATIONS_ORIGINAL: operationsURL.href, RETIREMENT_OPERATIONS_COPY: pathToFileURL(copyOperations).href,
          RETIREMENT_SDK: pathToFileURL(sdk).href,
        },
      });
      assert.equal(result.error, undefined, 'child must finish without timeout');
      assert.equal(result.signal, null);
      // Check all side effects even during RED, before comparing diagnostics.
      assert.deepEqual(await snapshot(), before, 'state, candidate, counters, budget, dashboard and historical backups must remain byte-identical; no lock/client directories may remain');
      assert.equal(await readFile(events, 'utf8'), '', `zero credential/API/financial-write/sync/backup calls; CLI result: ${JSON.stringify({ status: result.status, stdout: result.stdout, stderr: result.stderr })}`);
      assert.deepEqual({ status: result.status, stdout: result.stdout, stderr: result.stderr }, {
        status: expectedStatus, stdout: expectedStdout, stderr: expectedStderr,
      });
    },
  };
}

for (const operation of retiredHistoricalOperations) {
  test(`retired historical ${operation} is rejected before state or SDK access`, async t => {
    for (const command of ['plan', 'apply']) {
      await t.test(command, async t => {
        const f = await fixture(t, { [operation]: true, currency: 'CLP' });
        await f.check(command, `Retired historical operation: ${operation}\n`);
      });
    }
  });
}

for (const operation of retiredOperations) {
  test(`retired ${operation} reaches the existing unknown-candidate rejection without side effects`, async t => {
    for (const command of ['plan', 'apply']) {
      await t.test(command, async t => {
        const candidate = operation === 'unbilledBundledSubscriptionRetirement' ? unbilledCandidate : { [operation]: true, currency: 'CLP' };
        const f = await fixture(t, candidate);
        await f.check(command, 'Invalid date\n');
      });
    }
  });
}

for (const [flag, sourceId, reason] of [
  ['mixedUberCashComponent', 'eeee1111', 'Source or transaction belongs to mixed Uber Cash component'],
  ['mixedUberCashNoteAmendment', 'eeee1111', 'Source or transaction belongs to mixed Uber Cash component'],
  ['mixedUberCashSplit', 'dddd1111', 'Source or transaction belongs to mixed Uber Cash split'],
]) {
  test(`historical reservation survives obsolete ${flag} property presence on ordinary candidates`, async t => {
    for (const value of [undefined, true, false, null]) {
      for (const command of ['plan', 'apply']) {
        await t.test(`${command} ${value === undefined ? 'unflagged control' : String(value)}`, async t => {
          const candidate = {
            currency: 'CLP', account: 'ordinary', date: '2026-01-01', amount: -100,
            sourceId, sourceIds: [sourceId], payeeName: 'Coffee', category: 'food', notes: 'Coffee',
            evidence: 'Synthetic confirmed expense', ...(value === undefined ? {} : { [flag]: value }),
          };
          const f = await fixture(t, candidate);
          await f.check(command, '', JSON.stringify({ action: 'review', reason }, null, 2) + '\n', 0);
        });
      }
    }
  });
}

test('existing unknown candidate rejection is preserved with completed historical audits', async t => {
  for (const command of ['plan', 'apply']) {
    await t.test(command, async t => {
      const f = await fixture(t, { currency: 'CLP' });
      await f.check(command, 'Invalid date\n');
    });
  }
});

test('retained split child note amendment requires a fresh matching lease through public plan/apply', async t => {
  for (const command of ['plan', 'apply']) {
    await t.test(command, async t => {
      const f = await fixture(t, { splitChildNoteAmendment: true, currency: 'CLP' });
      await f.check(command, command === 'plan' ? '--run-id required\n' : 'Run lease missing or owned by another execution\n', '', 1, 'wrong-owner');
    });
  }
});

for (const [ledger, message] of [
  ['providerRideDedups', 'Pending provider ride retirement requires investigation\n'],
  ['uberSplitDuplicates', 'Pending Uber split retirement requires investigation\n'],
  ['mixedUberCashComponents', 'Pending mixed Uber Cash component requires investigation\n'],
  ['mixedUberCashNoteAmendments', 'Pending mixed Uber Cash component requires investigation\n'],
]) {
  test(`historical pending ${ledger} still protects the retained amendment command`, async t => {
    for (const command of ['plan', 'apply']) {
      await t.test(command, async t => {
        const f = await fixture(t, { splitChildNoteAmendment: true, currency: 'CLP' }, ledger);
        await f.check(command, command === 'apply' ? message : '--run-id required\n');
      });
    }
  });
}

const preloadSource = `
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import fs from 'node:fs'; import fsp from 'node:fs/promises';
import net from 'node:net'; import tls from 'node:tls'; import http from 'node:http'; import https from 'node:https'; import dns from 'node:dns';
const event = name => fs.appendFileSync(process.env.RETIREMENT_EVENTS, name + '\\n');
const deny = name => (...args) => { event(name); throw new Error('Offline retirement fixture denied ' + name); };
for (const key of ['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork']) {
 childProcess[key] = deny(key === 'execFileSync' ? 'credential/process' : 'process');
}
for (const key of ['writeFile', 'appendFile', 'rename', 'copyFile']) {
 const original = fsp[key];
 fsp[key] = (...args) => { event('write'); return original(...args); };
}
const mkdir = fsp.mkdir;
fsp.mkdir = (path, ...args) => {
 if (String(path).startsWith(process.env.RETIREMENT_DAILY + '/backups/')) event('backup');
 return mkdir(path, ...args);
};
net.connect = net.createConnection = net.Socket.prototype.connect = tls.connect = http.request = http.get = https.request = https.get = dns.lookup = deny('network');
globalThis.fetch = deny('network'); syncBuiltinESMExports();
registerHooks({resolve(specifier, context, nextResolve) {
 if (specifier.includes('/node_modules/')) {
  if (!specifier.endsWith('/@actual-app/api/dist/index.js')) throw new Error('Unexpected offline dependency: ' + specifier);
  event('api'); return {url:process.env.RETIREMENT_SDK,shortCircuit:true};
 }
 const original = context.parentURL === process.env.RETIREMENT_ENTRY_COPY ? process.env.RETIREMENT_ENTRY_ORIGINAL
  : context.parentURL === process.env.RETIREMENT_OPERATIONS_COPY ? process.env.RETIREMENT_OPERATIONS_ORIGINAL : null;
 if (original && specifier.startsWith('.')) {
  const url = new URL(specifier, original).href;
  if (url === process.env.RETIREMENT_OPERATIONS_ORIGINAL) return {url:process.env.RETIREMENT_OPERATIONS_COPY,shortCircuit:true};
  return nextResolve(url, context);
 }
 return nextResolve(specifier, context);
}});
`;
const sdkSource = `
import { appendFileSync } from 'node:fs';
appendFileSync(process.env.RETIREMENT_EVENTS, 'api-import\\n');
throw new Error('Offline retirement fixture forbids API access');
`;

test('retained CLI still reserves sources under pending historical income adjustment', async t => {
  const source = 'bank:synthetic-income:33';
  const historicalAudits = { partialHistoricalIncomeDedups: { old: { status: 'pending', candidate: {
    oldTransaction: { id: 'historical-aggregate' }, components: [{ transaction: { id: 'historical-component', imported_id: source } }],
  } } } };
  const output = JSON.stringify({ action: 'review', reason: 'Source reserved by pending income adjustment' }, null, 2) + '\n';
  for (const command of ['plan', 'apply']) {
    await t.test(command, async t => {
      const f = await fixture(t, { sourceId: source, currency: 'CLP' }, null, historicalAudits);
      await f.check(command, '', output, 0);
    });
  }
});

test('installment rebalance rejects an unsupported budget without side effects', async t => {
  for (const command of ['plan', 'apply']) {
    await t.test(command, async t => {
      const f = await fixture(t, { seriesRebalance: true, currency: 'EUR' });
      await f.check(command, 'Unsupported budget\n');
    });
  }
});

test('billed installment posting rejects an unsupported budget without side effects', async t => {
  for (const command of ['plan', 'apply']) {
    await t.test(command, async t => {
      const f = await fixture(t, { postInstallment: true, currency: 'EUR' });
      await f.check(command, 'Only configured CLP/USD budgets are supported\n');
    });
  }
});

test('retired H31 is rejected before validating historical currency', async t => {
  for (const command of ['plan', 'apply']) {
    await t.test(command, async t => {
      const f = await fixture(t, {
        historicalDuplicateExpenseRetirement: true,
        currency: 'NOT_A_BUDGET',
      });
      await f.check(command, 'Retired historical operation: historicalDuplicateExpenseRetirement\n');
    });
  }
});
