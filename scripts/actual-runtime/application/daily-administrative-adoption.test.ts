import assert from 'node:assert/strict';
import test from 'node:test';
import { createDailyAdministrativeOperations } from './daily-administrative-operations.ts';
import { equal } from './daily-snapshot.ts';

for (const failSync of [false, true]) {
  test(failSync ? 'adoption shuts down after sync failure without reading back' : 'adoption backs up, syncs, shuts down and verifies each target in order', async () => {
    const targets = [
      ['CLP', 'fake-clp', 'Synthetic CLP'],
      ['YNAB-CLP', '84c7b3ba-8389-4b0c-9bad-59041c29c0d2', 'Archivo YNAB CLP'],
      ['YNAB-USD', '51e1e127-74c7-4052-8bba-c691d1cb53f1', 'Archivo YNAB USD'],
    ] as const;
    const events: string[] = [];
    const names = new Map<string, string>();
    const snapshot = { accounts: [], categories: [], transactions: [{ id: 't', amount: 0 }] };
    const fault = new Error('synthetic sync failure');
    let opened = 0;
    let active = false;
    const operations = createDailyAdministrativeOperations({
      BUDGETS: { CLP: { syncId: 'fake-clp', name: 'Synthetic CLP' } },
      root: '/unused',
      hasCommit: () => { events.push('commit'); return true; },
      state: async () => { events.push('state'); return {}; },
      assertNoPendingCrossCurrencyDebt: () => { events.push('debt'); },
      hasPendingMixedSplit: () => assert.fail('empty split ledger must skip split guard'),
      hasPendingMixedComponent: () => { events.push('component'); return false; },
      connect: async (id) => {
        assert.equal(active, false, 'prior client not shut down');
        active = true;
        const session = opened++;
        events.push(`open:${id ?? 'inventory'}`);
        return {
          api: {
            getBudgets: async () => {
              events.push('budgets');
              return targets.map(([, groupId]) => ({ groupId, ...(names.has(groupId) ? { name: names.get(groupId)! } : {}) }));
            },
            sync: async () => { events.push('sync'); if (failSync) throw fault; },
            shutdown: async () => { events.push('shutdown'); active = false; },
          },
          rt: { send: async (command, payload) => {
            assert.equal(command, 'save-prefs');
            const name = targets.find(([, groupId]) => groupId === id)?.[2];
            assert.ok(id && name);
            assert.deepEqual(payload, { budgetName: name });
            names.set(id, name);
            events.push(`rename:${session}`);
          } },
        };
      },
      snapshot: async () => { events.push('snapshot'); return structuredClone(snapshot); },
      backup: async (_api, currency, before) => {
        assert.deepEqual(before, snapshot);
        events.push(`backup:${currency}`);
        return `fake-backup-${currency}`;
      },
      json: async () => assert.fail('unsupported port in adoption'),
      equal: (actual, expected, message) => { events.push('equal'); equal(actual, expected, message); },
    });
    const prefix = ['commit', 'state', 'debt', 'component', 'open:inventory', 'budgets', 'shutdown'];
    const write = (currency: string, id: string, session: number) =>
      [`open:${id}`, 'snapshot', `backup:${currency}`, `rename:${session}`, 'sync', 'shutdown'];
    if (failSync) {
      await assert.rejects(operations.adoptBudgets(), error => error === fault);
      assert.deepEqual(events, [...prefix, ...write('CLP', 'fake-clp', 1)]);
    } else {
      assert.deepEqual(await operations.adoptBudgets(), targets.map(([currency, syncId, name]) =>
        ({ name, syncId, backup: `fake-backup-${currency}`, verified: true })));
      assert.deepEqual(events, [...prefix, ...targets.flatMap(([currency, id], index) =>
        [...write(currency, id, 1 + 2 * index), `open:${id}`, 'snapshot', 'equal', 'budgets', 'shutdown'])]);
    }
    assert.equal(active, false);
  });
}
