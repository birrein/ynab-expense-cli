import test from 'node:test';import assert from 'node:assert/strict';import {classifyCashflowCategory} from './actual-runtime/domain/cashflow-category-policy.ts';import {resolveCashflowCategory} from './actual-runtime/application/resolve-cashflow-category.ts';
const t={id:'tx',account:'a',date:'2025-04-01',amount:-1800000,payee:'p',category:null,imported_id:'bank:x',notes:'Pendiente.\nsource=bank:x',is_parent:false,is_child:false,transfer_id:null,reconciled:false,schedule:null,subtransactions:[]};
const p={cashflowCategoryResolution:true,currency:'CLP',sourceId:'bank:x',oldTransaction:t,oldText:'Pendiente.',newText:'Bus confirmado.',evidence:'Boleta y cartola identifican el bus de acercamiento.',category:'g'};
const s={accounts:[{id:'a'}],categories:[{id:'g'}],transactions:[t],balances:{a:-1800000},payees:[],rules:[],schedules:[]};const ledger={cashflows:{'bank:x':{id:'tx',type:'expense',currency:'CLP',account:'a',date:t.date,amount:t.amount,category:null,status:'review',verifiedAt:'x'}}};
test('blocks wrong ledger, transaction, category and source modification',()=>{assert.equal(classifyCashflowCategory(p,s,ledger,['CLP','USD']).action,'resolve');let q=structuredClone(p);q.oldText='source=bank:x';assert.throws(()=>classifyCashflowCategory(q,s,ledger,['CLP','USD']));q=structuredClone(p);q.category='absent';assert.throws(()=>classifyCashflowCategory(q,s,ledger,['CLP','USD']));q=structuredClone(p);q.oldTransaction.amount--;assert.throws(()=>classifyCashflowCategory(q,s,ledger,['CLP','USD']))});
test('preserves legacy assertion errors for invalid candidate fields and category evidence',()=>{
 let q={...p,unexpected:true};
 assert.throws(()=>classifyCashflowCategory(q,s,ledger,['CLP','USD']),error=>error.message.startsWith('Expected values to be strictly deep-equal:'));
 q={...p,evidence:'too short'};
 assert.throws(()=>classifyCashflowCategory(q,s,ledger,['CLP','USD']),error=>{assert.equal(error.message,"The expression evaluated to a falsy value:\n\n  assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30)\n");return true});
 q={...p,category:'absent'};
 assert.throws(()=>classifyCashflowCategory(q,s,ledger,['CLP','USD']),error=>{assert.equal(error.message,"The expression evaluated to a falsy value:\n\n  assert(s.categories.some(c=>c.id===p.category&&!c.hidden&&!c.is_income))\n");return true});
});
test('preserves exact oldText validation stderr for non-string values',()=>{
 const q={...p,oldText:53};
 assert.throws(()=>classifyCashflowCategory(q,s,ledger,['CLP','USD']),error=>{
  assert.equal(error.message,"The expression evaluated to a falsy value:\n\n  assert(typeof t==='string'&&typeof p.oldText==='string'&&p.oldText&&typeof p.newText==='string'&&p.newText)\n");
  return true;
 });
});
test('backup, verify and idempotent retry',async()=>{let live=structuredClone(s),l=structuredClone(ledger),events=[];const api={async shutdown(){},async sync(){},async updateTransaction(id,x){events.push('write');Object.assign(live.transactions[0],x)},async getTransactions(){return structuredClone(live.transactions)}};const d={supportedCurrencies:['CLP','USD'],budgetSyncId:()=> 'clp',async connect(){return{api}},async snapshot(){return structuredClone(live)},async requireRun(){return structuredClone(l)},async readState(){return structuredClone(l)},async backup(){events.push('backup');return '/backup'},async json(){},async save(v){l=structuredClone(v)}};assert((await resolveCashflowCategory(p,true,d)).verified);assert((await resolveCashflowCategory(p,true,d)).verified);assert.deepEqual(events,['backup','write'])});
