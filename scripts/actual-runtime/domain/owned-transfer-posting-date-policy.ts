import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface OwnedPostingDateTransaction {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee?: string | null;
  transfer_id?: string | null;
  notes?: string | null;
  imported_id?: string | null;
  category?: unknown;
  reconciled?: unknown;
  is_parent?: unknown;
  is_child?: unknown;
  parent_id?: unknown;
  schedule?: unknown;
  subtransactions?: unknown[] | null;
  starting_balance_flag?: unknown;
  tombstone?: unknown;
  [key: string]: unknown;
}

export interface OwnedPostingDateRecord {
  type: string;
  id: string;
  counterpartId: string;
  currency: string;
  account: string;
  destination: string;
  date: string;
  amount: number;
  category: unknown;
  status?: unknown;
  backup: string;
  verifiedAt: string;
  sourceIds: string[];
  driveFileIds?: string[] | null;
  evidence: string;
  counterpartyEvidence: string;
  [key: string]: unknown;
}

export interface OwnedPostingDateCashflowCandidate {
  cashflow: boolean;
  type: string;
  currency: string;
  account: string;
  destination: string;
  date: string;
  amount: number;
  sourceId: string;
  sourceIds: string[];
  driveFileIds?: string[] | null;
  evidence: string;
  counterpartyEvidence: string;
  notes: string;
  [key: string]: unknown;
}

export interface OwnedPostingDateCandidate {
  ownedTransferPostingDate: unknown;
  currency: string;
  sourceId: string;
  oldCandidate: OwnedPostingDateCashflowCandidate;
  oldRecord: OwnedPostingDateRecord;
  oldOrigin: OwnedPostingDateTransaction;
  oldDestination: OwnedPostingDateTransaction;
  originDate: string;
  destinationDate?: string;
  receiptId: string;
  originStatementId: string;
  destinationStatementId: string;
  statementMessages?: Record<string, string>;
  evidence: string;
  [key: string]: unknown;
}

export interface OwnedPostingDateAccount {
  id: string;
  closed?: unknown;
  offbudget?: unknown;
  [key: string]: unknown;
}

export interface OwnedPostingDatePayee {
  id: string;
  transfer_acct?: string | null;
  [key: string]: unknown;
}

export interface OwnedPostingDateSnapshot {
  accounts: OwnedPostingDateAccount[];
  payees: OwnedPostingDatePayee[];
  transactions: OwnedPostingDateTransaction[];
  [key: string]: unknown;
}

export interface OwnedPostingDateAudit {
  status: string;
  backup?: string;
  verifiedAt?: string;
  planHash?: string;
  candidate?: OwnedPostingDateCandidate;
  [key: string]: unknown;
}

export interface OwnedPostingDateLedgerCashflow {
  id?: string;
  counterpartId?: string;
  sourceIds?: unknown[];
  [key: string]: unknown;
}

export interface OwnedPostingDateLedger {
  cashflows?: Record<string, OwnedPostingDateLedgerCashflow | null | undefined>;
  records?: Record<string, { transactionId?: string; [key: string]: unknown } | null | undefined>;
  ownedTransferPostingDateCorrections?: Record<string, OwnedPostingDateAudit | null | undefined>;
  activeRun?: unknown;
  [key: string]: unknown;
}

export interface OwnedPostingDateImpact {
  account: string;
  date: string;
  delta: number;
}

export type OwnedPostingDateResult =
  | { action: 'correct'; changedId: string; changedIds?: string[]; dailyImpact: OwnedPostingDateImpact[]; planHash: string }
  | { action: 'existing'; changedId: string; changedIds?: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const canon = (value: unknown): unknown => Array.isArray(value)
  ? value.map(canon)
  : isRecord(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canon(value[key])]))
    : value;
const eq = (a: unknown, b: unknown, message?: string): void => assert.deepEqual(canon(a), canon(b), message);
const validDate = (date: unknown): boolean => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date + 'T12:00:00Z').toISOString().slice(0, 10) === date;

