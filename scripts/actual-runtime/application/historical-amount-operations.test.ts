import test from 'node:test';
import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

type Transaction = {
  id: string; account: string; date: string; amount: number; payee: string; category: string;
  notes: string; imported_id: string | null; is_parent: boolean; is_child: boolean;
  parent_id: string | null; transfer_id: string | null; subtransactions: unknown[];
  reconciled: boolean; cleared: boolean; schedule: string | null;
};
type Snapshot = {
  accounts: Array<{ id: string; closed: boolean; offbudget: boolean }>;
  transactions: Transaction[]; categories: Array<{ id: string }>; payees: Array<{ id: string }>;
  rules: unknown[]; schedules: unknown[]; balances: Record<string, number>;
};
type Candidate = {
  historicalExpenseAmountCorrection: true; currency: string; oldTransaction: Transaction;
  newAmount: number; statementId: string; receiptId: string; evidence: string;
};
type Ledger = {
  historicalExpenseAmountCorrections?: Record<string, {
    candidate: Candidate; backup: string; verifiedAt: string;
  }>;
  [key: string]: unknown;
};
type Api = {
  sync(): Promise<void>; shutdown(): Promise<void>;
  updateTransaction(id: string, change: { amount: number }): Promise<void>;
  getTransactions(account: string, since: string, until: string): Promise<Transaction[]>;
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
type Result = {
  action: string; id: string; oldAmount: number; newAmount: number;
  balanceDelta?: number; verified?: boolean; backup?: string;
  candidate?: Candidate;
};
type Correct = (candidate: unknown, commit: boolean, dependencies: Dependencies) => Promise<Result>;
type Module = { correctHistoricalAmount: Correct };
type Loader = () => Promise<Correct>;
type AssertionMetadata = {
  name: unknown; message: unknown; actual: unknown; expected: unknown;
  operator: unknown; code: unknown; generatedMessage: unknown;
};

const old: Transaction = {
  id: 'amount-target', account: 'checking', date: '2024-09-19', amount: -14958400,
  payee: 'merchant', category: 'games', notes: 'GAES 11/12 #cuotas', imported_id: null,
  is_parent: false, is_child: false, parent_id: null, transfer_id: null,
  subtransactions: [], reconciled: false, cleared: true, schedule: null,
};
const candidate = (): Candidate => ({
  historicalExpenseAmountCorrection: true, currency: 'CLP', oldTransaction: structuredClone(old),
  newAmount: -14958300, statementId: 'statement_target_123', receiptId: '18643987b3ef2860',
  evidence: 'The statement and receipt identify this exact purchase and amount.',
});
const snapshot = (transactions: Transaction[] = [structuredClone(old)]): Snapshot => ({
  accounts: [{ id: 'checking', closed: false, offbudget: false }], transactions,
  categories: [{ id: 'games' }], payees: [{ id: 'merchant' }], rules: [], schedules: [],
  balances: { checking: transactions.reduce((sum, transaction) => sum + transaction.amount, 0) },
});
const metadata = (error: unknown): AssertionMetadata => {
  assert.ok(error instanceof Error);
  const value = error as Error & {
    actual?: unknown; expected?: unknown; operator?: unknown; code?: unknown; generatedMessage?: unknown;
  };
  return {
    name: value.name, message: value.message, actual: value.actual, expected: value.expected,
    operator: value.operator, code: value.code, generatedMessage: value.generatedMessage,
  };
};
const simpleAssertion = (message: string): AssertionMetadata => ({
  name: 'AssertionError', message, actual: false, expected: true, operator: '==',
  code: 'ERR_ASSERTION', generatedMessage: false,
});
const same = <T>(value: T): T => structuredClone(value);
const orderedFixture = (value: unknown): unknown => Array.isArray(value) ? value.map(orderedFixture) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, orderedFixture((value as Record<string, unknown>)[key])])) : value;
function expectedAssertion(actual: unknown, expected: unknown, message: string, operator: 'deepStrictEqual' | 'strictEqual' = 'deepStrictEqual'): AssertionMetadata {
  try {
    if (operator === 'strictEqual') assert.equal(actual, expected, message);
    else assert.deepEqual(orderedFixture(actual), orderedFixture(expected), message);
  } catch (error) {
    return metadata(error);
  }
  throw new Error('Assertion oracle fixtures must differ');
}

