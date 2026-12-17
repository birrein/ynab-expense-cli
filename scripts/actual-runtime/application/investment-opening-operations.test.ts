import test from 'node:test';
import assert from 'node:assert/strict';
import { investmentOpening, classifyInvestmentOpening } from './investment-opening-operations.ts';
import type { OpeningCandidate, OpeningSnapshot, OpeningLedger } from '../domain/investment-opening-policy.ts';
const candidate: OpeningCandidate = {
  statementInvestmentOpening: true, currency: 'CLP', name: 'Investment checkpoint',
  date: '2026-07-08', amount: 25667700, sourceId: 'checkpoint:investment:20260708:clp',
  statementFileId: 'statement123456', evidence: 'Statement checkpoint',
};
const base = (): OpeningSnapshot => ({
  accounts: [{ id: 'old', name: 'Bank', closed: false, offbudget: false }],
  payees: [{ id: 'start', name: 'Starting Balance' }, { id: 'oldpayee', name: 'Bank', transfer_acct: 'old' }],
  categories: [{ id: 'openingcat', name: 'Starting Balances', is_income: true, hidden: false }],
  transactions: [], balances: { old: 0 }, rules: [], schedules: [],
});
import type { OpeningApi, OpeningPorts } from './investment-opening-operations.ts';
function harness() {
  const snapshot = base(), events: string[] = [], files: Record<string, unknown> = {};
  let ledger: OpeningLedger = {}, creates = 0;
  const api: OpeningApi = {
    async sync() { events.push('sync'); }, async shutdown() { events.push('shutdown'); },
    async createAccount(a, amount) {
      events.push('create'); creates++;
      assert.equal(ledger.investmentOpenings?.[candidate.sourceId].status, 'pending');
      assert.deepEqual(a, { name: candidate.name, offbudget: false, closed: false });
      assert.equal(amount, candidate.amount);
      snapshot.accounts.push({ id: 'new', ...a });
      snapshot.payees.push({ id: 'newpayee', name: a.name, transfer_acct: 'new' });
      snapshot.transactions.push({ id: 'opening', account: 'new', date: '2026-11-07', amount,
        payee: 'start', category: 'openingcat', notes: null, starting_balance_flag: true,
        is_parent: false, is_child: false, transfer_id: null, cleared: true });
      snapshot.balances.new = amount; return 'new';
    },
    async updateTransaction(id, patch) {
      events.push('patch'); const classified = classifyInvestmentOpening(candidate, base(), {});
      assert.equal(classified.action, 'create');
      if (classified.action !== 'create') throw new Error('Expected create classification');
      assert.deepEqual(patch, { date: candidate.date, notes: classified.notes });
      Object.assign(snapshot.transactions.find(t => t.id === id)!, patch);
    },
  };
  const d: OpeningPorts = {
    async connect() { events.push('connect'); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(snapshot); },
    async readState() { events.push('read'); return structuredClone(ledger); },
    async requireRun() { events.push('require'); return structuredClone(ledger); },
    async save(value) { ledger = structuredClone(value); events.push('save:' + ledger.investmentOpenings?.[candidate.sourceId].status); },
    async backup() { events.push('backup'); return '/backup'; },
    async json(path, value) { events.push(path); files[path] = structuredClone(value); },
  };
  return { d, api, snapshot, events, files, get: () => ({ ledger, creates }) };
}
test('native plan is read-only; native create patches, reconnects, audits and retries read-only', async () => {
  const h = harness(), before = structuredClone(h.snapshot);
  const plan = await investmentOpening(candidate, false, h.d);
  assert.equal(plan.action, 'create'); assert.equal(plan.checkpointOnly, true);
  assert.equal(plan.reporting, 'Starting Balances is an income category; exclude it from earned-income reports before applying.');
  assert.deepEqual(h.snapshot, before); assert.deepEqual(h.get(), { ledger: {}, creates: 0 }); assert.deepEqual(h.files, {});
  h.events.length = 0;
  assert.deepEqual(await investmentOpening(candidate, true, h.d), { action: 'create', id: 'new', openingId: 'opening', verified: true, backup: '/backup' });
  assert.deepEqual(h.events, ['require','connect','snapshot','backup','/backup/investment-opening.json','sync','snapshot','require','save:pending','create','snapshot','patch','snapshot','sync','shutdown','connect','snapshot','/backup/after.json','require','save:complete','shutdown']);
  assert.deepEqual(h.files['/backup/investment-opening.json'], { candidate });
  assert.deepEqual(h.files['/backup/after.json'], h.snapshot);
  assert.equal(h.get().ledger.investmentOpenings?.[candidate.sourceId].status, 'complete');
  assert.ok(h.get().ledger.investmentOpenings?.[candidate.sourceId].verifiedAt);
  const saved = structuredClone(h.get()); h.events.length = 0;
  assert.deepEqual(await investmentOpening(candidate, true, h.d), { action: 'existing', id: 'new', openingId: 'opening', verified: true, backup: '/backup' });
  assert.deepEqual(h.events, ['require','connect','snapshot','shutdown']); assert.deepEqual(h.get(), saved);
});
test('native interrupted patch stays pending and blocks a second creation', async () => {
  const h = harness(); h.api.updateTransaction = async () => { throw new Error('interrupted'); };
  await assert.rejects(investmentOpening(candidate, true, h.d), { message: 'interrupted' });
  const saved = structuredClone(h.get());
  assert.equal(saved.ledger.investmentOpenings?.[candidate.sourceId].status, 'pending');
  await assert.rejects(investmentOpening(candidate, true, h.d), { message: "Pending investment opening requires investigation\n+ actual - expected\n\n+ 'pending'\n- 'complete'\n" });
  assert.deepEqual(h.get(), saved); assert.equal(h.get().creates, 1); assert.equal(h.events.at(-1), 'shutdown');
});
test('native opening keeps the exact 50-attempt, 100ms update polling bound', async () => {
  const h = harness(), original = globalThis.setTimeout; let waits = 0, snapshots = 0;
  h.api.updateTransaction = async () => {};
  h.d.snapshot = async () => { snapshots++; return structuredClone(h.snapshot); };
  globalThis.setTimeout = ((callback: TimerHandler, delay?: number) => {
    assert.equal(delay, 100); waits++;
    if (typeof callback === 'function') callback();
    return 0 as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;
  try {
    await assert.rejects(investmentOpening(candidate, true, h.d), { message: 'Opening update incomplete; inspect pending audit' });
  } finally { globalThis.setTimeout = original; }
  assert.equal(waits, 50); assert.equal(snapshots, 53);
  assert.equal(h.get().ledger.investmentOpenings?.[candidate.sourceId].status, 'pending');
  assert.equal(h.get().creates, 1);
});
test('native pre-write drift leaves audit and create counters unchanged', async () => {
  const h = harness(); h.d.backup = async () => { h.snapshot.accounts[0].name = 'Changed'; return '/backup'; };
  await assert.rejects(investmentOpening(candidate, true, h.d), /Budget changed before opening/);
  assert.deepEqual(h.get(), { ledger: {}, creates: 0 }); assert.equal(h.events.at(-1), 'shutdown');
});
test('native independent readback rejects cleared/graph/balance drift and leaves pending', async () => {
  for (const mutate of [
    (h: ReturnType<typeof harness>) => { h.snapshot.transactions[0].cleared = false; },
    (h: ReturnType<typeof harness>) => { h.snapshot.accounts[0].name = 'Changed'; },
    (h: ReturnType<typeof harness>) => { h.snapshot.balances.old++; },
  ]) {
    const h = harness(); let connects = 0;
    h.d.connect = async () => { if (++connects === 2) mutate(h); return { api: h.api }; };
    await assert.rejects(investmentOpening(candidate, true, h.d));
    assert.equal(h.get().ledger.investmentOpenings?.[candidate.sourceId].status, 'pending');
    assert.equal(h.get().creates, 1); assert.equal(h.files['/backup/after.json'], undefined);
  }
});
