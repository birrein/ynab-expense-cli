import assert from 'node:assert/strict';

export interface CashflowCandidate extends Record<string, unknown> {
  currency: string;
  sourceId: string;
  type: 'transfer' | 'income' | 'expense';
  account: string;
  destination?: string;
  date: string;
  amount: number;
  sourceIds: string[];
  driveFileIds?: string[];
  evidence: string;
  counterpartyEvidence?: string;
  notes: string;
  category?: string | null;
  categoryReason?: string | null;
  payeeName?: string;
  distinctVerifiedStatementIncome?: unknown;
}

export interface CashflowTransaction extends Record<string, unknown> {
  id: string;
  account: string;
  date: string;
  amount: number;
  imported_id?: string | null;
  payee?: string | null;
  category?: string | null;
  notes?: string | null;
  transfer_id?: string | null;
}

export interface CashflowSnapshot extends Record<string, unknown> {
  accounts: Array<Record<string, unknown> & { id: string }>;
  transactions: CashflowTransaction[];
  categories: Array<Record<string, unknown> & { id: string }>;
  payees: Array<Record<string, unknown> & { id: string; name?: string; transfer_acct?: string | null }>;
  rules: unknown[];
  schedules: unknown[];
  balances: Record<string, number>;
}

export interface CashflowAuditRecord extends Record<string, unknown> {
  id?: string;
  status?: string;
  backup?: string | null;
}

export interface CashflowLedger extends Record<string, unknown> {
  cashflows?: Record<string, CashflowAuditRecord>;
  distinctInterestIntents?: Record<string, Record<string, unknown> & { status?: string; candidate?: unknown; backup?: string; id?: string; verifiedAt?: string }>;
}

export type CashflowAction =
  | { action: 'review'; reason: string; [key: string]: unknown }
  | { action: 'existing'; id: string; counterpartId?: string; ownedPostingDate?: boolean; [key: string]: unknown }
  | { action: 'create'; payeeAction?: 'create' | 'existing'; label?: string; [key: string]: unknown };

export interface CashflowApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  createPayee(input: { name: string }): Promise<string | null | undefined>;
  addTransactions(account: string, rows: Array<Record<string, unknown>>, options: { runTransfers: boolean; learnCategories: false }): Promise<void>;
  getTransactions(account: string, startDate: string, endDate: string): Promise<CashflowTransaction[]>;
}

