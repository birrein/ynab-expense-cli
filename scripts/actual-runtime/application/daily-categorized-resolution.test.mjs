import assert from 'node:assert/strict';
import test from 'node:test';
import { BUDGETS, classifyCandidate, validateCandidate, validateRefund, validateResolution } from '../domain/daily-policy.ts';
import { createDailyExpenseOperations } from './daily-expense-operations.ts';

const source = 'gmail-original';
const sourceUrl = id => `https://mail.google.com/mail/u/0/#all/${id}`;
const childRows = [
  { amount: -700, category: 'old-category', notes: 'part one' },
  { amount: -300, category: 'new-category', notes: 'part two' },
];
const candidate = overrides => ({
  currency: 'CLP', account: 'account', date: '2026-01-02', amount: -1000,
  sourceId: source, sourceIds: [source], sourceType: 'gmail', payeeName: 'Shop',
  category: null, categoryReason: undefined, splitFromCategory: 'old-category',
  splits: structuredClone(childRows), resolveId: 'parent', notes: 'Purchase', evidence: 'synthetic',
  ...overrides,
});
const unmarked = overrides => {
  const { splitFromCategory, ...rest } = candidate();
  return { ...rest, ...overrides };
};
const parent = overrides => ({
  id: 'parent', account: 'account', date: '2026-01-02', amount: -1000,
  payee: 'payee', payee_name: 'Shop', category: 'old-category', imported_id: `gmail:${source}`,
  cleared: false, reconciled: false, schedule: null, is_parent: false, is_child: false,
  transfer_id: null, notes: `Purchase\n${sourceUrl(source)}`, subtransactions: [],
  ...overrides,
});
const snapshot = tx => ({
  accounts: [{ id: 'account', closed: false, offbudget: false }],
  categories: [{ id: 'old-category', hidden: false }, { id: 'new-category', hidden: false }],
  payees: [{ id: 'payee', name: 'Shop', transfer_acct: null }], rules: [], schedules: [],
  transactions: [tx], balances: { account: 9000 },
});

function harness({ initial = parent(), after = null, ledger = { records: {} }, readLedger = async () => ledger } = {}) {
  const events = [], artifacts = [], payloads = [], state = { before: snapshot(initial), after: after ?? snapshot(initial) };
  let snapshots = 0;
  const api = {
    async shutdown() { events.push('shutdown'); },
    async sync() { events.push('sync'); },
    async updateTransaction(id, changes) {
      events.push('write');
      payloads.push(structuredClone(changes));
      assert.equal(id, 'parent');
      const current = state.after.transactions[0];
      const normalized = current.is_parent === true ? {} : changes.is_parent ? {
        ...changes, id, is_child: false,
        subtransactions: changes.subtransactions.map((child, index) => ({ ...child, id: `child-${index}`, account: current.account, date: current.date, parent_id: id, is_child: true, is_parent: false })),
      } : changes;
      state.after.transactions[0] = { ...current, ...structuredClone(normalized) };
    },
    async createPayee() { throw new Error('unexpected createPayee'); },
    async addTransactions() { throw new Error('unexpected addTransactions'); },
    async getTransactions() { return state.after.transactions; },
  };
  const operations = createDailyExpenseOperations({
    BUDGETS,
    async connect() { events.push('connect'); return { api }; },
    async snapshot() { events.push('snapshot'); return structuredClone(++snapshots === 1 ? state.before : state.after); },
    async backup() { events.push('backup'); return '/synthetic/backup'; },
    async json(path, value) { events.push('json'); artifacts.push([path, structuredClone(value)]); },
    async requireRun() { events.push('lease'); return ledger; },
    async readState() { events.push('readState'); return readLedger(); },
    async save() { events.push('save'); },
    equal(actual, expected, message) { assert.deepEqual(actual, expected, message); },
  });
  return { operations, events, artifacts, payloads, ledger, state };
}

test('categorized split plans against exact source, live payee and all original ledger aliases without a lease', async () => {
  const aliases = { records: { [source]: { transactionId: 'parent', sourceIds: [source, 'secondary'] }, secondary: { transactionId: 'parent', sourceIds: [source, 'secondary'] } } };
  const tx = parent({ notes: `Purchase\n${sourceUrl(source)}\n${sourceUrl('secondary')}` });
  const h = harness({ initial: tx, readLedger: async () => aliases });
  const result = await h.operations.expenseFinancial(candidate({ sourceIds: [source, 'secondary'], splits: childRows }), false);
  assert.equal(result.action, 'existing');
  assert.deepEqual(h.events, ['connect', 'snapshot', 'readState', 'shutdown']);
  assert.deepEqual(aliases.records.secondary.sourceIds, [source, 'secondary']);
});

