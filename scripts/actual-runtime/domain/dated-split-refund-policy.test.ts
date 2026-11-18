import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyDatedSplitRefund, purchaseNotes, refundNotes, verifySplit,
  type DatedSplitCandidate, type DatedSplitSnapshot, type DatedSplitLedger,
} from './dated-split-refund-policy.ts';

function fixture(): {p: DatedSplitCandidate; s: DatedSplitSnapshot; l: DatedSplitLedger} {
  return {
    p: {datedSplitPurchaseRefund:true, currency:'CLP', account:'card', payee:'store',
      purchaseDate:'2025-10-02', refundDate:'2025-10-03', purchaseAmount:-3831500, refundAmount:150300,
      purchaseSources:['1111111111111111','2222222222222222'], refundSources:['3333333333333333'],
      statementId:'statement123', orderId:'order12345',
      allocations:[{category:'food',net:2904200,refund:118600},{category:'care',net:777000,refund:31700}],
      evidence:'Verified complete receipt, initial charge and next-day refund; global discount allocated proportionally as an accounting estimate.'},
    s: {accounts:[{id:'card'}], payees:[{id:'store'}], categories:[{id:'food'},{id:'care'}],
      transactions:[], balances:{card:0}, rules:[], schedules:[]},
    l: {records:{},cashflows:{}},
  };
}
const classify = (x: ReturnType<typeof fixture>) => classifyDatedSplitRefund(x.p,x.s,x.l);
function completed() {
  const x=fixture(), {p,s,l}=x, action=classify(x);
  assert.equal(action.action,'create');
  for (const kind of ['purchase','refund'] as const) {
    const id=kind, date=kind==='purchase'?p.purchaseDate:p.refundDate;
    const splits=kind==='purchase'?action.purchaseSplits:action.refundSplits;
    s.transactions.push({id, account:p.account, date, amount:kind==='purchase'?p.purchaseAmount:p.refundAmount,
      payee:p.payee, category:null, imported_id:'gmail:'+(kind==='purchase'?p.purchaseSources[0]:p.refundSources[0]),
      notes:kind==='purchase'?purchaseNotes(p):refundNotes(p,'purchase'), cleared:false, is_parent:true,
      subtransactions:splits.map((c,i)=>({...c,id:id+i,is_child:true,parent_id:id,account:p.account,date}))});
  }
  l.datedSplitRefunds={[p.purchaseSources[0]]:{status:'complete',candidate:structuredClone(p),purchaseId:'purchase',refundId:'refund'}};
  for(const id of p.purchaseSources) l.records![id]={transactionId:'purchase'};
  for(const id of p.refundSources) l.records![id]={transactionId:'refund',refundOf:'purchase'};
  return x;
}

test('exact dated preview and two category payloads preserve order and input state',()=>{
  const x=fixture(), before=structuredClone(x);
  assert.deepEqual(classify(x),{action:'create',purchaseAmount:-3831500,refundAmount:150300,
    purchaseDate:'2025-10-02',refundDate:'2025-10-03',
    purchaseSplits:[{category:'food',amount:-3022800,notes:'Monto bruto; descuento global prorrateado en la devolución.'},
      {category:'care',amount:-808700,notes:'Monto bruto; descuento global prorrateado en la devolución.'}],
    refundSplits:[{category:'food',amount:118600,notes:'Parte proporcional estimada del descuento global.'},
      {category:'care',amount:31700,notes:'Parte proporcional estimada del descuento global.'}]});
  assert.equal(purchaseNotes(x.p),'Pedido order12345; descuento global distribuido proporcionalmente en la devolución.\nhttps://mail.google.com/mail/u/0/#all/1111111111111111\nhttps://mail.google.com/mail/u/0/#all/2222222222222222\nhttps://drive.google.com/file/d/statement123/view');
  assert.equal(refundNotes(x.p,'purchase'),'Descuento global distribuido proporcionalmente; estimación contable.\nhttps://mail.google.com/mail/u/0/#all/3333333333333333\nhttps://drive.google.com/file/d/statement123/view\nrefundOf=purchase');
  assert.deepEqual(x,before);
});

test('signed BigInt proportional tolerance accepts either half tie, rejects exact one-unit error',()=>{
  for(const currency of ['CLP','USD']) for(const refunds of [[1,2],[2,1]]) {
    const x=fixture(), unit=currency==='CLP'?100:1;
    Object.assign(x.p,{currency,purchaseAmount:-7*unit,refundAmount:3*unit,
      allocations:[{category:'food',net:2*unit,refund:refunds[0]*unit},{category:'care',net:2*unit,refund:refunds[1]*unit}]});
    assert.equal(classify(x).action,'create');
    // Exact one-unit proportional error with both allocations positive.
    x.p.purchaseAmount=-8*unit; x.p.refundAmount=4*unit;
    x.p.allocations[0].refund=3*unit; x.p.allocations[1].refund=unit;
    assert.throws(()=>classify(x),{message:'Allocation is not proportional'});
  }
  const x=fixture();
  Object.assign(x.p,{currency:'USD',purchaseAmount:-9000000000000000,refundAmount:3000000000000000,
    allocations:[{category:'food',net:3000000000000000,refund:1500000000000000},
      {category:'care',net:3000000000000000,refund:1500000000000000}]});
  assert.equal(classify(x).action,'create');
});

