import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { classifyOwnedPostingDate } from './actual-transfer-posting-dates.mjs';
import { normalizeCashflowPayee as normalizedPayee, validateCashflowCandidate } from './actual-runtime/domain/cashflow-classification-policy.ts';
import {
 validateDistinctGmailStatementExpense,
 validateDistinctStatementRows,
 validateDistinctStatementExpense,
} from './actual-runtime/domain/cashflow-statement-evidence-policy.ts';
import { validateDistinctSameOriginTransfer } from './actual-runtime/domain/cashflow-same-origin-transfer-policy.ts';
import { validateDistinctVerifiedLinePayment } from './actual-runtime/domain/cashflow-verified-line-payment-policy.ts';
import { validateDistinctLegacyLineMatch } from './actual-runtime/domain/cashflow-legacy-line-policy.ts';
import { validateDistinctIdenticalStatementRows } from './actual-runtime/domain/cashflow-identical-statement-rows-policy.ts';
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
  const d=c.distinctSameDayStatementExpense,fields=['statementFileId','priorMerchant','newMerchant','priorTransaction','evidence'];
  const merchantKey=x=>normalizedPayee(x).replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/gu,' ');
  if(c.type!=='expense'||!Number.isFinite(Date.parse(c.date))||new Date(c.date+'T12:00:00Z').toISOString().slice(0,10)!==c.date||!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).length!==fields.length||Object.keys(d).some(k=>!fields.includes(k))||!(c.driveFileIds??[]).includes(d.statementFileId)||typeof d.evidence!=='string'||!d.evidence.trim()||typeof d.priorMerchant!=='string'||!d.priorMerchant.trim()||typeof d.newMerchant!=='string'||normalizedPayee(d.newMerchant)!==normalizedPayee(c.payeeName)||merchantKey(d.priorMerchant)===merchantKey(d.newMerchant))return review('Invalid same-day statement evidence');
  const t=d.priorTransaction,old=s.transactions.find(x=>x.id===t?.id),payee=s.payees.find(x=>x.id===t?.payee&&!x.transfer_acct),src=ledger.cashflows?.[t?.imported_id];
  if(!t||typeof t.id!=='string'||!t.id||!old||!isDeepStrictEqual(old,t)||t.account!==c.account||t.date!==c.date||t.amount!==c.amount||t.transfer_id||t.is_parent||t.is_child||t.parent_id||t.schedule||t.tombstone||t.subtransactions?.length||typeof t.imported_id!=='string'||!/^bank:[A-Za-z0-9:_-]+$/.test(t.imported_id)||t.imported_id===c.sourceId||!payee?.name||normalizedPayee(payee.name)!==normalizedPayee(d.priorMerchant)||!String(t.notes??'').split('\n').includes('https://drive.google.com/file/d/'+d.statementFileId+'/view')||!String(t.notes??'').split('\n').includes('source='+t.imported_id))return review('Conflicting same-day statement expense');
  if(!src||src.type!=='expense'||src.id!==t.id||src.currency!==c.currency||src.account!==t.account||src.date!==t.date||src.amount!==t.amount||(src.category??null)!==(t.category??null)||!['registered','review'].includes(src.status)||!src.verifiedAt||!Array.isArray(src.driveFileIds)||!src.driveFileIds.includes(d.statementFileId)||!Array.isArray(src.sourceIds??[])||(src.sourceIds??[]).some(id=>c.sourceIds.includes(id)))return review('Unverified same-day statement source');
 }
 if(Object.hasOwn(c,'distinctVerifiedStatementMatches')){
  const d=c.distinctVerifiedStatementMatches,fields=['statementFileId','newStatementDescriptor','evidence','matches'];
  if(c.type!=='expense'||!Number.isFinite(Date.parse(c.date))||new Date(c.date+'T12:00:00Z').toISOString().slice(0,10)!==c.date||!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).length!==fields.length||Object.keys(d).some(k=>!fields.includes(k))||!(c.driveFileIds??[]).includes(d.statementFileId)||typeof d.evidence!=='string'||!d.evidence.trim()||typeof d.newStatementDescriptor!=='string'||normalizedPayee(d.newStatementDescriptor)!==normalizedPayee(c.payeeName)||!Array.isArray(d.matches)||d.matches.length<2)return review('Invalid verified statement match evidence');
  const ids=new Set(),sources=new Set(),descriptors=new Set([normalizedPayee(d.newStatementDescriptor)]);
  for(const row of d.matches){
   if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==2||!Object.hasOwn(row,'transaction')||typeof row.statementDescriptor!=='string')return review('Invalid verified statement row');
   const t=row.transaction,old=s.transactions.find(x=>x.id===t?.id),p=s.payees.find(x=>x.id===t?.payee&&!x.transfer_acct),descriptor=normalizedPayee(row.statementDescriptor),src=ledger.cashflows?.[t?.imported_id];
   if(!t||typeof t.id!=='string'||!t.id||!old||!isDeepStrictEqual(old,t)||typeof t.date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(t.date)||!Number.isFinite(Date.parse(t.date))||new Date(t.date+'T12:00:00Z').toISOString().slice(0,10)!==t.date||t.date===c.date||t.account!==c.account||t.amount!==c.amount||t.transfer_id||t.is_parent||t.is_child||t.parent_id||t.schedule||t.tombstone||t.subtransactions?.length||typeof t.imported_id!=='string'||!/^bank:[A-Za-z0-9:_-]+$/.test(t.imported_id)||t.imported_id===c.sourceId||!p?.name||descriptor.length<6||!normalizedPayee(p.name).startsWith(descriptor)||descriptors.has(descriptor)||ids.has(t.id)||sources.has(t.imported_id)||!String(t.notes??'').split('\n').includes('https://drive.google.com/file/d/'+d.statementFileId+'/view')||!String(t.notes??'').split('\n').includes('source='+t.imported_id))return review('Conflicting verified statement row');
   if(!src||src.type!=='expense'||src.id!==t.id||src.currency!==c.currency||src.account!==c.account||src.date!==t.date||src.amount!==t.amount||(src.category??null)!==(t.category??null)||!['registered','review'].includes(src.status)||!src.verifiedAt||!Array.isArray(src.driveFileIds)||!src.driveFileIds.includes(d.statementFileId)||!Array.isArray(src.sourceIds??[])||(src.sourceIds??[]).some(id=>c.sourceIds.includes(id)))return review('Unverified prior statement source');
   ids.add(t.id);sources.add(t.imported_id);descriptors.add(descriptor);
  }
 }
 if(Object.hasOwn(c,'distinctAnnotatedLegacyRows')){
  const d=c.distinctAnnotatedLegacyRows,fields=['statementFileId','existingStatementDate','existingStatementDescriptor','newStatementDescriptor','existingTransaction','evidence'];
  if(c.type!=='expense'||!Number.isFinite(Date.parse(c.date))||new Date(c.date+'T12:00:00Z').toISOString().slice(0,10)!==c.date||!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).length!==fields.length||Object.keys(d).some(k=>!fields.includes(k))||typeof d.evidence!=='string'||!d.evidence.trim()||!(c.driveFileIds??[]).includes(d.statementFileId)||typeof d.existingStatementDescriptor!=='string'||!d.existingStatementDescriptor.trim()||typeof d.newStatementDescriptor!=='string'||!d.newStatementDescriptor.trim()||normalizedPayee(d.existingStatementDescriptor)===normalizedPayee(d.newStatementDescriptor)||normalizedPayee(d.newStatementDescriptor)!==normalizedPayee(c.payeeName)||payeeAction!=='existing')return review('Invalid annotated legacy statement evidence');
  const t=d.existingTransaction,old=s.transactions.find(x=>x.id===t?.id),dt=d.existingStatementDate;
  if(typeof dt!=='string'||!/^\d{4}-\d\d-\d\d$/.test(dt)||!Number.isFinite(Date.parse(dt))||new Date(dt+'T12:00:00Z').toISOString().slice(0,10)!==dt||dt===c.date||!t||typeof t.id!=='string'||!t.id||!old||!isDeepStrictEqual(old,t)||t.date!==dt||t.account!==c.account||t.amount!==c.amount||t.payee||!t.category||!s.categories.some(x=>x.id===t.category&&!x.is_income)||typeof t.notes!=='string'||!/[\p{L}]{3}/u.test(t.notes)||t.imported_id||t.transfer_id||t.is_parent||t.is_child||t.parent_id||t.schedule||t.reconciled||t.tombstone||t.subtransactions?.length)return review('Conflicting annotated legacy statement expense');
 }
 if(Object.hasOwn(c,'distinctLegacyStatementExpense')){
  const d=c.distinctLegacyStatementExpense,fields=['statementFileId','existingReceiptId','newStatementDescriptor','existingStatementDescriptor','existingTransaction','evidence'];
  if(c.type!=='expense'||!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).length!==fields.length||Object.keys(d).some(k=>!fields.includes(k))||typeof d.evidence!=='string'||!d.evidence.trim()||typeof d.existingReceiptId!=='string'||!/^[a-f0-9]{16}$/i.test(d.existingReceiptId)||c.sourceIds.includes(d.existingReceiptId)||!(c.driveFileIds??[]).includes(d.statementFileId)||typeof d.newStatementDescriptor!=='string'||!d.newStatementDescriptor.trim()||typeof d.existingStatementDescriptor!=='string'||!d.existingStatementDescriptor.trim()||normalizedPayee(d.newStatementDescriptor)===normalizedPayee(d.existingStatementDescriptor)||payeeAction!=='existing')return review('Invalid legacy statement evidence');
  const t=d.existingTransaction,old=s.transactions.find(x=>x.id===t?.id),priorPayee=s.payees.find(x=>x.id===t?.payee&&!x.transfer_acct);
  if(!t||!old||!isDeepStrictEqual(old,t)||typeof t.date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(t.date)||!Number.isFinite(Date.parse(t.date))||new Date(t.date+'T12:00:00Z').toISOString().slice(0,10)!==t.date||t.date===c.date||t.account!==c.account||t.amount!==c.amount||t.imported_id||t.transfer_id||t.is_parent||t.is_child||t.parent_id||t.subtransactions?.length||!priorPayee?.name||normalizedPayee(priorPayee.name)===normalizedPayee(c.payeeName))return review('Conflicting legacy statement expense');
 }
 if(Object.hasOwn(c,'distinctVerifiedStatementIncome')){
  const d=c.distinctVerifiedStatementIncome;
  if(c.type!=='income'||!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).sort().join(',')!=='evidence,matches'||typeof d.evidence!=='string'||d.evidence.trim().length<20||!Array.isArray(d.matches)||!d.matches.length||!(c.driveFileIds??[]).length)return review('Invalid distinct statement income evidence');
  const validDate=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;if(!validDate(c.date))return review('Invalid statement income date');
  const payee=s.payees.find(x=>x.name===c.payeeName&&!x.transfer_acct),ids=new Set(),sources=new Set(),dates=new Set();if(!payee)return review('Statement income needs an existing payee');const own=ledger.cashflows?.[c.sourceId],ownTx=s.transactions.filter(x=>x.imported_id===c.sourceId),intent=ledger.distinctInterestIntents?.[c.sourceId];if(intent?.status==='pending'&&!(readbackId&&ownTx.length===1&&ownTx[0].id===readbackId&&isDeepStrictEqual(intent.candidate,c)))return review('Pending interest intent requires investigation');if(ownTx.length&&!own&&!(readbackId&&intent?.status==='pending'&&isDeepStrictEqual(intent.candidate,c)&&ownTx.length===1&&ownTx[0].id===readbackId))return review('Existing income source lacks verified audit');if(ownTx.some(x=>x.is_parent||x.is_child||x.parent_id||x.subtransactions?.length||x.tombstone||x.schedule||x.transfer_id||x.reconciled))return review('Income structure changed');if(intent?.status==='complete'&&(!own||!isDeepStrictEqual(intent.candidate,c)||intent.id!==own.id||intent.backup!==own.backup||intent.verifiedAt!==own.verifiedAt))return review('Completed interest intent conflicts');if(intent&&!['pending','complete'].includes(intent.status))return review('Invalid interest intent');if(own&&(!ownTx.length||ownTx.length!==1||own.id!==ownTx[0].id||own.status!=='registered'||!own.verifiedAt||own.type!=='income'||own.currency!==c.currency||own.account!==c.account||own.date!==c.date||own.amount!==c.amount||own.category!==c.category||!isDeepStrictEqual(own.sourceIds,c.sourceIds)||!isDeepStrictEqual(own.driveFileIds,c.driveFileIds??[])||own.evidence!==c.evidence||!isDeepStrictEqual(own.distinctVerifiedStatementIncome,d)))return review('New income source already claimed');
  const claimed=[c.sourceId,...c.sourceIds],ownId=ownTx.length===1?ownTx[0].id:null;
  for(const [key,value] of Object.entries(ledger.records??{}))if(claimed.some(id=>key===id||(value?.sourceIds??[]).includes(id)))return review('Income source claimed by record');
  for(const [key,value] of Object.entries(ledger.cashflows??{}))if(key!==c.sourceId&&claimed.some(id=>key===id||(value?.sourceIds??[]).includes(id)))return review('Income source claimed by cashflow');
  for(const x of s.transactions)if(x.id!==ownId&&claimed.some(id=>x.imported_id===id||x.imported_id==='gmail:'+id||String(x.notes??'').split('\n').includes('source='+id)||String(x.notes??'').includes('https://mail.google.com/mail/u/0/#all/'+id)))return review('Income source claimed by transaction');
  for(const row of d.matches){
   if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).sort().join(',')!=='statementFileId,transaction'||typeof row.statementFileId!=='string'||!/^[A-Za-z0-9_-]{8,}$/.test(row.statementFileId))return review('Invalid prior income evidence');
   const t=row.transaction,actual=s.transactions.find(x=>x.id===t?.id),src=ledger.cashflows?.[t?.imported_id];
   if(!t||!actual||!isDeepStrictEqual(actual,t)||!/^bank:[A-Za-z0-9:_-]+$/.test(t.imported_id??'')||t.imported_id===c.sourceId||ids.has(t.id)||sources.has(t.imported_id)||dates.has(t.date)||t.date===c.date||!validDate(t.date)||Math.abs(Date.parse(t.date+'T00:00:00Z')-Date.parse(c.date+'T00:00:00Z'))>4*86400000||t.account!==c.account||t.amount!==c.amount||t.payee!==payee.id||t.category!==c.category||t.transfer_id||t.is_parent||t.is_child||t.parent_id||t.subtransactions?.length||t.tombstone||t.schedule||!String(t.notes??'').split('\n').includes('https://drive.google.com/file/d/'+row.statementFileId+'/view')||!String(t.notes??'').split('\n').includes('source='+t.imported_id))return review('Conflicting prior income transaction');
   if(s.transactions.filter(x=>x.imported_id===t.imported_id).length!==1)return review('Prior income source duplicated');
   for(const [key,value] of Object.entries(ledger.records??{}))if(key===t.imported_id||(value?.sourceIds??[]).includes(t.imported_id))return review('Prior source claimed by record');
   for(const [key,value] of Object.entries(ledger.cashflows??{}))if(key!==t.imported_id&&(key===t.imported_id||(value?.sourceIds??[]).includes(t.imported_id)))return review('Prior source claimed by cashflow');
   if(s.transactions.some(x=>x.id!==t.id&&(x.imported_id===t.imported_id||String(x.notes??'').split('\n').includes('source='+t.imported_id))))return review('Prior source claimed by transaction');
   if(!src||src.type!=='income'||src.id!==t.id||src.currency!==c.currency||src.account!==t.account||src.date!==t.date||src.amount!==t.amount||src.category!==t.category||src.status!=='registered'||!src.verifiedAt||!Array.isArray(src.driveFileIds)||!src.driveFileIds.includes(row.statementFileId))return review('Unverified prior income ledger');
   if(!Array.isArray(src.sourceIds??[]))return review('Invalid prior income sources');for(const source of src.sourceIds??[]){if(typeof source!=='string'||!/^[a-f0-9]+$/.test(source))return review('Invalid prior income source');if(!String(t.notes??'').includes('https://mail.google.com/mail/u/0/#all/'+source))return review('Prior income lacks source link');for(const [key,value] of Object.entries(ledger.records??{}))if((key===source||(value?.sourceIds??[]).includes(source))&&value?.transactionId!==t.id)return review('Prior message owned by another record');for(const [key,value] of Object.entries(ledger.cashflows??{}))if(key!==t.imported_id&&(key===source||(value?.sourceIds??[]).includes(source)))return review('Prior message owned by another cashflow');if(s.transactions.some(x=>x.id!==t.id&&(x.imported_id==='gmail:'+source||String(x.notes??'').includes('https://mail.google.com/mail/u/0/#all/'+source))))return review('Prior message owned by another transaction');}
   ids.add(t.id);sources.add(t.imported_id);dates.add(t.date);
  }
  const conflicts=s.transactions.filter(t=>t.imported_id!==c.sourceId&&t.account===c.account&&t.amount===c.amount&&Number.isFinite(Date.parse(t.date+'T00:00:00Z'))&&Math.abs(Date.parse(t.date+'T00:00:00Z')-Date.parse(c.date+'T00:00:00Z'))<=4*86400000).map(t=>t.id).sort();
  if(!isDeepStrictEqual(conflicts,[...ids].sort()))return review('Statement income matches do not cover all conflicts');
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
