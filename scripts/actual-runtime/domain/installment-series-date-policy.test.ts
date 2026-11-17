import assert from 'node:assert/strict';
import test from 'node:test';

type Classifier = (candidate: unknown, snapshot: unknown, ledger: unknown) => unknown;
type PolicyModule = { classifySeriesDates: Classifier };
type AssertionMetadata = {
  name: string; message: string; actual: unknown; expected: unknown; operator: string | undefined;
  code: string | undefined; generatedMessage: boolean | undefined;
  own: Record<string, boolean>;
};

type Transaction = {
  id: string; account: string; payee: string; category: string; amount: number; date: string;
  notes: string; imported_id: string | null; is_parent: boolean; is_child: boolean;
  parent_id: string | null; transfer_id: string | null; schedule: null; reconciled: boolean;
  cleared: boolean; subtransactions: unknown[];
};
type Installment = { number: number; oldTransaction: Transaction; newDate: string; statementFileId: string };
type Candidate = {
  historicalInstallmentSeriesDateCorrection: true; currency: string; seriesLabel: string;
  purchaseMessageId: string; preserveCleared: boolean; evidence: string; installments: Installment[];
  [key: string]: unknown;
};
type Snapshot = {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean }>;
  payees: Array<{ id: string; transfer_acct?: unknown }>;
  categories: Array<{ id: string; hidden?: boolean; is_income?: boolean }>;
  transactions: Transaction[];
};

const target = (process.env.INSTALLMENT_SERIES_DATE_TARGET ?? 'both').toLowerCase();
const legacy: PolicyModule = await import(new URL('../../actual-installment-series-date.mjs', import.meta.url).href);

const transaction = (number: number, date: string, cleared = false): Transaction => ({
  id: `t${number}`, account: 'account', payee: 'payee', category: 'category',
  amount: number === 3 ? -1266400 : -1266300, date,
  notes: `Microsoft 365 year subscription ${number}/3cpc #cuotas`,
  imported_id: null, is_parent: false, is_child: false, parent_id: null, transfer_id: null,
  schedule: null, reconciled: false, cleared, subtransactions: [],
});
const fixture = () => {
  const originals = [transaction(1, '2024-08-22'), transaction(2, '2024-09-28'), transaction(3, '2024-10-19', true)];
  const candidate: Candidate = {
    historicalInstallmentSeriesDateCorrection: true, currency: 'CLP',
    seriesLabel: 'Microsoft 365 year subscription', purchaseMessageId: '1917aadb8abd02ba',
    preserveCleared: true,
    evidence: 'Purchase receipt and three statements establish dates and amounts.',
    installments: originals.map((oldTransaction, index) => ({
      number: index + 1, oldTransaction: structuredClone(oldTransaction),
      newDate: ['2024-09-19', '2024-10-19', '2024-11-19'][index]!,
      statementFileId: `statement_${index + 1}`,
    })),
  };
  const snapshot: Snapshot = {
    accounts: [{ id: 'account', closed: false, offbudget: false }],
    payees: [{ id: 'payee', transfer_acct: null }], categories: [{ id: 'category' }],
    transactions: structuredClone(originals),
  };
  return { candidate, snapshot, ledger: {} as Record<string, unknown> };
};

