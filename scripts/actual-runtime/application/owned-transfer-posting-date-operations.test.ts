import test from 'node:test';
import assert from 'node:assert/strict';
import { correctOwnedPostingDate } from './owned-transfer-posting-date-operations.ts';
import { createOwnedPostingDateAdapter } from '../adapters/owned-transfer-posting-date-adapter.ts';
import { classifyOwnedPostingDate } from '../domain/owned-transfer-posting-date-policy.ts';
import type { OwnedPostingDateCandidate, OwnedPostingDateSnapshot, OwnedPostingDateLedger } from '../domain/owned-transfer-posting-date-policy.ts';

const copy = structuredClone;
const receipt = '19a3774fd48200a2';
const source = 'bank:example:20251030:card:500000';
const notes = `Payment\nhttps://mail.google.com/mail/u/0/#all/${receipt}\nhttps://drive.google.com/file/d/card-statement-verified/view\nsource=${source}`;
const origin = { id: 'origin', account: 'checking', date: '2025-10-30', amount: -50000000, payee: 'to-card', transfer_id: 'destination', notes, imported_id: source };
const destination = { id: 'destination', account: 'card', date: '2025-10-30', amount: 50000000, payee: 'to-checking', transfer_id: 'origin', notes, imported_id: null };
const record = { type: 'transfer', id: 'origin', counterpartId: 'destination', currency: 'CLP', account: 'checking', destination: 'card', date: origin.date, amount: origin.amount, category: null, sourceIds: [receipt], driveFileIds: ['card-statement-verified'], evidence: 'Payment receipt proves origin and destination.', counterpartyEvidence: 'Card statement proves payment.', backup: '/verified-backup', verifiedAt: '2026-11-05T00:00:00Z' };
const candidate: OwnedPostingDateCandidate = { ownedTransferPostingDate: true, currency: 'CLP', sourceId: source, oldCandidate: { cashflow: true, type: 'transfer', currency: 'CLP', account: 'checking', destination: 'card', date: origin.date, amount: origin.amount, sourceId: source, sourceIds: [receipt], driveFileIds: ['card-statement-verified'], evidence: record.evidence, counterpartyEvidence: record.counterpartyEvidence, notes: 'Payment' }, oldRecord: record, oldOrigin: origin, oldDestination: destination, originDate: '2025-11-03', receiptId: receipt, originStatementId: 'checking-statement-verified', destinationStatementId: 'card-statement-verified', evidence: 'Independently reviewed receipt and statements identify this transfer.' };
const snapshot: OwnedPostingDateSnapshot = { accounts: [{ id: 'checking' }, { id: 'card' }], payees: [{ id: 'to-card', transfer_acct: 'card' }, { id: 'to-checking', transfer_acct: 'checking' }], transactions: [origin, destination], balances: { checking: -50000000, card: 50000000 } };
const ledger: OwnedPostingDateLedger = { cashflows: { [source]: record } };
function expectedPlan(): string {
  const result = classifyOwnedPostingDate(candidate, snapshot, ledger);
  assert.equal(result.action, 'correct');
  if (result.action !== 'correct' || !result.planHash) throw new Error('Expected a correction plan');
  return result.planHash;
}
function harness() {
  let live = copy(snapshot), state = copy(ledger); const events: string[] = [];
  const api = { async sync() { events.push('sync'); }, async shutdown() { events.push('shutdown'); }, async updateTransaction(id: string, change: { date: string }) { events.push(`write:${id}`); Object.assign(live.transactions.find(t => t.id === id)!, change); } };
  const dependencies = {
    budgets: { CLP: { syncId: 'budget' } }, async connect() { events.push('connect'); return { api }; }, async snapshot() { events.push('snapshot'); return copy(live); },
    async backup() { events.push('backup'); return '/backup'; }, async json(path: string) { events.push(path.endsWith('/after.json') ? 'after' : 'before'); },
    async readState() { events.push('read'); return copy(state); }, async requireRun() { events.push('lease'); return copy(state); },
    async save(value: OwnedPostingDateLedger) { state = copy(value); events.push(`audit:${state.ownedTransferPostingDateCorrections?.origin?.status}`); },
    expectedPlan: undefined as string | undefined, equal(actual: unknown, expected: unknown, message?: string) { assert.deepEqual(actual, expected, message); },
  };
  return { get live() { return live; }, get state() { return state; }, events, dependencies };
}
test('native owned posting preview does not write and retains candidate identity', async () => {
  const h = harness(), adapter = createOwnedPostingDateAdapter(h.dependencies);
  const result = await correctOwnedPostingDate(candidate, false, adapter);
  assert.equal(result.action, 'correct'); assert.equal(result.candidate, candidate); assert.deepEqual(h.events, ['read', 'connect', 'snapshot', 'shutdown']);
});
test('native owned posting commit orders backup, pending intent, writes, readback, and audit completion', async () => {
  const h = harness(), adapter = createOwnedPostingDateAdapter(h.dependencies);
  h.dependencies.expectedPlan = expectedPlan();
  const result = await correctOwnedPostingDate(candidate, true, adapter);
  assert.equal(result.verified, true); assert.deepEqual(h.events.slice(0, 8), ['lease', 'connect', 'snapshot', 'backup', 'before', 'sync', 'snapshot', 'lease']);
  assert(h.events.indexOf('backup') < h.events.indexOf('audit:pending')); assert(h.events.indexOf('audit:pending') < h.events.indexOf('write:origin'));
  assert.equal(h.state.ownedTransferPostingDateCorrections?.origin?.status, 'complete'); assert.deepEqual(h.state.cashflows?.[source], record);
});
test('completed prior audit replays without writes and pending intent rejects replay', async () => {
  const h = harness(), adapter = createOwnedPostingDateAdapter(h.dependencies);
  h.dependencies.expectedPlan = expectedPlan();
  await correctOwnedPostingDate(candidate, true, adapter); const writes = h.events.filter(event => event.startsWith('write:')).length;
  assert.equal((await correctOwnedPostingDate(candidate, true, adapter)).action, 'existing'); assert.equal(h.events.filter(event => event.startsWith('write:')).length, writes);
  h.state.ownedTransferPostingDateCorrections!.origin!.status = 'pending';
  await assert.rejects(correctOwnedPostingDate(candidate, true, adapter), /Pending owned correction requires investigation/);
});
