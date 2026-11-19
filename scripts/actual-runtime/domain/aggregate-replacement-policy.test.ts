import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAggregateReplacement } from './aggregate-replacement-policy.ts';
import type { AggregateReplacementCandidate, AggregateReplacementLedger, AggregateReplacementSnapshot, AggregateReplacementPair } from './aggregate-replacement-policy.ts';

const row = (id: string, account: string, amount: number, payee: string, transfer_id: string) => ({
  id, account, date: '2024-06-04', amount, payee, transfer_id, category: null, notes: null, imported_id: null,
  cleared: false, reconciled: false, is_parent: false, is_child: false, parent_id: null, subtransactions: [], schedule: null,
});
const origin = row('orig', 'a', -4_000_000, 'to-b', 'leg');
const destination = row('leg', 'b', 4_000_000, 'to-a', 'orig');
const candidate: AggregateReplacementCandidate = {
  historicalAggregateTransferReplacement: true, currency: 'CLP', oldOrigin: origin, oldDestination: destination,
  statementDate: '2024-06-04', statementFileId: 'statement123',
  evidence: 'Two distinct statement rows and two independently inspected receipts.',
  components: [
    { amount: -2_000_000, sourceId: 'bank:test:one', receiptId: '18fe1a3a43d0aff9' },
    { amount: -2_000_000, sourceId: 'bank:test:two', receiptId: '18fe40b09e6db7dd' },
  ],
};
const snapshot = (): AggregateReplacementSnapshot => ({
  accounts: [{ id: 'a' }, { id: 'b' }],
  payees: [{ id: 'to-a', transfer_acct: 'a' }, { id: 'to-b', transfer_acct: 'b' }],
  categories: [], rules: [], schedules: [], balances: { a: -4_000_000, b: 4_000_000 },
  transactions: [structuredClone(origin), structuredClone(destination)],
});
const ledger = (): AggregateReplacementLedger => ({});
type Mutation = (p: AggregateReplacementCandidate, s: AggregateReplacementSnapshot, l: AggregateReplacementLedger) => void;
const rejectedWithoutMutation = (mutate: Mutation, message: string) => {
  const p = structuredClone(candidate), s = snapshot(), l = ledger(); mutate(p, s, l);
  const before = structuredClone([p, s, l]); let caught: unknown;
  try { classifyAggregateReplacement(p, s, l); } catch (error) { caught = error; }
  assert(caught instanceof assert.AssertionError, 'Expected AssertionError');
  assert.equal(caught.name, 'AssertionError');
  assert.equal(caught.message, message);
  assert.deepEqual([p, s, l], before);
};

const expected = {
  flag: 'Expected values to be strictly equal:\n\nfalse !== true\n',
  badCurrency: "The expression evaluated to a falsy value:\n\n  assert(Object.hasOwn(BUDGETS,p.currency))\n",
  badDate: 'The expression evaluated to a falsy value:\n\n  assert(validDate(o.date)&&validDate(p.statementDate))\n',
  badAmount: 'The expression evaluated to a falsy value:\n\n  assert(Number.isSafeInteger(o.amount)&&o.amount<0&&d.amount===-o.amount)\n',
  statementId: "The expression evaluated to a falsy value:\n\n  assert(typeof p.statementFileId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId))\n",
  evidence: "The expression evaluated to a falsy value:\n\n  assert(typeof p.evidence==='string'&&p.evidence.trim())\n",
  componentAmount: 'The expression evaluated to a falsy value:\n\n  assert(Number.isSafeInteger(x.amount)&&x.amount<0)\n',
  badSource: "The expression evaluated to a falsy value:\n\n  assert(typeof x.sourceId==='string'&&/^bank:[a-z0-9:_-]+$/.test(x.sourceId))\n",
  badReceipt: "The expression evaluated to a falsy value:\n\n  assert(typeof x.receiptId==='string'&&/^[a-f0-9]{16}$/.test(x.receiptId))\n",
  dateMismatch: 'Statement date mismatch',
  legacyLeg: 'Invalid legacy leg',
  account: 'Account unavailable',
  noPayee: 'Expected values to be strictly equal:\n\n0 !== 1\n',
  duplicate: 'Duplicate source',
  total: 'Components must sum to aggregate\n+ actual - expected\n\n+ -4000001\n- -4000000\n         ^\n',
  nearby: 'Possible duplicate component',
  receiptOwned: 'Receipt already owned',
  pending: "Pending replacement requires investigation\n+ actual - expected\n\n+ 'pending'\n- 'complete'\n",
  ledgerConflict: 'Legacy ledger conflict',
  snapshotChanged: `Historical snapshot changed
+ actual - expected

  {
    account: 'a',
+   amount: -3999999,
-   amount: -4000000,
    category: null,
    cleared: false,
    date: '2024-06-04',
    id: 'orig',
    imported_id: null,
`,
  completedLedger: 'Completed ledger mismatch',
  receiptElsewhere: `Receipt linked elsewhere
+ actual - expected

  [
    'new1',
    'newleg1',
+   'stray'
  ]
`,
};

