import test from 'node:test';
import assert from 'node:assert/strict';
import { createFinancialCommandHandlers } from './actual-daily-dispatcher.ts';

function commandFixture() {
  const events = [];
  const operations = {
    plan: async (args, candidate) => { events.push(['plan', [...args], candidate]); return { planned: true }; },
    apply: async (args, candidate) => { events.push(['apply', [...args], candidate]); return { applied: true }; },
    remove: async (args, candidate, commit) => { events.push(['remove', [...args], candidate, commit]); return { removed: true }; },
  };
  const handlers = createFinancialCommandHandlers({
    candidateReader: { read: async path => { events.push(['read', path]); if (path == null) throw new Error('missing candidate path'); return { marker: 'candidate' }; } },
    lock: { runExclusive: async operation => { events.push(['lock']); return operation(); } },
    operations,
  });
  return { events, handlers };
}

test('plan reads its candidate and invokes the plan port without locking', async () => {
  const { events, handlers } = commandFixture();
  const args = ['--file', 'candidate.json', '--trace'];

  assert.deepEqual(await handlers.plan(args), { planned: true });
  assert.deepEqual(events, [
    ['read', 'candidate.json'],
    ['plan', args, { marker: 'candidate' }],
  ]);
});

test('apply reads candidate before requiring commit and does not lock on rejection', async () => {
  const { events, handlers } = commandFixture();

  await assert.rejects(handlers.apply(['--file', 'candidate.json']), /--commit required/);
  assert.deepEqual(events, [['read', 'candidate.json']]);
});

test('apply takes the shared lock only after candidate and commit checks', async () => {
  const { events, handlers } = commandFixture();
  const args = ['--file', 'candidate.json', '--commit', '--run-id', 'lease'];

  assert.deepEqual(await handlers.apply(args), { applied: true });
  assert.deepEqual(events, [
    ['read', 'candidate.json'],
    ['lock'],
    ['apply', args, { marker: 'candidate' }],
  ]);
});

test('remove reads candidate before requiring a run id and does not lock on rejection', async () => {
  const { events, handlers } = commandFixture();

  await assert.rejects(handlers.remove(['--file', 'candidate.json', '--commit']), /--run-id required/);
  assert.deepEqual(events, [['read', 'candidate.json']]);
});

test('remove locks committed execution but leaves preview unlocked', async () => {
  const { events, handlers } = commandFixture();
  const committedArgs = ['--file', 'candidate.json', '--run-id', 'lease', '--commit'];

  assert.deepEqual(await handlers.remove(committedArgs), { removed: true });
  assert.deepEqual(await handlers.remove(['--file', 'candidate.json']), { removed: true });
  assert.deepEqual(events, [
    ['read', 'candidate.json'],
    ['lock'],
    ['remove', committedArgs, { marker: 'candidate' }, true],
    ['read', 'candidate.json'],
    ['remove', ['--file', 'candidate.json'], { marker: 'candidate' }, false],
  ]);
});

test('candidate reader receives null for an absent file flag and undefined for a dangling one', async () => {
  const { events, handlers } = commandFixture();

  await assert.rejects(handlers.plan([]));
  await assert.rejects(handlers.plan(['--file']));
  assert.deepEqual(events, [['read', null], ['read', undefined]]);
});
