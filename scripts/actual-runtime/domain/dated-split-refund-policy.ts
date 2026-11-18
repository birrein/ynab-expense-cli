import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';

export interface DatedSplitCandidate extends Record<string, unknown> {
  datedSplitPurchaseRefund: boolean; currency: string; account: string; payee: string;
  purchaseDate: string; refundDate: string; purchaseAmount: number; refundAmount: number;
  purchaseSources: string[]; refundSources: string[]; statementId: string; orderId: string;
  allocations: {category: string; net: number; refund: number}[]; evidence: string;
}
export interface DatedSplitPayload {category: string; amount: number; notes: string}
export interface DatedSplitTransaction extends Record<string, unknown> {
  id: string; account: string; date: string; amount: number;
  category?: string | null; notes?: string | null; imported_id?: string | null;
  is_parent?: boolean; is_child?: boolean; parent_id?: string | null;
  subtransactions?: DatedSplitTransaction[];
}
export interface DatedSplitSnapshot extends Record<string, unknown> {
  accounts: {id: string; closed?: boolean; offbudget?: boolean}[];
  payees: {id: string; transfer_acct?: string | null}[];
  categories: {id: string; hidden?: boolean; is_income?: boolean}[];
  transactions: DatedSplitTransaction[]; balances: Record<string, number>;
}
export interface DatedSplitAudit extends Record<string, unknown> {
  status: string; candidate?: DatedSplitCandidate; backup?: string;
  purchaseId?: string; refundId?: string; verifiedAt?: string;
}
export interface DatedSplitLedger extends Record<string, unknown> {
  datedSplitRefunds?: Record<string, DatedSplitAudit>;
  records?: Record<string, {transactionId?: string; refundOf?: string}>;
  cashflows?: Record<string, {sourceIds?: string[]}>;
}
export type DatedSplitAction = {action: 'existing'; purchaseId: string; refundId: string} | {
  action: 'create'; purchaseAmount: number; refundAmount: number; purchaseDate: string; refundDate: string;
  purchaseSplits: DatedSplitPayload[]; refundSplits: DatedSplitPayload[];
};

export const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v==='object'
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon((v as Record<string, unknown>)[k])])) : v;
export const eq = (a: unknown,b: unknown,m?: string): void => assert.deepEqual(canon(a),canon(b),m);
const validDate = (s: string): boolean => typeof s==='string' && /^\d{4}-\d\d-\d\d$/.test(s)
  && Number.isFinite(Date.parse(s+'T00:00:00Z')) && new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const links = (ids: string[]): string[] => ids.map(id=>'https://mail.google.com/mail/u/0/#all/'+id);
export const purchaseNotes = (p: DatedSplitCandidate): string => [
  `Pedido ${p.orderId}; descuento global distribuido proporcionalmente en la devolución.`,
  ...links(p.purchaseSources),`https://drive.google.com/file/d/${p.statementId}/view`,
].join('\n');
export const refundNotes = (p: DatedSplitCandidate,id: string): string => [
  'Descuento global distribuido proporcionalmente; estimación contable.',
  ...links(p.refundSources),`https://drive.google.com/file/d/${p.statementId}/view`,`refundOf=${id}`,
].join('\n');
export const purchaseSplits = (p: DatedSplitCandidate): DatedSplitPayload[] => p.allocations.map(x=>({
  category:x.category,amount:-(x.net+x.refund),notes:'Monto bruto; descuento global prorrateado en la devolución.',
}));
export const refundSplits = (p: DatedSplitCandidate): DatedSplitPayload[] => p.allocations.map(x=>({
  category:x.category,amount:x.refund,notes:'Parte proporcional estimada del descuento global.',
}));

export function verifySplit(p: DatedSplitCandidate,t: DatedSplitTransaction,kind: 'purchase'|'refund',purchaseId?: string): void {
  assert(t?.id&&t.is_parent&&!t.is_child&&!t.transfer_id&&!t.reconciled&&!t.schedule,'Invalid split parent');
  const isPurchase=kind==='purchase', expected={account:p.account,date:isPurchase?p.purchaseDate:p.refundDate,
    amount:isPurchase?p.purchaseAmount:p.refundAmount,payee:p.payee,category:null,
    imported_id:'gmail:'+(isPurchase?p.purchaseSources[0]:p.refundSources[0]),
    notes:isPurchase?purchaseNotes(p):refundNotes(p,purchaseId!),cleared:false};
  for(const [k,v] of Object.entries(expected)) assert.equal(t[k],v,'Parent mismatch '+k);
  const wanted=isPurchase?purchaseSplits(p):refundSplits(p);
  assert(Array.isArray(t.subtransactions)&&t.subtransactions.length===wanted.length,'Child count mismatch');
  for(const x of wanted) {
    const m: DatedSplitTransaction[]=t.subtransactions.filter(c=>c.category===x.category); assert.equal(m.length,1,'Missing or repeated child');
    const c=m[0];
    assert(c.id&&c.is_child&&!c.is_parent&&c.parent_id===t.id&&c.account===p.account&&c.date===expected.date&&!c.transfer_id,'Invalid child');
    assert.equal(c.amount,x.amount); assert.equal(c.notes,x.notes);
  }
}