const diagnosticFields = ['name', 'message', 'actual', 'expected', 'operator', 'code', 'generatedMessage'] as const;
const assertionOwnFields = Object.fromEntries(diagnosticFields.map((key) => [key, true]));
const metadata = (error: Error): AssertionMetadata => {
  const value = error as Error & {
    actual?: unknown; expected?: unknown; operator?: string; code?: string; generatedMessage?: boolean;
  };
  return {
    name: value.name, message: value.message, actual: value.actual, expected: value.expected,
    operator: value.operator, code: value.code, generatedMessage: value.generatedMessage,
    own: Object.fromEntries(diagnosticFields.map((key) => [key, Object.hasOwn(error, key)])),
  };
};
const assertion = (message: string, actual: unknown = false, expected: unknown = true, generatedMessage = false): AssertionMetadata => ({
  name: 'AssertionError', message, actual, expected, operator: '==', code: 'ERR_ASSERTION', generatedMessage,
  own: assertionOwnFields,
});
const implicitAssertion = (expression: string): AssertionMetadata => assertion(
  `The expression evaluated to a falsy value:\n\n  assert(${expression})\n`, false, true, true,
);
const captureStrictDiagnostic = (actual: unknown, expected: unknown): AssertionMetadata => {
  try { assert.equal(actual, expected); }
  catch (error) { assert.ok(error instanceof Error); return metadata(error); }
  assert.fail('Independent strict-equality literals unexpectedly matched');
};
const strictAssertion = (message: string, actual: unknown, expected: unknown): AssertionMetadata => ({
  name: 'AssertionError', message: `${message}\n\n${actual} !== ${expected}\n`, actual, expected,
  operator: 'strictEqual', code: 'ERR_ASSERTION', generatedMessage: false, own: assertionOwnFields,
});
// Independent literal diagnostic values are key-ordered for Node's exact diff text.
const orderedDiagnosticValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(orderedDiagnosticValue);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, orderedDiagnosticValue(Reflect.get(value, key))]),
  );
  return value;
};
const captureDeepDiagnostic = (message: string | undefined, actual: unknown, expected: unknown): AssertionMetadata => {
  actual = orderedDiagnosticValue(actual);
  expected = orderedDiagnosticValue(expected);
  try {
    if (message === undefined) assert.deepEqual(actual, expected);
    else assert.deepEqual(actual, expected, message);
  }
  catch (error) { assert.ok(error instanceof Error); return metadata(error); }
  assert.fail('Independent deep-diagnostic literals unexpectedly matched');
};
const captureRaw = (run: () => unknown): Error => {
  try { run(); } catch (error) { assert.ok(error instanceof Error); return error; }
  assert.fail('Expected the public classifier to throw');
};
const expectError = (run: () => unknown, expected: AssertionMetadata): void => {
  assert.deepEqual(metadata(captureRaw(run)), expected);
};
const expectRawError = (run: () => unknown, name: string, message: string): void => {
  const error = captureRaw(run);
  assert.equal(error.name, name);
  assert.equal(error.message, message);
  assert.deepEqual(
    Object.fromEntries(diagnosticFields.map((key) => [key, Object.hasOwn(error, key)])),
    { name: false, message: true, actual: false, expected: false, operator: false, code: false, generatedMessage: false },
  );
};

