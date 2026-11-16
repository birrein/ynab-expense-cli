import assert from 'node:assert/strict';
import test from 'node:test';

type Transaction = {
  id: string; account: string; payee: string; category: string; amount: number; date: string;
  notes: string; imported_id?: string | null; is_parent?: boolean; is_child?: boolean;
  parent_id?: string | null; transfer_id?: string | null; schedule?: unknown; reconciled?: boolean;
  cleared: boolean; subtransactions?: unknown[];
  [key: string]: unknown;
};
type Candidate = {
  historicalInstallmentDateCorrection?: boolean; currency: string; oldTransaction: Transaction;
  number: number; total: number; newDate: string; statementFileId: string; evidence: string;
  purchaseMessageId?: string; purchaseStatementFileId?: string; previous?: Transaction;
  previous2?: Transaction; next?: Transaction; next2?: Transaction;
  preserveCleared?: boolean;
  verifiedFinal?: { transaction: Transaction; statementFileId: string; seriesLabel: string; [key: string]: unknown };
  [key: string]: unknown;
};
type Snapshot = { transactions: Transaction[]; accounts: object[]; payees: object[]; categories: object[] };
type Classifier = (candidate: unknown, snapshot: unknown, ledger: unknown) => unknown;
type Module = { classifyInstallmentDate: Classifier };
type AssertionMetadata = {
  name: string; message: string; actual: unknown; expected: unknown; operator: string;
  code: string; generatedMessage: boolean;
};

