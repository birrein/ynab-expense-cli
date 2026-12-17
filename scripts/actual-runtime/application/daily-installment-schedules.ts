import assert from 'node:assert/strict';
import {
  BUDGETS,
  classifyInstallmentPlan,
  classifyRemainingInstallmentPlan,
  classifyRemainingInstallmentsPlan,
  classifyScheduleAmendment,
  classifyScheduleNotesAmendment,
  installmentScheduleName,
  validateInstallmentPlan,
  validateRemainingInstallmentPlan,
  validateRemainingInstallmentsPlan,
  validateScheduleAmendment,
  validateScheduleNotesAmendment,
} from '../domain/daily-policy.ts';

type Currency = keyof typeof BUDGETS;
type InstallmentPlan = Parameters<typeof validateInstallmentPlan>[0];
type RemainingInstallmentPlan = Parameters<typeof validateRemainingInstallmentPlan>[0];
type RemainingInstallmentsPlan = Parameters<typeof validateRemainingInstallmentsPlan>[0];
type ScheduleAmendment = Parameters<typeof validateScheduleAmendment>[0];
type ScheduleNotesAmendment = Parameters<typeof validateScheduleNotesAmendment>[0];
type Schedule = {
  id: string; name?: string; account?: string; date?: string; amount?: number;
  amountOp?: string; posts_transaction?: boolean; rule?: string; payee?: string;
};
type RuleCondition = { field: string; value?: string | number; op?: string; type?: string };
type RuleAction = { op: string; field?: string | null; value?: string | number; type?: string };
type Rule = {
  id: string; stage?: null; tombstone?: boolean; conditionsOp?: string;
  conditions?: RuleCondition[]; actions?: RuleAction[];
};
// These views are only used for legacy readback assertions. Keep their expressions
// verbatim: Node exposes the source in generated AssertionError messages.
type RuleReadback = Rule & { actions: RuleAction[] };
type InstallmentRuleReadback = Omit<Rule, 'actions'> & { actions: Array<RuleAction & { value: string }> };
type Payee = { id: string; name: string; transfer_acct?: string | null };
type Account = { id: string; closed?: boolean; offbudget?: boolean; [key: string]: unknown };
type Category = { id: string; hidden?: boolean; [key: string]: unknown };
type Transaction = { id: string; [key: string]: unknown };
export interface DailyInstallmentSnapshot {
  accounts: Account[];
  categories: Category[];
  payees: Payee[];
  transactions: Transaction[];
  schedules: Schedule[];
  rules: Rule[];
  balances: Record<string, number>;
}
export interface DailyInstallmentApi {
  shutdown(): Promise<void>;
  sync(): Promise<unknown>;
  createPayee(input: { name: string }): Promise<string>;
  createSchedule(input: {
    name: string; posts_transaction: false; payee: string; account: string;
    amount: number; amountOp: 'is'; date: string;
  }): Promise<string>;
  getSchedules(): Promise<Schedule[]>;
  updateRule(rule: Rule): Promise<unknown>;
  updateSchedule(id: string, changes: { name: string; amount: number }, transfer: false): Promise<unknown>;
}
export interface DailyInstallmentBudget { syncId: string }
export interface DailyInstallmentLedger {
  records: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}
