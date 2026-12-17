import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyOwnedPostingDate } from './owned-transfer-posting-date-policy.ts';
import type { OwnedPostingDateCandidate, OwnedPostingDateLedger, OwnedPostingDateRecord, OwnedPostingDateSnapshot, OwnedPostingDateTransaction } from './owned-transfer-posting-date-policy.ts';

const sourceId = 'bank:example:20251030:card:500000';
const receiptId = '19a3774fd48200a2';
const statementId = 'card-statement-verified';
const origin: OwnedPostingDateTransaction = { id: 'origin', account: 'checking', date: '2025-10-30', amount: -50000000, payee: 'to-card', transfer_id: 'destination', notes: '', imported_id: sourceId };
const destination: OwnedPostingDateTransaction = { id: 'destination', account: 'card', date: '2025-10-30', amount: 50000000, payee: 'to-checking', transfer_id: 'origin', notes: '', imported_id: null };
const record: OwnedPostingDateRecord = { type: 'transfer', id: 'origin', counterpartId: 'destination', currency: 'CLP', account: 'checking', destination: 'card', date: '2025-10-30', amount: -50000000, category: null, sourceIds: [receiptId], driveFileIds: [statementId], evidence: 'Payment receipt proves origin and destination.', counterpartyEvidence: 'Card statement proves the payment.', backup: '/verified-backup', verifiedAt: '2026-11-05T00:00:00Z' };
const candidate: OwnedPostingDateCandidate = { ownedTransferPostingDate: true, currency: 'CLP', sourceId, oldCandidate: { cashflow: true, type: 'transfer', currency: 'CLP', account: 'checking', destination: 'card', date: '2025-10-30', amount: -50000000, sourceId, sourceIds: [receiptId], driveFileIds: [statementId], evidence: record.evidence, counterpartyEvidence: record.counterpartyEvidence, notes: 'Payment' }, oldRecord: record, oldOrigin: origin, oldDestination: destination, originDate: '2025-11-03', receiptId, originStatementId: 'checking-statement-verified', destinationStatementId: statementId, evidence: 'Independently reviewed receipt and both statements identify one transfer with distinct posting dates.' };
const originalNotes = [candidate.oldCandidate.notes, ...candidate.oldCandidate.sourceIds.map((id: string) => `https://mail.google.com/mail/u/0/#all/${id}`), ...(candidate.oldCandidate.driveFileIds ?? []).map((id: string) => `https://drive.google.com/file/d/${id}/view`), `source=${sourceId}`].join('\n');
origin.notes = destination.notes = originalNotes;
const snapshot: OwnedPostingDateSnapshot = { accounts: [{ id: 'checking' }, { id: 'card' }], payees: [{ id: 'to-card', transfer_acct: 'card' }, { id: 'to-checking', transfer_acct: 'checking' }], transactions: [origin, destination], balances: { checking: -50000000, card: 50000000 }, categories: [], rules: [], schedules: [], dashboards: [] };
const ledger: OwnedPostingDateLedger = { cashflows: { [sourceId]: record } };
const clone = <T>(value: T): T => structuredClone(value);

function commonFixture() {
  const p = clone(candidate), s = clone(snapshot), l = clone(ledger);
  const shared = ['19b8208f341a3bf5', '19bb2b01cd7f1e1a'];
  const secondReceipt = '19ae545da28f2fd2';
  p.destinationDate = p.originDate;
  p.statementMessages = { origin: shared[0], destination: shared[1] };
  p.oldCandidate.sourceIds = p.oldRecord.sourceIds = [receiptId, secondReceipt, ...shared];
  delete p.oldCandidate.driveFileIds;
  delete p.oldRecord.driveFileIds;
  const notes = [p.oldCandidate.notes, ...p.oldCandidate.sourceIds.map((id: string) => `https://mail.google.com/mail/u/0/#all/${id}`), `source=${sourceId}`].join('\n');
  p.oldOrigin.notes = p.oldDestination.notes = notes;
  s.transactions = [clone(p.oldOrigin), clone(p.oldDestination), { ...clone(p.oldOrigin), id: 'other', amount: -1, date: '2024-01-01', transfer_id: null, imported_id: 'bank:other', notes: `https://mail.google.com/mail/u/0/#all/${shared[0]}` }];
  l.cashflows![sourceId] = clone(p.oldRecord);
  l.cashflows!.other = { id: 'other', sourceIds: shared };
  return { p, s, l };
}

