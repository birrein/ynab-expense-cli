import test from 'node:test';
import assert from 'node:assert/strict';
import { recordInvestmentFx, type InvestmentFxPorts, type InvestmentFxApi } from './investment-fx-operations.ts';
import { notes, type InvestmentFxCandidate, type InvestmentFxCurrency, type InvestmentFxLedger,
  type InvestmentFxSnapshot, type InvestmentFxSnapshots } from '../domain/investment-fx-policy.ts';

const p: InvestmentFxCandidate = {
  investmentFxConversion: true, date: '2026-07-08', reference: 'FX-INVESTMENT-2026-07-08-SYNTHETIC',
  statementFileIds: ['synthetic_statement_clp', 'synthetic_statement_usd'],
  gmailMessageIds: ['abcdef0123456789'], evidence: 'Documented synthetic conversion with exact amounts and two independent statements.',
  reportingEvidence: 'Reporting independently excludes both transfer categories from economic income and expenses.',
  clp: { account: 'clp', amount: 123456, category: 'in', sourceId: 'bank:synthetic:clp' },
  usd: { account: 'usd', amount: -123, category: 'out', sourceId: 'bank:synthetic:usd' },
};
const currencies = ['clp', 'usd'] as const;
function fixture(fail?: InvestmentFxCurrency) {
  const snapshot = (c: InvestmentFxCurrency): InvestmentFxSnapshot => ({
    accounts: [{ id: c, closed: false, offbudget: false }], balances: { [c]: 1000000 },
    categories: [{ id: p[c].category, hidden: false, is_income: c === 'clp',
      name: c === 'clp' ? 'Transferencias entre monedas / Entrada CLP' : 'Transferencias entre monedas / Salida USD' }],
    transactions: [{ id: `prior-${c}`, account: c, date: '2025-01-01', amount: 1000000 }],
    payees: [{ id: 'preserved' }], rules: [], schedules: [],
  });
  const snapshots: InvestmentFxSnapshots = { clp: snapshot('clp'), usd: snapshot('usd') };
  const before = structuredClone(snapshots), ledger: InvestmentFxLedger = { records: { prior: { transactionId: 'prior' } } };
  const saved: InvestmentFxLedger[] = [], events: string[] = [], writes: unknown[] = [], artifacts: unknown[] = [];
  const connections = new WeakMap<InvestmentFxApi, InvestmentFxCurrency>();
  const d: InvestmentFxPorts = {
    budgets: { CLP: { syncId: 'clp' }, USD: { syncId: 'usd' } },
    readState: async () => { events.push('read'); return ledger; },
    requireRun: async () => { events.push('lease'); return ledger; },
    connect: async id => {
      const c = id as InvestmentFxCurrency;
      events.push(`connect:${c}`);
      const api: InvestmentFxApi = {
        addTransactions: async (account, txs, options) => {
          events.push(`add:${c}`); writes.push(structuredClone({ account, txs, options }));
          if (fail === c) throw Error('synthetic second-leg failure');
          snapshots[c].transactions.push({ id: `new-${c}`, ...txs[0], account });
          snapshots[c].balances[account] += txs[0].amount;
        },
        sync: async () => { events.push(`sync:${c}`); },
        shutdown: async () => { events.push(`shutdown:${c}`); },
      };
      connections.set(api, c); return { api };
    },
    snapshot: async api => { const c = connections.get(api)!; events.push(`snapshot:${c}`); return structuredClone(snapshots[c]); },
    backup: async (_api, currency, snapshot) => {
      const c = currency.toLowerCase() as InvestmentFxCurrency;
      events.push(`backup:${c}`); assert.deepEqual(snapshot, before[c]); return `/synthetic/${c}`;
    },
    json: async (file, value) => { artifacts.push(structuredClone({ file, value })); },
    save: async value => { events.push(`save:${value.investmentFxConversions?.[p.reference].status}`); saved.push(structuredClone(value)); },
  };
  return { d, snapshots, before, ledger, saved, events, writes, artifacts };
}
const session = (c: string, ...steps: string[]) => [`connect:${c}`, ...steps.map(s => `${s}:${c}`), `shutdown:${c}`];

test('plan is read-only and snapshots CLP before USD', async () => {
  const f = fixture(), original = structuredClone(f.ledger);
  assert.deepEqual(await recordInvestmentFx(p, false, f.d), { action: 'create', reference: p.reference,
    clp: p.clp.amount, usd: p.usd.amount, candidate: p, note: 'Separate budget entries; verify report filters independently.' });
  assert.deepEqual(f.events, ['read', ...session('clp', 'snapshot'), ...session('usd', 'snapshot')]);
  assert.deepEqual(f.snapshots, f.before); assert.deepEqual(f.ledger, original);
  assert.deepEqual([f.saved, f.writes, f.artifacts], [[], [], []]);
});

