import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { classifyRefinancing } from '../domain/card-refinancing-policy.ts';
import type { RefinancingCandidate } from '../domain/card-refinancing-policy.ts';

export interface RefinancingTransaction {
  id?: string;
  account?: string;
  is_child?: boolean;
  is_parent?: boolean;
  amount?: number;
  date?: string;
  imported_id?: unknown;
  payee?: string | null;
  category?: string | null;
  notes?: string | null;
  transfer_id?: string | null;
  parent_id?: string | null;
  subtransactions?: RefinancingTransaction[];
}

export interface RefinancingAccount {
  id: string;
  name: string;
  closed?: boolean;
  offbudget?: boolean;
}

export interface RefinancingPayee {
  id: string;
  name?: string;
  transfer_acct?: string | null;
}

export interface RefinancingApplicationSnapshot {
  accounts: RefinancingAccount[];
  categories: Array<{ id: string; name?: string; hidden?: boolean; is_income?: boolean }>;
  payees: RefinancingPayee[];
  transactions: RefinancingTransaction[];
  rules: unknown[];
  schedules: unknown[];
  balances: Record<string, number>;
  [key: string]: unknown;
}

export interface RefinancingAudit {
  status: string;
  candidateDigest?: unknown;
  backup?: unknown;
  entries?: unknown;
  debtAccount?: unknown;
  stage?: string;
  startedAt?: string;
  verifiedAt?: string;
}

export interface RefinancingApplicationLedger {
  cardRefinancings?: Record<string, RefinancingAudit>;
  [key: string]: unknown;
}

export interface RefinancingApplicationApi {
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  createAccount(input: { name: string; offbudget: false; closed: false }, balance: number): Promise<unknown>;
  getPayees(): Promise<RefinancingPayee[]>;
  addTransactions(account: string, rows: Array<Record<string, unknown>>, options: { runTransfers: true; learnCategories: false }): Promise<unknown>;
}

export interface RefinancingApplicationPorts {
  budgets: Record<string, { syncId: string }>;
  connect(syncId: string): Promise<{ api: RefinancingApplicationApi }>;
  snapshot(api: RefinancingApplicationApi): Promise<RefinancingApplicationSnapshot>;
  backup(api: RefinancingApplicationApi, currency: string, before: RefinancingApplicationSnapshot): Promise<string>;
  requireRun(): Promise<RefinancingApplicationLedger>;
  readState(): Promise<RefinancingApplicationLedger>;
  save(ledger: RefinancingApplicationLedger): Promise<unknown>;
  json(path: string, value: unknown): Promise<unknown>;
  today(): string;
}

export interface RefinancingApplicationResult {
  action: 'create' | 'review' | 'existing';
  [key: string]: unknown;
}

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical((value as Record<string, unknown>)[k])])) : value;
const digest = (value: RefinancingCandidate): string => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const equal = (a: unknown, b: unknown, message?: string): void => assert.deepEqual(canonical(a), canonical(b), message);
const openingSource = (c: RefinancingCandidate): string => `${c.sourceKey}:opening`;
const installmentSource = (c: RefinancingCandidate, i: RefinancingCandidate['installments'][number]): string => `${c.sourceKey}:installment:${String(i.number).padStart(2, '0')}`;
const openingNotes = (c: RefinancingCandidate): string => `Refinanciación: capital transferido desde la tarjeta a la deuda.\nhttps://mail.google.com/mail/u/0/#all/${c.contractSourceId}\nsource=${openingSource(c)}`;
const installmentNotes = (c: RefinancingCandidate, i: RefinancingCandidate['installments'][number]): string => `#cuotas\nRefinanciación ${i.number}/${i.total}; reparto de capital e interés inferido a partir de contrato y cartolas.\nhttps://mail.google.com/mail/u/0/#all/${c.contractSourceId}\nhttps://drive.google.com/file/d/${i.statementId}/view\nsource=${installmentSource(c, i)}`;
const sourceEntry = (snapshot: RefinancingApplicationSnapshot, id: string): RefinancingTransaction => {
  const matches = snapshot.transactions.filter(t => t.imported_id === id);
  assert.equal(matches.length, 1, `Source ${id} missing or duplicated`);
  return matches[0];
};

