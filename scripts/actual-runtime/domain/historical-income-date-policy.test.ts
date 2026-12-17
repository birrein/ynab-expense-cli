import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyIncomeDate } from './historical-income-date-policy.ts';

type Transaction = {
  id: string; account: string; date: string; amount: number; payee: string;
  category: string | null; notes: string | null; transfer_id: string | null;
  imported_id: string | null; [key: string]: unknown;
};
type Candidate = {
  historicalIncomeStatementDate?: boolean; historicalExpenseStatementDate?: boolean;
  historicalDateUnreliable?: boolean; earlierPostingEvidence?: boolean;
  earlierExpensePostingEvidence?: boolean; currency: string; oldTransaction: Transaction;
  newDate: string; oldStatementId: string; newStatementId: string;
  expectedPayeeName: string; statementCounterparty: string; evidence: string;
  singleStatementEvidence?: { receiptId: string; receiptDate: string; statementFrom: string; statementTo: string; [key: string]: unknown };
  payrollStatementEvidence?: { payslipId: string; month: string; statementFrom: string; statementTo: string; [key: string]: unknown };
  [key: string]: unknown;
};
type Snapshot = {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean; [key: string]: unknown }>;
  payees: Array<{ id: string; name: string; [key: string]: unknown }>;
  transactions: Transaction[]; [key: string]: unknown;
};
type Ledger = { [key: string]: unknown };
type Plan = { action: string; id?: string; dailyImpact?: Array<{ account: string; date: string; delta: number }>; planHash?: string };

const transaction: Transaction = {
  id: 'income', account: 'checking', date: '2024-08-30', amount: 919900,
  payee: 'dsac', category: 'subscriptions', notes: 'Github Copilot', cleared: false,
  transfer_id: null, imported_id: null,
};
const candidate: Candidate = {
  historicalIncomeStatementDate: true, currency: 'CLP', oldTransaction: transaction,
  newDate: '2024-09-02', oldStatementId: 'old-statement', newStatementId: 'new-statement',
  expectedPayeeName: 'DSAC', statementCounterparty: 'DSAC CHILE SPA',
  evidence: 'Both statements and the historical payer uniquely identify the same credit and bank posting date.',
};
const snapshot: Snapshot = {
  accounts: [{ id: 'checking' }], payees: [{ id: 'dsac', name: 'DSAC' }],
  transactions: [transaction], balances: { checking: 919900 }, categories: [], rules: [], schedules: [],
};
const clone = <T,>(value: T): T => structuredClone(value);
function covering(): Candidate {
  return {
    ...clone(candidate), oldStatementId: 'covering-statement', newStatementId: 'covering-statement',
    singleStatementEvidence: { receiptId: '1937e948816c3e39', receiptDate: '2024-08-30', statementFrom: '2024-08-29', statementTo: '2024-09-30' },
  };
}
function expense(): { candidate: Candidate; snapshot: Snapshot } {
  const p = covering();
  delete p.historicalIncomeStatementDate;
  p.historicalExpenseStatementDate = true;
  p.oldTransaction.amount = -919900;
  p.singleStatementEvidence!.receiptDate = '2024-08-29';
  const s = clone(snapshot);
  s.transactions = [clone(p.oldTransaction)];
  s.balances = { checking: -919900 };
  return { candidate: p, snapshot: s };
}
function payroll(): { candidate: Candidate; snapshot: Snapshot } {
  const p = clone(candidate);
  p.oldTransaction.date = '2025-09-12'; p.newDate = '2025-09-15';
  p.oldStatementId = 'statement-id'; p.newStatementId = 'statement-id';
  p.payrollStatementEvidence = { payslipId: 'payslip-doc', month: '2025-09', statementFrom: '2025-08-29', statementTo: '2025-09-30' };
  const s = clone(snapshot); s.transactions = [clone(p.oldTransaction)];
  return { candidate: p, snapshot: s };
}

test('income plan preserves daily impact, exact result shape and canonical hash excluding only activeRun', () => {
  const result = classifyIncomeDate(candidate, snapshot, {}) as Plan;
  assert.deepEqual(result, {
    action: 'correct', id: 'income',
    dailyImpact: [
      { account: 'checking', date: '2024-08-30', delta: -919900 },
      { account: 'checking', date: '2024-08-31', delta: -919900 },
      { account: 'checking', date: '2024-09-01', delta: -919900 },
    ],
    planHash: 'e4e8d38808e62da34554277aa7e8f0f402d8502f6399b325519455f1b4159457',
  });
  assert.equal((classifyIncomeDate(candidate, snapshot, { activeRun: { id: 'volatile' } }) as Plan).planHash, result.planHash);
  assert.notEqual((classifyIncomeDate(candidate, snapshot, { runs: { id: 'stable-ledger-data' } }) as Plan).planHash, result.planHash);
});

