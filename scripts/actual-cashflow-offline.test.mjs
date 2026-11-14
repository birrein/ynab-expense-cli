import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const baselineRoot = process.env.CASHFLOW_BASELINE_ROOT;
const candidateRoot = process.env.CASHFLOW_CANDIDATE_ROOT;

if (baselineRoot && candidateRoot) {
  test('offline cashflow CLI preserves streams and state/write/audit effects against an isolated baseline', async t => {
    const scratch = await mkdtemp(join(await realpath(os.tmpdir()), 'actual-cashflow-cli-diff-'));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const roots = {
      baseline: await prepareTree(baselineRoot, join(scratch, 'baseline')),
      candidate: await prepareTree(candidateRoot, join(scratch, 'candidate')),
    };
    const candidate = {
      cashflow: true, type: 'expense', currency: 'CLP', account: 'account', date: '2026-09-01', amount: -1200,
      sourceId: 'bank:offline-cashflow', sourceIds: [], driveFileIds: ['statement123'], evidence: 'Verified statement row',
      notes: 'Offline purchase', category: 'expense', payeeName: 'Offline merchant',
    };
    const gmailPrior = {
      id: 'gmail-prior', account: 'account', date: '2026-09-02', amount: -1200, payee: 'gmail-prior-payee',
      category: 'expense', imported_id: 'gmail:abcdef0123456789',
      notes: 'https://mail.google.com/mail/u/0/#all/abcdef0123456789',
    };
    const gmailRecord = {
      transactionId: gmailPrior.id, currency: 'CLP', account: 'account', date: gmailPrior.date, amount: gmailPrior.amount,
      payee: 'Prior Merchant', category: 'expense', sourceIds: ['abcdef0123456789'], status: 'registered',
      verifiedAt: '2026-09-03T00:00:00Z', backup: '/synthetic/gmail-backup',
    };
    const gmailCandidate = {
      ...candidate, sourceId: 'bank:offline-gmail', sourceIds: ['abcdef0123456791'], category: null,
      categoryReason: 'Items unknown', payeeName: 'Gmail Merchant',
      distinctGmailStatementExpense: {
        statementFileId: 'statement123', priorTransaction: gmailPrior, priorRecord: gmailRecord,
        priorSourceId: 'abcdef0123456789', priorStatementReference: '291202701708',
        newStatementReference: '261211215024', priorStatementDescriptor: 'Prior Merchant',
        newStatementDescriptor: 'Gmail Merchant', evidence: 'Separate bank and statement rows verified.',
      },
    };
    const rowsPrior = {
      id: 'rows-prior', account: 'account', date: '2026-09-02', amount: -1200,
      payee: 'rows-payee', category: 'expense',
    };
    const rowsCandidate = {
      ...candidate, sourceId: 'bank:offline-rows', payeeName: 'Rows Merchant',
      distinctStatementRows: {
        statementFileId: 'statement123', statementDescriptor: 'Statement row descriptor',
        evidence: 'Different dated rows verified.',
        matches: [{ statementDate: rowsPrior.date, transaction: rowsPrior }],
      },
    };
    const expensePrior = {
      id: 'expense-prior', account: 'account', date: '2026-09-02', amount: -1200,
      payee: 'expense-prior-payee',
      notes: 'https://mail.google.com/mail/u/0/#all/abcdef0123456789\nhttps://drive.google.com/file/d/statement123/view',
    };
    const expenseCandidate = {
      ...candidate, sourceId: 'bank:offline-distinct-expense', sourceIds: ['abcdef0123456791'], payeeName: 'Expense Merchant',
      distinctStatementExpense: {
        existingId: expensePrior.id, existingSourceId: 'abcdef0123456789', statementFileId: 'statement123',
        evidence: 'Different statement merchant and receipt verified.',
      },
    };
    const sameOriginCandidate = {
      cashflow: true, type: 'transfer', currency: 'CLP', account: 'origin', destination: 'destination',
      date: '2026-09-03', amount: -1200, sourceId: 'bank:offline-same-origin', sourceIds: [],
      driveFileIds: ['statement123', 'recipient123'], evidence: 'Verified transfer origin',
      counterpartyEvidence: 'Verified recipient account', notes: 'Own transfer',
      distinctSameOriginTransfer: {
        statementFileId: 'statement123', recipientFileId: 'recipient123',
        priorOrigin: {
          id: 'same-origin-prior', account: 'origin', date: '2026-09-01', amount: -1200,
          payee: 'to-other', category: null, transfer_id: 'same-origin-leg', imported_id: null, notes: null,
        },
        priorDestination: {
          id: 'same-origin-leg', account: 'other', date: '2026-09-01', amount: 1200,
          payee: 'to-origin', category: null, transfer_id: 'same-origin-prior', imported_id: null, notes: null,
        },
        priorStatementDescriptor: 'MACH Webpay', newStatementDescriptor: 'Mercado Pago',
        evidence: 'Two separate rows verified against the recipient report.',
      },
    };
    const sameOriginAccounts = [
      { id: 'origin', closed: false, offbudget: false },
      { id: 'destination', closed: false, offbudget: false },
      { id: 'other', closed: false, offbudget: false },
    ];
    const sameOriginPayees = [
      { id: 'to-origin', transfer_acct: 'origin' },
      { id: 'to-destination', transfer_acct: 'destination' },
      { id: 'to-other', transfer_acct: 'other' },
    ];
    const sameOriginTransactions = [
      sameOriginCandidate.distinctSameOriginTransfer.priorOrigin,
      sameOriginCandidate.distinctSameOriginTransfer.priorDestination,
    ];
    const registeredPriorSource = 'bank:offline-prior';
    const registeredSameOriginCandidate = structuredClone(sameOriginCandidate);
    registeredSameOriginCandidate.sourceId = 'bank:offline-same-origin-registered';
    for (const transaction of [
      registeredSameOriginCandidate.distinctSameOriginTransfer.priorOrigin,
      registeredSameOriginCandidate.distinctSameOriginTransfer.priorDestination,
    ]) transaction.notes = `Prior transfer\nhttps://mail.google.com/mail/u/0/#all/def\nsource=${registeredPriorSource}`;
    registeredSameOriginCandidate.distinctSameOriginTransfer.priorOrigin.imported_id = registeredPriorSource;
    registeredSameOriginCandidate.distinctSameOriginTransfer.priorSource = registeredPriorSource;
    const registeredPriorLedger = { cashflows: { [registeredPriorSource]: {
      type: 'transfer', id: 'same-origin-prior', counterpartId: 'same-origin-leg', currency: 'CLP',
      account: 'origin', destination: 'other', date: '2026-09-01', amount: -1200, status: 'registered',
      backup: '/synthetic/prior-backup', verifiedAt: '2026-09-02T00:00:00Z', sourceIds: ['def'], driveFileIds: [],
    } } };
    const verifiedLinePriorSource = 'bank:offline-verified-line-prior';
    const verifiedLinePaymentCandidate = {
      cashflow: true, type: 'transfer', currency: 'CLP', account: 'origin', destination: 'destination',
      date: '2026-09-03', amount: -1200, sourceId: 'bank:offline-verified-line-payment', sourceIds: [],
      driveFileIds: ['statement123'], evidence: 'Verified line payment origin',
      counterpartyEvidence: 'Verified credit line account', notes: 'Credit line payment',
      distinctVerifiedLinePayment: {
        statementFileId: 'statement123', priorSource: verifiedLinePriorSource,
        priorOrigin: {
          id: 'same-origin-verified-line-prior-origin', account: 'origin', date: '2026-09-01', amount: -1200,
          payee: 'to-destination', category: null, transfer_id: 'same-origin-verified-line-prior-leg',
          imported_id: verifiedLinePriorSource,
          notes: `Prior line payment\nhttps://drive.google.com/file/d/statement123/view\nsource=${verifiedLinePriorSource}`,
        },
        priorDestination: {
          id: 'same-origin-verified-line-prior-leg', account: 'destination', date: '2026-09-01', amount: 1200,
          payee: 'to-origin', category: null, transfer_id: 'same-origin-verified-line-prior-origin',
        },
        priorStatementDescriptor: 'Automatic amortization', newStatementDescriptor: 'Internet payment',
        evidence: 'Statement shows two separate repayment rows on different dates.',
      },
    };
    const verifiedLineAccounts = [
      { id: 'origin', name: 'Current account', closed: false, offbudget: false },
      { id: 'destination', name: 'Línea de Crédito BCH', closed: false, offbudget: false },
    ];
    const verifiedLinePayees = [
      { id: 'to-origin', transfer_acct: 'origin' },
      { id: 'to-destination', transfer_acct: 'destination' },
    ];
    const verifiedLineTransactions = [
      verifiedLinePaymentCandidate.distinctVerifiedLinePayment.priorOrigin,
      verifiedLinePaymentCandidate.distinctVerifiedLinePayment.priorDestination,
    ];
    const verifiedLineLedger = { cashflows: { [verifiedLinePriorSource]: {
      type: 'transfer', id: 'same-origin-verified-line-prior-origin',
      counterpartId: 'same-origin-verified-line-prior-leg', currency: 'CLP', account: 'origin',
      destination: 'destination', date: '2026-09-01', amount: -1200, status: 'registered',
      driveFileIds: ['statement123'], verifiedAt: '2026-09-02T00:00:00Z',
    } } };
    const cases = [
      { name: 'preview', args: [['plan']], candidate, expected: { action: 'create', phase: 'preview' } },
      { name: 'same-origin-preview', args: [['plan']], candidate: sameOriginCandidate, accounts: sameOriginAccounts,
        payees: sameOriginPayees, transactions: sameOriginTransactions, expected: { action: 'create', phase: 'preview' } },
      { name: 'same-origin-reject', args: [['plan']], candidate: {
        ...sameOriginCandidate,
        distinctSameOriginTransfer: { ...sameOriginCandidate.distinctSameOriginTransfer, priorOrigin: { ...sameOriginCandidate.distinctSameOriginTransfer.priorOrigin, amount: -1300 } },
      }, accounts: sameOriginAccounts, payees: sameOriginPayees, transactions: sameOriginTransactions,
        expected: { action: 'review', reason: 'Conflicting same-origin historical transfer', phase: 'reject' } },
      { name: 'same-origin-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: sameOriginCandidate, lease: true, accounts: sameOriginAccounts, payees: sameOriginPayees,
        transactions: sameOriginTransactions, expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'same-origin-registered-prior-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: registeredSameOriginCandidate, lease: true, accounts: sameOriginAccounts, payees: sameOriginPayees,
        transactions: [registeredSameOriginCandidate.distinctSameOriginTransfer.priorOrigin,
          registeredSameOriginCandidate.distinctSameOriginTransfer.priorDestination], ledger: registeredPriorLedger,
        expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'verified-line-preview', args: [['plan']], candidate: verifiedLinePaymentCandidate,
        accounts: verifiedLineAccounts, payees: verifiedLinePayees, transactions: verifiedLineTransactions, ledger: verifiedLineLedger,
        expected: { action: 'create', phase: 'preview' } },
      { name: 'verified-line-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: verifiedLinePaymentCandidate, lease: true, accounts: verifiedLineAccounts, payees: verifiedLinePayees,
        transactions: verifiedLineTransactions, ledger: verifiedLineLedger,
        expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'verified-line-shape-reject', args: [['plan']], candidate: {
        ...verifiedLinePaymentCandidate,
        distinctVerifiedLinePayment: { ...verifiedLinePaymentCandidate.distinctVerifiedLinePayment, priorSource: verifiedLinePaymentCandidate.sourceId },
      }, accounts: verifiedLineAccounts, payees: verifiedLinePayees, transactions: verifiedLineTransactions, ledger: verifiedLineLedger,
        expected: { action: 'review', reason: 'Invalid verified line payment evidence', phase: 'reject' } },
      { name: 'verified-line-source-reject', args: [['plan']], candidate: {
        ...verifiedLinePaymentCandidate,
        distinctVerifiedLinePayment: { ...verifiedLinePaymentCandidate.distinctVerifiedLinePayment, priorSource: 'invalid-source' },
      }, accounts: verifiedLineAccounts, payees: verifiedLinePayees, transactions: verifiedLineTransactions, ledger: verifiedLineLedger,
        expected: { action: 'review', reason: 'Invalid verified line payment evidence', phase: 'reject' } },
      { name: 'verified-line-conflict-reject', args: [['plan']], candidate: {
        ...verifiedLinePaymentCandidate,
        distinctVerifiedLinePayment: { ...verifiedLinePaymentCandidate.distinctVerifiedLinePayment,
          priorOrigin: { ...verifiedLinePaymentCandidate.distinctVerifiedLinePayment.priorOrigin, amount: -1300 } },
      }, accounts: verifiedLineAccounts, payees: verifiedLinePayees, transactions: verifiedLineTransactions, ledger: verifiedLineLedger,
        expected: { action: 'review', reason: 'Conflicting verified line payment', phase: 'reject' } },
      { name: 'verified-line-date-reject', args: [['plan']], candidate: {
        ...verifiedLinePaymentCandidate, date: '2026-09-01',
      }, accounts: verifiedLineAccounts, payees: verifiedLinePayees, transactions: verifiedLineTransactions, ledger: verifiedLineLedger,
        expected: { action: 'review', reason: 'Conflicting verified line payment', phase: 'reject' } },
      { name: 'verified-line-unverified-ledger-reject', args: [['plan']], candidate: verifiedLinePaymentCandidate,
        accounts: verifiedLineAccounts, payees: verifiedLinePayees, transactions: verifiedLineTransactions,
        ledger: { cashflows: { [verifiedLinePriorSource]: { ...verifiedLineLedger.cashflows[verifiedLinePriorSource], status: 'review' } } },
        expected: { action: 'review', reason: 'Unverified prior line payment', phase: 'reject' } },
      { name: 'gmail-preview', args: [['plan']], candidate: gmailCandidate, transactions: [gmailPrior],
        payees: [{ id: 'gmail-prior-payee', name: 'Prior Merchant' }], ledger: { records: { 'abcdef0123456789': gmailRecord } },
        expected: { action: 'create', phase: 'preview' } },
      { name: 'gmail-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: gmailCandidate, lease: true, transactions: [gmailPrior], payees: [{ id: 'gmail-prior-payee', name: 'Prior Merchant' }],
        ledger: { records: { 'abcdef0123456789': gmailRecord } }, expected: { action: 'create', phase: 'retry', auditStatus: 'review' } },
      { name: 'gmail-source-conflict', args: [['plan']], candidate: { ...gmailCandidate, sourceIds: ['abcdef0123456789'] },
        transactions: [gmailPrior], payees: [{ id: 'gmail-prior-payee', name: 'Prior Merchant' }],
        ledger: { records: { 'abcdef0123456789': gmailRecord } },
        expected: { action: 'review', reason: 'Gmail prior source conflict', phase: 'reject' } },
      { name: 'rows-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: rowsCandidate, lease: true, transactions: [rowsPrior], payees: [{ id: 'rows-payee', name: 'Rows Merchant' }],
        expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'rows-stale', args: [['plan']], candidate: rowsCandidate,
        transactions: [{ ...rowsPrior, date: '2026-09-03' }], payees: [{ id: 'rows-payee', name: 'Rows Merchant' }],
        expected: { action: 'review', reason: 'Conflicting distinct statement row', phase: 'reject' } },
      { name: 'expense-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: expenseCandidate, lease: true, transactions: [expensePrior],
        payees: [{ id: 'expense-prior-payee', name: 'Prior Merchant' }], expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'expense-stale', args: [['plan']], candidate: expenseCandidate,
        transactions: [{ ...expensePrior, id: 'replaced-prior', notes: 'stale evidence' }],
        payees: [{ id: 'expense-prior-payee', name: 'Prior Merchant' }],
        expected: { action: 'review', reason: 'Conflicting distinct statement expense', phase: 'reject' } },
      { name: 'expense-source-conflict', args: [['plan']],
        candidate: { ...expenseCandidate, sourceIds: ['abcdef0123456789'] }, transactions: [expensePrior],
        payees: [{ id: 'expense-prior-payee', name: 'Prior Merchant' }],
        expected: { action: 'review', reason: 'Invalid distinct statement expense evidence', phase: 'reject' } },
      { name: 'commit-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']], candidate, lease: true },
      { name: 'rejection', args: [['plan']], candidate: { ...candidate, amount: 1200 } },
      { name: 'candidate-precedence', args: [['plan']], candidate: { ...candidate, type: '', unexpected: true } },
      { name: 'source-identity', args: [['plan']], candidate: { ...candidate, sourceIds: ['abc', 'abc'] } },
      { name: 'reserved-source', args: [['plan']], candidate, state: { marketplaceSaleTransfers: { sale: { status: 'pending', candidate: { settlementSource: candidate.sourceId } } } } },
      { name: 'unavailable-account', args: [['plan']], candidate: { ...candidate, account: 'closed-account' } },
      { name: 'normalized-payee', args: [['plan']], candidate, payees: [{ id: 'normalized', name: 'ＯＦＦＬＩＮＥ　ＭＥＲＣＨＡＮＴ' }] },
      { name: 'backup-order-drift', args: [['apply', '--run-id', 'lease', '--commit']], candidate, lease: true, mode: 'backup-drift' },
      { name: 'readback-drift', args: [['apply', '--run-id', 'lease', '--commit']], candidate, lease: true, mode: 'readback-drift' },
    ];
    for (const scenario of cases) {
      const before = await runScenario(roots.baseline, join(scratch, 'baseline', scenario.name), scenario);
      const after = await runScenario(roots.candidate, join(scratch, 'candidate', scenario.name), scenario);
      assert.deepEqual(after.results.map(result => normalize(result, after.dailyRoot)),
        before.results.map(result => normalize(result, before.dailyRoot)), `${scenario.name}: CLI status/stdout/stderr`);
      assert.deepEqual(normalize(after.state, after.dailyRoot), normalize(before.state, before.dailyRoot), `${scenario.name}: audit state`);
      assert.deepEqual(normalize(after.budget, after.dailyRoot), normalize(before.budget, before.dailyRoot), `${scenario.name}: budget state`);
      assert.deepEqual(normalize(after.events, after.dailyRoot), normalize(before.events, before.dailyRoot), `${scenario.name}: API writes and ordering`);
      assert.deepEqual(normalize(after.backups, after.dailyRoot), normalize(before.backups, before.dailyRoot), `${scenario.name}: backup artifacts`);
      assert.equal(after.clientDirectories, before.clientDirectories, `${scenario.name}: temporary client cleanup`);
      if (scenario.expected) {
        const expected = scenario.expected;
        assert(after.results.every(result => result.status === 0), `${scenario.name}: public exit status ${JSON.stringify(after.results)}`);
        assert(after.results.every(result => result.stderr === ''), `${scenario.name}: exact empty stderr`);
        const actions = after.results.map(result => JSON.parse(result.stdout).action);
        if (expected.phase === 'retry') assert.deepEqual(actions, ['create', 'existing'], `${scenario.name}: public actions`);
        else assert(actions.every(action => action === expected.action), `${scenario.name}: public action`);
        if (expected.reason) assert.equal(JSON.parse(after.results[0].stdout).reason, expected.reason);
        assert.equal(after.clientDirectories, 0, `${scenario.name}: client cleanup`);
        if (expected.phase === 'preview' || expected.phase === 'reject') {
          assert(after.events.every(event => event === 'shutdown'), `${scenario.name}: no API writes or backup`);
          assert.deepEqual(after.budget.transactions, scenario.transactions ?? [], `${scenario.name}: financial state unchanged`);
          assert.deepEqual(after.budget.payees, scenario.payees ?? [], `${scenario.name}: payees unchanged`);
          if (scenario.ledger?.cashflows) assert.deepEqual(after.state.cashflows, scenario.ledger.cashflows, `${scenario.name}: prior audit unchanged`);
          else assert.equal(after.state.cashflows, undefined, `${scenario.name}: no audit mutation`);
          assert.deepEqual(after.backups, {}, `${scenario.name}: no backup artifact`);
        } else {
          assert.deepEqual(after.results.map(result => JSON.parse(result.stdout).action), ['create', 'existing']);
          assert.equal(after.events.filter(event => event === 'transaction').length, 1, `${scenario.name}: one posting`);
          assert.equal(after.events.filter(event => event === 'backup').length, 1, `${scenario.name}: one backup`);
          assert.equal(after.budget.transactions.length, (scenario.transactions ?? []).length + (scenario.candidate.type === 'transfer' ? 2 : 1), `${scenario.name}: financial write count`);
          assert.equal(after.state.cashflows[scenario.candidate.sourceId].status, expected.auditStatus, `${scenario.name}: audit status`);
          assert(Object.keys(after.backups).length > 0, `${scenario.name}: backup retained`);
          if (scenario.candidate.type === 'transfer') {
            const origin = after.budget.transactions.find(transaction => transaction.imported_id === scenario.candidate.sourceId);
            const counterpart = after.budget.transactions.find(transaction => transaction.transfer_id === origin?.id);
            assert(origin && counterpart, `${scenario.name}: linked transfer legs`);
            assert.equal(origin.transfer_id, counterpart.id, `${scenario.name}: origin linked to counterpart`);
            assert.equal(counterpart.transfer_id, origin.id, `${scenario.name}: counterpart linked to origin`);
            assert.equal(counterpart.account, scenario.candidate.destination, `${scenario.name}: destination account`);
            assert.equal(after.budget.balances.origin, -1200, `${scenario.name}: origin balance`);
            assert.equal(after.budget.balances.destination, 1200, `${scenario.name}: destination balance`);
            assert.deepEqual(after.budget.transactions.filter(transaction => transaction.id?.startsWith('same-origin-')),
              scenario.transactions, `${scenario.name}: historical pair unchanged`);
            const priorSource = scenario.candidate.distinctSameOriginTransfer?.priorSource;
            if (priorSource) assert.deepEqual(after.state.cashflows[priorSource], scenario.ledger.cashflows[priorSource], `${scenario.name}: prior audit unchanged`);
          }
          if (scenario.candidate.payeeName === 'Gmail Merchant' || scenario.candidate.payeeName === 'Expense Merchant') {
            assert.equal(after.events.filter(event => event === 'payee').length, 1, `${scenario.name}: payee created once`);
          }
        }
      }
      if (scenario.name === 'preview') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'create');
        assert.deepEqual(after.events, ['shutdown']);
      } else if (scenario.name === 'commit-retry') {
        assert.deepEqual(after.results.map(result => result.status), [0, 0]);
        assert.deepEqual(after.results.map(result => JSON.parse(result.stdout).action), ['create', 'existing']);
        assert.equal(after.budget.transactions.length, 1);
        assert.equal(after.state.cashflows[candidate.sourceId].status, 'registered');
        assert(after.events.indexOf('backup') < after.events.indexOf('payee'));
        assert(after.events.indexOf('payee') < after.events.indexOf('transaction'));
      } else if (scenario.name === 'rejection') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(after.budget.transactions.length, 0);
        assert.equal(after.state.cashflows, undefined);
      } else if (scenario.name === 'candidate-precedence') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(JSON.parse(after.results[0].stdout).reason, 'Mixed or unknown fields');
        assert.equal(after.budget.transactions.length, 0);
        assert.equal(after.state.cashflows, undefined);
      } else if (scenario.name === 'source-identity') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(JSON.parse(after.results[0].stdout).reason, 'Invalid identity or source');
        assert.equal(after.budget.transactions.length, 0);
        assert.equal(after.state.cashflows, undefined);
      } else if (scenario.name === 'reserved-source') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(JSON.parse(after.results[0].stdout).reason, 'Source reserved by marketplace sale transfer');
        assert.equal(after.budget.transactions.length, 0);
        assert(after.state.marketplaceSaleTransfers.sale);
      } else if (scenario.name === 'unavailable-account') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(JSON.parse(after.results[0].stdout).reason, 'Origin account unavailable');
        assert.equal(after.budget.transactions.length, 0);
      } else if (scenario.name === 'normalized-payee') {
        assert.equal(after.results[0].status, 0);
        assert.equal(JSON.parse(after.results[0].stdout).action, 'review');
        assert.equal(JSON.parse(after.results[0].stdout).reason, 'Ambiguous payee name');
        assert.equal(after.budget.transactions.length, 0);
      } else if (scenario.name === 'backup-order-drift') {
        assert.equal(after.results[0].status, 1);
        assert.match(after.results[0].stderr, /Budget changed before cashflow/);
        assert(after.events.includes('backup'));
        assert(!after.events.includes('payee') && !after.events.includes('transaction'));
        assert.equal(after.state.cashflows, undefined);
      } else if (scenario.name === 'readback-drift') {
        assert.equal(after.results[0].status, 1);
        assert.match(after.results[0].stderr, /Unrelated categories changed/);
        assert(after.events.includes('transaction'));
        assert.equal(after.state.cashflows, undefined);
      }
    }
  });
}

