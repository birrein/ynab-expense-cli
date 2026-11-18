import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyInvestmentFx, notes, verifyNew, eq, validDate, matches,
  type InvestmentFxCandidate, type InvestmentFxSnapshots, type InvestmentFxLedger,
  type InvestmentFxTransaction, type InvestmentFxSnapshot } from './investment-fx-policy.ts';

const p: InvestmentFxCandidate = {
  investmentFxConversion: true, date: '2026-07-08', reference: 'FX-INVESTMENT-2026-07-08-RACIONAL',
  statementFileIds: ['stockstatement123', 'cashstatement456'], gmailMessageIds: ['19f4a298376e9042'],
  evidence: 'Both verified statements show the same dated conversion and exact cash movements.',
  reportingEvidence: 'Operator verified widgets exclude opening balance and direction-specific transfer categories.',
  usd: { account: 'usd', amount: -21663, category: 'out', sourceId: 'bank:fx:usd' },
  clp: { account: 'clp', amount: 20036200, category: 'in', sourceId: 'bank:fx:clp' },
};
function snapshots(): InvestmentFxSnapshots {
  const snap = (c: 'clp' | 'usd'): InvestmentFxSnapshot => ({
    accounts: [{ id: c, closed: false, offbudget: false }], balances: { [c]: 0 },
    categories: [{ id: c === 'usd' ? 'out' : 'in', hidden: false, is_income: c === 'clp',
      name: c === 'usd' ? 'Transferencias entre monedas / Salida USD' : 'Transferencias entre monedas / Entrada CLP' }],
    transactions: [], payees: [{ id: 'unchanged' }], rules: [], schedules: [],
  });
  return { clp: snap('clp'), usd: snap('usd') };
}
const tx = (c: 'clp' | 'usd'): InvestmentFxTransaction => ({ id: c + '-id', ...p[c],
  date: p.date, imported_id: p[c].sourceId, notes: notes(p), payee: null });
function rejected(candidate: InvestmentFxCandidate, s: InvestmentFxSnapshots, ledger: InvestmentFxLedger, message: string) {
  const before = structuredClone({ candidate, s, ledger });
  assert.throws(() => classifyInvestmentFx(candidate, s, ledger), e => e instanceof Error && e.message.split('\n')[0] === message);
  assert.deepEqual({ candidate, s, ledger }, before);
}

test('native exact amounts, no rate inference, canonical equality and stable notes', () => {
  const s = snapshots(), before = structuredClone(s);
  assert.deepEqual(classifyInvestmentFx(p, s, {}), { action: 'create', reference: p.reference, clp: 20036200, usd: -21663 });
  assert.deepEqual(s, before);
  assert.deepEqual(classifyInvestmentFx({ ...p, usd: { ...p.usd, amount: -1 } }, s, {}),
    { action: 'create', reference: p.reference, clp: 20036200, usd: -1 });
  eq({ z: [{ b: 2, a: 1 }] }, { z: [{ a: 1, b: 2 }] }, 'canonical');
  assert.equal(notes(p), `${p.reference}\nConversión de fondos propios entre presupuestos; no es gasto ni ingreso económico.\nhttps://drive.google.com/file/d/stockstatement123/view\nhttps://drive.google.com/file/d/cashstatement456/view\nhttps://mail.google.com/mail/u/0/#all/19f4a298376e9042`);
  assert.equal(validDate('2026-02-30'), false);
});

test('candidate validation retains exact diagnostic precedence', () => {
  const cases: [object, string][] = [
    [{ investmentFxConversion: false }, 'Expected investment conversion'], [{ extra: true }, 'Unexpected fields'],
    [{ date: '2026-02-30', evidence: '' }, 'Invalid date'], [{ reference: 'bad' }, 'Invalid reference'],
    [{ statementFileIds: ['same', 'same'] }, 'Invalid statement sources'],
    [{ gmailMessageIds: ['bad'] }, 'Invalid Gmail sources'],
    [{ gmailMessageIds: [p.gmailMessageIds[0], p.gmailMessageIds[0]] }, 'Invalid Gmail sources'],
    [{ evidence: '' }, 'Evidence missing'], [{ reportingEvidence: '' }, 'Reporting evidence missing'],
  ];
  for (const [patch, message] of cases) rejected({ ...p, ...patch }, snapshots(), {}, message);
  for (const c of ['usd', 'clp'] as const) {
    for (const [patch, message] of [
      [{ extra: true }, 'Unexpected leg fields'], [{ account: '' }, 'Missing account/category'],
      [{ amount: 0 }, 'Invalid direction'], [{ amount: -p[c].amount }, 'Invalid direction'],
      [{ amount: 1.5 }, 'Invalid direction'], [{ sourceId: 'bad' }, 'Invalid source'],
    ] as [object, string][]) rejected({ ...p, [c]: { ...p[c], ...patch } }, snapshots(), {}, message);
    for (const flag of ['closed', 'offbudget'] as const) {
      const s = snapshots(); s[c].accounts[0][flag] = true;
      rejected(p, s, {}, 'Account unavailable');
    }
    for (const patch of [{ hidden: true }, { is_income: c === 'usd' }, { name: 'wrong' }]) {
      const s = snapshots(); Object.assign(s[c].categories[0], patch);
      rejected(p, s, {}, 'Wrong transfer category');
    }
  }
  rejected({ ...p, clp: { ...p.clp, sourceId: p.usd.sourceId } }, snapshots(), {}, 'Source identities must differ');
});

