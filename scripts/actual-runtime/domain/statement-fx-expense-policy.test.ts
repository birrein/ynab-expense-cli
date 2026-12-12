import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyStatementFxExpense,
  hasPendingFxExpenseMigration,
  migrationSourceConflict,
} from './statement-fx-expense-policy.ts';

test('native statement FX policy exports the established classification and source guards', () => {
  assert.equal(typeof classifyStatementFxExpense, 'function');
  assert.equal(typeof migrationSourceConflict, 'function');
  assert.equal(typeof hasPendingFxExpenseMigration, 'function');
});