async function prepareTree(sourceRoot, destination) {
  await mkdir(destination, { recursive: true });
  await cp(join(sourceRoot, 'scripts'), join(destination, 'scripts'), {
    recursive: true,
    filter: path => !path.split('/').includes('node_modules'),
  });
  const operationsPath = join(destination, 'scripts', 'actual-daily-operations.mjs');
  const originalOperations = await readFile(operationsPath, 'utf8');
  let operations = originalOperations.replace('const api=await import(apiPath);', 'const api=await import(process.env.ACTUAL_OFFLINE_API_PATH);');
  operations = operations.replace(
    "const token=execFileSync('/usr/bin/security',['find-generic-password','-a','actual-server','-s','actual-budget-session-token','-w'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();",
    "const token='synthetic-offline-token';",
  );
  assert(operations.includes('const api=await import(process.env.ACTUAL_OFFLINE_API_PATH);'), 'offline API stub missing');
  assert(operations.includes("const token='synthetic-offline-token';") && !operations.includes("execFileSync('/usr/bin/security'"), 'offline credential lookup stub missing');
  assert.notEqual(operations, originalOperations, 'offline CLI stubs must alter the isolated copy');
  await writeFile(operationsPath, operations);
  const apiPath = join(destination, 'scripts', 'offline-cashflow-api.mjs');
  await writeFile(apiPath, offlineApiSource);
  return { entry: join(destination, 'scripts', 'actual-runtime', 'actual-daily.ts'), apiPath };
}

