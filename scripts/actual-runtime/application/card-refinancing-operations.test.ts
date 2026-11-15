import test from 'node:test';
import assert from 'node:assert/strict';
import { createRefinancing } from '../adapters/card-refinancing-adapter.ts';
import type { RefinancingCandidate } from '../domain/card-refinancing-policy.ts';
import type { RefinancingApplicationSnapshot } from './card-refinancing-operations.ts';

const candidate: RefinancingCandidate = {
  cardRefinancing: true, currency: 'CLP', cardAccount: 'card', debtAccountName: 'Debt test',
  openingDate: '2026-01-03', principal: 10_000_000, rateBps: 100,
  interestCategory: 'fees', payeeId: 'bank', contractSourceId: 'abcd1234', sourceKey: 'bank:test:refinance',
  evidence: 'Contract and separate monthly statements; inferred allocation.',
  installments: [
    { number: 1, total: 2, date: '2026-01-19', amount: 1_100_000, principal: 1_000_000,
      interest: 100_000, balance: 9_000_000, days: 30, statementId: 'statement1',
      cutoff: { used: 9_500_000, billed: 500_000, unbilledAdjustment: 0 } },
    { number: 2, total: 2, date: '2026-02-19', amount: 1_100_000, principal: 1_010_000,
      interest: 90_000, balance: 7_990_000, days: 30, statementId: 'statement2',
      cutoff: { used: 8_590_000, billed: 500_000, unbilledAdjustment: 100_000,
        adjustmentStatementId: 'next-statement', adjustmentEvidence: 'One unbilled purchase on the cutoff date.' } },
  ],
};
type Row = Record<string, unknown> & { id: string; account: string; amount?: number; date?: string; payee?: string; transfer_id?: string | null; imported_id?: unknown; notes?: string; category?: string | null; is_parent?: boolean; is_child?: boolean; subtransactions?: Row[] };
const copy = structuredClone;
const initial = (): RefinancingApplicationSnapshot => ({
  accounts: [{ id: 'card', name: 'Card', offbudget: false, closed: false }],
  categories: [{ id: 'fees', name: 'Interest & Fees', is_income: false, hidden: false }],
  payees: [{ id: 'to-card', transfer_acct: 'card', name: 'Card' }, { id: 'bank', transfer_acct: null, name: 'Bank' }],
  transactions: [], schedules: [], rules: [], balances: { card: -10_000_000 },
});
function harness() {
  let live = initial(); let ledger: Record<string, unknown> = {}; let next = 0;
  const events: string[] = [];
  const dependencies = {
    budgets: { CLP: { syncId: 'clp-sync' } },
    async connect(syncId: string) {
      events.push(`connect:${syncId}`);
      const api = {
        async shutdown() { events.push('shutdown'); },
        async sync() { events.push('sync'); },
        async createAccount(input: { name: string; offbudget: false; closed: false }) {
          events.push('create-account');
          const id = 'debt'; live.accounts.push({ id, ...input });
          live.payees.push({ id: 'to-debt', transfer_acct: id });
          live.balances[id] = 0;
          return id;
        },
        async getPayees() { events.push('get-payees'); return copy(live.payees); },
        async addTransactions(account: string, rows: Array<Record<string, unknown>>) {
          const row = rows[0];
          if (row.is_parent === true) {
            events.push(`write-installment:${String(row.imported_id)}`);
            const parentId = `tx-${++next}`, principalId = `tx-${++next}`, interestId = `tx-${++next}`, pairId = `tx-${++next}`;
            const children = row.subtransactions as Array<Record<string, unknown>>;
            const principal = children[0], interest = children[1];
            const principalAmount = Number(principal.amount);
            const childRows: Row[] = [
              { ...principal, id: principalId, account, transfer_id: pairId, is_child: true },
              { ...interest, id: interestId, account, transfer_id: null, is_child: true },
            ];
            const parent: Row = { ...row, id: parentId, account, transfer_id: null, is_parent: true, is_child: false, subtransactions: childRows };
            live.transactions.push(parent, { id: pairId, account: 'debt', date: row.date as string, amount: -principalAmount,
              payee: 'to-card', transfer_id: principalId, is_child: false, is_parent: false });
            live.balances[account] = Number(live.balances[account]) + Number(row.amount);
            live.balances.debt = Number(live.balances.debt) - principalAmount;
          } else {
            events.push('write-opening');
            const id = `tx-${++next}`, pairId = `tx-${++next}`;
            live.transactions.push({ ...row, id, account, transfer_id: pairId, is_parent: false, is_child: false } as Row,
              { id: pairId, account: 'card', date: row.date as string, amount: -Number(row.amount), payee: 'to-debt',
                transfer_id: id, is_parent: false, is_child: false });
            live.balances[account] = Number(live.balances[account]) + Number(row.amount);
            live.balances.card = Number(live.balances.card) - Number(row.amount);
          }
        },
      };
      return { api };
    },
    async snapshot() { events.push('snapshot'); return copy(live); },
    async backup() { events.push('backup'); return '/backup/refinancing'; },
    async json(path: string) { events.push(path.endsWith('/after.json') ? 'after-json' : 'before-json'); },
    async readState() { events.push('read-state'); return copy(ledger); },
    async requireRun() { events.push('require-run'); return copy(ledger); },
    async save(value: Record<string, unknown>) { ledger = copy(value); const record = (ledger.cardRefinancings as Record<string, { status: string; stage?: string }>)[candidate.sourceKey]; events.push(`audit:${record.status}:${record.stage ?? ''}`); },
    today() { return '2026-03-01'; },
  };
  return { dependencies, events, get live() { return live; }, get ledger() { return ledger; } };
}

