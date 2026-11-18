import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureFxCategory, classifyFxCategory } from './investment-fx-category-operations.ts';
import type { FxCategoryPorts } from './investment-fx-category-operations.ts';
import type { FxLedger, FxSnapshot, FxGroup } from '../domain/investment-fx-category-policy.ts';

const usd = { investmentFxCategory: true, currency: 'USD', name: 'Transferencias entre monedas / Salida USD', groupName: 'Transferencias entre monedas', isIncome: false, evidence: 'Category for an independently evidenced investment currency conversion.' };
function fixture(fail = false, drift = false) {
  let ledger: FxLedger = {};
  const state: FxSnapshot = { categories: [], accounts: [] }, groups: FxGroup[] = [];
  const events: unknown[] = [], clone = structuredClone;
  const api = {
    async shutdown() { events.push('shutdown'); }, async sync() { events.push('sync'); },
    async getCategoryGroups() { return clone(groups); },
    async createCategoryGroup(o: { name: string }) { events.push(['group', o]); groups.push({ id: 'g', ...o, is_income: false, categories: [] }); return 'g'; },
    async createCategory(o: { name: string; group_id: string; is_income: boolean }) {
      events.push(['category', o]); if (fail) throw Error('category failed');
      state.categories.push({ id: 'c', ...o, hidden: false });
      groups[0].categories = ['category arrays are deliberately ignored'];
      if (drift) groups[0].unexpected = true;
      return 'c';
    },
  };
  const d: FxCategoryPorts = {
    budgets: { USD: { syncId: 'synthetic-usd' } },
    async connect(id) { events.push(['connect', id]); return { api }; },
    async snapshot() { return clone(state); }, async readState() { events.push('read'); return clone(ledger); },
    async requireRun() { events.push('lease'); return clone(ledger); },
    async save(value) { ledger = clone(value); events.push(['save', ledger.investmentFxCategories?.['USD:' + usd.name]?.status]); },
    async backup() { events.push('backup'); return '/synthetic-backup'; },
    async json(path, value) { events.push(['json', path, clone(value)]); },
  };
  return { d, state, groups, events, get ledger() { return ledger; } };
}
test('application reexports policy and plan is read-only', async () => {
  const f = fixture();
  assert.equal(classifyFxCategory(usd, f.state, f.groups, {}).action, 'create');
  assert.deepEqual(await ensureFxCategory(usd, false, f.d), { action: 'create', groupAction: 'create', groupId: null, candidate: usd });
  assert.deepEqual(f.events, ['read', ['connect', 'synthetic-usd'], 'shutdown']);
  assert.deepEqual(f.ledger, {}); assert.deepEqual(f.state, { categories: [], accounts: [] });
});
test('write ordering, exact payloads, fresh readback, audit and read-only completed retry', async () => {
  const f = fixture();
  assert.deepEqual(await ensureFxCategory(usd, true, f.d), { action: 'create', groupId: 'g', categoryId: 'c', backup: '/synthetic-backup', verified: true });
  assert.deepEqual(f.events.map(e => Array.isArray(e) ? e.slice(0, 2) : e), [
    'lease', ['connect', 'synthetic-usd'], 'backup', ['json', '/synthetic-backup/fx-category.json'], 'sync', 'lease', ['save', 'pending'], 'lease',
    ['group', { name: usd.groupName }], ['category', { name: usd.name, group_id: 'g', is_income: false }], 'sync', 'shutdown', ['connect', 'synthetic-usd'],
    ['json', '/synthetic-backup/after.json'], ['json', '/synthetic-backup/groups-after.json'], 'lease', ['save', 'complete'], 'shutdown',
  ]);
  const audit = f.ledger.investmentFxCategories!['USD:' + usd.name];
  assert.deepEqual({ ...audit, verifiedAt: '<time>' }, { status: 'complete', candidate: usd, backup: '/synthetic-backup', groupId: 'g', categoryId: 'c', verifiedAt: '<time>' });
  assert(Number.isFinite(Date.parse(audit.verifiedAt!)));
  const before = structuredClone(f.ledger); f.events.length = 0;
  assert.deepEqual(await ensureFxCategory(usd, true, f.d), { action: 'existing', categoryId: 'c', groupId: 'g', verified: true, backup: '/synthetic-backup' });
  assert.deepEqual(f.events, ['lease', ['connect', 'synthetic-usd'], 'shutdown']); assert.deepEqual(f.ledger, before);
});
test('failure keeps pending audit and retry stops before connection even for invalid candidate', async () => {
  const f = fixture(true);
  await assert.rejects(ensureFxCategory(usd, true, f.d), { message: 'category failed' });
  assert.equal(f.ledger.investmentFxCategories!['USD:' + usd.name].status, 'pending');
  const before = structuredClone({ ledger: f.ledger, state: f.state, groups: f.groups }); f.events.length = 0;
  await assert.rejects(ensureFxCategory({ ...usd, evidence: '' }, true, f.d), { message: 'Pending category operation requires investigation' });
  assert.deepEqual(f.events, ['lease']); assert.deepEqual({ ledger: f.ledger, state: f.state, groups: f.groups }, before);
  f.events.length = 0;
  await assert.rejects(ensureFxCategory({ ...usd, currency: 'EUR' }, true, f.d), { message: 'Unsupported currency' });
  assert.deepEqual(f.events, []);
});
test('group metadata drift is rejected, unlike category-array-only drift', async () => {
  const f = fixture(false, true);
  // Existing groups, not newly created groups, have their metadata frozen.
  f.groups.push({ id: 'g', name: usd.groupName, is_income: false, categories: [] });
  await assert.rejects(ensureFxCategory(usd, true, f.d), /Existing group changed/);
  assert.equal(f.ledger.investmentFxCategories!['USD:' + usd.name].status, 'pending');
  assert.equal(f.events.at(-1), 'shutdown');
  const arraysOnly = fixture();
  arraysOnly.groups.push({ id: 'g', name: usd.groupName, is_income: false, categories: [] });
  const result = await ensureFxCategory(usd, true, arraysOnly.d);
  assert.equal(result.verified, true);
  assert.deepEqual(arraysOnly.groups[0].categories, ['category arrays are deliberately ignored']);
});
