import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySplitChildNote } from './split-child-note-policy.ts';
import type { SplitNoteCandidate, SplitNoteSnapshot, SplitNoteLedger, SplitNoteTransaction } from './split-child-note-policy.ts';

const currencies = { CLP: {} };
function fixture(linked = false) {
  const status = { cleared: false, reconciled: false, starting_balance_flag: false };
  const child: SplitNoteTransaction = {
    id:'c1', parent_id:'p', account:'a', date:'2026-02-24', amount:-700,
    category:'food', is_child:true, payee:linked ? 'to-b' : 'shop', schedule:null, sort_order:-1,
    notes:'net food\nsource=protected\nrefundOf=original\nreference=receipt\nhttps://example.invalid/receipt #keep', ...status,
  };
  const parent = {
    id:'p', account:'a', date:child.date, amount:-1000, category:null,
    imported_id:'gmail:aaaa', is_parent:true, is_child:false,
    notes:'Purchase\nhttps://mail.google.com/mail/u/0/#all/aaaa', ...status,
    subtransactions:[child, { ...child, id:'c2', amount:-300, category:'alcohol', payee:'shop', notes:'beer' }],
  };
  const record = { transactionId:'p', currency:'CLP', account:'a', date:parent.date,
    amount:-1000, category:null, status:'registered', verifiedAt:'yes', sourceIds:['aaaa'] };
  const p: SplitNoteCandidate = { splitChildNoteAmendment:true, currency:'CLP', oldParent:parent,
    oldRecord:record, childId:'c1', oldText:'net food', newText:'gross food',
    evidence:'Bank refund proves the food child is the gross amount.' };
  const s: SplitNoteSnapshot = { accounts:[{id:'a', offbudget:false}, {id:'b', offbudget:true}],
    transactions:structuredClone([parent]), payees:[{id:'to-b', transfer_acct:'b'}, {id:'to-a', transfer_acct:'a'}, {id:'shop', transfer_acct:null}] };
  const l: SplitNoteLedger = { records:{aaaa:structuredClone(record)} };
  if (linked) {
    child.transfer_id = 'peer';
    p.oldPeer = { id:'peer', account:'b', date:'2026-02-25', amount:700, category:null,
      payee:'to-a', transfer_id:'c1', notes:child.notes, schedule:null,
      cleared:true, reconciled:true, imported_id:'independent:peer', starting_balance_flag:false };
    s.transactions = structuredClone([parent, p.oldPeer]);
  }
  return { p, s, l };
}
type Fixture = ReturnType<typeof fixture>;
const run = ({p,s,l}: Fixture) => classifySplitChildNote(p,s,l,currencies);
function unchanged(f: Fixture, action: () => unknown) {
  const before = structuredClone(f);
  try { return action(); } finally { assert.deepEqual(f,before); }
}
function reject(f: Fixture, message: string) {
  unchanged(f, () => assert.throws(() => run(f), (e: unknown) => {
    assert.ok(e instanceof Error);
    assert.equal(e.message.split('\n')[0], message);
    return true;
  }));
}
function amended(f: Fixture) {
  const decision = run(f);
  f.s.transactions[0]!.subtransactions![0]!.notes = decision.newNotes;
  if (f.p.oldPeer) f.s.transactions[1]!.notes = decision.newPeerNotes!;
  f.l.splitChildNoteAmendments = { c1:{ candidate:structuredClone(f.p), backup:'synthetic-backup', verifiedAt:'verified' } };
  return decision;
}

