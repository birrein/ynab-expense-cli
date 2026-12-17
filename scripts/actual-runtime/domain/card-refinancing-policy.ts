import assert from 'node:assert/strict';

export interface RefinancingInstallment {
  number: number;
  total: number;
  date: string;
  amount: number;
  principal: number;
  interest: number;
  balance: number;
  days: number;
  statementId: string;
  cutoff: {
    used: number;
    billed: number;
    unbilledAdjustment: number;
    adjustmentStatementId?: string;
    adjustmentEvidence?: string;
  };
}

export interface RefinancingCandidate {
  cardRefinancing: true;
  currency: string;
  cardAccount: string;
  debtAccountName: string;
  openingDate: string;
  principal: number;
  rateBps: number;
  interestCategory: string;
  payeeId: string;
  contractSourceId: string;
  sourceKey: string;
  evidence: string;
  installments: RefinancingInstallment[];
}

export interface RefinancingSnapshot {
  accounts: Array<{ id: string; name: string; closed?: boolean; offbudget?: boolean }>;
  categories: Array<{ id: string; hidden?: boolean; is_income?: boolean }>;
  payees: Array<{ id: string; transfer_acct?: string | null }>;
  transactions: Array<{
    account?: string;
    is_child?: boolean;
    amount?: number;
    date?: string;
    imported_id?: unknown;
  }>;
}

export interface RefinancingLedger {
  cardRefinancings?: Record<string, unknown>;
}

export type RefinancingResult =
  | { action: 'review'; reason: string }
  | {
      action: 'create';
      principalRemaining: number;
      totalInterest: number;
      totalBilled: number;
      allocation: Array<{
        number: number;
        date: string;
        amount: number;
        principal: number;
        interest: number;
        balance: number;
        statementId: string;
        confidence: 'inferred';
      }>;
    };

const rootFields = new Set(['cardRefinancing', 'currency', 'cardAccount', 'debtAccountName',
  'openingDate', 'principal', 'rateBps', 'interestCategory', 'payeeId', 'contractSourceId',
  'sourceKey', 'evidence', 'installments']);
const itemFields = new Set(['number', 'total', 'date', 'amount', 'principal', 'interest',
  'balance', 'days', 'statementId', 'cutoff']);
const cutoffFields = new Set(['used', 'billed', 'unbilledAdjustment', 'adjustmentStatementId', 'adjustmentEvidence']);
const review = (reason: string): RefinancingResult => ({ action: 'review', reason });
const validDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v + 'T12:00:00Z')) && new Date(v + 'T12:00:00Z').toISOString().slice(0, 10) === v;
const amount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) % 100 === 0;
const only = (obj: unknown, fields: ReadonlySet<string>) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(key => fields.has(key));
const normalized = (value: string): string => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const monthIndex = (date: string): number => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

