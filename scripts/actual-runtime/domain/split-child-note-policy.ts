import assert from 'node:assert/strict';

export interface SplitNoteTransaction extends Record<string, unknown> {
  id: string; account: string; date: string; amount: number;
  category: string | null; notes: string; payee?: string | null;
  imported_id?: string | null; transfer_id?: string | null; parent_id?: string | null;
  is_parent?: boolean; is_child?: boolean; cleared?: boolean | null;
  reconciled?: boolean | null; starting_balance_flag?: boolean | null;
  schedule?: string | null; subtransactions?: SplitNoteTransaction[];
}
export interface SplitNoteParent extends SplitNoteTransaction {
  subtransactions: SplitNoteTransaction[];
}
export interface SplitNoteRecord extends Record<string, unknown> {
  transactionId: string; currency: string; account: string; date: string;
  amount: number; category: string | null; status: string;
  verifiedAt: string; sourceIds: string[];
}
export interface SplitNoteCandidate {
  splitChildNoteAmendment: boolean; currency: string;
  oldParent: SplitNoteParent; oldRecord: SplitNoteRecord; childId: string;
  oldText: string; newText: string; evidence: string; oldPeer?: SplitNoteTransaction;
}
export interface SplitNoteSnapshot {
  accounts: Array<{ id: string; closed?: boolean; offbudget?: boolean }>;
  transactions: SplitNoteTransaction[];
  payees?: Array<{ id: string; transfer_acct?: string | null }>;
}
export interface SplitNoteLedger {
  records: Record<string, SplitNoteRecord>;
  splitChildNoteAmendments?: Record<string, {
    candidate?: SplitNoteCandidate; backup?: string; verifiedAt?: string;
  }>;
}
export interface SplitNoteDecision {
  action: 'amend' | 'existing'; id: string; childId: string; newNotes: string;
  peerId?: string; newPeerNotes?: string;
}
const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
const eq = (a: unknown, b: unknown, m?: string) => assert.deepEqual(canon(a), canon(b), m);

function corrected(p: SplitNoteCandidate): SplitNoteParent {
  const t = structuredClone(p.oldParent);
  const c = t.subtransactions.find(x => x.id === p.childId)!;
  const pos = c.notes.indexOf(p.oldText);
  c.notes = c.notes.slice(0, pos) + p.newText + c.notes.slice(pos + p.oldText.length);
  return t;
}

