import { decideGuard, look, onlyAsleep, worthWaiting } from '../guard.js';
import { loadNow } from '../load.js';
import { readLease, writeLease } from '../state.js';

// Is it safe to take over LINE now? Optionally wait for it, wake the display, or keep the
// display awake afterwards. Changes nothing in LINE. The output also says how busy the Mac is
// (`load`): for telling a slow run from a busy Mac, never a reason to refuse.
export function guardCommand(ctx, opts) {
  const minIdle = opts.minIdle ?? 60;
  const end = ctx.now() + (opts.wait ?? 0);
  const decide = (p) => decideGuard(p, { minIdle, lease: readLease(ctx.stateDir) });
  let probe;
  let decision;
  let woke = false;
  for (;;) {
    ({ probe, decision } = look(ctx, decide));
    if (opts.wake && onlyAsleep(decision)) {
      ctx.ui.wakeDisplay();
      // Waking counts as our input, so the idle timer it resets does not read as the user.
      writeLease({ lastOwnInputAt: ctx.now() }, ctx.stateDir);
      woke = true;
      ctx.sleep(1500);
      ({ probe, decision } = look(ctx, decide));
    }
    if (decision.ok || !worthWaiting(decision) || ctx.now() >= end) break;
    ctx.sleep(Math.max(1000, Math.min(15_000, (end - ctx.now()) * 1000)));
  }
  if (decision.ok && opts.keepAwake) ctx.ui.keepAwake(opts.keepAwake);

  const windows = (probe.line?.windows ?? []).filter((w) => w.role === 'AXWindow');
  const out = {
    ok: decision.ok,
    problems: decision.problems,
    idleSeconds: typeof probe.idleSeconds === 'number' ? Math.round(probe.idleSeconds) : null,
    idleBasis: decision.idleBasis,
    woke,
    mac: {
      locked: Boolean(probe.session?.locked),
      displayAsleep: Boolean(probe.display?.asleep),
      accessibility: Boolean(probe.accessibility),
      screenRecording: Boolean(probe.screenRecording),
      frontmost: probe.frontmost?.name ?? null,
    },
    line: { running: Boolean(probe.line?.running), windows: windows.length },
    load: loadNow(ctx.load),
  };
  if (probe.line?.running && !probe.line.windows?.length && !out.mac.locked && !out.mac.displayAsleep) {
    out.note = 'LINE has no open window; commands reopen it';
  }
  if (!decision.ok) out.error = decision.problems[0];
  return out;
}
