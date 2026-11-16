import test from 'node:test';
import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

type Transaction = {
  id: string; account: string; payee: string; category: string; amount: number; date: string; notes: string;
  imported_id: string | null; is_parent: boolean; is_child: boolean; parent_id: string | null;
  transfer_id: string | null; schedule: string | null; reconciled: boolean; cleared: boolean;
  subtransactions: unknown[];
};
type Snapshot = {
  accounts: Array<{ id: string; closed: boolean; offbudget: boolean }>;
  payees: Array<{ id: string; name: string; transfer_acct: string | null }>;
  categories: Array<{ id: string }>; transactions: Transaction[]; rules: unknown[];
  schedules: unknown[]; balances: Record<string, number>;
};
type Candidate = {
  historicalInstallmentDateCorrection: true; currency: string; oldTransaction: Transaction;
  previous?: Transaction; previous2?: Transaction; next?: Transaction; next2?: Transaction;
  verifiedFinal?: { transaction: Transaction; statementFileId: string; seriesLabel: string };
  number: number; total: number; newDate: string; statementFileId: string;
  purchaseMessageId?: string; purchaseStatementFileId?: string; preserveCleared?: boolean; evidence: string;
};
type Audit = { status: string; candidate: Candidate; backup: string; verifiedAt?: string };
type Ledger = { historicalInstallmentDateCorrections?: Record<string, Audit>; records?: Record<string, unknown>; cashflows?: Record<string, unknown> };
type Api = {
  sync(): Promise<void>; shutdown(): Promise<void>;
  updateTransaction(id: string, change: { date: string }): Promise<void>;
};
type Dependencies = {
  connect(syncId: string): Promise<{ api: Api }>;
  snapshot(api: Api): Promise<Snapshot>;
  backup(api: Api, currency: string, before: Snapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<Ledger>;
  requireRun(): Promise<Ledger>;
  save(state: Ledger): Promise<void>;
};
type Result = { action: string; id: string; oldDate: string; newDate: string; verified?: boolean; backup?: string; candidate?: Candidate };
type Amend = (candidate: Candidate, commit: boolean, dependencies: Dependencies) => Promise<Result>;
type Module = { amendInstallmentDate: Amend };
type Metadata = {
  name: unknown; message: unknown; actual: unknown; expected: unknown;
  operator: unknown; code: unknown; generatedMessage: unknown;
};
type ErrorOracle = { fields: Metadata; own: Record<keyof Metadata, boolean> };

type Harness = {
  dependencies: Dependencies; events: string[]; connections: string[];
  artifacts: Array<{ path: string; value: unknown }>; snapshots: Snapshot[];
  saves: Ledger[]; get live(): Snapshot; get ledger(): Ledger;
  setLive(value: Snapshot): void; setLedger(value: Ledger): void;
  expectReceiver(value: Dependencies): void;
};

const tx = (id: string, date: string, number: number): Transaction => ({
  id, account: 'checking', payee: 'merchant', category: 'installments', amount: -1700700, date,
  notes: `Radar ${number}/12 #cuotas`, imported_id: null, is_parent: false, is_child: false,
  parent_id: null, transfer_id: null, schedule: null, reconciled: false, cleared: false, subtransactions: [],
});
const fixture = (): { candidate: Candidate; snapshot: Snapshot; ledger: Ledger } => {
  const previous = tx('previous', '2025-10-19', 9);
  const oldTransaction = tx('target', '2025-11-19', 10);
  const next = tx('next', '2025-12-19', 11);
  return {
    candidate: {
      historicalInstallmentDateCorrection: true, currency: 'CLP', oldTransaction,
      previous, next, number: 10, total: 12, newDate: '2025-11-20',
      statementFileId: 'statement_123', purchaseMessageId: 'abcd1234',
      evidence: 'Purchase and statement show installment 10 in November.',
    },
    snapshot: {
      accounts: [{ id: 'checking', closed: false, offbudget: false }],
      payees: [{ id: 'merchant', name: 'Merchant', transfer_acct: null }],
      categories: [{ id: 'installments' }], transactions: structuredClone([previous, oldTransaction, next]),
      rules: [], schedules: [], balances: { checking: -5102100 },
    },
    ledger: {},
  };
};
const clone = <T>(value: T): T => structuredClone(value);
const errorOracle = (error: unknown): ErrorOracle => {
  assert.ok(error instanceof Error);
  const value = error as Error & { actual?: unknown; expected?: unknown; operator?: unknown; code?: unknown; generatedMessage?: unknown };
  const fields: Metadata = {
    name: value.name, message: value.message, actual: value.actual, expected: value.expected,
    operator: value.operator, code: value.code, generatedMessage: value.generatedMessage,
  };
  const own: Record<keyof Metadata, boolean> = {
    name: Object.hasOwn(error, 'name'), message: Object.hasOwn(error, 'message'), actual: Object.hasOwn(error, 'actual'),
    expected: Object.hasOwn(error, 'expected'), operator: Object.hasOwn(error, 'operator'), code: Object.hasOwn(error, 'code'),
    generatedMessage: Object.hasOwn(error, 'generatedMessage'),
  };
  return { fields, own };
};
const assertionOracle = (actual: unknown, expected: unknown, message: string, strict = false): ErrorOracle => {
  try { if (strict) assert.equal(actual, expected, message); else assert.deepEqual(actual, expected, message); }
  catch (error) { return errorOracle(error); }
  throw new Error('Expected oracle values to differ');
};
const simpleAssertion = (message: string): ErrorOracle => ({
  fields: { name: 'AssertionError', message, actual: false, expected: true, operator: '==', code: 'ERR_ASSERTION', generatedMessage: false },
  own: { name: true, message: true, actual: true, expected: true, operator: true, code: true, generatedMessage: true },
});
const rawError = (message: string): ErrorOracle => ({
  fields: { name: 'Error', message, actual: undefined, expected: undefined, operator: undefined, code: undefined, generatedMessage: undefined },
  own: { name: false, message: true, actual: false, expected: false, operator: false, code: false, generatedMessage: false },
});
const assertErrorOracle = (error: unknown, expected: ErrorOracle): void => {
  const observed = errorOracle(error);
  assert.deepEqual(observed.fields, expected.fields);
  assert.deepEqual(observed.own, expected.own);
};
const captureError = async (operation: Promise<unknown>): Promise<unknown> => {
  try { await operation; } catch (error) { return error; }
  throw new Error('Expected operation to reject');
};
function harness(initial: Snapshot, initialLedger: Ledger): Harness {
  let live = clone(initial);
  let ledger = clone(initialLedger);
  const events: string[] = [];
  const connections: string[] = [];
  const artifacts: Array<{ path: string; value: unknown }> = [];
  const snapshots: Snapshot[] = [];
  const saves: Ledger[] = [];
  let api!: Api;
  let dependencyReceiver: Dependencies;
  api = {
    async sync() { assert.equal(this, api); events.push('sync'); },
    async shutdown() { assert.equal(this, api); events.push('shutdown'); },
    async updateTransaction(id, change) {
      assert.equal(this, api); events.push(`update:${id}:${change.date}`);
      const row = live.transactions.find(transaction => transaction.id === id);
      assert.ok(row); row.date = change.date;
    },
  };
  const dependencies: Dependencies = {
    async connect(syncId) {
      assert.equal(this, dependencyReceiver); events.push(`connect:${syncId}`); connections.push(syncId); return { api };
    },
    async snapshot(receivedApi) {
      assert.equal(this, dependencyReceiver); assert.equal(receivedApi, api); events.push('snapshot');
      const result = clone(live); snapshots.push(result); return result;
    },
    async backup(receivedApi, currency, before) {
      assert.equal(this, dependencyReceiver); assert.equal(receivedApi, api); events.push('backup');
      assert.equal(currency, 'CLP'); assert.deepEqual(before, initial); return '/synthetic/backup';
    },
    async json(path, value) {
      assert.equal(this, dependencyReceiver); events.push(path.endsWith('/after.json') ? 'after-artifact' : 'candidate-artifact');
      artifacts.push({ path, value });
    },
    async readState() { assert.equal(this, dependencyReceiver); events.push('read-state'); return clone(ledger); },
    async requireRun() { assert.equal(this, dependencyReceiver); events.push('require-run'); return clone(ledger); },
    async save(state) {
      assert.equal(this, dependencyReceiver); events.push('save'); saves.push(state); ledger = clone(state);
    },
  };
  dependencyReceiver = dependencies;
  return {
    dependencies, events, connections, artifacts, snapshots, saves,
    get live() { return live; }, get ledger() { return ledger; },
    setLive(value) { live = clone(value); }, setLedger(value) { ledger = clone(value); },
    expectReceiver(value) { dependencyReceiver = value; },
  };
}

const legacy: Module = await import(new URL('../../actual-installment-date.mjs', import.meta.url).href);
async function native(): Promise<Amend> {
  const module = await import(new URL('./installment-date-operations.ts', import.meta.url).href) as Module;
  assert.equal(module.amendInstallmentDate.length, 3);
  return module.amendInstallmentDate;
}
function group(label: string, load: () => Promise<Amend>): void {
  test(`${label}: unsupported currency has exact rejection and no port effects`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture();
    let touched = 0;
    const dependencies: Dependencies = new Proxy({} as Dependencies, {
      get() { touched++; throw new Error('unexpected port access'); },
    });
    await assert.rejects(amend({ ...candidate, currency: 'EUR' }, true, dependencies), error => {
      assertErrorOracle(error, simpleAssertion('Unsupported currency')); return true;
    });
    assert.equal(touched, 0); assert.deepEqual(snapshot.transactions.map(row => row.date), ['2025-10-19', '2025-11-19', '2025-12-19']);
    assert.deepEqual(ledger, {});
  });

  test(`${label}: preview reads state, commit requires a run, and completed commit reuses backup`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture();
    const preview = harness(snapshot, ledger);
    const previewResult = await amend(candidate, false, preview.dependencies);
    assert.deepEqual(previewResult, { action: 'amend-date', id: candidate.oldTransaction.id, oldDate: candidate.oldTransaction.date, newDate: candidate.newDate, candidate });
    assert.deepEqual(Object.keys(previewResult), ['action', 'id', 'oldDate', 'newDate', 'candidate']);
    assert.equal(previewResult.candidate, candidate);
    assert.deepEqual(preview.events, ['read-state', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
    assert.deepEqual(preview.connections, [BUDGETS.CLP.syncId]); assert.deepEqual(preview.artifacts, []);
    assert.deepEqual(preview.ledger, {}); assert.deepEqual(preview.live, snapshot);

    const completed: Ledger = { historicalInstallmentDateCorrections: {
      [candidate.oldTransaction.id]: { status: 'complete', candidate, backup: '/saved/backup', verifiedAt: '2026-01-01T00:00:00.000Z' },
    } };
    const current = clone(snapshot); current.transactions[1]!.date = candidate.newDate;
    const retry = harness(current, completed);
    const result = await amend(candidate, true, retry.dependencies);
    assert.deepEqual(result, { action: 'existing', id: candidate.oldTransaction.id, oldDate: candidate.oldTransaction.date, newDate: candidate.newDate, verified: true, backup: '/saved/backup' });
    assert.deepEqual(Object.keys(result), ['action', 'id', 'oldDate', 'newDate', 'verified', 'backup']);
    assert.deepEqual(retry.events, ['require-run', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
    assert.deepEqual(retry.connections, [BUDGETS.CLP.syncId]); assert.deepEqual(retry.artifacts, []);
    assert.deepEqual(retry.ledger, completed); assert.deepEqual(retry.live, current);
  });

  test(`${label}: commit preserves receivers, live budgets, ordered effects, fresh audit and full readback`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture();
    const h = harness(snapshot, ledger); const originalBudget = BUDGETS.CLP;
    let finalAudit: Audit | undefined; let finalLedger: Ledger | undefined; let requireReads = 0;
    const returnedLedgers: Ledger[] = [];
    const dependencies: Dependencies = {
      ...h.dependencies,
      async requireRun() {
        const state = await h.dependencies.requireRun.call(dependencies);
        requireReads++; returnedLedgers.push(state);
        if (requireReads === 3) {
          finalLedger = state;
          finalAudit = state.historicalInstallmentDateCorrections?.[candidate.oldTransaction.id];
        }
        return state;
      },
    };
    h.expectReceiver(dependencies);
    const replacement = { ...originalBudget, syncId: 'replacement-sync-id' };
    const descriptor = Object.getOwnPropertyDescriptor(BUDGETS, 'CLP'); let budgetReads = 0;
    Object.defineProperty(BUDGETS, 'CLP', { configurable: true, enumerable: true, get() { budgetReads++; return budgetReads === 1 ? originalBudget : replacement; } });
    try {
      const result = await amend(candidate, true, dependencies);
      assert.deepEqual(result, { action: 'amend-date', id: candidate.oldTransaction.id, oldDate: candidate.oldTransaction.date, newDate: candidate.newDate, verified: true, backup: '/synthetic/backup' });
      assert.deepEqual(Object.keys(result), ['action', 'id', 'oldDate', 'newDate', 'verified', 'backup']);
      assert.equal(Object.hasOwn(result, 'candidate'), false); assert.equal(budgetReads, 2);
      assert.deepEqual(h.connections, [originalBudget.syncId, replacement.syncId]);
      assert.deepEqual(h.events, [
        'require-run', `connect:${originalBudget.syncId}`, 'snapshot', 'backup', 'candidate-artifact', 'sync',
        'snapshot', 'require-run', 'save', `update:${candidate.oldTransaction.id}:${candidate.newDate}`,
        'snapshot', 'sync', 'shutdown', `connect:${replacement.syncId}`, 'snapshot', 'after-artifact',
        'require-run', 'save', 'shutdown',
      ]);
      assert.equal(h.saves.length, 2); assert.notEqual(h.saves[0], h.saves[1]);
      assert.equal(h.saves[0]?.historicalInstallmentDateCorrections?.[candidate.oldTransaction.id]?.status, 'pending');
      const complete = h.ledger.historicalInstallmentDateCorrections?.[candidate.oldTransaction.id];
      assert.equal(complete?.status, 'complete'); assert.deepEqual(complete?.candidate, candidate);
      assert.equal(finalAudit, h.saves[1]?.historicalInstallmentDateCorrections?.[candidate.oldTransaction.id]);
      assert.equal(finalLedger, h.saves[1]); assert.equal(returnedLedgers.length, 3);
      assert.notEqual(returnedLedgers[0], returnedLedgers[1]); assert.notEqual(returnedLedgers[1], returnedLedgers[2]);
      assert.equal(complete?.backup, '/synthetic/backup'); assert.equal(typeof complete?.verifiedAt, 'string');
      assert.deepEqual(Object.keys(h.ledger.historicalInstallmentDateCorrections ?? {}), [candidate.oldTransaction.id]);
      assert.deepEqual(h.artifacts.map(item => item.path), ['/synthetic/backup/installment-date-correction.json', '/synthetic/backup/after.json']);
      assert.equal((h.artifacts[0]?.value as { candidate: Candidate }).candidate, candidate);
      assert.deepEqual(h.artifacts[1]?.value, h.live); assert.notEqual(h.artifacts[1]?.value, h.live);
      assert.equal(h.live.transactions.length, snapshot.transactions.length);
      assert.deepEqual(h.live.transactions, snapshot.transactions.map(row => row.id === candidate.oldTransaction.id ? { ...row, date: candidate.newDate } : row));
      assert.deepEqual(h.live.accounts, snapshot.accounts); assert.deepEqual(h.live.payees, snapshot.payees);
      assert.deepEqual(h.live.categories, snapshot.categories); assert.deepEqual(h.live.rules, snapshot.rules);
      assert.deepEqual(h.live.schedules, snapshot.schedules); assert.deepEqual(h.live.balances, snapshot.balances);
      assert.equal(h.events.filter(event => event === 'shutdown').length, 2);
    } finally {
      if (descriptor) Object.defineProperty(BUDGETS, 'CLP', descriptor);
    }
  });

  test(`${label}: drift, changed pending audit, duplicate IDs and full-state differences fail before completion`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture();
    const drift = harness(snapshot, ledger);
    const driftDependencies: Dependencies = {
      ...drift.dependencies,
      async snapshot(api) {
        const received = await drift.dependencies.snapshot.call(driftDependencies, api);
        if (drift.snapshots.length === 2) received.balances.checking++;
        return received;
      },
    };
    drift.expectReceiver(driftDependencies);
    await assert.rejects(amend(candidate, true, driftDependencies), error => {
      const before = clone(snapshot); before.balances.checking++;
      assertErrorOracle(error, assertionOracle(before, snapshot, 'Budget changed before correction')); return true;
    });
    assert.equal(drift.events.includes(`update:${candidate.oldTransaction.id}:${candidate.newDate}`), false);
    assert.equal(drift.events.filter(event => event === 'backup').length, 1);
    assert.deepEqual(drift.ledger, {}); assert.equal(drift.events.filter(event => event === 'shutdown').length, 1);

    const tampered = harness(snapshot, ledger);
    const tamperedDependencies: Dependencies = {
      ...tampered.dependencies,
      async requireRun() {
        const state = await tampered.dependencies.requireRun.call(tamperedDependencies);
        if (tampered.events.filter(event => event === 'require-run').length === 3) {
          const audit = state.historicalInstallmentDateCorrections?.[candidate.oldTransaction.id];
          if (audit) audit.candidate = { ...candidate, evidence: 'changed' };
        }
        return state;
      },
    };
    tampered.expectReceiver(tamperedDependencies);
    await assert.rejects(amend(candidate, true, tamperedDependencies), error => {
      assertErrorOracle(error, assertionOracle({ ...candidate, evidence: 'changed' }, candidate, 'Pending audit changed')); return true;
    });
    assert.equal(tampered.events.includes('save') && tampered.events.at(-1) === 'save', false);
    assert.equal(tampered.ledger.historicalInstallmentDateCorrections?.[candidate.oldTransaction.id]?.status, 'pending');
    assert.equal(tampered.events.filter(event => event === 'shutdown').length, 2);

    const readbackCases: Array<{ mutate(state: Snapshot): void; expected: () => ErrorOracle }> = [
      { mutate(state) { state.transactions.push(clone(state.transactions[0]!)); }, expected: () => assertionOracle(4, 3, 'Unexpected transaction count', true) },
      { mutate(state) { state.transactions[0]!.id = candidate.oldTransaction.id; }, expected: () => assertionOracle(2, 3, 'Duplicate transaction IDs', true) },
      { mutate(state) { state.transactions[1]!.notes = 'target changed'; }, expected: () => assertionOracle({ ...candidate.oldTransaction, date: candidate.newDate, notes: 'target changed' }, { ...candidate.oldTransaction, date: candidate.newDate }, 'Transaction changed unexpectedly') },
      { mutate(state) { state.transactions[0]!.notes = 'neighbor changed'; }, expected: () => assertionOracle({ ...candidate.previous!, notes: 'neighbor changed' }, candidate.previous, 'Transaction changed unexpectedly') },
      { mutate(state) { state.balances.checking++; }, expected: () => assertionOracle({ checking: -5102099 }, { checking: -5102100 }, 'Unrelated balances changed') },
    ];
    for (const scenario of readbackCases) {
      const h = harness(snapshot, ledger); let afterMutation = false;
      const dependencies: Dependencies = {
        ...h.dependencies,
        async snapshot(api) {
          const value = await h.dependencies.snapshot.call(dependencies, api);
          if (h.snapshots.length === 4 && !afterMutation) { afterMutation = true; scenario.mutate(value); }
          return value;
        },
      };
      h.expectReceiver(dependencies);
      await assert.rejects(amend(candidate, true, dependencies), error => {
        assertErrorOracle(error, scenario.expected()); return true;
      });
      assert.equal(afterMutation, true); assert.equal(h.artifacts.some(item => item.path.endsWith('/after.json')), false);
      assert.equal(h.ledger.historicalInstallmentDateCorrections?.[candidate.oldTransaction.id]?.status, 'pending');
      assert.equal(h.events.filter(event => event === 'shutdown').length, 2);
    }
  });

  test(`${label}: interrupted acknowledgement leaves pending audit and refuses retry`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture();
    const h = harness(snapshot, ledger);
    const failingApi: Api = {
      async sync() { h.events.push('sync'); }, async shutdown() { h.events.push('shutdown'); },
      async updateTransaction(id, change) {
        h.events.push(`update:${id}:${change.date}`);
        const row = h.live.transactions.find(transaction => transaction.id === id); assert.ok(row); row.date = change.date;
        throw new Error('write acknowledgement lost');
      },
    };
    const dependencies: Dependencies = {
      ...h.dependencies,
      async connect(syncId) { assert.equal(this, dependencies); h.events.push(`connect:${syncId}`); h.connections.push(syncId); return { api: failingApi }; },
      async snapshot(receivedApi) { assert.equal(this, dependencies); assert.equal(receivedApi, failingApi); h.events.push('snapshot'); return clone(h.live); },
      async backup(receivedApi, currency, before) { assert.equal(this, dependencies); assert.equal(receivedApi, failingApi); assert.equal(currency, 'CLP'); assert.deepEqual(before, snapshot); h.events.push('backup'); return '/synthetic/backup'; },
    };
    h.expectReceiver(dependencies);
    const first = await captureError(amend(candidate, true, dependencies));
    assertErrorOracle(first, rawError('write acknowledgement lost'));
    assert.deepEqual(h.ledger.historicalInstallmentDateCorrections?.[candidate.oldTransaction.id], {
      status: 'pending', candidate, backup: '/synthetic/backup',
    });
    assert.equal(h.events.filter(event => event.startsWith('update:')).length, 1);
    assert.equal(h.events.filter(event => event === 'shutdown').length, 1);
    const eventsBeforeRetry = [...h.events];
    h.expectReceiver(h.dependencies);
    await assert.rejects(amend(candidate, true, h.dependencies), error => {
      assertErrorOracle(error, rawError('Pending date correction requires manual investigation')); return true;
    });
    assert.deepEqual(h.events.slice(eventsBeforeRetry.length), ['require-run', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
    assert.equal(h.events.filter(event => event.startsWith('update:')).length, 1);
    assert.equal(h.events.filter(event => event === 'backup').length, 1);
    assert.equal(h.ledger.historicalInstallmentDateCorrections?.[candidate.oldTransaction.id]?.status, 'pending');
  });

  test(`${label}: delayed visibility polls with real waits and visibility timeout shuts down`, async () => {
    const amend = await load(); const { candidate, snapshot, ledger } = fixture();
    const delayed = harness(snapshot, ledger); let snapshotsAfterWrite = 0;
    const dependencies: Dependencies = {
      ...delayed.dependencies,
      async snapshot(api) {
        const value = await delayed.dependencies.snapshot.call(dependencies, api);
        if (delayed.events.includes(`update:${candidate.oldTransaction.id}:${candidate.newDate}`)) {
          if (!delayed.events.includes('shutdown')) {
            snapshotsAfterWrite++;
            if (snapshotsAfterWrite < 3) value.transactions.find(row => row.id === candidate.oldTransaction.id)!.date = candidate.oldTransaction.date;
          }
        }
        return value;
      },
    };
    delayed.expectReceiver(dependencies);
    const started = Date.now();
    const result = await amend(candidate, true, dependencies);
    assert.equal(Date.now() - started >= 390, true); assert.equal(result.verified, true);
    assert.deepEqual(Object.keys(result), ['action', 'id', 'oldDate', 'newDate', 'verified', 'backup']);
    assert.equal(snapshotsAfterWrite, 3); assert.equal(delayed.events.filter(event => event.startsWith('update:')).length, 1);
    assert.equal(delayed.events.filter(event => event === 'shutdown').length, 2);

    const timeout = harness(snapshot, ledger); let polls = 0;
    const noVisibility: Dependencies = {
      ...timeout.dependencies,
      async snapshot(api) {
        const value = await timeout.dependencies.snapshot.call(noVisibility, api);
        if (timeout.events.includes(`update:${candidate.oldTransaction.id}:${candidate.newDate}`)) {
          polls++; value.transactions.find(row => row.id === candidate.oldTransaction.id)!.date = candidate.oldTransaction.date;
        }
        return value;
      },
    };
    timeout.expectReceiver(noVisibility);
    const duration = Date.now();
    const failure = await captureError(amend(candidate, true, noVisibility));
    assertErrorOracle(failure, simpleAssertion('Date update incomplete; inspect source and backup'));
    assert.equal(Date.now() - duration >= 5900, true); assert.equal(polls, 30);
    assert.equal(timeout.events.filter(event => event === 'shutdown').length, 1);
    assert.equal(timeout.ledger.historicalInstallmentDateCorrections?.[candidate.oldTransaction.id]?.status, 'pending');
    assert.equal(timeout.events.filter(event => event === 'save').length, 1);
    assert.equal(timeout.events.includes('after-artifact'), false);
  });
}

group('legacy oracle', async () => legacy.amendInstallmentDate);
group('native application', native);