async function runScenario(tree, root, scenario) {
  const dailyRoot = join(root, 'daily');
  await mkdir(dailyRoot, { recursive: true });
  const state = {
    ...scenario.state,
    ...(scenario.ledger ?? {}),
    ...(scenario.lease ? { activeRun: { id: 'lease' } } : {}),
  };
  const budget = {
    accounts: scenario.accounts ?? [{ id: 'account', closed: false, offbudget: false }],
    categories: [{ id: 'expense', is_income: false, hidden: false }], payees: scenario.payees ?? [],
    transactions: scenario.transactions ?? [], rules: [], schedules: [],
    balances: Object.fromEntries((scenario.accounts ?? [{ id: 'account' }]).map(account => [account.id, scenario.balances ?? 0])),
  };
  const statePath = join(dailyRoot, 'state.json'), budgetPath = join(root, 'budget.json'), eventsPath = join(root, 'events.json');
  const candidatePath = join(root, 'candidate.json');
  await Promise.all([
    writeFile(statePath, JSON.stringify(state)), writeFile(budgetPath, JSON.stringify(budget)),
    writeFile(eventsPath, '[]'), writeFile(candidatePath, JSON.stringify(scenario.candidate)),
  ]);
  const results = [];
  for (const args of scenario.args) {
    const result = spawnSync(process.execPath, [tree.entry, ...args, '--file', candidatePath], {
      encoding: 'utf8', env: {
        ...process.env, ACTUAL_DAILY_DIR: dailyRoot, ACTUAL_OFFLINE_BUDGET: budgetPath,
        ACTUAL_OFFLINE_EVENTS: eventsPath, ACTUAL_OFFLINE_MODE: scenario.mode ?? '', ACTUAL_OFFLINE_API_PATH: tree.apiPath,
      },
    });
    results.push({ status: result.status, stdout: result.stdout, stderr: result.stderr });
  }
  const backups = await readTree(join(dailyRoot, 'backups'));
  const clientDirectories = (await readdir(dailyRoot)).filter(name => name.startsWith('client-')).length;
  return {
    results, dailyRoot, clientDirectories, state: JSON.parse(await readFile(statePath, 'utf8')),
    budget: JSON.parse(await readFile(budgetPath, 'utf8')), events: JSON.parse(await readFile(eventsPath, 'utf8')), backups,
  };
}