export interface CashflowPorts {
  budgets: Readonly<Record<string, { syncId: string }>>;
  connect(syncId: string): Promise<{ api: CashflowApi }>;
  snapshot(api: CashflowApi): Promise<CashflowSnapshot>;
  backup(api: CashflowApi, currency: string, before: CashflowSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<CashflowLedger>;
  requireRun(): Promise<CashflowLedger>;
  save(ledger: CashflowLedger): Promise<void>;
  equal(actual: unknown, expected: unknown, message?: string): void;
  same(actual: unknown, expected: unknown): boolean;
  notes(candidate: CashflowCandidate): string;
  classify(candidate: CashflowCandidate, snapshot: CashflowSnapshot, ledger?: CashflowLedger, readbackId?: string | null): CashflowAction;
}

export async function cashflow(
  candidate: CashflowCandidate,
  commit: boolean,
  ports: CashflowPorts,
): Promise<Record<string, unknown>> {
  const c = candidate;
  const { connect, snapshot, backup, requireRun, readState, save, json, equal } = ports;
  assert(ports.budgets[c.currency], 'Unsupported budget');
  let lease = commit ? await requireRun() : await readState();
  if (lease.cashflows?.[c.sourceId]?.status === 'superseded-duplicate') {
    return { action: 'review', reason: 'Source superseded by an audited duplicate retirement', candidate: c };
  }

  let { api } = await connect(ports.budgets[c.currency].syncId);
  let before: CashflowSnapshot;
  let action: CashflowAction;
  let id: string | undefined;
  let dir: string | undefined;
  let createdPayeeId: string | undefined;
  try {
    before = await snapshot(api);
    action = ports.classify(c, before, lease);
    if (action.action === 'review' || !commit) return { ...action, candidate: c };

    if (action.action === 'existing') id = action.id;
    else {
      dir = await backup(api, c.currency, before);
      await json(`${dir}/cashflow.json`, c);
      await api.sync();
      const current = await snapshot(api);
      equal(current, before, 'Budget changed before cashflow');
      equal(ports.classify(c, current, await requireRun()), action, 'Cashflow preview changed');

      let payee = c.type === 'transfer'
        ? before.payees.find(p => p.transfer_acct === c.destination)?.id
        : before.payees.find(p => p.name === c.payeeName && !p.transfer_acct)?.id;
      if (!payee && action.payeeAction === 'create') {
        payee = await api.createPayee({ name: c.payeeName! }) ?? undefined;
        assert(payee, 'Payee creation returned no ID');
        createdPayeeId = payee;
      }
      assert(payee, 'Payee must exist or be created');

      if (c.distinctVerifiedStatementIncome) {
        lease = await requireRun();
        lease.distinctInterestIntents ??= {};
        assert(!lease.distinctInterestIntents[c.sourceId], 'Interest intent exists');
        lease.distinctInterestIntents![c.sourceId] = { status: 'pending', candidate: c, backup: dir };
        await save(lease);
        await requireRun();
      }

      await api.addTransactions(c.account, [{
        date: c.date,
        amount: c.amount,
        payee,
        category: c.type === 'transfer' ? null : c.category,
        imported_id: c.sourceId,
        notes: ports.notes(c),
        cleared: false,
      }], { runTransfers: c.type === 'transfer', learnCategories: false });
      const found = (await api.getTransactions(c.account, c.date, c.date)).filter(x => x.imported_id === c.sourceId);
      assert.equal(found.length, 1, 'Expected unique source after writing');
      id = found[0].id;
      await api.sync();
    }
  } finally {
    await api.shutdown();
  }

  ({ api } = await connect(ports.budgets[c.currency].syncId));
  try {
    const after = await snapshot(api);
    const res = ports.classify(c, after, await requireRun(), c.distinctVerifiedStatementIncome && action!.action === 'create' ? id : null);
    assert.equal(res.action, 'existing', 'Independent readback failed');
    assert.equal(res.id, id);
    for (const key of ['accounts', 'categories', 'rules', 'schedules']) equal(after[key], before![key], `Unrelated ${key} changed`);

    if (createdPayeeId) {
      const added = after.payees.filter(p => p.id === createdPayeeId);
      assert.equal(added.length, 1, 'New payee missing or duplicated');
      assert.equal(added[0].name, c.payeeName, 'New payee name changed');
      assert(!added[0].transfer_acct, 'Unexpected transfer payee');
      equal(after.payees.filter(p => p.id !== createdPayeeId), before!.payees, 'Other payees changed');
    } else equal(after.payees, before!.payees, 'Unrelated payees changed');

    const byId = new Map(after.transactions.map(transaction => [transaction.id, transaction]));
    for (const transaction of before!.transactions) equal(byId.get(transaction.id), transaction, 'Other transaction changed');
    assert.equal(after.transactions.length, before!.transactions.length + (action!.action === 'create' ? (c.type === 'transfer' ? 2 : 1) : 0), 'Unexpected count');
    for (const [account, balance] of Object.entries(before!.balances)) {
      let delta = 0;
      if (action!.action === 'create') {
        if (account === c.account) delta += c.amount;
        if (c.type === 'transfer' && account === c.destination) delta -= c.amount;
      }
      assert.equal(after.balances[account], balance + delta, 'Unexpected account balance');
    }

    if (action!.action === 'existing' && action!.ownedPostingDate) {
      assert(res.ownedPostingDate, 'Owned posting retry changed');
      return { action: 'existing', id, counterpartId: res.counterpartId,
        verified: true, backup: (await requireRun()).cashflows![c.sourceId].backup ?? null };
    }
    if (c.distinctVerifiedStatementIncome && action!.action === 'existing') {
      return { action: 'existing', id, verified: true, backup: (await requireRun()).cashflows![c.sourceId].backup ?? null };
    }

    if (dir) await json(`${dir}/after.json`, after);
    lease = await requireRun();
    lease.cashflows ??= {};
    const old = lease.cashflows[c.sourceId];
    lease.cashflows[c.sourceId] = {
      type: c.type, id, counterpartId: res.counterpartId ?? null, currency: c.currency, account: c.account,
      destination: c.destination ?? null, date: c.date, amount: c.amount, category: c.category ?? null,
      categoryReason: c.categoryReason ?? null,
      status: c.type === 'expense' && c.category == null ? 'review' : 'registered',
      sourceIds: c.sourceIds, driveFileIds: c.driveFileIds ?? [], evidence: c.evidence,
      counterpartyEvidence: c.counterpartyEvidence ?? null,
      distinctTransfer: c.distinctTransfer ?? null,
      distinctStatementTransfer: c.distinctStatementTransfer ?? null,
      distinctStatementExpense: c.distinctStatementExpense ?? null,
      distinctGmailStatementExpense: c.distinctGmailStatementExpense ?? null,
      distinctStatementRows: c.distinctStatementRows ?? null,
      distinctLegacyStatementExpense: c.distinctLegacyStatementExpense ?? null,
      distinctAnnotatedLegacyRows: c.distinctAnnotatedLegacyRows ?? null,
      distinctVerifiedStatementMatches: c.distinctVerifiedStatementMatches ?? null,
      distinctSameDayStatementExpense: c.distinctSameDayStatementExpense ?? null,
      distinctIdenticalStatementRows: c.distinctIdenticalStatementRows ?? null,
      distinctLegacyLineMatch: c.distinctLegacyLineMatch ?? null,
      distinctVerifiedLinePayment: c.distinctVerifiedLinePayment ?? null,
      distinctSameOriginTransfer: c.distinctSameOriginTransfer ?? null,
      distinctVerifiedStatementIncome: c.distinctVerifiedStatementIncome ?? null,
      backup: dir ?? old?.backup ?? null,
      createdPayeeId: createdPayeeId ?? old?.createdPayeeId ?? null,
      verifiedAt: new Date().toISOString(),
    };
    if (c.distinctVerifiedStatementIncome && action!.action === 'create') {
      const intent = lease.distinctInterestIntents?.[c.sourceId];
      assert(intent?.status === 'pending' && ports.same(intent.candidate, c) && intent.backup === dir, 'Interest intent changed');
      lease.distinctInterestIntents![c.sourceId] = { ...intent, status: 'complete', id, verifiedAt: lease.cashflows[c.sourceId].verifiedAt as string };
    }
    await save(lease);
    return {
      action: action!.action,
      ...(c.type === 'expense' && c.category == null ? { label: 'Actual/Review' } : {}),
      id,
      counterpartId: res.counterpartId ?? null,
      verified: true,
      backup: dir ?? old?.backup ?? null,
    };
  } finally {
    await api.shutdown();
  }
}
