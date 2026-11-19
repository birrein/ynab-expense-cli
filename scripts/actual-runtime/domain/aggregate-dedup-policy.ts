import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';

export interface AggregateDedupComponent extends Record<string, unknown> {
 id: string; account: string; date: string; amount: number; payee: string; category: unknown; notes: unknown; imported_id: string; transfer_id: string | null;
}
export interface AggregateDedupCandidate extends Record<string, unknown> {
 aggregateDuplicateRetirement: boolean; currency: keyof typeof BUDGETS; aggregateId: string; sourceId: string; account: string; date: string; amount: number; payee: string;
 components: AggregateDedupComponent[]; statementFileId: string; evidence: string;
 historicalAggregate?: { category: unknown; notes: unknown; imported_id: unknown };
 componentDateEvidence?: { receiptDate: string; receiptMessageId: string };
 historicalIssuerAlias?: { aggregatePayee: string; componentName: string; historicalName: string };
}
export interface AggregateDedupTransaction extends Record<string, unknown> {
 id: string; account: string; date: string; amount: number; payee: string; category?: unknown; notes?: unknown; imported_id?: unknown; transfer_id?: unknown;
 is_parent?: unknown; is_child?: unknown; parent_id?: unknown; subtransactions?: unknown[] | null; reconciled?: unknown; schedule?: unknown;
}
export interface AggregateDedupSnapshot extends Record<string, unknown> {
 accounts: Array<{ id: string; closed?: unknown; offbudget?: unknown }>; categories: unknown[]; payees: Array<{ id: string; name: string }>;
 rules: unknown[]; schedules: unknown[]; balances: Record<string, number>; transactions: AggregateDedupTransaction[];
}
export interface AggregateDedupCashflow extends Record<string, unknown> {
 id: string; type?: string; account?: string; date?: string; amount?: number; status?: string;
}
export interface AggregateDedupLedger extends Record<string, unknown> {
 cashflows?: Record<string, AggregateDedupCashflow>; records?: Record<string, { transactionId: string }>;
 aggregateDuplicateRetirements?: Record<string, { candidate: AggregateDedupCandidate; backup?: string; verifiedAt?: string }>;
}
export type AggregateDedupAction = { action: 'retire' | 'existing'; id: string };

const keys = new Set(['aggregateDuplicateRetirement','currency','aggregateId','sourceId','account','date','amount','payee','components','statementFileId','evidence','historicalAggregate','componentDateEvidence','historicalIssuerAlias']);
const ckeys = ['id','account','date','amount','payee','category','notes','imported_id','transfer_id'];
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canon(a),canon(b),m);
type AggregateDedupHistoricalAliasCandidate = AggregateDedupCandidate & { historicalAggregate: NonNullable<AggregateDedupCandidate['historicalAggregate']>; historicalIssuerAlias: NonNullable<AggregateDedupCandidate['historicalIssuerAlias']> };
function validateHistoricalIssuerAlias(p: AggregateDedupCandidate, s: AggregateDedupSnapshot): void {
 if(p.historicalIssuerAlias!==undefined){const h=p.historicalIssuerAlias;assert(p.historicalAggregate&&h&&typeof h==='object'&&!Array.isArray(h),'Alias requires historical aggregate');if(p.historicalAggregate!==undefined)validateHistoricalIssuerAliasDetails({...p,historicalAggregate:p.historicalAggregate,historicalIssuerAlias:h},s,h);}
}
function validateHistoricalIssuerAliasDetails(p: AggregateDedupHistoricalAliasCandidate, s: AggregateDedupSnapshot, h: NonNullable<AggregateDedupCandidate['historicalIssuerAlias']>): void {
 eq(Object.keys(h).sort(),['aggregatePayee','componentName','historicalName']);assert.equal(h.historicalName,'Falabella');assert.equal(h.componentName,'Banco Falabella');assert(typeof h.aggregatePayee==='string'&&h.aggregatePayee!==p.payee);assert.equal(s.payees.find(x=>x.id===h.aggregatePayee)?.name,h.historicalName,'Historical issuer mismatch');assert.equal(s.payees.find(x=>x.id===p.payee)?.name,h.componentName,'Component issuer mismatch');assert(p.historicalAggregate.category&&p.components.every(x=>x.category===p.historicalAggregate.category),'Alias category mismatch');
}

