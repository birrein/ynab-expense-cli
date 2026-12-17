import assert from 'node:assert/strict';

export type CrossCurrencyDebtCurrency = 'clp' | 'usd';
export type CrossCurrencyDebtBudget = 'CLP' | 'USD';

export interface CrossCurrencyDebtLeg {
  account: string;
  amount: number;
  category: string;
  sourceId: string;
  [key: string]: unknown;
}

export interface CrossCurrencyDebtCandidate {
  crossCurrencyDebtTransfer: unknown;
  date: string;
  reference: string;
  statementFileId: string;
  evidence: string;
  clp: CrossCurrencyDebtLeg;
  usd: CrossCurrencyDebtLeg;
  [key: string]: unknown;
}

export interface CrossCurrencyDebtAccount {
  id: string;
  closed?: unknown;
  offbudget?: unknown;
  name?: unknown;
  [key: string]: unknown;
}

export interface CrossCurrencyDebtCategory {
  id: string;
  name: string;
  is_income: unknown;
  hidden?: unknown;
  [key: string]: unknown;
}

export interface CrossCurrencyDebtTransaction {
  id: string;
  account: string;
  date: string;
  amount: number;
  category?: unknown;
  imported_id?: unknown;
  notes?: unknown;
  transfer_id?: unknown;
  is_parent?: unknown;
  is_child?: unknown;
  parent_id?: unknown;
  [key: string]: unknown;
}

export interface CrossCurrencyDebtSnapshot {
  accounts: CrossCurrencyDebtAccount[];
  balances: Record<string, number>;
  categories: CrossCurrencyDebtCategory[];
  transactions: CrossCurrencyDebtTransaction[];
  payees: unknown[];
  rules: unknown[];
  schedules: unknown[];
  [key: string]: unknown;
}

export interface CrossCurrencyDebtAudit {
  status: unknown;
  candidate?: unknown;
  ids?: Record<string, string>;
  backups?: unknown;
  verifiedAt?: unknown;
  [key: string]: unknown;
}

export interface CrossCurrencyDebtLedger {
  crossCurrencyDebtTransfers?: Record<string, CrossCurrencyDebtAudit | undefined>;
  [key: string]: unknown;
}

export type CrossCurrencyDebtAction =
  | { action: 'existing'; ids: Record<string, string> }
  | { action: 'create'; reference: string; clp: number; usd: number };

const canonical = (value: unknown): unknown => Array.isArray(value)
  ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]))
    : value;

export function equalCrossCurrencyDebtValues(actual: unknown, expected: unknown, message?: string): void {
  assert.deepEqual(canonical(actual), canonical(expected), message);
}

function validDate(value: unknown): boolean {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + 'T12:00:00Z'))
    && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value;
}

function crossCurrencyDebtNote(candidate: CrossCurrencyDebtCandidate): string {
  return `${candidate.reference}\nTraspaso de deuda internacional a nacional; no es consumo ni ingreso.\nhttps://drive.google.com/file/d/${candidate.statementFileId}/view`;
}

function transactionMatches(
  transaction: CrossCurrencyDebtTransaction,
  leg: CrossCurrencyDebtLeg,
  candidate: CrossCurrencyDebtCandidate,
): boolean {
  return transaction.account === leg.account
    && transaction.date === candidate.date
    && transaction.amount === leg.amount
    && transaction.category === leg.category
    && transaction.imported_id === leg.sourceId
    && transaction.notes === crossCurrencyDebtNote(candidate)
    && !transaction.transfer_id
    && !transaction.is_parent
    && !transaction.is_child
    && !transaction.parent_id;
}

