import assert from 'node:assert/strict';

export interface FxCandidate {
  investmentFxCategory: boolean; currency: string; name: string; groupName: string; isIncome: boolean; evidence: string;
}
export interface FxCategory { id: string; name?: string; group_id?: string; is_income?: boolean; hidden?: boolean; [key: string]: unknown }
export interface FxGroup { id: string; name?: string; is_income?: boolean; hidden?: boolean; categories?: unknown; [key: string]: unknown }
export interface FxSnapshot { categories: FxCategory[]; [key: string]: unknown }
export interface FxAudit { status: string; candidate?: FxCandidate; backup?: string; categoryId?: string; groupId?: string; verifiedAt?: string }
export interface FxLedger { investmentFxCategories?: Record<string, FxAudit>; [key: string]: unknown }
export type FxAction = { action: 'existing'; categoryId: string; groupId: string } |
  { action: 'create'; groupAction: 'existing' | 'create'; groupId: string | null };
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
export const eq = (a: unknown, b: unknown, message: string) => assert.deepEqual(canon(a), canon(b), message);
export const key = (p: FxCandidate) => `${p.currency}:${p.name}`;
export const groupMetadata = (g: FxGroup) => { const { categories, ...rest } = g; return rest; };

export function classifyFxCategory(p: FxCandidate, snapshot: FxSnapshot, groups: FxGroup[], ledger: FxLedger): FxAction {
  assert.equal(p?.investmentFxCategory, true);
  eq(Object.keys(p).sort(), ['currency','evidence','groupName','investmentFxCategory','isIncome','name'].sort(), 'Unexpected fields');
  const usd = p.currency === 'USD' && p.name === 'Transferencias entre monedas / Salida USD' &&
    p.groupName === 'Transferencias entre monedas' && p.isIncome === false;
  const clp = p.currency === 'CLP' && p.name === 'Transferencias entre monedas / Entrada CLP' &&
    p.groupName === 'Income' && p.isIncome === true;
  assert(usd || clp, 'Wrong currency, category or direction');
  assert(typeof p.evidence === 'string' && p.evidence.trim().length >= 40, 'Evidence missing');
  const candidates = groups.filter(g => g.name?.trim().toLocaleLowerCase() === p.groupName.toLocaleLowerCase());
  assert(candidates.length <= 1, 'Ambiguous group');
  const group = candidates[0];
  if (group) assert(!group.hidden && group.is_income === p.isIncome, 'Wrong or hidden group');
  else assert(!p.isIncome, 'Income group missing');
  const cats = snapshot.categories.filter(c => c.name?.trim().toLocaleLowerCase() === p.name.toLocaleLowerCase());
  const audit = ledger.investmentFxCategories?.[key(p)];
  if (audit?.status === 'pending') throw Error('Pending category operation requires investigation');
  if (audit) {
    assert.equal(audit.status, 'complete'); eq(audit.candidate, p, 'Audit candidate changed');
    assert.equal(cats.length, 1, 'Audited category missing or ambiguous');
    const category = cats[0];
    assert(category.id === audit.categoryId && group?.id === audit.groupId && !category.hidden &&
      category.name === p.name && category.group_id === group.id && category.is_income === p.isIncome, 'Audited category changed');
    return { action: 'existing', categoryId: category.id, groupId: group!.id };
  }
  assert.equal(cats.length, 0, 'Category already exists without audit');
  return { action: 'create', groupAction: group ? 'existing' : 'create', groupId: group?.id ?? null };
}
