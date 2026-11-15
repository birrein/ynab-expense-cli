import test from 'node:test';
import assert from 'node:assert/strict';
import { recordCrossCurrencyDebt } from '../adapters/cross-currency-debt-adapter.ts';
import { classifyCrossCurrencyDebt } from '../domain/cross-currency-debt-policy.ts';
import type { CrossCurrencyDebtCandidate, CrossCurrencyDebtSnapshot, CrossCurrencyDebtTransaction } from '../domain/cross-currency-debt-policy.ts';

const candidate = {
  crossCurrencyDebtTransfer: true,
  date: '2025-12-09',
  reference: 'FX-BCH-STATEMENT-2025-12-09',
  statementFileId: 'statement123',
  evidence: 'Both rows in the same statement identify the same card, date and exact debt transfer.',
  clp: { account: 'clp-account', amount: -6839100, category: 'out', sourceId: 'bank:bch:fx:20251209:clp' },
  usd: { account: 'usd-account', amount: 7199, category: 'in', sourceId: 'bank:bch:fx:20251209:usd' },
};

type Currency = 'clp' | 'usd';
type Snapshot = CrossCurrencyDebtSnapshot;
type Ledger = {
  crossCurrencyDebtTransfers?: Record<string, {
    status: string;
    candidate?: typeof candidate;
    backups?: { CLP: string; USD: string };
    ids?: { clp: string; usd: string };
    verifiedAt?: string;
  }>;
};
type MockApi = {
  currency: Currency;
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  addTransactions(account: string, rows: Array<Record<string, unknown>>, options: { runTransfers: false; learnCategories: false }): Promise<void>;
};

function initialSnapshot(currency: Currency): Snapshot {
  return {
    accounts: [{ id: `${currency}-account`, closed: false, offbudget: false }],
    balances: { [`${currency}-account`]: 0 },
    categories: [currency === 'clp'
      ? { id: 'out', name: 'Salida CLP', is_income: false, hidden: false }
      : { id: 'in', name: 'Transferencias entre monedas / Entrada USD', is_income: true, hidden: false }],
    transactions: [], payees: [], rules: [], schedules: [],
  };
}

function harness() {
  const live: Record<Currency, Snapshot> = { clp: initialSnapshot('clp'), usd: initialSnapshot('usd') };
  const events: string[] = [];
  let ledger: Ledger = {};
  let nextId = 0;
  const dependencies = {
    budgets: { CLP: { syncId: 'clp-sync' }, USD: { syncId: 'usd-sync' } },
    async connect(syncId: string): Promise<{ api: MockApi }> {
      const currency: Currency = syncId === 'clp-sync' ? 'clp' : 'usd';
      events.push(`connect:${currency}`);
      return { api: {
        currency,
        async shutdown() { events.push(`shutdown:${currency}`); },
        async sync() { events.push(`sync:${currency}`); },
        async addTransactions(account, rows, options) {
          assert.deepEqual(options, { runTransfers: false, learnCategories: false });
          events.push(`write:${currency}`);
          const row = rows[0];
          const id = `${currency}-transaction-${++nextId}`;
          live[currency].transactions.push({ ...row, id, account, transfer_id: null, is_parent: false, is_child: false } as unknown as CrossCurrencyDebtTransaction);
          live[currency].balances[account] += Number(row.amount);
        },
      } };
    },
    async snapshot(api: MockApi): Promise<Snapshot> {
      events.push(`snapshot:${api.currency}`);
      return structuredClone(live[api.currency]);
    },
    async backup(_api: MockApi, currency: string): Promise<string> {
      events.push(`backup:${currency}`);
      return `/backup/${currency}`;
    },
    async json(path: string): Promise<void> { events.push(path.endsWith('/after.json') ? 'after' : `before:${path.includes('clp') ? 'clp' : 'usd'}`); },
    async readState(): Promise<Ledger> { events.push('read-state'); return structuredClone(ledger); },
    async requireRun(): Promise<Ledger> { events.push('require-run'); return structuredClone(ledger); },
    async save(value: Ledger): Promise<void> {
      ledger = structuredClone(value);
      const audit = ledger.crossCurrencyDebtTransfers?.[candidate.reference];
      events.push(`audit:${audit?.status ?? 'none'}`);
    },
  };
  return { dependencies, events, live, get ledger() { return ledger; }, set ledger(value: Ledger) { ledger = value; } };
}

