import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BUDGETS } from '../../actual-daily-policy.mjs';

export interface PostingDateTransaction {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee?: string | null;
  transfer_id?: string | null;
  notes?: string | null;
  imported_id?: string | null;
  reconciled?: unknown;
  is_parent?: unknown;
  is_child?: unknown;
  parent_id?: unknown;
  schedule?: unknown;
  subtransactions?: unknown[] | null;
  starting_balance_flag?: unknown;
  tombstone?: unknown;
  [key: string]: unknown;
}

export interface PostingDateCandidate {
  historicalTransferPostingDates: unknown;
  currency: string;
  oldOrigin: PostingDateTransaction;
  oldDestination: PostingDateTransaction;
  originDate: string;
  destinationDate: string;
  receiptId: string;
  originStatementId: string;
  destinationStatementId?: string;
  evidence: string;
  bothStatementPostingDate?: { receiptDate: string; originStatementDate: string; destinationStatementDate: string; [key: string]: unknown };
  priorTransferDateCorrection?: unknown;
  distinctTransferPeers?: Array<{ oldOrigin: PostingDateTransaction; oldDestination: PostingDateTransaction; receiptId: string; evidence: string; [key: string]: unknown }>;
  historicalDateUnreliable?: unknown;
  receiptBeforeHistorical?: unknown;
  destinationReceiptEvidence?: { receiptId: string; date: string; [key: string]: unknown };
  [key: string]: unknown;
}

export interface PostingDateSnapshot {
  accounts: Array<{ id: string; closed?: unknown; offbudget?: unknown; [key: string]: unknown }>;
  payees: Array<{ id: string; transfer_acct?: string | null; [key: string]: unknown }>;
  transactions: PostingDateTransaction[];
  [key: string]: unknown;
}

export interface PostingDateLedger {
  transferDateCorrections?: Record<string, { status: string; candidate: Record<string, unknown>; [key: string]: unknown } | null | undefined>;
  transferPostingDateCorrections?: Record<string, { status: string; candidate: PostingDateCandidate; [key: string]: unknown } | null | undefined>;
  records?: Record<string, { transactionId?: string; [key: string]: unknown } | null | undefined>;
  cashflows?: Record<string, { id?: string; counterpartId?: string; sourceIds?: unknown[]; [key: string]: unknown } | null | undefined>;
  activeRun?: unknown;
  [key: string]: unknown;
}

export type PostingDateClassification =
  | { action: 'existing'; changedIds: string[] }
  | { action: 'correct'; changedId?: string; changedIds: string[]; dailyImpact: Array<{ account: string; date: string; delta: number }>; planHash: string };

const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
const eq = (a: unknown, b: unknown, m?: string): void => assert.deepEqual(canon(a), canon(b), m);
const validDate = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
const fields=['historicalTransferPostingDates','currency','oldOrigin','oldDestination','originDate','destinationDate','receiptId','originStatementId','destinationStatementId','evidence'].sort();
const expectedLegs=(p: PostingDateCandidate): PostingDateTransaction[]=>[{...p.oldOrigin,date:p.originDate},{...p.oldDestination,date:p.destinationDate}];

