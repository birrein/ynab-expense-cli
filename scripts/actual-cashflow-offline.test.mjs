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
    const annotatedLegacyFixture = () => {
      const prior = {
        id: 'annotated-prior', account: 'account', date: '2026-08-29', amount: candidate.amount,
        payee: null, category: 'expense', notes: 'Prior purchase on trip', imported_id: null,
      };
      const evidence = {
        statementFileId: 'statement123', existingStatementDate: prior.date,
        existingStatementDescriptor: 'Old Merchant', newStatementDescriptor: 'Offline merchant',
        existingTransaction: structuredClone(prior), evidence: 'Separate rows confirmed against the annotated entry.',
      };
      return {
        candidate: {
          ...candidate, sourceId: 'bank:offline-annotated-legacy', category: null,
          categoryReason: 'Items unknown', payeeName: 'Offline merchant',
          distinctAnnotatedLegacyRows: evidence,
        }, transactions: [prior], payees: [{ id: 'annotated-payee', name: 'Offline merchant' }],
      };
    };
    const annotatedLegacy = annotatedLegacyFixture();
    const legacyStatementFixture = () => {
      const prior = {
        id: 'legacy-statement-prior', account: 'account', date: '2026-08-29', amount: candidate.amount,
        payee: 'legacy-statement-payee', category: 'expense', notes: 'Prior receipt reviewed\nPrior purchase',
        imported_id: null, transfer_id: null, is_parent: false, is_child: false,
      };
      return {
        candidate: {
          ...candidate, sourceId: 'bank:offline-legacy-statement', payeeName: 'Offline Merchant',
          distinctLegacyStatementExpense: {
            statementFileId: 'statement123', existingReceiptId: 'abcdef0123456789',
            newStatementDescriptor: 'Offline Merchant purchase', existingStatementDescriptor: 'Prior Merchant',
            existingTransaction: structuredClone(prior), evidence: 'The statement and prior receipt identify separate purchases.',
          },
        }, transactions: [prior], payees: [
          { id: 'legacy-statement-payee', name: 'Prior Merchant' },
          { id: 'offline-merchant', name: 'Offline Merchant' },
        ],
      };
    };
    const legacyStatement = legacyStatementFixture();
    const legacyStatementUncategorized = legacyStatementFixture();
    legacyStatementUncategorized.candidate.category = null;
    legacyStatementUncategorized.candidate.categoryReason = 'Items unknown';
    const legacyStatementInvalid = legacyStatementFixture();
    legacyStatementInvalid.candidate.distinctLegacyStatementExpense.existingReceiptId = 'bad';
    const legacyStatementConflict = legacyStatementFixture();
    legacyStatementConflict.transactions[0].amount++;
    const annotatedLegacyInvalid = annotatedLegacyFixture();
    annotatedLegacyInvalid.candidate.distinctAnnotatedLegacyRows.statementFileId = 'missing';
    const annotatedLegacyConflict = annotatedLegacyFixture();
    annotatedLegacyConflict.transactions[0].notes = 'Changed legacy notes';
    const identicalRowsFixture = ({ otherMerchant = false, category = null, sourceIds = [] } = {}) => {
      const priorSource = 'bank:offline-identical:row1of2';
      const prior = {
        id: 'identical-prior', account: 'account', date: candidate.date, amount: candidate.amount,
        payee: 'identical-payee', category, imported_id: priorSource,
        notes: `Prior purchase\nhttps://drive.google.com/file/d/statement123/view\nsource=${priorSource}`,
      };
      const transactions = [prior];
      const payees = [{ id: 'identical-payee', name: 'Identical Merchant' }];
      const ledger = { cashflows: { [priorSource]: {
        type: 'expense', id: prior.id, currency: 'CLP', account: 'account', date: prior.date,
        amount: prior.amount, category, status: 'review', driveFileIds: ['statement123'], sourceIds: [],
        verifiedAt: '2026-09-03T00:00:00Z',
      } } };
      const distinctIdenticalStatementRows = {
        statementFileId: 'statement123', priorTransaction: structuredClone(prior), rowCount: 2,
        priorOrdinal: 1, newOrdinal: 2, evidence: 'Two identical rows corroborated by the statement.',
        accounting: { previousBill: 10000, payments: 2000, operations: 5000, financeCharges: 100, currentBill: 13100 },
      };
      if (otherMerchant) {
        const otherSource = 'bank:offline-other-merchant';
        const other = {
          id: 'other-merchant-prior', account: 'account', date: candidate.date, amount: candidate.amount,
          payee: 'other-payee', category, imported_id: otherSource,
          notes: `Prior transit\nhttps://drive.google.com/file/d/statement123/view\nsource=${otherSource}`,
        };
        transactions.push(other);
        payees.push({ id: 'other-payee', name: 'Other Merchant' });
        ledger.cashflows[otherSource] = {
          type: 'expense', id: other.id, currency: 'CLP', account: 'account', date: other.date,
          amount: other.amount, category, status: 'registered', driveFileIds: ['statement123'], sourceIds: [],
          verifiedAt: '2026-09-03T00:00:00Z',
        };
        distinctIdenticalStatementRows.otherMerchant = {
          priorTransaction: structuredClone(other), priorMerchant: 'Other Merchant',
          evidence: 'The statement identifies a separate merchant row.',
        };
      }
      return {
        candidate: {
          ...candidate, sourceId: 'bank:offline-identical:row2of2', sourceIds, category,
          ...(category == null ? { categoryReason: 'Items unknown' } : { categoryReason: undefined }),
          payeeName: 'Identical Merchant', distinctIdenticalStatementRows,
        }, transactions, payees, ledger,
      };
    };
    const identicalCategorized = identicalRowsFixture({ category: 'expense' });
    const identicalUncategorized = identicalRowsFixture();
    const identicalOtherMerchant = identicalRowsFixture({ otherMerchant: true, category: 'expense' });
    const identicalStaleLedger = identicalRowsFixture();
    identicalStaleLedger.ledger.cashflows['bank:offline-identical:row1of2'].status = 'pending';
    const identicalAccountingConflict = identicalRowsFixture();
    identicalAccountingConflict.candidate.distinctIdenticalStatementRows.accounting.currentBill += 1001;
    const identicalOtherSourceOverlap = identicalRowsFixture({ otherMerchant: true, category: 'expense', sourceIds: ['abcdef0123456789'] });
    identicalOtherSourceOverlap.ledger.cashflows['bank:offline-other-merchant'].sourceIds = ['abcdef0123456789'];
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
    const distinctTransferCandidate = (variant) => ({
      ...sameOriginCandidate, sourceId: `bank:offline-distinct-${variant}`, sourceIds: ['abc123'],
      driveFileIds: ['statement123', 'recipient123'], destination: 'destination', date: '2026-09-03',
      ...(variant === 'statement' ? { sourceIds: [], distinctStatementTransfer: {
        existingOriginId: 'same-origin-distinct-prior-origin', existingDestinationId: 'same-origin-distinct-prior-leg',
        existingSourceId: 'def123', existingStatementDate: '2026-09-01', statementFileId: 'statement123',
        evidence: 'Statement confirms separate historical transfer rows.',
      } } : { distinctTransfer: {
        existingOriginId: 'same-origin-distinct-prior-origin', existingDestinationId: 'same-origin-distinct-prior-leg',
        existingSourceIds: ['def123'], statementFileId: 'statement123',
        evidence: 'Source records confirm separate historical transfer rows.',
      } }),
    });
    const distinctTransferPair = (date, sourceId) => [
      { id: 'same-origin-distinct-prior-origin', account: 'other', date, amount: -1200, payee: 'to-destination',
        category: null, transfer_id: 'same-origin-distinct-prior-leg', notes: `Prior transfer source=${sourceId}` },
      { id: 'same-origin-distinct-prior-leg', account: 'destination', date, amount: 1200, payee: 'to-other',
        category: null, transfer_id: 'same-origin-distinct-prior-origin', notes: `Prior transfer source=${sourceId}` },
    ];
    const distinctStatementCandidate = distinctTransferCandidate('statement');
    const distinctTransferPlainCandidate = distinctTransferCandidate('plain');
    const distinctStatementTransactions = distinctTransferPair('2026-09-02', 'def123');
    const distinctTransferTransactions = distinctTransferPair('2026-09-03', 'unused');
    const distinctTransferAccounts = sameOriginAccounts;
    const distinctTransferPayees = sameOriginPayees;
    delete distinctStatementCandidate.distinctSameOriginTransfer;
    delete distinctTransferPlainCandidate.distinctSameOriginTransfer;
    const distinctStatementInvalid = structuredClone(distinctStatementCandidate);
    distinctStatementInvalid.distinctStatementTransfer.evidence = '';
    const distinctStatementConflict = distinctTransferPair('2026-09-02', 'def123');
    distinctStatementConflict[0].amount++;
    const distinctTransferInvalid = structuredClone(distinctTransferPlainCandidate);
    distinctTransferInvalid.distinctTransfer.existingSourceIds = ['def123', 'def123'];
    const distinctTransferConflict = distinctTransferPair('2026-09-03', 'unused');
    distinctTransferConflict[0].amount++;
    const sameDayFixture = ({ priorCategory = 'expense', priorStatus = 'registered', candidateCategory = 'expense' } = {}) => {
      const priorSource = 'bank:offline-same-day-prior';
      const prior = {
        id: 'same-day-prior', account: 'account', date: candidate.date, amount: candidate.amount,
        payee: 'same-day-prior-payee', category: priorCategory, imported_id: priorSource,
        notes: `Prior purchase\nhttps://drive.google.com/file/d/statement123/view\nsource=${priorSource}`,
      };
      return {
        candidate: {
          ...candidate, sourceId: 'bank:offline-same-day-row2', category: candidateCategory,
          ...(candidateCategory == null ? { categoryReason: 'Items unknown' } : { categoryReason: undefined }),
          payeeName: 'New Merchant',
          distinctSameDayStatementExpense: {
            statementFileId: 'statement123', priorMerchant: 'Prior Merchant', newMerchant: 'New Merchant',
            priorTransaction: structuredClone(prior), evidence: 'Full statement identifies two distinct merchant rows.',
          },
        },
        transactions: [prior], payees: [{ id: 'same-day-prior-payee', name: 'Prior Merchant' }],
        ledger: { cashflows: { [priorSource]: {
          type: 'expense', id: prior.id, currency: 'CLP', account: prior.account, date: prior.date,
          amount: prior.amount, category: priorCategory, status: priorStatus, driveFileIds: ['statement123'],
          sourceIds: [], verifiedAt: '2026-09-03T00:00:00Z',
        } } },
      };
    };
    const verifiedStatementFixture = () => {
      const prior = (id, date, payee, descriptor) => ({
        id, account: 'account', date, amount: candidate.amount, payee, category: 'expense',
        imported_id: `bank:${id}`,
        notes: `Prior purchase\nhttps://drive.google.com/file/d/statement123/view\nsource=bank:${id}`,
        transfer_id: null, is_parent: false, is_child: false,
      });
      const first = prior('verified-prior-one', '2026-08-29', 'verified-one', 'Prior merchant one');
      const second = prior('verified-prior-two', '2026-08-30', 'verified-two', 'Prior merchant two');
      const ledger = { cashflows: Object.fromEntries([first, second].map(transaction => [transaction.imported_id, {
        type: 'expense', id: transaction.id, currency: candidate.currency, account: transaction.account,
        date: transaction.date, amount: transaction.amount, category: transaction.category,
        status: 'registered', driveFileIds: ['statement123'], sourceIds: [], verifiedAt: '2026-09-03T00:00:00Z',
      }])) };
      return {
        candidate: {
          ...candidate, sourceId: 'bank:offline-verified-statement', category: null, categoryReason: 'Items unknown',
          distinctVerifiedStatementMatches: {
            statementFileId: 'statement123', newStatementDescriptor: candidate.payeeName,
            evidence: 'Complete statement identifies three distinct merchant rows.',
            matches: [
              { statementDescriptor: 'Prior merchant one', transaction: structuredClone(first) },
              { statementDescriptor: 'Prior merchant two', transaction: structuredClone(second) },
            ],
          },
        }, transactions: [first, second],
        payees: [
          { id: 'verified-one', name: 'Prior merchant one' },
          { id: 'verified-two', name: 'Prior merchant two' },
        ], ledger,
      };
    };
    const verifiedStatement = verifiedStatementFixture();
    const verifiedStatementCategorized = verifiedStatementFixture();
    verifiedStatementCategorized.candidate.category = 'expense';
    delete verifiedStatementCategorized.candidate.categoryReason;
    const verifiedStatementInvalid = verifiedStatementFixture();
    verifiedStatementInvalid.candidate.distinctVerifiedStatementMatches.evidence = '';
    const verifiedStatementInvalidRow = verifiedStatementFixture();
    verifiedStatementInvalidRow.candidate.distinctVerifiedStatementMatches.matches[0] = {
      transaction: {}, statementDescriptor: 4,
    };
    const verifiedStatementConflict = verifiedStatementFixture();
    verifiedStatementConflict.candidate.distinctVerifiedStatementMatches.matches[0].transaction.amount += 1;
    const verifiedStatementUnverified = verifiedStatementFixture();
    verifiedStatementUnverified.ledger.cashflows['bank:verified-prior-one'].status = 'pending';
    const sameDayRegistered = sameDayFixture();
    const sameDayReview = sameDayFixture({ priorCategory: null, priorStatus: 'review', candidateCategory: null });
    const sameDayInvalidEvidence = sameDayFixture();
    sameDayInvalidEvidence.candidate.distinctSameDayStatementExpense.evidence = '';
    const sameDayConflict = sameDayFixture();
    sameDayConflict.transactions[0] = { ...sameDayConflict.transactions[0], amount: candidate.amount - 1 };
    const sameDayUnverified = sameDayFixture();
    sameDayUnverified.ledger.cashflows['bank:offline-same-day-prior'].status = 'pending';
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
    const legacyLineFixture = (payment = false) => {
      const line = 'line', bank = 'bank', card = 'card';
      const prior = payment
        ? { id: 'same-origin-legacy-prior', account: bank, date: '2026-09-01', amount: -1200, payee: 'pcard', category: null, imported_id: 'financisto-csv-prior', transfer_id: 'same-origin-legacy-counterpart', is_parent: false, is_child: false, notes: 'Card payment' }
        : { id: 'same-origin-legacy-prior', account: bank, date: '2026-09-01', amount: 1200, payee: 'market', category: 'income', imported_id: 'financisto-csv-prior', transfer_id: null, is_parent: false, is_child: false, notes: 'Sale' };
      const counterpart = payment
        ? { id: 'same-origin-legacy-counterpart', account: card, date: prior.date, amount: 1200, payee: 'pbank', category: null, imported_id: 'financisto-csv-counterpart', transfer_id: prior.id, is_parent: false, is_child: false, notes: 'Card payment leg' }
        : null;
      const candidate = {
        cashflow: true, type: 'transfer', currency: 'CLP', account: payment ? bank : line,
        destination: payment ? line : bank, date: '2026-09-03', amount: -1200,
        sourceId: payment ? 'bank:offline-legacy-payment' : 'bank:offline-legacy-draw', sourceIds: [],
        driveFileIds: ['statement123'], evidence: 'Bank statement establishes line movement.',
        counterpartyEvidence: 'Same statement confirms own-account line.', notes: 'Credit line',
        distinctLegacyLineMatch: {
          statementFileId: 'statement123', priorStatementDate: '2026-09-02', priorReceiptId: '17edb38d6c47943d',
          priorStatementDescriptor: payment ? 'Card payment' : 'Third party deposit',
          newStatementDescriptor: payment ? 'Line payment' : 'Line draw',
          priorTransaction: structuredClone(prior), priorCounterpart: counterpart && structuredClone(counterpart),
          evidence: 'Statement and separate receipt identify different bank rows.',
        },
      };
      return {
        candidate,
        accounts: [
          { id: line, name: 'Línea de Crédito BCH', closed: false, offbudget: false },
          { id: bank, name: 'BCH Cta Cte', closed: false, offbudget: false },
          ...(payment ? [{ id: card, name: 'BCH Crédito', closed: false, offbudget: false }] : []),
        ],
        payees: [
          { id: 'pline', transfer_acct: line }, { id: 'pbank', transfer_acct: bank },
          ...(payment ? [{ id: 'pcard', transfer_acct: card }] : [{ id: 'market', name: 'Binance' }]),
        ],
        transactions: [prior, ...(counterpart ? [counterpart] : [])],
      };
    };
    const legacyDraw = legacyLineFixture();
    const legacyPayment = legacyLineFixture(true);
    const migratedLegacy = legacyLineFixture(true);
    const oldPrior = structuredClone(migratedLegacy.candidate.distinctLegacyLineMatch.priorTransaction);
    const oldCounterpart = structuredClone(migratedLegacy.candidate.distinctLegacyLineMatch.priorCounterpart);
    migratedLegacy.accounts.push({ id: 'newcard', name: 'Main card', closed: false, offbudget: false });
    migratedLegacy.payees.push({ id: 'pnewcard', transfer_acct: 'newcard' });
    const newPrior = { ...oldPrior, payee: 'pnewcard' };
    const newCounterpart = { ...oldCounterpart, account: 'newcard' };
    migratedLegacy.transactions = [newPrior, newCounterpart,
      { id: 'legacy-registered-origin', account: 'bank', date: migratedLegacy.candidate.date, amount: migratedLegacy.candidate.amount,
        payee: 'pline', category: null, transfer_id: 'legacy-registered-destination', imported_id: migratedLegacy.candidate.sourceId,
        notes: `Credit line\nhttps://drive.google.com/file/d/statement123/view\nsource=${migratedLegacy.candidate.sourceId}` },
      { id: 'legacy-registered-destination', account: 'line', date: migratedLegacy.candidate.date, amount: 1200,
        payee: 'pbank', category: null, transfer_id: 'legacy-registered-origin' },
    ];
    const migrationMapping = { sourceId: migratedLegacy.candidate.sourceId, oldPrior, oldCounterpart, newPrior, newCounterpart };
    const migratedLegacyLedger = {
      cashflows: { [migratedLegacy.candidate.sourceId]: {
        status: 'registered', verifiedAt: '2026-09-04T00:00:00Z', backup: '/synthetic/legacy-backup',
        id: 'legacy-registered-origin', counterpartId: 'legacy-registered-destination', type: 'transfer', currency: 'CLP',
        account: migratedLegacy.candidate.account, destination: migratedLegacy.candidate.destination, date: migratedLegacy.candidate.date,
        amount: migratedLegacy.candidate.amount, evidence: migratedLegacy.candidate.evidence,
        counterpartyEvidence: migratedLegacy.candidate.counterpartyEvidence, sourceIds: migratedLegacy.candidate.sourceIds,
        driveFileIds: migratedLegacy.candidate.driveFileIds,
        distinctLegacyLineMatch: structuredClone(migratedLegacy.candidate.distinctLegacyLineMatch),
      } },
      historicalAccountMigrations: { migration1: {
        status: 'complete', backup: '/synthetic/migration-backup', verifiedAt: '2026-09-04T00:00:00Z',
        sourceAccount: 'card', destinationAccount: 'newcard', legacyLineMappings: [migrationMapping],
      } },
    };
    const verifiedIncomePrior = {
      id: 'income-prior', account: 'account', date: '2026-08-30', amount: 200, payee: 'interest-payee',
      category: 'income', imported_id: 'bank:interest:11111111',
      notes: 'Interest\nhttps://drive.google.com/file/d/statement123/view\nsource=bank:interest:11111111',
    };
    const verifiedIncomeCandidate = {
      cashflow: true, type: 'income', currency: 'CLP', account: 'account', date: '2026-09-01', amount: 200,
      sourceId: 'bank:interest:22222222', sourceIds: [], driveFileIds: ['statement123'],
      evidence: 'Verified statement and independent bank row.', notes: 'Interest', category: 'income', payeeName: 'Interest',
      distinctVerifiedStatementIncome: {
        evidence: 'Two distinct statement rows independently verified.',
        matches: [{ transaction: structuredClone(verifiedIncomePrior), statementFileId: 'statement123' }],
      },
    };
    const verifiedIncomeLedger = { cashflows: { 'bank:interest:11111111': {
      type: 'income', id: verifiedIncomePrior.id, currency: 'CLP', account: 'account', date: verifiedIncomePrior.date,
      amount: 200, category: 'income', status: 'registered', driveFileIds: ['statement123'], sourceIds: [], verifiedAt: '2026-09-02T00:00:00Z',
    } } };
    const cases = [
      { name: 'verified-income-preview', args: [['plan']], candidate: verifiedIncomeCandidate,
        categories: [{ id: 'expense', is_income: false }, { id: 'income', is_income: true, hidden: false }],
        transactions: [verifiedIncomePrior], payees: [{ id: 'interest-payee', name: 'Interest' }], ledger: verifiedIncomeLedger,
        expected: { action: 'create', phase: 'preview' } },
      { name: 'verified-income-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: verifiedIncomeCandidate, lease: true,
        categories: [{ id: 'expense', is_income: false }, { id: 'income', is_income: true, hidden: false }],
        transactions: [verifiedIncomePrior], payees: [{ id: 'interest-payee', name: 'Interest' }], ledger: verifiedIncomeLedger,
        expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'verified-income-pending-intent-reject', args: [['plan']], candidate: verifiedIncomeCandidate,
        categories: [{ id: 'expense', is_income: false }, { id: 'income', is_income: true, hidden: false }],
        transactions: [verifiedIncomePrior], payees: [{ id: 'interest-payee', name: 'Interest' }],
        state: { distinctInterestIntents: { [verifiedIncomeCandidate.sourceId]: { status: 'pending', candidate: {} } } },
        ledger: verifiedIncomeLedger,
        expected: { action: 'review', reason: 'Pending interest intent requires investigation', phase: 'reject' } },
      { name: 'verified-income-record-source-owner-reject', args: [['plan']], candidate: verifiedIncomeCandidate,
        categories: [{ id: 'expense', is_income: false }, { id: 'income', is_income: true, hidden: false }],
        transactions: [verifiedIncomePrior], payees: [{ id: 'interest-payee', name: 'Interest' }],
        ledger: { ...verifiedIncomeLedger, records: { [verifiedIncomeCandidate.sourceId]: { transactionId: 'other' } } },
        expected: { action: 'review', reason: 'Income source claimed by record', phase: 'reject' } },
      { name: 'verified-statement-categorized-preview', args: [['plan']], candidate: verifiedStatementCategorized.candidate,
        transactions: verifiedStatementCategorized.transactions, payees: verifiedStatementCategorized.payees, ledger: verifiedStatementCategorized.ledger,
        expected: { action: 'create', phase: 'preview', label: null } },
      { name: 'verified-statement-preview', args: [['plan']], candidate: verifiedStatement.candidate,
        transactions: verifiedStatement.transactions, payees: verifiedStatement.payees, ledger: verifiedStatement.ledger,
        expected: { action: 'create', phase: 'preview', label: 'Actual/Review' } },
      { name: 'verified-statement-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: verifiedStatement.candidate, lease: true, transactions: verifiedStatement.transactions,
        payees: verifiedStatement.payees, ledger: verifiedStatement.ledger,
        expected: { action: 'create', phase: 'retry', auditStatus: 'review', label: 'Actual/Review' } },
      { name: 'verified-statement-invalid-evidence', args: [['plan']], candidate: verifiedStatementInvalid.candidate,
        transactions: verifiedStatementInvalid.transactions, payees: verifiedStatementInvalid.payees, ledger: verifiedStatementInvalid.ledger,
        expected: { action: 'review', reason: 'Invalid verified statement match evidence', phase: 'reject' } },
      { name: 'verified-statement-invalid-row', args: [['plan']], candidate: verifiedStatementInvalidRow.candidate,
        transactions: verifiedStatementInvalidRow.transactions, payees: verifiedStatementInvalidRow.payees, ledger: verifiedStatementInvalidRow.ledger,
        expected: { action: 'review', reason: 'Invalid verified statement row', phase: 'reject' } },
      { name: 'verified-statement-conflict', args: [['plan']], candidate: verifiedStatementConflict.candidate,
        transactions: verifiedStatementConflict.transactions, payees: verifiedStatementConflict.payees, ledger: verifiedStatementConflict.ledger,
        expected: { action: 'review', reason: 'Conflicting verified statement row', phase: 'reject' } },
      { name: 'verified-statement-unverified', args: [['plan']], candidate: verifiedStatementUnverified.candidate,
        transactions: verifiedStatementUnverified.transactions, payees: verifiedStatementUnverified.payees, ledger: verifiedStatementUnverified.ledger,
        expected: { action: 'review', reason: 'Unverified prior statement source', phase: 'reject' } },
      { name: 'legacy-draw-plan', args: [['plan']], candidate: legacyDraw.candidate, accounts: legacyDraw.accounts,
        payees: legacyDraw.payees, transactions: legacyDraw.transactions, expected: { action: 'create', phase: 'preview' } },
      { name: 'legacy-draw-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: legacyDraw.candidate, lease: true, accounts: legacyDraw.accounts, payees: legacyDraw.payees,
        transactions: legacyDraw.transactions, expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'legacy-payment-plan', args: [['plan']], candidate: legacyPayment.candidate, accounts: legacyPayment.accounts,
        payees: legacyPayment.payees, transactions: legacyPayment.transactions, expected: { action: 'create', phase: 'preview' } },
      { name: 'legacy-payment-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: legacyPayment.candidate, lease: true, accounts: legacyPayment.accounts, payees: legacyPayment.payees,
        transactions: legacyPayment.transactions, expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'legacy-migrated-audit-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: migratedLegacy.candidate, lease: true, accounts: migratedLegacy.accounts, payees: migratedLegacy.payees,
        transactions: migratedLegacy.transactions, ledger: migratedLegacyLedger, expected: { action: 'existing', phase: 'audit-retry' } },
      { name: 'legacy-line-invalid', args: [['plan']], candidate: {
        ...legacyDraw.candidate, distinctLegacyLineMatch: { ...legacyDraw.candidate.distinctLegacyLineMatch, priorReceiptId: 'bad' },
      }, accounts: legacyDraw.accounts, payees: legacyDraw.payees, transactions: legacyDraw.transactions,
        expected: { action: 'review', reason: 'Invalid legacy line evidence', phase: 'reject' } },
      { name: 'legacy-line-match-conflict', args: [['plan']], candidate: legacyDraw.candidate, accounts: legacyDraw.accounts,
        payees: legacyDraw.payees, transactions: [{ ...legacyDraw.transactions[0], amount: 1300 }],
        expected: { action: 'review', reason: 'Conflicting legacy line match', phase: 'reject' } },
      { name: 'legacy-line-deposit-conflict', args: [['plan']], candidate: {
        ...legacyDraw.candidate, distinctLegacyLineMatch: {
          ...legacyDraw.candidate.distinctLegacyLineMatch,
          priorTransaction: { ...legacyDraw.candidate.distinctLegacyLineMatch.priorTransaction, transfer_id: 'unexpected' },
        },
      }, accounts: legacyDraw.accounts, payees: legacyDraw.payees,
        transactions: [{ ...legacyDraw.transactions[0], transfer_id: 'unexpected' }],
        expected: { action: 'review', reason: 'Conflicting legacy deposit', phase: 'reject' } },
      { name: 'legacy-line-payment-conflict', args: [['plan']], candidate: {
        ...legacyPayment.candidate, distinctLegacyLineMatch: {
          ...legacyPayment.candidate.distinctLegacyLineMatch,
          priorCounterpart: { ...legacyPayment.candidate.distinctLegacyLineMatch.priorCounterpart, transfer_id: 'unexpected' },
        },
      }, accounts: legacyPayment.accounts, payees: legacyPayment.payees,
        transactions: [legacyPayment.transactions[0], { ...legacyPayment.transactions[1], transfer_id: 'unexpected' }],
        expected: { action: 'review', reason: 'Conflicting legacy card payment', phase: 'reject' } },
      { name: 'legacy-line-extra-match', args: [['plan']], candidate: legacyDraw.candidate, accounts: legacyDraw.accounts,
        payees: legacyDraw.payees, transactions: [...legacyDraw.transactions, { id: 'extra', account: 'bank', date: '2026-09-02', amount: 1200 }],
        expected: { action: 'review', reason: 'Legacy line evidence does not cover all matches', phase: 'reject' } },
      { name: 'distinct-statement-transfer-preview', args: [['plan']], candidate: distinctStatementCandidate,
        accounts: distinctTransferAccounts, payees: distinctTransferPayees, transactions: distinctStatementTransactions,
        expected: { action: 'create', phase: 'preview' } },
      { name: 'distinct-statement-transfer-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: distinctStatementCandidate, lease: true, accounts: distinctTransferAccounts, payees: distinctTransferPayees,
        transactions: distinctStatementTransactions, expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'distinct-statement-transfer-invalid-evidence', args: [['plan']], candidate: distinctStatementInvalid,
        accounts: distinctTransferAccounts, payees: distinctTransferPayees, transactions: distinctStatementTransactions,
        expected: { action: 'review', reason: 'Invalid distinct statement transfer evidence', phase: 'reject' } },
      { name: 'distinct-statement-transfer-conflicting-pair', args: [['plan']], candidate: distinctStatementCandidate,
        accounts: distinctTransferAccounts, payees: distinctTransferPayees, transactions: distinctStatementConflict,
        expected: { action: 'review', reason: 'Conflicting distinct statement transfer pair', phase: 'reject' } },
      { name: 'distinct-transfer-preview', args: [['plan']], candidate: distinctTransferPlainCandidate,
        accounts: distinctTransferAccounts, payees: distinctTransferPayees, transactions: distinctTransferTransactions,
        expected: { action: 'create', phase: 'preview' } },
      { name: 'distinct-transfer-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: distinctTransferPlainCandidate, lease: true, accounts: distinctTransferAccounts, payees: distinctTransferPayees,
        transactions: distinctTransferTransactions, expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'distinct-transfer-invalid-evidence', args: [['plan']], candidate: distinctTransferInvalid,
        accounts: distinctTransferAccounts, payees: distinctTransferPayees, transactions: distinctTransferTransactions,
        expected: { action: 'review', reason: 'Invalid distinct transfer evidence', phase: 'reject' } },
      { name: 'distinct-transfer-conflicting-pair', args: [['plan']], candidate: distinctTransferPlainCandidate,
        accounts: distinctTransferAccounts, payees: distinctTransferPayees, transactions: distinctTransferConflict,
        expected: { action: 'review', reason: 'Conflicting distinct transfer pair', phase: 'reject' } },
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
      { name: 'same-day-registered-preview', args: [['plan']], candidate: sameDayRegistered.candidate,
        transactions: sameDayRegistered.transactions, payees: sameDayRegistered.payees, ledger: sameDayRegistered.ledger,
        expected: { action: 'create', phase: 'preview' } },
      { name: 'same-day-review-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: sameDayReview.candidate, lease: true, transactions: sameDayReview.transactions,
        payees: sameDayReview.payees, ledger: sameDayReview.ledger,
        expected: { action: 'create', phase: 'retry', auditStatus: 'review', label: 'Actual/Review' } },
      { name: 'same-day-invalid-evidence-reject', args: [['plan']], candidate: sameDayInvalidEvidence.candidate,
        transactions: sameDayInvalidEvidence.transactions, payees: sameDayInvalidEvidence.payees, ledger: sameDayInvalidEvidence.ledger,
        expected: { action: 'review', reason: 'Invalid same-day statement evidence', phase: 'reject' } },
      { name: 'same-day-prior-conflict-reject', args: [['plan']], candidate: sameDayConflict.candidate,
        transactions: sameDayConflict.transactions, payees: sameDayConflict.payees, ledger: sameDayConflict.ledger,
        expected: { action: 'review', reason: 'Conflicting same-day statement expense', phase: 'reject' } },
      { name: 'same-day-unverified-source-reject', args: [['plan']], candidate: sameDayUnverified.candidate,
        transactions: sameDayUnverified.transactions, payees: sameDayUnverified.payees, ledger: sameDayUnverified.ledger,
        expected: { action: 'review', reason: 'Unverified same-day statement source', phase: 'reject' } },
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
      { name: 'legacy-statement-preview', args: [['plan']], candidate: legacyStatement.candidate,
        transactions: legacyStatement.transactions, payees: legacyStatement.payees,
        expected: { action: 'create', phase: 'preview' } },
      { name: 'legacy-statement-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: legacyStatement.candidate, lease: true, transactions: legacyStatement.transactions, payees: legacyStatement.payees,
        expected: { action: 'create', phase: 'retry', auditStatus: 'registered' } },
      { name: 'legacy-statement-uncategorized-review-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: legacyStatementUncategorized.candidate, lease: true, transactions: legacyStatementUncategorized.transactions,
        payees: legacyStatementUncategorized.payees,
        expected: { action: 'create', phase: 'retry', auditStatus: 'review' } },
      { name: 'legacy-statement-invalid-evidence-reject', args: [['plan']], candidate: legacyStatementInvalid.candidate,
        transactions: legacyStatementInvalid.transactions, payees: legacyStatementInvalid.payees,
        expected: { action: 'review', reason: 'Invalid legacy statement evidence', phase: 'reject' } },
      { name: 'legacy-statement-conflicting-expense-reject', args: [['plan']], candidate: legacyStatementConflict.candidate,
        transactions: legacyStatementConflict.transactions, payees: legacyStatementConflict.payees,
        expected: { action: 'review', reason: 'Conflicting legacy statement expense', phase: 'reject' } },
      { name: 'annotated-legacy-preview', args: [['plan']], candidate: annotatedLegacy.candidate,
        transactions: annotatedLegacy.transactions, payees: annotatedLegacy.payees,
        expected: { action: 'create', phase: 'preview', label: 'Actual/Review' } },
      { name: 'annotated-legacy-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: annotatedLegacy.candidate, lease: true, transactions: annotatedLegacy.transactions, payees: annotatedLegacy.payees,
        expected: { action: 'create', phase: 'retry', auditStatus: 'review', label: 'Actual/Review' } },
      { name: 'annotated-legacy-invalid-evidence-reject', args: [['plan']], candidate: annotatedLegacyInvalid.candidate,
        transactions: annotatedLegacyInvalid.transactions, payees: annotatedLegacyInvalid.payees,
        expected: { action: 'review', reason: 'Invalid annotated legacy statement evidence', phase: 'reject' } },
      { name: 'annotated-legacy-conflicting-expense-reject', args: [['plan']], candidate: annotatedLegacyConflict.candidate,
        transactions: annotatedLegacyConflict.transactions, payees: annotatedLegacyConflict.payees,
        expected: { action: 'review', reason: 'Conflicting annotated legacy statement expense', phase: 'reject' } },
      { name: 'identical-categorized-preview', args: [['plan']], candidate: identicalCategorized.candidate,
        transactions: identicalCategorized.transactions, payees: identicalCategorized.payees, ledger: identicalCategorized.ledger,
        expected: { action: 'create', phase: 'preview', label: null } },
      { name: 'identical-uncategorized-preview', args: [['plan']], candidate: identicalUncategorized.candidate,
        transactions: identicalUncategorized.transactions, payees: identicalUncategorized.payees, ledger: identicalUncategorized.ledger,
        expected: { action: 'create', phase: 'preview', label: 'Actual/Review' } },
      { name: 'identical-uncategorized-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: identicalUncategorized.candidate, lease: true, transactions: identicalUncategorized.transactions,
        payees: identicalUncategorized.payees, ledger: identicalUncategorized.ledger,
        expected: { action: 'create', phase: 'retry', auditStatus: 'review', label: 'Actual/Review' } },
      { name: 'identical-other-merchant-apply-retry', args: [['apply', '--run-id', 'lease', '--commit'], ['apply', '--run-id', 'lease', '--commit']],
        candidate: identicalOtherMerchant.candidate, lease: true, transactions: identicalOtherMerchant.transactions,
        payees: identicalOtherMerchant.payees, ledger: identicalOtherMerchant.ledger,
        expected: { action: 'create', phase: 'retry', auditStatus: 'registered', label: null } },
      { name: 'identical-malformed-other-merchant', args: [['plan']],
        candidate: { ...identicalCategorized.candidate, distinctIdenticalStatementRows: {
          ...identicalCategorized.candidate.distinctIdenticalStatementRows, otherMerchant: null,
        } }, transactions: identicalCategorized.transactions, payees: identicalCategorized.payees, ledger: identicalCategorized.ledger,
        expected: { action: 'review', reason: 'Invalid other merchant evidence', phase: 'reject' } },
      { name: 'identical-accounting-conflict', args: [['plan']], candidate: identicalAccountingConflict.candidate,
        transactions: identicalAccountingConflict.transactions, payees: identicalAccountingConflict.payees, ledger: identicalAccountingConflict.ledger,
        expected: { action: 'review', reason: 'Statement totals do not corroborate two rows', phase: 'reject' } },
      { name: 'identical-ledger-unverified', args: [['plan']], candidate: identicalStaleLedger.candidate,
        transactions: identicalStaleLedger.transactions, payees: identicalStaleLedger.payees, ledger: identicalStaleLedger.ledger,
        expected: { action: 'review', reason: 'Unverified identical statement row', phase: 'reject' } },
      { name: 'identical-other-source-overlap', args: [['plan']], candidate: identicalOtherSourceOverlap.candidate,
        transactions: identicalOtherSourceOverlap.transactions, payees: identicalOtherSourceOverlap.payees, ledger: identicalOtherSourceOverlap.ledger,
        expected: { action: 'review', reason: 'Unverified other merchant row', phase: 'reject' } },
      { name: 'identical-prior-conflict', args: [['plan']], candidate: identicalUncategorized.candidate,
        transactions: [{ ...identicalUncategorized.transactions[0], date: '2026-09-02' }],
        payees: identicalUncategorized.payees, ledger: identicalUncategorized.ledger,
        expected: { action: 'review', reason: 'Conflicting identical statement row', phase: 'reject' } },
      { name: 'identical-final-extra-match', args: [['plan']], candidate: identicalUncategorized.candidate,
        transactions: [...identicalUncategorized.transactions, { id: 'identical-extra', account: 'account', date: candidate.date, amount: candidate.amount }],
        payees: identicalUncategorized.payees, ledger: identicalUncategorized.ledger,
        expected: { action: 'review', reason: 'Identical statement rows do not cover all matches', phase: 'reject' } },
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
        if (Object.hasOwn(expected, 'label')) {
          const result = JSON.parse(after.results[0].stdout);
          if (expected.label === null) assert.equal(Object.hasOwn(result, 'label'), false, `${scenario.name}: no label`);
          else assert.equal(result.label, expected.label, `${scenario.name}: review label`);
        }
        assert.equal(after.clientDirectories, 0, `${scenario.name}: client cleanup`);
        if (expected.phase === 'audit-retry') {
          assert(after.events.every(event => event === 'shutdown'), `${scenario.name}: no API writes or backup`);
          assert.deepEqual(after.budget.transactions, scenario.transactions ?? [], `${scenario.name}: financial state unchanged`);
          assert.deepEqual(after.budget.payees, scenario.payees ?? [], `${scenario.name}: payees unchanged`);
          const audit = after.state.cashflows[scenario.candidate.sourceId];
          assert.equal(audit.status, 'registered', `${scenario.name}: registered audit status`);
          assert.equal(audit.id, 'legacy-registered-origin', `${scenario.name}: registered transaction binding`);
          assert.equal(audit.backup, '/synthetic/legacy-backup', `${scenario.name}: original backup retained`);
          assert.deepEqual(audit.distinctLegacyLineMatch, scenario.candidate.distinctLegacyLineMatch, `${scenario.name}: historical evidence retained`);
          assert.deepEqual(after.backups, {}, `${scenario.name}: no new backup artifact`);
        } else if (expected.phase === 'preview' || expected.phase === 'reject') {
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
            assert.equal(after.budget.balances[scenario.candidate.account], scenario.candidate.amount, `${scenario.name}: origin balance`);
            assert.equal(after.budget.balances[scenario.candidate.destination], -scenario.candidate.amount, `${scenario.name}: destination balance`);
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
  const operationsPath = join(destination, 'scripts', 'actual-runtime', 'daily-operations.ts');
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
    categories: scenario.categories ?? [{ id: 'expense', is_income: false, hidden: false }], payees: scenario.payees ?? [],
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