const legacy: Module = await import(new URL('../../actual-installment-date.mjs', import.meta.url).href);
const tx = (id: string, date: string, number: number): Transaction => ({
  id, account: 'account', payee: 'payee', category: 'category', amount: -1700700,
  date, notes: `Radar ${number}/12 #cuotas`, imported_id: null, is_parent: false,
  is_child: false, parent_id: null, transfer_id: null, schedule: null,
  reconciled: false, cleared: false, subtransactions: [],
});
const snapshotFor = (transactions: Transaction[]): Snapshot => ({
  transactions,
  accounts: [{ id: 'account', closed: false, offbudget: false }],
  payees: [{ id: 'payee', name: 'Seller', transfer_acct: null }],
  categories: [{ id: 'category' }],
});
const middle = () => {
  const previous = tx('previous', '2025-10-19', 9);
  const oldTransaction = tx('target', '2025-10-21', 10);
  const next = tx('next', '2025-12-19', 11);
  const candidate: Candidate = {
    historicalInstallmentDateCorrection: true, currency: 'CLP', oldTransaction,
    previous, next, number: 10, total: 12, newDate: '2025-11-19',
    statementFileId: 'statement_123', purchaseMessageId: 'abcd1234',
    evidence: 'The purchase and statement establish installment ten in November.',
  };
  return { candidate, snapshot: snapshotFor([previous, oldTransaction, next]), ledger: {} };
};
const first = () => {
  const oldTransaction = tx('target', '2025-01-28', 1);
  const next = tx('next', '2025-02-19', 2);
  const next2 = tx('next2', '2025-03-19', 3);
  const candidate: Candidate = {
    historicalInstallmentDateCorrection: true, currency: 'CLP', oldTransaction,
    next, next2, number: 1, total: 12, newDate: '2025-01-19',
    statementFileId: 'statement_123', purchaseMessageId: 'abcd1234', evidence: 'Examined evidence.',
  };
  return { candidate, snapshot: snapshotFor([oldTransaction, next, next2]), ledger: {} };
};
const terminal = () => {
  const previous2 = tx('previous2', '2025-05-19', 10);
  const previous = tx('previous', '2025-06-19', 11);
  const oldTransaction = tx('target', '2025-07-28', 12);
  const candidate: Candidate = {
    historicalInstallmentDateCorrection: true, currency: 'CLP', oldTransaction,
    previous, previous2, number: 12, total: 12, newDate: '2025-07-19',
    statementFileId: 'statement_123', purchaseMessageId: 'abcd1234', evidence: 'Examined evidence.',
  };
  return { candidate, snapshot: snapshotFor([previous2, previous, oldTransaction]), ledger: {} };
};
const verifiedFinal = () => {
  const previous2 = tx('previous2', '2025-09-19', 9);
  const previous = tx('previous', '2025-10-19', 10);
  const oldTransaction = tx('target', '2025-11-28', 11);
  const final = tx('final', '2025-12-19', 12);
  final.imported_id = 'statement:card:last';
  final.amount = -1700900;
  final.notes = '#cuotas Radar Varia 12/12 confirmed\nhttps://drive.google.com/file/d/final_statement_123/view';
  for (const peer of [previous2, previous, oldTransaction]) peer.notes = peer.notes.replace('Radar', 'Radar Varia');
  const candidate: Candidate = {
    historicalInstallmentDateCorrection: true, currency: 'CLP', oldTransaction,
    previous, previous2, number: 11, total: 12, newDate: '2025-11-19',
    statementFileId: 'statement_123', purchaseMessageId: 'abcd1234', evidence: 'Examined evidence.',
    verifiedFinal: { transaction: final, statementFileId: 'final_statement_123', seriesLabel: 'Radar Varia' },
  };
  const snapshot = snapshotFor([previous2, previous, oldTransaction, final]);
  const ledger = { records: { 'statement:card:last': {
    transactionId: 'final', currency: 'CLP', account: 'account', date: final.date,
    amount: final.amount, payee: 'Seller', category: 'category', sourceIds: ['statement:card:last'],
    sourceType: 'bank-statement', status: 'registered', verifiedAt: '2025-12-20T00:00:00Z', backup: '/backup',
  } } };
  return { candidate, snapshot, ledger };
};
const metadata = (error: Error): AssertionMetadata => {
  const value = error as Error & { actual?: unknown; expected?: unknown; operator?: string; code?: string; generatedMessage?: boolean };
  return { name: value.name, message: value.message, actual: value.actual, expected: value.expected,
    operator: value.operator ?? '', code: value.code ?? '', generatedMessage: value.generatedMessage ?? false };
};
const assertion = (message: string, ...values: [actual?: unknown, expected?: unknown]): AssertionMetadata => ({
  name: 'AssertionError', message, actual: values.length > 0 ? values[0] : false,
  expected: values.length > 1 ? values[1] : true, operator: '==', code: 'ERR_ASSERTION', generatedMessage: false,
});
const strictAssertion = (message: string, actual: unknown, expected: unknown): AssertionMetadata => ({
  name: 'AssertionError', message: `${message}\n\n${actual} !== ${expected}\n`, actual, expected,
  operator: 'strictEqual', code: 'ERR_ASSERTION', generatedMessage: false,
});
const strictDiagnostic = (message: string, actual: unknown, expected: unknown): AssertionMetadata => {
  try { assert.strictEqual(actual, expected, message); }
  catch (error) { assert.ok(error instanceof Error); return metadata(error); }
  assert.fail('Independent strict diagnostic fixture unexpectedly matched');
};
const notEqualDiagnostic = (message: string, actual: unknown, expected: unknown): AssertionMetadata => {
  try { assert.notEqual(actual, expected, message); }
  catch (error) { assert.ok(error instanceof Error); return metadata(error); }
  assert.fail('Independent not-equal diagnostic fixture unexpectedly differed');
};
const orderedFixture = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(orderedFixture);
  if (value === null || typeof value !== 'object') return value;
  const entries: Array<[string, unknown]> = [];
  for (const key of Object.keys(value).sort()) {
    entries.push([key, orderedFixture((value as Record<string, unknown>)[key])]);
  }
  return Object.fromEntries(entries);
};
const deepDiagnostic = (message: string, actual: unknown, expected: unknown): AssertionMetadata => {
  try { assert.deepEqual(orderedFixture(actual), orderedFixture(expected), message); }
  catch (error) { assert.ok(error instanceof Error); return metadata(error); }
  assert.fail('Independent deep diagnostic fixture unexpectedly matched');
};
const expectError = (run: () => unknown, expected: AssertionMetadata): void => {
  let caught: unknown;
  try { run(); } catch (error) { caught = error; }
  assert.ok(caught instanceof Error);
  assert.deepEqual(metadata(caught), expected);
};
const expectRawError = (run: () => unknown, name: string, message: string): void => {
  let caught: unknown;
  try { run(); } catch (error) { caught = error; }
  assert.ok(caught instanceof Error);
  assert.equal(caught.name, name);
  assert.equal(caught.message, message);
  for (const key of ['actual', 'expected', 'operator', 'code', 'generatedMessage']) {
    assert.equal(Object.hasOwn(caught, key), false);
  }
};

