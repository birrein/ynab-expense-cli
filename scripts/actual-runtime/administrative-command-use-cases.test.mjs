import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdministrativeCommandHandlers } from './actual-daily-dispatcher.ts';

function commandFixture() {
  const events = [];
  const operations = {
    inventory: async args => { events.push(['inventory', [...args]]); return [{ id: 'budget' }]; },
    snapshot: async (args, currency) => { events.push(['snapshot', [...args], currency]); return { currency }; },
    adoptBudgets: async args => { events.push(['adopt-budgets', [...args]]); return [{ verified: true }]; },
  };
  const lock = { runExclusive: async operation => { events.push(['lock']); return operation(); } };
  return { events, handlers: createAdministrativeCommandHandlers({ lock, operations }) };
}

test('inventory delegates unchanged arguments without taking the write lock', async () => {
  const { events, handlers } = commandFixture();
  const args = ['--include-archived'];

  assert.deepEqual(await handlers.inventory(args), [{ id: 'budget' }]);
  assert.deepEqual(events, [['inventory', args]]);
});

test('snapshot extracts currency and delegates without taking the write lock', async () => {
  const { events, handlers } = commandFixture();
  const args = ['--currency', 'USD'];

  assert.deepEqual(await handlers.snapshot(args), { currency: 'USD' });
  assert.deepEqual(events, [['snapshot', args, 'USD']]);
});

test('snapshot preserves absent and dangling currency option values', async () => {
  const { events, handlers } = commandFixture();

  await handlers.snapshot([]);
  await handlers.snapshot(['--currency']);
  assert.deepEqual(events, [['snapshot', [], null], ['snapshot', ['--currency'], undefined]]);
});

test('adopt-budgets acquires the shared lock before delegating every argument', async () => {
  const { events, handlers } = commandFixture();
  const args = ['--commit'];

  assert.deepEqual(await handlers['adopt-budgets'](args), [{ verified: true }]);
  assert.deepEqual(events, [['lock'], ['adopt-budgets', args]]);
});
