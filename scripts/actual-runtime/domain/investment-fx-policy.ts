import assert from 'node:assert/strict';

export type InvestmentFxCurrency = 'clp' | 'usd';
export interface InvestmentFxLeg { account: string; amount: number; category: string; sourceId: string }
export interface InvestmentFxCandidate {
  investmentFxConversion: boolean; date: string; reference: string; statementFileIds: string[];
  gmailMessageIds: string[]; evidence: string; reportingEvidence: string;
  clp: InvestmentFxLeg; usd: InvestmentFxLeg;
}
export interface InvestmentFxTransaction {
  id: string; account: string; date: string; amount: number; category?: string;
  imported_id?: string; notes?: unknown; transfer_id?: unknown; is_parent?: unknown;
  is_child?: unknown; parent_id?: unknown; [key: string]: unknown;
}
export interface InvestmentFxSnapshot {
  accounts: { id: string; closed?: boolean; offbudget?: boolean }[];
  categories: { id: string; hidden?: boolean; is_income: boolean; name: string }[];
  transactions: InvestmentFxTransaction[]; balances: Record<string, number>; [key: string]: unknown;
}
export type InvestmentFxSnapshots = Record<InvestmentFxCurrency, InvestmentFxSnapshot>;
export type InvestmentFxIds = Record<InvestmentFxCurrency, string>;
export interface InvestmentFxAudit {
  status: string; candidate: InvestmentFxCandidate; ids?: InvestmentFxIds;
  backups?: Record<InvestmentFxCurrency, string>; verifiedAt?: string;
}
export interface InvestmentFxLedger {
  investmentFxConversions?: Record<string, InvestmentFxAudit>;
  records?: Record<string, { transactionId?: string; [key: string]: unknown }>;
  cashflows?: Record<string, unknown>;
}
export type InvestmentFxResult = { action: 'existing'; ids: InvestmentFxIds } |
  { action: 'create'; reference: string; clp: number; usd: number };

export const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
export const eq = (a: unknown, b: unknown, message: string) => assert.deepEqual(canon(a), canon(b), message);
export const validDate = (d: unknown) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  Number.isFinite(Date.parse(d + 'T12:00:00Z')) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
export const notes = (p: InvestmentFxCandidate) => [p.reference, 'Conversión de fondos propios entre presupuestos; no es gasto ni ingreso económico.',
  ...p.statementFileIds.map(id => `https://drive.google.com/file/d/${id}/view`),
  ...p.gmailMessageIds.map(id => `https://mail.google.com/mail/u/0/#all/${id}`)].join('\n');
export const matches = (t: InvestmentFxTransaction, leg: InvestmentFxLeg, p: InvestmentFxCandidate) => t.account === leg.account && t.date === p.date && t.amount === leg.amount &&
  t.category === leg.category && t.imported_id === leg.sourceId && t.notes === notes(p) &&
  !t.transfer_id && !t.is_parent && !t.is_child && !t.parent_id;