function register(label: string, load: () => Promise<Classifier>): void {
  test(`${label}: plans preserve exact key order, item identity data, array order, and input snapshots`, async () => {
    const classify = await load();
    const { candidate, snapshot, ledger } = fixture();
    const before = structuredClone({ candidate, snapshot, ledger });
    const result = classify(candidate, snapshot, ledger) as { action: string; items: unknown[] };
    assert.equal(classify.length, 3);
    assert.deepEqual(Object.keys(result), ['action', 'items']);
    assert.equal(result.action, 'amend-series-dates');
    assert.deepEqual(result.items, [
      { id: 't1', from: '2024-08-22', to: '2024-09-19', amount: -1266300, cleared: false },
      { id: 't2', from: '2024-09-28', to: '2024-10-19', amount: -1266300, cleared: false },
      { id: 't3', from: '2024-10-19', to: '2024-11-19', amount: -1266400, cleared: true },
    ]);
    assert.deepEqual(result.items.map((item) => Object.keys(item as object)), [
      ['id', 'from', 'to', 'amount', 'cleared'],
      ['id', 'from', 'to', 'amount', 'cleared'],
      ['id', 'from', 'to', 'amount', 'cleared'],
    ]);
    assert.deepEqual({ candidate, snapshot, ledger }, before);
  });

  test(`${label}: candidate shape, required metadata, safe dates, 3..24 bounds, chronology, and month rollover are ordered`, async () => {
    const classify = await load();
    const extra = fixture(); extra.candidate.unexpected = true;
    expectError(() => classify(extra.candidate, extra.snapshot, extra.ledger), captureDeepDiagnostic(
      undefined,
      ['currency', 'evidence', 'historicalInstallmentSeriesDateCorrection', 'installments', 'preserveCleared', 'purchaseMessageId', 'seriesLabel', 'unexpected'],
      ['currency', 'evidence', 'historicalInstallmentSeriesDateCorrection', 'installments', 'preserveCleared', 'purchaseMessageId', 'seriesLabel'],
    ));
    const flag = fixture(); flag.candidate.historicalInstallmentSeriesDateCorrection = false as true;
    expectError(() => classify(flag.candidate, flag.snapshot, flag.ledger), captureStrictDiagnostic(false, true));
    const currency = fixture(); currency.candidate.currency = 'ZZZ';
    const unsupportedCurrency: AssertionMetadata = {
      name: 'AssertionError', message: 'The expression evaluated to a falsy value:\n\n  assert(BUDGETS[p.currency])\n',
      actual: undefined, expected: true, operator: '==', code: 'ERR_ASSERTION', generatedMessage: true,
      own: assertionOwnFields,
    };
    expectError(() => classify(currency.candidate, currency.snapshot, currency.ledger), unsupportedCurrency);
    const labelValue = fixture(); labelValue.candidate.seriesLabel = ' short ';
    expectError(() => classify(labelValue.candidate, labelValue.snapshot, labelValue.ledger), implicitAssertion("typeof p.seriesLabel==='string'&&p.seriesLabel.trim().length>=8"));
    const evidence = fixture(); evidence.candidate.evidence = 'too short';
    expectError(() => classify(evidence.candidate, evidence.snapshot, evidence.ledger), implicitAssertion("typeof p.evidence==='string'&&p.evidence.trim().length>=30"));
    const messageId = fixture(); messageId.candidate.purchaseMessageId = 'bad!';
    expectError(() => classify(messageId.candidate, messageId.snapshot, messageId.ledger), implicitAssertion('/^[a-f0-9]{16}$/i.test(p.purchaseMessageId)'));
    const preserve = fixture(); preserve.candidate.preserveCleared = false;
    expectError(() => classify(preserve.candidate, preserve.snapshot, preserve.ledger), captureStrictDiagnostic(false, true));
    for (const count of [2, 25]) {
      const bounded = fixture(); bounded.candidate.installments = bounded.candidate.installments.slice(0, count === 2 ? 2 : 3);
      if (count === 25) bounded.candidate.installments = Array.from({ length: 25 }, (_, index) => ({
        ...bounded.candidate.installments[index % 3]!, number: index + 1,
        oldTransaction: { ...transaction(index + 1, `2024-0${(index % 9) + 1}-10`), id: `t${index + 1}` },
        newDate: `2024-${String((index % 12) + 1).padStart(2, '0')}-19`, statementFileId: `statement_${index + 1}`,
      }));
      expectError(() => classify(bounded.candidate, bounded.snapshot, bounded.ledger), implicitAssertion('Array.isArray(rows)&&rows.length>=3&&rows.length<=24'));
    }
    const rowShape = fixture(); Object.assign(rowShape.candidate.installments[0]!, { extra: true });
    expectError(() => classify(rowShape.candidate, rowShape.snapshot, rowShape.ledger), captureDeepDiagnostic(
      undefined, ['extra', 'newDate', 'number', 'oldTransaction', 'statementFileId'],
      ['newDate', 'number', 'oldTransaction', 'statementFileId'],
    ));
    const number = fixture(); number.candidate.installments[1]!.number = 1;
    expectError(() => classify(number.candidate, number.snapshot, number.ledger), captureStrictDiagnostic(1, 2));
    const malformed = fixture(); malformed.candidate.installments[0]!.oldTransaction.date = '2024-2-01';
    expectError(() => classify(malformed.candidate, malformed.snapshot, malformed.ledger), implicitAssertion('t?.id&&!ids.has(t.id)&&valid(t.date)&&valid(r.newDate)&&r.newDate!==t.date'));
    const impossible = fixture(); impossible.candidate.installments[0]!.newDate = '2024-02-30';
    expectError(() => classify(impossible.candidate, impossible.snapshot, impossible.ledger), implicitAssertion('t?.id&&!ids.has(t.id)&&valid(t.date)&&valid(r.newDate)&&r.newDate!==t.date'));
    const same = fixture(); same.candidate.installments[0]!.newDate = same.candidate.installments[0]!.oldTransaction.date;
    expectError(() => classify(same.candidate, same.snapshot, same.ledger), implicitAssertion('t?.id&&!ids.has(t.id)&&valid(t.date)&&valid(r.newDate)&&r.newDate!==t.date'));
    const repeatedId = fixture(); repeatedId.candidate.installments[1]!.oldTransaction.id = 't1';
    expectError(() => classify(repeatedId.candidate, repeatedId.snapshot, repeatedId.ledger), implicitAssertion('t?.id&&!ids.has(t.id)&&valid(t.date)&&valid(r.newDate)&&r.newDate!==t.date'));
    const repeatedDate = fixture(); repeatedDate.candidate.installments[1]!.newDate = repeatedDate.candidate.installments[0]!.newDate;
    expectError(() => classify(repeatedDate.candidate, repeatedDate.snapshot, repeatedDate.ledger), implicitAssertion('!newDates.has(r.newDate)'));
    const reversed = fixture(); reversed.candidate.installments[1]!.oldTransaction.date = '2024-08-20';
    expectError(() => classify(reversed.candidate, reversed.snapshot, reversed.ledger), implicitAssertion('t.date>rows[i-1].oldTransaction.date'));
  });

  test(`${label}: statement IDs, labels, installment notes, amounts, cleared flags, and transaction safety remain exact`, async () => {
    const classify = await load();
    const badStatement = fixture(); badStatement.candidate.installments[0]!.statementFileId = 'bad!';
    expectError(() => classify(badStatement.candidate, badStatement.snapshot, badStatement.ledger), implicitAssertion('/^[A-Za-z0-9_-]{8,}$/.test(r.statementFileId)&&!docs.has(r.statementFileId)'));
    const duplicateStatement = fixture(); duplicateStatement.candidate.installments[1]!.statementFileId = 'statement_1';
    expectError(() => classify(duplicateStatement.candidate, duplicateStatement.snapshot, duplicateStatement.ledger), implicitAssertion('/^[A-Za-z0-9_-]{8,}$/.test(r.statementFileId)&&!docs.has(r.statementFileId)'));
    const badLabel = fixture(); badLabel.candidate.installments[1]!.oldTransaction.notes = 'Other series 2/3 #cuotas';
    expectError(() => classify(badLabel.candidate, badLabel.snapshot, badLabel.ledger), implicitAssertion("typeof t.notes==='string'&&t.notes.toLowerCase().includes(p.seriesLabel.toLowerCase())&&/#cuotas\\b/i.test(t.notes)"));
    const badNumber = fixture(); badNumber.candidate.installments[1]!.oldTransaction.notes = 'Microsoft 365 year subscription 1/3 #cuotas';
    expectError(() => classify(badNumber.candidate, badNumber.snapshot, badNumber.ledger), implicitAssertion('new RegExp(`(?<!\\\\d)0?${i+1}/0?${rows.length}(?!\\\\d)`).test(t.notes)'));
    for (const amount of [0, Number.MAX_SAFE_INTEGER + 1]) {
      const invalid = fixture(); invalid.candidate.installments[0]!.oldTransaction.amount = amount;
      expectError(() => classify(invalid.candidate, invalid.snapshot, invalid.ledger), implicitAssertion("Number.isSafeInteger(t.amount)&&t.amount<0&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.transfer_id&&!t.schedule&&t.reconciled===false&&!t.imported_id&&!t.subtransactions?.length&&typeof t.cleared==='boolean'"));
    }
    const unsafe = fixture(); unsafe.candidate.installments[0]!.oldTransaction.transfer_id = 'transfer';
    expectError(() => classify(unsafe.candidate, unsafe.snapshot, unsafe.ledger), implicitAssertion("Number.isSafeInteger(t.amount)&&t.amount<0&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.transfer_id&&!t.schedule&&t.reconciled===false&&!t.imported_id&&!t.subtransactions?.length&&typeof t.cleared==='boolean'"));
    const nonboolean = fixture(); nonboolean.candidate.installments[0]!.oldTransaction.cleared = 1 as unknown as boolean;
    expectError(() => classify(nonboolean.candidate, nonboolean.snapshot, nonboolean.ledger), implicitAssertion("Number.isSafeInteger(t.amount)&&t.amount<0&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.transfer_id&&!t.schedule&&t.reconciled===false&&!t.imported_id&&!t.subtransactions?.length&&typeof t.cleared==='boolean'"));
    const cleared = fixture(); cleared.candidate.preserveCleared = true;
    assert.equal((classify(cleared.candidate, cleared.snapshot, cleared.ledger) as { items: Array<{ cleared: boolean }> }).items[2]!.cleared, true);
  });

  test(`${label}: live account, payee, category, ledger ownership and snapshot precedence reject unsafe state`, async () => {
    const classify = await load();
    const account = fixture(); account.snapshot.accounts[0]!.closed = true;
    expectError(() => classify(account.candidate, account.snapshot, account.ledger), implicitAssertion('s.accounts.some(a=>a.id===first.account&&!a.closed&&!a.offbudget)'));
    const offbudget = fixture(); offbudget.snapshot.accounts[0]!.offbudget = true;
    expectError(() => classify(offbudget.candidate, offbudget.snapshot, offbudget.ledger), implicitAssertion('s.accounts.some(a=>a.id===first.account&&!a.closed&&!a.offbudget)'));
    const payee = fixture(); payee.snapshot.payees[0]!.transfer_acct = true;
    expectError(() => classify(payee.candidate, payee.snapshot, payee.ledger), implicitAssertion('s.payees.some(a=>a.id===first.payee&&!a.transfer_acct)'));
    const category = fixture(); category.snapshot.categories[0]!.hidden = true;
    expectError(() => classify(category.candidate, category.snapshot, category.ledger), implicitAssertion('s.categories.some(a=>a.id===first.category&&!a.hidden&&!a.is_income)'));
    const income = fixture(); income.snapshot.categories[0]!.is_income = true;
    expectError(() => classify(income.candidate, income.snapshot, income.ledger), implicitAssertion('s.categories.some(a=>a.id===first.category&&!a.hidden&&!a.is_income)'));
    const ownedRecord = fixture(); ownedRecord.ledger = { records: { one: { transactionId: 't1' } } };
    expectError(() => classify(ownedRecord.candidate, ownedRecord.snapshot, ownedRecord.ledger), assertion('Series belongs to source ledger'));
    const cashflow = fixture(); cashflow.ledger = { cashflows: { one: { id: 't1' } } };
    expectError(() => classify(cashflow.candidate, cashflow.snapshot, cashflow.ledger), assertion('Series belongs to cashflow ledger'));
    const prior = fixture(); prior.ledger = { historicalInstallmentSeriesDateCorrections: {
      '1917aadb8abd02ba': { status: 'pending' },
    } };
    expectRawError(() => classify(prior.candidate, prior.snapshot, prior.ledger), 'Error', 'Pending series correction requires manual investigation');
    const duplicateLive = fixture(); duplicateLive.snapshot.transactions.push(structuredClone(duplicateLive.snapshot.transactions[0]!));
    expectError(() => classify(duplicateLive.candidate, duplicateLive.snapshot, duplicateLive.ledger), strictAssertion('Missing series item', 2, 1));
  });

  test(`${label}: completed audit equality and live snapshot are checked before target conflicts`, async () => {
    const classify = await load();
    const changed = fixture();
    changed.candidate.installments.forEach((row, index) => { changed.snapshot.transactions[index]!.date = row.newDate; });
    const auditCandidate = structuredClone(changed.candidate);
    const completedAudit = { status: 'complete', candidate: auditCandidate, backup: '/backup' };
    changed.ledger = { historicalInstallmentSeriesDateCorrections: { '1917aadb8abd02ba': completedAudit } };
    const candidateIdentity = changed.candidate;
    const snapshotIdentity = changed.snapshot;
    const ledgerIdentity = changed.ledger;
    const beforeCompletedCalls = structuredClone({ candidate: changed.candidate, snapshot: changed.snapshot, ledger: changed.ledger });
    const existing = classify(changed.candidate, changed.snapshot, changed.ledger) as { action: string; ids: string[] };
    const repeatedExisting = classify(changed.candidate, changed.snapshot, changed.ledger) as { action: string; ids: string[] };
    assert.deepEqual(Object.keys(existing), ['action', 'ids']);
    assert.deepEqual(Object.keys(repeatedExisting), ['action', 'ids']);
    assert.equal(existing.action, 'existing');
    assert.equal(repeatedExisting.action, 'existing');
    assert.deepEqual(existing.ids, ['t1', 't2', 't3']);
    assert.deepEqual(repeatedExisting.ids, ['t1', 't2', 't3']);
    assert.notStrictEqual(existing.ids, repeatedExisting.ids);
    assert.strictEqual(changed.candidate, candidateIdentity);
    assert.strictEqual(changed.snapshot, snapshotIdentity);
    assert.strictEqual(changed.ledger, ledgerIdentity);
    assert.strictEqual(completedAudit.candidate, auditCandidate);
    assert.deepEqual({ candidate: changed.candidate, snapshot: changed.snapshot, ledger: changed.ledger }, beforeCompletedCalls);

    const conflict = fixture(); conflict.ledger = { historicalInstallmentSeriesDateCorrections: {
      '1917aadb8abd02ba': { status: 'complete', candidate: { ...structuredClone(conflict.candidate), evidence: 'different evidence' } },
    } };
    const expectedConflict = fixture().candidate;
    expectedConflict.evidence = 'different evidence';
    expectError(() => classify(conflict.candidate, conflict.snapshot, conflict.ledger), captureDeepDiagnostic(
      'Audit conflict', expectedConflict, conflict.candidate,
    ));
    const snapshotMismatch = fixture(); snapshotMismatch.snapshot.transactions[1]!.amount++;
    const expectedSnapshot = structuredClone(snapshotMismatch.candidate.installments[1]!.oldTransaction);
    expectError(() => classify(snapshotMismatch.candidate, snapshotMismatch.snapshot, snapshotMismatch.ledger), captureDeepDiagnostic(
      'Series snapshot changed', snapshotMismatch.snapshot.transactions[1], expectedSnapshot,
    ));
    const target = fixture(); target.snapshot.transactions.push({
      ...structuredClone(target.snapshot.transactions[0]!), id: 'other', date: target.candidate.installments[0]!.newDate,
    });
    expectError(() => classify(target.candidate, target.snapshot, target.ledger), assertion('Conflicting target installment'));
  });

  test(`${label}: repeated getter reads, receiver identity, inherited properties, and raw runtime errors are observable`, async () => {
    const classify = await load();
    const input = fixture();
    Object.setPrototypeOf(input.candidate, { inheritedNote: 'ignored by own-key validation' });
    const original = input.candidate.installments[0]!.oldTransaction;
    const trace: Array<{ key: 'id' | 'date'; receiver: boolean }> = [];
    const originalId = original.id;
    const originalDate = original.date;
    Object.defineProperty(original, 'id', { enumerable: true, get(this: Transaction) {
      trace.push({ key: 'id', receiver: this === original }); return originalId;
    } });
    Object.defineProperty(original, 'date', { enumerable: true, get(this: Transaction) {
      trace.push({ key: 'date', receiver: this === original }); return originalDate;
    } });
    assert.equal((classify(input.candidate, input.snapshot, input.ledger) as { action: string }).action, 'amend-series-dates');
    assert.deepEqual(trace, [
      { key: 'id', receiver: true }, { key: 'id', receiver: true }, { key: 'date', receiver: true },
      { key: 'date', receiver: true }, { key: 'id', receiver: true }, { key: 'date', receiver: true },
      { key: 'id', receiver: true }, { key: 'id', receiver: true }, { key: 'id', receiver: true },
      { key: 'date', receiver: true }, { key: 'id', receiver: true }, { key: 'id', receiver: true },
      { key: 'date', receiver: true },
    ]);
    expectRawError(() => classify(undefined, undefined, undefined), 'TypeError', 'Cannot convert undefined or null to object');
  });
}

if (target === 'legacy' || target === 'both') register('legacy oracle', async () => legacy.classifySeriesDates);
if (target === 'native' || target === 'both') register('native contract', async () => {
  const native: PolicyModule = await import(new URL('./installment-series-date-policy.ts', import.meta.url).href);
  assert.equal(native.classifySeriesDates.length, 3);
  return native.classifySeriesDates;
});
