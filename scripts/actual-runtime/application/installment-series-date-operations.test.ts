import assert from 'node:assert/strict';
import test from 'node:test';
import { BUDGETS } from '../../actual-daily-policy.mjs';

type Transaction = {
  id: string; account: string; payee: string; category: string; amount: number; date: string; notes: string;
  imported_id: string | null; is_parent: boolean; is_child: boolean; parent_id: string | null;
  transfer_id: string | null; schedule: string | null; reconciled: boolean; cleared: boolean; subtransactions: unknown[];
};
type Installment = { number: number; oldTransaction: Transaction; newDate: string; statementFileId: string };
type Candidate = {
  historicalInstallmentSeriesDateCorrection: true; currency: string; seriesLabel: string; purchaseMessageId: string;
  preserveCleared: boolean; evidence: string; installments: Installment[];
};
type Snapshot = {
  accounts: Array<{ id: string; closed: boolean; offbudget: boolean }>;
  payees: Array<{ id: string; transfer_acct: unknown }>; categories: Array<{ id: string }>;
  transactions: Transaction[]; rules: unknown[]; schedules: unknown[]; balances: Record<string, number>;
};
type Audit = { status: string; candidate: Candidate; backup: string; verifiedAt?: string };
type Ledger = { historicalInstallmentSeriesDateCorrections?: Record<string, Audit>; records?: Record<string, unknown>; cashflows?: Record<string, unknown> };
type Api = {
  sync(): Promise<void>; shutdown(): Promise<void>;
  updateTransaction(id: string, change: { date: string }): Promise<void>;
};
type Dependencies = {
  connect(syncId: string): Promise<{ api: Api }>;
  snapshot(api: Api): Promise<Snapshot>;
  backup(api: Api, currency: string, before: Snapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<Ledger>; requireRun(): Promise<Ledger>; save(state: Ledger): Promise<void>;
};
type Result = {
  action: string; items?: Array<{ id: string; from: string; to: string; amount: number; cleared: boolean }>;
  candidate?: Candidate; verified?: boolean; backup?: string;
};
type Amend = (candidate: Candidate, commit: boolean, dependencies: Dependencies) => Promise<Result>;
type Subject = { amendSeriesDates: Amend };
type ErrorFields = { name: unknown; message: unknown; actual: unknown; expected: unknown; operator: unknown; code: unknown; generatedMessage: unknown };
type ErrorOwn = Record<keyof ErrorFields, boolean>;
type ErrorObservation = { fields: ErrorFields; own: ErrorOwn };
type Harness = {
  dependencies: Dependencies; api: Api; events: string[]; connections: string[]; artifacts: Array<{ path: string; value: unknown }>;
  snapshots: Snapshot[]; saves: Ledger[]; get live(): Snapshot; get ledger(): Ledger;
  setLive(snapshot: Snapshot): void; setLedger(ledger: Ledger): void; expectReceiver(value: Dependencies): void;
};

const targetMode = (process.env.INSTALLMENT_SERIES_DATE_OPERATIONS_TARGET ?? 'both').toLowerCase();
const legacy: Subject = await import(new URL('../../actual-installment-series-date.mjs', import.meta.url).href);
async function native(): Promise<Amend> {
  const module = await import(new URL('./installment-series-date-operations.ts', import.meta.url).href) as Subject;
  assert.equal(module.amendSeriesDates.length, 3);
  return module.amendSeriesDates;
}
const clone = <T>(value: T): T => structuredClone(value);
const transaction = (number: number, date: string, cleared = false): Transaction => ({
  id: `series-${number}`, account: 'synthetic-account', payee: 'synthetic-payee', category: 'synthetic-category',
  amount: number === 3 ? -1266400 : -1266300, date,
  notes: `Microsoft 365 year subscription ${number}/3cpc #cuotas`, imported_id: null,
  is_parent: false, is_child: false, parent_id: null, transfer_id: null, schedule: null,
  reconciled: false, cleared, subtransactions: [],
});
function fixture(): { candidate: Candidate; snapshot: Snapshot; ledger: Ledger } {
  const rows = [transaction(1, '2024-08-22'), transaction(2, '2024-09-28'), transaction(3, '2024-10-19', true)];
  return {
    candidate: {
      historicalInstallmentSeriesDateCorrection: true, currency: 'CLP',
      seriesLabel: 'Microsoft 365 year subscription', purchaseMessageId: '1917aadb8abd02ba', preserveCleared: true,
      evidence: 'Purchase receipt and three statements establish dates and amounts.',
      installments: rows.map((oldTransaction, index) => ({
        number: index + 1, oldTransaction: clone(oldTransaction),
        newDate: ['2024-09-19', '2024-10-19', '2024-11-19'][index]!, statementFileId: `statement_${index + 1}`,
      })),
    },
    snapshot: {
      accounts: [{ id: 'synthetic-account', closed: false, offbudget: false }],
      payees: [{ id: 'synthetic-payee', transfer_acct: null }], categories: [{ id: 'synthetic-category' }],
      transactions: clone(rows), rules: [{ id: 'rule-unchanged' }], schedules: [{ id: 'schedule-unchanged' }],
      balances: { 'synthetic-account': -3799000 },
    }, ledger: {},
  };
}
const expectedItems = [
  { id: 'series-1', from: '2024-08-22', to: '2024-09-19', amount: -1266300, cleared: false },
  { id: 'series-2', from: '2024-09-28', to: '2024-10-19', amount: -1266300, cleared: false },
  { id: 'series-3', from: '2024-10-19', to: '2024-11-19', amount: -1266400, cleared: true },
];
const calibratedDeepAssertion = (message: string, actual: unknown, expected: unknown): ErrorFields => {
  try { assert.deepEqual(actual, expected, message); }
  catch (error) { return fields(error); }
  assert.fail('Independent calibration values unexpectedly matched');
};
const fields = (error: unknown): ErrorFields => {
  assert.ok(error instanceof Error);
  const value = error as Error & { actual?: unknown; expected?: unknown; operator?: unknown; code?: unknown; generatedMessage?: unknown };
  return { name: value.name, message: value.message, actual: value.actual, expected: value.expected,
    operator: value.operator, code: value.code, generatedMessage: value.generatedMessage };
};
const ownFields = (error: unknown): ErrorOwn => {
  assert.ok(error !== null && (typeof error === 'object' || typeof error === 'function'));
  return Object.fromEntries(
    ['name', 'message', 'actual', 'expected', 'operator', 'code', 'generatedMessage'].map(key => [key, Object.hasOwn(error, key)]),
  ) as ErrorOwn;
};
const assertRawError = (actual: unknown, expected: Error): void => {
  assert.strictEqual(actual, expected);
  assert.deepEqual(fields(actual), {
    name: 'Error', message: expected.message, actual: undefined, expected: undefined, operator: undefined,
    code: undefined, generatedMessage: undefined,
  });
  assert.deepEqual(ownFields(actual), {
    name: false, message: true, actual: false, expected: false, operator: false, code: false, generatedMessage: false,
  });
};
const rawError = (message: string): Error => new Error(message);
function harness(initial: Snapshot, initialLedger: Ledger): Harness {
  let live = clone(initial); let ledger = clone(initialLedger);
  const events: string[] = []; const connections: string[] = []; const artifacts: Array<{ path: string; value: unknown }> = [];
  const snapshots: Snapshot[] = []; const saves: Ledger[] = []; let api!: Api; let receiver: Dependencies;
  api = {
    async sync() { assert.equal(this, api); events.push('sync'); },
    async shutdown() { assert.equal(this, api); events.push('shutdown'); },
    async updateTransaction(id, change) {
      assert.equal(this, api); events.push(`update:${id}:${change.date}`);
      const row = live.transactions.find(item => item.id === id); assert.ok(row); row.date = change.date;
    },
  };
  const dependencies: Dependencies = {
    async connect(syncId) { assert.equal(this, receiver); events.push(`connect:${syncId}`); connections.push(syncId); return { api }; },
    async snapshot(receivedApi) {
      assert.equal(this, receiver); assert.equal(receivedApi, api); events.push('snapshot');
      const value = clone(live); snapshots.push(value); return value;
    },
    async backup(receivedApi, currency, before) {
      assert.equal(this, receiver); assert.equal(receivedApi, api); assert.equal(currency, 'CLP');
      assert.deepEqual(before, initial); events.push('backup'); return '/synthetic/series-backup';
    },
    async json(path, value) { assert.equal(this, receiver); events.push(path.endsWith('/after.json') ? 'after-artifact' : 'candidate-artifact'); artifacts.push({ path, value }); },
    async readState() { assert.equal(this, receiver); events.push('read-state'); return clone(ledger); },
    async requireRun() { assert.equal(this, receiver); events.push('require-run'); return clone(ledger); },
    async save(state) { assert.equal(this, receiver); events.push('save'); saves.push(state); ledger = clone(state); },
  };
  receiver = dependencies;
  return {
    dependencies, api, events, connections, artifacts, snapshots, saves,
    get live() { return live; }, get ledger() { return ledger; },
    setLive(value) { live = clone(value); }, setLedger(value) { ledger = clone(value); }, expectReceiver(value) { receiver = value; },
  };
}
async function capture(operation: Promise<unknown>): Promise<unknown> {
  try { await operation; } catch (error) { return error; }
  assert.fail('Expected operation to reject');
}

function register(label: string, load: () => Promise<Amend>): void {
  test(`${label}: preview and completed retry preserve exact public result shapes and input identity`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture();
    const preview = harness(snapshot, ledger); const previewResult = await amend(candidate, false, preview.dependencies);
    assert.deepEqual(previewResult, { action: 'amend-series-dates', items: expectedItems, candidate });
    assert.deepEqual(Object.keys(previewResult), ['action', 'items', 'candidate']);
    assert.strictEqual(previewResult.candidate, candidate);
    assert.deepEqual(preview.events, ['read-state', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
    assert.deepEqual(preview.connections, [BUDGETS.CLP.syncId]); assert.deepEqual(preview.artifacts, []);
    assert.deepEqual(preview.saves, []); assert.deepEqual(preview.ledger, {}); assert.deepEqual(preview.live, snapshot);

    const completed: Ledger = { historicalInstallmentSeriesDateCorrections: {
      [candidate.purchaseMessageId]: { status: 'complete', candidate: clone(candidate), backup: '/stored/series-backup', verifiedAt: '2025-01-01T00:00:00.000Z' },
    } };
    const updated = clone(snapshot);
    updated.transactions.forEach((row, index) => { row.date = ['2024-09-19', '2024-10-19', '2024-11-19'][index]!; });
    const retry = harness(updated, completed); const result = await amend(candidate, true, retry.dependencies);
    assert.deepEqual(result, { action: 'existing', ids: ['series-1', 'series-2', 'series-3'], verified: true, backup: '/stored/series-backup' });
    assert.deepEqual(Object.keys(result), ['action', 'ids', 'verified', 'backup']);
    assert.notStrictEqual(result.ids, ['series-1', 'series-2', 'series-3']);
    const secondResult = await amend(candidate, true, retry.dependencies);
    assert.deepEqual(secondResult, { action: 'existing', ids: ['series-1', 'series-2', 'series-3'], verified: true, backup: '/stored/series-backup' });
    assert.notStrictEqual(result.ids, secondResult.ids); assert.deepEqual(result.ids, secondResult.ids);
    assert.deepEqual(retry.events, [
      'require-run', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown',
      'require-run', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown',
    ]);
    assert.deepEqual(retry.connections, [BUDGETS.CLP.syncId, BUDGETS.CLP.syncId]); assert.deepEqual(retry.artifacts, []);
    assert.deepEqual(retry.saves, []); assert.deepEqual(retry.ledger, completed); assert.deepEqual(retry.live, updated);
  });

  test(`${label}: first commit preserves exact effects, two live sync IDs, audit identity and full readback`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture(); const h = harness(snapshot, ledger);
    const firstBudget = BUDGETS.CLP; const secondBudget = { ...firstBudget, syncId: 'replacement-live-sync-id' };
    const descriptor = Object.getOwnPropertyDescriptor(BUDGETS, 'CLP'); let budgetReads = 0;
    Object.defineProperty(BUDGETS, 'CLP', { configurable: true, enumerable: true, get() { budgetReads++; return budgetReads < 5 ? firstBudget : secondBudget; } });
    let finalLedger: Ledger | undefined; let finalAudit: Audit | undefined; const returnedLedgers: Ledger[] = [];
    const dependencies: Dependencies = {
      ...h.dependencies,
      async requireRun() {
        const result = await h.dependencies.requireRun.call(dependencies); returnedLedgers.push(result);
        if (returnedLedgers.length === 3) { finalLedger = result; finalAudit = result.historicalInstallmentSeriesDateCorrections?.[candidate.purchaseMessageId]; }
        return result;
      },
    };
    h.expectReceiver(dependencies);
    try {
      const result = await amend(candidate, true, dependencies);
      assert.deepEqual(result, { action: 'amend-series-dates', items: expectedItems, verified: true, backup: '/synthetic/series-backup' });
      assert.deepEqual(Object.keys(result), ['action', 'items', 'verified', 'backup']); assert.equal(Object.hasOwn(result, 'candidate'), false);
      assert.equal(budgetReads, 5); assert.deepEqual(h.connections, [firstBudget.syncId, secondBudget.syncId]);
      assert.deepEqual(h.events, [
        'require-run', `connect:${firstBudget.syncId}`, 'snapshot', 'backup', 'candidate-artifact', 'sync',
        'snapshot', 'require-run', 'save',
        'update:series-3:2024-11-19', 'snapshot', 'update:series-2:2024-10-19', 'snapshot',
        'update:series-1:2024-09-19', 'snapshot', 'sync', 'shutdown',
        `connect:${secondBudget.syncId}`, 'snapshot', 'after-artifact', 'require-run', 'save', 'shutdown',
      ]);
      assert.equal(h.saves.length, 2); assert.notStrictEqual(h.saves[0], h.saves[1]);
      const pending = h.saves[0]?.historicalInstallmentSeriesDateCorrections?.[candidate.purchaseMessageId];
      assert.deepEqual(pending, { status: 'pending', candidate, backup: '/synthetic/series-backup' });
      assert.strictEqual(pending?.candidate, candidate);
      const complete = h.ledger.historicalInstallmentSeriesDateCorrections?.[candidate.purchaseMessageId];
      assert.equal(complete?.status, 'complete'); assert.deepEqual(complete?.candidate, candidate);
      assert.notStrictEqual(complete?.candidate, candidate);
      assert.strictEqual(finalAudit?.candidate, finalLedger?.historicalInstallmentSeriesDateCorrections?.[candidate.purchaseMessageId]?.candidate);
      assert.notStrictEqual(finalAudit?.candidate, pending?.candidate);
      assert.equal(complete?.backup, '/synthetic/series-backup'); assert.equal(typeof complete?.verifiedAt, 'string');
      assert.strictEqual(finalLedger, h.saves[1]); assert.strictEqual(finalAudit, h.saves[1]?.historicalInstallmentSeriesDateCorrections?.[candidate.purchaseMessageId]);
      assert.equal(returnedLedgers.length, 3); assert.notStrictEqual(returnedLedgers[0], returnedLedgers[1]);
      assert.notStrictEqual(returnedLedgers[1], returnedLedgers[2]);
      assert.deepEqual(h.artifacts.map(item => item.path), [
        '/synthetic/series-backup/installment-series-dates.json', '/synthetic/series-backup/after.json',
      ]);
      assert.deepEqual(h.artifacts[0]?.value, { candidate }); assert.strictEqual((h.artifacts[0]?.value as { candidate: Candidate }).candidate, candidate);
      assert.deepEqual(h.artifacts[1]?.value, h.live); assert.notStrictEqual(h.artifacts[1]?.value, h.live);
      assert.deepEqual(h.live.transactions, snapshot.transactions.map((row, index) => ({ ...row, date: ['2024-09-19', '2024-10-19', '2024-11-19'][index]! })));
      assert.deepEqual(h.live.accounts, snapshot.accounts); assert.deepEqual(h.live.payees, snapshot.payees);
      assert.deepEqual(h.live.categories, snapshot.categories); assert.deepEqual(h.live.rules, snapshot.rules);
      assert.deepEqual(h.live.schedules, snapshot.schedules); assert.deepEqual(h.live.balances, snapshot.balances);
      assert.equal(h.events.filter(event => event === 'shutdown').length, 2);
    } finally { if (descriptor) Object.defineProperty(BUDGETS, 'CLP', descriptor); }
  });

  test(`${label}: first-commit snapshot drift is rejected before pending audit or writes`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture(); const h = harness(snapshot, ledger);
    const dependencies: Dependencies = {
      ...h.dependencies,
      async snapshot(api) {
        const result = await h.dependencies.snapshot.call(dependencies, api);
        if (h.snapshots.length === 2) result.balances['synthetic-account']!++;
        return result;
      },
    };
    h.expectReceiver(dependencies);
    const error = await capture(amend(candidate, true, dependencies));
    assert.ok(error instanceof Error); assert.equal(error.name, 'AssertionError');
    assert.deepEqual(fields(error), calibratedDeepAssertion(
      'Budget changed before correction', { ...clone(snapshot), balances: { 'synthetic-account': -3798999 } }, snapshot,
    ));
    assert.deepEqual(ownFields(error), { name: true, message: true, actual: true, expected: true, operator: true, code: true, generatedMessage: true });
    assert.deepEqual(h.events, ['require-run', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'backup', 'candidate-artifact', 'sync', 'snapshot', 'shutdown']);
    assert.deepEqual(h.ledger, {}); assert.equal(h.saves.length, 0); assert.equal(h.events.some(event => event.startsWith('update:')), false);
    assert.deepEqual(h.live, snapshot); assert.deepEqual(h.artifacts.map(item => item.path), ['/synthetic/series-backup/installment-series-dates.json']);
  });

  test(`${label}: every public execution failure stage preserves raw error identity and shutdown scope`, async () => {
    const stages = [
      { name: 'connect', port: 'connect', nth: 1, shutdowns: 0, pending: false, writes: 0 },
      { name: 'initial snapshot', port: 'snapshot', nth: 1, shutdowns: 1, pending: false, writes: 0 },
      { name: 'backup', port: 'backup', nth: 1, shutdowns: 1, pending: false, writes: 0 },
      { name: 'candidate artifact', port: 'candidate-artifact', nth: 1, shutdowns: 1, pending: false, writes: 0 },
      { name: 'pre-write sync', port: 'sync', nth: 1, shutdowns: 1, pending: false, writes: 0 },
      { name: 'unchanged snapshot', port: 'snapshot', nth: 2, shutdowns: 1, pending: false, writes: 0 },
      { name: 'fresh run', port: 'require-run', nth: 2, shutdowns: 1, pending: false, writes: 0 },
      { name: 'pending save', port: 'save', nth: 1, shutdowns: 1, pending: false, writes: 0 },
      { name: 'transaction update', port: 'update', nth: 1, shutdowns: 1, pending: true, writes: 0 },
      { name: 'poll snapshot', port: 'snapshot', nth: 3, shutdowns: 1, pending: true, writes: 1 },
      { name: 'final sync', port: 'sync', nth: 2, shutdowns: 1, pending: true, writes: 3 },
      { name: 'reconnect', port: 'connect', nth: 2, shutdowns: 1, pending: true, writes: 3 },
      { name: 'readback snapshot', port: 'snapshot', nth: 6, shutdowns: 2, pending: true, writes: 3 },
      { name: 'after artifact', port: 'after-artifact', nth: 1, shutdowns: 2, pending: true, writes: 3 },
      { name: 'completion run', port: 'require-run', nth: 3, shutdowns: 2, pending: true, writes: 3 },
      { name: 'completion save', port: 'save', nth: 2, shutdowns: 2, pending: true, writes: 3 },
    ] as const;
    const amend = await load();
    for (const stage of stages) {
      const { candidate, snapshot, ledger } = fixture(); const h = harness(snapshot, ledger); const failure = rawError(`${stage.name} failed`);
      const counts = new Map<string, number>();
      const trip = (port: string): void => { const count = (counts.get(port) ?? 0) + 1; counts.set(port, count); if (port === stage.port && count === stage.nth) throw failure; };
      const dependencies: Dependencies = {
        ...h.dependencies,
        async connect(syncId) { trip('connect'); return h.dependencies.connect.call(dependencies, syncId); },
        async snapshot(api) { trip('snapshot'); return h.dependencies.snapshot.call(dependencies, api); },
        async backup(api, currency, before) { trip('backup'); return h.dependencies.backup.call(dependencies, api, currency, before); },
        async json(path, value) { trip(path.endsWith('/after.json') ? 'after-artifact' : 'candidate-artifact'); return h.dependencies.json.call(dependencies, path, value); },
        async requireRun() { trip('require-run'); return h.dependencies.requireRun.call(dependencies); },
        async save(state) { trip('save'); return h.dependencies.save.call(dependencies, state); },
      };
      h.expectReceiver(dependencies);
      if (stage.port === 'sync') h.api.sync = async function () { assert.equal(this, h.api); trip('sync'); h.events.push('sync'); };
      if (stage.port === 'update') h.api.updateTransaction = async function (id, change) {
        assert.equal(this, h.api); trip('update'); h.events.push(`update:${id}:${change.date}`);
      };
      const error = await capture(amend(candidate, true, dependencies)); assertRawError(error, failure);
      assert.equal(h.events.filter(event => event === 'shutdown').length, stage.shutdowns, stage.name);
      assert.equal(h.events.filter(event => event.startsWith('update:')).length, stage.writes, stage.name);
      assert.equal(h.ledger.historicalInstallmentSeriesDateCorrections?.[candidate.purchaseMessageId]?.status === 'pending', stage.pending, stage.name);
      assert.equal(h.saves.length, stage.pending ? 1 : 0, stage.name);
    }
  });

  test(`${label}: interrupted write and pending audit preserve partial updates and block an automatic retry`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture(); const h = harness(snapshot, ledger);
    const lostAck = rawError('write acknowledgement lost'); let updates = 0;
    let api!: Api;
    api = {
      async sync() { assert.equal(this, api); h.events.push('sync'); }, async shutdown() { assert.equal(this, api); h.events.push('shutdown'); },
      async updateTransaction(id, change) {
        assert.equal(this, api); h.events.push(`update:${id}:${change.date}`); updates++;
        const row = h.live.transactions.find(item => item.id === id); assert.ok(row); row.date = change.date;
        throw lostAck;
      },
    };
    const dependencies: Dependencies = { ...h.dependencies,
      async connect(syncId) { assert.equal(this, dependencies); h.events.push(`connect:${syncId}`); h.connections.push(syncId); return { api }; },
      async snapshot(received) { assert.equal(this, dependencies); assert.equal(received, api); h.events.push('snapshot'); return clone(h.live); },
      async backup(received, currency, before) { assert.equal(this, dependencies); assert.equal(received, api); assert.equal(currency, 'CLP'); assert.deepEqual(before, snapshot); h.events.push('backup'); return '/synthetic/series-backup'; },
    };
    h.expectReceiver(dependencies);
    assertRawError(await capture(amend(candidate, true, dependencies)), lostAck);
    assert.equal(updates, 1); assert.deepEqual(h.live.transactions.map(row => row.date), ['2024-08-22', '2024-09-28', '2024-11-19']);
    assert.deepEqual(h.ledger.historicalInstallmentSeriesDateCorrections?.[candidate.purchaseMessageId], {
      status: 'pending', candidate, backup: '/synthetic/series-backup',
    });
    assert.equal(h.saves.length, 1); assert.equal(h.events.filter(event => event === 'shutdown').length, 1);
    const beforeRetry = [...h.events]; h.expectReceiver(h.dependencies);
    const retryError = await capture(amend(candidate, true, h.dependencies));
    assert.ok(retryError instanceof Error); assert.equal(retryError.message, 'Pending series correction requires manual investigation');
    assert.deepEqual(h.events.slice(beforeRetry.length), ['require-run', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
    assert.equal(updates, 1); assert.equal(h.events.filter(event => event === 'backup').length, 1);
    assert.equal(h.ledger.historicalInstallmentSeriesDateCorrections?.[candidate.purchaseMessageId]?.status, 'pending');
  });

  test(`${label}: readback detects duplicates, altered rows and unrelated budget state while keeping pending audit`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture();
    const cases: Array<{ label: string; mutate(value: Snapshot): void }> = [
      { label: 'duplicate transaction IDs', mutate(value) { value.transactions[1]!.id = value.transactions[0]!.id; } },
      { label: 'changed target row', mutate(value) { value.transactions[2]!.notes = 'altered target'; } },
      { label: 'changed neighboring row', mutate(value) { value.transactions[0]!.notes = 'altered neighbor'; } },
      { label: 'unrelated balances', mutate(value) { value.balances['synthetic-account']!++; } },
      { label: 'unrelated rules', mutate(value) { value.rules.push({ id: 'unexpected-rule' }); } },
    ];
    for (const scenario of cases) {
      const h = harness(snapshot, ledger); let injected = false;
      const dependencies: Dependencies = { ...h.dependencies,
        async snapshot(api) { const result = await h.dependencies.snapshot.call(dependencies, api); if (h.snapshots.length === 6 && !injected) { injected = true; scenario.mutate(result); } return result; },
      };
      h.expectReceiver(dependencies); const error = await capture(amend(candidate, true, dependencies));
      assert.ok(error instanceof Error, scenario.label); assert.equal(injected, true); assert.equal(h.events.filter(event => event === 'shutdown').length, 2);
      assert.equal(h.artifacts.some(item => item.path.endsWith('/after.json')), false);
      assert.equal(h.ledger.historicalInstallmentSeriesDateCorrections?.[candidate.purchaseMessageId]?.status, 'pending');
      assert.equal(h.saves.length, 1); assert.deepEqual(h.live.transactions.map(row => row.date), ['2024-09-19', '2024-10-19', '2024-11-19']);
    }
  });

  test(`${label}: real delayed polling succeeds and the 30 by 200ms timeout leaves durable pending state`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture(); const h = harness(snapshot, ledger);
    let polls = 0; const dependencies: Dependencies = { ...h.dependencies,
      async snapshot(api) {
        const value = await h.dependencies.snapshot.call(dependencies, api);
        if (h.events.some(event => event.startsWith('update:')) && !h.events.includes('shutdown') && polls < 2) {
          polls++; value.transactions.find(row => row.id === 'series-3')!.date = '2024-10-19';
        }
        return value;
      },
    };
    h.expectReceiver(dependencies); const started = Date.now(); const result = await amend(candidate, true, dependencies);
    assert.ok(Date.now() - started >= 390); assert.equal(polls, 2); assert.equal(result.verified, true);
    assert.deepEqual(Object.keys(result), ['action', 'items', 'verified', 'backup']); assert.equal(h.events.filter(event => event === 'shutdown').length, 2);

    const timeout = harness(snapshot, ledger); let failedPolls = 0;
    const noVisibility: Dependencies = { ...timeout.dependencies,
      async snapshot(api) {
        const value = await timeout.dependencies.snapshot.call(noVisibility, api);
        if (timeout.events.some(event => event.startsWith('update:')) && !timeout.events.includes('shutdown')) {
          failedPolls++; value.transactions.find(row => row.id === 'series-3')!.date = '2024-10-19';
        }
        return value;
      },
    };
    timeout.expectReceiver(noVisibility); const time = Date.now(); const error = await capture(amend(candidate, true, noVisibility));
    assert.ok(error instanceof Error); assert.equal(error.name, 'AssertionError');
    assert.equal(error.message, 'Date update incomplete; inspect backup and pending audit');
    assert.ok(Date.now() - time >= 5900); assert.equal(failedPolls, 30);
    assert.equal(timeout.events.filter(event => event === 'shutdown').length, 1);
    assert.equal(timeout.ledger.historicalInstallmentSeriesDateCorrections?.[candidate.purchaseMessageId]?.status, 'pending');
    assert.equal(timeout.saves.length, 1); assert.equal(timeout.artifacts.some(item => item.path.endsWith('/after.json')), false);
  });
}

if (targetMode === 'legacy' || targetMode === 'both') register('legacy oracle', async () => legacy.amendSeriesDates);
if (targetMode === 'both' || targetMode === 'native') register('native application', native);