function harness(initial = snapshot(), initialLedger: Ledger = {}): {
  dependencies: Dependencies; events: string[]; live: Snapshot; ledger: Ledger;
  connections: string[]; artifacts: Array<{ path: string; value: unknown }>;
  setLedger(value: Ledger): void;
  expectReceiver(value: Dependencies): void;
} {
  let live = same(initial);
  let ledger = initialLedger;
  const events: string[] = [];
  const connections: string[] = [];
  const artifacts: Array<{ path: string; value: unknown }> = [];
  let api!: Api;
  let dependencyReceiver: Dependencies;
  api = {
    async sync() { assert.equal(this, api); events.push('sync'); },
    async shutdown() { assert.equal(this, api); events.push('shutdown'); },
    async updateTransaction(id, change) {
      assert.equal(this, api); events.push(`update:${id}:${change.amount}`);
      const row = live.transactions.find(transaction => transaction.id === id);
      assert.ok(row); row.amount = change.amount;
      live.balances[row.account] += change.amount - old.amount;
    },
    async getTransactions(account, since, until) {
      assert.equal(this, api); events.push(`get:${account}:${since}:${until}`);
      return same(live.transactions.filter(row => row.account === account && row.date >= since && row.date <= until));
    },
  };
  const dependencies: Dependencies = {
    async connect(syncId) { assert.equal(this, dependencyReceiver); events.push(`connect:${syncId}`); connections.push(syncId); return { api }; },
    async snapshot(receivedApi) { assert.equal(this, dependencyReceiver); assert.equal(receivedApi, api); events.push('snapshot'); return same(live); },
    async backup(receivedApi, currency, before) { assert.equal(this, dependencyReceiver); assert.equal(receivedApi, api); events.push('backup'); assert.equal(currency, 'CLP'); assert.deepEqual(before, initial); return '/synthetic/backup'; },
    async json(path, value) { assert.equal(this, dependencyReceiver); events.push(path.endsWith('/after.json') ? 'after-artifact' : 'candidate-artifact'); artifacts.push({ path, value: same(value) }); },
    async readState() { assert.equal(this, dependencyReceiver); events.push('read-state'); return ledger; },
    async requireRun() { assert.equal(this, dependencyReceiver); events.push('require-run'); return ledger; },
    async save(state) { assert.equal(this, dependencyReceiver); events.push('save'); ledger = state; },
  };
  dependencyReceiver = dependencies;
  return {
    dependencies, events, connections, artifacts,
    get live() { return live; }, get ledger() { return ledger; },
    setLedger(value) { ledger = value; },
    expectReceiver(value) { dependencyReceiver = value; },
  };
}