test('classifies a supported aggregate and returns the action without changing inputs', () => {
  const p = structuredClone(candidate), s = snapshot(), l = ledger();
  assert.deepEqual(classifyAggregateReplacement(p, s, l), { action: 'replace' });
  assert.deepEqual([p, s, l], [candidate, snapshot(), ledger()]);
});

test('pins captured legacy diagnostics for invalid candidates and proves rejection leaves inputs unchanged', () => {
  const cases: Array<{ mutate: Mutation; message: string }> = [
    { mutate: p => { p.historicalAggregateTransferReplacement = false; }, message: expected.flag },
    { mutate: p => { (p as Record<string, unknown>).unexpected = true; }, message: 'Unknown field unexpected' },
    { mutate: p => { p.currency = 'INVALID' as AggregateReplacementCandidate['currency']; }, message: expected.badCurrency },
    { mutate: p => { p.oldOrigin.date = '2024-02-30'; }, message: expected.badDate },
    { mutate: p => { p.statementDate = '2024-06-07'; }, message: expected.dateMismatch },
    { mutate: p => { p.oldDestination.amount = 4_000_001; }, message: expected.badAmount },
    { mutate: p => { p.statementFileId = 'short'; }, message: expected.statementId },
    { mutate: p => { p.evidence = ''; }, message: expected.evidence },
    { mutate: p => { p.components[0].amount = 1; }, message: expected.componentAmount },
    { mutate: p => { p.components[1].sourceId = p.components[0].sourceId; }, message: expected.duplicate },
    { mutate: p => { p.components[1].receiptId = p.components[0].receiptId; }, message: expected.duplicate },
    { mutate: p => { p.components[0].sourceId = 'bank:bad source'; }, message: expected.badSource },
    { mutate: p => { p.components[0].receiptId = 'not-a-receipt'; }, message: expected.badReceipt },
    { mutate: (_p, s) => { s.accounts[0].closed = true; }, message: expected.account },
    { mutate: (_p, s) => { s.payees.splice(0, 1); }, message: expected.noPayee },
    { mutate: (_p, s) => { s.transactions[0].amount++; }, message: expected.snapshotChanged },
    { mutate: (_p, _s, l) => { l.cashflows = { prior: { id: 'prior', counterpartId: 'prior-leg', sourceIds: [candidate.components[0].receiptId] } }; }, message: expected.receiptOwned },
    { mutate: (_p, _s, l) => { l.aggregateTransferReplacements = { orig: { status: 'pending', candidate, pairs: [] } }; }, message: expected.pending },
    { mutate: (p, s) => { s.transactions.push({ ...row('extra', 'a', -2_000_000, 'other', 'x') }); }, message: expected.nearby },
    { mutate: (_p, _s, l) => { l.records = { prior: { transactionId: 'orig' } }; }, message: expected.ledgerConflict },
    { mutate: p => { p.components[0].amount--; }, message: expected.total },
  ];
  for (const { mutate, message } of cases) rejectedWithoutMutation(mutate, message);
});

