import test from 'node:test';
import assert from 'node:assert/strict';
import {classifySettlementReceivable, type SettlementCandidate, type SettlementSnapshot, type SettlementLedger} from './settlement-receivable-policy.ts';
export const candidate: SettlementCandidate = {
  settlementReceivableOpening:true,currency:'CLP',name:'Liquidación por cobrar Example',
  date:'2026-05-18',bankDate:'2026-05-18',amount:4292800,sourceId:'checkpoint:settlement:example:20260518',
  settlementFileId:'settlement12345',bankStatementFileId:'bankstatement12345',confirmationMessageId:'abcdef1234567890',
  evidence:'The vendor document and bank statement identify the same person, amount and settlement.',
  reportingEvidence:'The income widget excludes the Starting Balances category and other reports need review.',
  limitations:'This is only the net receivable checkpoint; historical cost, promotion and other assets remain unresolved.',
};
export const base = (): SettlementSnapshot => ({
  accounts:[{id:'old',name:'Bank',closed:false,offbudget:false}],
  payees:[{id:'start',name:'Starting Balance'},{id:'oldpayee',name:'Bank',transfer_acct:'old'}],
  categories:[{id:'openingcat',name:'Starting Balances',is_income:true,hidden:false}],
  transactions:[],balances:{old:0},rules:[],schedules:[],
});
test('native policy preserves exact notes, seven-day boundaries, validation order and reservations',()=>{
  const s=base(),ledger: SettlementLedger={},before=structuredClone({s,ledger});
  const notes='Liquidación por cobrar: punto inicial neto; historial de inversión, costo y promoción no reconstruidos.\nhttps://drive.google.com/file/d/settlement12345/view\nhttps://drive.google.com/file/d/bankstatement12345/view\nhttps://mail.google.com/mail/u/0/#all/abcdef1234567890\nsource=checkpoint:settlement:example:20260518';
  assert.deepEqual(classifySettlementReceivable(candidate,s,ledger),{action:'create',openingCategory:'openingcat',startingPayee:'start',notes});
  assert.equal(classifySettlementReceivable({...candidate,bankDate:'2026-05-25'},s,ledger).action,'create');
  const cases: [Partial<SettlementCandidate>,string][]=[
    [{surprise:true},'Unexpected field surprise'],[{currency:'bad',amount:0},'Unsupported currency'],
    [{name:' Cash '},'Invalid account name'],[{date:'2026-02-30'},'Invalid date'],
    [{amount:0},'Invalid opening amount'],[{amount:-1},'Invalid opening amount'],[{amount:1.5},'Invalid opening amount'],
    [{sourceId:''},'Invalid source'],[{name:'Cash'},'Account name must identify receivable'],
    [{bankDate:'2026-02-30'},'Invalid bank date'],[{bankDate:'2026-05-17'},'Bank date must follow checkpoint within seven days'],
    [{bankDate:'2026-05-26'},'Bank date must follow checkpoint within seven days'],
    [{settlementFileId:'bad'},'Invalid document settlementFileId'],[{bankStatementFileId:'bad'},'Invalid document bankStatementFileId'],
    [{settlementFileId:candidate.bankStatementFileId},'Settlement and bank documents must differ'],
    [{confirmationMessageId:'bad-id'},'Invalid confirmation'],
    ...(['evidence','reportingEvidence','limitations'] as const).map(k=>[{[k]:' '.repeat(40)},'Missing detailed '+k] as [Partial<SettlementCandidate>,string]),
  ];
  for(const [patch,message] of cases)assert.throws(()=>classifySettlementReceivable({...candidate,...patch},s,ledger),{message});
  for(const l of [{settlementReceivables:{other:{candidate}}},{records:{[candidate.sourceId]:{}}},{cashflows:{[candidate.sourceId]:{}}}])
    assert.throws(()=>classifySettlementReceivable(candidate,s,l),/Settlement document already used|Source already used/);
  assert.throws(()=>classifySettlementReceivable(candidate,s,{settlementReceivables:{[candidate.sourceId]:{status:'pending',candidate}}}),e=>e instanceof Error&&e.message.startsWith('Pending investment opening requires investigation'));
  assert.deepEqual({s,ledger},before);
});