test('malformed null CLP leg preserves the exact public assertion diagnostic without mutating input', () => {
  const candidate = {
    crossCurrencyDebtTransfer: true,
    date: '2026-11-06',
    reference: 'FX-BCH-STATEMENT-2026-11-06',
    statementFileId: 'statement_123',
    evidence: 'Synthetic cross-currency statement evidence for exact diagnostic comparison',
    clp: null,
    usd: {},
  };
  const before = structuredClone(candidate);
  const snapshot: CrossCurrencyDebtSnapshot = {
    accounts: [], categories: [], transactions: [], balances: {}, payees: [], rules: [], schedules: [],
  };
  const snapshots = { clp: snapshot, usd: snapshot };
  let caught: unknown;
  try {
    classifyCrossCurrencyDebt(candidate, snapshots, {});
  } catch (error) {
    caught = error;
  }
  assert(caught instanceof Error);
  assert.equal('code' in caught ? caught.code : undefined, 'ERR_ASSERTION');
  assert.equal(caught.message, `The expression evaluated to a falsy value:\n\n  assert(leg&&typeof leg==='object')\n`);
  assert.deepEqual(candidate, before);
});

const malformedCandidate = {
  crossCurrencyDebtTransfer: true,
  date: '2025-12-09',
  reference: 'FX-BCH-STATEMENT-2025-12-09',
  statementFileId: 'statement123',
  evidence: 'Both rows in the same statement identify the same card, date and exact debt transfer.',
  clp: { account: 'clp', amount: -100000, category: 'out', sourceId: 'bank:bch:fx:clp' },
  usd: { account: 'usd', amount: 101, category: 'in', sourceId: 'bank:bch:fx:usd' },
};

function policySnapshot(currency: Currency): CrossCurrencyDebtSnapshot {
  return {
    accounts: [{ id: currency }],
    balances: { [currency]: 0 },
    categories: [currency === 'clp'
      ? { id: 'out', name: 'Salida CLP', is_income: false }
      : { id: 'in', name: 'Transferencias entre monedas / Entrada USD', is_income: true }],
    transactions: [], payees: [], rules: [], schedules: [],
  };
}

function assertMalformedTransactionsDiagnostic(currency: Currency): void {
  const beforeCandidate = structuredClone(malformedCandidate);
  const snapshots: Record<Currency, CrossCurrencyDebtSnapshot> = {
    clp: policySnapshot('clp'),
    usd: policySnapshot('usd'),
  };
  const malformed = { ...snapshots[currency], transactions: {} };
  snapshots[currency] = malformed as unknown as CrossCurrencyDebtSnapshot;
  const beforeSnapshots = structuredClone(snapshots);
  const ledger = {};
  let caught: unknown;
  try {
    classifyCrossCurrencyDebt(malformedCandidate, snapshots, ledger);
  } catch (error) {
    caught = error;
  }
  assert(caught instanceof TypeError);
  assert.equal(caught.message, 'ts.some is not a function');
  assert.deepEqual(malformedCandidate, beforeCandidate);
  assert.deepEqual(snapshots, beforeSnapshots);
  assert.deepEqual(ledger, {});
}

test('malformed CLP snapshot preserves the legacy transaction-container TypeError', () => {
  assertMalformedTransactionsDiagnostic('clp');
});

test('malformed USD snapshot preserves the legacy transaction-container TypeError', () => {
  assertMalformedTransactionsDiagnostic('usd');
});