test('preview reads and verifies without backups, writes, or audit changes', async () => {
  const h = harness(), before = copy(h.live);
  const result = await createRefinancing(candidate, false, h.dependencies);
  assert.equal(result.action, 'create');
  assert.equal(result.candidate, candidate);
  assert.deepEqual(h.live, before);
  assert.equal(h.ledger.cardRefinancings, undefined);
  assert(!h.events.some(event => event === 'backup' || event.startsWith('write-') || event.startsWith('audit:') || event === 'sync'));
  assert.deepEqual(h.events.filter(event => event.startsWith('connect:')), ['connect:clp-sync']);
});

test('commit stages the account, opening, and installments before readback and completion; retry verifies without rewriting', async () => {
  const h = harness();
  const result = await createRefinancing(candidate, true, h.dependencies);
  assert.equal(result.action, 'create');
  assert.equal(result.verified, true);
  const audit = (h.ledger.cardRefinancings as Record<string, { status: string; stage: string; entries: { openingId: string; openingCounterpartId: string; installments: unknown[] } }>)[candidate.sourceKey];
  assert.equal(audit.status, 'complete');
  assert.equal(audit.stage, 'verified');
  assert.equal(typeof audit.entries.openingId, 'string');
  assert.equal(typeof audit.entries.openingCounterpartId, 'string');
  assert.equal(audit.entries.installments.length, 2);
  assert.deepEqual(h.events.filter(event => event.startsWith('audit:')), [
    'audit:pending:before-account', 'audit:pending:before-opening',
    'audit:pending:before-installment-1', 'audit:pending:before-installment-2', 'audit:complete:verified',
  ]);
  assert(h.events.indexOf('backup') < h.events.indexOf('audit:pending:before-account'));
  assert(h.events.indexOf('audit:pending:before-account') < h.events.indexOf('create-account'));
  assert(h.events.indexOf('write-opening') < h.events.indexOf('write-installment:bank:test:refinance:installment:01'));
  assert(h.events.indexOf('write-installment:bank:test:refinance:installment:01') < h.events.indexOf('write-installment:bank:test:refinance:installment:02'));
  assert(h.events.indexOf('write-installment:bank:test:refinance:installment:02') < h.events.lastIndexOf('connect:clp-sync'));
  assert(h.events.lastIndexOf('snapshot') < h.events.indexOf('after-json'));
  const writes = h.events.filter(event => event.startsWith('write-')).length;
  const backups = h.events.filter(event => event === 'backup').length;
  const retry = await createRefinancing(candidate, true, h.dependencies);
  assert.equal(retry.action, 'existing');
  assert.equal(retry.verified, true);
  assert.equal(h.events.filter(event => event.startsWith('write-')).length, writes);
  assert.equal(h.events.filter(event => event === 'backup').length, backups);
});

test('future installments are rejected before backup or pending audit creation', async () => {
  const h = harness();
  await assert.rejects(createRefinancing(candidate, true, { ...h.dependencies, today: () => '2026-01-10' }), /future installments/i);
  assert.equal(h.events.includes('backup'), false);
  assert.equal(h.events.some(event => event.startsWith('audit:')), false);
  assert.equal(h.ledger.cardRefinancings, undefined);
  assert.deepEqual(h.events.filter(event => event.startsWith('write-')), []);
});

test('an interrupted write leaves a pending stage and a retry requires investigation', async () => {
  const h = harness();
  const originalConnect = h.dependencies.connect;
  h.dependencies.connect = async syncId => {
    const connected = await originalConnect(syncId);
    const add = connected.api.addTransactions;
    connected.api.addTransactions = async (...args) => { await add(...args); throw new Error('simulated interruption'); };
    return connected;
  };
  await assert.rejects(createRefinancing(candidate, true, h.dependencies), /simulated interruption/);
  const pending = (h.ledger.cardRefinancings as Record<string, { status: string; stage: string }>)[candidate.sourceKey];
  assert.equal(pending.status, 'pending');
  assert.equal(pending.stage, 'before-opening');
  const retry = await createRefinancing(candidate, true, h.dependencies);
  assert.equal(retry.action, 'review');
  assert.equal(h.events.filter(event => event.startsWith('write-')).length, 1);
});