async function readTree(root) {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const result = {};
    for (const entry of entries) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) Object.assign(result, await readTree(path));
      else result[relative(root, path)] = await readFile(path, 'utf8');
    }
    return result;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

function normalize(value, dailyRoot) {
  if (Array.isArray(value)) return value.map(item => normalize(item, dailyRoot));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item, dailyRoot)]));
  if (typeof value !== 'string') return value;
  return value.replaceAll(dailyRoot, '<daily>').replace(/\/backups\/\d+-CLP/gu, '/backups/<backup>')
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/gu, '<timestamp>');
}

const offlineApiSource = `
import { readFile, writeFile } from 'node:fs/promises';
const load = async () => JSON.parse(await readFile(process.env.ACTUAL_OFFLINE_BUDGET, 'utf8'));
const save = async value => writeFile(process.env.ACTUAL_OFFLINE_BUDGET, JSON.stringify(value));
const event = async name => { const path=process.env.ACTUAL_OFFLINE_EVENTS; const list=JSON.parse(await readFile(path,'utf8')); list.push(name); await writeFile(path,JSON.stringify(list)); };
export async function init() { return {}; }
export async function downloadBudget() {}
export async function shutdown() { await event('shutdown'); }
export async function sync() { await event('sync'); }
export async function getAccounts() { return (await load()).accounts; }
export async function getTransactions(account, start, end) { const b=await load(); return b.transactions.filter(t=>t.account===account&&t.date>=start&&t.date<=end); }
export async function getAccountBalance(account) { return (await load()).balances[account]; }
export async function getCategories() { return (await load()).categories; }
export async function getPayees() { return (await load()).payees; }
export async function getRules() { return (await load()).rules; }
export async function getSchedules() { return (await load()).schedules; }
export async function exportBudget() {
 await event('backup'); const b=await load();
 if(process.env.ACTUAL_OFFLINE_MODE==='backup-drift'){b.categories.push({id:'adverse'});await save(b);}
 return Buffer.from('synthetic offline budget');
}
export async function createPayee({name}) { await event('payee'); const b=await load(); b.payees.push({id:'created-payee',name}); await save(b); return 'created-payee'; }
export async function addTransactions(account, rows, options) {
 await event('transaction'); const b=await load(); for(const row of rows){
  const id='created-transaction',transferPayee=b.payees.find(payee=>payee.id===row.payee),destination=options?.runTransfers?transferPayee?.transfer_acct:null;
  if(destination){const counterpartId='created-counterpart',counterpartPayee=b.payees.find(payee=>payee.transfer_acct===account);b.transactions.push({id,account,...row,transfer_id:counterpartId},{id:counterpartId,account:destination,date:row.date,amount:-row.amount,payee:counterpartPayee?.id,category:null,transfer_id:id});b.balances[account]+=row.amount;b.balances[destination]-=row.amount;}
  else{b.transactions.push({id,account,...row});b.balances[account]+=row.amount;}
 }
 if(process.env.ACTUAL_OFFLINE_MODE==='readback-drift'){b.categories.push({id:'adverse'});}
 await save(b);
}
`;
