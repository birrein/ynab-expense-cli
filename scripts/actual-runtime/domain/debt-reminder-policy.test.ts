import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDebtReminders } from './debt-reminder-policy.ts';

type Candidate = { debtReminderSeries: unknown; currency: string; account: string; payeeName: string; description: string; seriesKey: string; sourceId: string; evidence: string; items: Array<{ number: number; total: number; date: string; amount: number; [key: string]: unknown }>; [key: string]: unknown };
const candidate = (): Candidate => ({ debtReminderSeries: true, currency: 'CLP', account: 'a', payeeName: 'Bank', description: 'Refinanciación', seriesKey: 'debt-1', sourceId: 'abcdef', evidence: 'contract', items: [{ number: 1, total: 2, date: '2028-02-29', amount: -100 }, { number: 2, total: 2, date: '2028-03-29', amount: -200 }] });
const names = ['Refinanciación; cuota 1/2; capital/interés por conciliar; series=debt-1; fuente Gmail abcdef', 'Refinanciación; cuota 2/2; capital/interés por conciliar; series=debt-1; fuente Gmail abcdef'];
type Schedule = { id: string; name?: string; rule?: string; account?: string; payee?: string; date?: string; amount?: number; posts_transaction?: unknown };
type Rule = { id: string; actions?: Array<{ op: string; field?: string; value?: unknown }> };
const snapshot = () => ({ accounts: [{ id: 'a', closed: false, offbudget: false }], payees: [{ id: 'p', name: 'Bank', transfer_acct: '' }], schedules: [] as Schedule[], rules: [] as Rule[] });
function existing() {
  const s = snapshot();
  s.schedules = candidate().items.map((i, ix) => ({ id: `s${ix}`, name: names[ix], rule: `r${ix}`, account: 'a', payee: 'p', date: i.date, amount: i.amount, posts_transaction: false }));
  s.rules = s.schedules.map((sc, ix) => ({ id: `r${ix}`, actions: [{ op: 'link-schedule', value: sc.id }] }));
  return s;
}
function unchanged(p: Candidate, s: ReturnType<typeof snapshot>, expected: unknown) {
  const before = structuredClone({ p, s });
  const result = classifyDebtReminders(p, s);
  assert.deepEqual(result, expected);
  assert.deepEqual(Object.keys(result), Object.keys(expected as object));
  assert.deepEqual({ p, s }, before);
  return result;
}
function rejects(p: Candidate, s: ReturnType<typeof snapshot>, message: string, name = 'AssertionError') {
  const before = structuredClone({ p, s });
  assert.throws(() => classifyDebtReminders(p, s), { name, message });
  assert.deepEqual({ p, s }, before);
}

test('candidate fields, currencies and common eligibility preserve rejection order', () => {
  for (const [key, value, error] of [
    ['debtReminderSeries', false, 'Expected debt reminder series\n\nfalse !== true\n'], ['extra', 1, 'Unexpected field extra'], ['currency', 'EUR', 'Unsupported currency'],
    ...['account', 'payeeName', 'description', 'seriesKey', 'sourceId', 'evidence'].map(k => [k, ' ', `Missing ${k}`]),
    ['seriesKey', 'A', 'Invalid series key'], ['seriesKey', 'a'.repeat(81), 'Invalid series key'], ['sourceId', 'ABC', 'Invalid source ID'],
    ...['a;b', 'a\nb', 'a\rb'].map(v => ['description', v, 'Invalid description']),
  ] as Array<[string, unknown, string]>) {
    const p = candidate(); p[key] = value; rejects(p, snapshot(), error);
  }
  for (const flag of ['closed', 'offbudget'] as const) { const s = snapshot(); s.accounts[0][flag] = true; rejects(candidate(), s, 'Account unavailable'); }
  const noAccount = snapshot(); noAccount.accounts = []; rejects(candidate(), noAccount, 'Account unavailable');
  for (const mode of ['missing', 'duplicate', 'transfer']) { const s = snapshot(); if (mode === 'missing') s.payees = []; if (mode === 'duplicate') s.payees.push({ ...s.payees[0] }); if (mode === 'transfer') s.payees[0].transfer_acct = 'other'; rejects(candidate(), s, `Payee missing or ambiguous\n\n${mode === 'duplicate' ? 2 : 0} !== 1\n`); }
  for (const currency of ['CLP', 'USD']) { const p = candidate(); p.currency = currency; unchanged(p, snapshot(), { action: 'create', scheduleNames: names, payeeId: 'p' }); }
  const p = candidate(); p.extra = true; p.currency = 'EUR'; rejects(p, snapshot(), 'Unexpected field extra');
});

