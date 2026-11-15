import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyTransferDate } from './transfer-date-policy.ts';
import type { PostingDateCandidate } from './transfer-posting-date-policy.ts';

type Leg = { id: string; account: string; amount: number; payee: string; transfer_id: string; cleared: boolean; date: string; category: null; notes: string | null; imported_id: null; reconciled: false; is_parent: false; is_child: false; parent_id: null; subtransactions: never[]; schedule: null; [key: string]: unknown };
type Candidate = { historicalTransferDateCorrection: true; currency: 'CLP' | 'USD'; oldOrigin: Leg; oldDestination: Leg; newDate: string; receiptId: string; statementFileId: string; postingDateEvidence?: { originStatementId: string; postingDate: string }; sameMonthEvidence?: { receiptDate: string; statementDate: string }; evidence: string; [key: string]: unknown };
type Snapshot = { accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean; [key: string]: unknown }>; payees: Array<{ id: string; transfer_acct: string; [key: string]: unknown }>; transactions: Leg[]; balances: Record<string, number>; categories: unknown[]; rules: unknown[]; schedules: unknown[]; [key: string]: unknown };
type Ledger = { transferDateCorrections?: Record<string, { status: string; candidate: unknown; backup?: string; verifiedAt?: string }>; transferPostingDateCorrections?: Record<string, { status: string; candidate: PostingDateCandidate; backup?: string }>; [key: string]: unknown };

const origin: Leg = { id: 'origin', account: 'checking', amount: -4000000, payee: 'to-card', transfer_id: 'destination', cleared: false, date: '2024-06-05', category: null, notes: null, imported_id: null, reconciled: false, is_parent: false, is_child: false, parent_id: null, subtransactions: [], schedule: null };
const destination: Leg = { id: 'destination', account: 'card', amount: 4000000, payee: 'to-checking', transfer_id: 'origin', cleared: true, date: '2024-06-05', category: null, notes: null, imported_id: null, reconciled: false, is_parent: false, is_child: false, parent_id: null, subtransactions: [], schedule: null };
const base: Candidate = { historicalTransferDateCorrection: true, currency: 'CLP', oldOrigin: origin, oldDestination: destination, newDate: '2024-06-04', receiptId: '18fe3ec88f5aafb2', statementFileId: 'statement123', evidence: 'Receipt and both statement accounts independently identify this transfer.' };
const snapshot: Snapshot = { accounts: [{ id: 'checking' }, { id: 'card' }], payees: [{ id: 'to-card', transfer_acct: 'card' }, { id: 'to-checking', transfer_acct: 'checking' }], transactions: [origin, destination], balances: { checking: -4000000, card:  4000000 }, categories: [], rules: [], schedules: [] };
const copy = <T,>(value: T): T => structuredClone(value);
function posting(): { candidate: Candidate; snapshot: Snapshot } {
  const candidate = copy(base);
  candidate.oldOrigin.date = candidate.oldDestination.date = '2024-07-01';
  candidate.newDate = '2024-06-29';
  candidate.postingDateEvidence = { originStatementId: 'checking_statement_123', postingDate: '2024-07-01' };
  const state = copy(snapshot); state.transactions = [copy(candidate.oldOrigin), copy(candidate.oldDestination)];
  return { candidate, snapshot: state };
}
function sameMonth(): { candidate: Candidate; snapshot: Snapshot } {
  const candidate = copy(base);
  candidate.oldOrigin.date = candidate.oldDestination.date = '2024-06-07';
  candidate.newDate = '2024-06-05';
  candidate.sameMonthEvidence = { receiptDate: '2024-06-05', statementDate: '2024-06-05' };
  const state = copy(snapshot); state.transactions = [copy(candidate.oldOrigin), copy(candidate.oldDestination)];
  return { candidate, snapshot: state };
}

test('keeps the three-argument classifier API and classifies receipt-and-statements evidence without mutation', () => {
  assert.equal(classifyTransferDate.length, 3);
  const candidate = copy(base), state = copy(snapshot), before = copy({ candidate, state });
  assert.deepEqual(classifyTransferDate(candidate, state, {}), { action: 'correct' });
  assert.deepEqual({ candidate, state }, before);
});

