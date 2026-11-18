import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
export interface SettlementCandidate extends Record<string,unknown> {
  settlementReceivableOpening:boolean;currency:string;name:string;date:string;bankDate:string;amount:number;
  sourceId:string;settlementFileId:string;bankStatementFileId:string;confirmationMessageId:string;
  evidence:string;reportingEvidence:string;limitations:string;
}
export interface SettlementAccount extends Record<string,unknown> {id:string;name:string;closed?:boolean;offbudget?:boolean}
export interface SettlementPayee extends Record<string,unknown> {id:string;name?:string;transfer_acct?:string|null}
export interface SettlementTransaction extends Record<string,unknown> {
  id:string;account:string;date:string;amount:number;category?:string|null;payee?:string|null;notes?:string|null;
  starting_balance_flag?:boolean;cleared?:boolean;is_parent?:boolean;is_child?:boolean;transfer_id?:string|null;
}
export interface SettlementSnapshot extends Record<string,unknown> {
  accounts:SettlementAccount[];payees:SettlementPayee[];transactions:SettlementTransaction[];
  categories:{id:string;name:string;is_income?:boolean;hidden?:boolean}[];
  balances:Record<string,number>;rules:unknown[];schedules:unknown[];
}
export interface SettlementAudit extends Record<string,unknown> {
  status?:string;candidate?:SettlementCandidate;backup?:string;id?:string;openingId?:string;verifiedAt?:string;
}
export interface SettlementLedger extends Record<string,unknown> {
  settlementReceivables?:Record<string,SettlementAudit>;records?:Record<string,unknown>;cashflows?:Record<string,unknown>;
}
export type SettlementAction={action:'existing';id:string;openingId:string} |
  {action:'create';openingCategory:string;startingPayee:string;notes:string};
const fields = new Set(['settlementReceivableOpening','currency','name','date','bankDate','amount','sourceId','settlementFileId','bankStatementFileId','confirmationMessageId','evidence','reportingEvidence','limitations']);
const canon = (v:unknown):unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string,unknown>)[k])])) : v;
export const eq = (a:unknown,b:unknown,message?:string):void => assert.deepEqual(canon(a),canon(b),message);
const notesFor = (c:SettlementCandidate):string => `Liquidación por cobrar: punto inicial neto; historial de inversión, costo y promoción no reconstruidos.\nhttps://drive.google.com/file/d/${c.settlementFileId}/view\nhttps://drive.google.com/file/d/${c.bankStatementFileId}/view\nhttps://mail.google.com/mail/u/0/#all/${c.confirmationMessageId}\nsource=${c.sourceId}`;

export function classifySettlementReceivable(c:SettlementCandidate,s:SettlementSnapshot,ledger:SettlementLedger):SettlementAction {
  assert.equal(c.settlementReceivableOpening, true);
  for (const k of Object.keys(c)) assert(fields.has(k), 'Unexpected field ' + k);
  assert(Object.hasOwn(BUDGETS, c.currency), 'Unsupported currency');
  assert(typeof c.name === 'string' && c.name.trim() === c.name && c.name.length > 0, 'Invalid account name');
  assert(typeof c.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(c.date) && Number.isFinite(Date.parse(c.date)) && new Date(c.date + 'T12:00:00Z').toISOString().slice(0,10) === c.date, 'Invalid date');
  assert(Number.isSafeInteger(c.amount) && c.amount > 0, 'Invalid opening amount');
  assert(typeof c.sourceId === 'string' && /^checkpoint:[A-Za-z0-9:_-]+$/.test(c.sourceId), 'Invalid source');
  assert(/(?:por cobrar|receivable)/i.test(c.name), 'Account name must identify receivable');
  assert(typeof c.bankDate === 'string' && /^\d{4}-\d\d-\d\d$/.test(c.bankDate) && Number.isFinite(Date.parse(c.bankDate)) && new Date(c.bankDate+'T12:00:00Z').toISOString().slice(0,10)===c.bankDate, 'Invalid bank date');
  const delta = (Date.parse(c.bankDate)-Date.parse(c.date))/86400000;
  assert(delta >= 0 && delta <= 7, 'Bank date must follow checkpoint within seven days');
  for (const k of ['settlementFileId','bankStatementFileId']) assert(typeof c[k] === 'string' && /^[A-Za-z0-9_-]{8,}$/.test(c[k]), 'Invalid document ' + k);
  assert.notEqual(c.settlementFileId,c.bankStatementFileId,'Settlement and bank documents must differ');
  assert(typeof c.confirmationMessageId === 'string' && /^[a-f0-9]{8,}$/.test(c.confirmationMessageId),'Invalid confirmation');
  for(const k of ['evidence','reportingEvidence','limitations']) assert(typeof c[k]==='string' && c[k].trim().length>=30,'Missing detailed '+k);
  for(const [key,a] of Object.entries(ledger.settlementReceivables??{})) if(key!==c.sourceId) assert(a.candidate?.settlementFileId!==c.settlementFileId,'Settlement document already used');
  const categories = s.categories.filter(x => x.name.toLowerCase() === 'starting balances' && x.is_income && !x.hidden);
  assert.equal(categories.length, 1, 'Expected one active Starting Balances category');
  const payees = s.payees.filter(x => x.name?.toLowerCase() === 'starting balance' && !x.transfer_acct);
  assert.equal(payees.length, 1, 'Expected one Starting Balance payee');
  const matches = s.accounts.filter(x => x.name.trim().toLocaleLowerCase() === c.name.toLocaleLowerCase());
  const audit = ledger.settlementReceivables?.[c.sourceId];
  if (audit) {
    assert.equal(audit.status, 'complete', 'Pending investment opening requires investigation');
    eq(audit.candidate, c, 'Audit candidate differs');
    assert.equal(matches.length, 1); const a = matches[0];
    assert.equal(a.id, audit.id); assert(!a.closed && !a.offbudget, 'Account unavailable');
    assert.equal(s.payees.filter(p => p.transfer_acct === a.id).length, 1);
    const t = s.transactions.find(t => t.id === audit.openingId);
    assert(t && t.account === a.id && t.date === c.date && t.amount === c.amount && t.starting_balance_flag === true && t.category === categories[0].id && t.payee === payees[0].id && t.notes === notesFor(c), 'Audited opening differs');
    return { action: 'existing', id: a.id, openingId: t.id };
  }
  assert.equal(matches.length, 0, 'Account name already exists without audit');
  assert(!ledger.records?.[c.sourceId] && !ledger.cashflows?.[c.sourceId], 'Source already used');
  assert(!s.transactions.some(t => String(t.notes ?? '').includes('source=' + c.sourceId)), 'Source already present');
  return { action: 'create', openingCategory: categories[0].id, startingPayee: payees[0].id, notes: notesFor(c) };
}
