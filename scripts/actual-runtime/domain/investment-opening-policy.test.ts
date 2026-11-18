import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyInvestmentOpening } from './investment-opening-policy.ts';
import type { OpeningCandidate, OpeningSnapshot } from './investment-opening-policy.ts';
export const candidate: OpeningCandidate = {
  statementInvestmentOpening: true, currency: 'CLP', name: 'Investment checkpoint',
  date: '2026-07-08', amount: 25667700, sourceId: 'checkpoint:investment:20260708:clp',
  statementFileId: 'statement123456', evidence: 'Statement checkpoint',
};
export const base = (): OpeningSnapshot => ({
  accounts: [{ id: 'old', name: 'Bank', closed: false, offbudget: false }],
  payees: [{ id: 'start', name: 'Starting Balance' }, { id: 'oldpayee', name: 'Bank', transfer_acct: 'old' }],
  categories: [{ id: 'openingcat', name: 'Starting Balances', is_income: true, hidden: false }],
  transactions: [], balances: { old: 0 }, rules: [], schedules: [],
});
test('native checkpoint classification preserves exact validation order and rejects without mutation', () => {
  const s = base(), ledger = {}, before = structuredClone({ s, ledger });
  assert.deepEqual(classifyInvestmentOpening(candidate, s, ledger), {
    action: 'create', openingCategory: 'openingcat', startingPayee: 'start',
    notes: 'Saldo inicial de caja verificado en cartola; historial anterior no reconstruido.\nhttps://drive.google.com/file/d/statement123456/view\nsource=checkpoint:investment:20260708:clp',
  });
  for (const [patch, message] of [
    [{ surprise: true, currency: 'EUR' }, 'Unexpected field surprise'],
    [{ currency: 'EUR', name: '' }, 'Unsupported currency'],
    [{ name: ' bad' }, 'Invalid account name'], [{ date: '2026-02-30' }, 'Invalid date'],
    [{ amount: 0 }, 'Invalid opening amount'], [{ amount: -1 }, 'Invalid opening amount'],
    [{ amount: 1.5 }, 'Invalid opening amount'], [{ amount: Number.MAX_SAFE_INTEGER + 1 }, 'Invalid opening amount'],
    [{ sourceId: '' }, 'Invalid source'], [{ statementFileId: 'bad' }, 'Invalid statement'],
    [{ evidence: ' ' }, 'Missing evidence'],
  ] as const) assert.throws(() => classifyInvestmentOpening({ ...candidate, ...patch }, s, ledger), { message });
  assert.throws(() => classifyInvestmentOpening(candidate, { ...s, categories: [] }, ledger), { message: 'Expected one active Starting Balances category\n\n0 !== 1\n' });
  assert.throws(() => classifyInvestmentOpening(candidate, { ...s, payees: [] }, ledger), { message: 'Expected one Starting Balance payee\n\n0 !== 1\n' });
  assert.throws(() => classifyInvestmentOpening(candidate, { ...s, accounts: [{ id: 'x', name: candidate.name.toUpperCase() }] }, ledger), { message: 'Account name already exists without audit\n\n1 !== 0\n' });
  for (const used of [{ records: { [candidate.sourceId]: {} } }, { cashflows: { [candidate.sourceId]: {} } }])
    assert.throws(() => classifyInvestmentOpening(candidate, s, used), { message: 'Source already used' });
  assert.deepEqual({ s, ledger }, before);
});
