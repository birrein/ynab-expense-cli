import assert from 'node:assert/strict';
import test from 'node:test';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyIncomeDate } from '../domain/historical-income-date-policy.ts';
import { correctIncomeDate } from './historical-income-date-operations.ts';

type Candidate = Parameters<typeof classifyIncomeDate>[0] & { currency: keyof typeof BUDGETS };
type Snapshot = Parameters<typeof classifyIncomeDate>[1];
type Ledger = Parameters<typeof classifyIncomeDate>[2];
type Api = {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  updateTransaction(id: string, patch: { date: string }): Promise<void>;
};
type Dependencies = {
  expectedPlan: string;
  connect(syncId: string): Promise<{ api: Api }>;
  snapshot(api: Api): Promise<Snapshot>;
  readState(): Promise<Ledger>;
  requireRun(): Promise<Ledger>;
  save(value: Ledger): Promise<void>;
  backup(api: Api, currency: string, state: Snapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readonly readDashboard?: (api: Api) => Promise<unknown>;
};

type Harness = {
  candidate: Candidate;
  initial: Snapshot;
  dependencies: Dependencies;
  events: string[];
  get live(): Snapshot;
  get ledger(): Ledger;
};

const transaction = {
  id: 'income', account: 'checking', date: '2024-08-30', amount: 919900,
  payee: 'dsac', category: 'subscriptions', notes: 'Github Copilot', cleared: false,
  transfer_id: null, imported_id: null,
};
const candidate: Candidate = {
  historicalIncomeStatementDate: true,
  currency: 'CLP',
  oldTransaction: transaction,
  newDate: '2024-09-02',
  oldStatementId: 'old-statement',
  newStatementId: 'new-statement',
  expectedPayeeName: 'DSAC',
  statementCounterparty: 'DSAC CHILE SPA',
  evidence: 'Both statements and the historical payer uniquely identify the same credit and bank posting date.',
};
const snapshot: Snapshot = {
  accounts: [{ id: 'checking' }],
  payees: [{ id: 'dsac', name: 'DSAC' }],
  transactions: [transaction],
  balances: { checking: 919900 },
  categories: [], rules: [], schedules: [],
};
const clone = <T,>(value: T): T => structuredClone(value);
type OperationResult = Awaited<ReturnType<typeof correctIncomeDate>>;
function previewResult(result: OperationResult) {
  if (!('candidate' in result) || result.action !== 'correct') throw new Error('Expected a correction preview');
  return result;
}
function correctClassification(result: ReturnType<typeof classifyIncomeDate>) {
  if (result.action !== 'correct') throw new Error('Expected a correction classification');
  return result;
}

function harness(options: { failUpdate?: boolean; dashboard?: boolean } = {}): Harness {
  let live = clone(snapshot);
  let ledger: Ledger = {};
  const events: string[] = [];
  const api: Api = {
    async sync() { events.push('sync'); },
    async shutdown() { events.push('shutdown'); },
    async updateTransaction(id, patch) {
      events.push(`update:${id}:${patch.date}`);
      if (options.failUpdate) throw new Error('interrupted');
      const item = live.transactions.find((entry) => entry.id === id);
      assert.ok(item);
      item.date = patch.date;
    },
  };
  let dependencies!: Dependencies;
  const dashboard = async function (this: Dependencies, _api: Api): Promise<unknown> {
    assert.equal(this, dependencies);
    events.push('dashboard:call');
    return [{ id: 'dashboard' }];
  };
  dependencies = {
    expectedPlan: '',
    async connect(syncId) {
      events.push(`connect:${syncId}`);
      return { api };
    },
    async snapshot(_api) {
      events.push('snapshot');
      return clone(live);
    },
    async readState() {
      events.push('readState');
      return clone(ledger);
    },
    async requireRun() {
      events.push('requireRun');
      return clone(ledger);
    },
    async save(value) {
      ledger = clone(value);
      const status = ledger.incomeStatementDateCorrections?.income?.status;
      events.push(`save:${String(status)}`);
    },
    async backup(_api, currency, state) {
      events.push(`backup:${currency}`);
      const { dashboards, ...stateWithoutDashboards } = state;
      assert.deepEqual(stateWithoutDashboards, snapshot);
      if (dashboards) assert.deepEqual(dashboards, [{ id: 'dashboard' }]);
      return '/backup';
    },
    async json(path) {
      events.push(`json:${path.split('/').at(-1)}`);
    },
  };
  if (options.dashboard) Object.defineProperty(dependencies, 'readDashboard', {
    get() {
      events.push('dashboard:get');
      return dashboard;
    },
  });
  return {
    candidate: clone(candidate), initial: clone(snapshot), dependencies, events,
    get live() { return live; },
    get ledger() { return ledger; },
  };
}

test('preview reads state before connecting and preserves the legacy preview result and teardown order', async () => {
  const h = harness();
  const result = previewResult(await correctIncomeDate(h.candidate, false, h.dependencies));
  assert.equal(result.action, 'correct');
  assert.deepEqual(result.candidate, h.candidate);
  assert.equal(result.planHash, correctClassification(classifyIncomeDate(h.candidate, h.initial, {})).planHash);
  assert.deepEqual(h.events, [
    'readState', `connect:${BUDGETS.CLP.syncId}`,
    'snapshot', 'shutdown',
  ]);
  assert.deepEqual(h.ledger, {});
  assert.deepEqual(h.live, h.initial);
});

test('commit preserves the observed legacy write, verification, artifact, audit, and shutdown order', async () => {
  const h = harness();
  const preview = previewResult(await correctIncomeDate(h.candidate, false, h.dependencies));
  h.dependencies.expectedPlan = preview.planHash;
  h.events.length = 0;
  const result = await correctIncomeDate(h.candidate, true, h.dependencies);
  assert.deepEqual(result, { action: 'correct', id: 'income', verified: true, backup: '/backup' });
  assert.deepEqual(h.events, [
    'requireRun', `connect:${BUDGETS.CLP.syncId}`,
    'snapshot', 'backup:CLP', 'json:income-statement-date.json', 'sync', 'snapshot',
    'requireRun', 'save:pending', 'requireRun', 'update:income:2024-09-02',
    'snapshot', 'sync', 'shutdown', `connect:${BUDGETS.CLP.syncId}`,
    'snapshot', 'json:after.json', 'requireRun', 'save:complete', 'shutdown',
  ]);
  assert.deepEqual(h.live.transactions, [{ ...h.candidate.oldTransaction, date: h.candidate.newDate }]);
  assert.deepEqual(h.live.balances, h.initial.balances);
  assert.deepEqual(h.ledger.incomeStatementDateCorrections?.income, {
    status: 'complete', candidate: h.candidate, planHash: preview.planHash,
    backup: '/backup', verifiedAt: h.ledger.incomeStatementDateCorrections?.income?.verifiedAt,
  });
  assert.equal(typeof h.ledger.incomeStatementDateCorrections?.income?.verifiedAt, 'string');
});

test('pending audit blocks retry before reconnecting; interrupted writes remain pending', async () => {
  const h = harness({ failUpdate: true });
  const preview = previewResult(await correctIncomeDate(h.candidate, false, h.dependencies));
  h.dependencies.expectedPlan = preview.planHash;
  await assert.rejects(correctIncomeDate(h.candidate, true, h.dependencies), /interrupted/);
  assert.equal(h.ledger.incomeStatementDateCorrections?.income?.status, 'pending');
  assert.deepEqual(h.live, h.initial);
  const eventsBeforeRetry = [...h.events];
  await assert.rejects(correctIncomeDate(h.candidate, true, h.dependencies), /Pending correction requires investigation/);
  assert.deepEqual(h.events.slice(eventsBeforeRetry.length), ['requireRun']);
  assert.deepEqual(h.live, h.initial);
  assert.equal(h.ledger.incomeStatementDateCorrections?.income?.status, 'pending');
});

test('completed audited retry reconnects and snapshots but performs no dashboard, backup, artifact, or save', async () => {
  const h = harness();
  const preview = previewResult(await correctIncomeDate(h.candidate, false, h.dependencies));
  h.dependencies.expectedPlan = preview.planHash;
  await correctIncomeDate(h.candidate, true, h.dependencies);
  Object.defineProperty(h.dependencies, 'readDashboard', {
    get() {
      h.events.push('dashboard:get');
      return async function (this: Dependencies) {
        assert.equal(this, h.dependencies);
        h.events.push('dashboard:call');
        return [{ id: 'dashboard' }];
      };
    },
  });
  h.events.length = 0;
  const prior = h.ledger.incomeStatementDateCorrections?.income;
  assert.ok(prior);
  const result = await correctIncomeDate(h.candidate, true, h.dependencies);
  assert.deepEqual(result, { action: 'existing', verified: true, backup: '/backup' });
  assert.equal(Object.hasOwn(result, 'id'), false);
  assert.deepEqual(h.events, [
    'requireRun', `connect:${BUDGETS.CLP.syncId}`,
    'snapshot', 'shutdown',
  ]);
  assert.deepEqual(h.ledger.incomeStatementDateCorrections?.income, prior);
});

test('dashboard access remains dynamically repeated with the original dependency receiver', async () => {
  const h = harness({ dashboard: true });
  const preview = previewResult(await correctIncomeDate(h.candidate, false, h.dependencies));
  h.dependencies.expectedPlan = preview.planHash;
  h.events.length = 0;
  await correctIncomeDate(h.candidate, true, h.dependencies);
  assert.equal(h.events.filter((entry) => entry === 'dashboard:get').length, 6);
  assert.equal(h.events.filter((entry) => entry === 'dashboard:call').length, 3);
  assert.deepEqual(h.events.filter((entry) => entry.startsWith('dashboard:')), [
    'dashboard:get', 'dashboard:get', 'dashboard:call',
    'dashboard:get', 'dashboard:get', 'dashboard:call',
    'dashboard:get', 'dashboard:get', 'dashboard:call',
  ]);
});