test('ordinary shape, keys and outcomes match independently specified behavior', () => {
  const f = fixture();
  unchanged(f, () => assert.deepEqual(run(f), {
    action:'amend', id:'p', childId:'c1',
    newNotes:'gross food\nsource=protected\nrefundOf=original\nreference=receipt\nhttps://example.invalid/receipt #keep',
  }));
  assert.deepEqual(Object.keys(run(f)), ['action','id','childId','newNotes']);
  const decision = amended(f);
  unchanged(f, () => assert.deepEqual(run(f), {...decision, action:'existing'}));
  const truthyFailure = (expression: string, actual: unknown) => ({
    message: `The expression evaluated to a falsy value:\n\n  ${expression}\n`,
    actual, expected: true, operator: '==',
  });
  type Rejection = { message: string; actual: unknown; expected: unknown; operator: string };
  const cases: [(x: Fixture) => void, (x: Fixture) => Rejection][] = [
    [x => { x.p.newText='https://bad/'; }, () => truthyFailure(
      String.raw`assert(typeof v==='string'&&v&&!/[\r\n#]|https?:|source\s*=|refundOf\s*=/i.test(v))`, false,
    )],
    [x => { x.p.childId='other'; }, () => truthyFailure("assert(child&&typeof child.notes==='string')", undefined)],
    [x => { x.s.transactions[0]!.amount=-999; }, x => ({
      message: "Split changed or previous write interrupted\n+ actual - expected\n\n  {\n    account: 'a',\n+   amount: -999,\n-   amount: -1000,\n    category: null,\n    cleared: false,\n    date: '2026-02-24',\n    id: 'p',\n    imported_id: 'gmail:aaaa',\n",
      actual: x.s.transactions[0], expected: x.p.oldParent, operator: 'deepStrictEqual',
    })],
    [x => { x.l.records.aaaa!.amount=-3; }, x => ({
      message: "Source ledger mismatch\n+ actual - expected\n\n  {\n    account: 'a',\n+   amount: -3,\n-   amount: -1000,\n    category: null,\n    currency: 'CLP',\n    date: '2026-02-24',\n    sourceIds: [\n      'aaaa'\n",
      actual: x.l.records.aaaa, expected: x.p.oldRecord, operator: 'deepStrictEqual',
    })],
    [x => { x.p.oldText='missing'; }, () => ({
      message: 'Expected values to be strictly equal:\n\n1 !== 2\n', actual: 1, expected: 2, operator: 'strictEqual',
    })],
    [x => { x.p.evidence='short'; x.p.oldText='missing'; }, () => truthyFailure(
      "assert(typeof p.evidence==='string'&&p.evidence.length>=30)", false,
    )],
  ];
  for (const [mutate, expected] of cases) {
    const x = fixture(); mutate(x);
    unchanged(x, () => assert.throws(() => run(x), (error: unknown) => {
      assert.ok(error instanceof assert.AssertionError);
      const { message, actual, expected: expectedValue, operator, code } = error;
      assert.deepEqual({ message, actual, expected: expectedValue, operator, code }, { ...expected(x), code: 'ERR_ASSERTION' });
      return true;
    }));
  }
});

test('replacement treats every dollar directive as literal text', () => {
  for (const linked of [false,true]) for (const text of ['$$', '$&', '$`', "$'", '$1']) {
    const f=fixture(linked); f.p.newText=text;
    const expected=text+f.p.oldParent.subtransactions[0]!.notes.slice('net food'.length);
    unchanged(f, () => {
      assert.equal(run(f).newNotes,expected);
      if (linked) assert.equal(run(f).newPeerNotes,expected);
    });
  }
});

test('compatible linked notes preserve both provenances and independent peer status/date', () => {
  const f=fixture(true), note=f.p.oldPeer!.notes.replace('net food','gross food');
  unchanged(f, () => assert.deepEqual(run(f), {
    action:'amend', id:'p', childId:'c1', newNotes:note, peerId:'peer', newPeerNotes:note,
  }));
  const decision=amended(f);
  unchanged(f, () => assert.deepEqual(run(f), {...decision, action:'existing'}));
  f.s.transactions[1]!.imported_id='drift';
  reject(f,'Audited peer changed');
});

test('distinct peer references cannot be erased by whole-note SDK coupling', () => {
  const f=fixture(true);
  f.p.oldPeer!.notes += '\nreference=peer-only';
  f.s.transactions[1]=structuredClone(f.p.oldPeer!);
  reject(f,'Transfer notes are incompatible with SDK copy');
});

test('protected reference spans cannot be used as descriptive text on either side', () => {
  const f=fixture(); f.p.oldText='reference-only';
  f.p.oldParent.subtransactions[0]!.notes='description\nreference=reference-only';
  f.s.transactions=structuredClone([f.p.oldParent]);
  reject(f,'Edit overlaps protected metadata');
  const peer=fixture(true);
  peer.p.oldPeer!.notes='description\nreference=net food';
  peer.s.transactions[1]=structuredClone(peer.p.oldPeer!);
  reject(peer,'Edit overlaps protected peer metadata');
});

test('SDK sibling normalization must already be a financial no-op', () => {
  for (const field of ['cleared','reconciled','starting_balance_flag'] as const) {
    const f=fixture(); f.p.oldParent.subtransactions[1]![field]=true;
    f.s.transactions=structuredClone([f.p.oldParent]);
    reject(f,'Split child would be normalized by SDK');
  }
});

test('missing child payee/sort order cannot trigger parent-derived SDK defaults', () => {
  for (const field of ['payee','sort_order']) {
    const f=fixture(); delete f.p.oldParent.subtransactions[1]![field];
    f.s.transactions=structuredClone([f.p.oldParent]);
    reject(f,'Split child would be normalized by SDK');
  }
});

