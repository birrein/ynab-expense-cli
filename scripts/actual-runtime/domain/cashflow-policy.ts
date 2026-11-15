import { isDeepStrictEqual } from 'node:util';
import { classifyOwnedPostingDate } from '../../actual-transfer-posting-dates.mjs';
import type { CashflowAction, CashflowCandidate } from '../application/cashflow-operations.ts';
import { validateCashflowCandidate } from './cashflow-classification-policy.ts';
import { validateDistinctGmailStatementExpense, validateDistinctStatementRows, validateDistinctStatementExpense } from './cashflow-statement-evidence-policy.ts';
import { validateDistinctSameOriginTransfer } from './cashflow-same-origin-transfer-policy.ts';
import { validateDistinctVerifiedLinePayment } from './cashflow-verified-line-payment-policy.ts';
import { validateDistinctLegacyLineMatch } from './cashflow-legacy-line-policy.ts';
import { validateDistinctIdenticalStatementRows } from './cashflow-identical-statement-rows-policy.ts';
import { validateDistinctSameDayStatementExpense } from './cashflow-same-day-statement-policy.ts';
import { validateDistinctVerifiedStatementMatches } from './cashflow-verified-statement-matches-policy.ts';
import { validateDistinctAnnotatedLegacyRows } from './cashflow-annotated-legacy-rows-policy.ts';
import { validateDistinctLegacyStatementExpense } from './cashflow-legacy-statement-expense-policy.ts';
import { validateDistinctVerifiedStatementIncome } from './cashflow-verified-statement-income-policy.ts';
import { validateDistinctStatementTransfer, validateDistinctTransfer } from './cashflow-transfer-evidence-policy.ts';

type Row = Record<string, unknown>;
interface Candidate extends Row {
  type: string;
  account: string;
  destination?: string;
  date: string;
  amount: number;
  sourceId: string;
  sourceIds: unknown[];
  driveFileIds?: unknown[] | null;
  notes: string;
  category?: unknown;
  categoryReason?: unknown;
  payeeName?: string;
  distinctIdenticalStatementRows?: unknown;
  distinctGmailStatementExpense?: unknown;
  distinctStatementRows?: unknown;
  distinctVerifiedStatementIncome?: unknown;
  distinctLegacyStatementExpense?: unknown;
  distinctAnnotatedLegacyRows?: unknown;
  distinctVerifiedStatementMatches?: unknown;
  distinctSameDayStatementExpense?: unknown;
  distinctSameOriginTransfer?: unknown;
  distinctLegacyLineMatch?: unknown;
  distinctVerifiedLinePayment?: unknown;
}
interface Transaction extends Row {
  id: string;
  account: string;
  date: string;
  amount: number;
  imported_id?: string | null;
  payee?: string | null;
  category?: unknown;
  notes?: string | null;
  transfer_id?: string | null;
}
interface Snapshot extends Row {
  transactions: Transaction[];
  payees: Row[];
  accounts: Row[];
  categories: Row[];
}
interface Ledger extends Row {
  distinctInterestIntents?: Record<string, Row | null | undefined>;
  ownedTransferPostingDateCorrections?: Record<string, Row | null | undefined>;
}

export function notes(candidate: CashflowCandidate): string {
  const c = candidate;
  return [c.notes, ...(c.type === 'expense' && c.category == null ? ['Categoría pendiente: ' + c.categoryReason] : []), ...c.sourceIds.map(x => 'https://mail.google.com/mail/u/0/#all/' + x), ...(c.driveFileIds ?? []).map(x => 'https://drive.google.com/file/d/' + x + '/view'), 'source=' + c.sourceId].filter(Boolean).join('\n');
}

export function pendingInterestSourceConflict(candidate: unknown, ledger: unknown): boolean {
  const encoded = JSON.stringify(candidate) as string;
  const l = ledger as Ledger;
  return Object.values(l.distinctInterestIntents ?? {}).some(a => a?.status === 'pending' && a.candidate && [(a.candidate as Row).sourceId, ...(((a.candidate as Row).sourceIds as unknown[] | undefined) ?? [])].some(id => typeof id === 'string' && id && encoded.includes(id)));
}

