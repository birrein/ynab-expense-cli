import assert from 'node:assert/strict';
import {
  classifyStatementCredit,
  equalStatementCreditValues,
  filterStatementCreditWidget,
  pendingStatementCreditConflict,
  reservedStatementCreditConflict,
  resolvedStatementCreditTransaction,
  statementCreditHash,
  statementCreditNotes,
  statementCreditExclusion,
  statementCreditResolutionNotes,
  statementCreditTextOK as textOK,
  verifyStatementCredit,
  verifyStatementCreditWidgetExclusions,
  type StatementCreditAction,
  type StatementCreditCandidate,
  type StatementCreditLedger,
  type StatementCreditResolution,
  type StatementCreditResolutionAction,
  type StatementCreditSnapshot,
  type StatementCreditTransaction,
  type StatementCreditWidget,
} from '../domain/statement-credit-policy.ts';

export interface StatementCreditApi {
  shutdown(): Promise<void>;
  sync(): Promise<void>;
  addTransactions(account: string, entries: Array<Record<string, unknown>>, options: { runTransfers: false; learnCategories: false }): Promise<void>;
  updateTransaction(id: string, changes: { category: string; notes: string }): Promise<void>;
}

export interface StatementCreditPorts {
  BUDGETS: Readonly<Record<string, { syncId: string }>>;
  expectedPlan?: string | null;
  connect(syncId: string): Promise<{ api: StatementCreditApi; rt: unknown }>;
  snapshot(api: StatementCreditApi): Promise<StatementCreditSnapshot>;
  readDashboard(api: StatementCreditApi): Promise<StatementCreditWidget[]>;
  updateWidget(rt: unknown, widget: StatementCreditWidget): Promise<void>;
  backup(api: StatementCreditApi, currency: string, before: StatementCreditSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<void>;
  readState(): Promise<StatementCreditLedger>;
  requireRun(): Promise<StatementCreditLedger>;
  save(ledger: StatementCreditLedger): Promise<void>;
}

export async function registerStatementCredit(p: StatementCreditCandidate, commit: boolean, d: StatementCreditPorts): Promise<Record<string, unknown>> {
  const BUDGETS=d.BUDGETS;
  assert(BUDGETS[p.currency], 'Unsupported currency');
  let ledger = commit ? await d.requireRun() : await d.readState();
  let { api, rt } = await d.connect(BUDGETS[p.currency].syncId);
  let before: StatementCreditSnapshot, beforeWidgets: StatementCreditWidget[], action: StatementCreditAction, backup: string, afterWidgets: StatementCreditWidget[];
  try {
    before = await d.snapshot(api);
    beforeWidgets = await d.readDashboard(api);
    const prior = ledger.statementCredits?.[p.sourceId];
    if (prior) {
      assert.equal(prior.status, 'complete', 'Pending credit requires investigation');
      equalStatementCreditValues(prior.candidate, p, 'Credit candidate conflicts with audit');
      const matches = before.transactions.filter(t => t.imported_id === p.sourceId);
      assert.equal(matches.length, 1, 'Audited credit missing or duplicated');
      assert.equal(matches[0].id, prior.id);
      const resolution = ledger.statementCreditResolutions?.[p.sourceId];
      if (resolution) {
        assert.equal(resolution.status, 'complete', 'Pending credit resolution requires investigation');
        equalStatementCreditValues(matches[0], resolvedStatementCreditTransaction(resolution.candidate as StatementCreditResolution), 'Resolved credit changed');
      } else verifyStatementCredit(p, matches[0]);
      const record = ledger.cashflows?.[p.sourceId];
      assert(record && record.type === 'credit' && record.id === prior.id && record.status === (resolution ? 'registered' : 'review')
        && record.account === p.account && record.date === p.date && record.amount === p.amount
        && record.category === (resolution ? (resolution.candidate as StatementCreditResolution).category : null) && record.verifiedAt && record.backup === prior.backup,
      'Credit ledger changed');
      if (!resolution || (resolution.candidate as StatementCreditResolution).nature === 'rebate') verifyStatementCreditWidgetExclusions(p, beforeWidgets, prior.widgetIds as string[]);
      return { action: 'existing', id: prior.id, label: resolution ? 'Actual/Registered' : 'Actual/Review', verified: true, backup: prior.backup };
    }
    action = classifyStatementCredit(p, before, ledger, beforeWidgets, BUDGETS);
    const planHash = statementCreditHash({ candidate: p, budget: before, widgets: beforeWidgets, action });
    if (!commit) return { ...action, candidate: p, planHash };
    assert.equal(d.expectedPlan, planHash, 'Preview missing or changed');
    backup = await d.backup(api, p.currency, before);
    await d.json(`${backup}/statement-credit.json`, { candidate: p, action, beforeWidgets });
    await api.sync();
    equalStatementCreditValues(await d.snapshot(api), before, 'Budget changed before credit');
    equalStatementCreditValues(await d.readDashboard(api), beforeWidgets, 'Dashboard changed before credit');
    ledger = await d.requireRun();
    equalStatementCreditValues(classifyStatementCredit(p, before, ledger, beforeWidgets, BUDGETS), action, 'Credit preview changed');
    ledger.statementCredits ??= {};
    ledger.statementCredits[p.sourceId] = { status: 'pending', stage: 'before-widgets', candidate: p, backup,
      widgetIds: action.widgetIds };
    await d.save(ledger);
    const targetIds = new Set(action.widgetIds);
    afterWidgets = beforeWidgets.map(w => targetIds.has(w.id) ? filterStatementCreditWidget(w, p) : w);
    for (const w of afterWidgets.filter(w => targetIds.has(w.id))) {
      await d.requireRun();
      await d.updateWidget(rt, w);
    }
    equalStatementCreditValues(await d.readDashboard(api), afterWidgets, 'Widget exclusions changed');
    ledger = await d.requireRun();
    ledger.statementCredits![p.sourceId].stage = 'before-credit';
    await d.save(ledger);
    await d.requireRun();
    await api.addTransactions(p.account, [{ date: p.date, amount: p.amount, payee: p.payee,
      category: null, imported_id: p.sourceId, notes: statementCreditNotes(p), cleared: false }],
    { runTransfers: false, learnCategories: false });
    await api.sync();
  } finally { await api.shutdown(); }
  ({ api } = await d.connect(BUDGETS[p.currency].syncId));
  try {
    const after = await d.snapshot(api);
    const matches = after.transactions.filter(t => t.imported_id === p.sourceId);
    assert.equal(matches.length, 1, 'Credit missing or duplicated');
    verifyStatementCredit(p, matches[0]);
    for (const key of ['accounts', 'categories', 'payees', 'rules', 'schedules']) equalStatementCreditValues(after[key], before[key], `Unrelated ${key} changed`);
    assert.equal(after.transactions.length, before.transactions.length + 1, 'Unexpected transaction count');
    const byId = new Map(after.transactions.map(t => [t.id, t]));
    assert.equal(byId.size, after.transactions.length, 'Duplicate IDs');
    for (const old of before.transactions) equalStatementCreditValues(byId.get(old.id), old, 'Unrelated transaction changed');
    equalStatementCreditValues(Object.keys(after.balances).sort(), Object.keys(before.balances).sort(), 'Accounts changed');
    for (const [id, balance] of Object.entries(before.balances)) {
      assert.equal(after.balances[id], balance + (id === p.account ? p.amount : 0), 'Unexpected balance');
    }
    equalStatementCreditValues(await d.readDashboard(api), afterWidgets!, 'Dashboard changed');
    verifyStatementCreditWidgetExclusions(p, afterWidgets!, action!.widgetIds);
    await d.json(`${backup!}/after.json`, after);
    ledger = await d.requireRun();
    assert.equal(ledger.statementCredits?.[p.sourceId]?.status, 'pending');
    assert.equal(ledger.statementCredits[p.sourceId].stage, 'before-credit');
    equalStatementCreditValues(ledger.statementCredits[p.sourceId].candidate, p, 'Credit intent changed');
    ledger.statementCredits[p.sourceId] = { ...ledger.statementCredits[p.sourceId], status: 'complete',
      stage: 'verified', id: matches[0].id, verifiedAt: new Date().toISOString() };
    ledger.cashflows ??= {};
    ledger.cashflows[p.sourceId] = { type: 'credit', id: matches[0].id, currency: p.currency,
      account: p.account, date: p.date, amount: p.amount, category: null, categoryReason: p.categoryReason,
      status: 'review', sourceIds: [], driveFileIds: [p.statementId], evidence: p.evidence,
      verifiedAt: new Date().toISOString(), backup };
    await d.save(ledger);
    return { action: 'create', id: matches[0].id, label: 'Actual/Review', verified: true, backup };
  } finally { await api.shutdown(); }
}

export async function resolveStatementCredit(p: StatementCreditResolution, commit: boolean, d: StatementCreditPorts): Promise<Record<string, unknown>> {
  const BUDGETS=d.BUDGETS;
  equalStatementCreditValues(Object.keys(p).sort(), ['statementCreditResolution', 'currency', 'sourceId', 'oldTransaction',
    'category', 'nature', 'evidence', 'oldText', 'newText'].sort(), 'Unexpected fields');
  assert.equal(p.statementCreditResolution, true);
  assert(BUDGETS[p.currency] && ['rebate', 'income'].includes(p.nature) && textOK(p.evidence, 30), 'Incomplete evidence');
  let ledger = commit ? await d.requireRun() : await d.readState();
  let { api, rt } = await d.connect(BUDGETS[p.currency].syncId);
  let before: StatementCreditSnapshot, beforeWidgets: StatementCreditWidget[], afterWidgets: StatementCreditWidget[], action: StatementCreditResolutionAction, dir: string;
  const inspect = (s: StatementCreditSnapshot, widgets: StatementCreditWidget[], l: StatementCreditLedger): StatementCreditResolutionAction => {
    const original = l.statementCredits?.[p.sourceId], record = l.cashflows?.[p.sourceId];
    assert(original?.status === 'complete' && original.id === p.oldTransaction?.id, 'Original credit audit missing');
    assert((original.candidate as StatementCreditCandidate).currency === p.currency && (original.candidate as StatementCreditCandidate).sourceId === p.sourceId, 'Credit source mismatch');
    verifyStatementCredit(original.candidate as StatementCreditCandidate, p.oldTransaction);
    assert(s.accounts.some(a => a.id === p.oldTransaction.account && !a.closed && !a.offbudget), 'Account unavailable');
    assert(s.categories.some(c => c.id === p.category && !c.hidden && Boolean(c.is_income) === (p.nature === 'income')), 'Category conflicts with nature');
    const prior = l.statementCreditResolutions?.[p.sourceId];
    if (prior) {
      assert.equal(prior.status, 'complete', 'Pending credit resolution requires investigation');
      equalStatementCreditValues(prior.candidate, p, 'Resolution audit conflict');
      equalStatementCreditValues(s.transactions.find(t => t.id === original.id), resolvedStatementCreditTransaction(p), 'Resolved credit changed');
      assert(record?.status === 'registered' && record.category === p.category && record.id === original.id, 'Resolution ledger changed');
      if (p.nature === 'rebate') verifyStatementCreditWidgetExclusions(original.candidate as StatementCreditCandidate, widgets, original.widgetIds as string[]);
      else for (const id of original.widgetIds as string[]) {
        const w = widgets.find(x => x.id === id);
        assert(w && !(w.meta?.conditions ?? []).some(c => JSON.stringify(c) === JSON.stringify(statementCreditExclusion(original.candidate as StatementCreditCandidate))), 'Income widget unavailable or remains excluded');
      }
      return { action: 'existing', id: original.id };
    }
    assert(!pendingStatementCreditConflict(l), 'Pending credit requires investigation');
    assert(record?.status === 'review' && record.id === original.id && record.category === null
      && record.backup === original.backup && record.verifiedAt, 'Credit ledger changed');
    equalStatementCreditValues(s.transactions.filter(t => t.id === original.id), [p.oldTransaction], 'Credit changed');
    verifyStatementCreditWidgetExclusions(original.candidate as StatementCreditCandidate, widgets, original.widgetIds as string[]);
    statementCreditResolutionNotes(p);
    return { action: 'resolve', id: original.id, category: p.category, nature: p.nature, widgetIds: original.widgetIds as string[] };
  };
  try {
    before = await d.snapshot(api); beforeWidgets = await d.readDashboard(api);
    action = inspect(before, beforeWidgets, ledger);
    if (action.action === 'existing') return { ...action, verified: true, backup: ledger.statementCreditResolutions![p.sourceId].backup };
    const planHash = statementCreditHash({ candidate: p, budget: before, widgets: beforeWidgets, action });
    if (!commit) return { ...action, candidate: p, planHash };
    assert.equal(d.expectedPlan, planHash, 'Preview missing or changed');
    const resolveAction = action as Extract<StatementCreditResolutionAction, { action: 'resolve' }>;
    dir = await d.backup(api, p.currency, before);
    await d.json(`${dir}/statement-credit-resolution.json`, { candidate: p, action, beforeWidgets });
    await api.sync(); equalStatementCreditValues(await d.snapshot(api), before, 'Budget changed before resolution');
    equalStatementCreditValues(await d.readDashboard(api), beforeWidgets, 'Dashboard changed before resolution');
    ledger = await d.requireRun(); equalStatementCreditValues(inspect(before, beforeWidgets, ledger), action, 'Resolution preview changed');
    ledger.statementCreditResolutions ??= {};
    ledger.statementCreditResolutions[p.sourceId] = { status: 'pending', candidate: p, backup: dir, stage: 'before-transaction' };
    await d.save(ledger);
    await d.requireRun();
    await api.updateTransaction(p.oldTransaction.id, { category: p.category, notes: statementCreditResolutionNotes(p) });
    const creditCandidate = ledger.statementCredits![p.sourceId].candidate as StatementCreditCandidate;
    afterWidgets = p.nature === 'rebate' ? beforeWidgets : beforeWidgets.map(w => resolveAction.widgetIds.includes(w.id)
      ? { ...w, meta: { ...w.meta, conditions: w.meta!.conditions!.filter(c => JSON.stringify(c) !== JSON.stringify(statementCreditExclusion(creditCandidate))) } } : w);
    ledger = await d.requireRun(); ledger.statementCreditResolutions![p.sourceId].stage = 'before-widgets'; await d.save(ledger);
    if (p.nature === 'income') for (const w of afterWidgets.filter(w => resolveAction.widgetIds.includes(w.id))) {
      await d.requireRun(); await d.updateWidget(rt, w);
    }
    await api.sync();
  } finally { await api.shutdown(); }
  ({ api } = await d.connect(BUDGETS[p.currency].syncId));
  try {
    const after = await d.snapshot(api);
    equalStatementCreditValues(after.transactions.find(t => t.id === p.oldTransaction.id), resolvedStatementCreditTransaction(p), 'Resolved transaction differs');
    const { transactions: a, ...ar } = after, { transactions: b, ...br } = before!;
    equalStatementCreditValues(ar, br, 'Unrelated budget state or balance changed'); assert.equal(a.length, b.length);
    const byId = new Map(a.map(t => [t.id, t])); assert.equal(byId.size, a.length);
    for (const t of b) if (t.id !== p.oldTransaction.id) equalStatementCreditValues(byId.get(t.id), t, 'Unrelated transaction changed');
    equalStatementCreditValues(await d.readDashboard(api), afterWidgets!, 'Dashboard changed');
    await d.json(`${dir!}/after.json`, after);
    ledger = await d.requireRun(); const intent = ledger.statementCreditResolutions?.[p.sourceId];
    assert(intent?.status === 'pending' && intent.stage === 'before-widgets', 'Resolution intent changed');
    equalStatementCreditValues(intent.candidate, p, 'Resolution intent candidate changed');
    ledger.statementCreditResolutions![p.sourceId] = { ...intent, status: 'complete', stage: 'verified', verifiedAt: new Date().toISOString() };
    ledger.cashflows![p.sourceId] = { ...ledger.cashflows![p.sourceId], category: p.category, categoryReason: null,
      status: 'registered', categoryResolutionBackup: dir! };
    await d.save(ledger);
    return { ...action!, verified: true, backup: dir! };
  } finally { await api.shutdown(); }
}
