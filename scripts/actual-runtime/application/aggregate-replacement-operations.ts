import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';
import {classifyAggregateReplacement} from '../domain/aggregate-replacement-policy.ts';
import type {AggregateReplacementCandidate,AggregateReplacementLedger,AggregateReplacementSnapshot,AggregateReplacementAction,AggregateReplacementTransaction,AggregateReplacementComponent,AggregateReplacementPair,AggregateReplacementCashflow,AggregateReplacementAudit} from '../domain/aggregate-replacement-policy.ts';

export {classifyAggregateReplacement} from '../domain/aggregate-replacement-policy.ts';

export interface AggregateReplacementEntry extends Record<string, unknown> {date:string;amount:number;payee:string;category:null;imported_id:string;notes:string;cleared:false}
export interface AggregateReplacementApi {
 sync():Promise<void>;
 shutdown():Promise<void>;
 getTransactions(account:string,start:string,end:string):Promise<AggregateReplacementTransaction[]>;
 deleteTransaction(id:string):Promise<void>;
 addTransactions(account:string,entries:AggregateReplacementEntry[],options:{runTransfers:true;learnCategories:false}):Promise<void>;
}
export interface AggregateReplacementPorts {
 connect(syncId:string):Promise<{api:AggregateReplacementApi}>;
 snapshot(api:AggregateReplacementApi):Promise<AggregateReplacementSnapshot>;
 backup(api:AggregateReplacementApi,currency:string,before:AggregateReplacementSnapshot):Promise<string>;
 requireRun():Promise<AggregateReplacementLedger>;
 readState():Promise<AggregateReplacementLedger>;
 save(ledger:AggregateReplacementLedger):Promise<void>;
 json(path:string,value:unknown):Promise<void>;
}

const canon=(v:unknown):unknown=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string,unknown>)[k])])):v;
const eq=(a:unknown,b:unknown,m?:string):void=>assert.deepEqual(canon(a),canon(b),m);
const note=(p:AggregateReplacementCandidate,x:AggregateReplacementComponent):string=>`Transferencia propia; componente individual respaldado.\nhttps://mail.google.com/mail/u/0/#all/${x.receiptId}\nhttps://drive.google.com/file/d/${p.statementFileId}/view\nsource=${x.sourceId}`;

