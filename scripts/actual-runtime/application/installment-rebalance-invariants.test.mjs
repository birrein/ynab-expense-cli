import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rebalanceSeries } from './installment-rebalance-operations.ts';
import { classifyRebalance } from '../domain/installment-rebalance-policy.ts';

const run = (name, fn) => test(name, fn);
const candidate = () => ({
  seriesRebalance: true, currency: 'USD', account: 'card', payee: 'merchant', category: 'home',
  originalTotal: -3003, sourceId: 'primary', sourceIds: ['primary', 'alias'], evidence: 'synthetic receipt',
  series: [-1000, -1001, -1002].map((oldAmount, i) => ({
    number: i + 1, scheduleId: `s${i + 1}`, ruleId: `r${i + 1}`, date: `2026-0${i + 1}-20`,
    oldAmount, newAmount: oldAmount + [7, 0, -7][i], oldName: `old-${i}`, newName: i === 1 ? 'old-1' : `new-${i}`,
  })),
});
const copy = structuredClone;
const fixtureBudget = c => {
  const schedules = c.series.map(x => ({ id: x.scheduleId, account: c.account, payee: c.payee, date: x.date,
    next_date: x.date, rule: x.ruleId, completed: false, posts_transaction: false, amount: x.oldAmount,
    name: x.oldName, custom: { retained: x.number } }));
  const rules = c.series.map(x => ({ id: x.ruleId, conditions: [
    { field: 'payee', value: c.payee, op: 'is' }, { field: 'amount', value: x.oldAmount, op: 'is' },
  ], actions: [{ op: 'link-schedule', value: x.scheduleId }, { op: 'set', field: 'category', value: c.category }] }));
  schedules.push({ ...copy(schedules[0]), id: 's-other', rule: 'r-other', amount: -988 });
  rules.push({ ...copy(rules[0]), id: 'r-other', actions: [{ op: 'link-schedule', value: 's-other' }] });
  return { schedules, rules, accounts: [{ id: c.account }], categories: [{ id: c.category }],
    payees: [{ id: c.payee }], balances: { card: -7575 },
    transactions: [{ id: 'purchase', amount: c.originalTotal, notes: 'preserve receipt' },
      { id: 'other', schedule: 's-other', amount: -988 }] };
};
const expectedBudget = (before, c) => {
  const expected = copy(before);
  for (const x of c.series) {
    Object.assign(expected.schedules.find(y => y.id === x.scheduleId), { name: x.newName, amount: x.newAmount });
    expected.rules.find(y => y.id === x.ruleId).conditions.find(y => y.field === 'amount').value = x.newAmount;
  }
  return expected;
};
const sha = data => createHash('sha256').update(data).digest('hex');
const bytes = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const manifest = async root => Promise.all((await readdir(root, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile()).map(async entry => {
    const path = join(entry.parentPath, entry.name);
    return [path.slice(root.length), sha(await readFile(path))];
  })).then(rows => rows.sort());

async function fixture(t, { failRule, corruptReload, missingAlias } = {}) {
  const c = candidate(), original = fixtureBudget(c), live = copy(original), trace = [];
  const root = await mkdtemp(join(tmpdir(), 'actual-rebalance-invariants-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ledgerPath = join(root, 'ledger.json'), livePath = join(root, 'live.json');
  const dir = join(root, 'backups', '100-fresh'), originalDir = dir;
  const record = { amount: c.originalTotal, account: c.account, category: c.category, sourceIds: c.sourceIds,
    scheduleIds: c.series.map(x => x.scheduleId), ruleIds: c.series.map(x => x.ruleId) };
  const ledger = { records: { primary: record, unrelated: { amount: -2 } }, seriesRebalances: { other: { evidence: 'keep' } } };
  if (!missingAlias) ledger.records.alias = copy(record);
  await Promise.all([bytes(ledgerPath, ledger), bytes(livePath, live)]);
  let connections = 0;
  const ctx = {
    root, budgets: { USD: { syncId: 'fixture-usd' } }, equal: assert.deepEqual,
    connect: async syncId => {
      assert.equal(syncId, 'fixture-usd');
      const id = ++connections;
      trace.push(`connect:${id}`);
      return { api: {
        id, shutdown: async () => { trace.push(`shutdown:${id}`); }, sync: async () => { trace.push(`sync:${id}`); },
        updateSchedule: async (schedule, fields, learnCategories) => {
          trace.push(`schedule:${schedule}:${learnCategories}`);
          assert.deepEqual(await json(join(dir, 'series-rebalance.json')), c);
          Object.assign(live.schedules.find(x => x.id === schedule), fields);
          await bytes(livePath, live);
        },
        updateRule: async rule => {
          trace.push(`rule:${rule.id}`);
          if (rule.id === failRule) { failRule = undefined; throw new Error('interrupted rule write'); }
          live.rules[live.rules.findIndex(x => x.id === rule.id)] = copy(rule);
          await bytes(livePath, live);
        },
      } };
    },
    snapshot: async api => {
      trace.push(`snapshot:${api.id}`);
      const snapshot = await json(livePath);
      if (corruptReload && api.id === 2) snapshot.transactions[0].notes += '; unexpected';
      return snapshot;
    },
    backup: async (api, currency, before) => {
      trace.push(`backup:${api.id}:${currency}`);
      await mkdir(dir, { recursive: true });
      await bytes(join(dir, 'before.json'), before);
      return dir;
    },
    json: async (path, value) => { trace.push(`json:${path.split('/').at(-1)}`); await bytes(path, value); },
    requireRun: async () => { trace.push('lease'); return json(ledgerPath); },
    save: async state => { trace.push('save'); await bytes(ledgerPath, state); },
  };
  return { c, original, originalDir, root, ctx, ledger, ledgerPath, livePath, trace };
}

async function assertVerified(f, result, action) {
  const { c, original, originalDir, ledger, ledgerPath, livePath } = f;
  assert.deepEqual(result, { action, verified: true, backup: originalDir, total: c.originalTotal });
  const after = expectedBudget(original, c);
  assert.deepEqual(await json(livePath), after);
  assert.deepEqual(await json(join(originalDir, 'after.json')), after);
  assert.equal(after.schedules.slice(0, 3).reduce((sum, sc) => sum + sc.amount, 0), c.originalTotal);
  const persisted = await json(ledgerPath);
  const audit = persisted.seriesRebalances[c.sourceId];
  assert.match(audit.verifiedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(new Date(audit.verifiedAt).toISOString(), audit.verifiedAt);
  assert.deepEqual(persisted, { ...ledger, seriesRebalances: { ...ledger.seriesRebalances, [c.sourceId]: {
    scheduleIds: c.series.map(x => x.scheduleId), oldAmounts: c.series.map(x => x.oldAmount),
    newAmounts: c.series.map(x => x.newAmount), total: c.originalTotal, evidence: c.evidence,
    backup: originalDir, verifiedAt: audit.verifiedAt,
  } } });
}

run('series rebalance checks competing defects in baseline order', () => {
  const cases = [
    ['Conflicting operation fields', c => Object.assign(c, { extra: 'x', account: '' })],
    ['Missing account', c => Object.assign(c, { account: ' ', evidence: '', originalTotal: 0 })],
    ['Invalid series provenance', c => Object.assign(c, { sourceIds: [], originalTotal: 0 })],
    ['Invalid series provenance', c => { c.series = []; }],
    ['Invalid total', c => Object.assign(c, { originalTotal: 0 }), s => { s.schedules = []; }],
    ['Duplicate series identity', c => Object.assign(c.series[0], { number: 0, newAmount: 0 })],
    ['Duplicate series identity', c => Object.assign(c.series[1], { number: 1, newAmount: 0 })],
    ['Duplicate series identity', c => Object.assign(c.series[1], { ruleId: 'r1', newAmount: 0 })],
    ['Invalid series entry', c => Object.assign(c.series[0], { newAmount: 0 }), s => { s.schedules = []; }],
    ['Series identity, completion or posting mismatch', () => {}, s => {
      s.transactions[0].schedule = 's1'; s.rules[0].actions = [];
    }],
    ['Series rule mismatch', () => {}, s => { s.rules[0].actions = []; s.schedules[0].amount = 0; }],
    ['Unexpected amount or name', () => {}, s => { s.schedules[0].name = 'neither old nor new'; }],
    ['Series does not preserve purchase total', c => { c.series[2].newAmount++; }, (s, c) => {
      Object.assign(s.schedules[0], { name: c.series[0].newName, amount: c.series[0].newAmount });
    }],
  ];
  for (const [reason, modifyCandidate, modifyBudget] of cases) {
    const c = candidate(), s = fixtureBudget(c);
    modifyCandidate(c);
    modifyBudget?.(s, c);
    const inputs = copy({ c, s });
    assert.deepEqual(classifyRebalance(c, s), { action: 'review', reason });
    assert.deepEqual({ c, s }, inputs);
  }
});

run('series rebalance validates budget before lease and all source ledgers before classification', async t => {
  const f = await fixture(t, { missingAlias: true }), { c, ctx, root, trace } = f;
  const initial = await manifest(root);
  await assert.rejects(rebalanceSeries({ ...c, currency: 'EUR', extra: true }, true, ctx),
    { code: 'ERR_ASSERTION', message: 'Unsupported budget' });
  assert.deepEqual(trace.splice(0), []);
  assert.deepEqual(await manifest(root), initial);
  await assert.rejects(rebalanceSeries({ ...c, extra: true }, true, ctx),
    { code: 'ERR_ASSERTION', message: 'Missing source ledger' });
  assert.deepEqual(trace.splice(0), ['lease', 'connect:1', 'snapshot:1', 'lease', 'shutdown:1']);
  assert.deepEqual(await manifest(root), initial);
  const planCandidate = { ...c, extra: true };
  assert.deepEqual(await rebalanceSeries(planCandidate, false, ctx),
    { action: 'review', reason: 'Conflicting operation fields', candidate: planCandidate });
  assert.deepEqual(trace, ['connect:2', 'snapshot:2', 'shutdown:2']);
  assert.deepEqual(await manifest(root), initial);
});

run('series rebalance preserves the purchase and untouched records in exact commit order', async t => {
  const f = await fixture(t), { c, ctx, original, originalDir, trace } = f;
  await assertVerified(f, await rebalanceSeries(c, true, ctx), 'edit');
  assert.deepEqual(trace, ['lease', 'connect:1', 'snapshot:1', 'lease', 'backup:1:USD',
    'json:series-rebalance.json', 'schedule:s1:false', 'rule:r1', 'schedule:s3:false', 'rule:r3',
    'sync:1', 'shutdown:1', 'connect:2', 'snapshot:2', 'json:after.json', 'lease', 'save', 'shutdown:2']);
  assert.deepEqual(await json(join(originalDir, 'before.json')), original);
});

run('series rebalance resumes only missing writes from the exact valid backup', async t => {
  const f = await fixture(t, { failRule: 'r3' });
  const { c, ctx, root, original, originalDir, trace, ledgerPath, livePath } = f;
  const ledgerHash = sha(await readFile(ledgerPath));
  await assert.rejects(rebalanceSeries(c, true, ctx), { message: 'interrupted rule write' });
  assert.deepEqual(trace.splice(0), ['lease', 'connect:1', 'snapshot:1', 'lease', 'backup:1:USD',
    'json:series-rebalance.json', 'schedule:s1:false', 'rule:r1', 'schedule:s3:false', 'rule:r3', 'shutdown:1']);
  assert.equal(sha(await readFile(ledgerPath)), ledgerHash);
  const partial = expectedBudget(original, c);
  partial.rules[2] = original.rules[2];
  assert.deepEqual(await json(livePath), partial);
  const match = join(originalDir, 'series-rebalance.json'), before = join(originalDir, 'before.json');
  const stable = [sha(await readFile(match)), sha(await readFile(before))];

  // JSON property order alone makes a candidate non-identical to the captured candidate.
  const reorder = { evidence: c.evidence, ...c };
  assert.notEqual(JSON.stringify(reorder), JSON.stringify(c));
  const interrupted = await manifest(root);
  assert.deepEqual(await rebalanceSeries(reorder, true, ctx),
    { action: 'review', reason: 'Partial changes require the exact backed-up candidate', candidate: reorder });
  assert.deepEqual(trace.splice(0), ['lease', 'connect:2', 'snapshot:2', 'lease', 'shutdown:2']);
  assert.deepEqual(await manifest(root), interrupted);

  const newer = join(root, 'backups', '200-newer'), missing = join(root, 'backups', '300-incomplete');
  await Promise.all([mkdir(newer), mkdir(missing)]);
  await bytes(join(newer, 'series-rebalance.json'), c);
  await bytes(join(newer, 'before.json'), partial);
  const invalid = await manifest(root);
  await assert.rejects(rebalanceSeries(c, true, ctx), { code: 'ERR_ASSERTION', message: "Recovery backup is invalid\n\n'review' !== 'edit'\n" });
  assert.deepEqual(trace.splice(0), ['lease', 'connect:3', 'snapshot:3', 'lease', 'shutdown:3']);
  assert.deepEqual(await manifest(root), invalid);
  await bytes(join(newer, 'series-rebalance.json'), { ...c, evidence: 'different receipt' });

  await assertVerified(f, await rebalanceSeries(c, true, ctx), 'recover');
  assert.deepEqual(trace, ['lease', 'connect:4', 'snapshot:4', 'lease', 'rule:r3', 'sync:4', 'shutdown:4',
    'connect:5', 'snapshot:5', 'json:after.json', 'lease', 'save', 'shutdown:5']);
  assert.deepEqual([sha(await readFile(match)), sha(await readFile(before))], stable);
  assert.deepEqual((await readdir(join(root, 'backups'))).sort(), ['100-fresh', '200-newer', '300-incomplete']);
});

run('series rebalance does not record verification when the reload disagrees', async t => {
  const { c, ctx, ledgerPath, originalDir, trace } = await fixture(t, { corruptReload: true });
  const ledgerHash = sha(await readFile(ledgerPath));
  await assert.rejects(rebalanceSeries(c, true, ctx), {
    code: 'ERR_ASSERTION', message: [
      'Transaction changed', '+ actual - expected', '', '  {',
      '    amount: -3003,', "    id: 'purchase',", "+   notes: 'preserve receipt; unexpected'",
      "-   notes: 'preserve receipt'", '  }', '',
    ].join('\n'),
  });
  assert.deepEqual(trace, ['lease', 'connect:1', 'snapshot:1', 'lease', 'backup:1:USD',
    'json:series-rebalance.json', 'schedule:s1:false', 'rule:r1', 'schedule:s3:false', 'rule:r3',
    'sync:1', 'shutdown:1', 'connect:2', 'snapshot:2', 'shutdown:2']);
  assert.equal(sha(await readFile(ledgerPath)), ledgerHash);
  assert.deepEqual((await readdir(originalDir)).sort(), ['before.json', 'series-rebalance.json']);
});
