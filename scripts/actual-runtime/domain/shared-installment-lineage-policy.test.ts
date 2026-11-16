import assert from 'node:assert/strict';
import test from 'node:test';
type LegacyModule = { assertAuditedLineage: (...args: unknown[]) => void };
type PublicLineageHelper = Function;

type Transaction = { id: string; amount: number; date: string; account: string; currency: string; meta: { a: number; b: number } };
type Candidate = {
  historicalExpenseAmountCorrection?: true;
  historicalInstallmentDateCorrection?: true;
  currency: string;
  oldTransaction: Transaction;
  newAmount?: number;
  newDate?: string;
};
type Audit = { candidate: Candidate; verifiedAt: string; status?: string; backup: string };

const transaction = (): Transaction => ({
  id: 'target', amount: -1000, date: '2024-01-10', account: 'account', currency: 'CLP', meta: { b: 2, a: 1 },
});
const amountCandidate = (oldTransaction: Transaction, newAmount: number): Candidate => ({
  historicalExpenseAmountCorrection: true, currency: 'CLP', oldTransaction, newAmount,
});
const dateCandidate = (oldTransaction: Transaction, newDate: string): Candidate => ({
  historicalInstallmentDateCorrection: true, currency: 'CLP', oldTransaction, newDate,
});
const audit = (candidate: Candidate, verifiedAt: string, status?: string): Audit => ({
  candidate, verifiedAt, ...(status === undefined ? {} : { status }), backup: '/backup/a',
});
const succeeds = (helper: PublicLineageHelper, original: Transaction, current: Transaction, ledger: object, verifiedAt = '2025-01-01T00:00:00.000Z') => {
  assert.doesNotThrow(() => Reflect.apply(helper, undefined, [original, current, ledger, 'CLP', verifiedAt, 'lineage']));
};
const fails = (helper: PublicLineageHelper, original: Transaction, current: Transaction, ledger: object, verifiedAt: string, expected: { message: string; actual?: unknown }) => {
  assert.throws(() => Reflect.apply(helper, undefined, [original, current, ledger, 'CLP', verifiedAt, 'lineage']), error => {
    assert(error instanceof Error);
    assert.equal(error.name, 'AssertionError');
    assert.equal('code' in error ? error.code : undefined, 'ERR_ASSERTION');
    assert.equal(error.message, expected.message);
    if ('actual' in expected) assert.equal('actual' in error ? error.actual : undefined, expected.actual);
    return true;
  });
};

test('native audited-lineage policy preserves the legacy six-argument contract and exact lineage oracles', async () => {
  const { assertAuditedLineage: legacy } = await import(new URL('../../actual-installment-lineage.mjs', import.meta.url).href) as LegacyModule;
  const original = transaction();
  assert.equal(legacy.length, 6);

  // Canonical equality is checked before invalid metadata or any ledger lookup.
  assert.equal(Reflect.apply(legacy, undefined, [original, { ...original, meta: { a: 1, b: 2 } }, {}, 'CLP', 'not-a-time', 'lineage']), undefined);

  const amountOnce = { ...original, amount: -1100 };
  succeeds(legacy, original, amountOnce, {
    historicalExpenseAmountCorrections: { target: audit(amountCandidate(original, -1100), '2026-01-01T00:00:00.000Z') },
  });
  const dateOnce = { ...original, date: '2024-01-08' };
  succeeds(legacy, original, dateOnce, {
    historicalInstallmentDateCorrections: { target: audit(dateCandidate(original, '2024-01-08'), '2026-01-01T00:00:00.000Z', 'complete') },
  });

  const dateThenAmount = { ...original, date: '2024-01-08', amount: -1100 };
  succeeds(legacy, original, dateThenAmount, {
    historicalInstallmentDateCorrections: { target: audit(dateCandidate(original, '2024-01-08'), '2026-01-01T00:00:00.000Z', 'complete') },
    historicalExpenseAmountCorrections: { target: audit(amountCandidate({ ...original, date: '2024-01-08' }, -1100), '2026-01-02T00:00:00.000Z') },
  });
  const amountThenDate = { ...original, amount: -1100, date: '2024-01-08' };
  succeeds(legacy, original, amountThenDate, {
    historicalExpenseAmountCorrections: { target: audit(amountCandidate(original, -1100), '2026-01-01T00:00:00.000Z') },
    historicalInstallmentDateCorrections: { target: audit(dateCandidate({ ...original, amount: -1100 }, '2024-01-08'), '2026-01-02T00:00:00.000Z', 'complete') },
  });

  fails(legacy, original, amountOnce, {}, '2025-01-01T00:00:00.000Z', {
    message: 'lineage: missing or ambiguous verified link\n\n0 !== 1\n', actual: 0,
  });
  fails(legacy, original, amountOnce, {}, 'bad', {
    message: 'lineage: invalid original verification time', actual: false,
  });
  assert.throws(() => Reflect.apply(legacy, undefined, [original, amountOnce, {}, 'CLP', '2025-01-01T00:00:00.000Z']), error => {
    assert(error instanceof Error);
    assert.equal(error.message, 'undefined: missing or ambiguous verified link\n\n0 !== 1\n');
    return true;
  });

  const { assertAuditedLineage } = await import('./shared-installment-lineage-policy.ts');
  assert.equal(assertAuditedLineage.length, 6);
  assert.equal(assertAuditedLineage(original, { ...original, meta: { a: 1, b: 2 } }, {}, 'CLP', 'not-a-time', 'lineage'), undefined);
  succeeds(assertAuditedLineage, original, amountOnce, {
    historicalExpenseAmountCorrections: { target: audit(amountCandidate(original, -1100), '2026-01-01T00:00:00.000Z') },
  });
  succeeds(assertAuditedLineage, original, dateOnce, {
    historicalInstallmentDateCorrections: { target: audit(dateCandidate(original, '2024-01-08'), '2026-01-01T00:00:00.000Z', 'complete') },
  });
  succeeds(assertAuditedLineage, original, dateThenAmount, {
    historicalInstallmentDateCorrections: { target: audit(dateCandidate(original, '2024-01-08'), '2026-01-01T00:00:00.000Z', 'complete') },
    historicalExpenseAmountCorrections: { target: audit(amountCandidate({ ...original, date: '2024-01-08' }, -1100), '2026-01-02T00:00:00.000Z') },
  });
  succeeds(assertAuditedLineage, original, amountThenDate, {
    historicalExpenseAmountCorrections: { target: audit(amountCandidate(original, -1100), '2026-01-01T00:00:00.000Z') },
    historicalInstallmentDateCorrections: { target: audit(dateCandidate({ ...original, amount: -1100 }, '2024-01-08'), '2026-01-02T00:00:00.000Z', 'complete') },
  });
  fails(assertAuditedLineage, original, amountOnce, {}, '2025-01-01T00:00:00.000Z', {
    message: 'lineage: missing or ambiguous verified link\n\n0 !== 1\n', actual: 0,
  });
  fails(assertAuditedLineage, original, amountOnce, {}, 'bad', {
    message: 'lineage: invalid original verification time', actual: false,
  });
  assert.throws(() => Reflect.apply(assertAuditedLineage, undefined, [original, amountOnce, {}, 'CLP', '2025-01-01T00:00:00.000Z']), error => {
    assert(error instanceof Error);
    assert.equal(error.message, 'undefined: missing or ambiguous verified link\n\n0 !== 1\n');
    return true;
  });
});
