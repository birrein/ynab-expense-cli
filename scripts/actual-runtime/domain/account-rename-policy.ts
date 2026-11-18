import assert from 'node:assert/strict';
export type AccountRenameCandidate={accountRename:true;currency:string;account:string;oldName:string;newName:string;evidence:string;[key:string]:unknown};
export type AccountRenameSnapshot={accounts:Array<Record<string,any>>;payees:Array<Record<string,any>>;transactions:Array<Record<string,any>>;categories:Array<Record<string,any>>;rules:Array<Record<string,any>>;schedules:Array<Record<string,any>>;balances:Record<string,number>};
export type AccountRenameLedger={accountRenames?:Record<string,{candidate:AccountRenameCandidate;backup:string;status?:string;[key:string]:unknown}>;[key:string]:unknown};
export type AccountRenameAction={action:'existing';id:string}|{action:'rename';id:string;oldName:string;newName:string;transactionCount:number;balance:number|undefined;transferPayeeId:string};
export function classifyAccountRename(c:AccountRenameCandidate,s:AccountRenameSnapshot,ledger:AccountRenameLedger):AccountRenameAction{
 const allowed=['accountRename','currency','account','oldName','newName','evidence'];
 assert(c&&c.accountRename===true&&Object.keys(c).every(k=>allowed.includes(k)),'Invalid rename candidate');
 assert(['CLP','USD'].includes(c.currency),'Unsupported budget');
 for(const k of ['account','oldName','newName','evidence'] as const)assert(typeof c[k]==='string'&&c[k].trim()===c[k]&&c[k].length>0,'Missing '+k);
 assert(c.oldName!==c.newName,'Names must differ');
 const targets=s.accounts.filter(a=>a.id===c.account);assert.equal(targets.length,1,'Account not unique');
 const target=targets[0];assert(!target.closed&&!target.offbudget,'Account unavailable');
 assert(!s.accounts.some(a=>a.id!==c.account&&a.name.toLocaleLowerCase()===c.newName.toLocaleLowerCase()),'Account name already exists');
 const payees=s.payees.filter(p=>p.transfer_acct===c.account);assert.equal(payees.length,1,'Transfer payee not unique');
 const key=c.currency+':'+c.account,audit=ledger.accountRenames?.[key];
 if(target.name===c.newName){assert(audit&&JSON.stringify(audit.candidate)===JSON.stringify(c),'Renamed account lacks matching audit');return {action:'existing',id:c.account};}
 assert.equal(target.name,c.oldName,'Account name changed');
 assert.equal(payees[0].name,c.oldName,'Transfer payee name differs');
 return {action:'rename',id:c.account,oldName:c.oldName,newName:c.newName,transactionCount:s.transactions.filter(t=>t.account===c.account).length,balance:s.balances[c.account],transferPayeeId:payees[0].id};
}
