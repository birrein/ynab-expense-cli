export interface PostingCandidate extends Record<string, unknown> {
  currency: string; account: string; scheduleId: string; ruleId: string; payee: string;
  date: string; amount: number; billedAmount: number; category: string; sourceId: string;
  statementMessageId: string; evidence: string; notes?: string;
  transactionResolvedNotesAmendment?: unknown; transactionHistoricalTagAmendment?: unknown;
  transactionNotesAmendment?: unknown; transactionTagAmendment?: unknown;
  transactionTagsPrefixAmendment?: unknown; transactionNotesLineRepair?: unknown;
  scheduleNotesAmendment?: unknown; scheduleAmendment?: unknown; remainingInstallments?: unknown;
  remainingInstallment?: unknown; installments?: unknown; resolveId?: unknown; splits?: unknown;
  refundOf?: unknown;
}
export interface PostingAction extends Record<string, unknown> {
  action: 'review'; reason: string;
}
export type PostingClassification = PostingAction | { action: 'existing'; id: string } | { action: 'recover-link'; id: string } | { action: 'create' };
export interface PostingTransaction extends Record<string, unknown> {
  id: string; account: string; payee?: string | null; date: string; amount: number;
  category?: string | null; imported_id?: string | null; schedule?: string | null;
  notes?: string | null; is_parent?: boolean; is_child?: boolean; transfer_id?: string | null;
}
export interface PostingRuleAction extends Record<string, unknown> {
  op: string; field?: string | null; value?: unknown;
}
export interface PostingSchedule extends Record<string, unknown> {
  id: string; rule: string; account: string; payee: string; date: string;
  next_date: string; amount: number; posts_transaction: boolean; completed?: boolean;
}
export interface PostingSnapshot extends Record<string, unknown> {
  accounts: Array<Record<string, unknown> & { id: string; closed?: boolean; offbudget?: boolean }>;
  categories: Array<Record<string, unknown> & { id: string; hidden?: boolean }>;
  transactions: PostingTransaction[];
  schedules: PostingSchedule[];
  rules: Array<Record<string, unknown> & { id: string; actions?: PostingRuleAction[] }>;
  balances: Record<string, number>;
  payees?: unknown[];
}

export const postingNotes = (c: PostingCandidate) => `${c.notes||''}\nFuente cartola: https://mail.google.com/mail/u/0/#all/${c.statementMessageId}\nReferencia: ${c.sourceId}`.trim();

const review = (reason: string): PostingAction => ({action:'review',reason});

export function classifyPosting(c: PostingCandidate, s: PostingSnapshot): PostingClassification {
 const conflicting=['transactionResolvedNotesAmendment','transactionHistoricalTagAmendment','transactionNotesAmendment','transactionTagAmendment','transactionTagsPrefixAmendment','transactionNotesLineRepair','scheduleNotesAmendment','scheduleAmendment','remainingInstallments','remainingInstallment','installments','resolveId','splits','refundOf'];
 if(conflicting.some(k=>Object.hasOwn(c,k)))return review('Conflicting operation');
 for(const key of ['currency','account','scheduleId','ruleId','payee','date','category','sourceId','statementMessageId','evidence']) if(typeof c[key]!=='string'||!c[key].trim())return review('Missing '+key);
 if(c.currency!=='CLP'&&c.currency!=='USD')return review('Unsupported currency');
 if(!/^statement:[A-Za-z0-9:_-]+$/.test(c.sourceId)||!/^[a-f0-9]+$/.test(c.statementMessageId)||!Number.isSafeInteger(c.amount)||c.amount>=0||c.billedAmount!==c.amount)return review('Billed amount or source mismatch');
 if(!s.accounts.some(x=>x.id===c.account&&!x.closed&&!x.offbudget)||!s.categories.some(x=>x.id===c.category&&!x.hidden))return review('Account or category unavailable');
 const sch=s.schedules.find(x=>x.id===c.scheduleId),rule=s.rules.find(x=>x.id===c.ruleId);
 if(!sch||sch.rule!==c.ruleId||sch.account!==c.account||sch.payee!==c.payee||sch.date!==c.date||sch.next_date!==c.date||sch.amount!==c.amount||sch.posts_transaction!==false)return review('Schedule identity mismatch');
 if(!rule||!rule.actions?.some(a=>a.op==='set'&&a.field==='category'&&a.value===c.category)||!rule.actions?.some(a=>a.op==='link-schedule'&&a.value===c.scheduleId))return review('Rule or category mismatch');
 const same=s.transactions.filter(t=>t.imported_id===c.sourceId||t.schedule===c.scheduleId);
 if(same.length){
  if(same.length!==1)return review('Multiple linked or sourced transactions');
  const t=same[0];
  if(t.imported_id!==c.sourceId||t.account!==c.account||t.payee!==c.payee||t.date!==c.date||t.amount!==c.amount||t.category!==c.category||t.is_parent||t.is_child||t.transfer_id)return review('Existing transaction conflicts');
  const ruleNotes=rule.actions.find(a=>a.op==='set'&&a.field==='notes')?.value;
  if(t.notes!==postingNotes(c)&&!(typeof ruleNotes==='string'&&t.notes===ruleNotes))return review('Existing transaction notes conflict');
  if(t.schedule===c.scheduleId&&t.notes===postingNotes(c))return {action:'existing',id:t.id};
  if((!t.schedule||t.schedule===c.scheduleId)&&!sch.completed)return {action:'recover-link',id:t.id};
  return review('Existing transaction schedule conflicts');
 }
 if(sch.completed)return review('Schedule already completed');
 const d=Date.parse(c.date+'T00:00:00Z');
 if(!Number.isFinite(d))return review('Invalid date');
 if(s.transactions.some(t=>t.account===c.account&&t.amount===c.amount&&Math.abs(Date.parse(t.date+'T00:00:00Z')-d)<=3*86400000))return review('Possible duplicate in account');
 return {action:'create'};
}