test('accepts the inclusive one-day statement boundary and rejects the next day with the exact legacy message', () => {
  const p = structuredClone(candidate); p.statementDate = '2024-06-05';
  assert.equal(classifyAggregateReplacement(p, snapshot(), ledger()).action, 'replace');
  p.statementDate = '2024-06-06';
  const changed = structuredClone(candidate); changed.statementDate = p.statementDate;
  const changedSnapshot = snapshot(), changedLedger = ledger();
  const before = structuredClone([changed, changedSnapshot, changedLedger]); let caught: unknown;
  try { classifyAggregateReplacement(changed, changedSnapshot, changedLedger); } catch (error) { caught = error; }
  assert(caught instanceof assert.AssertionError, 'Expected AssertionError');
  assert.equal(caught.name, 'AssertionError'); assert.equal(caught.message, expected.dateMismatch);
  assert.deepEqual([changed, changedSnapshot, changedLedger], before);
});

test('recognizes complete audit pairs and pins full ledger and receipt-link diagnostics', () => {
  const p = structuredClone(candidate), s = snapshot();
  const ids: AggregateReplacementPair[] = [['new1', 'newleg1'], ['new2', 'newleg2']];
  s.transactions = p.components.flatMap((x, i) => {
    const [id, counterpartId] = ids[i];
    const notes = `Transferencia propia; componente individual respaldado.\nhttps://mail.google.com/mail/u/0/#all/${x.receiptId}\nhttps://drive.google.com/file/d/${p.statementFileId}/view\nsource=${x.sourceId}`;
    return [
      { ...row(id, 'a', x.amount, 'to-b', counterpartId), imported_id: x.sourceId, notes },
      { ...row(counterpartId, 'b', -x.amount, 'to-a', id), notes },
    ];
  });
  const l: AggregateReplacementLedger = { aggregateTransferReplacements: { orig: { status: 'complete', candidate: p, pairs: ids } } };
  l.cashflows = Object.fromEntries(p.components.map((x, i) => [x.sourceId, {
    type: 'transfer', id: ids[i][0], counterpartId: ids[i][1], account: 'a', destination: 'b', amount: x.amount,
    date: '2024-06-04', currency: 'CLP', status: 'registered', sourceIds: [x.receiptId], driveFileIds: [p.statementFileId], verifiedAt: 'verified',
  }])) as AggregateReplacementLedger['cashflows'];
  assert.deepEqual(classifyAggregateReplacement(p, s, l), { action: 'existing', pairs: ids });
  const broken = structuredClone(l); broken.cashflows![candidate.components[0].sourceId].counterpartId = 'wrong';
  const beforeBroken = structuredClone([p, s, broken]); let brokenError: unknown;
  try { classifyAggregateReplacement(p, s, broken); } catch (error) { brokenError = error; }
  assert(brokenError instanceof assert.AssertionError, 'Expected AssertionError');
  assert.equal(brokenError.name, 'AssertionError'); assert.equal(brokenError.message, expected.completedLedger);
  assert.deepEqual([p, s, broken], beforeBroken);
  const withStray = structuredClone(s); withStray.transactions.push({ ...withStray.transactions[0], id: 'stray', imported_id: null });
  const beforeStray = structuredClone(withStray); let caught: unknown;
  try { classifyAggregateReplacement(p, withStray, l); } catch (error) { caught = error; }
  assert(caught instanceof assert.AssertionError, 'Expected AssertionError');
  assert.equal(caught.name, 'AssertionError'); assert.equal(caught.message, expected.receiptElsewhere);
  assert.deepEqual(withStray, beforeStray);
});
