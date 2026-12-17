import assert from 'node:assert/strict';

type Transaction = {
 id: string; account: string; date: string; amount: number; payee?: unknown; category?: unknown; notes?: unknown;
 imported_id?: unknown; imported_payee?: unknown; is_parent?: unknown; is_child?: unknown; parent_id?: unknown;
 transfer_id?: unknown; subtransactions?: unknown[] | null; reconciled?: unknown; cleared?: unknown; schedule?: unknown;
 tombstone?: unknown; starting_balance_flag?: unknown;
 [key: string]: unknown;
};
type SubscriptionEvidence = {
 noticeId?: unknown; previousStatementId?: unknown; previous?: Transaction; [key: string]: unknown;
};
type ImportedAuthorizationEvidence = {
 noticeId: string; orderId: string; finalReceiptId: string; receiptNumber: string;
 goodsAmount: number; serviceAmount: number; legacyMerchant?: string; [key: string]: unknown;
};
type Candidate = {
 currency: string; statementId: string; oldTransaction: Transaction; newAmount: number;
 subscriptionEvidence?: SubscriptionEvidence; importedAuthorizationEvidence?: ImportedAuthorizationEvidence;
};
type Account = { id: string; closed?: unknown; offbudget?: unknown; [key: string]: unknown };
type Payee = { id: string; name?: unknown; transfer_acct?: unknown; [key: string]: unknown };
type Snapshot = { transactions: Transaction[]; payees: Payee[]; accounts?: Account[]; [key: string]: unknown };

const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])])) : v;
const equal = (a: unknown, b: unknown, message?: string): void => assert.deepEqual(canonical(a), canonical(b), message);
const validDate = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x + 'T12:00:00Z')) && new Date(x + 'T12:00:00Z').toISOString().slice(0, 10) === x;
const month = (x: string): number => Number(x.slice(0, 4)) * 12 + Number(x.slice(5, 7));

export function validateSubscriptionEvidence(p: Candidate, s: Snapshot): void {
 const e=p.subscriptionEvidence,old=p.oldTransaction;
 assert(e&&typeof e==='object'&&!Array.isArray(e),'Subscription evidence required');
 equal(Object.keys(e).sort(),['noticeId','previous','previousStatementId'].sort(),'Unexpected subscription evidence fields');
 assert(typeof e.previousStatementId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(e.previousStatementId)&&e.previousStatementId!==p.statementId,'Two distinct statements required');
 assert(typeof e.noticeId==='string'&&/^[0-9a-f]{16}$/i.test(e.noticeId),'Valid service notice required');
 assert(p.currency==='CLP'&&old.amount%100===0&&p.newAmount%100===0,'Subscription correction requires whole CLP');
 const delta=Math.abs(p.newAmount-old.amount);
 assert(delta<=10000&&delta*20<=Math.abs(old.amount),'Subscription correction exceeds bounds');
 const prior=e.previous;
 assert(prior&&typeof prior.id==='string'&&prior.id!==old.id&&validDate(prior.date)&&validDate(old.date),'Invalid subscription snapshot');
 assert(month(old.date)-month(prior.date)===1&&old.date.slice(8)===prior.date.slice(8),'Subscription billing dates mismatch');
 assert(prior.account===old.account&&prior.payee===old.payee&&prior.category===old.category&&prior.amount===old.amount&&typeof old.notes==='string'&&old.notes.trim()&&prior.notes===old.notes,'Subscription identity mismatch');
 assert(!prior.is_parent&&!prior.is_child&&!prior.transfer_id&&!prior.tombstone&&!prior.starting_balance_flag,'Unsupported previous subscription');
 const found=s.transactions.filter(t=>t.id===prior.id);assert.equal(found.length,1,'Previous subscription missing or duplicated');equal(found[0],prior,'Previous subscription changed');
 for(const t of [old,prior])assert.equal(s.transactions.filter(x=>x.account===t.account&&x.payee===t.payee&&x.date===t.date&&!x.is_child&&!x.tombstone).length,1,'Ambiguous subscription day');
}

export function validateImportedAuthorization(p: Candidate, s: Snapshot): void {
 const e=p.importedAuthorizationEvidence,old=p.oldTransaction;
 assert(e&&typeof e==='object'&&!Array.isArray(e),'Imported authorization evidence required');
 const legacy=Object.hasOwn(e,'legacyMerchant');
 equal(Object.keys(e).sort(),['noticeId','orderId','finalReceiptId','receiptNumber','goodsAmount','serviceAmount',...(legacy?['legacyMerchant']:[])].sort(),'Unexpected imported evidence fields');
 const ids=[e.noticeId,e.orderId,e.finalReceiptId];
 assert(ids.every(x=>typeof x==='string'&&/^[0-9a-f]{16}$/i.test(x))&&new Set(ids.map(x=>x.toLowerCase())).size===3,'Three distinct Gmail sources required');
 assert(typeof old.imported_id==='string'&&/^YNABEXP:[A-F0-9]{20}$/.test(old.imported_id),'Unsupported import identity');
 assert.equal(s.transactions.filter(t=>t.imported_id===old.imported_id).length,1,'Import identity must be unique');
 assert(typeof e.receiptNumber==='string'&&/^\d{4,32}$/.test(e.receiptNumber)&&typeof old.notes==='string','Invalid receipt number or historical notes');
 if(!legacy)assert(old.notes.split(/\D+/).includes(e.receiptNumber),'Receipt number must identify historical notes');
 else {
  const merchant=e.legacyMerchant,payee=s.payees.find(x=>x.id===old.payee);
  assert(typeof merchant==='string'&&merchant.trim()===merchant&&merchant.length>=8&&old.notes.startsWith(merchant+';'),'Legacy merchant must identify original notes');
  assert(old.notes.includes('source=pedido/boleta/Banco de Chile')&&old.notes.includes('source=ynab-expense-cli'),'Legacy source provenance missing');
  assert(typeof old.imported_payee==='string'&&old.imported_payee.trim().length>=5&&typeof payee?.name==='string'&&payee.name.trim().toLowerCase()===old.imported_payee.trim().toLowerCase()&&merchant.toLowerCase().startsWith(old.imported_payee.trim().toLowerCase()+' '),'Legacy merchant and payee mismatch');
  assert(validDate(old.date),'Invalid authorization date');
  for(const t of s.transactions){
   if(t.id===old.id||t.account!==old.account||t.tombstone||t.is_child)continue;
   assert(!(t.date===old.date&&t.amount===old.amount),'Ambiguous authorization');
   if(validDate(t.date)&&Math.abs(Date.parse(t.date+'T12:00:00Z')-Date.parse(old.date+'T12:00:00Z'))<=3*86400000)assert(t.amount!==p.newAmount,'Competing settled charge');
  }
 }
 assert(p.currency==='CLP'&&old.amount%100===0&&p.newAmount%100===0,'Imported correction requires whole CLP');
 assert(Number.isSafeInteger(e.goodsAmount)&&e.goodsAmount>0&&e.goodsAmount%100===0&&Number.isSafeInteger(e.serviceAmount)&&e.serviceAmount>=0&&e.serviceAmount%100===0,'Invalid goods or service amount');
 const delta=Math.abs(p.newAmount-old.amount);
 assert(delta<=50000&&delta*20<=Math.abs(old.amount),'Imported correction exceeds bounds');
 assert(Number.isSafeInteger(e.goodsAmount+e.serviceAmount)&&Math.abs(-p.newAmount-e.goodsAmount-e.serviceAmount)<=100,'Final amount does not match goods and service');
}
