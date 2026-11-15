import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { classifyOwnedPostingDate } from './actual-transfer-posting-dates.mjs';
import { validateCashflowCandidate } from './actual-runtime/domain/cashflow-classification-policy.ts';
import {
 validateDistinctGmailStatementExpense,
 validateDistinctStatementRows,
 validateDistinctStatementExpense,
} from './actual-runtime/domain/cashflow-statement-evidence-policy.ts';
import { validateDistinctSameOriginTransfer } from './actual-runtime/domain/cashflow-same-origin-transfer-policy.ts';
import { validateDistinctVerifiedLinePayment } from './actual-runtime/domain/cashflow-verified-line-payment-policy.ts';
import { validateDistinctLegacyLineMatch } from './actual-runtime/domain/cashflow-legacy-line-policy.ts';
import { validateDistinctIdenticalStatementRows } from './actual-runtime/domain/cashflow-identical-statement-rows-policy.ts';
import { validateDistinctSameDayStatementExpense } from './actual-runtime/domain/cashflow-same-day-statement-policy.ts';
import { validateDistinctVerifiedStatementMatches } from './actual-runtime/domain/cashflow-verified-statement-matches-policy.ts';
import { validateDistinctAnnotatedLegacyRows } from './actual-runtime/domain/cashflow-annotated-legacy-rows-policy.ts';
import { validateDistinctLegacyStatementExpense } from './actual-runtime/domain/cashflow-legacy-statement-expense-policy.ts';
import { validateDistinctVerifiedStatementIncome } from './actual-runtime/domain/cashflow-verified-statement-income-policy.ts';
const review=reason=>({action:'review',reason});
const notes=c=>[c.notes,...(c.type==='expense'&&c.category==null?['Categoría pendiente: '+c.categoryReason]:[]),...c.sourceIds.map(x=>'https://mail.google.com/mail/u/0/#all/'+x),...(c.driveFileIds??[]).map(x=>'https://drive.google.com/file/d/'+x+'/view'),'source='+c.sourceId].filter(Boolean).join('\n');
export function pendingInterestSourceConflict(candidate,ledger){const encoded=JSON.stringify(candidate);return Object.values(ledger.distinctInterestIntents??{}).some(a=>a?.status==='pending'&&a.candidate&&[a.candidate.sourceId,...(a.candidate.sourceIds??[])].some(id=>typeof id==='string'&&id&&encoded.includes(id)));}
export function classifyCashflow(c,s,ledger={},readbackId=null){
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
  const d=c.distinctStatementTransfer,allowed=['existingOriginId','existingDestinationId','existingSourceId','existingStatementDate','statementFileId','evidence'];
  if(c.type!=='transfer'||!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).some(k=>!allowed.includes(k))||typeof d.existingOriginId!=='string'||!d.existingOriginId||typeof d.existingDestinationId!=='string'||!d.existingDestinationId||typeof d.evidence!=='string'||!d.evidence.trim()||typeof d.existingSourceId!=='string'||!/^[a-f0-9]+$/.test(d.existingSourceId)||c.sourceIds.includes(d.existingSourceId)||!/^\d{4}-\d\d-\d\d$/.test(d.existingStatementDate)||(!Number.isFinite(Date.parse(d.existingStatementDate))||new Date(d.existingStatementDate+'T12:00:00Z').toISOString().slice(0,10)!==d.existingStatementDate)||(c.driveFileIds??[]).length<2||!(c.driveFileIds??[]).includes(d.statementFileId))return review('Invalid distinct statement transfer evidence');
  const prior=s.transactions.find(t=>t.id===d.existingOriginId),leg=s.transactions.find(t=>t.id===d.existingDestinationId);
  if(!prior||!leg||prior.id===leg.id||prior.account===c.account||prior.account===c.destination||!active(prior.account)||prior.date!==leg.date||prior.date===c.date||Math.abs(Date.parse(prior.date)-Date.parse(d.existingStatementDate))>86400000||d.existingStatementDate===c.date||prior.amount!==c.amount||leg.amount!==-c.amount||leg.account!==c.destination||prior.transfer_id!==leg.id||leg.transfer_id!==prior.id||s.payees.filter(x=>x.transfer_acct===prior.account).length!==1||leg.payee!==s.payees.find(x=>x.transfer_acct===prior.account)?.id||prior.payee!==s.payees.find(x=>x.transfer_acct===c.destination)?.id||prior.category||leg.category||prior.is_parent||prior.is_child||leg.is_parent||leg.is_child||!String(prior.notes??'').includes(d.existingSourceId)||!String(leg.notes??'').includes(d.existingSourceId))return review('Conflicting distinct statement transfer pair');
 }
 if(Object.hasOwn(c,'distinctTransfer')){
  const d=c.distinctTransfer,allowed=['existingOriginId','existingDestinationId','existingSourceIds','statementFileId','evidence'];
  if(c.type!=='transfer'||!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).some(k=>!allowed.includes(k))||typeof d.existingOriginId!=='string'||!d.existingOriginId||typeof d.existingDestinationId!=='string'||!d.existingDestinationId||typeof d.evidence!=='string'||!d.evidence.trim()||!Array.isArray(d.existingSourceIds)||!d.existingSourceIds.length||new Set(d.existingSourceIds).size!==d.existingSourceIds.length||!d.existingSourceIds.every(x=>typeof x==='string'&&/^[a-f0-9]+$/.test(x)&&!c.sourceIds.includes(x))||!c.sourceIds.length||!(c.driveFileIds??[]).includes(d.statementFileId))return review('Invalid distinct transfer evidence');
  const prior=s.transactions.find(t=>t.id===d.existingOriginId),leg=s.transactions.find(t=>t.id===d.existingDestinationId);
  if(!prior||!leg||prior.id===leg.id||prior.account===c.account||prior.account===c.destination||!active(prior.account)||prior.date!==c.date||leg.date!==c.date||prior.amount!==c.amount||leg.amount!==-c.amount||leg.account!==c.destination||prior.transfer_id!==leg.id||leg.transfer_id!==prior.id||prior.category||leg.category||prior.is_parent||prior.is_child||leg.is_parent||leg.is_child)return review('Conflicting distinct transfer pair');
 }
 const existing=s.transactions.filter(t=>t.imported_id===c.sourceId);
 const ownedAudits=Object.values(ledger.ownedTransferPostingDateCorrections??{}).filter(a=>a?.candidate?.sourceId===c.sourceId||a?.candidate?.oldOrigin?.id===existing[0]?.id);
 if(ownedAudits.length){
  if(ownedAudits.length!==1||existing.length!==1)return review('Ambiguous owned posting audit');const audit=ownedAudits[0];
  if(audit.status!=='complete'||!audit.backup||!audit.verifiedAt||!/^[a-f0-9]{64}$/.test(audit.planHash??'')||!isDeepStrictEqual(audit.candidate?.oldCandidate,c))return review('Owned posting audit or original candidate differs');
  try{const check=classifyOwnedPostingDate(audit.candidate,s,ledger);if(check.action!=='existing'||check.changedId!==existing[0].id)return review('Owned posting audit differs');}catch{return review('Owned posting audit failed verification')}
  return{action:'existing',id:existing[0].id,counterpartId:audit.candidate.oldDestination.id,ownedPostingDate:true};
 }
 if(existing.length>1)return review('Duplicate source');
 if(existing.length){const t=existing[0];if(t.account!==c.account||t.date!==c.date||t.amount!==c.amount||t.notes!==notes(c))return review('Existing source conflicts');
  if(c.type==='income'||c.type==='expense'){const p=s.payees.find(x=>x.id===t.payee);if(t.transfer_id||(t.category??null)!==(c.category??null)||p?.name!==c.payeeName)return review('Existing cashflow conflicts');return{action:'existing',id:t.id}}
  const other=s.transactions.find(x=>x.id===t.transfer_id);if(!other||other.transfer_id!==t.id||other.account!==c.destination||other.amount!==-c.amount||other.date!==c.date||t.category||other.category)return review('Transfer pair incomplete or conflicting');return{action:'existing',id:t.id,counterpartId:other.id};
 }
 const date=Date.parse(c.date+'T00:00:00Z');if(!Number.isFinite(date))return review('Invalid date');
 const matches=s.transactions.filter(t=>Math.abs(Date.parse(t.date+'T00:00:00Z')-date)<=4*86400000&&((t.account===c.account&&t.amount===c.amount)||(c.type==='transfer'&&t.account===c.destination&&t.amount===-c.amount)));
 if(c.distinctIdenticalStatementRows){const d=c.distinctIdenticalStatementRows,expected=[d.priorTransaction.id,...(d.otherMerchant?[d.otherMerchant.priorTransaction.id]:[])].sort(),actual=matches.map(t=>t.id).sort();if(!isDeepStrictEqual(actual,expected))return review('Identical statement rows do not cover all matches');return{action:'create',payeeAction,...(c.category==null?{label:'Actual/Review'}:{})};}
 if(c.distinctVerifiedStatementIncome)return{action:'create',payeeAction};
 if(c.distinctGmailStatementExpense){if(matches.length!==1||matches[0].id!==c.distinctGmailStatementExpense.priorTransaction.id)return review('Gmail statement evidence does not cover all matches');return{action:'create',payeeAction,...(c.category==null?{label:'Actual/Review'}:{})};}
 if(c.distinctStatementRows){const expected=c.distinctStatementRows.matches.map(x=>x.transaction.id).sort(),actual=matches.map(x=>x.id).sort();if(!isDeepStrictEqual(actual,expected))return review('Distinct statement rows do not cover all matches');return{action:'create',payeeAction};}
 if(c.distinctLegacyStatementExpense){if(matches.length!==1||matches[0].id!==c.distinctLegacyStatementExpense.existingTransaction.id)return review('Legacy statement expense does not cover all matches');return{action:'create',payeeAction};}
 if(c.distinctAnnotatedLegacyRows){if(matches.length!==1||matches[0].id!==c.distinctAnnotatedLegacyRows.existingTransaction.id)return review('Annotated legacy rows do not cover all matches');return{action:'create',payeeAction,...(c.category==null?{label:'Actual/Review'}:{})};}
 if(c.distinctVerifiedStatementMatches){const expected=c.distinctVerifiedStatementMatches.matches.map(x=>x.transaction.id).sort(),actual=matches.map(x=>x.id).sort();if(!isDeepStrictEqual(actual,expected))return review('Verified statement rows do not cover all matches');return{action:'create',payeeAction,...(c.category==null?{label:'Actual/Review'}:{})};}
 if(c.distinctSameDayStatementExpense){if(matches.length!==1||matches[0].id!==c.distinctSameDayStatementExpense.priorTransaction.id)return review('Same-day statement evidence does not cover all matches');return{action:'create',payeeAction,...(c.category==null?{label:'Actual/Review'}:{})};}
 if(c.distinctSameOriginTransfer){if(matches.length!==1||matches[0].id!==c.distinctSameOriginTransfer.priorOrigin.id)return review('Same-origin evidence does not cover all matches');return{action:'create'};}
 if(c.distinctLegacyLineMatch){if(matches.length!==1||matches[0].id!==c.distinctLegacyLineMatch.priorTransaction.id)return review('Legacy line evidence does not cover all matches');return{action:'create'};}
 if(c.distinctVerifiedLinePayment){const expected=[c.distinctVerifiedLinePayment.priorOrigin.id,c.distinctVerifiedLinePayment.priorDestination.id].sort(),actual=matches.map(t=>t.id).sort();if(!isDeepStrictEqual(actual,expected))return review('Verified line evidence does not cover all matches');return{action:'create'};}
 const distinct=c.distinctTransfer??c.distinctStatementTransfer??c.distinctStatementExpense;
 if(matches.length&&!(distinct&&matches.length===1&&matches[0].id===(distinct.existingDestinationId??distinct.existingId)))return review('Possible duplicate on an account');
 if(distinct&&matches.length!==1)return review('Distinct transfer match missing');
 return{action:'create',...(payeeAction?{payeeAction}:{}),...(c.type==='expense'&&c.category==null?{label:'Actual/Review'}:{})};
}
export { notes };
