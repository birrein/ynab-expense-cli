import assert from 'node:assert/strict';

export interface MarketplaceHeldRefundCandidate extends Record<string, unknown> {
  currency: string;
  reference: string;
  wallet: string;
  holdingName: string;
  incomeCategoryName: string;
  incomeGroup: string;
  payee: string;
  reportId: string;
  claimFileId: string;
  sale: { date: string; amount: number; sourceId: string };
  hold: { date: string; releaseDate: string; amount: number; sourceId: string; releaseSourceId: string };
  settlements: Array<{ date: string; amount: number; sourceId: string }>;
  fees: unknown[];
}

export interface MarketplaceHeldRefundSnapshot extends Record<string, unknown> {
  accounts: Array<Record<string, unknown>>;
  transactions: Array<Record<string, unknown>>;
  categories: Array<Record<string, unknown>>;
  payees: Array<Record<string, unknown>>;
  rules: unknown[];
  schedules: unknown[];
  balances: Record<string, number>;
}

export interface MarketplaceHeldRefundWidget extends Record<string, unknown> {
  id: string;
  meta?: Record<string, unknown> | null;
}

export interface MarketplaceHeldRefundAction extends Record<string, unknown> {
  action: string;
  targetWidgets: string[];
}

export interface MarketplaceHeldRefundAudit extends Record<string, unknown> {
  status: string;
  stage?: string;
  candidate?: MarketplaceHeldRefundCandidate;
  backup?: string;
  holdingId?: string;
  categoryId?: string;
  widgetsAfter?: MarketplaceHeldRefundWidget[];
  ids?: string[];
}

export interface MarketplaceHeldRefundLedger extends Record<string, unknown> {
  marketplaceHeldRefunds?: Record<string, MarketplaceHeldRefundAudit>;
}

export interface MarketplaceHeldRefundApi {
  sync(): Promise<void>;
  shutdown(): Promise<void>;
  createCategory(category: { name: string; group_id: string; is_income: true }): Promise<unknown>;
  createAccount(account: { name: string; offbudget: false; closed: false }, balance: 0): Promise<unknown>;
  getPayees(): Promise<Array<Record<string, unknown>>>;
  addTransactions(account: string, transactions: Array<Record<string, unknown>>,
    options: { runTransfers: boolean; learnCategories: false }): Promise<void>;
  closeAccount(accountId: string): Promise<void>;
}

export interface MarketplaceHeldRefundPolicy {
  classify(candidate: MarketplaceHeldRefundCandidate, snapshot: MarketplaceHeldRefundSnapshot,
    ledger: MarketplaceHeldRefundLedger, widgets: MarketplaceHeldRefundWidget[]): MarketplaceHeldRefundAction;
  hash(candidate: MarketplaceHeldRefundCandidate, state: { budget: MarketplaceHeldRefundSnapshot; widgets: MarketplaceHeldRefundWidget[] },
    action: MarketplaceHeldRefundAction): Promise<string>;
  equal(actual: unknown, expected: unknown, message: string): void;
  heldNotes(candidate: MarketplaceHeldRefundCandidate, sourceId: string): string;
  verify(candidate: MarketplaceHeldRefundCandidate, snapshot: MarketplaceHeldRefundSnapshot,
    audit: Pick<MarketplaceHeldRefundAudit, 'holdingId' | 'categoryId'>, closed: boolean): string[];
  verifyUnrelated(before: MarketplaceHeldRefundSnapshot, after: MarketplaceHeldRefundSnapshot,
    candidate: MarketplaceHeldRefundCandidate, audit: Pick<MarketplaceHeldRefundAudit, 'holdingId' | 'categoryId'>): void;
}