test('both budgets and ledger ownership guards, including cross-budget sources', () => {
  for (const c of ['clp', 'usd'] as const) {
    for (const patch of [{ notes: p.gmailMessageIds[0] }, { imported_id: `gmail:${p.gmailMessageIds[0]}` }]) {
      const s = snapshots(); s[c].transactions.push({ ...tx(c), imported_id: '', notes: '', ...patch });
      rejected(p, s, {}, 'Gmail source already present');
    }
    for (const leg of [p.clp, p.usd]) for (const patch of [{ imported_id: leg.sourceId }, { notes: `source=${leg.sourceId}` }]) {
      const s = snapshots(); s[c].transactions.push({ ...tx(c), imported_id: '', notes: '', ...patch });
      rejected(p, s, {}, 'Bank source already present');
    }
    for (const key of ['records', 'cashflows']) rejected(p, snapshots(), { [key]: { [p[c].sourceId]: {} } }, 'Source already in ledger');
    const s = snapshots(); s[c].transactions.push({ ...tx(c), imported_id: '', notes: p.reference });
    rejected(p, s, {}, 'Duplicate source or reference');
  }
  rejected(p, snapshots(), { records: { [p.gmailMessageIds[0]]: {} } }, 'Gmail source already owned');
  for (const c of ['clp', 'usd'] as const) rejected(p, snapshots(), {
    investmentFxConversions: { prior: { status: 'complete', candidate: p, ids: { clp: 'c', usd: 'u' } } },
  }, 'Bank source already owned');
});

test('duplicate account guard includes both four-day boundaries but not five days', () => {
  for (const c of ['clp', 'usd'] as const) for (const day of [3, 4, 8, 12, 13]) {
    const s = snapshots(); s[c].transactions.push({ ...tx(c), date: `2026-07-${String(day).padStart(2, '0')}`, imported_id: '', notes: '' });
    if (day === 3 || day === 13) assert.equal(classifyInvestmentFx(p, s, {}).action, 'create');
    else rejected(p, s, {}, 'Possible duplicate on account');
  }
});

function completed() {
  const s = snapshots(); for (const c of ['clp', 'usd'] as const) s[c].transactions.push(tx(c));
  const ledger: InvestmentFxLedger = { investmentFxConversions: { [p.reference]: {
    status: 'complete', candidate: structuredClone(p), ids: { clp: 'clp-id', usd: 'usd-id' },
  } }, records: { [p.gmailMessageIds[0]]: { transactionId: 'clp-id' } } };
  return { s, ledger };
}
test('completed exact replay, pending refusal and completed graph guards', () => {
  const { s, ledger } = completed(); const before = structuredClone({ s, ledger });
  assert.deepEqual(classifyInvestmentFx(p, s, ledger), { action: 'existing', ids: { clp: 'clp-id', usd: 'usd-id' } });
  assert.deepEqual({ s, ledger }, before);
  ledger.investmentFxConversions![p.reference].status = 'pending';
  rejected(p, s, ledger, 'Pending investment conversion requires investigation');
  for (const c of ['clp', 'usd'] as const) {
    for (const mode of ['missing', 'duplicate', 'changed'] as const) {
      const f = completed();
      if (mode === 'missing') f.s[c].transactions = [];
      if (mode === 'duplicate') f.s[c].transactions.push(tx(c));
      if (mode === 'changed') f.s[c].transactions[0].notes = 'changed';
      rejected(p, f.s, f.ledger, mode === 'changed' ? 'Completed leg differs' : 'Completed leg missing or duplicated');
    }
    for (const flag of ['transfer_id', 'is_parent', 'is_child', 'parent_id']) assert.equal(matches({ ...tx(c), [flag]: true }, p[c], p), false);
  }
  const f = completed(); f.ledger.records![p.gmailMessageIds[0]].transactionId = 'other';
  rejected(p, f.s, f.ledger, 'Completed Gmail source changed');
  const g = completed(); g.ledger.investmentFxConversions![p.reference].candidate.evidence = 'changed';
  rejected(p, g.s, g.ledger, 'Audit candidate differs');
});

test('new-leg verification preserves both snapshots, balances, payees and unrelated graph', () => {
  for (const c of ['clp', 'usd'] as const) {
    const before = snapshots()[c], after = structuredClone(before);
    after.transactions.push(tx(c)); after.balances[c] += p[c].amount;
    assert.equal(verifyNew(before, after, p, c), c + '-id');
    for (const [patch, message] of [
      [{ balances: { [c]: 0 } }, 'Unexpected balances'], [{ payees: [] }, 'Unrelated payees changed'],
      [{ transactions: [] }, 'New source missing or duplicated'],
      [{ transactions: [{ ...tx(c), amount: 1 }] }, 'New leg differs'],
    ] as [object, string][]) assert.throws(() => verifyNew(before, { ...after, ...patch }, p, c), e => e instanceof Error && e.message.split('\n')[0] === message);
  }
});
