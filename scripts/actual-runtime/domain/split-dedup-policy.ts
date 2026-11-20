import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';

export interface SplitDedupChild extends Record<string, unknown> {
 id: string; parent_id: string; is_child: unknown; amount: number; category: string;
}
export interface SplitDedupParent extends Record<string, unknown> {
 id: string; account: string; date: string; amount: number; is_parent: unknown; is_child: unknown; transfer_id: unknown; reconciled: unknown; schedule: unknown; subtransactions: SplitDedupChild[];
}
export interface SplitDedupCandidate extends Record<string, unknown> {
 historicalSplitDedup: unknown; currency: keyof typeof BUDGETS; oldParent: SplitDedupParent; componentIds: string[]; statementFileId: string; evidence: string;
}
export interface SplitDedupTransaction extends Record<string, unknown> {
 id: string; account: string; date: string; amount: number; category?: unknown; imported_id?: unknown; transfer_id?: unknown; is_parent?: unknown; is_child?: unknown; parent_id?: unknown; subtransactions?: unknown[] | null; reconciled?: unknown; schedule?: unknown;
}
export interface SplitDedupSnapshot extends Record<string, unknown> {
 accounts: Array<{id: string; closed?: unknown; offbudget?: unknown}>; balances: Record<string, number>; transactions: SplitDedupTransaction[];
}
export interface SplitDedupCashflow extends Record<string, unknown> {
 id: unknown; type?: unknown; account?: unknown; date?: unknown; amount?: unknown; category?: unknown; status?: unknown; counterpartId?: unknown;
}
export interface SplitDedupAudit extends Record<string, unknown> {
 candidate: SplitDedupCandidate; backup?: string; verifiedAt?: string;
}
export interface SplitDedupLedger extends Record<string, unknown> {
 cashflows?: Record<string, SplitDedupCashflow>; records?: Record<string, {transactionId: unknown}>; historicalSplitDeduplications?: Record<string, SplitDedupAudit>;
}
export type SplitDedupAction = {action: 'existing'; id: string} | {action: 'retire'; id: string; retainedIds: string[]};

const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
export const eq = (a: unknown,b: unknown,m?: string): void => assert.deepEqual(canon(a),canon(b),m);

export function classifySplitDedup(p: SplitDedupCandidate,s: SplitDedupSnapshot,ledger: SplitDedupLedger): SplitDedupAction {
 assert.equal(p.historicalSplitDedup,true);eq(Object.keys(p).sort(),['componentIds','currency','evidence','historicalSplitDedup','oldParent','statementFileId']);assert(BUDGETS[p.currency]);assert(typeof p.evidence==='string'&&p.evidence.trim());assert(typeof p.statementFileId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId));
 const old=p.oldParent;assert(old&&typeof old.id==='string'&&old.id&&typeof old.account==='string'&&old.account&&typeof old.date==='string');assert(Number.isSafeInteger(old.amount)&&old.amount<0);assert(old.is_parent===true&&!old.is_child&&!old.transfer_id&&!old.reconciled&&!old.schedule,'Historical split ineligible');assert(Array.isArray(old.subtransactions)&&old.subtransactions.length>=2);assert.equal(old.subtransactions.reduce((n,c)=>n+c.amount,0),old.amount,'Split total differs');
 assert(s.accounts.some(a=>a.id===old.account&&!a.closed&&!a.offbudget),'Account unavailable');assert(Array.isArray(p.componentIds)&&p.componentIds.length===old.subtransactions.length&&new Set(p.componentIds).size===p.componentIds.length&&!p.componentIds.includes(old.id),'Invalid components');
 const available=old.subtransactions.map(c=>{assert(c.is_child===true&&c.parent_id===old.id&&Number.isSafeInteger(c.amount)&&c.amount<0&&typeof c.category==='string'&&c.category,'Invalid child');return c});
 const unmatched=[...available];for(const id of p.componentIds){const found=s.transactions.filter(t=>t.id===id);assert.equal(found.length,1,'Component missing');const t=found[0]!;assert(t.account===old.account&&t.date===old.date&&t.amount<0&&!t.transfer_id&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.subtransactions?.length&&!t.reconciled&&!t.schedule,'Invalid component');const matches=unmatched.map((c,i)=>c.amount===t.amount&&c.category===t.category?i:-1).filter(i=>i>=0);assert.equal(matches.length,1,'Component match ambiguous or missing');unmatched.splice(matches[0]!,1);const rec=ledger.cashflows?.[t.imported_id as string];assert(rec&&rec.id===id&&rec.type==='expense'&&rec.account===t.account&&rec.date===t.date&&rec.amount===t.amount&&rec.category===t.category&&rec.status!=='superseded-duplicate','Component missing verified ledger');}
 for(const r of Object.values(ledger.cashflows??{}))assert(![r.id,r.counterpartId].includes(old.id),'Split is ledger owned');for(const r of Object.values(ledger.records??{}))assert.notEqual(r.transactionId,old.id,'Split is ledger owned');
 const found=s.transactions.filter(t=>t.id===old.id);if(!found.length){const audit=ledger.historicalSplitDeduplications?.[old.id];assert(audit,'Absent split without audit');eq(audit.candidate,p,'Audit mismatch');return {action:'existing',id:old.id};}assert.equal(found.length,1);eq(found[0],old,'Historical split identity mismatch');return {action:'retire',id:old.id,retainedIds:p.componentIds};
}
