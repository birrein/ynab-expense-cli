import test from 'node:test';
import assert from 'node:assert/strict';
import { finishRun } from './application/finish-run.ts';

const stateFixture = () => ({
  dailyThrough: '2026-10-09',
  backfillThrough: '2026-08-07',
  activeRun: {
    id: 'lease-id',
    startedAt: '2026-10-11T03:00:00.000Z',
    windows: {
      daily: { from: '2026-10-10', to: '2026-10-10' },
      backfill: { from: '2026-08-08', to: '2026-08-14' },
    },
  },
  records: { retained: true },
  runs: [],
});

test('finishRun advances only reviewed windows after complete search and consumes the lease', async () => {
  const events = [];
  const state = stateFixture();
  const report = { reviewed: ['backfill'], completeSearch: true, pending: [{ reason: 'category unknown' }] };
  let saved;

  const result = await finishRun({
    args: ['--run-id', 'lease-id', '--file', '/isolated/report.json'],
    stateStore: {
      read: async () => { events.push('read'); return state; },
      writeAtomically: async value => { events.push('write'); saved = structuredClone(value); },
    },
    lock: { runExclusive: async operation => { events.push('lock'); return operation(); } },
    reportReader: { read: async path => { events.push(`report:${path}`); return report; } },
    clock: { finishedAt: () => { events.push('clock'); return '2026-10-11T03:05:00.000Z'; } },
  });

  assert.deepEqual(events, ['lock', 'read', 'report:/isolated/report.json', 'clock', 'write']);
  assert.deepEqual(result, { saved: true });
  assert.equal(saved.backfillThrough, '2026-08-14');
  assert.equal(saved.dailyThrough, '2026-10-09');
  assert.equal(saved.activeRun, null);
  assert.deepEqual(saved.runs, [{
    ...stateFixture().activeRun,
    finishedAt: '2026-10-11T03:05:00.000Z',
    report,
  }]);
  assert.deepEqual(saved.records, { retained: true });
});

test('finishRun rejects incomplete search without writing or consuming the lease', async () => {
  const events = [];
  const state = stateFixture();

  await assert.rejects(finishRun({
    args: ['--run-id', 'lease-id', '--file', '/isolated/report.json'],
    stateStore: {
      read: async () => { events.push('read'); return state; },
      writeAtomically: async () => { events.push('write'); },
    },
    lock: { runExclusive: async operation => { events.push('lock'); return operation(); } },
    reportReader: { read: async () => ({ reviewed: ['backfill'], completeSearch: false }) },
    clock: { finishedAt: () => { events.push('clock'); return 'unused'; } },
  }), /Search pagination must be complete/);

  assert.deepEqual(events, ['lock', 'read']);
  assert.deepEqual(state.activeRun, stateFixture().activeRun);
});