function verifyPosted(c: RefinancingCandidate, s: RefinancingApplicationSnapshot, debtId: unknown): Record<string, unknown> {
  const debt = s.accounts.filter(a => a.id === debtId && a.name === c.debtAccountName && !a.closed && !a.offbudget);
  assert.equal(debt.length, 1, 'Debt account mismatch');
  const toDebt = s.payees.filter(p => p.transfer_acct === debtId);
  const toCard = s.payees.filter(p => p.transfer_acct === c.cardAccount);
  assert.equal(toDebt.length, 1, 'Debt transfer payee mismatch');
  assert.equal(toCard.length, 1, 'Card transfer payee mismatch');
  const opening = sourceEntry(s, openingSource(c));
  assert.equal(opening.account, debtId); assert.equal(opening.date, c.openingDate);
  assert.equal(opening.amount, -c.principal); assert.equal(opening.payee, toCard[0].id);
  assert.equal(opening.category, null); assert.equal(opening.notes, openingNotes(c));
  const openingPair = s.transactions.find(t => t.id === opening.transfer_id);
  assert(openingPair && openingPair.transfer_id === opening.id && openingPair.account === c.cardAccount &&
    openingPair.amount === c.principal && openingPair.date === c.openingDate && openingPair.payee === toDebt[0].id,
  'Opening transfer pair mismatch');
  const entries: Array<Record<string, unknown>> = [];
  for (const i of c.installments) {
    const parent = sourceEntry(s, installmentSource(c, i));
    assert.equal(parent.account, c.cardAccount); assert.equal(parent.date, i.date);
    assert.equal(parent.amount, -i.amount); assert.equal(parent.payee, c.payeeId);
    assert(parent.is_parent && !parent.is_child && parent.category == null, 'Installment parent mismatch');
    assert.equal(parent.notes, installmentNotes(c, i));
    assert.equal(parent.subtransactions?.length, 2, 'Installment must have two children');
    const principal = parent.subtransactions!.filter(t => t.amount === -i.principal && t.payee === toDebt[0].id && !t.category);
    const interest = parent.subtransactions!.filter(t => t.amount === -i.interest && t.category === c.interestCategory && !t.transfer_id);
    assert.equal(principal.length, 1, 'Principal child mismatch');
    assert.equal(interest.length, 1, 'Interest child mismatch');
    const counterpart = s.transactions.find(t => t.id === principal[0].transfer_id);
    assert(counterpart && counterpart.account === debtId && counterpart.amount === i.principal &&
      counterpart.date === i.date && counterpart.transfer_id === principal[0].id && counterpart.payee === toCard[0].id,
    'Installment principal counterpart mismatch');
    entries.push({ number: i.number, parentId: parent.id, principalId: principal[0].id,
      interestId: interest[0].id, counterpartId: counterpart.id });
  }
  assert.equal(s.balances[debtId as string], -c.installments.at(-1)!.balance, 'Debt principal balance mismatch');
  return { openingId: opening.id, openingCounterpartId: openingPair.id, installments: entries };
}

