export interface CreditLineCandidate extends Record<string,unknown> {
 verifiedCreditLineAccount:boolean;currency:string;name:string;statementFileId:string;openingDate:string;evidence:string;
}
export interface CreditLineAccount extends Record<string,unknown> {id:string;name:string;closed?:boolean;offbudget?:boolean}
export interface CreditLinePayee extends Record<string,unknown> {id:string;name:string;transfer_acct?:string|null}
export interface CreditLineSnapshot extends Record<string,unknown> {
 accounts:CreditLineAccount[];payees:CreditLinePayee[];
 transactions:Array<Record<string,unknown>&{id:string;account:string}>;
 balances:Record<string,number>;categories:unknown[];rules:unknown[];schedules:unknown[];
}
export interface CreditLineLedger extends Record<string,unknown> {
 creditLineAccounts?:Record<string,{candidate:CreditLineCandidate;id:string;backup?:string;verifiedAt?:string}>;
}
export type CreditLineAction={action:'existing';id:string}|{action:'create'};
export function classifyCreditLineAccount(c:CreditLineCandidate,s:CreditLineSnapshot,ledger:CreditLineLedger):CreditLineAction{
 const allowed=new Set(['verifiedCreditLineAccount','currency','name','statementFileId','openingDate','evidence']);
 if(c.verifiedCreditLineAccount!==true)throw Error('Expected verified credit line');
 for(const k of Object.keys(c))if(!allowed.has(k))throw Error('Unexpected credit line field');
 if(!['CLP','USD'].includes(c.currency)||typeof c.name!=='string'||!c.name.trim()||typeof c.statementFileId!=='string'||!/^[A-Za-z0-9_-]{8,}$/.test(c.statementFileId)||typeof c.evidence!=='string'||!c.evidence.trim()||typeof c.openingDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(c.openingDate)||Number.isNaN(Date.parse(c.openingDate))||new Date(c.openingDate+'T12:00:00Z').toISOString().slice(0,10)!==c.openingDate)throw Error('Invalid credit line evidence');
 const matches=s.accounts.filter(a=>a.name.toLocaleLowerCase()===c.name.toLocaleLowerCase());
 const audit=ledger.creditLineAccounts?.[c.statementFileId];
 if(audit){if(JSON.stringify(audit.candidate)!==JSON.stringify(c)||matches.length!==1||matches[0].id!==audit.id||matches[0].closed||matches[0].offbudget||s.payees.filter(p=>p.transfer_acct===audit.id).length!==1)throw Error('Credit line audit conflict');return {action:'existing',id:audit.id};}
 if(matches.length)throw Error('Credit line account name already exists without audit');
 return {action:'create'};
}
