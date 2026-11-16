import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyHistoricalCreditTransfer } from './historical-credit-transfer-policy.ts';

type Row = { [key: string]: unknown };
type Transaction = Row & {
  id: string; account: string; date: string; amount: number; payee: string | null;
  category: string | null; notes: string | null; imported_id: string | null; transfer_id: string | null;
};
type Candidate = Row & {
  historicalCreditTransferConversion: unknown; currency: string; oldTransaction: Transaction;
  originAccount: string; receiptMessageId: string; statementFileId: string; notes: string; evidence: string;
};
type Account = Row & { id: string; closed?: unknown; offbudget?: unknown };
type Payee = Row & { id: string; transfer_acct?: unknown };
type Snapshot = Row & { accounts: Account[]; payees: Payee[]; transactions: Transaction[] };
type Ledger = Row & { historicalCreditTransferConversions?: Record<string, Row> };
type Fixture = { p: Candidate; s: Snapshot; ledger: Ledger };
type ExpectedError = {
  name: string; code: unknown; message: string; actual: unknown; expected: unknown; operator: unknown; generatedMessage: unknown;
};
type Rejection = [string, (x: Fixture) => void, ExpectedError];

const fixture = (): Fixture => {
  const old: Transaction = {
    id: 'old-credit', account: 'destination', date: '2025-03-03', amount: 10_000_000,
    payee: null, category: null, notes: 'Pending origin', imported_id: null, transfer_id: null,
    cleared: false, reconciled: false,
  };
  const p: Candidate = {
    historicalCreditTransferConversion: true, currency: 'CLP', oldTransaction: old,
    originAccount: 'origin', receiptMessageId: 'abcdef1234567890', statementFileId: 'statement123',
    notes: 'Own transfer\nhttps://mail.google.com/mail/u/0/#all/abcdef1234567890\nhttps://drive.google.com/file/d/statement123/view',
    evidence: 'Sender receipt and receiving bank statement were independently reviewed.',
  };
  const s: Snapshot = {
    accounts: [{ id: 'origin', closed: false, offbudget: false }, { id: 'destination', closed: false, offbudget: false }],
    payees: [{ id: 'to-origin', transfer_acct: 'origin' }, { id: 'to-destination', transfer_acct: 'destination' }],
    transactions: [structuredClone(old)], balances: { origin: 0, destination: 10_000_000 }, categories: [], rules: [], schedules: [],
  };
  return { p, s, ledger: {} };
};

function existingFixture(): Fixture {
  const x = fixture();
  const leg: Transaction = {
    id: 'origin-leg', account: 'origin', date: x.p.oldTransaction.date, amount: -x.p.oldTransaction.amount,
    payee: 'to-destination', category: null, notes: x.p.notes, imported_id: null, transfer_id: 'old-credit',
  };
  x.s.transactions.push(leg);
  x.s.transactions[0] = { ...x.p.oldTransaction, payee: 'to-origin', notes: x.p.notes, transfer_id: leg.id };
  x.ledger.historicalCreditTransferConversions = {
    'old-credit': { status: 'complete', candidate: structuredClone(x.p), legId: leg.id },
  };
  return x;
}

function assertNativeError(name: string, p: Candidate, s: Snapshot, ledger: Ledger, expected: ExpectedError): void {
  let observed: unknown;
  try { classifyHistoricalCreditTransfer(p, s, ledger); } catch (error) { observed = error; }
  assert.ok(observed instanceof Error, `${name}: expected classifier rejection`);
  const details = {
    name: observed.name,
    code: 'code' in observed ? observed.code : undefined,
    message: observed.message,
    actual: 'actual' in observed ? observed.actual : undefined,
    expected: 'expected' in observed ? observed.expected : undefined,
    operator: 'operator' in observed ? observed.operator : undefined,
    generatedMessage: 'generatedMessage' in observed ? observed.generatedMessage : undefined,
  };
  assert.deepEqual(details, expected, name);
}

const error = (message: string, actual: unknown, expected: unknown, operator: string, generatedMessage: boolean): ExpectedError => ({
  name: 'AssertionError', code: 'ERR_ASSERTION', message, actual, expected, operator, generatedMessage,
});