export function verifyTransferPostingDateAfter(p: OwnedPostingDateCandidate, before: OwnedPostingDateSnapshot, after: OwnedPostingDateSnapshot): void {
 const expected={...before,transactions:before.transactions.map(t=>t.id===p.oldOrigin.id?{...t,date:p.originDate}:t.id===p.oldDestination.id?{...t,date:p.destinationDate as string}:t)};
 const {transactions:at,...ar}=after,{transactions:bt,...br}=expected;eq(ar,br,'Unrelated budget state or final balances changed');assert.equal(at.length,bt.length);const byId=new Map(at.map(t=>[t.id,t]));assert.equal(byId.size,at.length);for(const t of bt)eq(byId.get(t.id),t,'Transaction differs');
 const days=[p.oldOrigin.date,p.originDate,p.destinationDate!].sort();const start=Date.parse(days[0]),end=Date.parse(days.at(-1)!);for(let day=start;day<=end;day+=86400000){const date=new Date(day).toISOString().slice(0,10);for(const account of [p.oldOrigin.account,p.oldDestination.account]){const sum=(tx: OwnedPostingDateTransaction[])=>tx.filter(t=>t.account===account&&!t.is_child&&t.date<=date).reduce((n,t)=>n+t.amount,0);assert.equal(sum(at),sum(bt),'Daily balance differs')}}
}