test('three categories and inclusive duplicate date boundary retain prior behavior',()=>{
  const x=fixture(); x.s.categories.push({id:'alcohol'});
  x.p.allocations=[{category:'food',net:2904200,refund:118600},{category:'care',net:378000,refund:15400},{category:'alcohol',net:399000,refund:16300}];
  const action=classify(x); assert.equal(action.action,'create');
  assert.deepEqual(action.purchaseSplits.map(c=>c.amount),[-3022800,-393400,-415300]);
  assert.deepEqual(action.refundSplits.map(c=>c.amount),[118600,15400,16300]);
  x.s.transactions.push({id:'other',account:'card',date:'2025-09-28',amount:x.p.purchaseAmount});
  assert.throws(()=>classify(x),{message:'Possible duplicate'});
  x.s.transactions[0].date='2025-09-27'; assert.equal(classify(x).action,'create');
});

test('rejections have exact messages, validation precedence and no state mutation',()=>{
  const cases: [string,(x: ReturnType<typeof fixture>)=>void][]=[
    ['Unknown candidate fields',x=>{x.p.extra=true; x.p.currency='invalid';}],
    ['Unsupported currency',x=>{x.p.currency='invalid';x.p.refundDate='bad';}],
    ['Invalid dates',x=>{x.p.purchaseDate='2025-02-29';}],
    ['Invalid dates',x=>{x.p.refundDate='2025-10-01';}],
    ['Invalid amounts',x=>{x.p.purchaseAmount=0;}],
    ['Missing order or statement',x=>{x.p.statementId='';}],
    ['Evidence required',x=>{x.p.evidence='a'.repeat(80)+'\n';}],
    ['Evidence required',x=>{x.p.evidence='a'.repeat(79);}],
    ['Invalid or reused source IDs',x=>{x.p.refundSources=x.p.purchaseSources;}],
    ['Account unavailable',x=>{x.s.accounts[0].closed=true;}],
    ['Payee unavailable',x=>{x.s.payees[0].transfer_acct='other';}],
    ['Invalid categories',x=>{x.p.allocations[1].category='food';}],
    ['Allocation totals mismatch',x=>{x.p.allocations[0].net++;}],
    ['Invalid allocation',x=>{x.p.allocations[0].net++;x.p.allocations[1].net--;}],
    ['Category unavailable',x=>{x.s.categories[0].hidden=true;}],
    ['Source already owned',x=>{x.l.records![x.p.purchaseSources[0]]={transactionId:'old'};}],
    ['Source already owned',x=>{x.l.cashflows!.old={sourceIds:x.p.refundSources};}],
    ['Source already present',x=>{x.s.transactions.push({id:'old',account:'other',date:'bad',amount:0,notes:'https://mail.google.com/mail/u/0/#all/'+x.p.refundSources[0]});}],
    ["Pending split purchase/refund requires investigation\n+ actual - expected\n\n+ 'pending'\n- 'complete'\n",x=>{x.l.datedSplitRefunds={[x.p.purchaseSources[0]]:{status:'pending'}};}],
  ];
  for(const [message,mutate] of cases){const x=fixture();mutate(x);const before=structuredClone(x);
    assert.throws(()=>classify(x),error=>error instanceof Error&&(message==='Unknown candidate fields'?error.message.startsWith(message):error.message===message));
    assert.deepEqual(x,before);
  }
  const x=fixture();x.p.evidence='a'.repeat(80);x.p.refundDate=x.p.purchaseDate;assert.equal(classify(x).action,'create');
});

test('completed audits verify exact parent/child payloads and source linkage without mutation',()=>{
  const x=completed(), before=structuredClone(x);
  assert.deepEqual(classify(x),{action:'existing',purchaseId:'purchase',refundId:'refund'}); assert.deepEqual(x,before);
  const mutations: ((x: ReturnType<typeof fixture>)=>void)[]=[
    x=>{x.l.datedSplitRefunds![x.p.purchaseSources[0]].candidate!.evidence+=' altered';},
    x=>{x.s.transactions[0].notes+=' altered';},x=>{x.s.transactions[1].date='2025-10-04';},
    x=>{x.s.transactions[0].subtransactions![0].amount--;},
    x=>{x.s.transactions[0].subtransactions![0].notes='changed';},
    x=>{x.s.transactions[0].subtransactions![0].parent_id='other';},
    x=>{x.s.transactions[0].subtransactions!.push(x.s.transactions[0].subtransactions![0]);},
    x=>{x.s.transactions.push(structuredClone(x.s.transactions[0]));},
    x=>{x.l.records![x.p.purchaseSources[1]].transactionId='other';},
    x=>{x.l.records![x.p.refundSources[0]].refundOf='other';},
  ];
  for(const mutate of mutations){const y=completed();mutate(y);const before=structuredClone(y);assert.throws(()=>classify(y));assert.deepEqual(y,before);}
  const parent=x.s.transactions[0]; parent.reconciled=true;
  assert.throws(()=>verifySplit(x.p,parent,'purchase'),{message:'Invalid split parent'});
});