export function classifyInvestmentFx(p: InvestmentFxCandidate, snapshots: InvestmentFxSnapshots, ledger: InvestmentFxLedger): InvestmentFxResult {
  assert.equal(p?.investmentFxConversion, true, 'Expected investment conversion');
  eq(Object.keys(p).sort(), ['clp','date','evidence','gmailMessageIds','investmentFxConversion','reference','reportingEvidence','statementFileIds','usd'].sort(), 'Unexpected fields');
  assert(validDate(p.date), 'Invalid date');
  assert(typeof p.reference === 'string' && p.reference.startsWith(`FX-INVESTMENT-${p.date}-`) && /^FX-INVESTMENT-[A-Z0-9-]+$/.test(p.reference), 'Invalid reference');
  assert(Array.isArray(p.statementFileIds) && p.statementFileIds.length >= 2 && new Set(p.statementFileIds).size === p.statementFileIds.length && p.statementFileIds.every(x => typeof x === 'string' && /^[A-Za-z0-9_-]{8,}$/.test(x)), 'Invalid statement sources');
  assert(Array.isArray(p.gmailMessageIds) && p.gmailMessageIds.length > 0 && new Set(p.gmailMessageIds).size === p.gmailMessageIds.length && p.gmailMessageIds.every(x => typeof x === 'string' && /^[a-f0-9]{16,32}$/.test(x)), 'Invalid Gmail sources');
  assert(typeof p.evidence === 'string' && p.evidence.trim().length >= 40, 'Evidence missing');
  assert(typeof p.reportingEvidence === 'string' && p.reportingEvidence.trim().length >= 40, 'Reporting evidence missing');
  for (const [currency, leg] of [['usd', p.usd], ['clp', p.clp]] as const) {
    assert(leg && typeof leg === 'object');
    eq(Object.keys(leg).sort(), ['account','amount','category','sourceId'].sort(), 'Unexpected leg fields');
    assert(typeof leg.account === 'string' && leg.account && typeof leg.category === 'string' && leg.category, 'Missing account/category');
    assert(Number.isSafeInteger(leg.amount) && (currency === 'usd' ? leg.amount < 0 : leg.amount > 0), 'Invalid direction');
    assert(typeof leg.sourceId === 'string' && /^bank:[A-Za-z0-9:_-]+$/.test(leg.sourceId), 'Invalid source');
    const s = snapshots[currency];
    assert(s?.accounts.some(a => a.id === leg.account && !a.closed && !a.offbudget), 'Account unavailable');
    const cat = s.categories.find(c => c.id === leg.category);
    assert(cat && !cat.hidden && (currency === 'usd'
      ? cat.is_income === false && cat.name === 'Transferencias entre monedas / Salida USD'
      : cat.is_income === true && cat.name === 'Transferencias entre monedas / Entrada CLP'), 'Wrong transfer category');
  }
  assert.notEqual(p.clp.sourceId, p.usd.sourceId, 'Source identities must differ');
  const audit = ledger.investmentFxConversions?.[p.reference];
  if (audit?.status === 'pending') throw Error('Pending investment conversion requires investigation');
  if (audit) {
    assert.equal(audit.status, 'complete'); eq(audit.candidate, p, 'Audit candidate differs');
    for (const [currency, leg] of [['clp', p.clp], ['usd', p.usd]] as const) {
      const found = snapshots[currency].transactions.filter(t => t.imported_id === leg.sourceId);
      assert.equal(found.length, 1, 'Completed leg missing or duplicated');
      assert(matches(found[0], leg, p), 'Completed leg differs'); assert.equal(found[0].id, audit.ids![currency]);
    }
    for (const id of p.gmailMessageIds) assert.equal(ledger.records?.[id]?.transactionId, audit.ids!.clp, 'Completed Gmail source changed');
    return { action: 'existing', ids: audit.ids! };
  }
  for (const id of p.gmailMessageIds) {
    assert(!ledger.records?.[id], 'Gmail source already owned');
    for (const currency of ['clp','usd'] as const) assert(!snapshots[currency].transactions.some(t => String(t.notes ?? '').includes(id) || t.imported_id === `gmail:${id}`), 'Gmail source already present');
  }
  for (const leg of [p.clp, p.usd]) {
    for (const currency of ['clp','usd'] as const)
      assert(!snapshots[currency].transactions.some(t => t.imported_id === leg.sourceId || String(t.notes ?? '').includes(`source=${leg.sourceId}`)), 'Bank source already present');
    for (const prior of Object.values(ledger.investmentFxConversions ?? {}))
      assert(![prior?.candidate?.clp?.sourceId, prior?.candidate?.usd?.sourceId].includes(leg.sourceId), 'Bank source already owned');
  }
  for (const [currency, leg] of [['clp', p.clp], ['usd', p.usd]] as const) {
    assert(!ledger.records?.[leg.sourceId] && !ledger.cashflows?.[leg.sourceId], 'Source already in ledger');
    const ts = snapshots[currency].transactions;
    assert(!ts.some(t => t.imported_id === leg.sourceId || String(t.notes ?? '').includes(p.reference)), 'Duplicate source or reference');
    assert(!ts.some(t => t.account === leg.account && t.amount === leg.amount && Math.abs(Date.parse(t.date + 'T12:00:00Z') - Date.parse(p.date + 'T12:00:00Z')) <= 4 * 86400000), 'Possible duplicate on account');
  }
  return { action: 'create', reference: p.reference, clp: p.clp.amount, usd: p.usd.amount };
}
export function verifyNew(before: InvestmentFxSnapshot, after: InvestmentFxSnapshot, p: InvestmentFxCandidate, currency: InvestmentFxCurrency) {
  const leg = p[currency], found = after.transactions.filter(t => t.imported_id === leg.sourceId);
  assert.equal(found.length, 1, 'New source missing or duplicated'); const t = found[0];
  assert(matches(t, leg, p), 'New leg differs');
  assert.equal(after.transactions.length, before.transactions.length + 1, 'Transaction count changed');
  const byId = new Map(after.transactions.map(x => [x.id, x])); assert.equal(byId.size, after.transactions.length);
  for (const old of before.transactions) eq(byId.get(old.id), old, 'Other transaction changed');
  for (const key of Object.keys(before).filter(k => !['transactions','balances'].includes(k))) eq(after[key], before[key], `Unrelated ${key} changed`);
  const balances = structuredClone(before.balances); balances[leg.account] += leg.amount;
  eq(after.balances, balances, 'Unexpected balances'); return t.id;
}
