import test from 'node:test';
import assert from 'node:assert/strict';
import { beginRun } from './application/begin-run.ts';

test('beginRun acquires the lock before reading and atomically persists a dated lease', async () => {
  const events = [];
  const state = {
    dailyThrough: '2026-10-09',
    backfillThrough: '2026-08-07',
    dailyStart: '2026-10-10',
    activeRun: null,
    records: { retained: true },
    runs: [],
  };
  let saved;

  const result = await beginRun({
    stateStore: {
      read: async () => { events.push('read'); return state; },
      writeAtomically: async value => { events.push('write'); saved = value; },
    },
    lock: { runExclusive: async operation => { events.push('lock'); return operation(); } },
    clock: {
      startedAt: () => { events.push('startedAt'); return '2026-10-11T03:00:00.000Z'; },
      today: () => { events.push('today'); return '2026-10-11'; },
    },
    idGenerator: { create: () => { events.push('id'); return 'lease-id'; } },
  });

  assert.deepEqual(events, ['lock', 'read', 'id', 'startedAt', 'today', 'write']);
  assert.deepEqual(result, {
    id: 'lease-id',
    startedAt: '2026-10-11T03:00:00.000Z',
    windows: {
      daily: { from: '2026-10-10', to: '2026-10-10' },
      backfill: { from: '2026-08-08', to: '2026-08-14' },
    },
  });
  assert.deepEqual(saved.activeRun, result);
  assert.deepEqual(saved.records, { retained: true });
  assert.deepEqual(saved, {
    ...state,
    activeRun: result,
  });
});

test('beginRun rejects an existing lease without reading the clock or writing state', async () => {
  const events = [];
  const state = { activeRun: { id: 'current' } };

  await assert.rejects(beginRun({
    stateStore: {
      read: async () => { events.push('read'); return state; },
      writeAtomically: async () => { events.push('write'); },
    },
    lock: { runExclusive: async operation => { events.push('lock'); return operation(); } },
    clock: {
      startedAt: () => { events.push('startedAt'); return 'unused'; },
      today: () => { events.push('today'); return 'unused'; },
    },
    idGenerator: { create: () => { events.push('id'); return 'unused'; } },
  }), /An execution is already active; inspect it before recovery/);

  assert.deepEqual(events, ['lock', 'read']);
  assert.deepEqual(state.activeRun, { id: 'current' });
});