export interface MarketplaceHeldRefundPorts {
  budgets: Readonly<Record<string, { syncId: string }>>;
  expectedPlan?: string | null;
  policy: MarketplaceHeldRefundPolicy;
  budgetSyncId(currency: string): string;
  connect(syncId: string): Promise<{ api: MarketplaceHeldRefundApi; rt: unknown }>;
  snapshot(api: MarketplaceHeldRefundApi): Promise<MarketplaceHeldRefundSnapshot>;
  readDashboard(api: MarketplaceHeldRefundApi): Promise<MarketplaceHeldRefundWidget[]>;
  updateWidget(runtime: unknown, widget: MarketplaceHeldRefundWidget): Promise<void>;
  backup(api: MarketplaceHeldRefundApi, currency: string, before: MarketplaceHeldRefundSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<MarketplaceHeldRefundLedger>;
  requireRun(): Promise<MarketplaceHeldRefundLedger>;
  save(ledger: MarketplaceHeldRefundLedger): Promise<void>;
}

function exclusion(widget: MarketplaceHeldRefundWidget, categoryId: string): MarketplaceHeldRefundWidget {
  const meta = widget.meta ?? {};
  const conditions = (meta.conditions as Array<Record<string, unknown>> | undefined) ?? [];
  return { ...widget, meta: { ...meta, conditionsOp: 'and',
    conditions: [...conditions, { field: 'category', op: 'isNot', value: categoryId, type: 'id' }] } };
}

export async function reconstructMarketplaceHeldRefund(
  candidate: MarketplaceHeldRefundCandidate,
  commit: boolean,
  ports: MarketplaceHeldRefundPorts,
): Promise<Record<string, unknown>> {
  assert(ports.budgets[candidate.currency], 'Unsupported currency');
  let ledger = commit ? await ports.requireRun() : await ports.readState();
  let { api, rt } = await ports.connect(ports.budgetSyncId(candidate.currency));
  let before!: MarketplaceHeldRefundSnapshot;
  let beforeWidgets!: MarketplaceHeldRefundWidget[];
  let action!: MarketplaceHeldRefundAction;
  let backupPath: string | undefined;
  let holdingId: string | undefined;
  let categoryId: string | undefined;

  try {
    before = await ports.snapshot(api);
    beforeWidgets = await ports.readDashboard(api);
    const prior = ledger.marketplaceHeldRefunds?.[candidate.reference];
    if (prior) {
      assert.equal(prior.status, 'complete', 'Pending operation requires investigation');
      ports.policy.equal(prior.candidate, candidate, 'Candidate conflicts with audit');
      const ids = ports.policy.verify(candidate, before, prior, true);
      ports.policy.equal(ids, prior.ids, 'Posted identities changed');
      ports.policy.equal(beforeWidgets, prior.widgetsAfter, 'Dashboard changed since audit');
      return { action: 'existing', verified: true, holdingId: prior.holdingId, backup: prior.backup };
    }

    action = ports.policy.classify(candidate, before, ledger, beforeWidgets);
    const planHash = await ports.policy.hash(candidate, { budget: before, widgets: beforeWidgets }, action);
    if (!commit) return { ...action, candidate, planHash };

    assert.equal(ports.expectedPlan, planHash, 'Preview missing or changed');
    backupPath = await ports.backup(api, candidate.currency, before);
    await ports.json(`${backupPath}/marketplace-held-refund.json`, { candidate, action, beforeWidgets });
    await api.sync();
    ports.policy.equal(await ports.snapshot(api), before, 'Budget changed before write');
    ports.policy.equal(await ports.readDashboard(api), beforeWidgets, 'Dashboard changed before write');
    ledger = await ports.requireRun();
    ports.policy.equal(ports.policy.classify(candidate, before, ledger, beforeWidgets), action, 'Preview changed');

    ledger.marketplaceHeldRefunds ??= {};
    ledger.marketplaceHeldRefunds![candidate.reference] = {
      status: 'pending', stage: 'before-category', candidate, backup: backupPath,
    };
    await ports.save(ledger);
    await ports.requireRun();

    const createdCategoryId = await api.createCategory({ name: candidate.incomeCategoryName,
      group_id: candidate.incomeGroup, is_income: true });
    assert(typeof createdCategoryId === 'string' && createdCategoryId, 'Category not created');
    categoryId = createdCategoryId;
    ledger = await ports.requireRun();
    ledger.marketplaceHeldRefunds![candidate.reference].categoryId = categoryId;
    ledger.marketplaceHeldRefunds![candidate.reference].stage = 'before-widgets';
    await ports.save(ledger);

    const targetWidgets = new Set(action.targetWidgets);
    const widgetsAfter = beforeWidgets.map(widget => targetWidgets.has(widget.id) ? exclusion(widget, categoryId!) : widget);
    for (const widget of widgetsAfter.filter(item => targetWidgets.has(item.id))) {
      await ports.requireRun();
      await ports.updateWidget(rt, widget);
    }
    ports.policy.equal(await ports.readDashboard(api), widgetsAfter, 'Dashboard filter verification failed');
    ledger = await ports.requireRun();
    ledger.marketplaceHeldRefunds![candidate.reference].widgetsAfter = widgetsAfter;
    ledger.marketplaceHeldRefunds![candidate.reference].stage = 'before-account';
    await ports.save(ledger);
    await ports.requireRun();

    const createdHoldingId = await api.createAccount({ name: candidate.holdingName, offbudget: false, closed: false }, 0);
    assert(typeof createdHoldingId === 'string' && createdHoldingId, 'Holding account not created');
    holdingId = createdHoldingId;
    ledger = await ports.requireRun();
    ledger.marketplaceHeldRefunds![candidate.reference].holdingId = holdingId;
    ledger.marketplaceHeldRefunds![candidate.reference].stage = 'before-posting';
    await ports.save(ledger);

    const transferPayees = (await api.getPayees()).filter(payee => payee.transfer_acct === holdingId);
    assert.equal(transferPayees.length, 1);
    for (const entry of [candidate.sale, ...candidate.settlements]) {
      await ports.requireRun();
      await api.addTransactions(candidate.wallet, [{ date: entry.date, amount: entry.amount, payee: candidate.payee,
        category: categoryId, imported_id: entry.sourceId, notes: ports.policy.heldNotes(candidate, entry.sourceId), cleared: false }],
      { runTransfers: false, learnCategories: false });
    }
    for (const entry of [
      { date: candidate.hold.date, amount: -candidate.hold.amount, sourceId: candidate.hold.sourceId },
      { date: candidate.hold.releaseDate, amount: candidate.hold.amount, sourceId: candidate.hold.releaseSourceId },
    ]) {
      await ports.requireRun();
      await api.addTransactions(candidate.wallet, [{ date: entry.date, amount: entry.amount, payee: transferPayees[0].id,
        category: null, imported_id: entry.sourceId, notes: ports.policy.heldNotes(candidate, entry.sourceId), cleared: false }],
      { runTransfers: true, learnCategories: false });
    }
    await api.sync();
  } finally {
    await api.shutdown();
  }

  ({ api, rt } = await ports.connect(ports.budgetSyncId(candidate.currency)));
  let ids: string[];
  try {
    const middle = await ports.snapshot(api);
    const auditIdentity = { holdingId: holdingId!, categoryId: categoryId! };
    ids = ports.policy.verify(candidate, middle, auditIdentity, false);
    ports.policy.verifyUnrelated(before, middle, candidate, auditIdentity);
    ports.policy.equal(await ports.readDashboard(api), ledger.marketplaceHeldRefunds![candidate.reference].widgetsAfter,
      'Dashboard changed');
    await ports.json(`${backupPath!}/before-close.json`, middle);

    ledger = await ports.requireRun();
    assert.equal(ledger.marketplaceHeldRefunds?.[candidate.reference]?.stage, 'before-posting');
    ledger.marketplaceHeldRefunds![candidate.reference].stage = 'verified-before-close';
    ledger.marketplaceHeldRefunds![candidate.reference].ids = ids;
    await ports.save(ledger);
    await ports.requireRun();
    await api.closeAccount(holdingId!);
    await api.sync();
  } finally {
    await api.shutdown();
  }

  ({ api, rt } = await ports.connect(ports.budgetSyncId(candidate.currency)));
  try {
    const after = await ports.snapshot(api);
    const auditIdentity = { holdingId: holdingId!, categoryId: categoryId! };
    const finalIds = ports.policy.verify(candidate, after, auditIdentity, true);
    ports.policy.equal(finalIds, ids, 'Posted identities changed');
    ports.policy.verifyUnrelated(before, after, candidate, auditIdentity);
    ports.policy.equal(await ports.readDashboard(api), ledger.marketplaceHeldRefunds![candidate.reference].widgetsAfter,
      'Dashboard changed');
    await ports.json(`${backupPath!}/after.json`, after);

    ledger = await ports.requireRun();
    assert.equal(ledger.marketplaceHeldRefunds?.[candidate.reference]?.stage, 'verified-before-close');
    ports.policy.equal(ledger.marketplaceHeldRefunds![candidate.reference].candidate, candidate, 'Pending candidate changed');
    ledger.marketplaceHeldRefunds![candidate.reference] = {
      ...ledger.marketplaceHeldRefunds![candidate.reference], status: 'complete', stage: 'verified', ids,
      verifiedAt: new Date().toISOString(),
    };
    await ports.save(ledger);
    return { action: 'reconstruct', verified: true, holdingId, categoryId, ids, backup: backupPath };
  } finally {
    await api.shutdown();
  }
}
