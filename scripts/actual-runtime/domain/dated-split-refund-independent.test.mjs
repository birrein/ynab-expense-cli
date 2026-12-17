import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyDatedSplitRefund} from './dated-split-refund-policy.ts';
test('S2/S15: signed proportional half ties preserve the exact category splits',()=>{
 for(const nets of [[100,300],[300,100]]){
  const p={datedSplitPurchaseRefund:true,currency:'CLP',account:'card',payee:'store',purchaseDate:'2025-10-02',refundDate:'2025-10-03',purchaseAmount:-600,refundAmount:200,purchaseSources:['1111111111111111'],refundSources:['2222222222222222'],statementId:'statement123',orderId:'order12345',allocations:nets.map((net,i)=>({category:['food','care'][i],net,refund:100})),evidence:'Receipt, initial charge and next-day refund verified; global discount distributed proportionally as an accounting estimate.'};
  const s={accounts:[{id:'card'}],payees:[{id:'store'}],categories:[{id:'food'},{id:'care'}],transactions:[],balances:{card:0}};
  const l={records:{},cashflows:{}};const before=JSON.stringify({p,s,l});
  const r=classifyDatedSplitRefund(p,s,l);
  assert.equal(r.action,'create');assert.deepEqual(r.purchaseSplits.map(x=>x.amount),nets.map(n=>-n-100));assert.deepEqual(r.refundSplits.map(x=>x.amount),[100,100]);
  assert.equal(JSON.stringify({p,s,l}),before);
 }
});