function basic(p: DatedSplitCandidate,s: DatedSplitSnapshot): void {
  eq(Object.keys(p).sort(),['datedSplitPurchaseRefund','currency','account','payee','purchaseDate','refundDate',
    'purchaseAmount','refundAmount','purchaseSources','refundSources','statementId','orderId','allocations','evidence'].sort(),'Unknown candidate fields');
  assert.equal(p.datedSplitPurchaseRefund,true); assert(BUDGETS[p.currency as keyof typeof BUDGETS],'Unsupported currency');
  assert(validDate(p.purchaseDate)&&validDate(p.refundDate)&&p.refundDate>=p.purchaseDate,'Invalid dates');
  assert(Number.isSafeInteger(p.purchaseAmount)&&p.purchaseAmount<0&&Number.isSafeInteger(p.refundAmount)
    &&p.refundAmount>0&&p.refundAmount< -p.purchaseAmount,'Invalid amounts');
  assert(/^[A-Za-z0-9_-]{8,}$/.test(p.statementId)&&/^[A-Za-z0-9_-]{8,}$/.test(p.orderId),'Missing order or statement');
  assert(typeof p.evidence==='string'&&p.evidence.trim().length>=80&&!/[\r\n]/.test(p.evidence),'Evidence required');
  const ids=[...(p.purchaseSources??[]),...(p.refundSources??[])];
  assert(Array.isArray(p.purchaseSources)&&p.purchaseSources.length>0&&Array.isArray(p.refundSources)
    &&p.refundSources.length>0&&ids.every(id=>typeof id==='string'&&/^[a-f0-9]{16}$/i.test(id))
    &&new Set(ids).size===ids.length,'Invalid or reused source IDs');
  assert(s.accounts.some(x=>x.id===p.account&&!x.closed&&!x.offbudget),'Account unavailable');
  assert(s.payees.some(x=>x.id===p.payee&&!x.transfer_acct),'Payee unavailable');
  assert(Array.isArray(p.allocations)&&p.allocations.length>=2
    &&new Set(p.allocations.map(a=>a.category)).size===p.allocations.length,'Invalid categories');
  const net=p.allocations.reduce((n,x)=>n+x.net,0), refund=p.allocations.reduce((n,x)=>n+x.refund,0), unit=p.currency==='CLP'?100:1;
  assert(Number.isSafeInteger(net)&&Number.isSafeInteger(refund)&&net===-p.purchaseAmount-p.refundAmount
    &&refund===p.refundAmount,'Allocation totals mismatch');
  for(const x of p.allocations) {
    eq(Object.keys(x).sort(),['category','net','refund']);
    assert(Number.isSafeInteger(x.net)&&x.net>0&&Number.isSafeInteger(x.refund)&&x.refund>0
      &&x.net%unit===0&&x.refund%unit===0,'Invalid allocation');
    assert(s.categories.some(y=>y.id===x.category&&!y.hidden&&!y.is_income),'Category unavailable');
    // Strict tolerance, not an allocator: either rounding direction (including a half tie) is valid.
    const delta=BigInt(x.refund)*BigInt(net)-BigInt(p.refundAmount)*BigInt(x.net);
    assert((delta<0n?-delta:delta)<BigInt(unit)*BigInt(net),'Allocation is not proportional');
  }
}

export function classifyDatedSplitRefund(p: DatedSplitCandidate,s: DatedSplitSnapshot,l: DatedSplitLedger): DatedSplitAction {
  basic(p,s);
  const audit=l.datedSplitRefunds?.[p.purchaseSources[0]];
  if(audit) {
    assert.equal(audit.status,'complete','Pending split purchase/refund requires investigation'); eq(audit.candidate,p,'Audit conflict');
    const a=s.transactions.filter(x=>x.imported_id==='gmail:'+p.purchaseSources[0]);
    const b=s.transactions.filter(x=>x.imported_id==='gmail:'+p.refundSources[0]);
    assert.equal(a.length,1); assert.equal(b.length,1);
    assert.equal(a[0].id,audit.purchaseId); assert.equal(b[0].id,audit.refundId);
    verifySplit(p,a[0],'purchase'); verifySplit(p,b[0],'refund',a[0].id);
    for(const id of p.purchaseSources) assert.equal(l.records?.[id]?.transactionId,audit.purchaseId,'Purchase ledger changed');
    for(const id of p.refundSources) {
      assert.equal(l.records?.[id]?.transactionId,audit.refundId,'Refund ledger changed');
      assert.equal(l.records![id].refundOf,audit.purchaseId);
    }
    return {action:'existing',purchaseId:audit.purchaseId!,refundId:audit.refundId!};
  }
  for(const id of [...p.purchaseSources,...p.refundSources]) {
    assert(!l.records?.[id]&&!Object.values(l.cashflows??{}).some(x=>(x.sourceIds??[]).includes(id)),'Source already owned');
    assert(!s.transactions.some(t=>t.imported_id==='gmail:'+id
      ||String(t.notes??'').includes('https://mail.google.com/mail/u/0/#all/'+id)),'Source already present');
  }
  const near=(a: string,b: string): boolean => validDate(a)&&Math.abs(Date.parse(a)-Date.parse(b))<=4*86400000;
  assert(!s.transactions.some(t=>t.account===p.account&&((near(t.date,p.purchaseDate)
    &&(t.amount===p.purchaseAmount||t.amount===p.purchaseAmount+p.refundAmount))
    ||(near(t.date,p.refundDate)&&t.amount===p.refundAmount))),'Possible duplicate');
  return {action:'create',purchaseAmount:p.purchaseAmount,refundAmount:p.refundAmount,
    purchaseDate:p.purchaseDate,refundDate:p.refundDate,purchaseSplits:purchaseSplits(p),refundSplits:refundSplits(p)};
}
