import assert from 'node:assert/strict';
import {BUDGETS} from '../../actual-daily-policy.mjs';

export interface TwinSplitDedupCandidate extends Record<string, any> {
 confirmedTwinSplitDedup: true;
 currency: keyof typeof BUDGETS;
 oldParent: any;
 retainedParent: any;
 statementFileId: string;
 userConfirmation: string;
 evidence: string;
}
export interface TwinSplitDedupSnapshot extends Record<string, any> {
 accounts: any[];
 transactions: any[];
 balances: Record<string, any>;
}
export interface TwinSplitDedupLedger extends Record<string, any> {
 records?: Record<string, any>;
 cashflows?: Record<string, any>;
}
export type TwinSplitDedupAction = {action:'existing'|'retire';id:string;retainedId:string;balanceDelta?:number};

const canon=(v:any):any=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
export const eq=(a:any,b:any,m?:string):void=>assert.deepEqual(canon(a),canon(b),m);
const validDate=(x:any):boolean=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T12:00:00Z'))&&new Date(x+'T12:00:00Z').toISOString().slice(0,10)===x;
function hasReference(value:any,ids:Set<string>):boolean{
 if(typeof value==='string')return ids.has(value)||[...ids].some(id=>id.length>=32&&value.includes(id));
 if(Array.isArray(value))return value.some(x=>hasReference(x,ids));
 if(value&&typeof value==='object')return Object.entries(value).some(([k,v])=>ids.has(k)||hasReference(v,ids));
 return false;
}

export function classifyTwinSplitDedup(p:TwinSplitDedupCandidate,s:TwinSplitDedupSnapshot,ledger:TwinSplitDedupLedger):TwinSplitDedupAction{
 assert(p&&p.confirmedTwinSplitDedup===true,'Twin split operation required');
 eq(Object.keys(p).sort(),['confirmedTwinSplitDedup','currency','evidence','oldParent','retainedParent','statementFileId','userConfirmation'].sort(),'Unexpected fields');
 assert(Object.hasOwn(BUDGETS,p.currency),'Unsupported currency');
 assert(typeof p.statementFileId==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(p.statementFileId),'Invalid statement');
 for(const key of ['userConfirmation','evidence'])assert(typeof p[key]==='string'&&p[key].trim().length>=25,'Confirmation and evidence required');
 const old=p.oldParent,keep=p.retainedParent;
 for(const t of [old,keep]){
  assert(t&&typeof t.id==='string'&&t.id&&typeof t.account==='string'&&validDate(t.date),'Invalid parent');
  assert(t.is_parent===true&&!t.is_child&&!t.parent_id&&!t.transfer_id&&!t.reconciled&&!t.cleared&&!t.schedule&&!t.imported_id&&!t.tombstone&&!t.starting_balance_flag,'Unsupported parent');
  assert(Number.isSafeInteger(t.amount)&&t.amount<0&&t.category===null,'Invalid split amount');
  assert(Array.isArray(t.subtransactions)&&t.subtransactions.length>=2,'Missing children');
  const cats=new Set(),ids=new Set();let total=0;
  for(const c of t.subtransactions){assert(c&&typeof c.id==='string'&&!ids.has(c.id)&&c.is_child===true&&c.parent_id===t.id&&c.account===t.account&&c.date===t.date&&Number.isSafeInteger(c.amount)&&c.amount<0&&typeof c.category==='string'&&c.category&&!cats.has(c.category)&&!c.transfer_id&&!c.reconciled&&!c.cleared&&!c.schedule&&!c.imported_id&&!c.tombstone&&!c.starting_balance_flag,'Invalid or ambiguous child');ids.add(c.id);cats.add(c.category);total+=c.amount;}
  assert.equal(total,t.amount,'Split total differs');
 }
 assert(old.id!==keep.id&&old.account===keep.account&&old.amount===keep.amount,'Different splits');
 const delta=Date.parse(old.date+'T12:00:00Z')-Date.parse(keep.date+'T12:00:00Z');assert(delta>=0&&delta<=86400000,'Dates differ by more than one day or retained date is later');
 assert(!/(https?:\/\/|\bsource\s*=|#[\p{L}\p{N}_])/iu.test(old.notes??''),'Old note contains source or tag');
 for(const c of old.subtransactions)assert(!/(https?:\/\/|\bsource\s*=|#[\p{L}\p{N}_])/iu.test(c.notes??''),'Old child note contains source or tag');
 const allocations=(t:any)=>t.subtransactions.map((c:any)=>({category:c.category,amount:c.amount})).sort((a:any,b:any)=>a.category.localeCompare(b.category));
 eq(allocations(old),allocations(keep),'Split allocations differ');
 assert(s.accounts.some(a=>a.id===old.account&&!a.closed&&!a.offbudget),'Account unavailable');
 const ids=new Set([old.id,keep.id,...old.subtransactions.map((x:any)=>x.id),...keep.subtransactions.map((x:any)=>x.id)]);assert.equal(ids.size,2+old.subtransactions.length+keep.subtransactions.length,'Overlapping IDs');
 const records:Record<string,any>=ledger.records??{};for(const rec of Object.values(records))assert(!ids.has(rec.transactionId),'Ledger-owned split');
 const cashflows:Record<string,any>=ledger.cashflows??{};for(const rec of Object.values(cashflows))assert(!ids.has(rec.id)&&!ids.has(rec.counterpartId),'Ledger-owned split');
 for(const [key,value] of Object.entries(ledger)){
  const check=key==='historicalTwinSplitDeduplications'?Object.fromEntries(Object.entries(value??{}).filter(([id])=>id!==old.id)):value;
  assert(!hasReference(check,ids),'Split referenced by existing ledger or audit');
 }
 const audit=ledger.historicalTwinSplitDeduplications?.[old.id];
 if(audit?.status==='pending')throw Error('Pending twin split retirement requires investigation');
 const kept=s.transactions.filter(t=>t.id===keep.id);assert.equal(kept.length,1,'Retained split missing');eq(kept[0],keep,'Retained split changed');
 const found=s.transactions.filter(t=>t.id===old.id);
 if(audit){assert.equal(audit.status,'complete','Invalid audit status');eq(audit.candidate,p,'Audit mismatch');assert.equal(found.length,0,'Retired split present');return {action:'existing',id:old.id,retainedId:keep.id};}
 assert.equal(found.length,1,'Absent split without completed audit');eq(found[0],old,'Old split changed');
 assert(!s.transactions.some(t=>!ids.has(t.id)&&t.account===old.account&&t.is_parent&&t.amount===old.amount&&validDate(t.date)&&Math.abs(Date.parse(t.date+'T12:00:00Z')-Date.parse(keep.date+'T12:00:00Z'))<=86400000),'Third matching split');
 return {action:'retire',id:old.id,retainedId:keep.id,balanceDelta:-old.amount};
}