export function classifyOwnedPostingDate(candidateInput: unknown, snapshotInput: unknown, ledgerInput: unknown): OwnedPostingDateResult {
 const p = candidateInput as OwnedPostingDateCandidate, s = snapshotInput as OwnedPostingDateSnapshot, l = ledgerInput as OwnedPostingDateLedger;
 const common=Object.hasOwn(p,'statementMessages');const fields=['ownedTransferPostingDate','currency','sourceId','oldCandidate','oldRecord','oldOrigin','oldDestination','originDate','receiptId','originStatementId','destinationStatementId','evidence',...(common?['destinationDate','statementMessages']:[])];
 eq(Object.keys(p).sort(),fields.sort(),'Unexpected owned transfer fields');assert.equal(p.ownedTransferPostingDate,true);assert(Object.hasOwn(BUDGETS,p.currency));
 const a=p.oldOrigin,b=p.oldDestination,r=p.oldRecord,c=p.oldCandidate;assert(a?.id&&b?.id&&a.id!==b.id&&a.account!==b.account,'Distinct reciprocal legs required');
 assert(/^bank:[A-Za-z0-9:_-]+$/.test(p.sourceId),'Invalid bank source');assert(/^[a-f0-9]{16}$/.test(p.receiptId),'Invalid receipt');
 for(const id of [p.originStatementId,p.destinationStatementId])assert(typeof id==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(id),'Statement required');assert.notEqual(p.originStatementId,p.destinationStatementId,'Statements must differ');assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30,'Evidence required');
 assert(validDate(a.date)&&validDate(b.date)&&validDate(p.originDate)&&a.date===b.date,'Invalid original date');const delay=Date.parse(p.originDate)-Date.parse(a.date);assert(delay>=86400000&&delay<=4*86400000,'Posting delay outside bounds');if(common)assert.equal(p.destinationDate,p.originDate,'Statement posting dates must agree');
 assert(Number.isSafeInteger(a.amount)&&a.amount<0&&b.amount===-a.amount&&a.transfer_id===b.id&&b.transfer_id===a.id,'Invalid reciprocal amounts or links');
 assert(r&&r.type==='transfer'&&r.id===a.id&&r.counterpartId===b.id&&r.currency===p.currency&&r.account===a.account&&r.destination===b.account&&r.date===a.date&&r.amount===a.amount&&r.category==null&&(r.status===undefined||r.status==='registered')&&typeof r.backup==='string'&&r.backup&&typeof r.verifiedAt==='string'&&Number.isFinite(Date.parse(r.verifiedAt)),'Unverified original ledger');
 assert(Array.isArray(r.sourceIds)&&r.sourceIds.length>0&&new Set(r.sourceIds).size===r.sourceIds.length&&r.sourceIds.every(x=>/^[a-f0-9]{16}$/.test(x))&&r.sourceIds.includes(p.receiptId),'Original receipt differs');const drives=r.driveFileIds??[];assert(Array.isArray(drives)&&new Set(drives).size===drives.length,'Invalid original statements');const shared=common?Object.values(p.statementMessages??{}):[];if(common){eq(Object.keys(p.statementMessages??{}).sort(),['destination','origin'],'Statement messages required');assert(shared.every(x=>/^[a-f0-9]{16}$/.test(x)&&r.sourceIds.includes(x)&&x!==p.receiptId)&&new Set(shared).size===2,'Invalid shared statement messages')}else assert(drives.length>0&&(drives.includes(p.originStatementId)||drives.includes(p.destinationStatementId)),'Original statement differs');const exclusive=r.sourceIds.filter(x=>!shared.includes(x));
 eq(l.cashflows?.[p.sourceId],r,'Original cashflow ledger changed');
 eq(Object.keys(c??{}).sort(),['cashflow','type','currency','account','destination','date','amount','sourceId','sourceIds',...(Object.hasOwn(c??{},'driveFileIds')?['driveFileIds']:[]),'evidence','counterpartyEvidence','notes'].sort(),'Unexpected original candidate fields');assert(c?.cashflow===true&&c.type==='transfer'&&c.sourceId===p.sourceId&&c.currency===r.currency&&c.account===r.account&&c.destination===r.destination&&c.date===r.date&&c.amount===r.amount&&c.evidence===r.evidence&&c.counterpartyEvidence===r.counterpartyEvidence&&typeof c.notes==='string'&&c.notes.trim(),'Original candidate differs');eq(c.sourceIds,r.sourceIds,'Original receipt list differs');eq(c.driveFileIds??[],drives,'Original statement list differs');
 const originalNotes=[c.notes,...c.sourceIds.map(x=>'https://mail.google.com/mail/u/0/#all/'+x),...(c.driveFileIds??[]).map(x=>'https://drive.google.com/file/d/'+x+'/view'),'source='+c.sourceId].join('\n');assert.equal(a.imported_id,p.sourceId);assert(!b.imported_id);assert.equal(a.notes,originalNotes);assert.equal(b.notes,originalNotes);
 for(const t of [a,b]){assert(!t.category&&!t.reconciled&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.schedule&&!t.subtransactions?.length&&!t.starting_balance_flag&&!t.tombstone,'Invalid owned leg');assert(s.accounts.some(x=>x.id===t.account&&!x.closed&&!x.offbudget),'Account unavailable')}
 const ownedIds: unknown[]=[a.id,b.id];const reciprocalPayees: Array<[OwnedPostingDateTransaction,string]>=[[a,b.account],[b,a.account]];for(const [t,account] of reciprocalPayees){const ps=s.payees.filter(x=>x.transfer_acct===account);assert.equal(ps.length,1,'Ambiguous transfer payee');assert.equal(t.payee,ps[0].id)}
 for(const [key,other] of Object.entries(l.cashflows??{}))if(key!==p.sourceId)assert(!ownedIds.includes(other?.id)&&!ownedIds.includes(other?.counterpartId)&&!exclusive.some(id=>(other?.sourceIds??[]).includes(id)),'Other cashflow ownership conflict');
 for(const [id,other] of Object.entries(l.records??{}))assert(!exclusive.includes(id)&&!ownedIds.includes(other?.transactionId),'Other ledger ownership conflict');
 for(const t of s.transactions){if([a.id,b.id].includes(t.id))continue;assert(t.imported_id!==p.sourceId&&!exclusive.some(id=>String(t.notes??'').includes('/'+id))&&!String(t.notes??'').split('\n').includes('source='+p.sourceId),'Original source reused');const near=[a.date,p.originDate].some(d=>Math.abs(Date.parse(t.date)-Date.parse(d))<=4*86400000);assert(!(near&&((t.account===a.account&&t.amount===a.amount)||(t.account===b.account&&t.amount===b.amount))),'Possible duplicate transfer')}
 const audits=Object.values(l.ownedTransferPostingDateCorrections??{}).filter(x=>x?.candidate?.sourceId===p.sourceId||x?.candidate?.oldOrigin?.id===a.id);assert(audits.length<=1,'Ambiguous correction audit');const audit=l.ownedTransferPostingDateCorrections?.[a.id];if(audits.length)assert.equal(audit,audits[0],'Correction audit keyed to another transfer');if(audit){assert.equal(audit.status,'complete','Pending owned correction requires investigation');assert(audit.backup&&audit.verifiedAt&&/^[a-f0-9]{64}$/.test(audit.planHash??''),'Incomplete correction audit');eq(audit.candidate,p,'Correction audit differs');for(const t of [{...a,date:p.originDate},{...b,date:common?p.destinationDate:b.date}])eq(s.transactions.find(x=>x.id===t.id),t,'Completed leg differs');return{action:'existing',changedId:a.id,...(common?{changedIds:[a.id,b.id]}:{})}}
 for(const t of [a,b]){const found=s.transactions.filter(x=>x.id===t.id);assert.equal(found.length,1,'Missing or duplicate leg');eq(found[0],t,'Owned transfer snapshot changed')}
 const dailyImpact: OwnedPostingDateImpact[]=[];for(const t of common?[a,b]:[a])for(let day=Date.parse(t.date);day<Date.parse(p.originDate);day+=86400000)dailyImpact.push({account:t.account,date:new Date(day).toISOString().slice(0,10),delta:-t.amount});
 const stable=structuredClone(l);delete stable.activeRun;return{action:'correct',changedId:a.id,...(common?{changedIds:[a.id,b.id]}:{}),dailyImpact,planHash:createHash('sha256').update(JSON.stringify(canon({candidate:p,snapshot:s,ledger:stable}))).digest('hex')};
}