export function classifyRefinancing(input: unknown, snapshot: RefinancingSnapshot, ledger: RefinancingLedger): RefinancingResult {
  const c = input as RefinancingCandidate;
  assert(only(c, rootFields) && c.cardRefinancing === true, 'Invalid or mixed refinancing fields');
  assert.equal(c.currency, 'CLP', 'Unsupported currency');
  for (const key of ['cardAccount', 'debtAccountName', 'interestCategory', 'payeeId', 'contractSourceId', 'sourceKey', 'evidence'] as const)
    assert(typeof c[key] === 'string' && c[key].trim() === c[key] && c[key], `Missing ${key}`);
  assert(/^[a-f0-9]+$/.test(c.contractSourceId), 'Invalid contract source');
  assert(/^bank:[A-Za-z0-9:_-]+$/.test(c.sourceKey), 'Invalid source key');
  assert(!/[\u0000-\u001f\u007f]/u.test(c.debtAccountName), 'Invalid account name');
  assert(validDate(c.openingDate) && amount(c.principal) && c.principal > 0, 'Invalid principal or date');
  assert(Number.isInteger(c.rateBps) && c.rateBps > 0 && c.rateBps <= 10000, 'Invalid rate');
  assert(snapshot.accounts.some(a => a.id === c.cardAccount && !a.closed && !a.offbudget), 'Card unavailable');
  assert(snapshot.categories.some(x => x.id === c.interestCategory && !x.hidden && !x.is_income), 'Interest category unavailable');
  assert(snapshot.payees.some(x => x.id === c.payeeId && !x.transfer_acct), 'Bank payee unavailable');
  assert(snapshot.payees.filter(x => x.transfer_acct === c.cardAccount).length === 1, 'Card transfer payee missing or ambiguous');
  assert(Array.isArray(c.installments) && c.installments.length > 0 && c.installments.length <= 120, 'Invalid installments');
  const statements = new Set<string>();
  let previous: number = c.principal, totalInterest: number = 0, previousDate: string = c.openingDate;
  for (const [index, i] of c.installments.entries()) {
    assert(only(i, itemFields) && only(i.cutoff, cutoffFields), 'Invalid installment fields');
    assert(i.number === index + 1 && Number.isInteger(i.total) && i.total >= c.installments.length && i.total <= 120 &&
      i.total === c.installments[0].total, 'Invalid installment sequence');
    assert(validDate(i.date) && i.date > previousDate, 'Invalid installment date');
    if (index > 0) assert.equal(monthIndex(i.date) - monthIndex(previousDate), 1, 'Nonconsecutive billing month');
    assert(typeof i.statementId === 'string' && /^[A-Za-z0-9_-]+$/.test(i.statementId) &&
      !statements.has(i.statementId), 'Invalid or duplicate statement');
    statements.add(i.statementId);
    for (const key of ['amount', 'principal', 'interest', 'balance'] as const) assert(amount(i[key]), `Invalid ${key}`);
    for (const key of ['used', 'billed', 'unbilledAdjustment'] as const) assert(amount(i.cutoff[key]), `Invalid cutoff ${key}`);
    if (i.cutoff.unbilledAdjustment) {
      assert(typeof i.cutoff.adjustmentStatementId === 'string' && /^[A-Za-z0-9_-]+$/.test(i.cutoff.adjustmentStatementId), 'Missing cutoff adjustment statement');
      assert(typeof i.cutoff.adjustmentEvidence === 'string' && i.cutoff.adjustmentEvidence.trim(), 'Missing cutoff adjustment evidence');
    } else assert(!i.cutoff.adjustmentStatementId && !i.cutoff.adjustmentEvidence, 'Unexpected cutoff adjustment evidence');
    assert(Number.isInteger(i.days) && i.days >= 1 && i.days <= 62, 'Invalid interest period');
    const numerator: bigint = BigInt(previous / 100) * BigInt(c.rateBps) * BigInt(i.days);
    const denominator = 300000n;
    const expectedInterest: number = Number((numerator + denominator / 2n) / denominator) * 100;
    assert.equal(i.interest, expectedInterest, 'Interest does not match disclosed rate and period');
    assert(i.principal > 0 && i.amount === i.principal + i.interest, 'Installment allocation mismatch');
    assert.equal(i.balance, previous - i.principal, 'Principal balance mismatch');
    assert.equal(i.cutoff.used - i.cutoff.billed - i.cutoff.unbilledAdjustment, i.balance, 'Cutoff balance mismatch');
    previous = i.balance; previousDate = i.date; totalInterest += i.interest;
    assert(Number.isSafeInteger(totalInterest), 'Interest total overflow');
  }
  const prior = ledger.cardRefinancings?.[c.sourceKey];
  if (prior) return review('Existing refinancing audit requires verification or recovery');
  if (snapshot.accounts.some(a => normalized(a.name) === normalized(c.debtAccountName)))
    return review('Debt account exists without matching audit');
  const sourcePrefix = c.sourceKey + ':';
  if (snapshot.transactions.some(t => typeof t.imported_id === 'string' && t.imported_id.startsWith(sourcePrefix)))
    return review('Partial refinancing sources exist without matching audit');
  const targets = [{ date: c.openingDate, amount: c.principal },
    ...c.installments.map(i => ({ date: i.date, amount: -i.amount }))];
  if (snapshot.transactions.some(t => t.account === c.cardAccount && !t.is_child &&
    targets.some(x => x.amount === t.amount && Math.abs(Date.parse(x.date) - Date.parse(t.date!)) <= 4 * 86400000)))
    return review('Potential existing refinancing transaction');
  return { action: 'create', principalRemaining: previous, totalInterest,
    totalBilled: c.installments.reduce((sum, i) => sum + i.amount, 0),
    allocation: c.installments.map(({ number, date, amount, principal, interest, balance, statementId }) =>
      ({ number, date, amount, principal, interest, balance, statementId, confidence: 'inferred' })) };
}