function registerOracles(label: string, load: () => Promise<Classifier>): void {
  test(`${label}: three-argument plans cover intermediate, first, terminal, and evidenced final neighbors`, async () => {
    const classify = await load();
    assert.equal(classify.length, 3);
    for (const make of [middle, first, terminal, verifiedFinal]) {
      const { candidate, snapshot, ledger } = make();
      const before = structuredClone({ candidate, snapshot, ledger });
      assert.deepEqual(classify(candidate, snapshot, ledger), {
        action: 'amend-date', id: 'target', oldDate: candidate.oldTransaction.date, newDate: candidate.newDate,
      });
      assert.deepEqual({ candidate, snapshot, ledger }, before);
    }
    const result = classify(middle().candidate, middle().snapshot, {}) as object;
    assert.deepEqual(Object.keys(result).sort(), ['action', 'id', 'newDate', 'oldDate']);
  });

  test(`${label}: own candidate fields, currency, required IDs, and exclusive purchase evidence keep exact precedence`, async () => {
    const classify = await load();
    const invalidFlag = middle(); invalidFlag.candidate.historicalInstallmentDateCorrection = false;
    expectError(() => classify(invalidFlag.candidate, invalidFlag.snapshot, {}), assertion('Expected installment date correction'));
    const extra = middle(); extra.candidate.extra = true;
    expectError(() => classify(extra.candidate, extra.snapshot, {}), {
      name: 'AssertionError', message: "Unexpected field extra", actual: false, expected: true,
      operator: '==', code: 'ERR_ASSERTION', generatedMessage: false,
    });
    const currency = middle(); currency.candidate.currency = 'ZZZ';
    expectError(() => classify(currency.candidate, currency.snapshot, {}), assertion('Unsupported currency'));
    const missingStatement = middle(); missingStatement.candidate.statementFileId = '';
    expectError(() => classify(missingStatement.candidate, missingStatement.snapshot, {}), assertion('Missing statementFileId', ''));
    const invalidStatement = middle(); invalidStatement.candidate.statementFileId = 'bad!';
    expectError(() => classify(invalidStatement.candidate, invalidStatement.snapshot, {}), assertion('Invalid statement ID'));
    const absent = middle(); delete absent.candidate.purchaseMessageId;
    expectError(() => classify(absent.candidate, absent.snapshot, {}), assertion('Exactly one purchase evidence source is required'));
    const both = middle(); both.candidate.purchaseStatementFileId = 'purchase_statement_123';
    expectError(() => classify(both.candidate, both.snapshot, {}), assertion('Exactly one purchase evidence source is required'));
    const invalidMessage = middle(); invalidMessage.candidate.purchaseMessageId = 'ABC!';
    expectError(() => classify(invalidMessage.candidate, invalidMessage.snapshot, {}), assertion('Invalid purchase message ID'));
    const statementSource = middle(); delete statementSource.candidate.purchaseMessageId;
    statementSource.candidate.purchaseStatementFileId = 'purchase_statement_123';
    assert.deepEqual(classify(statementSource.candidate, statementSource.snapshot, {}), {
      action: 'amend-date', id: 'target', oldDate: '2025-10-21', newDate: '2025-11-19',
    });
    statementSource.candidate.purchaseStatementFileId = statementSource.candidate.statementFileId;
    expectError(() => classify(statementSource.candidate, statementSource.snapshot, {}), notEqualDiagnostic('Purchase and target statements must differ', 'statement_123', 'statement_123'));
    const inherited = middle();
    Object.setPrototypeOf(inherited.candidate, { purchaseMessageId: 'inherited123' });
    delete inherited.candidate.purchaseMessageId;
    expectError(() => classify(inherited.candidate, inherited.snapshot, {}), assertion('Exactly one purchase evidence source is required'));
  });

  test(`${label}: installment bounds and neighbor shapes preserve first/intermediate/terminal precedence`, async () => {
    const classify = await load();
    for (const [number, total] of [[0, 12], [121, 121], [2.5, 12]] as const) {
      const bad = middle(); bad.candidate.number = number; bad.candidate.total = total;
      expectError(() => classify(bad.candidate, bad.snapshot, {}), assertion('Invalid installment number'));
    }
    const tooFew = first(); tooFew.candidate.total = 2;
    expectError(() => classify(tooFew.candidate, tooFew.snapshot, {}), assertion('Invalid first neighbors'));
    const missingNext2 = first(); delete missingNext2.candidate.next2;
    expectError(() => classify(missingNext2.candidate, missingNext2.snapshot, {}), assertion('Invalid first neighbors'));
    const firstVerified = first(); firstVerified.candidate.verifiedFinal = verifiedFinal().candidate.verifiedFinal;
    expectError(() => classify(firstVerified.candidate, firstVerified.snapshot, {}), assertion('Invalid first neighbors'));
    const invalidIntermediate = middle(); invalidIntermediate.candidate.previous2 = tx('p2', '2025-09-19', 8);
    expectError(() => classify(invalidIntermediate.candidate, invalidIntermediate.snapshot, {}), assertion('Invalid intermediate neighbors'));
    const missingTerminalPrev2 = terminal(); delete missingTerminalPrev2.candidate.previous2;
    expectError(() => classify(missingTerminalPrev2.candidate, missingTerminalPrev2.snapshot, {}), assertion('Invalid terminal neighbors'));
    const malformedVerified = verifiedFinal(); malformedVerified.candidate.next = tx('unexpected', '2025-12-19', 12);
    expectError(() => classify(malformedVerified.candidate, malformedVerified.snapshot, malformedVerified.ledger), assertion('Invalid verified final neighbors'));
  });

  test(`${label}: dates, months, snapshots, identity, amount, and purchase signature are independently guarded`, async () => {
    const classify = await load();
    const invalidDate = middle(); invalidDate.candidate.newDate = '2025-02-30';
    expectError(() => classify(invalidDate.candidate, invalidDate.snapshot, {}), assertion('Invalid new date'));
    const sameDate = middle(); sameDate.candidate.newDate = sameDate.candidate.oldTransaction.date;
    expectError(() => classify(sameDate.candidate, sameDate.snapshot, {}), assertion('Invalid new date'));
    const monthMismatch = middle(); monthMismatch.candidate.next!.date = '2026-01-19';
    expectError(() => classify(monthMismatch.candidate, monthMismatch.snapshot, {}), strictDiagnostic('Neighbor billing month mismatch', 2, 1));
    const duplicatePeer = middle(); duplicatePeer.candidate.next = duplicatePeer.candidate.previous;
    expectError(() => classify(duplicatePeer.candidate, duplicatePeer.snapshot, {}), assertion('Series identities overlap'));
    const missingSnapshot = middle(); missingSnapshot.candidate.next!.date = 'not-a-date';
    expectError(() => classify(missingSnapshot.candidate, missingSnapshot.snapshot, {}), assertion('Invalid transaction snapshot'));
    const amount = middle(); amount.candidate.oldTransaction.amount = 0;
    expectError(() => classify(amount.candidate, amount.snapshot, {}), assertion('Invalid installment amount'));
    const compound = middle(); compound.candidate.oldTransaction.is_parent = true;
    expectError(() => classify(compound.candidate, compound.snapshot, {}), assertion('Target is not a simple unreconciled historical expense'));
    const badNotes = middle(); badNotes.candidate.previous!.notes = 'Other purchase 9/12 #cuotas';
    expectError(() => classify(badNotes.candidate, badNotes.snapshot, {}), strictDiagnostic('Neighbor series mismatch', 'Other purchase <installment> #cuotas', 'Radar <installment> #cuotas'));
    const ambiguous = middle(); ambiguous.candidate.oldTransaction.notes = 'Radar 10/12 and 010/12 #cuotas';
    expectError(() => classify(ambiguous.candidate, ambiguous.snapshot, {}), strictDiagnostic('Installment number missing or ambiguous', 2, 1));
  });

  test(`${label}: account, payee, category and neighbor identity reject unavailable or mismatched records`, async () => {
    const classify = await load();
    const account = middle(); account.snapshot.accounts[0] = { id: 'account', closed: true, offbudget: false };
    expectError(() => classify(account.candidate, account.snapshot, {}), assertion('Account unavailable'));
    const payee = middle(); payee.snapshot.payees[0] = { id: 'payee', transfer_acct: true };
    expectError(() => classify(payee.candidate, payee.snapshot, {}), assertion('Payee unavailable'));
    const category = middle(); category.snapshot.categories.length = 0;
    expectError(() => classify(category.candidate, category.snapshot, {}), assertion('Category unavailable'));
    const peer = middle(); peer.candidate.next!.account = 'other';
    expectError(() => classify(peer.candidate, peer.snapshot, {}), assertion('Neighbor identity mismatch'));
  });

  test(`${label}: cleared one-day correction, verified-final provenance, and shared ledger evidence are exact`, async () => {
    const classify = await load();
    const cleared = middle();
    cleared.candidate.oldTransaction.date = '2025-11-20';
    cleared.candidate.oldTransaction.cleared = true;
    cleared.candidate.oldTransaction.reconciled = false;
    cleared.candidate.preserveCleared = true;
    cleared.snapshot.transactions[1] = structuredClone(cleared.candidate.oldTransaction);
    assert.deepEqual(classify(cleared.candidate, cleared.snapshot, {}), {
      action: 'amend-date', id: 'target', oldDate: '2025-11-20', newDate: '2025-11-19',
    });
    const notOneDay = structuredClone(cleared); notOneDay.candidate.newDate = '2025-11-18';
    notOneDay.snapshot.transactions[1] = structuredClone(notOneDay.candidate.oldTransaction);
    expectError(() => classify(notOneDay.candidate, notOneDay.snapshot, {}), assertion('Cleared correction must move exactly one day in the same month'));
    const flagOnUncleared = middle(); flagOnUncleared.candidate.preserveCleared = true;
    expectError(() => classify(flagOnUncleared.candidate, flagOnUncleared.snapshot, {}), assertion('Cleared preservation flag is only valid for cleared targets'));
    const provenance = verifiedFinal();
    expectError(() => classify(provenance.candidate, provenance.snapshot, { records: {} }), assertion('Final ledger evidence mismatch', undefined));
    const wrongSource = verifiedFinal(); wrongSource.snapshot.transactions[3]!.notes = '#cuotas Radar Varia 12/12 confirmed';
    expectError(() => classify(wrongSource.candidate, wrongSource.snapshot, wrongSource.ledger), assertion('Final statement provenance missing'));
    const invalidFinalKeys = verifiedFinal(); invalidFinalKeys.candidate.verifiedFinal!.extra = true;
    expectError(() => classify(invalidFinalKeys.candidate, invalidFinalKeys.snapshot, invalidFinalKeys.ledger),
      deepDiagnostic('Unexpected final evidence fields',
        ['extra', 'seriesLabel', 'statementFileId', 'transaction'],
        ['seriesLabel', 'statementFileId', 'transaction']));
  });

  test(`${label}: pending/complete audit state, exact retry, source ownership, and duplicate guard retain precedence`, async () => {
    const classify = await load();
    const pending = middle();
    pending.ledger = { historicalInstallmentDateCorrections: { target: { status: 'pending' } } };
    expectRawError(() => classify(pending.candidate, pending.snapshot, pending.ledger), 'Error', 'Pending date correction requires manual investigation');
    const invalidStatus = middle();
    invalidStatus.ledger = { historicalInstallmentDateCorrections: { target: { status: 'review' } } };
    expectError(() => classify(invalidStatus.candidate, invalidStatus.snapshot, invalidStatus.ledger), strictDiagnostic('Invalid audit status', 'review', 'complete'));
    const incomplete = middle();
    incomplete.ledger = { historicalInstallmentDateCorrections: { target: { status: 'complete', candidate: incomplete.candidate, backup: '' } } };
    expectError(() => classify(incomplete.candidate, incomplete.snapshot, incomplete.ledger), assertion('Incomplete date audit', ''));
    const exact = middle();
    const corrected = { ...structuredClone(exact.candidate.oldTransaction), date: exact.candidate.newDate };
    exact.snapshot.transactions[1] = corrected;
    exact.ledger = { historicalInstallmentDateCorrections: { target: {
      status: 'complete', candidate: structuredClone(exact.candidate), backup: '/backup/date', verifiedAt: '2026-01-01T00:00:00Z',
    } } };
    assert.deepEqual(classify(exact.candidate, exact.snapshot, exact.ledger), {
      action: 'existing', id: 'target', oldDate: '2025-10-21', newDate: '2025-11-19',
    });
    const auditConflict = middle();
    auditConflict.ledger = { historicalInstallmentDateCorrections: { target: {
      status: 'complete', candidate: { ...structuredClone(auditConflict.candidate), evidence: 'conflict' }, backup: '/backup', verifiedAt: '2026-01-01T00:00:00Z',
    } } };
    expectError(() => classify(auditConflict.candidate, auditConflict.snapshot, auditConflict.ledger),
      deepDiagnostic('Audit candidate mismatch',
        { ...structuredClone(auditConflict.candidate), evidence: 'conflict' }, auditConflict.candidate));
    const source = middle();
    expectError(() => classify(source.candidate, source.snapshot, { records: { one: { transactionId: 'target' } } }), notEqualDiagnostic('Target belongs to source ledger', 'target', 'target'));
    const duplicate = middle(); duplicate.snapshot.transactions.push(structuredClone(duplicate.candidate.oldTransaction));
    expectError(() => classify(duplicate.candidate, duplicate.snapshot, {}), strictAssertion('Target missing or duplicated', 2, 1));
    const alreadyChanged = middle(); alreadyChanged.snapshot.transactions[1] = { ...alreadyChanged.candidate.oldTransaction, date: alreadyChanged.candidate.newDate };
    expectRawError(() => classify(alreadyChanged.candidate, alreadyChanged.snapshot, {}), 'Error', 'Changed date without completed audit');
  });

  test(`${label}: inherited fields, raw errors, getter receivers and repeated reads remain observable`, async () => {
    const classify = await load();
    const inherited = middle();
    Object.setPrototypeOf(inherited.candidate, { irrelevantInheritedField: true });
    assert.deepEqual(classify(inherited.candidate, inherited.snapshot, {}), {
      action: 'amend-date', id: 'target', oldDate: '2025-10-21', newDate: '2025-11-19',
    });
    expectError(() => classify(undefined, undefined, undefined), assertion('Expected installment date correction', undefined));
    const getter = middle();
    const source = getter.candidate;
    let reads = 0;
    Object.defineProperty(source, 'number', { enumerable: true, get(this: Candidate) {
      assert.equal(this, source); reads += 1; return reads === 2 ? 1 : 10;
    } });
    assert.deepEqual(classify(source, getter.snapshot, {}), {
      action: 'amend-date', id: 'target', oldDate: '2025-10-21', newDate: '2025-11-19',
    });
    assert.equal(reads, 10);
    const repeat = middle();
    let dateReads = 0;
    Object.defineProperty(repeat.candidate.oldTransaction, 'date', { enumerable: true, get(this: Transaction) {
      assert.equal(this, repeat.candidate.oldTransaction); dateReads += 1; return '2025-10-21';
    } });
    assert.deepEqual(classify(repeat.candidate, repeat.snapshot, {}), {
      action: 'amend-date', id: 'target', oldDate: '2025-10-21', newDate: '2025-11-19',
    });
    assert.equal(dateReads > 1, true);
  });
}

registerOracles('legacy oracle', async () => legacy.classifyInstallmentDate);
registerOracles('native contract', async () => {
  const native: Module = await import(new URL('./installment-date-policy.ts', import.meta.url).href);
  assert.equal(native.classifyInstallmentDate.length, 3);
  return native.classifyInstallmentDate;
});
