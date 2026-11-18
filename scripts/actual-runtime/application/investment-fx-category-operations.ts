import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';
import { classifyFxCategory, eq, key, groupMetadata } from '../domain/investment-fx-category-policy.ts';
import type { FxCandidate, FxSnapshot, FxGroup, FxLedger, FxAction } from '../domain/investment-fx-category-policy.ts';
export { classifyFxCategory };
export interface FxCategoryApi {
  sync(): Promise<unknown>; shutdown(): Promise<unknown>; getCategoryGroups(): Promise<FxGroup[]>;
  createCategoryGroup(payload: { name: string }): Promise<string>;
  createCategory(payload: { name: string; group_id: string; is_income: boolean }): Promise<string>;
}
export interface FxCategoryPorts {
  budgets?: Record<string, { syncId: string }>;
  requireRun(): Promise<FxLedger>; readState(): Promise<FxLedger>; save(ledger: FxLedger): Promise<unknown>;
  connect(syncId: string): Promise<{ api: FxCategoryApi }>; snapshot(api: FxCategoryApi): Promise<FxSnapshot>;
  backup(api: FxCategoryApi, currency: string, before: FxSnapshot): Promise<string>;
  json(path: string, value: unknown): Promise<unknown>;
}
export async function ensureFxCategory(p: FxCandidate, commit: boolean, d: FxCategoryPorts) {
  assert(Object.hasOwn(d.budgets ?? BUDGETS, p.currency), 'Unsupported currency');
  let ledger = commit ? await d.requireRun() : await d.readState();
  if (ledger.investmentFxCategories?.[key(p)]?.status === 'pending') throw Error('Pending category operation requires investigation');
  let { api } = await d.connect(((d.budgets ?? BUDGETS) as Record<string, { syncId: string }>)[p.currency].syncId);
  let before: FxSnapshot, groups: FxGroup[], action: FxAction, backup: string, groupId: string, categoryId: string;
  try {
    before = await d.snapshot(api); groups = await api.getCategoryGroups();
    action = classifyFxCategory(p, before, groups, ledger);
    if (!commit) return { ...action, candidate: p };
    if (action.action === 'existing') return { ...action, verified: true, backup: ledger.investmentFxCategories![key(p)].backup };
    backup = await d.backup(api, p.currency, before); await d.json(backup + '/fx-category.json', { candidate: p, groups });
    await api.sync(); eq(await d.snapshot(api), before, 'Budget changed before category');
    eq(await api.getCategoryGroups(), groups, 'Groups changed before category');
    ledger = await d.requireRun(); classifyFxCategory(p, before, groups, ledger);
    ledger.investmentFxCategories ??= {}; ledger.investmentFxCategories[key(p)] = { status:'pending', candidate:p, backup };
    await d.save(ledger);
    eq(await d.snapshot(api), before, 'Budget changed before category write');
    eq(await api.getCategoryGroups(), groups, 'Groups changed before category write');
    await d.requireRun();
    groupId = action.groupId ?? await api.createCategoryGroup({ name:p.groupName });
    categoryId = await api.createCategory({ name:p.name, group_id:groupId, is_income:p.isIncome });
    assert(typeof groupId === 'string' && groupId && typeof categoryId === 'string' && categoryId, 'Missing created identifiers');
    await api.sync();
  } finally { await api.shutdown(); }
  ({ api } = await d.connect(((d.budgets ?? BUDGETS) as Record<string, { syncId: string }>)[p.currency].syncId));
  try {
    const after = await d.snapshot(api), freshGroups = await api.getCategoryGroups();
    for (const k of Object.keys(before).filter(k => k !== 'categories')) eq(after[k], before[k], `Unrelated ${k} changed`);
    const categories = new Map(after.categories.map(c => [c.id,c]));
    assert.equal(categories.size, after.categories.length); assert.equal(after.categories.length, before.categories.length + 1);
    for (const old of before.categories) eq(categories.get(old.id), old, 'Existing category changed');
    const cat = categories.get(categoryId);
    assert(cat && cat.name === p.name && cat.group_id === groupId && cat.is_income === p.isIncome && !cat.hidden, 'Category mismatch');
    const groupMap = new Map(freshGroups.map(g => [g.id,g]));
    assert.equal(groupMap.size, freshGroups.length);
    assert.equal(freshGroups.length, groups.length + (action.groupAction === 'create' ? 1 : 0));
    for (const old of groups) eq(groupMetadata(groupMap.get(old.id)!), groupMetadata(old), 'Existing group changed');
    const createdGroup = groupMap.get(groupId);
    assert(createdGroup && createdGroup.name === p.groupName && createdGroup.is_income === p.isIncome && !createdGroup.hidden, 'Group mismatch');
    await d.json(backup + '/after.json', after); await d.json(backup + '/groups-after.json', freshGroups);
    ledger = await d.requireRun(); const audit = ledger.investmentFxCategories?.[key(p)];
    assert.equal(audit?.status, 'pending'); eq(audit!.candidate, p, 'Pending audit changed');
    ledger.investmentFxCategories![key(p)] = { ...audit!, status:'complete', groupId, categoryId, verifiedAt:new Date().toISOString() };
    await d.save(ledger); assert.equal(classifyFxCategory(p, after, freshGroups, ledger).action, 'existing');
    return { action:'create', groupId, categoryId, backup, verified:true };
  } finally { await api.shutdown(); }
}
