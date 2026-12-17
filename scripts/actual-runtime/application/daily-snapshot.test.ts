import assert from 'node:assert/strict';
import test from 'node:test';
import { equal, snapshot } from './daily-snapshot.ts';

test('snapshot reads all accounts, transactions, balances and metadata in the original order', async () => {
  const reads: unknown[][] = [];
  const accounts = [{ id: 'a', closed: false }, { id: 'b', closed: true }];
  const result = await snapshot({
    async getAccounts() { reads.push(['accounts']); return accounts; },
    async getTransactions(id, from, to) {
      reads.push(['transactions', id, from, to]);
      return [{ id: `tx-${id}`, account: id, amount: -100 }];
    },
    async getAccountBalance(id, date) { reads.push(['balance', id, date]); return id === 'a' ? 101 : 202; },
    async getCategories() { reads.push(['categories']); return [{ id: 'category' }]; },
    async getPayees() { reads.push(['payees']); return [{ id: 'payee' }]; },
    async getRules() { reads.push(['rules']); return [{ id: 'rule' }]; },
    async getSchedules() { reads.push(['schedules']); return [{ id: 'schedule' }]; },
  });
  assert.deepEqual(reads, [
    ['accounts'], ['transactions', 'a', '1900-01-01', '2100-01-01'], ['transactions', 'b', '1900-01-01', '2100-01-01'],
    ['balance', 'a', '2100-01-01'], ['balance', 'b', '2100-01-01'], ['categories'], ['payees'], ['rules'], ['schedules'],
  ]);
  assert.deepEqual(result, {
    accounts, transactions: ['a', 'b'].map(id => ({ id: `tx-${id}`, account: id, amount: -100 })),
    categories: [{ id: 'category' }], payees: [{ id: 'payee' }], rules: [{ id: 'rule' }],
    schedules: [{ id: 'schedule' }], balances: { a: 101, b: 202 },
  });
});

test('snapshot equality preserves array order and ignores object-key order', () => {
  equal([{ id: 'a', value: { d: 4, c: 3 } }], [{ value: { c: 3, d: 4 }, id: 'a' }]);
  assert.throws(() => equal([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'a' }], 'Changed transaction order'), {
    code: 'ERR_ASSERTION', message: /^Changed transaction order/,
  });
});