test('transfer resolution, reverse fields and category clearing fail closed', () => {
  for (const mutate of [
    (f: Fixture) => { delete f.p.oldPeer; },
    (f: Fixture) => { f.s.transactions.push(structuredClone(f.s.transactions[1]!)); },
    (f: Fixture) => { f.p.oldPeer!.transfer_id='other'; f.s.transactions[1]=structuredClone(f.p.oldPeer!); },
    (f: Fixture) => { f.p.oldPeer!.account='other'; f.s.transactions[1]=structuredClone(f.p.oldPeer!); },
    (f: Fixture) => { f.p.oldPeer!.payee='other'; f.s.transactions[1]=structuredClone(f.p.oldPeer!); },
    (f: Fixture) => { f.p.oldPeer!.amount=701; f.s.transactions[1]=structuredClone(f.p.oldPeer!); },
    (f: Fixture) => { f.p.oldPeer!.schedule='other'; f.s.transactions[1]=structuredClone(f.p.oldPeer!); },
    (f: Fixture) => { f.s.payees!.push({id:'duplicate',transfer_acct:'a'}); },
    (f: Fixture) => { f.s.payees![0]!.transfer_acct=null; },
    (f: Fixture) => { delete f.s.accounts[1]!.offbudget; },
  ]) {
    const f=fixture(true); mutate(f); reject(f,'Unsafe or ambiguous transfer linkage');
  }
  const drift=fixture(true); drift.s.transactions[1]!.notes='drift'; reject(drift,'Peer changed or previous write interrupted');
  const same=fixture(true); same.s.accounts[1]!.offbudget=false; reject(same,'Transfer categories would be cleared');
  const absent=fixture(); absent.p.oldParent.subtransactions[0]!.payee='to-b';
  reject(absent,'Unsafe or ambiguous transfer linkage');
  for (const mutate of [
    (f: Fixture) => { delete f.s.payees; },
    (f: Fixture) => { f.s.payees!.push({id:'shop',transfer_acct:null}); },
    (f: Fixture) => { f.p.oldPeer=structuredClone(f.p.oldParent.subtransactions[0]!); },
  ]) {
    const f=fixture(); mutate(f); reject(f,'Unsafe or ambiguous transfer linkage');
  }
});

test('audits must bind the exact candidate and full current parent/peer', () => {
  for (const linked of [false,true]) {
    const noAudit=fixture(linked); amended(noAudit); delete noAudit.l.splitChildNoteAmendments;
    reject(noAudit,'Split changed or previous write interrupted');
    for (const field of ['backup','verifiedAt','candidate'] as const) {
      const partial=fixture(linked); amended(partial); delete partial.l.splitChildNoteAmendments!.c1![field];
      reject(partial,'Incomplete amendment audit');
    }
    const wrong=fixture(linked); amended(wrong); wrong.l.splitChildNoteAmendments!.c1!.candidate!.evidence='different';
    reject(wrong,'Audit conflict');
    const drift=fixture(linked); amended(drift); drift.s.transactions[0]!.subtransactions![1]!.amount=-301;
    reject(drift,'Audited split changed');
  }
});

for (const [name, footer] of [
  ['spaced source', ' Source = protected'],
  ['mixed-case reference', 'RefErEnCe = protected'],
  ['equals hashtag fragment', '#source=protected'],
  ['dotted hashtag fragment', '#label.protected'],
  ['spaced mixed-case refund', '\t ReFuNdOf = protected'],
]) for (const linked of [false,true]) {
  test(`protects ${name} for ${linked ? 'paired' : 'ordinary'} notes`, () => {
    const f=fixture(linked), notes=`net food\n${footer}`;
    f.p.oldParent.subtransactions[0]!.notes=notes;
    if (f.p.oldPeer) f.p.oldPeer.notes=notes;
    f.s.transactions=structuredClone([f.p.oldParent, ...(f.p.oldPeer ? [f.p.oldPeer] : [])]);
    const expected=`gross food\n${footer}`;
    unchanged(f, () => {
      assert.equal(run(f).action,'amend');
      assert.equal(run(f).newNotes,expected);
      if (linked) assert.equal(run(f).newPeerNotes,expected);
    });
    f.p.oldText='protected'; f.p.newText='altered';
    reject(f, name==='mixed-case reference' ? 'Edit overlaps protected metadata'
      : 'The expression evaluated to a falsy value:');
    if (linked) {
      f.p.oldParent.subtransactions[0]!.notes='net food\nplain protected';
      f.s.transactions[0]=structuredClone(f.p.oldParent);
      reject(f,'Edit overlaps protected peer metadata');
    }
  });
}

test('negative Gmail-owned categorized eligibility is not broadened by transfer support', () => {
  for (const mutate of [
    (f: Fixture) => { f.p.oldParent.amount=1000; },
    (f: Fixture) => { f.p.oldParent.imported_id='other'; },
    (f: Fixture) => { f.p.oldParent.subtransactions[1]!.amount=300; },
    (f: Fixture) => { f.p.oldParent.subtransactions[1]!.category=null; },
    (f: Fixture) => { f.l.records.extra={...f.p.oldRecord}; },
  ]) {
    const f=fixture(true); mutate(f);
    unchanged(f, () => assert.throws(() => run(f)));
  }
});