const invalidDate = error(
  "The expression evaluated to a falsy value:\n\n  assert(typeof t.date==='string'&&/^\\d{4}-\\d\\d-\\d\\d$/.test(t.date)&&Number.isFinite(Date.parse(t.date))&&new Date(t.date+'T12:00:00Z').toISOString().slice(0,10)===t.date)\n",
  false, true, '==', true,
);
const invalidReceipt = error(
  "The expression evaluated to a falsy value:\n\n  assert(typeof p.receiptMessageId==='string'&&/^[a-f0-9]{16}$/.test(p.receiptMessageId))\n",
  false, true, '==', true,
);
const invalidNotes = error(
  "The expression evaluated to a falsy value:\n\n  assert(typeof p.notes==='string'&&p.notes.split('\\n').length===3)\n",
  false, true, '==', true,
);
const badReceiptLines = error(
  "The expression evaluated to a falsy value:\n\n  assert(lines[0].trim()&&!lines[0].includes('#')&&!lines[0].includes('http')&&lines[1]==='https://mail.google.com/mail/u/0/#all/'+p.receiptMessageId&&lines[2]==='https://drive.google.com/file/d/'+p.statementFileId+'/view')\n",
  false, true, '==', true,
);
const dirtyOldNotes = error(
  "The expression evaluated to a falsy value:\n\n  assert(typeof t.notes==='string'&&t.notes.trim()&&!t.notes.includes('http')&&!t.notes.includes('#')&&!t.notes.includes('source='))\n",
  false, true, '==', true,
);
const invalidOldCredit = error(
  "The expression evaluated to a falsy value:\n\n  assert(!t.payee&&!t.category&&!t.transfer_id&&!t.imported_id&&!t.starting_balance_flag&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.subtransactions?.length&&!t.cleared&&!t.reconciled&&!t.schedule&&!t.tombstone)\n",
  false, true, '==', true,
);

test('historical credit conversion returns exact convert and completed-existing results without mutation', () => {
  const x = fixture(), before = structuredClone(x);
  assert.deepEqual(classifyHistoricalCreditTransfer(x.p, x.s, x.ledger), {
    action: 'convert', id: 'old-credit', newPayee: 'to-origin',
  });
  assert.deepEqual(x, before);
  const existing = existingFixture();
  assert.deepEqual(classifyHistoricalCreditTransfer(existing.p, existing.s, existing.ledger), {
    action: 'existing', id: 'old-credit', legId: 'origin-leg', newPayee: 'to-origin',
  });
});