export async function createRefinancing(c: RefinancingCandidate, commit: boolean, ctx: RefinancingApplicationPorts): Promise<RefinancingApplicationResult> {
  assert(ctx.budgets[c.currency], 'Unsupported budget');
  let ledger = commit ? await ctx.requireRun() : await ctx.readState();
  let { api } = await ctx.connect(ctx.budgets[c.currency].syncId);
  let before: RefinancingApplicationSnapshot, preview: ReturnType<typeof classifyRefinancing>, debtId: string, dir: string;
  try {
    before = await ctx.snapshot(api);
    const prior = ledger.cardRefinancings?.[c.sourceKey];
    if (prior?.status === 'complete') {
      assert.equal(prior.candidateDigest, digest(c), 'Existing audit conflicts with candidate');
      const verified = verifyPosted(c, before, prior.debtAccount);
      equal(verified, prior.entries, 'Existing refinancing entries changed');
      return { action: 'existing', verified: true, debtAccount: prior.debtAccount, entries: verified, backup: prior.backup };
    }
    preview = classifyRefinancing(c, before, ledger);
    if (!commit || preview.action === 'review') return { ...preview, candidate: c };
    assert(c.installments.every(i => i.date <= ctx.today()), 'Future installments cannot be posted');
    dir = await ctx.backup(api, c.currency, before);
    await ctx.json(dir + '/card-refinancing.json', { candidate: c, preview });
    await api.sync();
    equal(await ctx.snapshot(api), before, 'Budget changed before refinancing');
    ledger = await ctx.requireRun();
    equal(classifyRefinancing(c, before, ledger), preview, 'Preview changed before refinancing');
    ledger.cardRefinancings ??= {};
    ledger.cardRefinancings[c.sourceKey] = { status: 'pending', candidateDigest: digest(c), backup: dir,
      stage: 'before-account', startedAt: new Date().toISOString() };
    await ctx.save(ledger);
    debtId = await api.createAccount({ name: c.debtAccountName, offbudget: false, closed: false }, 0) as string;
    assert(typeof debtId === 'string' && debtId, 'Debt account creation returned no ID');
    const payees = await api.getPayees();
    const toDebt = payees.filter(p => p.transfer_acct === debtId), toCard = payees.filter(p => p.transfer_acct === c.cardAccount);
    assert.equal(toDebt.length, 1); assert.equal(toCard.length, 1);
    ledger = await ctx.requireRun();
    ledger.cardRefinancings![c.sourceKey].debtAccount = debtId;
    ledger.cardRefinancings![c.sourceKey].stage = 'before-opening';
    await ctx.save(ledger);
    await api.addTransactions(debtId, [{ date: c.openingDate, amount: -c.principal, payee: toCard[0].id,
      category: null, imported_id: openingSource(c), notes: openingNotes(c), cleared: false }],
    { runTransfers: true, learnCategories: false });
    for (const i of c.installments) {
      ledger = await ctx.requireRun();
      ledger.cardRefinancings![c.sourceKey].stage = `before-installment-${i.number}`;
      await ctx.save(ledger);
      await api.addTransactions(c.cardAccount, [{ date: i.date, amount: -i.amount, payee: c.payeeId,
        is_parent: true, imported_id: installmentSource(c, i), notes: installmentNotes(c, i), cleared: false,
        subtransactions: [{ amount: -i.principal, payee: toDebt[0].id, notes: 'Amortización de capital inferida.' },
          { amount: -i.interest, category: c.interestCategory, notes: 'Interés inferido.' }] }],
      { runTransfers: true, learnCategories: false });
    }
    await api.sync();
  } finally { await api.shutdown(); }
  ({ api } = await ctx.connect(ctx.budgets[c.currency].syncId));
  try {
    const after = await ctx.snapshot(api), entries = verifyPosted(c, after, debtId);
    for (const key of ['categories', 'rules', 'schedules']) equal(after[key], before[key], `Unrelated ${key} changed`);
    for (const key of ['accounts', 'payees', 'transactions'] as const) {
      const byId = new Map(after[key].map(x => [x.id, x] as const));
      for (const old of before[key]) equal(byId.get(old.id), old, `Existing ${key} changed`);
    }
    assert.equal(after.accounts.length, before.accounts.length + 1, 'Unexpected account count');
    assert.equal(after.payees.length, before.payees.length + 1, 'Unexpected payee count');
    assert.equal(after.transactions.length, before.transactions.length + 2 + 2 * c.installments.length, 'Unexpected transaction count');
    for (const [id, oldBalance] of Object.entries(before.balances)) {
      const expected: number = id === c.cardAccount ? oldBalance + c.principal - preview.totalBilled : oldBalance;
      assert.equal(after.balances[id], expected, 'Existing account balance changed unexpectedly');
    }
    await ctx.json(dir + '/after.json', after);
    ledger = await ctx.requireRun();
    assert.equal(ledger.cardRefinancings?.[c.sourceKey]?.candidateDigest, digest(c), 'Pending audit changed');
    ledger.cardRefinancings![c.sourceKey] = { ...ledger.cardRefinancings![c.sourceKey], status: 'complete',
      stage: 'verified', debtAccount: debtId, entries, verifiedAt: new Date().toISOString() };
    await ctx.save(ledger);
    return { action: 'create', verified: true, debtAccount: debtId, entries, backup: dir };
  } finally { await api.shutdown(); }
}
