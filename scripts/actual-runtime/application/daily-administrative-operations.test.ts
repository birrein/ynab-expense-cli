import assert from 'node:assert/strict';
import test from 'node:test';
import { createDailyAdministrativeOperations } from './daily-administrative-operations.ts';

const snapshot = { accounts: [{ id: 'account' }], categories: [{ id: 'category' }], transactions: [{ id: 'transaction' }] };

function harness(pending: Record<string, unknown> = {}, missingReadback = false) {
  const events: string[] = [];
  let connections = 0;
  const api = {
    getBudgets: async () => {
      events.push('budgets');
      return missingReadback && connections === 3 ? [] : [{ groupId: missingReadback ? 'clp-sync' : 'budget' }];
    },
    shutdown: async () => { events.push('shutdown'); },
    sync: async () => { events.push('sync'); },
  };
  const rt = { send: async (...args: unknown[]) => { events.push(`send:${JSON.stringify(args)}`); } };
  const operations = createDailyAdministrativeOperations({
    BUDGETS: { CLP: { syncId: 'clp-sync', name: 'Finanzas CLP' } },
    root: '/synthetic',
    hasCommit: () => { events.push('commit-check'); return true; },
    assertNoPendingCrossCurrencyDebt: () => { events.push('cross-currency-guard'); },
    hasPendingMixedSplit: () => false,
    hasPendingMixedComponent: () => false,
    connect: async (syncId?: string) => { connections++; events.push(`connect:${syncId ?? ''}`); return { api, rt }; },
    state: async () => { events.push('state'); return pending; },
    snapshot: async () => { events.push('snapshot'); return snapshot; },
    backup: async (_api, currency) => { events.push(`backup:${currency}`); return '/synthetic/backup'; },
    json: async (path, value) => { events.push(`json:${path}`); assert.deepEqual(value, snapshot); },
    equal: () => { events.push('equal'); },
  });
  return { operations, events };
}

test('inventory returns budgets and shuts down its sole connection', async () => {
  const h = harness();
  assert.deepEqual(await h.operations.inventory(), [{ groupId: 'budget' }]);
  assert.deepEqual(h.events, ['connect:', 'budgets', 'shutdown']);
});

test('snapshot uses configured sync id, writes legacy snapshot payload, and shuts down', async () => {
  const h = harness();
  const result = await h.operations.snapshot('CLP');
  assert.match(result.path, /^\/synthetic\/snapshot-CLP-\d+\.json$/);
  assert.deepEqual({ accounts: result.accounts, categories: result.categories, transactions: result.transactions }, {
    accounts: snapshot.accounts, categories: snapshot.categories, transactions: 1,
  });
  assert.deepEqual(h.events, [`connect:clp-sync`, 'snapshot', `json:${result.path}`, 'shutdown']);
});

test('adoption checks commit and pending guard before reading budgets or connecting', async () => {
  const h = harness({ uberSplitDuplicates: { old: { status: 'pending' } } });
  await assert.rejects(h.operations.adoptBudgets(), { message: 'Pending Uber split retirement requires investigation' });
  assert.deepEqual(h.events, ['commit-check', 'state']);
});

test('snapshot preserves the original unsupported budget fault without connecting', async () => {
  const h = harness();
  await assert.rejects(h.operations.snapshot('EUR'), {
    code: 'ERR_ASSERTION', message: /assert\(BUDGETS\[currency\]\)/,
  });
  assert.deepEqual(h.events, []);
});

test('adoption shuts down and surfaces the legacy readback fault when the budget is missing', async () => {
  const h = harness({}, true);
  await assert.rejects(h.operations.adoptBudgets(), {
    name: 'TypeError', message: "Cannot read properties of undefined (reading 'name')",
  });
  assert.deepEqual(h.events.slice(-5), ['connect:clp-sync', 'snapshot', 'equal', 'budgets', 'shutdown']);
});