function register(label: string, load: Loader): void {
  test(`${label}: unsupported currency rejects before dependency calls; preview reads, classifies, and shuts down`, async () => {
    const correct = await load();
    const rejected = harness();
    let calls = 0;
    const untouched: Dependencies = new Proxy(rejected.dependencies, {
      get(target, property, receiver) {
        if (property === 'connect' || property === 'snapshot' || property === 'backup' || property === 'json' || property === 'readState' || property === 'requireRun' || property === 'save') {
          return (...args: unknown[]) => { calls++; throw new Error(`unexpected ${String(property)}: ${String(args.length)}`); };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    await assert.rejects(correct({ ...candidate(), currency: 'EUR' }, true, untouched), error => {
      assert.deepEqual(metadata(error), simpleAssertion('Unsupported currency'));
      return true;
    });
    assert.equal(calls, 0); assert.deepEqual(rejected.events, []); assert.deepEqual(rejected.ledger, {});

    const preview = harness();
    const previewCandidate = candidate();
    const plan = await correct(previewCandidate, false, preview.dependencies);
    assert.deepEqual(plan, { action: 'correct', id: old.id, oldAmount: old.amount, newAmount: previewCandidate.newAmount, balanceDelta: 100, candidate: previewCandidate });
    assert.equal(plan.candidate, previewCandidate);
    assert.deepEqual(preview.events, ['read-state', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
    assert.deepEqual(preview.connections, [BUDGETS.CLP.syncId]);
    assert.deepEqual(preview.artifacts, []); assert.deepEqual(preview.ledger, {});
  });

  test(`${label}: completed retry requires run and returns saved backup without effects`, async () => {
    const correct = await load();
    const p = candidate();
    const saved = { candidate: p, backup: '/saved/backup', verifiedAt: '2026-01-01T00:00:00.000Z' };
    const live = snapshot([{ ...structuredClone(old), amount: p.newAmount }]);
    const state: Ledger = { historicalExpenseAmountCorrections: { [old.id]: saved } };
    const h = harness(live, state);
    const result = await correct(p, true, h.dependencies);
    assert.deepEqual(result, { action: 'existing', id: old.id, oldAmount: old.amount, newAmount: p.newAmount, verified: true, backup: saved.backup });
    assert.deepEqual(h.events, ['require-run', `connect:${BUDGETS.CLP.syncId}`, 'snapshot', 'shutdown']);
    assert.deepEqual(h.connections, [BUDGETS.CLP.syncId]); assert.deepEqual(h.artifacts, []);
    assert.equal(h.ledger, state); assert.deepEqual(h.ledger, state);
    assert.equal(h.live.transactions[0]?.amount, p.newAmount);
  });

  test(`${label}: commit preserves dynamic budget reads, public receivers, artifact order, and in-place audit identity`, async () => {
    const correct = await load();
    const p = candidate(); const h = harness();
    const state = h.ledger;
    const budget = BUDGETS.CLP;
    const replacement = { ...budget, syncId: 'replacement-sync-id' };
    const descriptor = Object.getOwnPropertyDescriptor(BUDGETS, 'CLP');
    let budgetReads = 0;
    Object.defineProperty(BUDGETS, 'CLP', { configurable: true, enumerable: true, get() { return ++budgetReads === 1 ? budget : replacement; } });
    try {
      const result = await correct(p, true, h.dependencies);
      assert.deepEqual(result, { action: 'correct', id: old.id, oldAmount: old.amount, newAmount: p.newAmount, balanceDelta: 100, verified: true, backup: '/synthetic/backup' });
      assert.equal(budgetReads, 2);
      assert.deepEqual(h.connections, [budget.syncId, replacement.syncId]);
      assert.deepEqual(h.events, [
        'require-run', `connect:${budget.syncId}`, 'snapshot', 'backup', 'candidate-artifact', 'sync',
        'snapshot', 'require-run', `update:${old.id}:${p.newAmount}`, `get:${old.account}:${old.date}:${old.date}`,
        'sync', 'shutdown', `connect:${replacement.syncId}`, 'snapshot', 'after-artifact', 'require-run', 'save', 'shutdown',
      ]);
      assert.equal(h.ledger, state);
      assert.deepEqual(Object.keys(state.historicalExpenseAmountCorrections ?? {}), [old.id]);
      const audit = state.historicalExpenseAmountCorrections?.[old.id];
      assert.deepEqual(audit, { candidate: p, backup: '/synthetic/backup', verifiedAt: audit?.verifiedAt });
      assert.equal(typeof audit?.verifiedAt, 'string');
      assert.deepEqual(h.artifacts.map(item => item.path), ['/synthetic/backup/historical-amount-correction.json', '/synthetic/backup/after.json']);
      assert.deepEqual(h.artifacts[0]?.value, { candidate: p });
      assert.deepEqual(h.artifacts[1]?.value, h.live);
      assert.equal(h.live.transactions[0]?.amount, p.newAmount);
      assert.equal(h.live.balances[old.account], old.amount + 100);
    } finally {
      if (descriptor) Object.defineProperty(BUDGETS, 'CLP', descriptor);
    }
  });

  test(`${label}: prewrite drift and lost acknowledgement fail closed without pending intent`, async () => {
    const correct = await load();
    const p = candidate();
    const drift = harness();
    const driftDependencies: Dependencies = {
      ...drift.dependencies,
      async backup(api, currency, before) {
        const dir = await drift.dependencies.backup.call(this, api, currency, before);
        drift.live.balances[old.account]++;
        return dir;
      },
    };
    drift.expectReceiver(driftDependencies);
    const changedBeforeWrite = snapshot();
    changedBeforeWrite.balances[old.account]++;
    const driftError = expectedAssertion(changedBeforeWrite, snapshot(), 'Budget changed before correction');
    await assert.rejects(correct(p, true, driftDependencies), error => {
      assert.deepEqual(metadata(error), driftError);
      return true;
    });
    assert.equal(drift.events.includes(`update:${old.id}:${p.newAmount}`), false);
    assert.equal(drift.events.filter(event => event === 'backup').length, 1);
    assert.equal(drift.ledger.historicalExpenseAmountCorrections, undefined);
    assert.equal(drift.events.filter(event => event === 'shutdown').length, 1);

    const lost = harness();
    const lostApi: Api = {
      async sync() { assert.equal(this, lostApi); lost.events.push('sync'); }, async shutdown() { assert.equal(this, lostApi); lost.events.push('shutdown'); },
      async updateTransaction() { assert.equal(this, lostApi); lost.events.push('lost-ack'); throw new Error('write acknowledgement lost'); },
      async getTransactions() { assert.equal(this, lostApi); return same(lost.live.transactions); },
    };
    const lostDependencies: Dependencies = {
      ...lost.dependencies,
      async connect(syncId) { assert.equal(this, lostDependencies); lost.connections.push(syncId); lost.events.push(`connect:${syncId}`); return { api: lostApi }; },
      async snapshot(receivedApi) { assert.equal(this, lostDependencies); assert.equal(receivedApi, lostApi); lost.events.push('snapshot'); return same(lost.live); },
      async backup(receivedApi, currency, before) { assert.equal(this, lostDependencies); assert.equal(receivedApi, lostApi); assert.equal(currency, 'CLP'); assert.deepEqual(before, snapshot()); lost.events.push('backup'); return '/synthetic/backup'; },
    };
    lost.expectReceiver(lostDependencies);
    await assert.rejects(correct(p, true, lostDependencies), error => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'write acknowledgement lost');
      return true;
    });
    assert.equal(lost.events.includes('lost-ack'), true);
    assert.equal(lost.ledger.historicalExpenseAmountCorrections, undefined);
    assert.equal(lost.events.filter(event => event === 'shutdown').length, 1);
    assert.equal(lost.events.includes('after-artifact'), false);
    assert.equal(lost.events.includes('save'), false);
  });

  test(`${label}: real polling timeout performs fifty reads and cleans up`, async () => {
    const correct = await load(); const h = harness();
    let reads = 0;
    const api: Api = {
      async sync() { assert.equal(this, api); h.events.push('sync'); }, async shutdown() { assert.equal(this, api); h.events.push('shutdown'); },
      async updateTransaction(id, change) { assert.equal(this, api); h.events.push(`update:${id}:${change.amount}`); },
      async getTransactions(account, since, until) { assert.equal(this, api); reads++; h.events.push(`get:${account}:${since}:${until}`); return []; },
    };
    const dependencies: Dependencies = {
      ...h.dependencies,
      async connect(syncId) { assert.equal(this, dependencies); h.events.push(`connect:${syncId}`); return { api }; },
      async snapshot(receivedApi) { assert.equal(this, dependencies); assert.equal(receivedApi, api); h.events.push('snapshot'); return same(h.live); },
      async backup(receivedApi, currency, before) { assert.equal(this, dependencies); assert.equal(receivedApi, api); assert.equal(currency, 'CLP'); assert.deepEqual(before, snapshot()); h.events.push('backup'); return '/synthetic/backup'; },
    };
    h.expectReceiver(dependencies);
    const timeoutError = expectedAssertion(undefined, { ...old, amount: candidate().newAmount }, 'Updated transaction differs; inspect backup and live state');
    const started = Date.now();
    await assert.rejects(correct(candidate(), true, dependencies), error => {
      assert.deepEqual(metadata(error), timeoutError);
      return true;
    });
    assert.equal(Date.now() - started >= 4900, true);
    assert.equal(reads, 50);
    assert.equal(h.events.filter(event => event.startsWith('get:')).length, 50);
    assert.equal(h.events.filter(event => event === 'shutdown').length, 1);
    assert.equal(h.events.filter(event => event.startsWith('connect:')).length, 1);
    assert.equal(h.ledger.historicalExpenseAmountCorrections, undefined);
    assert.equal(h.events.includes('after-artifact'), false);
    assert.equal(h.events.includes('save'), false);
  });

  test(`${label}: reconnect verifies complete state before audit and rejects concurrent audit`, async () => {
    const correct = await load(); const p = candidate();
    const correctedTransaction = { ...same(old), amount: p.newAmount };
    const { transactions: ignored, ...expectedRest } = snapshot([correctedTransaction]);
    const changedRest = same(expectedRest); changedRest.balances[old.account]++;
    const neighbor = { ...same(old), id: 'neighbor', amount: -100 };
    const cases: Array<{ initial?: Snapshot; mutate(state: Snapshot): void; error: AssertionMetadata }> = [
      { mutate(state) { state.balances[old.account]++; }, error: expectedAssertion(changedRest, expectedRest, 'Unrelated state or balances changed') },
      { mutate(state) { state.transactions.push({ ...same(old), id: 'duplicate' }); }, error: expectedAssertion(2, 1, 'Transaction count changed', 'strictEqual') },
      { mutate(state) { state.transactions[0]!.notes = 'concurrent'; }, error: expectedAssertion({ ...correctedTransaction, notes: 'concurrent' }, correctedTransaction, 'Transaction differs') },
      { initial: snapshot([same(old), neighbor]), mutate(state) { state.transactions[1]!.id = old.id; }, error: expectedAssertion(1, 2, 'Duplicate transaction ID', 'strictEqual') },
    ];
    for (const scenario of cases) {
      const h = harness(scenario.initial); let snapshots = 0;
      const dependencies: Dependencies = {
        ...h.dependencies,
        async snapshot(api) {
          assert.equal(this, dependencies);
          snapshots++;
          if (snapshots === 3) scenario.mutate(h.live);
          return h.dependencies.snapshot.call(dependencies, api);
        },
      };
      h.expectReceiver(dependencies);
      await assert.rejects(correct(p, true, dependencies), error => {
        assert.deepEqual(metadata(error), scenario.error);
        return true;
      });
      assert.equal(h.events.includes('after-artifact'), false);
      assert.equal(h.events.includes('save'), false);
      assert.equal(h.ledger.historicalExpenseAmountCorrections, undefined);
      assert.equal(h.events.filter(event => event === 'shutdown').length, 2);
      assert.equal(h.connections.length, 2);
    }

    const concurrent = harness();
    const dependencies: Dependencies = {
      ...concurrent.dependencies,
      async requireRun() {
        assert.equal(this, dependencies);
        concurrent.events.push('require-run');
        if (concurrent.events.filter(event => event === 'require-run').length === 3) {
          concurrent.ledger.historicalExpenseAmountCorrections = { [old.id]: { candidate: p, backup: '/other', verifiedAt: '2026-01-01T00:00:00.000Z' } };
        }
        return concurrent.ledger;
      },
    };
    concurrent.expectReceiver(dependencies);
    await assert.rejects(correct(p, true, dependencies), error => {
      assert.deepEqual(metadata(error), simpleAssertion('Audit appeared concurrently'));
      return true;
    });
    assert.equal(concurrent.events.includes('after-artifact'), true);
    assert.equal(concurrent.events.includes('save'), false);
    assert.equal(concurrent.ledger.historicalExpenseAmountCorrections?.[old.id]?.backup, '/other');
    assert.equal(concurrent.events.filter(event => event === 'shutdown').length, 2);
  });
}

const legacy: Module = await import(new URL('../../actual-historical-amount.mjs', import.meta.url).href);
register('legacy oracle', async () => legacy.correctHistoricalAmount);
register('native contract', async () => {
  const native: Module = await import(new URL('./historical-amount-operations.ts', import.meta.url).href);
  assert.equal(native.correctHistoricalAmount.length, 3);
  return native.correctHistoricalAmount;
});