test('budget access keeps its receiver and dynamic reads, with no fallback for missing or unsupported budgets', async () => {
  const h = harness(), trace: string[] = [];
  let budgetReads = 0;
  Object.defineProperty(h.dependencies, 'budgets', {
    configurable: true,
    get: function (this: typeof h.dependencies) {
      assert.equal(this, h.dependencies);
      trace.push('budgets');
      budgetReads++;
      return { CLP: { syncId: budgetReads === 1 ? 'guard-only' : 'late-sync' } };
    },
  });
  const readState = h.dependencies.readState;
  h.dependencies.readState = async function (this: typeof h.dependencies) {
    assert.equal(this, h.dependencies);
    trace.push('readState');
    return readState.call(this);
  };
  const connect = h.dependencies.connect;
  h.dependencies.connect = async function (this: typeof h.dependencies, syncId: string) {
    assert.equal(this, h.dependencies);
    trace.push(`connect:${syncId}`);
    return connect.call(this, syncId);
  };
  assert.equal((await createRefinancing(candidate, false, h.dependencies)).action, 'create');
  assert.deepEqual(trace, ['budgets', 'readState', 'budgets', 'connect:late-sync']);

  const missing = harness();
  Object.defineProperty(missing.dependencies, 'budgets', { configurable: true, value: undefined });
  await assert.rejects(createRefinancing(candidate, false, missing.dependencies), (error: unknown) => {
    assert(error instanceof TypeError);
    assert.equal(error.message, "Cannot read properties of undefined (reading 'CLP')");
    return true;
  });
  assert.deepEqual(missing.events, []);

  const unsupported = harness();
  await assert.rejects(createRefinancing({ ...candidate, currency: 'NO_BUDGET' }, false, unsupported.dependencies), {
    message: 'Unsupported budget',
  });
  assert.deepEqual(unsupported.events, []);
});

test('readback collection checks access each after array before its matching before array', async () => {
  const h = harness(), trace: string[] = [];
  const watched = (property: PropertyKey) => property === 'accounts' || property === 'payees' || property === 'transactions';
  let snapshots = 0, readbackStarted = false;
  const snapshot = h.dependencies.snapshot;
  h.dependencies.snapshot = async function (this: typeof h.dependencies) {
    assert.equal(this, h.dependencies);
    const value = await snapshot.call(this);
    snapshots++;
    if (snapshots === 1) {
      return new Proxy(value, {
        get(target, property, receiver) {
          if (readbackStarted && watched(property)) trace.push(`${String(property)}:before`);
          return Reflect.get(target, property, receiver);
        },
      });
    }
    if (snapshots === 3) {
      readbackStarted = true;
      return new Proxy(value, {
        get(target, property, receiver) {
          const collection = Reflect.get(target, property, receiver);
          if (watched(property) && Array.isArray(collection)) {
            return new Proxy(collection, {
              get(array, member, arrayReceiver) {
                if (member === 'map') trace.push(`${String(property)}:map`);
                return Reflect.get(array, member, arrayReceiver);
              },
            });
          }
          return collection;
        },
      });
    }
    return value;
  };
  assert.equal((await createRefinancing(candidate, true, h.dependencies)).action, 'create');
  assert.equal(snapshots, 3);
  assert.deepEqual(trace.slice(0, 6), [
    'accounts:map', 'accounts:before',
    'payees:map', 'payees:before',
    'transactions:map', 'transactions:before',
  ]);
});

test('a lost second-installment acknowledgement retains the pending stage and retry does not rewrite', async () => {
  const h = harness();
  const connect = h.dependencies.connect;
  h.dependencies.connect = async function (this: typeof h.dependencies, syncId: string) {
    const connected = await connect.call(this, syncId);
    const add = connected.api.addTransactions;
    connected.api.addTransactions = async function (this: typeof connected.api, account: string, rows: Array<Record<string, unknown>>) {
      await add.call(this, account, rows);
      if (typeof rows[0].imported_id === 'string' && rows[0].imported_id.endsWith(':installment:02')) {
        throw new Error('lost second installment acknowledgement');
      }
    };
    return connected;
  };
  await assert.rejects(createRefinancing(candidate, true, h.dependencies), { message: 'lost second installment acknowledgement' });
  const pending = (h.ledger.cardRefinancings as Record<string, { status: string; stage: string }>)[candidate.sourceKey];
  assert.equal(pending.status, 'pending');
  assert.equal(pending.stage, 'before-installment-2');
  assert.equal(h.live.balances.card, -2_200_000);
  assert.equal(h.live.balances.debt, -7_990_000);
  const writes = h.events.filter(event => event.startsWith('write-')).length;
  const backups = h.events.filter(event => event === 'backup').length;
  assert.deepEqual(h.events.filter(event => event.startsWith('write-')), [
    'write-opening', 'write-installment:bank:test:refinance:installment:01',
    'write-installment:bank:test:refinance:installment:02',
  ]);
  assert.equal((await createRefinancing(candidate, true, h.dependencies)).action, 'review');
  assert.equal(h.events.filter(event => event.startsWith('write-')).length, writes);
  assert.equal(h.events.filter(event => event === 'backup').length, backups);
});