export function classifyPostingDates(candidate: unknown, snapshot: unknown, ledger: unknown): PostingDateClassification {
 const p=candidate as PostingDateCandidate,s=snapshot as PostingDateSnapshot,l=ledger as PostingDateLedger;
 const both=Object.hasOwn(p,'bothStatementPostingDate'),linked=Object.hasOwn(p,'priorTransferDateCorrection'),hasPeers=Object.hasOwn(p,'distinctTransferPeers'),manual=Object.hasOwn(p,'historicalDateUnreliable'),earlyReceipt=Object.hasOwn(p,'receiptBeforeHistorical'),destReceipt=Object.hasOwn(p,'destinationReceiptEvidence'),base=destReceipt?fields.filter(x=>x!=='destinationStatementId'):fields;eq(Object.keys(p).sort(),[...base,...(both?['bothStatementPostingDate']:[]),...(linked?['priorTransferDateCorrection']:[]),...(hasPeers?['distinctTransferPeers']:[]),...(manual?['historicalDateUnreliable']:[]),...(earlyReceipt?['receiptBeforeHistorical']:[]),...(destReceipt?['destinationReceiptEvidence']:[])].sort(),'Unexpected candidate fields');assert.equal(p.historicalTransferPostingDates,true);if(earlyReceipt){assert.equal(p.receiptBeforeHistorical,true);assert(both&&!linked&&!hasPeers&&!manual&&!destReceipt,'Earlier receipt requires exclusive common-posting mode')}if(manual){assert.equal(p.historicalDateUnreliable,true);assert(both,'Manual date mode requires both statements')}if(destReceipt)assert(!both&&!linked&&!hasPeers&&!manual,'Destination receipt mode is limited to a single origin date');assert(Object.hasOwn(BUDGETS,p.currency));
 const a=p.oldOrigin,b=p.oldDestination;assert(a?.id&&b?.id&&a.id!==b.id&&a.account!==b.account,'Distinct legs required');
 for(const d of [a.date,b.date,p.originDate,p.destinationDate])assert(validDate(d),'Invalid date');
 assert(a.date===b.date,'Original pair must have one date');const changed=[a.date!==p.originDate,b.date!==p.destinationDate];
 if(both){const e=p.bothStatementPostingDate;assert(e&&typeof e==='object'&&!Array.isArray(e),'Posting evidence required');eq(Object.keys(e).sort(),['receiptDate','originStatementDate','destinationStatementDate'].sort(),'Unexpected posting evidence');if(earlyReceipt){assert(validDate(e.receiptDate)&&Date.parse(a.date)-Date.parse(e.receiptDate)===86400000&&Date.parse(p.originDate)-Date.parse(e.receiptDate)<=4*86400000,'Invalid earlier receipt date')}else assert.equal(e.receiptDate,manual?p.originDate:a.date,'Receipt date differs');assert.equal(e.originStatementDate,p.originDate,'Origin statement date differs');assert.equal(e.destinationStatementDate,p.destinationDate,'Destination statement date differs');assert.equal(p.originDate,p.destinationDate,'Statements must agree');const delta=Date.parse(p.originDate)-Date.parse(a.date);assert(delta>=86400000&&delta<=(manual?7:4)*86400000,'Invalid posting delay');assert(changed.every(Boolean),'Both dates must change')}
 else{assert(p.originDate!==p.destinationDate,'Different statement dates required');assert.equal(changed.filter(Boolean).length,1,'Exactly one leg must change');assert(Math.abs(Date.parse(p.originDate)-Date.parse(p.destinationDate))<=4*86400000,'Posting gap exceeds four days')}
 if(destReceipt){const e=p.destinationReceiptEvidence;assert(e&&typeof e==='object'&&!Array.isArray(e),'Destination receipt required');eq(Object.keys(e).sort(),['receiptId','date'].sort(),'Unexpected destination receipt evidence');assert(/^[a-f0-9]{16}$/.test(e.receiptId)&&e.receiptId!==p.receiptId,'Distinct destination receipt required');assert.equal(e.date,p.destinationDate,'Destination receipt date differs');assert(changed[0]&&!changed[1],'Only the origin date may change')}
 assert(Number.isSafeInteger(a.amount)&&a.amount<0&&b.amount===-a.amount&&a.transfer_id===b.id&&b.transfer_id===a.id,'Invalid reciprocal transfer');
 assert(/^[a-f0-9]{16}$/.test(p.receiptId),'Receipt required');for(const id of [p.originStatementId,...(destReceipt?[]:[p.destinationStatementId])])assert(typeof id==='string'&&/^[A-Za-z0-9_-]{8,}$/.test(id),'Statement required');if(!destReceipt)assert.notEqual(p.originStatementId,p.destinationStatementId,'Distinct statements required');assert(typeof p.evidence==='string'&&p.evidence.trim().length>=30,'Evidence required');
 for(const t of [a,b]){assert(!t.category&&!t.imported_id&&!t.notes&&!t.reconciled&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.schedule&&!t.subtransactions?.length&&!t.starting_balance_flag&&!t.tombstone,'Invalid historical leg');assert(s.accounts.some(x=>x.id===t.account&&!x.closed&&!x.offbudget),'Account unavailable')}
 for(const [t,account] of [[a,b.account],[b,a.account]] as Array<[PostingDateTransaction,string]>){const x=s.payees.filter(y=>y.transfer_acct===account);assert.equal(x.length,1,'Ambiguous transfer payee');assert.equal(t.payee,x[0]!.id)}
 const peerIds=new Set<string>(),allPeerIds=new Set<string>(),peerOrigins=new Set<string>(),receiptIds=new Set<string>([p.receiptId]);
 if(hasPeers){assert(Array.isArray(p.distinctTransferPeers)&&p.distinctTransferPeers.length>0,'Nonempty distinct transfer peers required');for(const peer of p.distinctTransferPeers){
  eq(Object.keys(peer).sort(),['evidence','oldDestination','oldOrigin','receiptId'].sort(),'Unexpected peer fields');const x=peer.oldOrigin,y=peer.oldDestination;
  assert(x?.id&&y?.id&&x.id!==y.id&&!allPeerIds.has(x.id)&&!allPeerIds.has(y.id)&&![a.id,b.id].includes(x.id)&&![a.id,b.id].includes(y.id),'Duplicate peer legs');allPeerIds.add(x.id);allPeerIds.add(y.id);
  assert(x.account!==a.account&&x.account!==b.account&&!peerOrigins.has(x.account)&&y.account===b.account,'Peer must have distinct origin and same destination');peerOrigins.add(x.account);
  assert(x.amount===a.amount&&y.amount===b.amount&&x.transfer_id===y.id&&y.transfer_id===x.id&&validDate(x.date)&&x.date===y.date,'Invalid reciprocal peer');
  assert(/^[a-f0-9]{16}$/.test(peer.receiptId)&&!receiptIds.has(peer.receiptId),'Distinct peer receipt required');receiptIds.add(peer.receiptId);assert(typeof peer.evidence==='string'&&peer.evidence.trim().length>=30,'Peer evidence required');
  for(const t of [x,y]){assert(!t.category&&!t.imported_id&&!t.notes&&!t.reconciled&&!t.is_parent&&!t.is_child&&!t.parent_id&&!t.schedule&&!t.subtransactions?.length&&!t.starting_balance_flag&&!t.tombstone,'Invalid peer leg');assert(s.accounts.some(z=>z.id===t.account&&!z.closed&&!z.offbudget),'Peer account unavailable');const found=s.transactions.filter(z=>z.id===t.id);assert.equal(found.length,1,'Missing peer leg');eq(found[0],t,'Peer snapshot differs')}
  for(const [t,account] of [[x,y.account],[y,x.account]] as Array<[PostingDateTransaction,string]>){const ps=s.payees.filter(z=>z.transfer_acct===account);assert.equal(ps.length,1,'Ambiguous peer payee');assert.equal(t.payee,ps[0]!.id)}peerIds.add(y.id);
 }}
 const collisions=new Set<string>();for(const t of s.transactions){if([a.id,b.id].includes(t.id)||!t.date)continue;const near=[p.originDate,p.destinationDate,...((manual||earlyReceipt)?[a.date]:[]),...(earlyReceipt?[p.bothStatementPostingDate!.receiptDate]:[])].some(d=>Math.abs(Date.parse(t.date)-Date.parse(d))<=4*86400000);if(near&&((t.account===a.account&&t.amount===a.amount)||(t.account===b.account&&t.amount===b.amount)))collisions.add(t.id)}
 eq([...collisions].sort(),[...peerIds].sort(),'Possible duplicate transfer or invalid peer coverage');
 const prior=l.transferDateCorrections?.[a.id];
 if(linked){assert.equal(p.priorTransferDateCorrection,true,'Invalid prior audit link');assert(prior,'Prior audit required');assert.equal(prior.status,'complete','Prior audit pending');const old=prior.candidate;assert(old?.historicalTransferDateCorrection===true&&old.currency===p.currency,'Prior audit differs');eq(a,{...(old.oldOrigin as PostingDateTransaction),date:old.newDate},'Prior origin differs');eq(b,{...(old.oldDestination as PostingDateTransaction),date:old.newDate},'Prior destination differs')}
 else assert(!prior,'Prior audit requires explicit link');
 const changedIds=[a,b].filter((_,i)=>changed[i]).map(t=>t.id);const audit=l.transferPostingDateCorrections?.[a.id];if(audit){assert.equal(audit.status,'complete','Pending correction requires investigation');eq(audit.candidate,p,'Audit differs');for(const t of expectedLegs(p))eq(s.transactions.find(x=>x.id===t.id),t,'Completed transfer differs');return{action:'existing',changedIds}}
 for(const t of [a,b]){const found=s.transactions.filter(x=>x.id===t.id);assert.equal(found.length,1,'Missing or duplicate leg');eq(found[0],t,'Historical snapshot changed')}
 for(const r of Object.values(l.records??{}))assert(![a.id,b.id].includes(r!.transactionId!),'Ledger ownership conflict');assert(!l.records?.[p.receiptId],'Receipt already owned');
 for(const r of Object.values(l.cashflows??{}))assert(![a.id,b.id].includes(r!.id!)&&![a.id,b.id].includes(r!.counterpartId!)&&!(r!.sourceIds??[]).includes(p.receiptId),'Ledger source conflict');
 for(const t of s.transactions){if([a.id,b.id].includes(t.id))continue;assert(!String(t.notes??'').includes('/'+p.receiptId),'Receipt already linked')}
 if(destReceipt){const id=p.destinationReceiptEvidence!.receiptId;assert(!l.records?.[id]&&!JSON.stringify(l.cashflows??{}).includes(id),'Destination receipt already owned');for(const t of s.transactions)assert(!String(t.notes??'').includes(id),'Destination receipt already linked');for(const source of [id,p.receiptId]){for(const [auditId,audit] of Object.entries(l.transferPostingDateCorrections??{}))if(auditId!==a.id)assert(!JSON.stringify(audit).includes(source),'Receipt already used in another audit');for(const [key,value] of Object.entries(l))if(!['activeRun','runs','records','cashflows','transferPostingDateCorrections'].includes(key))assert(!JSON.stringify(value)?.includes(source),'Receipt already used in ledger')}}
 const dailyImpact: Array<{account:string;date:string;delta:number}>=[];for(const [i,moved] of [a,b].entries()){if(!changed[i])continue;const newDate=i===0?p.originDate:p.destinationDate,days=[moved.date,newDate].sort();for(let day=Date.parse(days[0]!);day<=Date.parse(days[1]!);day+=86400000){const date=new Date(day).toISOString().slice(0,10),delta=moved.amount*((newDate<=date?1:0)-(moved.date<=date?1:0));if(delta)dailyImpact.push({account:moved.account,date,delta})}}
 const stable=structuredClone(l);delete stable.activeRun;return{action:'correct',changedId:changedIds.length===1?changedIds[0]:undefined,changedIds,dailyImpact,planHash:createHash('sha256').update(JSON.stringify(canon({candidate:p,snapshot:s,ledger:stable}))).digest('hex')};
}