test('categorized split plan validates the live Actual payee even when ledger is absent', async () => {
  const error = Object.assign(new Error('missing synthetic state'), { code: 'ENOENT' });
  const h = harness({ readLedger: async () => { throw error; } });
  await assert.rejects(h.operations.expenseFinancial(candidate({ payeeName: 'Stale shop' }), false), /Resolution payee differs from live Actual payee/);
  assert(!h.events.includes('lease') && !h.events.includes('backup') && !h.events.includes('write'));
});

test('categorized split plan remains available without an optional ledger file', async () => {
  const error = Object.assign(new Error('missing synthetic state'), { code: 'ENOENT' });
  const h = harness({ readLedger: async () => { throw error; } });
  const result = await h.operations.expenseFinancial(candidate(), false);
  assert.equal(result.action, 'existing');
  assert(!h.events.includes('lease') && !h.events.includes('backup') && !h.events.includes('write'));
});

test('categorized split applies in place, keeps parent identity and updates every verified source alias', async () => {
  const ledger = { records: {
    [source]: { transactionId: 'parent', sourceIds: [source, 'secondary'], marker: 'retained' },
    secondary: { transactionId: 'parent', sourceIds: [source, 'secondary'], marker: 'retained' },
  } };
  const tx = parent({ notes: `Purchase\n${sourceUrl(source)}\n${sourceUrl('secondary')}` });
  const h = harness({ initial: tx, ledger });
  const result = await h.operations.expenseFinancial(candidate({ sourceIds: [source, 'secondary'], splits: [
    { amount: -700, category: 'old-category', notes: 'Food #one' },
    { amount: -300, category: 'new-category', notes: 'Other' },
  ] }), true);
  assert.equal(result.verified, true);
  assert.equal(result.id, 'parent');
  assert.equal(h.events.filter(event => event === 'write').length, 1);
  assert.equal(h.events.filter(event => event === 'sync').length, 1);
  assert.equal(h.events.filter(event => event === 'save').length, 1);
  assert.equal(ledger.records[source].marker, 'retained');
  assert.equal(ledger.records.secondary.marker, 'retained');
  assert.equal(ledger.records.secondary.transactionId, 'parent');
});

test('categorized split verifies the child multiset independent of SDK enumeration order', async () => {
  const actualChildren = [...childRows].reverse().map((child, index) => ({ ...child, id: `child-${index}`, parent_id: 'parent', account: 'account', date: '2026-01-02', is_child: true, is_parent: false }));
  const alreadyApplied = parent({ category: null, is_parent: true, subtransactions: actualChildren });
  const h = harness({ after: snapshot(alreadyApplied) });
  const result = await h.operations.expenseFinancial(candidate(), true);
  assert.equal(result.verified, true);
  assert(h.events.includes('save'));
});

test('categorized split rejects malformed notes before any I/O', async () => {
  const h = harness();
  await assert.rejects(h.operations.expenseFinancial(candidate({ splits: [{ ...childRows[0], notes: 7 }, childRows[1]] }), false), /Invalid split notes/);
  await assert.rejects(h.operations.expenseFinancial(candidate({ resolveId: 7 }), false), /Resolution needs an existing transaction ID/);
  assert.deepEqual(h.events, []);
});

test('categorized split requires exact source token and consistent ledger alias set before backup or write', async () => {
  for (const [tx, ledger] of [
    [parent({ notes: `Purchase\n${sourceUrl(source)}-longer` }), { records: {} }],
    [parent({ notes: `Purchase\n${sourceUrl(source)}\n${sourceUrl('unlisted')}` }), { records: {} }],
    [parent({ notes: `Purchase\n${sourceUrl(source)}` }), { records: { [source]: { transactionId: 'other', sourceIds: [source] } } }],
  ]) {
    const h = harness({ initial: tx, ledger });
    await assert.rejects(h.operations.expenseFinancial(candidate(), true), /No existing transaction matches the resolution source|Original source set does not match transaction provenance|Resolution source already belongs to another transaction/);
    assert(!h.events.includes('backup') && !h.events.includes('write') && !h.events.includes('sync') && !h.events.includes('save'));
    assert.deepEqual(ledger.records, ledger.records);
  }
});