export async function replaceAggregateTransfer(p:AggregateReplacementCandidate,commit:boolean,ctx:AggregateReplacementPorts):Promise<Record<string,unknown>>{
 assert(Object.hasOwn(BUDGETS,p.currency));let ledger=commit?await ctx.requireRun():await ctx.readState();let {api}=await ctx.connect(BUDGETS[p.currency].syncId),before!:AggregateReplacementSnapshot,dir!:string,action!:AggregateReplacementAction;
 try{before=await ctx.snapshot(api);action=classifyAggregateReplacement(p,before,ledger);if(!commit)return{...action,candidate:p};if(action.action==='existing')return{...action,verified:true,backup:ledger.aggregateTransferReplacements![p.oldOrigin.id].backup};
 dir=await ctx.backup(api,p.currency,before);await ctx.json(dir+'/aggregate-replacement.json',{candidate:p});await api.sync();eq(await ctx.snapshot(api),before,'Budget changed before replacement');ledger=await ctx.requireRun();classifyAggregateReplacement(p,before,ledger);ledger.aggregateTransferReplacements??={};ledger.aggregateTransferReplacements![p.oldOrigin.id]={status:'pending',candidate:p,backup:dir} as AggregateReplacementAudit;await ctx.save(ledger);
 await api.deleteTransaction(p.oldOrigin.id);await api.deleteTransaction(p.oldDestination.id);
 for(const x of p.components){await api.addTransactions(p.oldOrigin.account,[{date:p.oldOrigin.date,amount:x.amount,payee:p.oldOrigin.payee,category:null,imported_id:x.sourceId,notes:note(p,x),cleared:false}],{runTransfers:true,learnCategories:false});const found=(await api.getTransactions(p.oldOrigin.account,p.oldOrigin.date,p.oldOrigin.date)).filter(t=>t.imported_id===x.sourceId);assert.equal(found.length,1,'Expected one source after write')}
 await api.sync();}finally{await api.shutdown()}
 ({api}=await ctx.connect(BUDGETS[p.currency].syncId));try{const after=await ctx.snapshot(api);assert(!after.transactions.some(t=>[p.oldOrigin.id,p.oldDestination.id].includes(t.id)),'Old legs remain');const pairs=p.components.map(x=>pairFor(p,after,x));const ids=pairs.flat();assert.equal(new Set(ids).size,ids.length,'Repeated pair');
 const {transactions:at,...ar}=after,{transactions:bt,...br}=before;eq(ar,br,'Unrelated state or balances changed');assert.equal(at.length,bt.length-2+ids.length,'Unexpected transaction count');const map=new Map(at.map((t):[string,AggregateReplacementTransaction]=>[t.id,t]));assert.equal(map.size,at.length);for(const t of bt)if(![p.oldOrigin.id,p.oldDestination.id].includes(t.id))eq(map.get(t.id),t,'Other transaction changed');
 await ctx.json(dir+'/after.json',after);ledger=await ctx.requireRun();const audit=ledger.aggregateTransferReplacements?.[p.oldOrigin.id] as AggregateReplacementAudit;assert.equal(audit?.status,'pending');eq(audit.candidate,p);ledger.cashflows??={};const currentLedger=ledger as AggregateReplacementLedger & {cashflows:Record<string,AggregateReplacementCashflow>};p.components.forEach((x,i)=>{const ledger=currentLedger;assert(!ledger.cashflows[x.sourceId]);ledger.cashflows[x.sourceId]={type:'transfer',id:pairs[i][0],counterpartId:pairs[i][1],currency:p.currency,account:p.oldOrigin.account,destination:p.oldDestination.account,date:p.oldOrigin.date,amount:x.amount,status:'registered',sourceIds:[x.receiptId],driveFileIds:[p.statementFileId],evidence:p.evidence,backup:dir,verifiedAt:new Date().toISOString()}});ledger.aggregateTransferReplacements??={};const replacements=ledger.aggregateTransferReplacements as Record<string,AggregateReplacementAudit>;replacements[p.oldOrigin.id]={...audit,status:'complete',pairs,verifiedAt:new Date().toISOString()};await ctx.save(ledger);return{...action,pairs,verified:true,backup:dir};
 }finally{await api.shutdown()}
}

function pairFor(p:AggregateReplacementCandidate,s:AggregateReplacementSnapshot,x:AggregateReplacementComponent,ids?:AggregateReplacementPair):AggregateReplacementPair{
 const rows=s.transactions.filter(t=>t.imported_id===x.sourceId);assert.equal(rows.length,1,'Expected one imported source');const a=rows[0],b=s.transactions.find(t=>t.id===a.transfer_id);assert(b,'Missing counterpart');
 assert.equal(a.account,p.oldOrigin.account);assert.equal(a.amount,x.amount);assert.equal(a.date,p.oldOrigin.date);assert.equal(a.payee,p.oldOrigin.payee);assert.equal(a.category??null,null);assert.equal(a.notes,note(p,x));
 assert.equal(b.account,p.oldDestination.account);assert.equal(b.amount,-x.amount);assert.equal(b.date,a.date);assert.equal(b.payee,p.oldDestination.payee);assert.equal(b.transfer_id,a.id);assert.equal(b.category??null,null);assert.equal(b.imported_id??null,null);assert.equal(b.notes,a.notes);
 assert(!a.is_parent&&!a.is_child&&!b.is_parent&&!b.is_child&&!a.reconciled&&!b.reconciled);if(ids)eq([a.id,b.id],ids,'Pair identifiers changed');return [a.id,b.id];
}
