export type TimerHandle = unknown;

export type RefreshThrottleOptions = {
  intervalMs?: number;
  isHidden?: () => boolean;
  now?: () => number;
  setTimer?: (cb: () => void, ms: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
};

export type RefreshThrottle = {
  trigger: () => void;
  flush: () => void;
  cancel: () => void;
  dispose: () => void;
  isInFlight: () => boolean;
  isPending: () => boolean;
};

const defaultSetTimer = (cb: () => void, ms: number): TimerHandle => setTimeout(cb, ms);
const defaultClearTimer = (handle: TimerHandle): void => {
  clearTimeout(handle as ReturnType<typeof setTimeout>);
};

export function createRefreshThrottle(
  fn: () => void | Promise<unknown>,
  opts: RefreshThrottleOptions = {},
): RefreshThrottle {
  const intervalMs = Math.max(0, opts.intervalMs ?? 400);
  const isHidden = opts.isHidden ?? (() => false);
  const now = opts.now ?? Date.now;
  const setTimer = opts.setTimer ?? defaultSetTimer;
  const clearTimer = opts.clearTimer ?? defaultClearTimer;

  let timer: TimerHandle | undefined;
  let hasTimer = false;
  let inFlight = false;
  let pendingAfterFlight = false;
  let lastStartedAt: number | undefined;
  let disposed = false;

  const clearScheduled = (): void => {
    if (!hasTimer) return;
    clearTimer(timer);
    timer = undefined;
    hasTimer = false;
  };

  const schedule = (delayMs: number): void => {
    if (disposed || hasTimer) return;
    hasTimer = true;
    timer = setTimer(() => {
      timer = undefined;
      hasTimer = false;
      if (disposed || isHidden()) return;
      if (inFlight) {
        pendingAfterFlight = true;
        return;
      }
      start();
    }, Math.max(0, delayMs));
  };

  const onSettled = (): void => {
    inFlight = false;
    if (disposed) {
      pendingAfterFlight = false;
      return;
    }
    if (!pendingAfterFlight) return;
    pendingAfterFlight = false;
    if (isHidden()) return;
    const elapsed = lastStartedAt === undefined ? intervalMs : now() - lastStartedAt;
    if (elapsed >= intervalMs) {
      start();
    } else {
      schedule(intervalMs - elapsed);
    }
  };

  const start = (): void => {
    if (disposed || inFlight || isHidden()) return;
    clearScheduled();
    inFlight = true;
    pendingAfterFlight = false;
    lastStartedAt = now();
    try {
      Promise.resolve(fn()).then(onSettled, onSettled);
    } catch {
      onSettled();
    }
  };

  const trigger = (): void => {
    if (disposed || isHidden()) return;
    if (inFlight) {
      pendingAfterFlight = true;
      return;
    }
    if (hasTimer) return;
    const delay =
      lastStartedAt === undefined
        ? intervalMs
        : Math.max(0, intervalMs - (now() - lastStartedAt)) || intervalMs;
    schedule(delay);
  };

  const flush = (): void => {
    if (disposed || isHidden()) return;
    clearScheduled();
    if (inFlight) {
      pendingAfterFlight = true;
      return;
    }
    start();
  };

  const cancel = (): void => {
    clearScheduled();
    pendingAfterFlight = false;
  };

  const dispose = (): void => {
    disposed = true;
    cancel();
  };

  return {
    trigger,
    flush,
    cancel,
    dispose,
    isInFlight: () => inFlight,
    isPending: () => hasTimer || pendingAfterFlight,
  };
}
