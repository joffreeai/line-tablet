// Synchronous clock and sleep: every step here runs in order, one helper call at a time.

const cell = new Int32Array(new SharedArrayBuffer(4));

export function sleepMs(ms) {
  if (ms > 0) Atomics.wait(cell, 0, 0, ms);
}

export function nowSeconds() {
  return Date.now() / 1000;
}

// Poll check() until it returns something truthy or the time runs out; returns the last value.
export function waitUntil(check, { timeoutMs, intervalMs = 250, sleep = sleepMs, now = nowSeconds }) {
  const end = now() + timeoutMs / 1000;
  for (;;) {
    const v = check();
    if (v) return v;
    if (now() >= end) return v;
    sleep(intervalMs);
  }
}
