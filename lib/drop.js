import { LineError } from './errors.js';
import { DROP } from './ui-map.js';

// Sending files by drag and drop: where the drag starts and where it drops, and the arguments
// for the helper's drag-files (native/line-ax.swift). Pure functions. Points and frames are in
// global screen points with 0,0 at the top left of the main display, y down (as AX, CGEvent and
// screencapture use them), except where AppKit's coordinates are said.

const tooSmall = (message, details) => new LineError('DRAG_FAILED', message, { reason: 'area-too-small', ...details });

// The drop point: inside the chat's message area, below the chat header and above the input
// box, at `xFraction` of its width (a little right of the middle) and `yFraction` of its height.
// The drag starts `offset` points to its left, in the same area, where the helper's panel
// (`panel` points a side, centred on the start) never covers the drop point. `layout` is
// { messages, header, input, window } (frames; only `messages` is needed). Returns
// { from, to, area } or throws DRAG_FAILED when the area is too small for that.
export function dropPoints(layout, cfg = DROP) {
  const { messages, header = null, input = null, window = null } = layout ?? {};
  if (!messages?.w || !messages?.h) throw new LineError('DRAG_FAILED', 'the chat\'s message area was not found', { reason: 'no-message-area' });
  let top = messages.y;
  let bottom = messages.y + messages.h;
  let left = messages.x;
  let right = messages.x + messages.w;
  if (header) top = Math.max(top, header.y + header.h);
  if (input) bottom = Math.min(bottom, input.y);
  if (window) {
    top = Math.max(top, window.y);
    bottom = Math.min(bottom, window.y + window.h);
    left = Math.max(left, window.x);
    right = Math.min(right, window.x + window.w);
  }
  const area = { x: left + cfg.margin, y: top + cfg.margin, w: right - left - 2 * cfg.margin, h: bottom - top - 2 * cfg.margin };
  const half = cfg.panel / 2;
  if (cfg.offset < cfg.panel) throw new LineError('USAGE', 'DROP.offset must be at least DROP.panel, or the panel would cover the drop point');
  if (area.h < cfg.panel) throw tooSmall('the message area is too short for the drag', { area });
  // As far right as xFraction says, but with room on the left for the start point and its panel.
  const lowest = area.x + cfg.offset + half;
  const x = Math.round(Math.max(left + (right - left) * cfg.xFraction, lowest));
  if (x > area.x + area.w) throw tooSmall('the message area is too narrow for the drag', { area });
  // The panel stays inside the area from top to bottom too.
  const y = Math.round(Math.min(Math.max(area.y + area.h * cfg.yFraction, area.y + half), area.y + area.h - half));
  return { from: { x: x - cfg.offset, y }, to: { x, y }, area };
}

// AppKit puts 0,0 at the bottom left of the main display, with y going up; CG and AX at its top
// left, with y going down. `main` is the main display in CG points (it starts at 0,0).
export function toAppKit(rect, main) {
  return { x: rect.x, y: main.y + main.h - (rect.y + rect.h), w: rect.w, h: rect.h };
}

// The helper's drag-files arguments: the files (absolute paths), the start and drop points (CG
// points), the panel (AppKit frame, centred on the start point; the helper checks that frame
// against its own conversion before it shows anything), the timing, and the guards: LINE's pid
// must be in front, and both points must be on one of `bundles`.
export function dragArgs(paths, from, to, { main, pid, bundles, cfg = DROP } = {}) {
  if (!paths?.length) throw new LineError('USAGE', 'drag-files needs at least one file');
  if (!paths.every((p) => typeof p === 'string' && p.startsWith('/'))) throw new LineError('USAGE', 'drag-files needs absolute file paths');
  const finite = (p) => Number.isFinite(p?.x) && Number.isFinite(p?.y);
  if (!finite(from) || !finite(to)) throw new LineError('USAGE', 'drag-files needs the start and drop points');
  if (!main?.h) throw new LineError('DRAG_FAILED', 'the main display was not found', { reason: 'no-display' });
  if (!pid) throw new LineError('DRAG_FAILED', 'LINE\'s pid is not known', { reason: 'no-pid' });
  const half = cfg.panel / 2;
  const panel = { x: from.x - half, y: from.y - half, w: cfg.panel, h: cfg.panel };
  return {
    files: [...paths],
    from: { x: from.x, y: from.y },
    to: { x: to.x, y: to.y },
    panel: toAppKit(panel, main),
    steps: cfg.steps,
    stepMs: cfg.stepMs,
    hoverMs: cfg.hoverMs,
    startTimeoutMs: cfg.startTimeoutMs,
    endTimeoutMs: cfg.endTimeoutMs,
    timeoutMs: cfg.timeoutMs,
    requireFrontPid: pid,
    requireBundleIds: [...(bundles ?? [])],
  };
}

// Helper errors that come before anything was dragged onto LINE: the drop cannot have happened.
export const NOTHING_DROPPED = new Set([
  'USAGE',
  'FILE_MISSING',
  'NOPERM',
  'NOLINE',
  'NOT_LINE',
  'DRAG_FAILED',
  'DRAG_COVERED',
  'EVENT_FAILED',
  'DRAG_NOT_STARTED',
  'DRAG_ABORTED',
]);

// The ones raised before the helper posted any event (not even a mouse move): no input of
// ours to record. (EVENT_FAILED may come after the move to the start point.)
export const NOTHING_POSTED = new Set(['USAGE', 'FILE_MISSING', 'NOPERM', 'NOLINE', 'NOT_FRONT', 'NOT_LINE', 'DRAG_FAILED', 'DRAG_COVERED']);
