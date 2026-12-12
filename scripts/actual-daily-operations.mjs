// Internal operations for the Actual CLI. Financial payloads and credentials stay outside Git.
import { mkdir, mkdtemp, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { dailyRoot as root, readDailyState, dailyStateStore, dailyWriteLock } from './actual-runtime/adapters/daily-state-reader.ts';
import { santiagoCalendarClock } from './actual-runtime/adapters/santiago-calendar-clock.ts';
import { prefixNoteTags } from './actual-runtime/domain/note-tags.ts';
import { correctPostingDates } from './actual-runtime/adapters/transfer-posting-date-adapter.ts';
import { correctTransferDate } from './actual-runtime/adapters/transfer-date-adapter.ts';
import { correctIncomeDate } from './actual-runtime/adapters/historical-income-date-adapter.ts';
import { convertHistoricalCreditTransfer } from './actual-runtime/adapters/historical-credit-transfer-adapter.ts';
import { amendTransactionNotes } from './actual-runtime/application/transaction-notes-operations.ts';
import { amendHistoricalTag } from './actual-runtime/application/historical-tag-operations.ts';
import { pendingStatementCreditConflict, reservedStatementCreditConflict } from './actual-runtime/domain/statement-credit-policy.ts';
import { uberCashReservedSourceConflict, hasPendingMixedComponent, mixedComponentSourceConflict, hasPendingMixedSplit, mixedSplitSourceConflict } from './actual-runtime/domain/retired-uber-source-guards.ts';
import { BUDGETS, candidateImportedId, candidateTransactionNotes, validateRefund, validateCandidate, classifyCandidate, verifyTransaction, validateResolution, locateCreatedTransaction, applySimplePayeeCategoryRule } from './actual-runtime/domain/daily-policy.ts';
import { equal, snapshot } from './actual-runtime/application/daily-snapshot.ts';
import { createDailyAdministrativeOperations } from './actual-runtime/application/daily-administrative-operations.ts';
import { createDailyRemovalOperations } from './actual-runtime/application/daily-removal-operations.ts';
import { createDailyInstallmentOperations } from './actual-runtime/application/daily-installment-schedules.ts';
const apiPath=new URL('./actual-runtime/node_modules/@actual-app/api/dist/index.js',import.meta.url).href;
let args=[];
// Only directories created by this process are eligible for successful-run cleanup.
const temporaryClients=[];
const option=k=>{const i=args.indexOf(k);return i<0?null:args[i+1];};
const today=()=>santiagoCalendarClock.today();
const readJSON=async p=>JSON.parse(await readFile(p,'utf8'));
const json=async(p,v)=>writeFile(p,JSON.stringify(v,null,2)+'\n',{mode:0o600});
await mkdir(root,{recursive:true,mode:0o700});
const state=()=>readDailyState();
async function save(s){return dailyStateStore.writeAtomically(s);}
async function requireRun(){const s=await state();assert(s.activeRun&&s.activeRun.id===option('--run-id'),'Run lease missing or owned by another execution');return s;}
function assertNoPendingCrossCurrencyDebt(s){assert(!Object.values(s.crossCurrencyDebtTransfers??{}).some(x=>x?.status==='pending'),'Pending cross-currency debt transfer requires investigation');assert(!Object.values(s.transferPostingDateCorrections??{}).some(x=>x?.status==='pending'),'Pending transfer posting date correction requires investigation');assert(!Object.values(s.ownedTransferPostingDateCorrections??{}).some(x=>x?.status==='pending'),'Pending owned transfer posting date correction requires investigation');assert(!Object.values(s.incomeStatementDateCorrections??{}).some(x=>x?.status==='pending'),'Pending income statement date correction requires investigation');assert(!Object.values(s.expenseStatementDateCorrections??{}).some(x=>x?.status==='pending'),'Pending expense statement date correction requires investigation');assert(!pendingStatementCreditConflict(s),'Pending statement credit requires investigation');}
async function connect(syncId){
 const api=await import(apiPath);
 const token=execFileSync('/usr/bin/security',['find-generic-password','-a','actual-server','-s','actual-budget-session-token','-w'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const dataDir=await mkdtemp(root+'/client-');
 temporaryClients.push(dataDir);
 const rt=await api.init({serverURL:process.env.ACTUAL_SERVER_URL||'http://127.0.0.1:5006',sessionToken:token,dataDir});
 try{if(syncId)await api.downloadBudget(syncId);}catch(e){await api.shutdown();throw e;}
 return {api,rt};
}
async function backup(api,currency,before){
 const dir=root+'/backups/'+Date.now()+'-'+currency;await mkdir(dir,{recursive:true,mode:0o700});
 await writeFile(dir+'/budget.zip',await api.exportBudget(),{mode:0o600,flag:'wx'});
 await json(dir+'/before.json',before);return dir;
}
function validateLive(c,s){
 assert(s.accounts.some(a=>a.id===c.account&&!a.closed&&!a.offbudget),'Account missing/closed/offbudget');
 const cats=[c.category,...(c.splits??[]).map(x=>x.category)].filter(Boolean);
 for(const id of cats)assert(s.categories.some(x=>x.id===id&&!x.hidden),'Unknown/hidden category');
}
const retiredHistoricalOperations=new Set([
 'historicalDuplicateExpenseRetirement',
 'historicalSplitInstallmentReplacement',
 'historicalCardTotalReplacement',
 'installmentTotalRetirement',
 'historicalPartialAccountMigration',
 'partialHistoricalIncomeDedup',
 'crossAccountRefundOverlap',
]);
async function financial(c,commit,noteOperation){
 for(const key of retiredHistoricalOperations)if(Object.hasOwn(c,key))throw new Error(`Retired historical operation: ${key}`);
 if(Object.hasOwn(c,'splitChildNoteAmendment')&&!noteOperation){
  const {createSplitChildNoteAdapter}=await import('./actual-runtime/adapters/split-child-note-adapter.ts');
  const adapter=createSplitChildNoteAdapter({BUDGETS,root,runId:option('--run-id'),lock:dailyWriteLock,connect,snapshot,backup,requireRun,save,json});
  return adapter.run(c,commit,(shadow,execute)=>financial(shadow,commit,execute));
 }
 const guarded=commit||Boolean(noteOperation);
 if(guarded)assertNoPendingCrossCurrencyDebt(await requireRun());
 {const l=guarded?await requireRun():await state();if(Object.keys(l.crossAccountGmailDuplicates??{}).length){const m=await import('./actual-runtime/domain/cross-account-gmail-dedup-policy.ts');if(guarded)assert(!m.hasPendingGmailDedup(l),'Pending Gmail duplicate requires investigation');if(!Object.hasOwn(c,'crossAccountGmailDedup')&&m.gmailDedupSourceConflict(c,l))return {action:'review',reason:'Source or transaction belongs to a retired Gmail duplicate'};}}
 if(!noteOperation&&Object.hasOwn(c,'crossAccountGmailDedup'))return (await import('./actual-runtime/application/cross-account-gmail-dedup-operations.ts')).retireCrossAccountGmailDedup(c,commit,{budgetSyncId:currency=>BUDGETS[currency].syncId,connect,snapshot,backup,requireRun,readState:state,save,json,expectedPlan:option('--expected-plan'),readDashboard:async api=>(await api.runQuery(api.q('dashboard').select('*'))).data});
 if(guarded)assertNoPendingCrossCurrencyDebt(await requireRun());
 {const l=guarded?await requireRun():await state();if(!Object.hasOwn(c,'statementCredit')&&!Object.hasOwn(c,'statementCreditResolution')&&reservedStatementCreditConflict(c,l))return {action:'review',reason:'Source or transaction belongs to statement credit'};}
 {const l=guarded?await requireRun():await state(),m=await import('./actual-runtime/domain/statement-fx-expense-policy.ts');if(guarded)assert(!m.hasPendingFxExpenseMigration(l),'Pending FX expense migration requires investigation');if(!Object.hasOwn(c,'statementFxExpenseMigration')&&m.migrationSourceConflict(c,l))return {action:'review',reason:'Source or transaction belongs to completed cross-budget expense migration'};}
 {const l=guarded?await requireRun():await state();if(Object.keys(l.mixedUberCashSplits??{}).length){if(guarded)assert(!hasPendingMixedSplit(l),'Pending mixed Uber Cash split requires investigation');if(mixedSplitSourceConflict(c,l))return {action:'review',reason:'Source or transaction belongs to mixed Uber Cash split'};}}
 {const l=guarded?await requireRun():await state();if(guarded)assert(!hasPendingMixedComponent(l),'Pending mixed Uber Cash component requires investigation');if(mixedComponentSourceConflict(c,l))return {action:'review',reason:'Source or transaction belongs to mixed Uber Cash component'};}
 if(guarded){const l=await requireRun();assert(!Object.values(l.uberSplitDuplicates??{}).some(x=>x?.status==='pending'),'Pending Uber split retirement requires investigation');assert(!Object.values(l.historicalTwinSplitDeduplications??{}).some(x=>x?.status==='pending'),'Pending twin split retirement requires investigation');assert(!Object.values(l.crossAccountRefundOverlaps??{}).some(x=>x?.status==='pending'),'Pending cross-account refund overlap requires investigation');assert(!Object.values(l.providerRideDedups??{}).some(x=>x?.status==='pending'),'Pending provider ride retirement requires investigation');assert(!Object.values(l.uberCashReconstructions??{}).some(x=>x?.status==='pending'),'Pending Uber Cash reconstruction requires investigation');assert(!(await import('./actual-runtime/domain/historical-audit-guards.ts')).hasPendingPartialMigration(l),'Pending historical account migration requires investigation');}
 {const l=guarded?await requireRun():await state();if(!Object.hasOwn(c,'marketplaceHeldRefund')&&Object.keys(l.marketplaceHeldRefunds??{}).length&&(await import('./actual-runtime/domain/marketplace-held-refund-policy.ts')).heldRefundSourceConflict(c,l))return {action:'review',reason:'Source reserved by marketplace held refund'};}
 {const l=guarded?await requireRun():await state();if(!Object.hasOwn(c,'partialHistoricalIncomeDedup')&&Object.values(l.partialHistoricalIncomeDedups??{}).some(x=>x?.status==='pending')&&(await import('./actual-runtime/domain/historical-audit-guards.ts')).pendingPartialIncomeConflict(c,l))return {action:'review',reason:'Source reserved by pending income adjustment'};}
 {const l=guarded?await requireRun():await state();if(!Object.hasOwn(c,'marketplaceSaleTransfer')&&Object.keys(l.marketplaceSaleTransfers??{}).length&&(await import('./actual-runtime/domain/marketplace-sale-transfer-policy.ts')).marketplaceSourceConflict(c,l))return {action:'review',reason:'Source reserved by marketplace sale transfer'};if(Object.values(l.distinctInterestIntents??{}).some(x=>x?.status==='pending')&&(await import('./actual-runtime/domain/cashflow-policy.ts')).pendingInterestSourceConflict(c,l))return {action:'review',reason:'Source reserved by pending interest intent'};if(!Object.hasOwn(c,'crossAccountStatementRefund')&&!Object.hasOwn(c,'linkedRefundCategoryResolution')&&Object.values(l.crossAccountStatementRefunds??{}).some(x=>['pending','registered-pending-category'].includes(x?.status))&&(await import('./actual-runtime/domain/linked-refund-category-policy.ts')).pendingRefundPairConflict(c,l))return {action:'review',reason:'Linked refund pair requires paired category resolution'};}
 if(!noteOperation&&(Object.hasOwn(c,'statementCredit')||Object.hasOwn(c,'statementCreditResolution'))){const [{registerStatementCredit,resolveStatementCredit},{createStatementCreditAdapter}]=await Promise.all([import('./actual-runtime/application/statement-credit-operations.ts'),import('./actual-runtime/adapters/statement-credit-adapter.ts')]),d=createStatementCreditAdapter({BUDGETS,connect,snapshot,backup,requireRun,readState:state,save,json,expectedPlan:option('--expected-plan'),readDashboard:async api=>(await api.runQuery(api.q('dashboard').select('*'))).data,updateWidget:async(rt,w)=>rt.send('dashboard-update-widget',w)});return Object.hasOwn(c,'statementCredit')?registerStatementCredit(c,commit,d):resolveStatementCredit(c,commit,d);}
 if(Object.hasOwn(c,'splitChildNoteAmendment'))return noteOperation();
 if(Object.hasOwn(c,'investmentFxCategory'))return (await import('./actual-runtime/application/investment-fx-category-operations.ts')).ensureFxCategory(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,budgets:BUDGETS});
 if(Object.hasOwn(c,'investmentFxConversion'))return (await import('./actual-runtime/application/investment-fx-operations.ts')).recordInvestmentFx(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,budgets:BUDGETS});
 if(Object.hasOwn(c,'crossCurrencyDebtTransfer'))return (await import('./actual-runtime/adapters/cross-currency-debt-adapter.ts')).recordCrossCurrencyDebt(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,budgets:BUDGETS});
 if(Object.hasOwn(c,'statementFxExpenseMigration'))return (await import('./actual-runtime/application/statement-fx-expense-operations.ts')).migrateStatementFxExpense(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,budgets:BUDGETS,expectedPlan:option('--expected-plan'),readDashboard:async api=>(await api.runQuery(api.q('dashboard').select('*'))).data});
 if(Object.hasOwn(c,'multipleExpenseReimbursement'))return (await import('./actual-runtime/application/multiple-reimbursement-operations.ts')).reconcileMultipleReimbursement(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'foreignReferenceRemoval'))return (await import('./actual-runtime/application/foreign-reference-operations.ts')).repairForeignReference(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'splitPurchaseRefund'))return (await import('./actual-runtime/application/split-refund-operations.ts')).reconstructSplitRefund(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'crossAccountStatementRefund')){const [{registerCrossAccountStatementRefund},{createCrossAccountStatementRefundAdapter}]=await Promise.all([import('./actual-runtime/application/cross-account-statement-refund-operations.ts'),import('./actual-runtime/adapters/cross-account-statement-refund-adapter.ts')]);return registerCrossAccountStatementRefund(c,commit,createCrossAccountStatementRefundAdapter({BUDGETS,connect:async syncId=>({api:(await connect(syncId)).api}),snapshot,backup,requireRun,readState:state,save,json,expectedPlan:option('--expected-plan')}));}
 if(Object.hasOwn(c,'linkedRefundCategoryResolution')){
  const [{resolveLinkedRefundCategory},{createLinkedRefundCategoryAdapter}]=await Promise.all([
   import('./actual-runtime/application/linked-refund-category-operations.ts'),
   import('./actual-runtime/adapters/linked-refund-category-adapter.ts'),
  ]);
  return resolveLinkedRefundCategory(c,commit,createLinkedRefundCategoryAdapter({budgets:BUDGETS,connect:async syncId=>({api:(await connect(syncId)).api}),snapshot,backup,requireRun,readState:state,save,json,expectedPlan:option('--expected-plan')}));
 }
 if(Object.hasOwn(c,'marketplaceHeldRefund')){const [{reconstructMarketplaceHeldRefund},{createMarketplaceHeldRefundAdapter}]=await Promise.all([import('./actual-runtime/application/marketplace-held-refund-operations.ts'),import('./actual-runtime/adapters/marketplace-held-refund-adapter.ts')]);return reconstructMarketplaceHeldRefund(c,commit,createMarketplaceHeldRefundAdapter({budgets:BUDGETS,connect:async syncId=>connect(syncId),snapshot,backup,requireRun,readState:state,save,json,expectedPlan:option('--expected-plan'),readDashboard:async api=>(await api.runQuery(api.q('dashboard').select('*'))).data,updateWidget:async(rt,w)=>rt.send('dashboard-update-widget',w)}));}
 if(Object.hasOwn(c,'marketplaceSaleTransfer'))return (await import('./actual-runtime/application/marketplace-sale-transfer-operations.ts')).reconcileMarketplaceSaleTransfer(c,commit,{budgets:BUDGETS,connect,snapshot,backup,requireRun,readState:state,save,json,expectedPlan:option('--expected-plan')});
 if(Object.hasOwn(c,'statementRefund')){const [{registerStatementRefund},{createStatementRefundAdapter}]=await Promise.all([import('./actual-runtime/application/statement-refund-operations.ts'),import('./actual-runtime/adapters/statement-refund-adapter.ts')]);return registerStatementRefund(c,commit,createStatementRefundAdapter({budgets:BUDGETS,connect:async syncId=>({api:(await connect(syncId)).api}),snapshot,backup,requireRun,readState:state,save,json}));}
 if(Object.hasOwn(c,'datedSplitPurchaseRefund'))return (await import('./actual-runtime/application/dated-split-refund-operations.ts')).registerDatedSplitRefund(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalInstallmentDateCorrection'))return (await import('./actual-runtime/adapters/installment-date-adapter.ts')).amendInstallmentDate(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalInstallmentSeriesDateCorrection'))return (await import('./actual-runtime/adapters/installment-series-date-adapter.ts')).amendSeriesDates(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'cardRefinancing'))return (await import('./actual-runtime/adapters/card-refinancing-adapter.ts')).createRefinancing(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,today,budgets:BUDGETS});
 if(Object.hasOwn(c,'accountRename'))return (await import('./actual-runtime/application/account-rename-operations.ts')).renameAccount(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,equal,budgets:BUDGETS});
 if(Object.hasOwn(c,'cashflowCategoryResolution')){
  const [{resolveCashflowCategory},{createCashflowCategoryAdapter}]=await Promise.all([
   import('./actual-runtime/application/resolve-cashflow-category.ts'),
   import('./actual-runtime/adapters/cashflow-category-adapter.ts'),
  ]);
  const ports=createCashflowCategoryAdapter({supportedCurrencies:Object.keys(BUDGETS),budgetSyncId:currency=>BUDGETS[currency].syncId,connect,snapshot,backup,requireRun,readState:state,save,json});
  return resolveCashflowCategory(c,commit,ports);
 }
 if(Object.hasOwn(c,'cashflowSplitResolution')){const [{resolveCashflowSplit},{createCashflowSplitAdapter}]=await Promise.all([import('./actual-runtime/application/resolve-cashflow-split.ts'),import('./actual-runtime/adapters/cashflow-split-adapter.ts')]);return resolveCashflowSplit(c,commit,createCashflowSplitAdapter({BUDGETS,connect,snapshot,backup,requireRun,readState:state,save,json}));}
 if(Object.hasOwn(c,'cashflowNotesAmendment')){const [{amendCashflowNotes},{createCashflowNoteAdapter}]=await Promise.all([import('./actual-runtime/application/amend-cashflow-notes.ts'),import('./actual-runtime/adapters/cashflow-note-adapter.ts')]);return amendCashflowNotes(c,commit,createCashflowNoteAdapter({BUDGETS,connect,snapshot,backup,requireRun,readState:state,save,json}));}
 if(Object.hasOwn(c,'historicalExpenseAmountCorrection'))return (await import('./actual-runtime/adapters/historical-amount-adapter.ts')).correctHistoricalAmount(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalProviderNote'))return (await import('./actual-runtime/application/historical-provider-note-operations.ts')).amendHistoricalProviderNote(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalSplitDateCorrection'))return (await import('./actual-runtime/application/historical-split-date-operations.ts')).correctSplitDate(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalSplitAmountCorrection'))return (await import('./actual-runtime/application/historical-split-amount-operations.ts')).correctSplitAmount(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalSplitAccountCorrection'))return (await import('./actual-runtime/application/historical-account-operations.ts')).correctSplitAccount(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalSimpleAccountCorrection'))return (await import('./actual-runtime/application/historical-account-operations.ts')).correctSimpleAccount(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalSplitDedup'))return (await import('./actual-runtime/application/split-dedup-operations.ts')).retireSplitDedup(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'confirmedTwinSplitDedup'))return (await import('./actual-runtime/application/twin-split-dedup-operations.ts')).retireTwinSplitDedup(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalAggregateTransferReplacement'))return (await import('./actual-runtime/application/aggregate-replacement-operations.ts')).replaceAggregateTransfer(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalTransferDateCorrection'))return correctTransferDate(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalTransferPostingDates'))return correctPostingDates(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,expectedPlan:option('--expected-plan'),readDashboard:async api=>(await api.runQuery(api.q('dashboard').select('*'))).data});
 if(Object.hasOwn(c,'ownedTransferPostingDate')){const [{correctOwnedPostingDate},{createOwnedPostingDateAdapter}]=await Promise.all([import('./actual-runtime/application/owned-transfer-posting-date-operations.ts'),import('./actual-runtime/adapters/owned-transfer-posting-date-adapter.ts')]);return correctOwnedPostingDate(c,commit,createOwnedPostingDateAdapter({budgets:BUDGETS,connect,snapshot,backup,requireRun,readState:state,save,json,expectedPlan:option('--expected-plan'),readDashboard:async api=>(await api.runQuery(api.q('dashboard').select('*'))).data,equal}));}
 if(Object.hasOwn(c,'historicalIncomeStatementDate')||Object.hasOwn(c,'historicalExpenseStatementDate'))return correctIncomeDate(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,expectedPlan:option('--expected-plan'),readDashboard:async api=>(await api.runQuery(api.q('dashboard').select('*'))).data});
 if(Object.hasOwn(c,'historicalTransferOriginCorrection'))return (await import('./actual-runtime/application/historical-transfer-origin-operations.ts')).correctTransferOrigin(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'aggregateTransferRetirement'))return (await import('./actual-runtime/application/aggregate-transfer-operations.ts')).retireAggregateTransfer(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'aggregateDuplicateRetirement'))return (await import('./actual-runtime/application/aggregate-dedup-operations.ts')).retireAggregateDedup(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalCreditTransferConversion'))return convertHistoricalCreditTransfer(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'paymentTransferConversion'))return (await import('./actual-runtime/adapters/payment-transfer-adapter.ts')).convertPaymentTransfer(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'verifiedCreditLineAccount'))return (await import('./actual-runtime/application/credit-line-account-operations.ts')).createVerifiedCreditLine(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'statementInvestmentOpening'))return (await import('./actual-runtime/application/investment-opening-operations.ts')).investmentOpening(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'settlementReceivableOpening'))return (await import('./actual-runtime/application/settlement-receivable-operations.ts')).settlementReceivable(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'historicalTransferRetirement'))return (await import('./actual-runtime/adapters/transfer-retirement-adapter.ts')).retireHistoricalTransfer(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'transferDestinationAmendment'))return (await import('./actual-runtime/adapters/transfer-destination-adapter.ts')).correctTransferDestination(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'debtReminderSeries'))return (await import('./actual-runtime/adapters/debt-reminder-adapter.ts')).createDebtReminders(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,today});
 if(c.cashflow===true||c.postInstallment===true||c.installments||c.remainingInstallment||c.remainingInstallments){const l=commit?await requireRun():await state();if(Object.keys(l.uberCashReconstructions??{}).length&&uberCashReservedSourceConflict(c,l))return {action:'review',reason:'Source belongs to Uber Cash reconstruction'};}
 if(c.cashflow===true){const [{cashflow},{createCashflowAdapter}]=await Promise.all([import('./actual-runtime/application/cashflow-operations.ts'),import('./actual-runtime/adapters/cashflow-adapter.ts')]);return cashflow(c,commit,createCashflowAdapter({connect,snapshot,backup,requireRun,readState:state,save,json,equal,budgets:BUDGETS}));}
 if(c.seriesRebalance===true)return (await import('./actual-runtime/application/installment-rebalance-operations.ts')).rebalanceSeries(c,commit,{connect,snapshot,backup,requireRun,save,json,equal,budgets:BUDGETS,root});
 if(c.postInstallment===true)return (await import('./actual-runtime/application/installment-posting-operations.ts')).postInstallment(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,equal,budgets:BUDGETS,root});
 if(Object.hasOwn(c,'transactionResolvedNotesAmendment'))return (await import('./actual-runtime/application/resolved-notes-operations.ts')).amendResolvedNotes(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json,BUDGETS});
 if(Object.hasOwn(c,'transactionHistoricalCategoryAmendment'))return (await import('./actual-runtime/application/historical-category-operations.ts')).amendHistoricalCategory(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'transactionHistoricalTagAmendment'))return amendHistoricalTag(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(Object.hasOwn(c,'transactionNotesAmendment')||Object.hasOwn(c,'transactionTagAmendment')||Object.hasOwn(c,'transactionTagsPrefixAmendment')||Object.hasOwn(c,'transactionNotesLineRepair'))return amendTransactionNotes(c,commit,{connect,snapshot,backup,requireRun,readState:state,save,json});
 if(c.scheduleNotesAmendment)return scheduleNotesAmendmentFinancial(c,commit);
 if(c.scheduleAmendment)return scheduleAmendmentFinancial(c,commit);
 if(c.remainingInstallments)return remainingInstallmentsFinancial(c,commit);
 if(c.remainingInstallment)return remainingInstallmentFinancial(c,commit);
 if(c.installments)return installmentFinancial(c,commit);
 {const l=commit?await requireRun():await state();if(Object.keys(l.uberCashReconstructions??{}).length&&uberCashReservedSourceConflict(c,l))return {action:'review',reason:'Source belongs to Uber Cash reconstruction'};}
 validateCandidate(c);let lease=commit?await requireRun():null;
 let {api}=await connect(BUDGETS[c.currency].syncId), before,dir,action,expectedId,effective=c,ruleId=null,resolutionKind=null,createdNotes,createdSplitNotes;
 try{
  before=await snapshot(api);
  ({candidate:effective,ruleId}=applySimplePayeeCategoryRule(c,before.payees,before.rules));
  validateCandidate(effective);validateLive(effective,before);validateRefund(effective,before.transactions);action=classifyCandidate(effective,before.transactions);
  const ruleResult=ruleId?{ruleApplied:ruleId,category:effective.category}:{};
  if(action.action==='review')return {...action,candidate:effective,...ruleResult};
  if(action.action==='create'){
   createdNotes=candidateTransactionNotes(effective);
   createdSplitNotes=effective.splits?.map(x=>prefixNoteTags(x.notes??''));
  }
  if(!commit)return {...action,candidate:effective,...ruleResult,...(action.action==='create'?{newNotes:createdNotes,...(createdSplitNotes?{splitNotes:createdSplitNotes}:{})}:{})};
  if(action.action==='existing'){
   expectedId=action.id;const old=before.transactions.find(t=>t.id===expectedId);
   if(effective.resolveId){
    const resolution=validateResolution(effective,old);resolutionKind=resolution.kind;dir=await backup(api,effective.currency,before);
    if(resolution.kind==='split')await api.updateTransaction(expectedId,{category:null,is_parent:true,subtransactions:effective.splits.map(x=>({amount:x.amount,category:x.category,notes:x.notes??''}))});
    else await api.updateTransaction(expectedId,{category:effective.category});
    await api.sync();
   }else verifyTransaction(effective,old);
  }else{
   dir=await backup(api,effective.currency,before);
   let payee=before.payees.find(p=>p.name.toLowerCase()===effective.payeeName.toLowerCase()&&!p.transfer_acct)?.id;
   if(!payee)payee=await api.createPayee({name:effective.payeeName});
   const tx={date:effective.date,amount:effective.amount,payee,category:effective.category??null,imported_id:candidateImportedId(effective),cleared:false,notes:createdNotes};
   if(effective.splits){tx.is_parent=true;tx.subtransactions=effective.splits.map((x,i)=>({amount:x.amount,category:x.category,notes:createdSplitNotes[i]}));}
   await api.addTransactions(effective.account,[tx],{runTransfers:false,learnCategories:false});
   expectedId=locateCreatedTransaction(effective,await api.getTransactions(effective.account,effective.date,effective.date));await api.sync();
  }
 }finally{await api.shutdown();}
 ({api}=await connect(BUDGETS[c.currency].syncId));
 try{
  const after=await snapshot(api),actual=after.transactions.find(t=>t.id===expectedId);verifyTransaction(effective,actual);
  if(action.action==='create'){
   assert.equal(actual.notes,createdNotes,'Created notes differ from preview');
   if(effective.splits){
    const notes=xs=>xs.map(x=>JSON.stringify([x.amount,x.category,x.notes??''])).sort();
    assert.deepEqual(notes(actual.subtransactions),notes(effective.splits.map((x,i)=>({...x,notes:createdSplitNotes[i]}))),'Created split notes differ from preview');
   }
  }
  for(const k of ['accounts','categories','rules','schedules'])equal(after[k],before[k],`Unrelated ${k} changed`);
  const afterById=new Map(after.transactions.map(t=>[t.id,t]));
  for(const t of before.transactions)if(t.id!==effective.resolveId)equal(afterById.get(t.id),t,'Unrelated transaction changed '+t.id);
  assert.equal(after.transactions.length,before.transactions.length+(action.action==='create'?1:0),'Unexpected transaction count');
  if(effective.resolveId){
   const old=before.transactions.find(t=>t.id===expectedId);
   if(resolutionKind==='split')for(const k of ['account','date','amount','payee','imported_id','notes','cleared'])assert.equal(actual[k],old[k],`Split resolution changed ${k}`);
   else {const a={...actual,category:null};equal(a,old,'Resolution changed other fields');}
  }
  for(const [id,balance]of Object.entries(before.balances))assert.equal(after.balances[id],balance+(action.action==='create'&&id===effective.account?effective.amount:0),'Unexpected balance change '+id);
  if(dir)await json(dir+'/after.json',after);
  // Financial verification precedes durable ledger; Gmail labels are a separate, retryable step.
  lease=await requireRun();const record={...(effective.refundOf?{refundOf:effective.refundOf}:{}),...(effective.sourceType?{sourceType:effective.sourceType}:{}),transactionId:expectedId,currency:effective.currency,account:effective.account,date:effective.date,amount:effective.amount,payee:effective.payeeName,category:effective.category??null,sourceIds:effective.sourceIds,status:effective.category||effective.splits?'registered':'pending-category',reason:ruleId?null:(effective.categoryReason??null),verifiedAt:new Date().toISOString(),backup:dir??null};
  for(const id of effective.sourceIds)lease.records[id]=record;
  await save(lease);return {...action,id:expectedId,label:effective.sourceType==='manual'?null:record.status==='registered'?'Actual/Registered':'Actual/Review',verified:true,backup:dir,...(ruleId?{ruleApplied:ruleId,category:effective.category}:{})};
 }finally{await api.shutdown();}
}
const {installmentFinancial,remainingInstallmentFinancial,remainingInstallmentsFinancial,scheduleAmendmentFinancial,scheduleNotesAmendmentFinancial}=createDailyInstallmentOperations({
 BUDGETS,connect,snapshot,backup,json,requireRun,save,equal,
});
const {removeCandidate}=createDailyRemovalOperations({
 BUDGETS,requireRun,state,assertNoPendingCrossCurrencyDebt,connect,snapshot,backup,json,equal,save,
 reservedStatementCreditConflict,hasPendingMixedSplit,mixedSplitSourceConflict,mixedComponentSourceConflict,hasPendingMixedComponent,uberCashReservedSourceConflict,
});
async function withSuppliedArgs(suppliedArgs,operation){args=[...suppliedArgs];return operation();}
export const financialCommandOperations={
 plan:(suppliedArgs,candidate)=>withSuppliedArgs(suppliedArgs,()=>financial(candidate,false)),
 apply:(suppliedArgs,candidate)=>withSuppliedArgs(suppliedArgs,()=>financial(candidate,true)),
 remove:(suppliedArgs,candidate,commit)=>withSuppliedArgs(suppliedArgs,()=>removeCandidate(candidate,commit)),
};
const {inventory:inventoryBudgets,snapshot:createSnapshot,adoptBudgets}=createDailyAdministrativeOperations({
 BUDGETS,root,hasCommit:()=>args.includes('--commit'),assertNoPendingCrossCurrencyDebt,hasPendingMixedSplit,hasPendingMixedComponent,
 connect,state,snapshot,backup,json,equal,
});
export const administrativeCommandOperations={
 inventory:suppliedArgs=>withSuppliedArgs(suppliedArgs,inventoryBudgets),
 snapshot:(suppliedArgs,currency)=>withSuppliedArgs(suppliedArgs,()=>createSnapshot(currency)),
 adoptBudgets:suppliedArgs=>withSuppliedArgs(suppliedArgs,adoptBudgets),
};
export const commandHandlers={};

export async function cleanupTemporaryClients(){
 for(const dataDir of temporaryClients){
  try{await rm(dataDir,{recursive:true});}
  catch(e){console.error('Warning: temporary client cleanup failed for '+dataDir+': '+e.message);}
 }
}
