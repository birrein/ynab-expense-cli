import test from 'node:test';
import assert from 'node:assert/strict';
import { hasPendingPartialMigration, pendingPartialIncomeConflict } from './historical-audit-guards.ts';

test('pending historical account migration is status-exact and tolerates a missing collection', () => {
  assert.equal(hasPendingPartialMigration({ historicalAccountMigrations: { pending: { status: 'pending' }, complete: { status: 'complete' }, nil: null } }), true);
  assert.equal(hasPendingPartialMigration({ historicalAccountMigrations: { complete: { status: 'complete' }, nil: null } }), false);
  assert.equal(hasPendingPartialMigration({}), false);
});

test('pending historical income adjustment reserves serialized transaction identities by substring', () => {
  const ledger = { partialHistoricalIncomeDedups: { pending: { status: 'pending', candidate: {
    oldTransaction: { id: 'old-id' },
    components: [{ transaction: { id: 'component-id', imported_id: 'gmail:source-id' } }],
  } } } };
  assert.equal(pendingPartialIncomeConflict({ sourceId: 'prefix-gmail:source-id-suffix' }, ledger), true);
  assert.equal(pendingPartialIncomeConflict({ unrelated: true }, ledger), false);
  assert.equal(pendingPartialIncomeConflict({ sourceId: 'old-id' }, { partialHistoricalIncomeDedups: { done: { status: 'complete', candidate: ledger.partialHistoricalIncomeDedups.pending.candidate } } }), false);
});