function peerNotes(peer: SplitNoteTransaction, p: SplitNoteCandidate): string {
  assert(typeof peer.notes === 'string' && peer.notes.split(p.oldText).length === 2,
    'Peer note replacement is not independently safe');
  const pos = peer.notes.indexOf(p.oldText), end = pos + p.oldText.length;
  for (const pattern of [/https?:\/\/\S+/gi, /#\S+/gu, /^[\t ]*(?:source|refundOf|reference)\s*=.*$/gim]) {
    for (const m of peer.notes.matchAll(pattern)) {
      assert(end <= m.index || pos >= m.index + m[0].length, 'Edit overlaps protected peer metadata');
    }
  }
  return peer.notes.slice(0, pos) + p.newText + peer.notes.slice(end);
}

// Reapply only values the SDK would already write. Never normalize finances.
function transferPeer(p: SplitNoteCandidate, s: SplitNoteSnapshot, child: SplitNoteTransaction) {
  const message = 'Unsafe or ambiguous transfer linkage';
  const destinations = s.payees?.filter(x => x.id === child.payee) ?? [];
  if (!child.transfer_id) {
    assert(!Object.hasOwn(p, 'oldPeer') && (!child.payee ||
      (destinations.length === 1 && !destinations[0]!.transfer_acct)), message);
    return undefined;
  }
  const peer = p.oldPeer;
  assert(peer && peer.id === child.transfer_id && peer.id !== child.id && peer.transfer_id === child.id, message);
  const from = s.accounts.filter(a => a.id === child.account);
  const to = s.accounts.filter(a => a.id === peer.account);
  const reverse = s.payees?.filter(x => x.transfer_acct === child.account) ?? [];
  assert(from.length === 1 && to.length === 1 && typeof from[0]!.offbudget === 'boolean' &&
    typeof to[0]!.offbudget === 'boolean' && destinations.length === 1 &&
    destinations[0]!.transfer_acct === peer.account && reverse.length === 1 &&
    peer.payee === reverse[0]!.id && peer.amount === -child.amount && peer.schedule === child.schedule, message);
  if (from[0]!.offbudget === to[0]!.offbudget) {
    assert(child.category === null && peer.category === null, 'Transfer categories would be cleared');
  }
  const matches = s.transactions.flatMap(t => [t, ...(t.subtransactions ?? [])]).filter(t => t.id === peer.id);
  assert(matches.length === 1, message);
  return { old: peer, current: matches[0]!, notes: peerNotes(peer, p) };
}

// Currency configuration is injected; this module has no runtime/SDK imports.
export function classifySplitChildNote(
  p: SplitNoteCandidate, s: SplitNoteSnapshot, l: SplitNoteLedger,
  BUDGETS: Readonly<Record<string, unknown>>,
): SplitNoteDecision {
  eq(Object.keys(p).sort(), ['splitChildNoteAmendment','currency','oldParent','oldRecord','childId','oldText','newText','evidence',
    ...(Object.hasOwn(p, 'oldPeer') ? ['oldPeer'] : [])].sort());
  assert.equal(p.splitChildNoteAmendment,true);
  assert(BUDGETS[p.currency]);
  assert(typeof p.evidence==='string'&&p.evidence.length>=30);
  for (const v of [p.oldText,p.newText]) assert(typeof v==='string'&&v&&!/[\r\n#]|https?:|source\s*=|refundOf\s*=/i.test(v));
  assert.notEqual(p.oldText,p.newText);
  const t = p.oldParent, r = p.oldRecord;
  assert(t?.id&&t.account&&t.date&&t.amount<0&&t.is_parent&&!t.is_child&&!t.transfer_id&&t.category==null&&Array.isArray(t.subtransactions)&&t.subtransactions.length>=2);
  assert(s.accounts.some(a=>a.id===t.account&&!a.closed&&!a.offbudget));
  assert(r?.transactionId===t.id&&r.currency===p.currency&&r.account===t.account&&r.date===t.date&&r.amount===t.amount&&r.category==null&&r.status==='registered'&&r.verifiedAt&&Array.isArray(r.sourceIds)&&r.sourceIds.length>0);
  assert.equal(t.imported_id,'gmail:'+r.sourceIds[0]);
  assert.equal(t.subtransactions.reduce((sum,c)=>sum+c.amount,0),t.amount);
  const ids = new Set([t.id]);
  for (const c of t.subtransactions) {
    assert(c.id&&!ids.has(c.id)&&c.is_child&&c.parent_id===t.id&&c.account===t.account&&c.date===t.date&&c.amount<0&&c.category);
    ids.add(c.id);
  }
  const child = t.subtransactions.find(c=>c.id===p.childId);
  assert(child&&typeof child.notes==='string');
  assert.equal(child.notes.split(p.oldText).length,2);
  for (const pattern of [/https?:\/\/\S+/gi, /#\S+/gu, /^[\t ]*(?:source|refundOf)\s*=.*$/gim]) {
    for (const m of child.notes.matchAll(pattern)) {
      const i = child.notes.indexOf(p.oldText);
      assert(i+p.oldText.length<=m.index||i>=m.index+m[0].length);
    }
  }
  const pos = child.notes.indexOf(p.oldText);
  for (const m of child.notes.matchAll(/^[\t ]*reference\s*=.*$/gim)) {
    assert(pos + p.oldText.length <= m.index || pos >= m.index + m[0].length, 'Edit overlaps protected metadata');
  }
  for (const id of r.sourceIds) {
    eq(l.records[id],r,'Source ledger mismatch');
    assert(t.notes.split('\n').includes('https://mail.google.com/mail/u/0/#all/'+id));
  }
  for (const [id,v] of Object.entries(l.records??{})) if (v.transactionId===t.id) assert(r.sourceIds.includes(id),'Unlisted source');
  const found = s.transactions.filter(x=>x.id===t.id);
  assert.equal(found.length,1);
  for (const c of t.subtransactions) {
    assert(['cleared','reconciled','starting_balance_flag'].every(k => c[k] === (t[k] ?? null)) &&
      Object.hasOwn(c, 'payee') && Object.hasOwn(c, 'sort_order') &&
      c.error == null && t.error == null, 'Split child would be normalized by SDK');
  }
  const amended = corrected(p), newNotes = amended.subtransactions.find(c => c.id === child.id)!.notes;
  const peer = transferPeer(p, s, child);
  if (peer) assert.equal(peer.notes, newNotes, 'Transfer notes are incompatible with SDK copy');
  const result = { id:t.id, childId:p.childId, newNotes,
    ...(peer ? { peerId:peer.old.id, newPeerNotes:peer.notes } : {}) };
  const audit = l.splitChildNoteAmendments?.[p.childId];
  if (audit) {
    assert(audit.candidate && typeof audit.backup === 'string' && audit.backup &&
      typeof audit.verifiedAt === 'string' && audit.verifiedAt, 'Incomplete amendment audit');
    eq(audit.candidate,p,'Audit conflict');
    eq(found[0],amended,'Audited split changed');
    if (peer) eq(peer.current, {...peer.old, notes:peer.notes}, 'Audited peer changed');
    return { action:'existing', ...result };
  }
  eq(found[0],t,'Split changed or previous write interrupted');
  if (peer) eq(peer.current,peer.old,'Peer changed or previous write interrupted');
  return { action:'amend', ...result };
}