export function classifyCashflow(candidateInput: CashflowCandidate, snapshotInput: Snapshot, ledgerInput: Ledger = {}, readbackId: string | null = null): CashflowAction {
 const c = candidateInput as Candidate,s = snapshotInput as Snapshot,ledger = ledgerInput as Ledger;
 const validation=validateCashflowCandidate(c,s,ledger);if(!validation.ok)return validation.action;
 const {payeeAction,isActiveAccount:active}=validation;
 if(Object.hasOwn(c,'distinctGmailStatementExpense')){
  const validation=validateDistinctGmailStatementExpense(c,s,ledger);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctSameOriginTransfer')){
  const validation=validateDistinctSameOriginTransfer(c,s,ledger,active);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctVerifiedLinePayment')){
  const validation=validateDistinctVerifiedLinePayment(c,s,ledger);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctLegacyLineMatch')){
  const validation=validateDistinctLegacyLineMatch(c,s,ledger,active);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctIdenticalStatementRows')){
  const validation=validateDistinctIdenticalStatementRows(c,s,ledger,payeeAction);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctSameDayStatementExpense')){
  const validation=validateDistinctSameDayStatementExpense(c,s,ledger);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctVerifiedStatementMatches')){
  const validation=validateDistinctVerifiedStatementMatches(c,s,ledger);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctAnnotatedLegacyRows')){
  const validation=validateDistinctAnnotatedLegacyRows(c,s,payeeAction);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctLegacyStatementExpense')){
  const validation=validateDistinctLegacyStatementExpense(c,s,payeeAction);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctVerifiedStatementIncome')){
  const validation=validateDistinctVerifiedStatementIncome(c,s,ledger,readbackId);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctStatementRows')){
  const validation=validateDistinctStatementRows(c,s,ledger);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctStatementExpense')){
  const validation=validateDistinctStatementExpense(c,s,ledger);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctStatementTransfer')){
  const validation=validateDistinctStatementTransfer(c,s,active);if(validation.action==='review')return validation;
 }
 if(Object.hasOwn(c,'distinctTransfer')){
  const validation=validateDistinctTransfer(c,s,active);if(validation.action==='review')return validation;
 }
 const existing=s.transactions.filter(t=>t.imported_id===c.sourceId);
 const ownedAudits=Object.values(ledger.ownedTransferPostingDateCorrections??{}).filter(a=>((a?.candidate as Row|undefined)?.sourceId===c.sourceId||((a?.candidate as Row|undefined)?.oldOrigin as Row|undefined)?.id===existing[0]?.id));
 if(ownedAudits.length){
  if(ownedAudits.length!==1||existing.length!==1)return review('Ambiguous owned posting audit');const audit=ownedAudits[0]!;
  if(audit.status!=='complete'||!audit.backup||!audit.verifiedAt||!/^[a-f0-9]{64}$/.test((audit.planHash as string | undefined)??'')||!isDeepStrictEqual((audit.candidate as Row | undefined)?.oldCandidate,c))return review('Owned posting audit or original candidate differs');
  try{const check=classifyOwnedPostingDate(audit.candidate,s,ledger);if(check.action!=='existing'||check.changedId!==existing[0].id)return review('Owned posting audit differs');}catch{return review('Owned posting audit failed verification')}
  return{action:'existing',id:existing[0].id as string,counterpartId:((audit.candidate as Row).oldDestination as Row).id as string,ownedPostingDate:true};
 }
 if(existing.length>1)return review('Duplicate source');
 if(existing.length){const t=existing[0]!;if(t.account!==c.account||t.date!==c.date||t.amount!==c.amount||t.notes!==notes(c as unknown as CashflowCandidate))return review('Existing source conflicts');
  if(c.type==='income'||c.type==='expense'){const p=s.payees.find(x=>x.id===t.payee);if(t.transfer_id||(t.category??null)!==(c.category??null)||p?.name!==c.payeeName)return review('Existing cashflow conflicts');return{action:'existing',id:t.id as string}}
  const other=s.transactions.find(x=>x.id===t.transfer_id);if(!other||other.transfer_id!==t.id||other.account!==c.destination||other.amount!==-c.amount||other.date!==c.date||t.category||other.category)return review('Transfer pair incomplete or conflicting');return{action:'existing',id:t.id as string,counterpartId:other.id as string};
 }
 const date=Date.parse(c.date+'T00:00:00Z');if(!Number.isFinite(date))return review('Invalid date');
 const matches=s.transactions.filter(t=>Math.abs(Date.parse(t.date as string+'T00:00:00Z')-date)<=4*86400000&&((t.account===c.account&&t.amount===c.amount)||(c.type==='transfer'&&t.account===c.destination&&t.amount===-c.amount)));
 if(c.distinctIdenticalStatementRows){const d=c.distinctIdenticalStatementRows as Row,priorTransaction=d.priorTransaction as Row,otherMerchant=d.otherMerchant as (Row&{priorTransaction:Row})|undefined;const expected=[priorTransaction.id,...(otherMerchant?[otherMerchant.priorTransaction.id]:[])].sort(),actual=matches.map(t=>t.id).sort();if(!isDeepStrictEqual(actual,expected))return review('Identical statement rows do not cover all matches');return{action:'create',payeeAction,...(c.category==null?{label:'Actual/Review'}:{})};}
 if(c.distinctVerifiedStatementIncome)return{action:'create',payeeAction};
 if(c.distinctGmailStatementExpense){const d=c.distinctGmailStatementExpense as Row,priorTransaction=d.priorTransaction as Row;if(matches.length!==1||matches[0]!.id!==priorTransaction.id)return review('Gmail statement evidence does not cover all matches');return{action:'create',payeeAction,...(c.category==null?{label:'Actual/Review'}:{})};}
 if(c.distinctStatementRows){const d=c.distinctStatementRows as {matches:Array<{transaction:Row}>},expected=d.matches.map(x=>x.transaction.id).sort(),actual=matches.map(x=>x.id).sort();if(!isDeepStrictEqual(actual,expected))return review('Distinct statement rows do not cover all matches');return{action:'create',payeeAction};}
 if(c.distinctLegacyStatementExpense){const d=c.distinctLegacyStatementExpense as Row,existingTransaction=d.existingTransaction as Row;if(matches.length!==1||matches[0]!.id!==existingTransaction.id)return review('Legacy statement expense does not cover all matches');return{action:'create',payeeAction};}
 if(c.distinctAnnotatedLegacyRows){const d=c.distinctAnnotatedLegacyRows as Row,existingTransaction=d.existingTransaction as Row;if(matches.length!==1||matches[0]!.id!==existingTransaction.id)return review('Annotated legacy rows do not cover all matches');return{action:'create',payeeAction,...(c.category==null?{label:'Actual/Review'}:{})};}
 if(c.distinctVerifiedStatementMatches){const d=c.distinctVerifiedStatementMatches as {matches:Array<{transaction:Row}>},expected=d.matches.map(x=>x.transaction.id).sort(),actual=matches.map(x=>x.id).sort();if(!isDeepStrictEqual(actual,expected))return review('Verified statement rows do not cover all matches');return{action:'create',payeeAction,...(c.category==null?{label:'Actual/Review'}:{})};}
 if(c.distinctSameDayStatementExpense){const d=c.distinctSameDayStatementExpense as Row,priorTransaction=d.priorTransaction as Row;if(matches.length!==1||matches[0]!.id!==priorTransaction.id)return review('Same-day statement evidence does not cover all matches');return{action:'create',payeeAction,...(c.category==null?{label:'Actual/Review'}:{})};}
 if(c.distinctSameOriginTransfer){const d=c.distinctSameOriginTransfer as Row,priorOrigin=d.priorOrigin as Row;if(matches.length!==1||matches[0]!.id!==priorOrigin.id)return review('Same-origin evidence does not cover all matches');return{action:'create'};}
 if(c.distinctLegacyLineMatch){const d=c.distinctLegacyLineMatch as Row,priorTransaction=d.priorTransaction as Row;if(matches.length!==1||matches[0]!.id!==priorTransaction.id)return review('Legacy line evidence does not cover all matches');return{action:'create'};}
 if(c.distinctVerifiedLinePayment){const d=c.distinctVerifiedLinePayment as Row,priorOrigin=d.priorOrigin as Row,priorDestination=d.priorDestination as Row,expected=[priorOrigin.id,priorDestination.id].sort(),actual=matches.map(t=>t.id).sort();if(!isDeepStrictEqual(actual,expected))return review('Verified line evidence does not cover all matches');return{action:'create'};}
 const distinct=(c.distinctTransfer??c.distinctStatementTransfer??c.distinctStatementExpense) as Row|undefined;
 if(matches.length&&!(distinct&&matches.length===1&&matches[0]!.id===(distinct.existingDestinationId??distinct.existingId)))return review('Possible duplicate on an account');
 if(distinct&&matches.length!==1)return review('Distinct transfer match missing');
 return{action:'create',...(payeeAction?{payeeAction}:{}),...(c.type==='expense'&&c.category==null?{label:'Actual/Review'}:{})};
}

function review(reason: string): CashflowAction {
  return { action: 'review', reason };
}