test('commit permits extra metadata added after the original snapshot', async () => {
  const live: Record<Currency, Snapshot> = { clp: policySnapshot('clp'), usd: policySnapshot('usd') };
  const events: string[] = [];
  let ledger: Ledger = {};
  let nextId = 0;
  const dependencies = {
    budgets: { CLP: { syncId: 'clp' }, USD: { syncId: 'usd' } },
    async connect(syncId: string): Promise<{ api: MockApi }> {
      const currency: Currency = syncId === 'clp' ? 'clp' : 'usd';
      return { api: {
        currency,
        async shutdown() {},
        async sync() {},
        async addTransactions(account, rows, options) {
          assert.equal(ledger.crossCurrencyDebtTransfers?.[malformedCandidate.reference]?.status, 'pending');
          assert.deepEqual(options, { runTransfers: false, learnCategories: false });
          events.push(`write:${currency}`);
          const id = `new-${currency}-${++nextId}`;
          live[currency].transactions.push({ ...rows[0], id, account, transfer_id: null, is_parent: false, is_child: false } as unknown as CrossCurrencyDebtTransaction);
          live[currency].balances[currency] += Number(rows[0].amount);
          live[currency].extraAfterOnly = { allowed: true };
        },
      } };
    },
    async snapshot(api: MockApi): Promise<Snapshot> { return structuredClone(live[api.currency]); },
    async backup(_api: MockApi, currency: string): Promise<string> { return `/synthetic/${currency}`; },
    async json(): Promise<void> {},
    async readState(): Promise<Ledger> { return structuredClone(ledger); },
    async requireRun(): Promise<Ledger> { return structuredClone(ledger); },
    async save(value: Ledger): Promise<void> {
      ledger = structuredClone(value);
      events.push(`audit:${ledger.crossCurrencyDebtTransfers?.[malformedCandidate.reference]?.status}`);
    },
  };
  const result = await recordCrossCurrencyDebt(malformedCandidate as CrossCurrencyDebtCandidate, true, dependencies);
  assert.equal(result.verified, true);
  assert.equal(ledger.crossCurrencyDebtTransfers?.[malformedCandidate.reference]?.status, 'complete');
  assert(events.indexOf('audit:pending') < events.indexOf('write:clp'));
  assert.deepEqual(events.filter(event => event.startsWith('write:')), ['write:clp', 'write:usd']);
  assert.deepEqual(live.clp.extraAfterOnly, { allowed: true });
  assert.deepEqual(live.usd.extraAfterOnly, { allowed: true });
});

test('preview reads and snapshots both budgets without backup, ledger writes, or Actual mutations', async () => {
  const h = harness();
  const before = structuredClone(h.live);
  const result = await recordCrossCurrencyDebt(candidate, false, h.dependencies);
  assert.deepEqual(result, { action: 'create', reference: candidate.reference, clp: -6839100, usd: 7199, candidate });
  assert.deepEqual(h.live, before);
  assert.equal(h.ledger.crossCurrencyDebtTransfers, undefined);
  assert(!h.events.some(event => event.startsWith('backup:') || event.startsWith('write:') || event.startsWith('sync:') || event.startsWith('audit:')));
  assert.deepEqual(h.events.filter(event => event.startsWith('connect:')), ['connect:clp', 'connect:usd']);
});

test('commit backs up both budgets, persists pending before writes, reconnects to verify, completes, and retry does not rewrite', async () => {
  const h = harness();
  const result = await recordCrossCurrencyDebt(candidate, true, h.dependencies);
  assert.deepEqual(result, {
    action: 'create', reference: candidate.reference, clp: -6839100, usd: 7199,
    ids: { clp: 'clp-transaction-1', usd: 'usd-transaction-2' },
    backups: { clp: '/backup/CLP', usd: '/backup/USD' }, verified: true,
  });
  const pending = h.events.indexOf('audit:pending');
  const firstWrite = h.events.indexOf('write:clp');
  const secondWrite = h.events.indexOf('write:usd');
  const reconnect = h.events.indexOf('connect:clp', h.events.indexOf('write:usd') + 1);
  const completion = h.events.lastIndexOf('audit:complete');
  assert(h.events.indexOf('backup:CLP') < pending);
  assert(h.events.indexOf('backup:USD') < pending);
  assert(pending < firstWrite && firstWrite < secondWrite && secondWrite < reconnect && reconnect < completion);
  assert.equal(h.ledger.crossCurrencyDebtTransfers?.[candidate.reference]?.status, 'complete');
  const writesBeforeRetry = h.events.filter(event => event.startsWith('write:')).length;
  const retry = await recordCrossCurrencyDebt(candidate, true, h.dependencies);
  assert.equal(retry.action, 'existing');
  assert.equal(retry.verified, true);
  assert.equal(h.events.filter(event => event.startsWith('write:')).length, writesBeforeRetry);
  assert.equal(h.events.filter(event => event.startsWith('backup:')).length, 2);
});

test('pending audit refuses before any budget connection or API call', async () => {
  const h = harness();
  h.ledger = { crossCurrencyDebtTransfers: { [candidate.reference]: { status: 'pending' } } };
  await assert.rejects(recordCrossCurrencyDebt(candidate, true, h.dependencies), {
    message: 'Pending cross-currency transfer requires investigation',
  });
  assert.deepEqual(h.events, ['require-run']);
  assert.deepEqual(h.live, { clp: initialSnapshot('clp'), usd: initialSnapshot('usd') });
  assert.equal(h.ledger.crossCurrencyDebtTransfers?.[candidate.reference]?.status, 'pending');
});