export function classifyAggregateDedup(p: AggregateDedupCandidate, s: AggregateDedupSnapshot, ledger: AggregateDedupLedger): AggregateDedupAction {
 assert.equal(p.aggregateDuplicateRetirement,true);for(const k of Object.keys(p))assert(keys.has(k),'Unknown field');assert(Object.hasOwn(BUDGETS,p.currency));for(const k of ['aggregateId','sourceId','account','date','payee','statementFileId','evidence'])assert(typeof p[k]==='string'&&p[k].trim(),'Missing '+k);assert(/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId));assert(/^\d{4}-\d\d-\d\d$/.test(p.date)&&Number.isFinite(Date.parse(p.date))&&new Date(p.date+'T12:00:00Z').toISOString().slice(0,10)===p.date);assert(Number.isSafeInteger(p.amount)&&p.amount<0);assert(s.accounts.some(a=>a.id===p.account&&!a.closed&&!a.offbudget));
 assert(Array.isArray(p.components)&&p.components.length>=2);assert.equal(new Set(p.components.map(x=>x.id)).size,p.components.length);assert(!p.components.some(x=>x.id===p.aggregateId));assert.equal(p.components.reduce((sum,x)=>sum+x.amount,0),p.amount,'Component sum mismatch');
 validateHistoricalIssuerAlias(p,s);
 if(p.componentDateEvidence!==undefined){const d=p.componentDateEvidence;assert(!p.historicalAggregate,'Dated components only support ledger aggregate');assert(d&&typeof d==='object'&&!Array.isArray(d));eq(Object.keys(d).sort(),['receiptDate','receiptMessageId']);assert(/^\d{4}-\d\d-\d\d$/.test(d.receiptDate)&&Number.isFinite(Date.parse(d.receiptDate))&&new Date(d.receiptDate+'T12:00:00Z').toISOString().slice(0,10)===d.receiptDate,'Invalid receipt date');assert.equal(Date.parse(p.date)-Date.parse(d.receiptDate),86400000,'Statement must follow receipt by one day');assert(/^[a-f0-9]{16}$/.test(d.receiptMessageId),'Invalid Gmail receipt');}
 for(const x of p.components){eq(Object.keys(x).sort(),[...ckeys].sort(),'Component fields mismatch');assert.equal(x.account,p.account);assert.equal(x.date,p.componentDateEvidence?.receiptDate??p.date);assert.equal(x.payee,p.payee);assert(Number.isSafeInteger(x.amount)&&x.amount<0);const a=s.transactions.filter(t=>t.id===x.id);assert.equal(a.length,1,'Component missing');const t=a[0]!;for(const k of ckeys)assert.equal(t[k]??null,x[k]??null,'Component mismatch '+k);assert(!t.transfer_id&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.subtransactions?.length&&!t.reconciled&&!t.schedule,'Invalid component');}
 const historical=p.historicalAggregate!==undefined;let record=ledger.cashflows?.[p.sourceId]??{id:'',type:'',account:'',date:'',amount:0};if(p.historicalAggregate!==undefined){const h=p.historicalAggregate;assert(h&&typeof h==='object'&&!Array.isArray(h));eq(Object.keys(h).sort(),['category','imported_id','notes']);assert.equal(p.sourceId,p.aggregateId,'Historical source must equal transaction id');for(const x of p.components){const cr=ledger.cashflows?.[x.imported_id];assert(cr&&cr.id===x.id&&cr.type==='expense'&&cr.account===x.account&&cr.date===x.date&&cr.amount===x.amount&&cr.status!=='superseded-duplicate','Component ledger mismatch');}for(const r of Object.values(ledger.cashflows??{}))assert(![r.id,r.counterpartId].includes(p.aggregateId),'Historical aggregate is ledger owned');for(const r of Object.values(ledger.records??{}))assert.notEqual(r.transactionId,p.aggregateId,'Historical aggregate is ledger owned');}else assert(record&&record.id===p.aggregateId&&record.type==='expense'&&record.account===p.account&&record.date===p.date&&record.amount===p.amount,'Ledger mismatch');const ag=s.transactions.filter(t=>t.id===p.aggregateId);
 if(!ag.length){const audit=ledger.aggregateDuplicateRetirements?.[p.aggregateId];assert(audit&&(historical||record.status==='superseded-duplicate'),'Missing audit');eq(audit.candidate,p,'Audit mismatch');return{action:'existing',id:p.aggregateId};}
 assert.equal(ag.length,1);const t=ag[0]!;assert(!t.transfer_id&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.subtransactions?.length&&!t.reconciled&&!t.schedule,'Invalid aggregate');let historicalFields:Record<string,unknown>={},historicalImportedId:unknown;if(p.historicalAggregate!==undefined){historicalFields={category:p.historicalAggregate.category,notes:p.historicalAggregate.notes};historicalImportedId=p.historicalAggregate.imported_id;}for(const [k,v] of Object.entries({account:p.account,date:p.date,amount:p.amount,payee:p.historicalIssuerAlias?.aggregatePayee??p.payee,imported_id:historical?historicalImportedId:p.sourceId,...(historical?historicalFields:{})}))assert.equal(t[k]??null,v??null,'Aggregate mismatch '+k);return {action:'retire',id:p.aggregateId};
}
