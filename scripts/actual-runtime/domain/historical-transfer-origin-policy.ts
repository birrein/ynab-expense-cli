import assert from 'node:assert/strict';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface TransferOriginTransaction extends Record<string, unknown> {
 id: string; account: string; amount: number; payee: string; date: string;
 transfer_id: string; subtransactions?: unknown[]; notes?: string | null;
}
export interface TransferOriginCandidate extends Record<string, unknown> {
 historicalTransferOriginCorrection: boolean; currency: string;
 oldOrigin: TransferOriginTransaction; oldDestination: TransferOriginTransaction;
 newOrigin: string; receiptId: string; originStatementId: string;
 destinationStatementId: string; evidence: string;
}
export interface TransferOriginSnapshot extends Record<string, unknown> {
 accounts: {id: string; closed?: boolean; offbudget?: boolean}[];
 payees: {id: string; transfer_acct?: string | null}[];
 transactions: TransferOriginTransaction[]; balances: Record<string, number>;
}
export interface TransferOriginAudit {
 status: string; candidate: TransferOriginCandidate; backup: string; verifiedAt?: string;
}
export interface TransferOriginLedger extends Record<string, unknown> {
 records?: Record<string, {transactionId?: string}>;
 cashflows?: Record<string, {id?: string; counterpartId?: string; sourceIds?: string[]}>;
 transferOriginCorrections?: Record<string, TransferOriginAudit>;
}
export interface TransferOriginAction {action: 'existing' | 'correct'; newPayee: string}
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v==='object' ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string, unknown>)[k])])) : v;
export const transferOriginEqual = (a: unknown,b: unknown,m?: string): void => assert.deepEqual(canon(a),canon(b),m);
const eq=transferOriginEqual;
const keys=['historicalTransferOriginCorrection','currency','oldOrigin','oldDestination','newOrigin','receiptId','originStatementId','destinationStatementId','evidence'].sort();

export function classifyTransferOrigin(p: TransferOriginCandidate,s: TransferOriginSnapshot,ledger: TransferOriginLedger): TransferOriginAction {
 eq(Object.keys(p).sort(),keys,'Unexpected or missing field');assert.equal(p.historicalTransferOriginCorrection,true);assert(Object.hasOwn(BUDGETS,p.currency));
 const a=p.oldOrigin,b=p.oldDestination;assert(a&&b&&a.id&&b.id&&a.id!==b.id);assert.equal(new Set([a.account,b.account,p.newOrigin]).size,3,'Distinct accounts required');
 assert(/^\d{4}-\d{2}-\d{2}$/.test(a.date)&&Number.isFinite(Date.parse(a.date))&&new Date(a.date+'T12:00:00Z').toISOString().slice(0,10)===a.date&&a.date===b.date,'Invalid date');
 assert(Number.isSafeInteger(a.amount)&&a.amount<0&&b.amount===-a.amount&&a.transfer_id===b.id&&b.transfer_id===a.id,'Invalid reciprocal pair');
 assert(typeof p.receiptId==='string'&&/^[a-f0-9]{16}$/.test(p.receiptId),'Receipt ID required');for(const id of [p.originStatementId,p.destinationStatementId])assert(typeof id==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(id),'Statement ID required');assert.notEqual(p.originStatementId,p.destinationStatementId);assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30,'Evidence required');
 for(const t of [a,b])assert(!t.category&&!t.imported_id&&!t.notes&&!t.reconciled&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.schedule&&!t.subtransactions?.length&&!t.starting_balance_flag&&!t.tombstone,'Invalid historical leg');
 for(const id of [a.account,b.account,p.newOrigin])assert(s.accounts.some(x=>x.id===id&&!x.closed&&!x.offbudget),'Account unavailable');
 const payee=(id: string)=>{const found=s.payees.filter(x=>x.transfer_acct===id);assert.equal(found.length,1,'Ambiguous transfer payee');return found[0].id};
 assert.equal(a.payee,payee(b.account));assert.equal(b.payee,payee(a.account));const newPayee=payee(p.newOrigin);
 const audit=ledger.transferOriginCorrections?.[a.id];if(audit){assert.equal(audit.status,'complete','Pending correction requires investigation');eq(audit.candidate,p,'Audit mismatch');eq(s.transactions.find(t=>t.id===a.id),{...a,account:p.newOrigin},'Corrected origin differs');eq(s.transactions.find(t=>t.id===b.id),{...b,payee:newPayee},'Corrected destination differs');return{action:'existing',newPayee}}
 for(const old of [a,b]){const found=s.transactions.filter(t=>t.id===old.id);assert.equal(found.length,1,'Missing or duplicate leg');eq(found[0],old,'Historical snapshot changed')}
 for(const r of Object.values(ledger.records??{}))assert(![a.id,b.id].includes(r.transactionId!),'Ledger ownership conflict');assert(!ledger.records?.[p.receiptId],'Receipt already owned');
 for(const r of Object.values(ledger.cashflows??{}))assert(![a.id,b.id].includes(r.id!)&&![a.id,b.id].includes(r.counterpartId!)&&!(r.sourceIds??[]).includes(p.receiptId),'Ledger source conflict');
 for(const t of s.transactions){if([a.id,b.id].includes(t.id))continue;assert(!String(t.notes??'').includes('https://mail.google.com/mail/u/0/#all/'+p.receiptId),'Receipt linked elsewhere');if(!t.date)continue;const near=Math.abs(Date.parse(t.date)-Date.parse(a.date))<=4*86400000;assert(!(near&&(([a.account,p.newOrigin].includes(t.account)&&t.amount===a.amount)||(t.account===b.account&&t.amount===b.amount))),'Possible duplicate transfer')}
 return{action:'correct',newPayee};
}
