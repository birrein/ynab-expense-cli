import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

type Transaction = {
  id: string; account: string; date: string; amount: number; payee: string; category: string;
  notes: string; imported_id?: string; is_parent?: boolean; is_child?: boolean;
  parent_id?: string | null; transfer_id?: string | null; schedule?: unknown; reconciled?: boolean;
  cleared?: boolean; starting_balance_flag?: boolean; tombstone?: boolean;
  subtransactions?: unknown[];
  [key: string]: unknown;
};
type LedgerRecord = { transactionId: string; currency: string; account: string; date: string; amount: number; category: string; [key: string]: unknown };
type Peer = { transaction: Transaction; statementReference: string; statementDate: string; evidence: string };
type Candidate = {
  statementFxExpenseMigration: true; oldTransaction: Transaction; oldRecord: LedgerRecord;
  sourceId: string; sourceIds: string[]; usd: { account: string; amount: number; payee: string; category: string };
  statementFileId: string; evidence: string;
  distinctStatementPeers?: { transactionReference: string; transactionDate: string; peers: Peer[] };
  [key: string]: unknown;
};
type FxAudit = { status: string; candidate: Candidate; newId?: string; verifiedAt?: string; backups?: Record<string, string>; planHash?: string };
type Ledger = {
  records: Record<string, LedgerRecord>; statementFxExpenseMigrations?: Record<string, FxAudit>;
  activeRun?: unknown; runs?: unknown; [key: string]: unknown;
};
type Snapshot = {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean }>;
  transactions: Transaction[]; categories: Array<{ id: string; name: string; hidden?: boolean; is_income?: boolean }>;
  payees: Array<{ id: string; name: string; transfer_acct?: boolean }>;
  balances: Record<string, number>; [key: string]: unknown;
};
type Snapshots = { clp: Snapshot; usd: Snapshot };
type Dashboards = { clp: unknown[]; usd: unknown[] };

const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])])) : v;
const eq = (a: unknown, b: unknown, m: string): void => assert.deepEqual(canonical(a), canonical(b), m);
const hash = (v: unknown): string => createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const stableLedger = (l: Ledger): Record<string, unknown> => { const { activeRun, runs, ...rest } = l; return rest; };
const link = (id: string): string => `https://mail.google.com/mail/u/0/#all/${id}`;
const validDate = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x) && Number.isFinite(Date.parse(x + 'T12:00:00Z')) && new Date(x + 'T12:00:00Z').toISOString().slice(0, 10) === x;
const nearby = (a: string, b: string): boolean => Math.abs(Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) <= 4 * 86400000;
const newNotes = (p: Candidate): string => `${p.oldTransaction.notes}\nhttps://drive.google.com/file/d/${p.statementFileId}/view`;