test('legacy unmarked split resolution still syncs and verifies', async () => {
  const h = harness({ initial: parent({ category: null }) });
  let result, error;
  const splits = [{ amount: -700, category: 'old-category', notes: 'Intro #middle text' }, childRows[1]];
  try { result = await h.operations.expenseFinancial(unmarked({ splits }), true); }
  catch (caught) { error = caught; }
  assert.equal(error, undefined, `legacy split rejected after events ${h.events.join(',')}: ${error?.message}`);
  assert.equal(result.verified, true);
  assert.equal(h.payloads[0].subtransactions[0].notes, 'Intro #middle text');
  assert(h.events.includes('write') && h.events.includes('sync') && h.events.includes('save'));
});

test('categorized split requires the pinned SDK child role flag when it is missing', async () => {
  const unflagged = parent({ category: null, is_parent: true, subtransactions: childRows.map((child, index) => ({
    ...child, id: `child-${index}`, parent_id: 'parent', account: 'account', date: '2026-01-02', is_parent: false,
  })) });
  const h = harness({ after: snapshot(unflagged) });
  await assert.rejects(h.operations.expenseFinancial(candidate(), true), /Split child role missing on readback/);
  assert(h.events.includes('write') && h.events.includes('sync'));
  assert(!h.events.includes('json') && !h.events.includes('save'));
});

test('categorized split rejects changed roles, linkage, duplicate child IDs and unrelated payees before write', async () => {
  const bad = [
    parent({ is_parent: true }), parent({ is_child: true }), parent({ reconciled: true }),
    parent({ schedule: 'scheduled' }), parent({ transfer_id: 'transfer' }), parent({ payee: 'wrong-payee' }),
    parent({ subtransactions: [{ id: 'child', parent_id: 'elsewhere' }] }),
    parent({ subtransactions: [{ id: 'duplicate' }, { id: 'duplicate' }] }),
  ];
  for (const tx of bad) {
    const h = harness({ initial: tx });
    await assert.rejects(h.operations.expenseFinancial(candidate(), true));
    assert(!h.events.includes('backup') && !h.events.includes('write') && !h.events.includes('sync') && !h.events.includes('save'));
  }
  const h = harness({ after: snapshot(parent()) });
  h.state.after.payees.push({ id: 'unexpected', name: 'Unexpected' });
  await assert.rejects(h.operations.expenseFinancial(candidate(), true), /Unrelated payees changed/);
  assert(h.events.includes('write') && h.events.includes('sync'));
  assert(!h.events.includes('json') && !h.events.includes('save'));
});

test('split readback mismatch never writes after.json or ledger ownership and preserves the old ledger', async () => {
  const oldLedger = { records: { [source]: { transactionId: 'parent', sourceIds: [source], marker: 'unchanged' } } };
  const wrong = parent({ category: null, is_parent: true, subtransactions: [
    { id: 'actual-child', parent_id: 'parent', is_child: true, amount: -700, category: 'old-category', notes: 'wrong note' },
    { id: 'second-child', parent_id: 'parent', is_child: true, amount: -300, category: 'new-category', notes: 'part two' },
  ] });
  const h = harness({ after: snapshot(wrong), ledger: oldLedger });
  await assert.rejects(h.operations.expenseFinancial(candidate(), true));
  assert(h.events.includes('write') && h.events.includes('sync'));
  assert(!h.events.includes('json') && !h.events.includes('save'));
  assert.deepEqual(oldLedger.records[source], { transactionId: 'parent', sourceIds: [source], marker: 'unchanged' });
});

test('legacy unmarked category resolution still accepts scheduled or reconciled expenses', async () => {
  for (const flags of [{ reconciled: true }, { schedule: 'schedule' }]) {
    const ledger = { records: { [source]: { previousSchema: 'ordinary' } } };
    const h = harness({ initial: parent({ category: null, ...flags }), ledger });
    const result = await h.operations.expenseFinancial(unmarked({
      category: 'new-category', categoryReason: undefined, splits: undefined,
    }), true);
    assert.equal(result.verified, true);
    assert(h.events.includes('write') && h.events.includes('sync') && h.events.includes('save'));
    assert.equal(ledger.records[source].previousSchema, undefined, 'Legacy resolution should retain record replacement behavior');
  }
});