export interface DailyInstallmentDependencies {
  BUDGETS: Readonly<Record<Currency, DailyInstallmentBudget>>;
  connect(syncId: string): Promise<{ api: DailyInstallmentApi }>;
  snapshot(api: DailyInstallmentApi): Promise<DailyInstallmentSnapshot>;
  backup(api: DailyInstallmentApi, currency: Currency, before: DailyInstallmentSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<unknown>;
  requireRun(): Promise<DailyInstallmentLedger>;
  save(ledger: DailyInstallmentLedger): Promise<unknown>;
  equal(actual: unknown, expected: unknown, message: string): void;
}

function validateLive(candidate: { account: string; category: string }, snapshot: DailyInstallmentSnapshot): void {
  assert(snapshot.accounts.some(account => account.id === candidate.account && !account.closed && !account.offbudget), 'Account missing/closed/offbudget');
  assert(snapshot.categories.some(category => category.id === candidate.category && !category.hidden), 'Unknown/hidden category');
}

function installmentRule(schedule: Schedule & { rule: string; payee: string }, plan: { account: string; category: string }, installment: { date: string; amount: number; notes: string }): Rule {
  return {
    id: schedule.rule, stage: null, conditionsOp: 'and', conditions: [
      { op: 'is', field: 'payee', value: schedule.payee, type: 'id' },
      { op: 'is', field: 'account', value: plan.account, type: 'id' },
      { op: 'isapprox', field: 'date', value: installment.date, type: 'date' },
      { op: 'is', field: 'amount', value: installment.amount, type: 'number' },
    ], actions: [
      { op: 'link-schedule', field: null, value: schedule.id, type: 'id' },
      { op: 'set', field: 'notes', value: installment.notes, type: 'string' },
      { op: 'set', field: 'category', value: plan.category, type: 'id' },
    ],
  };
}

export function createDailyInstallmentOperations(d: DailyInstallmentDependencies) {
  async function installmentFinancial(p: InstallmentPlan, commit: boolean) {
    validateInstallmentPlan(p); let lease = commit ? await d.requireRun() : null;
    let { api } = await d.connect(d.BUDGETS[p.currency].syncId), before: DailyInstallmentSnapshot, dir: string | undefined, action: ReturnType<typeof classifyInstallmentPlan>, payeeId: string | undefined, scheduleIds: string[] = [], ruleIds: string[] = [];
    try {
      before = await d.snapshot(api); validateLive({ account: p.account, category: p.category }, before);
      action = classifyInstallmentPlan(p, before.schedules);
      if (action.action === 'review' || action.action === 'existing') return { ...action, candidate: p };
      if (!commit) return { ...action, candidate: p };
      dir = await d.backup(api, p.currency, before);
      payeeId = before.payees.find(x => x.name.toLowerCase() === p.payeeName.toLowerCase() && !x.transfer_acct)?.id;
      if (!payeeId) payeeId = await api.createPayee({ name: p.payeeName });
      for (const installment of p.installments) {
        const name = installmentScheduleName(p, installment), scheduleId = await api.createSchedule({ name, posts_transaction: false, payee: payeeId, account: p.account, amount: installment.amount, amountOp: 'is', date: installment.date });
        scheduleIds.push(scheduleId);
        const created = (await api.getSchedules()).find(x => x.id === scheduleId); assert(created?.rule, `Missing rule for schedule ${scheduleId}`);
        const notes = `${p.notes}; cuota ${installment.number}/${installment.total}; cargo futuro ${installment.date}`;
        await api.updateRule(installmentRule({ ...created, rule: created.rule, payee: payeeId }, p, { ...installment, notes })); ruleIds.push(created.rule);
      }
      await api.sync();
    } finally { await api.shutdown(); }
    ({ api } = await d.connect(d.BUDGETS[p.currency].syncId));
    try {
      const after = await d.snapshot(api), freshSchedules = p.installments.map(installment => {
        const name = installmentScheduleName(p, installment), matches = after.schedules.filter(schedule => schedule.name === name);
        assert.equal(matches.length, 1, `Expected one readback schedule ${name}`); return matches[0];
      });
      assert.equal(after.transactions.length, before.transactions.length, 'Future schedules must not create posted transactions');
      for (const key of ['accounts', 'categories'] as const) d.equal(after[key], before[key], `Unrelated ${key} changed`);
      const beforePayeeIds = new Set(before.payees.map(payee => payee.id));
      for (const payee of after.payees) if (beforePayeeIds.has(payee.id)) d.equal(payee, before.payees.find(item => item.id === payee.id), `Unrelated payee changed ${payee.id}`);
      assert.equal(after.schedules.length, before.schedules.length + p.installments.length, 'Unexpected schedule count');
      assert.equal(after.rules.length, before.rules.length + p.installments.length, 'Unexpected rule count');
      for (const [index, schedule] of freshSchedules.entries()) {
        const installment = p.installments[index]; assert.equal(schedule.account, p.account); assert.equal(schedule.payee, payeeId);
        assert.equal(schedule.amount, installment.amount); assert.equal(schedule.date, installment.date); assert.equal(schedule.amountOp, 'is'); assert.equal(schedule.posts_transaction, false);
        assert.equal(scheduleIds[index], schedule.id); assert.equal(ruleIds[index], schedule.rule);
        const rule = after.rules.find(item => item.id === schedule.rule) as InstallmentRuleReadback | undefined; assert(rule, 'Missing rule readback');
        assert(rule.actions.some(a=>a.op==='link-schedule'&&a.value===schedule.id));
        assert(rule.actions.some(a=>a.op==='set'&&a.field==='category'&&a.value===p.category));
        assert(rule.actions.some(a=>a.op==='set'&&a.field==='notes'&&a.value.includes(`cuota ${installment.number}/${installment.total}`)));
      }
      for (const [id, balance] of Object.entries(before.balances)) assert.equal(after.balances[id], balance, 'Future schedules must not change balances');
      if (dir) await d.json(dir + '/after.json', after);
      lease = await d.requireRun(); const record: Record<string, unknown> = { transactionId: null, scheduleIds, ruleIds, currency: p.currency, account: p.account, date: p.purchaseDate, amount: p.originalTotal, payee: p.payeeName, category: p.category, sourceIds: p.sourceIds, status: 'registered', reason: `3 cuotas futuras; redondeo explícito de ${p.roundingAdjustment / 100} CLP`, verifiedAt: new Date().toISOString(), backup: dir ?? null };
      for (const id of p.sourceIds) lease.records[id] = record;
      await d.save(lease); return { ...action, ids: scheduleIds, scheduleIds, ruleIds, label: 'Actual/Registered', verified: true, backup: dir, roundingAdjustment: p.roundingAdjustment };
    } finally { await api.shutdown(); }
  }

  async function remainingInstallmentFinancial(p: RemainingInstallmentPlan, commit: boolean) {
    validateRemainingInstallmentPlan(p); let lease = commit ? await d.requireRun() : null;
    let { api } = await d.connect(d.BUDGETS[p.currency].syncId), before: DailyInstallmentSnapshot, dir: string | undefined, action: ReturnType<typeof classifyRemainingInstallmentPlan>, payeeId: string | undefined, scheduleId: string | undefined, ruleId: string | undefined;
    try {
      before = await d.snapshot(api); validateLive({ account: p.account, category: p.category }, before); action = classifyRemainingInstallmentPlan(p, before.schedules);
      if (action.action === 'review' || action.action === 'existing') return { ...action, candidate: p };
      if (!commit) return { ...action, candidate: p };
      dir = await d.backup(api, p.currency, before); payeeId = before.payees.find(x => x.name.toLowerCase() === p.payeeName.toLowerCase() && !x.transfer_acct)?.id;
      if (!payeeId) payeeId = await api.createPayee({ name: p.payeeName });
      const name = installmentScheduleName(p, p.installment);
      scheduleId = await api.createSchedule({ name, posts_transaction: false, payee: payeeId, account: p.account, amount: p.installment.amount, amountOp: 'is', date: p.installment.date });
      const created = (await api.getSchedules()).find(x => x.id === scheduleId); assert(created?.rule, `Missing rule for schedule ${scheduleId}`);
      const notes = `${p.notes}; cuota ${p.installment.number}/${p.installment.total}; cargo futuro ${p.installment.date}`;
      await api.updateRule(installmentRule({ ...created, rule: created.rule, payee: payeeId }, p, { ...p.installment, notes })); ruleId = created.rule; await api.sync();
    } finally { await api.shutdown(); }
    ({ api } = await d.connect(d.BUDGETS[p.currency].syncId));
    try {
      const after = await d.snapshot(api), name = installmentScheduleName(p, p.installment), fresh = after.schedules.filter(schedule => schedule.name === name);
      assert.equal(fresh.length, 1, `Expected one readback schedule ${name}`); const schedule = fresh[0];
      assert.equal(scheduleId, schedule.id); assert.equal(schedule.account, p.account); assert.equal(schedule.payee, payeeId); assert.equal(schedule.amount, p.installment.amount); assert.equal(schedule.date, p.installment.date); assert.equal(schedule.amountOp, 'is'); assert.equal(schedule.posts_transaction, false); assert.equal(schedule.rule, ruleId);
      const rule = after.rules.find(item => item.id === ruleId) as InstallmentRuleReadback | undefined; assert(rule, 'Missing rule readback');
      assert(rule.actions.some(a=>a.op==='link-schedule'&&a.value===scheduleId)); assert(rule.actions.some(a=>a.op==='set'&&a.field==='category'&&a.value===p.category));
      assert(rule.actions.some(a=>a.op==='set'&&a.field==='notes'&&a.value.includes(`cuota ${p.installment.number}/${p.installment.total}`)));
      assert.equal(after.transactions.length, before.transactions.length, 'Future installment must not create a posted transaction');
      for (const key of ['accounts', 'categories'] as const) d.equal(after[key], before[key], `Unrelated ${key} changed`);
      const beforePayeeIds = new Set(before.payees.map(payee => payee.id)); for (const payee of after.payees) if (beforePayeeIds.has(payee.id)) d.equal(payee, before.payees.find(item => item.id === payee.id), `Unrelated payee changed ${payee.id}`);
      for (const item of before.transactions) d.equal(after.transactions.find(candidate => candidate.id === item.id), item, 'Transaction changed while creating future installment ' + item.id);
      for (const item of before.schedules) d.equal(after.schedules.find(candidate => candidate.id === item.id), item, 'Unrelated schedule changed ' + item.id);
      for (const item of before.rules) if (item.id !== ruleId) d.equal(after.rules.find(candidate => candidate.id === item.id), item, 'Unrelated rule changed ' + item.id);
      assert.equal(after.schedules.length, before.schedules.length + 1, 'Unexpected schedule count'); assert.equal(after.rules.length, before.rules.length + 1, 'Unexpected rule count');
      for (const [id, balance] of Object.entries(before.balances)) assert.equal(after.balances[id], balance, 'Future installment changed balance ' + id);
      if (dir) await d.json(dir + '/after.json', after);
      lease = await d.requireRun(); const record: Record<string, unknown> = { transactionId: null, scheduleIds: [scheduleId], ruleIds: [ruleId], currency: p.currency, account: p.account, date: p.purchaseDate, amount: p.originalTotal, payee: p.payeeName, category: p.category, sourceIds: p.sourceIds, status: 'registered', reason: `Cuota ${p.installment.number}/${p.installment.total} pendiente creada como cargo futuro; suma exacta del gasto tarjeta CLP${Math.abs(p.originalTotal) / 100}`, installment: p.installment, billedInstallments: p.billedInstallments, verifiedAt: new Date().toISOString(), backup: dir ?? null };
      for (const id of p.sourceIds) lease.records[id] = record;
      await d.save(lease); return { ...action, ids: [scheduleId], scheduleIds: [scheduleId], ruleIds: [ruleId], label: 'Actual/Registered', verified: true, backup: dir };
    } finally { await api.shutdown(); }
  }

  async function remainingInstallmentsFinancial(p: RemainingInstallmentsPlan, commit: boolean) {
    validateRemainingInstallmentsPlan(p); let lease = commit ? await d.requireRun() : null;
    let { api } = await d.connect(d.BUDGETS[p.currency].syncId), before: DailyInstallmentSnapshot, dir: string | undefined, action: ReturnType<typeof classifyRemainingInstallmentsPlan>, payeeId: string | undefined, scheduleIds: string[] = [], ruleIds: string[] = [];
    try {
      before = await d.snapshot(api); validateLive({ account: p.account, category: p.category }, before); action = classifyRemainingInstallmentsPlan(p, before.schedules);
      if (action.action === 'review' || action.action === 'existing') return { ...action, candidate: p };
      if (!commit) return { ...action, candidate: p };
      dir = await d.backup(api, p.currency, before); payeeId = before.payees.find(x => x.name.toLowerCase() === p.payeeName.toLowerCase() && !x.transfer_acct)?.id;
      if (!payeeId) payeeId = await api.createPayee({ name: p.payeeName });
      for (const installment of p.futureInstallments) {
        const name = installmentScheduleName(p, installment), scheduleId = await api.createSchedule({ name, posts_transaction: false, payee: payeeId, account: p.account, amount: installment.amount, amountOp: 'is', date: installment.date }); scheduleIds.push(scheduleId);
        const created = (await api.getSchedules()).find(x => x.id === scheduleId); assert(created?.rule, `Missing rule for schedule ${scheduleId}`);
        const notes = `${p.notes}; cuota ${installment.number}/${installment.total}; cargo futuro ${installment.date}`;
        await api.updateRule(installmentRule({ ...created, rule: created.rule, payee: payeeId }, p, { ...installment, notes })); ruleIds.push(created.rule);
      }
      await api.sync();
    } finally { await api.shutdown(); }
    ({ api } = await d.connect(d.BUDGETS[p.currency].syncId));
    try {
      const after = await d.snapshot(api), freshSchedules = p.futureInstallments.map(installment => {
        const name = installmentScheduleName(p, installment), matches = after.schedules.filter(schedule => schedule.name === name); assert.equal(matches.length, 1, `Expected one readback schedule ${name}`); return matches[0];
      });
      assert.equal(after.transactions.length, before.transactions.length, 'Future installments must not create posted transactions');
      for (const key of ['accounts', 'categories'] as const) d.equal(after[key], before[key], `Unrelated ${key} changed`);
      const beforePayeeIds = new Set(before.payees.map(payee => payee.id)); for (const payee of after.payees) if (beforePayeeIds.has(payee.id)) d.equal(payee, before.payees.find(item => item.id === payee.id), `Unrelated payee changed ${payee.id}`);
      assert.equal(after.schedules.length, before.schedules.length + p.futureInstallments.length, 'Unexpected schedule count'); assert.equal(after.rules.length, before.rules.length + p.futureInstallments.length, 'Unexpected rule count');
      for (const [index, schedule] of freshSchedules.entries()) {
        const installment = p.futureInstallments[index]; assert.equal(schedule.account, p.account); assert.equal(schedule.payee, payeeId); assert.equal(schedule.amount, installment.amount); assert.equal(schedule.date, installment.date); assert.equal(schedule.amountOp, 'is'); assert.equal(schedule.posts_transaction, false); assert.equal(scheduleIds[index], schedule.id); assert.equal(ruleIds[index], schedule.rule);
        const rule = after.rules.find(item => item.id === schedule.rule) as InstallmentRuleReadback | undefined; assert(rule, 'Missing rule readback');
        assert(rule.actions.some(a=>a.op==='link-schedule'&&a.value===schedule.id)); assert(rule.actions.some(a=>a.op==='set'&&a.field==='category'&&a.value===p.category));
        assert(rule.actions.some(a=>a.op==='set'&&a.field==='notes'&&a.value.includes(`cuota ${installment.number}/${installment.total}`)));
      }
      for (const [id, balance] of Object.entries(before.balances)) assert.equal(after.balances[id], balance, 'Future installments changed balance ' + id);
      if (dir) await d.json(dir + '/after.json', after);
      lease = await d.requireRun(); const record: Record<string, unknown> = { transactionId: null, scheduleIds, ruleIds, currency: p.currency, account: p.account, date: p.purchaseDate, amount: p.originalTotal, payee: p.payeeName, category: p.category, sourceIds: p.sourceIds, status: 'registered', reason: `Cuotas futuras ${p.futureInstallments.map(item => `${String(item.number).padStart(2, '0')}/${String(item.total).padStart(2, '0')}`).join(', ')}; suma exacta del gasto tarjeta CLP${Math.abs(p.originalTotal) / 100}`, installments: p.futureInstallments, billedInstallments: p.billedInstallments, verifiedAt: new Date().toISOString(), backup: dir ?? null };
      for (const id of p.sourceIds) lease.records[id] = record;
      await d.save(lease); return { ...action, ids: scheduleIds, scheduleIds, ruleIds, label: 'Actual/Registered', verified: true, backup: dir };
    } finally { await api.shutdown(); }
  }

  async function scheduleAmendmentFinancial(p: ScheduleAmendment, commit: boolean) {
    validateScheduleAmendment(p); let lease = commit ? await d.requireRun() : null;
    let { api } = await d.connect(d.BUDGETS[p.currency].syncId), before: DailyInstallmentSnapshot, dir: string | undefined, action: ReturnType<typeof classifyScheduleAmendment>;
    try {
      before = await d.snapshot(api); action = classifyScheduleAmendment(p, before.schedules, before.rules as Parameters<typeof classifyScheduleAmendment>[2]);
      if (action.action === 'review') return { ...action, candidate: p }; if (!commit) return { ...action, candidate: p };
      dir = await d.backup(api, p.currency, before); const rule = before.rules.find(item => item.id === p.ruleId); assert(rule, 'Target rule missing before amendment');
      await api.updateSchedule(p.scheduleId, { name: p.newScheduleName, amount: p.newAmount }, false);
      const updatedRule: Rule = { ...rule, conditions: rule.conditions!.map(item => item.field === 'amount' ? { ...item, value: p.newAmount } : item), actions: rule.actions!.map(item => item.field === 'notes' ? { ...item, value: p.notes } : item) };
      await api.updateRule(updatedRule); await api.sync();
    } finally { await api.shutdown(); }
    ({ api } = await d.connect(d.BUDGETS[p.currency].syncId));
    try {
      const after = await d.snapshot(api), target = after.schedules.find(item => item.id === p.scheduleId), rule = after.rules.find(item => item.id === p.ruleId) as RuleReadback | undefined;
      assert(target, 'Target schedule missing after amendment'); assert.equal(target.name, p.newScheduleName); assert.equal(target.account, p.account); assert.equal(target.date, p.date); assert.equal(target.amount, p.newAmount); assert.equal(target.posts_transaction, false); assert.equal(target.rule, p.ruleId);
      assert(rule, 'Target rule missing after amendment'); assert.equal(conditionValue(rule, 'amount'), p.newAmount); assert(rule.actions.some(item=>item.op==='link-schedule'&&item.value===p.scheduleId));
      assert(rule.actions.some(item=>item.op==='set'&&item.field==='category'&&item.value===p.category)); assert(rule.actions.some(item=>item.op==='set'&&item.field==='notes'&&item.value===p.notes));
      assert.equal(after.transactions.length, before.transactions.length, 'Schedule amendment must not create posted transactions');
      for (const key of ['accounts', 'categories', 'payees'] as const) d.equal(after[key], before[key], `Unrelated ${key} changed`);
      for (const item of before.transactions) d.equal(after.transactions.find(candidate => candidate.id === item.id), item, 'Transaction changed during schedule amendment ' + item.id);
      for (const item of before.schedules) if (item.id !== p.scheduleId) d.equal(after.schedules.find(candidate => candidate.id === item.id), item, 'Unrelated schedule changed ' + item.id);
      for (const item of before.rules) if (item.id !== p.ruleId) d.equal(after.rules.find(candidate => candidate.id === item.id), item, 'Unrelated rule changed ' + item.id);
      assert.equal(after.schedules.length, before.schedules.length, 'Unexpected schedule count after amendment'); assert.equal(after.rules.length, before.rules.length, 'Unexpected rule count after amendment');
      for (const [id, balance] of Object.entries(before.balances)) assert.equal(after.balances[id], balance, 'Schedule amendment changed balance ' + id);
      if (dir) await d.json(dir + '/after.json', after);
      lease = await d.requireRun(); const existing = lease.records[p.sourceId]; assert(existing, 'Existing Decathlon ledger record missing');
      const record: Record<string, unknown> = { ...existing, transactionId: null, scheduleIds: p.series.map(item => item.scheduleId), ruleIds: p.series.map(item => item.ruleId), currency: p.currency, account: p.account, date: existing.date, amount: p.originalTotal, payee: p.payeeName, category: p.category, sourceIds: p.sourceIds, status: 'registered', reason: (p as ScheduleAmendment & { reason?: string }).reason ?? '3 cuotas futuras; suma exacta del precio real', roundingAdjustment: 0, seriesTotal: p.originalTotal, verifiedAt: new Date().toISOString(), backup: dir };
      for (const id of p.sourceIds) lease.records[id] = record; await d.save(lease);
      return { ...action, verified: true, backup: dir, previousAmount: p.oldAmount, newAmount: p.newAmount, total: p.originalTotal };
    } finally { await api.shutdown(); }
  }

  async function scheduleNotesAmendmentFinancial(p: ScheduleNotesAmendment, commit: boolean) {
    validateScheduleNotesAmendment(p); let lease = commit ? await d.requireRun() : null;
    let { api } = await d.connect(d.BUDGETS[p.currency].syncId), before: DailyInstallmentSnapshot, dir: string | undefined, action: ReturnType<typeof classifyScheduleNotesAmendment>;
    try {
      before = await d.snapshot(api); action = classifyScheduleNotesAmendment(p, before.schedules, before.rules as Parameters<typeof classifyScheduleNotesAmendment>[2]);
      if (action.action === 'review') return { ...action, candidate: p }; if (!commit) return { ...action, candidate: p };
      dir = await d.backup(api, p.currency, before);
      for (const item of p.series) {
        const rule = before.rules.find(candidate => candidate.id === item.ruleId); assert(rule, 'Schedule notes target rule missing');
        const note = `${p.notesBase}; cuota ${item.number}/${p.series.length}; cargo futuro ${item.date}`;
        await api.updateRule({ ...rule, actions: rule.actions!.map(action => action.field === 'notes' ? { ...action, value: note } : action) });
      }
      await api.sync();
    } finally { await api.shutdown(); }
    ({ api } = await d.connect(d.BUDGETS[p.currency].syncId));
    try {
      const after = await d.snapshot(api), ruleIds = new Set(p.series.map(item => item.ruleId));
      assert.equal(after.transactions.length, before.transactions.length, 'Schedule note amendment must not create posted transactions');
      for (const key of ['accounts', 'categories', 'payees', 'schedules'] as const) d.equal(after[key], before[key], `Unrelated ${key} changed`);
      for (const item of before.transactions) d.equal(after.transactions.find(candidate => candidate.id === item.id), item, 'Transaction changed during schedule note amendment ' + item.id);
      for (const rule of before.rules) if (!ruleIds.has(rule.id)) d.equal(after.rules.find(candidate => candidate.id === rule.id), rule, 'Unrelated rule changed ' + rule.id);
      for (const item of p.series) {
        const rule = after.rules.find(candidate => candidate.id === item.ruleId) as RuleReadback | undefined; assert(rule, 'Schedule notes target rule missing after amendment'); assert.equal(conditionValue(rule, 'amount'), item.amount);
        assert(rule.actions.some(action=>action.op==='link-schedule'&&action.value===item.scheduleId)); assert(rule.actions.some(action=>action.op==='set'&&action.field==='category'&&action.value===p.category));
        assert(rule.actions.some(action=>action.op==='set'&&action.field==='notes'&&action.value===`${p.notesBase}; cuota ${item.number}/${p.series.length}; cargo futuro ${item.date}`));
      }
      assert.equal(after.rules.length, before.rules.length, 'Unexpected rule count after schedule note amendment');
      for (const [id, balance] of Object.entries(before.balances)) assert.equal(after.balances[id], balance, 'Schedule note amendment changed balance ' + id);
      if (dir) await d.json(dir + '/after.json', after);
      lease = await d.requireRun(); const existing = lease.records[p.sourceId]; assert(existing, 'Existing Decathlon ledger record missing');
      const record: Record<string, unknown> = { ...existing, transactionId: null, scheduleIds: p.series.map(item => item.scheduleId), ruleIds: p.series.map(item => item.ruleId), reason: (p as ScheduleNotesAmendment & { reason?: string }).reason ?? '3 cuotas futuras; suma exacta del precio real', roundingAdjustment: 0, seriesTotal: existing.amount, verifiedAt: new Date().toISOString(), backup: dir };
      for (const id of p.sourceIds) lease.records[id] = record; await d.save(lease); return { ...action, verified: true, backup: dir };
    } finally { await api.shutdown(); }
  }

  return { installmentFinancial, remainingInstallmentFinancial, remainingInstallmentsFinancial, scheduleAmendmentFinancial, scheduleNotesAmendmentFinancial };
}

function conditionValue(rule: Rule, field: string): string | number | undefined {
  return rule.conditions?.find(item => item.field === field)?.value;
}