test('classifies cross-month posting evidence and same-month evidence as distinct accepted modes', () => {
  const crossMonth = posting();
  assert.deepEqual(classifyTransferDate(crossMonth.candidate, crossMonth.snapshot, {}), { action: 'correct' });
  const shortBound = posting(); shortBound.candidate.newDate = '2024-06-26';
  assert.throws(() => classifyTransferDate(shortBound.candidate, shortBound.snapshot, {}));
  const same = sameMonth();
  assert.deepEqual(classifyTransferDate(same.candidate, same.snapshot, {}), { action: 'correct' });
  const conflicting = sameMonth(); conflicting.candidate.sameMonthEvidence!.receiptDate = '2024-06-04';
  assert.throws(() => classifyTransferDate(conflicting.candidate, conflicting.snapshot, {}));
});

test('rejects ambiguous evidence, altered pair metadata, and pending audits without mutating inputs', () => {
  const mixed = copy(base); mixed.postingDateEvidence = { originStatementId: 'checking_statement_123', postingDate: origin.date };
  mixed.sameMonthEvidence = { receiptDate: mixed.newDate, statementDate: mixed.newDate };
  const pending: Ledger = { transferDateCorrections: { origin: { status: 'pending', candidate: copy(base) } } };
  const mutations: Array<(candidate: Candidate) => void> = [
    candidate => { candidate.postingDateEvidence = { originStatementId: 'statement123', postingDate: origin.date }; },
    candidate => { candidate.oldDestination.amount++; },
    candidate => { candidate.oldOrigin.cleared = candidate.oldDestination.cleared; },
    candidate => { candidate.receiptId = 'bad'; },
  ];
  assert.throws(() => classifyTransferDate(mixed, snapshot, {}));
  for (const mutate of mutations) { const candidate = copy(base), state = copy(snapshot); mutate(candidate); const before = copy({ candidate, state }); assert.throws(() => classifyTransferDate(candidate, state, {})); assert.deepEqual({ candidate, state }, before); }
  const candidate = copy(base), state = copy(snapshot), ledger = copy(pending), before = copy({ candidate, state, ledger });
  assert.throws(() => classifyTransferDate(candidate, state, ledger), /Pending correction requires investigation/);
  assert.deepEqual({ candidate, state, ledger }, before);
});

test('accepts an existing correction only when a complete successor is linked to this candidate', () => {
  const candidate: Candidate = { ...copy(base), oldOrigin: { ...origin, date: '2024-12-03' }, oldDestination: { ...destination, date: '2024-12-03' }, newDate: '2024-12-02', statementFileId: 'card-statement', evidence: 'The original receipt and statements identify this payment uniquely.' };
  const later = { historicalTransferPostingDates: true, currency: 'CLP', oldOrigin: { ...origin, date: '2024-12-02' }, oldDestination: { ...destination, date: '2024-12-02' }, originDate: '2024-12-02', destinationDate: '2024-11-29', receiptId: '1937a3c1ebc45fa3', originStatementId: 'checking-statement', destinationStatementId: 'card-statement', evidence: 'The receipt and both statements uniquely establish the payment and different posting dates.', priorTransferDateCorrection: true };
  const state = copy(snapshot); state.transactions = [{ ...origin, date: '2024-12-02' }, { ...destination, date: '2024-11-29' }];
  const ledger: Ledger = { transferDateCorrections: { origin: { status: 'complete', candidate: copy(candidate), backup: '/original-backup' } }, transferPostingDateCorrections: { origin: { status: 'complete', candidate: later, backup: '/later-backup' } } };
  assert.deepEqual(classifyTransferDate(candidate, state, ledger), { action: 'existing' });
  const unlinked = copy(ledger); unlinked.transferPostingDateCorrections!.origin!.candidate = { ...later, priorTransferDateCorrection: false };
  assert.throws(() => classifyTransferDate(candidate, state, unlinked));
  const incomplete = copy(ledger); incomplete.transferPostingDateCorrections!.origin!.status = 'pending';
  assert.throws(() => classifyTransferDate(candidate, state, incomplete));
});