test('apply backs up both budgets, writes CLP then USD, verifies and records exact Gmail ownership; replay is read-only', async () => {
  const f = fixture(), result = await recordInvestmentFx(p, true, f.d);
  assert.deepEqual(result, { action: 'create', reference: p.reference, clp: p.clp.amount, usd: p.usd.amount,
    ids: { clp: 'new-clp', usd: 'new-usd' }, backups: { clp: '/synthetic/clp', usd: '/synthetic/usd' }, verified: true });
  assert.deepEqual(f.events, ['lease', ...currencies.flatMap(c => session(c, 'snapshot')),
    ...currencies.flatMap(c => session(c, 'snapshot', 'backup')),
    ...currencies.flatMap(c => session(c, 'snapshot')), 'lease', 'save:pending',
    ...currencies.flatMap(c => [`connect:${c}`, `snapshot:${c}`, 'lease', `add:${c}`, `sync:${c}`, `shutdown:${c}`]),
    ...currencies.flatMap(c => session(c, 'snapshot')), 'lease', 'save:complete']);
  assert.deepEqual(f.writes, currencies.map(c => ({ account: c, txs: [{ date: p.date, amount: p[c].amount,
    category: p[c].category, payee: null, imported_id: p[c].sourceId, notes: notes(p), cleared: false }],
    options: { runTransfers: false, learnCategories: false } })));
  assert.deepEqual(f.artifacts, [...currencies.map(c => ({ file: `/synthetic/${c}/investment-fx.json`, value: { candidate: p } })),
    ...currencies.map(c => ({ file: `/synthetic/${c}/after.json`, value: f.snapshots[c] }))]);
  assert.equal(f.saved.length, 2); assert.equal(f.saved[0].investmentFxConversions![p.reference].status, 'pending');
  assert.deepEqual(f.saved[0].records, { prior: { transactionId: 'prior' } });
  const audit = f.ledger.investmentFxConversions![p.reference];
  assert.equal(audit.status, 'complete'); assert.match(audit.verifiedAt!, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(f.ledger.records![p.gmailMessageIds[0]], { transactionId: 'new-clp', currency: 'CLP',
    account: 'clp', date: p.date, amount: p.clp.amount, category: 'in', sourceIds: p.gmailMessageIds, status: 'registered',
    reason: 'Conversión propia documentada; no es ingreso económico.', verifiedAt: audit.verifiedAt,
    backup: '/synthetic/clp', investmentFxReference: p.reference });
  const after = structuredClone({ snapshots: f.snapshots, ledger: f.ledger, writes: f.writes, saved: f.saved, artifacts: f.artifacts });
  f.events.length = 0;
  assert.deepEqual(await recordInvestmentFx(p, true, f.d), { action: 'existing', ids: audit.ids, verified: true, backups: audit.backups });
  assert.deepEqual(f.events, ['lease', ...currencies.flatMap(c => session(c, 'snapshot'))]);
  assert.deepEqual({ snapshots: f.snapshots, ledger: f.ledger, writes: f.writes, saved: f.saved, artifacts: f.artifacts }, after);
});

test('second-leg failure retains pending audit and first leg, and retry refuses before connection', async () => {
  const f = fixture('usd');
  await assert.rejects(recordInvestmentFx(p, true, f.d), { message: 'synthetic second-leg failure' });
  assert.equal(f.saved.length, 1); assert.equal(f.ledger.investmentFxConversions![p.reference].status, 'pending');
  assert.deepEqual(f.ledger.records, { prior: { transactionId: 'prior' } });
  assert.equal(f.snapshots.clp.transactions.length, 2); assert.equal(f.snapshots.clp.balances.clp, 1123456);
  assert.deepEqual(f.snapshots.usd, f.before.usd); assert.equal(f.artifacts.length, 2);
  const stopped = structuredClone({ snapshots: f.snapshots, ledger: f.ledger, writes: f.writes, saved: f.saved, artifacts: f.artifacts });
  for (const commit of [false, true]) {
    f.events.length = 0;
    await assert.rejects(recordInvestmentFx(p, commit, f.d), { message: 'Pending investment conversion requires investigation' });
    assert.deepEqual(f.events, [commit ? 'lease' : 'read']);
    assert.deepEqual({ snapshots: f.snapshots, ledger: f.ledger, writes: f.writes, saved: f.saved, artifacts: f.artifacts }, stopped);
  }
});