export function classifyCrossCurrencyDebt(
  input: unknown,
  s: Record<CrossCurrencyDebtCurrency, CrossCurrencyDebtSnapshot>,
  ledger: CrossCurrencyDebtLedger,
): CrossCurrencyDebtAction {
  const p = input as CrossCurrencyDebtCandidate;
  assert(p?.crossCurrencyDebtTransfer === true, 'Expected cross-currency debt transfer');
  equalCrossCurrencyDebtValues(
    Object.keys(p).sort(),
    ['clp', 'crossCurrencyDebtTransfer', 'date', 'evidence', 'reference', 'statementFileId', 'usd'].sort(),
    'Unexpected fields',
  );
  assert(validDate(p.date), 'Invalid date');
  const rappi = p.reference === `FX-RAPPICARD-STATEMENT-${p.date}`;
  assert(rappi || p.reference === `FX-BCH-STATEMENT-${p.date}`, 'Invalid shared reference');
  assert(typeof p.statementFileId === 'string' && /^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId), 'Invalid statement');
  assert(typeof p.evidence === 'string' && p.evidence.trim().length >= 40, 'Evidence missing');

  for (const [currency, leg] of [['clp', p.clp], ['usd', p.usd]] as const) {
    assert(leg&&typeof leg==='object');
    equalCrossCurrencyDebtValues(Object.keys(leg).sort(), ['account', 'amount', 'category', 'sourceId'].sort(), 'Unexpected leg fields');
    assert(typeof leg.account === 'string' && leg.account && typeof leg.category === 'string' && leg.category, 'Missing account/category');
    assert(Number.isSafeInteger(leg.amount) && (currency === 'clp' ? leg.amount < 0 : leg.amount > 0), 'Invalid leg amount');
    assert(typeof leg.sourceId === 'string' && /^bank:[A-Za-z0-9:_-]+$/.test(leg.sourceId), 'Invalid source');
    const snapshot = s[currency];
    assert(snapshot?.accounts.some(account => account.id === leg.account && !account.closed && !account.offbudget), 'Account unavailable');
    if (rappi) {
      const account = snapshot.accounts.find(value => value.id === leg.account) as CrossCurrencyDebtAccount;
      assert.equal(account.name, currency === 'clp' ? 'Rappi Card' : 'RappiCard USD', 'RappiCard account mismatch');
      assert(leg.sourceId.startsWith('bank:rappicard:fx:'), 'RappiCard source mismatch');
    }
    const category = snapshot.categories.find(value => value.id === leg.category);
    assert(category && !category.hidden && (currency === 'clp'
      ? category.is_income === false && category.name === 'Salida CLP'
      : category.is_income === true && category.name === 'Transferencias entre monedas / Entrada USD'), 'Wrong transfer category');
  }
  assert.notEqual(p.clp.sourceId, p.usd.sourceId, 'Source identities must differ');

  const audit = ledger.crossCurrencyDebtTransfers?.[p.reference];
  if (audit?.status === 'pending') throw Error('Pending cross-currency transfer requires investigation');
  if (audit) {
    assert.equal(audit.status, 'complete', 'Invalid audit status');
    equalCrossCurrencyDebtValues(audit.candidate, p, 'Audit candidate differs');
    for (const [currency, leg] of [['clp', p.clp], ['usd', p.usd]] as const) {
      const matching = s[currency].transactions.filter(transaction => transaction.imported_id === leg.sourceId);
      assert.equal(matching.length, 1, 'Completed leg missing/duplicated');
      assert(transactionMatches(matching[0], leg, p), 'Completed leg changed');
      assert.equal(matching[0].id, audit.ids![currency], 'Completed leg id changed');
    }
    return { action: 'existing', ids: audit.ids as Record<string, string> };
  }

  for (const [currency, leg] of [['clp', p.clp], ['usd', p.usd]] as const) {
    const ts = s[currency].transactions;
    assert(!ts.some(transaction => transaction.imported_id === leg.sourceId || String(transaction.notes ?? '').includes(p.reference)), 'Duplicate source or reference');
    assert(!ts.some(transaction => transaction.account === leg.account
      && transaction.amount === leg.amount
      && Math.abs(Date.parse(transaction.date + 'T12:00:00Z') - Date.parse(p.date + 'T12:00:00Z')) <= 4 * 86400000), 'Possible duplicate on account');
  }
  return { action: 'create', reference: p.reference, clp: p.clp.amount, usd: p.usd.amount };
}

export { crossCurrencyDebtNote };
