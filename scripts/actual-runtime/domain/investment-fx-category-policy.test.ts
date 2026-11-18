import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFxCategory } from './investment-fx-category-policy.ts';
import type { FxCandidate } from './investment-fx-category-policy.ts';

const usd = { investmentFxCategory: true, currency: 'USD', name: 'Transferencias entre monedas / Salida USD', groupName: 'Transferencias entre monedas', isIncome: false, evidence: 'Category for an independently evidenced investment currency conversion.' };
const clp = { ...usd, currency: 'CLP', name: 'Transferencias entre monedas / Entrada CLP', groupName: 'Income', isIncome: true };
const income = { id: 'income', name: 'Income', is_income: true, hidden: false };
test('both supported combinations and existing expense group preserve plans', () => {
  assert.deepEqual(classifyFxCategory(usd, { categories: [] }, [income], {}), { action: 'create', groupAction: 'create', groupId: null });
  assert.deepEqual(classifyFxCategory(clp, { categories: [] }, [income], {}), { action: 'create', groupAction: 'existing', groupId: 'income' });
  assert.deepEqual(classifyFxCategory(usd, { categories: [] }, [{ id: 'expense', name: usd.groupName, is_income: false }], {}), { action: 'create', groupAction: 'existing', groupId: 'expense' });
});
test('exact validation errors and guard order leave inputs unchanged', () => {
  const snapshot = { categories: [] }, groups = [income], ledger = {};
  for (const [candidate, message] of [
    [{ ...usd, extra: true }, 'Unexpected fields'],
    [{ ...usd, isIncome: true }, 'Wrong currency, category or direction'],
    [{ ...usd, evidence: 'short' }, 'Evidence missing'],
  ] as Array<[FxCandidate & Record<string, unknown>, string]>) {
    const before = structuredClone({ candidate, snapshot, groups, ledger });
    let exactMessage: string = message;
    if (message === 'Unexpected fields') {
      try { assert.deepEqual(Object.keys(candidate).sort(), Object.keys(usd).sort(), message); }
      catch (error) { exactMessage = (error as Error).message; }
    }
    assert.throws(() => classifyFxCategory(candidate, snapshot, groups, ledger), { message: exactMessage });
    assert.deepEqual({ candidate, snapshot, groups, ledger }, before);
  }
  assert.throws(() => classifyFxCategory(clp, snapshot, [], {}), { message: 'Income group missing' });
  assert.throws(() => classifyFxCategory(clp, snapshot, [{ ...income, hidden: true }], {}), { message: 'Wrong or hidden group' });
  assert.throws(() => classifyFxCategory(clp, snapshot, [income, { ...income, id: 'second' }], {}), { message: 'Ambiguous group' });
  assert.throws(() => classifyFxCategory(usd, snapshot, groups, { investmentFxCategories: { ['USD:' + usd.name]: { status: 'pending' } } }), { message: 'Pending category operation requires investigation' });
});