test('historical credit conversion preserves pinned legacy assertion errors and precedence', () => {
  const rejected: Rejection[] = [
    ['unexpected candidate field', x => { x.p.extra = true; }, error('Unexpected field extra', false, true, '==', false)],
    ['malformed calendar date retains the legacy assertion', x => { x.p.oldTransaction.date = '2025-02-30'; }, invalidDate],
    ['nullable old notes retain the legacy assertion', x => { x.p.oldTransaction.notes = null; }, dirtyOldNotes],
    ['invalid receipt identity', x => { x.p.receiptMessageId = 'bad'; }, invalidReceipt],
    ['notes must contain exactly three actual lines', x => { x.p.notes += '\nextra'; }, invalidNotes],
    ['receipt first line cannot contain a URL', x => { x.p.notes = x.p.notes.replace('Own transfer', 'https://unexpected.example/'); }, badReceiptLines],
    ['old credit notes must be clean', x => { x.p.oldTransaction.notes = 'Old notes #source'; }, dirtyOldNotes],
    ['old credit must be unowned', x => { x.p.oldTransaction.category = 'income'; x.s.transactions[0].category = 'income'; }, invalidOldCredit],
    ['receipt cannot be owned by another ledger record', x => { x.ledger.records = { abcdef1234567890: { transactionId: 'other' } }; }, error('Receipt belongs to another ledger record', false, true, '==', false)],
    ['origin account must be active', x => { x.s.accounts[0].closed = true; }, error('Inactive account', false, true, '==', false)],
    ['credit account must be active', x => { x.s.accounts[1].offbudget = true; }, error('Inactive account', false, true, '==', false)],
    ['exactly one origin transfer payee is required', x => { x.s.payees.push({ id: 'second-origin', transfer_acct: 'origin' }); }, error('Expected values to be strictly equal:\n\n2 !== 1\n', 2, 1, 'strictEqual', true)],
    ['pending audit refuses conversion', x => { x.ledger.historicalCreditTransferConversions = { 'old-credit': { status: 'pending' } }; }, error("Pending conversion requires investigation\n+ actual - expected\n\n+ 'pending'\n- 'complete'\n", 'pending', 'complete', 'strictEqual', false)],
    ['old credit cannot belong to another ledger transaction', x => { x.ledger.records = { other: { transactionId: 'old-credit' } }; }, error('Credit belongs to ledger', 'old-credit', 'old-credit', 'notStrictEqual', false)],
    ['origin duplicate on inclusive four-day boundary is rejected', x => {
      x.s.transactions.push({ id: 'nearby', account: 'origin', date: '2025-03-07', amount: -10_000_000,
        payee: null, category: null, notes: null, imported_id: null, transfer_id: null });
    }, error('Possible duplicate origin', false, true, '==', false)],
  ];
  for (const [name, mutate, expected] of rejected) {
    const x = fixture(); mutate(x);
    assertNativeError(name, x.p, x.s, x.ledger, expected);
  }

  const nullAccounts = fixture();
  Object.defineProperty(nullAccounts.s, 'accounts', { value: null, configurable: true });
  assertNativeError('malformed nullable accounts container preserves raw TypeError', nullAccounts.p, nullAccounts.s, nullAccounts.ledger, {
    name: 'TypeError', code: undefined, message: "Cannot read properties of null (reading 'some')",
    actual: undefined, expected: undefined, operator: undefined, generatedMessage: undefined,
  });

  const candidateConflict = existingFixture();
  const conflictingCandidate = { ...candidateConflict.p, evidence: 'different' };
  candidateConflict.ledger.historicalCreditTransferConversions!['old-credit'].candidate = conflictingCandidate;
  candidateConflict.ledger.records = { abcdef1234567890: { transactionId: 'other' } };
  const candidateConflictMessage = "Audit candidate conflict\n+ actual - expected\n\n  {\n    currency: 'CLP',\n+   evidence: 'different',\n-   evidence: 'Sender receipt and receiving bank statement were independently reviewed.',\n    historicalCreditTransferConversion: true,\n    notes: 'Own transfer\\n' +\n      'https://mail.google.com/mail/u/0/#all/abcdef1234567890\\n' +\n      'https://drive.google.com/file/d/statement123/view',\n    oldTransaction: {\n";
  assertNativeError('completed candidate conflict precedes ledger ownership', candidateConflict.p, candidateConflict.s, candidateConflict.ledger,
    error(candidateConflictMessage, conflictingCandidate, candidateConflict.p, 'deepStrictEqual', false));

  const existingCases: Array<[string, (x: Fixture) => void, ExpectedError]> = [
    ['completed leg must exist', x => { x.s.transactions.pop(); }, error("The expression evaluated to a falsy value:\n\n  assert(leg)\n", undefined, true, '==', true)],
    ['completed leg amount must match', x => { x.s.transactions[1].amount++; }, error('Expected values to be strictly equal:\n+ actual - expected\n\n+ -9999999\n- -10000000\n', -9_999_999, -10_000_000, 'strictEqual', true)],
    ['completed leg date must match', x => { x.s.transactions[1].date = '2025-03-04'; }, error("Expected values to be strictly equal:\n+ actual - expected\n\n+ '2025-03-04'\n- '2025-03-03'\n            ^\n", '2025-03-04', '2025-03-03', 'strictEqual', true)],
    ['completed audit rejects an additional origin duplicate', x => {
      x.s.transactions.push({ id: 'extra-leg', account: 'origin', date: '2025-02-27', amount: -10_000_000,
        payee: null, category: null, notes: null, imported_id: null, transfer_id: null });
    }, error('Additional origin duplicate', false, true, '==', false)],
  ];
  for (const [name, mutate, expected] of existingCases) {
    const x = existingFixture(); mutate(x);
    assertNativeError(name, x.p, x.s, x.ledger, expected);
  }
});
