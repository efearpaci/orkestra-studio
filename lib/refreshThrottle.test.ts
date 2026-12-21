import assert from 'node:assert/strict';
import test from 'node:test';
import { createRefreshThrottle } from './refreshThrottle';

type FakeTimer = {
  id: number;
  at: number;
  cb: () => void;
  cancelled: boolean;
};

function createFakeClock(initialTime = 0) {
  let time = initialTime;
  let nextId = 1;
  const timers: FakeTimer[] = [];

  const setTimer = (cb: () => void, ms: number): FakeTimer => {
    const entry: FakeTimer = { id: nextId++, at: time + ms, cb, cancelled: false };
    timers.push(entry);
    return entry;
  };

  const clearTimer = (handle: unknown): void => {
    const entry = handle as FakeTimer;
    entry.cancelled = true;
  };

  const advance = async (ms: number): Promise<void> => {
    const target = time + ms;
    while (true) {
      const pending = timers
        .filter((t) => !t.cancelled && t.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id);
      if (pending.length === 0) break;
      const next = pending[0];
      next.cancelled = true;
      time = next.at;
      next.cb();
      await Promise.resolve();
      await Promise.resolve();
    }
    time = target;
    await Promise.resolve();
    await Promise.resolve();
  };

  return {
    now: () => time,
    setTimer,
    clearTimer,
    advance,
    activeTimerCount: () => timers.filter((t) => !t.cancelled).length,
  };
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

test('trailing throttle coalesces rapid bursts into ~400ms cadence', async () => {
  const clock = createFakeClock(0);
  const calls: number[] = [];
  const throttle = createRefreshThrottle(
    () => {
      calls.push(clock.now());
    },
    { intervalMs: 400, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
  );

  // Streaming burst every 250ms: 0, 250, 500, 750, 1000
  throttle.trigger();
  assert.deepEqual(calls, []);
  await clock.advance(250);
  throttle.trigger();
  assert.deepEqual(calls, []);
  await clock.advance(150); // t=400
  assert.deepEqual(calls, [400]);

  await clock.advance(100); // t=500
  throttle.trigger();
  await clock.advance(250); // t=750
  throttle.trigger();
  assert.deepEqual(calls, [400]);
  await clock.advance(50); // t=800
  assert.deepEqual(calls, [400, 800]);

  await clock.advance(200); // t=1000
  throttle.trigger();
  await clock.advance(200); // t=1200
  assert.deepEqual(calls, [400, 800, 1200]);
  assert.equal(clock.activeTimerCount(), 0);
});

test('no overlapping fetches: multiple triggers while in flight schedule exactly one more', async () => {
  const clock = createFakeClock(0);
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const resolvers: (() => void)[] = [];

  const throttle = createRefreshThrottle(
    () => {
      calls++;
      active++;
      maxActive = Math.max(maxActive, active);
      return new Promise<void>((resolve) => {
        resolvers.push(() => {
          active--;
          resolve();
        });
      });
    },
    { intervalMs: 400, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
  );

  throttle.flush();
  assert.equal(calls, 1);
  assert.equal(throttle.isInFlight(), true);

  // Multiple triggers while the first fetch is slow (takes 900ms).
  await clock.advance(250);
  throttle.trigger();
  await clock.advance(250);
  throttle.trigger();
  await clock.advance(250);
  throttle.trigger();
  assert.equal(calls, 1);
  assert.equal(throttle.isPending(), true);

  // First fetch settles at t=900 (> 400ms since start): exactly one follow-up starts.
  await clock.advance(150);
  resolvers[0]();
  await flushMicrotasks();
  assert.equal(calls, 2);
  assert.equal(maxActive, 1);
  assert.equal(throttle.isInFlight(), true);
  assert.equal(throttle.isPending(), false);

  // Second fetch settles with no extra triggers: no third call.
  resolvers[1]();
  await flushMicrotasks();
  await clock.advance(1000);
  assert.equal(calls, 2);
  assert.equal(maxActive, 1);
});

test('in-flight trigger respects remaining interval when fetch finishes early', async () => {
  const clock = createFakeClock(0);
  let calls = 0;
  let resolveFirst: (() => void) | undefined;

  const throttle = createRefreshThrottle(
    () => {
      calls++;
      if (calls === 1) {
        return new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
      }
    },
    { intervalMs: 400, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
  );

  throttle.flush(); // t=0
  assert.equal(calls, 1);
  await clock.advance(100); // t=100
  throttle.trigger();
  resolveFirst?.();
  await flushMicrotasks();
  assert.equal(calls, 1);

  await clock.advance(299); // t=399
  assert.equal(calls, 1);
  await clock.advance(1); // t=400
  assert.equal(calls, 2);
});

test('skips while hidden and refreshes once when flushed on visibilitychange', async () => {
  const clock = createFakeClock(0);
  let hidden = true;
  let calls = 0;

  const throttle = createRefreshThrottle(
    () => {
      calls++;
    },
    {
      intervalMs: 400,
      isHidden: () => hidden,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    },
  );

  throttle.trigger();
  throttle.trigger();
  await clock.advance(2000);
  assert.equal(calls, 0);
  assert.equal(clock.activeTimerCount(), 0);

  // Tab becomes visible -> flush once immediately.
  hidden = false;
  throttle.flush();
  await flushMicrotasks();
  assert.equal(calls, 1);

  // Pending timer scheduled while visible is skipped if tab hides before it fires.
  throttle.trigger();
  assert.equal(clock.activeTimerCount(), 1);
  hidden = true;
  await clock.advance(500);
  assert.equal(calls, 1);

  // Becoming visible again refreshes once.
  hidden = false;
  throttle.flush();
  await flushMicrotasks();
  assert.equal(calls, 2);
});

test('dispose cancels pending timers and suppresses post-flight follow-up', async () => {
  const clock = createFakeClock(0);
  let calls = 0;
  let resolveFirst: (() => void) | undefined;

  const throttle = createRefreshThrottle(
    () => {
      calls++;
      return new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });
    },
    { intervalMs: 400, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
  );

  throttle.flush();
  throttle.trigger();
  assert.equal(calls, 1);
  throttle.dispose();

  resolveFirst?.();
  await flushMicrotasks();
  await clock.advance(1000);
  assert.equal(calls, 1);
  assert.equal(clock.activeTimerCount(), 0);
});

test('rejected fetch clears in-flight state and allows subsequent run', async () => {
  const clock = createFakeClock(0);
  let calls = 0;

  const throttle = createRefreshThrottle(
    async () => {
      calls++;
      if (calls === 1) throw new Error('boom');
    },
    { intervalMs: 400, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
  );

  throttle.flush();
  await flushMicrotasks();
  assert.equal(calls, 1);
  assert.equal(throttle.isInFlight(), false);

  throttle.trigger();
  await clock.advance(400);
  assert.equal(calls, 2);
});
