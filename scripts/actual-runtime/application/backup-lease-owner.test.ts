import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackupLeaseOwner, type BackupLeasePorts } from './backup-lease-owner.ts';

function fixture() {
  const events: string[] = [];
  const clients: string[] = [];
  let lock = false, state: string | undefined, time = 100;
  const env: { poll?: string; max?: string } = {};
  const ports: BackupLeasePorts = {
    lockExists: () => { events.push('lock?'); return lock; },
    stateExists: () => { events.push('state?'); return state !== undefined; },
    readState: async () => { events.push('read'); return state!; },
    pollMs: () => env.poll,
    maxWaitMs: () => env.max,
    now: () => { events.push(`now:${time}`); return time; },
    sleep: async ms => { events.push(`sleep:${ms}`); time += ms; lock = false; state = '{}'; },
    acquireLock: async () => { events.push('mkdir'); lock = true; },
    removeClient: async dir => { events.push(`client:${dir}`); },
    releaseLock: async () => { events.push('release'); lock = false; },
    warn: message => { events.push(message); },
  };
  const owner = createBackupLeaseOwner(ports, clients);
  return { owner, ports, clients, events, env, setLock: (v: boolean) => { lock = v; },
    setState: (v: string) => { state = v; }, setTime: (v: number) => { time = v; } };
}

test('lock short-circuits state I/O; preview never owns or releases it', async () => {
  const f = fixture(); f.setLock(true);
  assert.equal(await f.owner.isBusy(), true);
  await f.owner.cleanup();
  assert.deepEqual(f.events, ['lock?']);
});

for (const [state, busy] of [[undefined, false], ['{}', false], ['null', false],
  ['{"activeRun":0}', false], ['{"activeRun":{"id":"run"}}', true], ['broken', true]] as const) {
  test(`busy guard preserves state ${state}`, async () => {
    const f = fixture(); if (state !== undefined) f.setState(state);
    assert.equal(await f.owner.isBusy(), busy);
    await f.owner.cleanup();
    assert.deepEqual(f.events, state === undefined ? ['lock?', 'state?'] : ['lock?', 'state?', 'read']);
  });
}

test('read failure is busy without mutation', async () => {
  const f = fixture(); f.setState('{}');
  f.ports.readState = async () => { f.events.push('read failed'); throw Error('read denied'); };
  assert.equal(await f.owner.isBusy(), true);
  await f.owner.cleanup();
  assert.deepEqual(f.events, ['lock?', 'state?', 'read failed']);
});

test('idle acquisition returns original clock status and owns until explicit cleanup', async () => {
  const f = fixture();
  assert.deepEqual(await f.owner.acquire(), { waitedForIdleMs: 0, proceededWithActiveRun: false });
  assert.deepEqual(f.events, ['now:100', 'lock?', 'state?', 'now:100', 'mkdir', 'state?']);
  await f.owner.cleanup();
  assert.equal(f.events.at(-1), 'release');
});

for (const [poll, max, expected] of [['0', 'NaN', 15000], ['bad', '0', 15000], ['-7', '-1', undefined], ['7', '9', 7]] as const) {
  test(`wait reads live numeric environment at acquire: ${poll}/${max}`, async () => {
    const f = fixture(); f.setLock(true); f.env.poll = poll; f.env.max = max;
    if (expected === undefined) {
      await assert.rejects(f.owner.acquire(), { message: 'Active run or write lock did not clear' });
      await f.owner.cleanup();
      assert.deepEqual(f.events, ['now:100', 'lock?', 'now:100', 'now:100']);
    } else {
      assert.deepEqual(await f.owner.acquire(), { waitedForIdleMs: expected, proceededWithActiveRun: false });
      assert.deepEqual(f.events, ['now:100', 'lock?', 'now:100', `sleep:${expected}`,
        'lock?', 'state?', 'read', `now:${100 + expected}`, 'mkdir', 'state?', 'read']);
      await f.owner.cleanup(); assert.equal(f.events.at(-1), 'release');
    }
  });
}

test('deadline equality times out, retains final clock read and never acquires or releases', async () => {
  const f = fixture(); f.setLock(true); f.env.max = '10';
  let calls = 0;
  f.ports.now = () => { const n = [100, 110, 113][calls++]!; f.events.push(`now:${n}`); return n; };
  await assert.rejects(f.owner.acquire(), { message: 'Active run or write lock did not clear' });
  await f.owner.cleanup();
  assert.deepEqual(f.events, ['now:100', 'lock?', 'now:110', 'now:113']);
});

test('deadline comparison is not strengthened and a busy poll below deadline sleeps', async () => {
  const f = fixture(); f.setLock(true); f.env.max = '10'; f.env.poll = '2';
  let calls = 0; f.ports.now = () => [100, 109, 112][calls++]!;
  assert.deepEqual(await f.owner.acquire(), { waitedForIdleMs: 12, proceededWithActiveRun: false });
  assert.deepEqual(f.events, ['lock?', 'sleep:2', 'lock?', 'state?', 'read', 'mkdir', 'state?', 'read']);
  await f.owner.cleanup(); assert.equal(f.events.at(-1), 'release');
});

test('atomic mkdir collision never owns the competing lock', async () => {
  const f = fixture(); const collision = Error('EEXIST');
  f.ports.acquireLock = async () => { f.events.push('mkdir collision'); throw collision; };
  await assert.rejects(f.owner.acquire(), e => e === collision);
  await f.owner.cleanup();
  assert.deepEqual(f.events, ['now:100', 'lock?', 'state?', 'now:100', 'mkdir collision']);
});

test('lease race retains acquired lock until outer cleanup after presentation', async () => {
  const f = fixture();
  f.ports.acquireLock = async () => { f.events.push('mkdir'); f.setState('{"activeRun":true}'); };
  await assert.rejects(f.owner.acquire(), { message: 'Active run started before backup acquired the lock' });
  f.events.push('present error');
  assert.equal(f.events.includes('release'), false);
  await f.owner.cleanup();
  assert.deepEqual(f.events, ['now:100', 'lock?', 'state?', 'now:100', 'mkdir', 'state?', 'read', 'present error', 'release']);
});

test('same client array includes late additions; sequential warnings precede escaping release failure', async () => {
  const f = fixture(); await f.owner.acquire(); f.events.length = 0;
  f.clients.push('first', 'second'); const release = Error('release denied');
  f.ports.removeClient = async dir => {
    f.events.push(`start:${dir}`); await Promise.resolve(); f.events.push(`end:${dir}`);
    if (dir === 'first') { f.clients.push('late'); throw Error('client denied'); }
  };
  f.ports.releaseLock = async () => { f.events.push('release'); throw release; };
  f.events.push('present result');
  await assert.rejects(f.owner.cleanup(), e => e === release);
  assert.deepEqual(f.events, ['present result', 'start:first', 'end:first',
    'Warning: temporary client cleanup failed for first: client denied',
    'start:second', 'end:second', 'start:late', 'end:late', 'release']);
});

test('throwing warning prevents subsequent clients and lock release without replacing its error', async () => {
  const f = fixture(); await f.owner.acquire(); f.events.length = 0; f.clients.push('one', 'two');
  const warning = Error('warning denied');
  f.ports.removeClient = async dir => { f.events.push(dir); throw Error('cleanup denied'); };
  f.ports.warn = message => { f.events.push(message); throw warning; };
  await assert.rejects(f.owner.cleanup(), e => e === warning);
  assert.deepEqual(f.events, ['one', 'Warning: temporary client cleanup failed for one: cleanup denied']);
});