test('readback rejects changes to any non-split parent field', async () => {
  const altered = parent({ category: null, is_parent: true, notes: `Changed\n${sourceUrl(source)}`, subtransactions: childRows.map((child, index) => ({ ...child, id: `child-${index}`, parent_id: 'parent', account: 'account', date: '2026-01-02', is_child: true, is_parent: false })) });
  const h = harness({ after: snapshot(altered) });
  await assert.rejects(h.operations.expenseFinancial(candidate(), true), /Split resolution changed unchanged parent fields/);
  assert(h.events.includes('write') && h.events.includes('sync'));
  assert(!h.events.includes('json') && !h.events.includes('save'));
});

test('ordinary expense creation with a new merchant survives legitimate payee creation', async () => {
  const events = [], ledger = { records: {} };
  const before = { ...snapshot(parent()), transactions: [], balances: { account: 9000 } };
  const after = structuredClone(before);
  const api = {
    async shutdown() { events.push('shutdown'); }, async sync() { events.push('sync'); },
    async createPayee({ name }) { events.push('createPayee'); after.payees.push({ id: 'created-payee', name, transfer_acct: null }); return 'created-payee'; },
    async addTransactions(account, entries) { events.push('addTransactions'); after.transactions = [{ ...entries[0], id: 'created', account }]; after.balances.account += entries[0].amount; },
    async getTransactions() { events.push('getTransactions'); return after.transactions; },
    async updateTransaction() { throw new Error('unexpected update'); },
  };
  let snapshots = 0;
  const operations = createDailyExpenseOperations({
    BUDGETS, async connect() { return { api }; }, async snapshot() { events.push('snapshot'); return structuredClone(++snapshots === 1 ? before : after); },
    async backup() { events.push('backup'); return '/synthetic/backup'; }, async json() { events.push('json'); },
    async requireRun() { events.push('lease'); return ledger; }, async save() { events.push('save'); },
    equal(actual, expected, message) { assert.deepEqual(actual, expected, message); },
  });
  const { resolveId, splitFromCategory, splits, ...ordinary } = candidate();
  const result = await operations.expenseFinancial({ ...ordinary, category: 'new-category', categoryReason: undefined, payeeName: 'New shop' }, true);
  assert.equal(result.verified, true);
  assert(events.includes('createPayee') && events.includes('addTransactions') && events.includes('sync') && events.includes('save'));
});

test('linked refund blocks split before mutation while an already linked refund remains verifiable', () => {
  const refund = { id: 'refund', amount: 200, category: 'old-category', notes: 'refundOf=parent' };
  assert.throws(() => validateResolution(candidate(), parent(), [parent(), refund]), /Existing refund links to this transaction/);
  const { resolveId, splitFromCategory, splits, ...ordinary } = candidate();
  const refundCandidate = { ...ordinary, sourceId: 'new-refund', sourceIds: ['new-refund'], category: 'old-category', categoryReason: undefined, refundOf: 'parent', amount: 100 };
  assert.doesNotThrow(() => validateRefund(refundCandidate, [parent(), refund]));
});

test('preserves existing category and transfer resolution diagnostics while allowing old scheduled/reconciled targets', () => {
  const oldMode = { ...candidate(), splitFromCategory: undefined, splits: undefined, category: 'new-category', categoryReason: undefined };
  for (const tx of [
    parent({ category: 'old-category' }), parent({ category: null, is_parent: true }),
    parent({ category: null, transfer_id: 'transfer' }),
  ]) assert.throws(() => validateResolution(oldMode, tx), { message: 'Only a simple uncategorized transaction can be resolved' });
  assert.doesNotThrow(() => validateResolution(oldMode, parent({ category: null })));
  assert.doesNotThrow(() => validateResolution(oldMode, parent({ category: null, reconciled: true })));
  assert.doesNotThrow(() => validateResolution(oldMode, parent({ category: null, schedule: 'scheduled' })));
  assert.throws(() => validateCandidate({ ...oldMode, resolveId: 42 }), /Resolution needs an existing transaction ID/);
});

test('unmatched resolution source cannot fall through to create', () => {
  const stale = candidate({ sourceId: 'missing', sourceIds: ['missing'] });
  assert.throws(() => classifyCandidate(stale, []), { message: 'No existing transaction matches the resolution source' });
});