test('items, numbers, dates, amounts, duplicates and total bounds', () => {
  for (const items of [[], Array.from({ length: 37 }, () => candidate().items[0])]) { const p = candidate(); p.items = items; rejects(p, snapshot(), 'Invalid item count'); }
  for (const [key, values, error] of [
    ['extra', [1], 'Unexpected item field'], ['number', [0, 3, 1.5], 'Invalid number'], ['total', [0, 121, 2.5], 'Invalid number'],
    ['date', ['2027-02-29', '2028-02-30', '2028-2-29', 'not-date'], 'Invalid date'],
    ['amount', [0, 1, -1.5, -9007199254740992, NaN, Infinity], 'Invalid amount'],
  ] as Array<[string, unknown[], string]>) for (const value of values) { const p = candidate(); p.items[0][key] = value; rejects(p, snapshot(), error); }
  for (const key of ['number', 'date'] as const) { const p = candidate(); Object.assign(p.items[1], { [key]: p.items[0][key] }); rejects(p, snapshot(), 'Duplicate installment'); }
  const p = candidate(); p.items[1].total = 3; rejects(p, snapshot(), 'Inconsistent total');
  for (const count of [1, 36]) { const p = candidate(); p.items = Array.from({ length: count }, (_, ix) => ({ number: ix + 1, total: 120, date: `2028-01-${String(ix % 28 + 1).padStart(2, '0')}`, amount: -Number.MAX_SAFE_INTEGER })); for (let ix = 28; ix < count; ix++) p.items[ix].date = `2028-02-${String(ix - 27).padStart(2, '0')}`; const expected = p.items.map(i => `Refinanciación; cuota ${i.number}/120; capital/interés por conciliar; series=debt-1; fuente Gmail abcdef`); unchanged(p, snapshot(), { action: 'create', scheduleNames: expected, payeeId: 'p' }); }
});

test('create, existing, partial and differing schedules, nonposting and rule links', () => {
  const p = candidate(), s = existing();
  s.schedules.reverse(); s.rules.reverse();
  const result = unchanged(p, s, { action: 'existing', scheduleNames: names, scheduleIds: ['s0', 's1'], payeeId: 'p' });
  assert.equal(result.action, 'existing');
  assert(result.action === 'existing');
  assert.notStrictEqual(result.scheduleNames, names); assert.notStrictEqual(result.scheduleNames, p.items);
  const repeated = classifyDebtReminders(p, s);
  assert(repeated.action === 'existing');
  assert.notStrictEqual(result.scheduleNames, repeated.scheduleNames);
  assert.notStrictEqual(result.scheduleIds, repeated.scheduleIds);
  for (const mode of ['partial', 'duplicate', 'wrong-name']) { const s = existing(); if (mode === 'partial') s.schedules.pop(); if (mode === 'duplicate') s.schedules.push({ ...s.schedules[0] }); if (mode === 'wrong-name') s.schedules[0].name = 'other series=debt-1;'; unchanged(p, s, { action: 'review', reason: 'Partial or conflicting debt reminder series' }); }
  for (const [key, value] of [['account', 'other'], ['payee', 'other'], ['date', '2028-01-01'], ['amount', -1], ['posts_transaction', true], ['posts_transaction', undefined], ['rule', 'missing']] as const) { const s = existing(); Object.assign(s.schedules[0], { [key]: value }); unchanged(p, s, { action: 'review', reason: 'Existing debt reminder differs' }); }
  for (const actions of [undefined, [], [{ op: 'link-schedule', value: 'wrong' }], [{ op: 'link-schedule', value: 's0' }, { op: 'set', field: 'category' }]]) { const s = existing(); s.rules[0].actions = actions; unchanged(p, s, { action: 'review', reason: 'Existing debt reminder differs' }); }
  const unrelated = snapshot(); unrelated.schedules.push({ id: 'unrelated', name: 'series=debt-10;' }); unchanged(p, unrelated, { action: 'create', scheduleNames: names, payeeId: 'p' });
  const harmless = existing(); harmless.rules[0].actions!.push({ op: 'set', field: 'notes' }); unchanged(p, harmless, { action: 'existing', scheduleNames: names, scheduleIds: ['s0', 's1'], payeeId: 'p' });
});

test('malformed metadata preserves raw baseline exceptions', () => {
  const p = candidate(); p.items = [null] as unknown as Candidate['items']; rejects(p, snapshot(), 'Cannot convert undefined or null to object', 'TypeError');
  const s = existing(); s.rules[0].actions = {} as unknown as Rule['actions']; rejects(candidate(), s, 'r.actions?.some is not a function', 'TypeError');
});

test('arity and getter read ordering remain unchanged', () => {
  assert.equal(classifyDebtReminders.length, 2);
  const p = candidate(), reads: string[] = [];
  for (const key of ['debtReminderSeries', 'currency', 'account', 'description'] as const) { const value = p[key]; Object.defineProperty(p, key, { enumerable: true, get() { reads.push(key); return value; } }); }
  classifyDebtReminders(p, snapshot());
  assert.deepEqual(reads, ['debtReminderSeries', 'currency', 'account', 'account', 'description', 'description', 'description', 'account', 'description', 'description']);
});
