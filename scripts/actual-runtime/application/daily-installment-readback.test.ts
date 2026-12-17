import assert from 'node:assert/strict';
import test from 'node:test';
import { createDailyInstallmentOperations, type DailyInstallmentDependencies, type DailyInstallmentSnapshot, type DailyInstallmentLedger } from './daily-installment-schedules.ts';

const p = { currency: 'CLP' as const, account: 'acct', category: 'cat', payeeName: 'Shop', sourceId: 'mail1', sourceIds: ['mail1', 'mail2'], purchaseDate: '2026-01-01', billingDay: 10, originalTotal: -200, notes: 'Purchase', evidence: 'Receipt', seriesKey: 'series' };
const one = { number: 1, total: 2, date: '2026-02-10', amount: -100 };
const two = { ...one, number: 2, date: '2026-03-10' };
const series = [{ number: 1, scheduleId: 's1', ruleId: 'r1', date: one.date, amount: one.amount }];
type Operations = ReturnType<typeof createDailyInstallmentOperations>;
type Mode = 'link' | 'category' | 'notes' | 'null notes' | 'normal';
function fixture(amendment: boolean, mode: Mode) {
  const state: DailyInstallmentSnapshot = { accounts: [{ id: 'acct' }], categories: [{ id: 'cat' }], payees: [{ id: 'payee', name: 'Shop' }], transactions: [], balances: { acct: 0 }, schedules: [], rules: [] };
  if (amendment) {
    state.schedules.push({ id: 's1', name: 'Old', rule: 'r1', account: p.account, amount: one.amount, date: one.date, posts_transaction: false, payee: 'payee' });
    state.rules.push({ id: 'r1', conditions: [{ field: 'amount', value: one.amount }], actions: [{ op: 'link-schedule', value: 's1' }, { op: 'set', field: 'category', value: 'cat' }, { op: 'set', field: 'notes', value: 'Old note' }] });
  }
  const ledger: DailyInstallmentLedger = { records: { mail1: { date: p.purchaseDate, amount: p.originalTotal } } };
  const initial = JSON.stringify(ledger), events: string[] = [];
  let connections = 0;
  const d: DailyInstallmentDependencies = {
    BUDGETS: { CLP: { syncId: 'clp' }, USD: { syncId: 'usd' } },
    connect: async () => {
      const n = ++connections; events.push(`connect:${n}`);
      return { api: {
        createPayee: async () => assert.fail('existing payee should be reused'),
        createSchedule: async (schedule) => {
          const index = state.schedules.length + 1, id = `s${index}`;
          state.schedules.push({ ...schedule, id, rule: `r${index}` }); return id;
        },
        getSchedules: async () => structuredClone(state.schedules),
        updateSchedule: async (id, changes) => { Object.assign(state.schedules.find(s => s.id === id)!, changes); },
        updateRule: async rule => { state.rules = state.rules.filter(r => r.id !== rule.id).concat(rule); },
        sync: async () => { events.push('sync'); }, shutdown: async () => { events.push(`shutdown:${n}`); },
      } };
    },
    snapshot: async () => {
      const copy = structuredClone(state);
      if (connections === 2 && mode !== 'normal') {
        const row = copy.rules.find(r => r.id === 'r1')!;
        const action = row.actions!.find(a => mode === 'link' ? a.op === 'link-schedule' : a.field === (mode === 'category' ? 'category' : 'notes'))!;
        action.value = mode === 'null notes' ? null as unknown as string : 'stale';
      }
      return copy;
    },
    backup: async () => 'mock-backup', json: async () => { events.push('after.json'); },
    requireRun: async () => { events.push('lease'); return ledger; }, save: async () => { events.push('save'); },
    equal: (actual, expected, message) => assert.deepEqual(actual, expected, message),
  };
  return { operations: createDailyInstallmentOperations(d), ledger, initial, events };
}
const billed = [{ number: 1, total: 2, statementDate: one.date, amount: one.amount }];
const amount = { ...p, series, scheduleId: 's1', ruleId: 'r1', date: one.date, targetNumber: 1, oldAmount: -100, newAmount: -90, originalTotal: -90, scheduleName: 'Old', newScheduleName: 'New' };
const notes = { ...p, series, notesBase: 'New' };
const compatibilityCases: ReadonlyArray<{ name: string; run: (o: Operations) => Promise<unknown>; identifier: string; link: string; note: string; amendment?: boolean }> = [
  { name: 'full', run: o => o.installmentFinancial({ ...p, installments: [one, two], roundingAdjustment: 0 }, true), identifier: 'a', link: 'schedule.id', note: '.includes(`cuota ${installment.number}/${installment.total}`)' },
  { name: 'single', run: o => o.remainingInstallmentFinancial({ ...p, remainingInstallment: true, installment: two, billedInstallments: billed }, true), identifier: 'a', link: 'scheduleId', note: '.includes(`cuota ${p.installment.number}/${p.installment.total}`)' },
  { name: 'plural', run: o => o.remainingInstallmentsFinancial({ ...p, remainingInstallments: true, futureInstallments: [two], billedInstallments: billed }, true), identifier: 'a', link: 'schedule.id', note: '.includes(`cuota ${installment.number}/${installment.total}`)' },
  { name: 'amount', run: o => o.scheduleAmendmentFinancial(amount, true), identifier: 'item', link: 'p.scheduleId', note: '===p.notes', amendment: true },
  { name: 'notes', run: o => o.scheduleNotesAmendmentFinancial(notes, true), identifier: 'action', link: 'item.scheduleId', note: '===`${p.notesBase}; cuota ${item.number}/${p.series.length}; cargo futuro ${item.date}`', amendment: true },
];
for (const { name, run, identifier: a, link, note, amendment } of compatibilityCases) {
  for (const mode of ['link', 'category', 'notes', 'null notes'] as const) {
    if (mode === 'null notes' && amendment) continue;
    test(`S1 ${name}: ${mode} readback preserves the diagnostic and does not audit`, async () => {
      const h = fixture(Boolean(amendment), mode);
      const predicate = mode === 'link' ? `${a}.op==='link-schedule'&&${a}.value===${link}`
        : `${a}.op==='set'&&${a}.field==='${mode}'&&${a}.value${mode === 'category' ? '===p.category' : note}`;
      const message = mode === 'null notes' ? "Cannot read properties of null (reading 'includes')"
        : `The expression evaluated to a falsy value:\n\n  assert(rule.actions.some(${a}=>${predicate}))\n`;
      await assert.rejects(run(h.operations), { message });
      assert.equal(JSON.stringify(h.ledger), h.initial);
      assert.deepEqual(h.events, ['lease', 'connect:1', 'sync', 'shutdown:1', 'connect:2', 'shutdown:2']);
    });
  }
}

test('S1 notes-only amendment sets the schedule-only transaction ID on all aliases', async () => {
  const h = fixture(true, 'normal');
  await h.operations.scheduleNotesAmendmentFinancial(notes, true);
  assert.deepEqual(h.events, ['lease', 'connect:1', 'sync', 'shutdown:1', 'connect:2', 'after.json', 'lease', 'save', 'shutdown:2']);
  assert.equal(h.ledger.records.mail1.transactionId, null);
  assert.deepEqual(h.ledger.records.mail2, h.ledger.records.mail1);
});