test('single receipt, income/expense modes and exact existing-audit result remain supported', () => {
  const p = covering();
  assert.equal((classifyIncomeDate(p, snapshot, {}) as Plan).action, 'correct');
  const { candidate: e, snapshot: es } = expense();
  const ep = classifyIncomeDate(e, es, {}) as Plan;
  assert.equal(ep.action, 'correct');
  assert.deepEqual(ep.dailyImpact?.map(x => x.delta), [919900, 919900, 919900]);
  const after = clone(es); after.transactions[0]!.date = e.newDate;
  const ledger = { expenseStatementDateCorrections: { income: { status: 'complete', candidate: e, planHash: ep.planHash } } };
  assert.deepEqual(classifyIncomeDate(e, after, ledger), { action: 'existing' });
  assert.throws(() => classifyIncomeDate(e, es, { expenseStatementDateCorrections: { income: { status: 'pending', candidate: e } } }), /Pending correction requires investigation/);
});

test('payroll and earlier-posting evidence retain their date windows and impacts', () => {
  const { candidate: p, snapshot: s } = payroll();
  assert.equal((classifyIncomeDate(p, s, {}) as Plan).action, 'correct');
  const earlier = covering(); earlier.earlierPostingEvidence = true;
  earlier.oldTransaction.date = '2024-09-12'; earlier.newDate = '2024-09-09';
  earlier.singleStatementEvidence!.receiptDate = '2024-09-06';
  const es = clone(snapshot); es.transactions = [clone(earlier.oldTransaction)];
  assert.deepEqual((classifyIncomeDate(earlier, es, {}) as Plan).dailyImpact?.map(x => [x.date, x.delta]), [
    ['2024-09-09', 919900], ['2024-09-10', 919900], ['2024-09-11', 919900],
  ]);
  const earlierExpense = expense();
  earlierExpense.candidate.earlierExpensePostingEvidence = true;
  earlierExpense.candidate.oldTransaction.date = '2024-09-12';
  earlierExpense.candidate.newDate = '2024-09-09';
  earlierExpense.candidate.singleStatementEvidence!.receiptDate = '2024-09-09';
  earlierExpense.candidate.singleStatementEvidence!.statementFrom = '2024-09-01';
  earlierExpense.snapshot.transactions = [clone(earlierExpense.candidate.oldTransaction)];
  assert.deepEqual((classifyIncomeDate(earlierExpense.candidate, earlierExpense.snapshot, {}) as Plan).dailyImpact?.map(x => [x.date, x.delta]), [
    ['2024-09-09', -919900], ['2024-09-10', -919900], ['2024-09-11', -919900],
  ]);
});

test('manual expense mode and mode-combination guards preserve legacy diagnostics', () => {
  const { candidate: p, snapshot: s } = expense();
  p.oldTransaction.date = '2024-08-24'; p.newDate = '2024-08-30';
  p.singleStatementEvidence!.receiptDate = '2024-08-30';
  p.singleStatementEvidence!.statementFrom = '2024-08-01';
  p.historicalDateUnreliable = true; s.transactions = [clone(p.oldTransaction)];
  assert.equal((classifyIncomeDate(p, s, {}) as Plan).dailyImpact?.length, 6);
  const invalid = clone(p); invalid.earlierExpensePostingEvidence = true;
  assert.throws(() => classifyIncomeDate(invalid, s, {}), /Earlier expense requires its own mode and covering statement/);
  const mixedPayroll = payroll().candidate; mixedPayroll.singleStatementEvidence = covering().singleStatementEvidence;
  assert.throws(() => classifyIncomeDate(mixedPayroll, payroll().snapshot, {}), /Payroll evidence cannot be combined with other modes/);
});

test('payee, receipt ownership, nearby collisions and completed-audit snapshot guards remain exact', () => {
  const p = covering();
  const badPayee = clone(snapshot); badPayee.payees[0]!.name = 'Other';
  assert.throws(() => classifyIncomeDate(p, badPayee, {}), {
    name: 'AssertionError', code: 'ERR_ASSERTION',
    message: `Payee differs${'\n\n'}'Other' !== 'DSAC'${'\n'}`, actual: 'Other', expected: 'DSAC',
    operator: 'strictEqual', generatedMessage: false,
  });
  assert.throws(() => classifyIncomeDate(p, snapshot, { records: { '1937e948816c3e39': { transactionId: 'other' } } }), /Receipt already owned/);
  const collision = clone(snapshot); collision.transactions.push({ ...transaction, id: 'nearby', date: '2024-09-01' });
  assert.throws(() => classifyIncomeDate(p, collision, {}), /Possible competing income/);
  const completed = { incomeStatementDateCorrections: { income: { status: 'complete', candidate: p } } };
  const changed = clone(snapshot); changed.transactions[0]!.date = p.newDate;
  assert.deepEqual(classifyIncomeDate(p, changed, completed), { action: 'existing' });
  assert.throws(() => classifyIncomeDate(p, snapshot, completed), /Corrected transaction differs/);
});