test('native owned posting policy preserves origin-only result and canonical plan', () => {
  const result = classifyOwnedPostingDate(candidate, snapshot, ledger);
  assert.ok(result.action === 'correct');
  assert.equal(result.changedId, 'origin');
  assert.deepEqual(result.dailyImpact.map(x => x.delta), [50000000, 50000000, 50000000, 50000000]);
  assert.match(result.planHash, /^[a-f0-9]{64}$/);
});

test('native owned posting policy preserves common-date impacts and rejects conflicting ownership without mutation', () => {
  const { p, s, l } = commonFixture();
  const original = { candidate: clone(p), snapshot: clone(s), ledger: clone(l) };
  const result = classifyOwnedPostingDate(p, s, l);
  assert.ok(result.action === 'correct');
  assert.deepEqual(result.changedIds, ['origin', 'destination']);
  assert.equal(result.dailyImpact.length, 8);
  assert.deepEqual({ candidate: p, snapshot: s, ledger: l }, original);
  const bad = clone(l);
  bad.cashflows!.other!.sourceIds = [receiptId, ...Object.values(p.statementMessages ?? {})];
  const before = clone(bad);
  assert.throws(() => classifyOwnedPostingDate(p, s, bad), { message: 'Other cashflow ownership conflict' });
  assert.deepEqual(bad, before);
});

test('native owned posting policy returns existing only for a complete matching audit', () => {
  const s = clone(snapshot), l = clone(ledger), p = clone(candidate);
  s.transactions[0] = { ...s.transactions[0], date: p.originDate };
  l.ownedTransferPostingDateCorrections = { origin: { status: 'complete', backup: '/verified-backup', verifiedAt: '2026-11-05T00:00:00Z', planHash: 'a'.repeat(64), candidate: p } };
  assert.deepEqual(classifyOwnedPostingDate(p, s, l), { action: 'existing', changedId: 'origin' });
  l.ownedTransferPostingDateCorrections!.origin!.status = 'pending';
  const before = clone(l);
  assert.throws(() => classifyOwnedPostingDate(p, s, l), /Pending owned correction requires investigation/);
  assert.deepEqual(l, before);
});

test('S2 durable: missing-account equality remains runtime-compatible', () => {
  const withoutAccount = ({ account: _account, ...rest }: { account?: unknown; [key: string]: unknown }) => rest;
  const p = {
    ...clone(candidate),
    oldOrigin: withoutAccount(candidate.oldOrigin),
    oldRecord: withoutAccount(candidate.oldRecord),
    oldCandidate: { ...clone(candidate.oldCandidate), account: undefined },
  };
  const s = {
    ...clone(snapshot), accounts: [{}, ...clone(snapshot.accounts.slice(1))],
    transactions: [clone(p.oldOrigin), clone(candidate.oldDestination)],
    payees: snapshot.payees.map(x => x.transfer_acct === candidate.oldOrigin.account ? { ...x, transfer_acct: undefined } : clone(x)),
  };
  const l = { cashflows: { [p.sourceId]: clone(p.oldRecord) } };
  const before = clone({ p, s, l });
  assert.equal(classifyOwnedPostingDate(p, s, l).action, 'correct');
  assert.deepEqual({ p, s, l }, before);
});

test('S2 durable: existing omissions and exact pending diagnostic preserve inputs', () => {
  const p = clone(candidate), s = clone(snapshot), l = clone(ledger);
  s.transactions[0]!.date = p.originDate;
  l.ownedTransferPostingDateCorrections = { origin: {
    status: 'complete', candidate: clone(p), backup: '/synthetic/backup',
    verifiedAt: '2026-11-06T00:00:00Z', planHash: 'a'.repeat(64),
  } };
  assert.deepEqual(classifyOwnedPostingDate(p, s, l), { action: 'existing', changedId: 'origin' });
  l.ownedTransferPostingDateCorrections.origin!.status = 'pending';
  const before = clone({ p, s, l });
  assert.throws(() => classifyOwnedPostingDate(p, s, l), {
    message: "Pending owned correction requires investigation\n+ actual - expected\n\n+ 'pending'\n- 'complete'\n",
  });
  assert.deepEqual({ p, s, l }, before);
});