export const hasPendingFxExpenseMigration = (l: Ledger): boolean => Object.values(l.statementFxExpenseMigrations ?? {}).some(a => a?.status === 'pending');
export function migrationSourceConflict(c: unknown, l: Ledger): boolean {
  for (const a of Object.values(l.statementFxExpenseMigrations ?? {})) {
    if (a?.status !== 'complete') continue;
    const p = a.candidate, encoded = JSON.stringify(c);
    const touched = p.sourceIds.some(id => encoded.includes(id));
    const protectedIdentity = [p.oldTransaction.id, a.newId].some(id => id && encoded.includes(id));
    if (protectedIdentity || touched) return true;
  }
  return false;
}
function validate(p: Candidate): void {
  eq(Object.keys(p).sort(), ['statementFxExpenseMigration', 'oldTransaction', 'oldRecord', 'sourceId', 'sourceIds', 'usd', 'statementFileId', 'evidence', ...(Object.hasOwn(p, 'distinctStatementPeers') ? ['distinctStatementPeers'] : [])].sort(), 'Unexpected candidate fields');
  assert.equal(p.statementFxExpenseMigration, true); const t = p.oldTransaction, r = p.oldRecord;
  assert(t&&typeof t.id==='string'&&t.id&&typeof t.account==='string'&&typeof t.payee==='string'&&typeof t.category==='string');
  assert(validDate(t.date), 'Invalid date');
  assert(Number.isSafeInteger(t.amount) && t.amount < 0 && !t.is_parent && !t.is_child && !t.parent_id && !t.transfer_id && !t.schedule && !t.reconciled && !t.cleared && !t.starting_balance_flag && !t.tombstone && !t.subtransactions?.length, 'Unsafe original transaction');
  assert(Array.isArray(p.sourceIds) && p.sourceIds.length > 0 && new Set(p.sourceIds).size === p.sourceIds.length && p.sourceIds.includes(p.sourceId) && p.sourceIds.every(x => typeof x === 'string' && /^[a-f0-9]+$/.test(x)), 'Invalid sources');
  assert.equal(t.imported_id, `gmail:${p.sourceId}`, 'Original imported id mismatch');
  assert(typeof t.notes === 'string' && p.sourceIds.every(id => t.notes.split('\n').filter(x => x === link(id)).length === 1), 'Missing or repeated source link');
  const links = [...t.notes.matchAll(/^https:\/\/mail\.google\.com\/mail\/u\/0\/#all\/([a-f0-9]+)$/gm)].map(x => x[1]); eq([...links].sort(), [...p.sourceIds].sort(), 'Original source links differ');
  assert(r && r.transactionId === t.id && r.currency === 'CLP' && r.account === t.account && r.date === t.date && r.amount === t.amount && r.category === t.category && r.status === 'registered' && r.verifiedAt && !r.refundOf && (r.sourceType ?? 'gmail') === 'gmail', 'Original ledger mismatch'); eq([...((r.sourceIds as string[]))].sort(), [...p.sourceIds].sort(), 'Ledger sources differ');
  eq(Object.keys(p.usd ?? {}).sort(), ['account', 'amount', 'payee', 'category'].sort(), 'Invalid destination fields');
  for (const k of ['account', 'payee', 'category'] as const) assert(typeof p.usd[k] === 'string' && p.usd[k], 'Missing destination ' + k);
  assert(Number.isSafeInteger(p.usd.amount) && p.usd.amount < 0, 'Invalid billed amount'); assert(/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId), 'Invalid statement'); assert(typeof p.evidence === 'string' && p.evidence.trim().length >= 40, 'Missing evidence');
  assert(!t.notes.includes(`https://drive.google.com/file/d/${p.statementFileId}/view`), 'Statement link already present');
  if (Object.hasOwn(p, 'distinctStatementPeers')) {
    const d = p.distinctStatementPeers; eq(Object.keys(d ?? {}).sort(), ['transactionReference', 'transactionDate', 'peers'].sort(), 'Invalid peer evidence');
    assert(/^\d{8,32}$/.test(d!.transactionReference) && validDate(d!.transactionDate) && nearby(d!.transactionDate, t.date), 'Invalid statement purchase identity');
    assert(Array.isArray(d!.peers) && d!.peers.length > 0, 'Missing distinct peers'); const refs = new Set([d!.transactionReference]), ids = new Set<string>();
    for (const peer of d!.peers) { eq(Object.keys(peer ?? {}).sort(), ['transaction', 'statementReference', 'statementDate', 'evidence'].sort(), 'Invalid peer'); assert(/^\d{8,32}$/.test(peer.statementReference) && !refs.has(peer.statementReference), 'Repeated or invalid statement reference'); refs.add(peer.statementReference); assert(peer.transaction?.id && !ids.has(peer.transaction.id), 'Repeated or invalid peer id'); ids.add(peer.transaction.id); assert(validDate(peer.transaction.date) && validDate(peer.statementDate) && nearby(peer.transaction.date, peer.statementDate), 'Peer statement date mismatch'); assert(typeof peer.evidence === 'string' && peer.evidence.trim().length >= 40, 'Peer evidence missing'); }
  }
}
function targetMatches(t: Transaction, p: Candidate): boolean { return t.account === p.usd.account && t.date === p.oldTransaction.date && t.amount === p.usd.amount && t.payee === p.usd.payee && t.category === p.usd.category && t.imported_id === p.oldTransaction.imported_id && t.notes === newNotes(p) && !t.is_parent && !t.is_child && !t.parent_id && !t.transfer_id && !t.schedule && !t.reconciled && !t.cleared && !t.subtransactions?.length; }
function sourceMatch(t: Transaction, p: Candidate): boolean { return p.sourceIds.some(id => t.imported_id === `gmail:${id}` || String(t.notes ?? '').split('\n').includes(link(id))); }
function mappedRecord(p: Candidate, id: string, audit: FxAudit): LedgerRecord { return { ...p.oldRecord, transactionId: id, currency: 'USD', account: p.usd.account, amount: p.usd.amount, category: p.usd.category, fxExpenseMigration: { oldTransactionId: p.oldTransaction.id, auditKey: p.oldTransaction.id }, verifiedAt: audit.verifiedAt, backup: audit.backups!.usd }; }
export function classifyStatementFxExpense(p: Candidate, s: Snapshots, l: Ledger, dashboards: Dashboards): { action: 'existing'; id: string } | { action: 'migrate'; oldId: string; clpDelta: number; usdDelta: number; planHash: string } {
  validate(p); assert(s?.clp && s?.usd && dashboards && Array.isArray(dashboards.clp) && Array.isArray(dashboards.usd), 'Missing budget snapshots'); const old = p.oldTransaction;
  const a = l.statementFxExpenseMigrations?.[old.id]; if (a?.status === 'pending') throw Error('Pending FX expense migration requires investigation');
  if (a) { assert.equal(a.status, 'complete'); eq(a.candidate, p, 'Audit candidate differs'); assert(!s.clp.transactions.some(t => t.id === old.id || sourceMatch(t, p)), 'Original source still in CLP'); const matching = s.usd.transactions.filter(t => sourceMatch(t, p)); assert.equal(matching.length, 1, 'Destination source missing or duplicated'); assert.equal(matching[0].id, a.newId); assert(targetMatches(matching[0], p), 'Destination changed'); for (const id of p.sourceIds) eq(l.records[id], mappedRecord(p, a.newId!, a), 'Migrated ledger differs'); return { action: 'existing', id: a.newId! }; }
  assert(!hasPendingFxExpenseMigration(l), 'Pending FX expense migration requires investigation');
  assert(s.clp.accounts.some(x => x.id === old.account && !x.closed && !x.offbudget), 'Original account unavailable'); assert(s.usd.accounts.some(x => x.id === p.usd.account && !x.closed && !x.offbudget), 'Destination account unavailable');
  const originalCategory = s.clp.categories.find(x => x.id === old.category && !x.hidden && !x.is_income), destinationCategory = s.usd.categories.find(x => x.id === p.usd.category && !x.hidden && !x.is_income); assert(originalCategory && destinationCategory && originalCategory.name.toLowerCase() === destinationCategory.name.toLowerCase(), 'Category mapping differs');
  assert(s.clp.payees.some(x => x.id === old.payee && !x.transfer_acct) && s.usd.payees.some(x => x.id === p.usd.payee && !x.transfer_acct), 'Payee unavailable');
  const matches = s.clp.transactions.filter(t => t.id === old.id); assert.equal(matches.length, 1, 'Original transaction missing or duplicated'); eq(matches[0], old, 'Original transaction changed');
  const owners = Object.entries(l.records ?? {}).filter(([, r]) => r?.transactionId === old.id).map(([id]) => id).sort(); eq(owners, [...p.sourceIds].sort(), 'Unexpected source owners'); for (const id of p.sourceIds) eq(l.records[id], p.oldRecord, 'Source ledger changed');
  assert.equal(s.clp.transactions.filter(t => sourceMatch(t, p)).length, 1, 'Ambiguous original source'); assert(!s.usd.transactions.some(t => sourceMatch(t, p)), 'Source already exists in USD');
  const near = s.usd.transactions.filter(t => t.account === p.usd.account && t.amount === p.usd.amount && validDate(t.date) && nearby(t.date, old.date));
  if (!Object.hasOwn(p, 'distinctStatementPeers')) assert.equal(near.length, 0, 'Possible USD duplicate'); else { const peers = p.distinctStatementPeers!.peers; assert.equal(near.length, peers.length, 'Incomplete or extraneous peer evidence'); const destPayee = s.usd.payees.find(x => x.id === p.usd.payee); for (const peer of peers) { const actual = near.find(t => t.id === peer.transaction.id); assert(actual, 'Peer is not an exact nearby charge'); eq(actual, peer.transaction, 'Peer changed'); const other = s.usd.payees.find(x => x.id === actual.payee && !x.transfer_acct); assert(other && actual.payee !== p.usd.payee && other.name.trim().toLowerCase() !== destPayee!.name.trim().toLowerCase(), 'Peer merchant is not distinct'); } }
  for (const [key, value] of Object.entries(l)) { if (['records', 'activeRun', 'runs', 'statementFxExpenseMigrations'].includes(key)) continue; assert(!JSON.stringify(value).includes(old.id), `Unexpected original transaction reference in ${key}`); }
  const planHash = hash({ candidate: p, snapshots: s, dashboards, ledger: stableLedger(l) }); return { action: 'migrate', oldId: old.id, clpDelta: -old.amount, usdDelta: p.usd.amount, planHash };
}

export type { Candidate as StatementFxExpenseCandidate, Ledger as StatementFxExpenseLedger, Snapshot as StatementFxExpenseSnapshot, Snapshots as StatementFxExpenseSnapshots, Dashboards as StatementFxExpenseDashboards };
export { validate as validateStatementFxExpense, eq as compareStatementFxExpenseValues, newNotes as statementFxExpenseNotes, mappedRecord as mapStatementFxExpenseRecord, sourceMatch as statementFxExpenseSourceMatch, targetMatches as statementFxExpenseTargetMatches };
