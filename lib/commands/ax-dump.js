import fs from 'node:fs';
import path from 'node:path';
import { prepareLogDir, stampedName } from '../logdir.js';
import { MAIN_WINDOW } from '../ui-map.js';

// For maintainers: LINE's accessibility tree, to fix lib/ui-map.js after a LINE update.
// Text that may be personal (chat names, messages, drafts) is replaced by its length unless
// --show-text is given. Read-only: no clicks, no keys, no focus change.

const CHROME_ROLES = new Set(['AXButton', 'AXMenuItem', 'AXMenuButton', 'AXRadioButton', 'AXCheckBox', 'AXTab', 'AXPopUpButton']);

export function redactTree(node) {
  const out = { ...node };
  if (typeof out.value === 'string') out.value = `<${[...out.value].length} chars>`;
  if (!CHROME_ROLES.has(out.role)) {
    for (const k of ['title', 'description', 'help', 'placeholder']) {
      if (typeof out[k] === 'string' && out[k] !== 'LINE') out[k] = `<${[...out[k]].length} chars>`;
    }
  }
  if (Array.isArray(node.children)) out.children = node.children.map(redactTree);
  return out;
}

export function axDumpCommand(ctx, opts) {
  const window = opts.window === undefined ? MAIN_WINDOW : /^\d+$/.test(opts.window) ? { index: Number(opts.window) } : { title: opts.window };
  const r = ctx.ui.tree({ window, path: [], depth: opts.depth ?? 12, maxNodes: 5000, values: true });
  const tree = opts.showText ? r.tree : redactTree(r.tree);
  if (opts.logDir) {
    const dir = prepareLogDir(opts.logDir, { repoRoot: ctx.repoRoot, git: ctx.git });
    const file = path.join(dir, stampedName('ax-dump', 'json'));
    fs.writeFileSync(file, `${JSON.stringify(tree, null, 1)}\n`, { mode: 0o600 });
    return { ok: true, file, redacted: !opts.showText };
  }
  return { ok: true, redacted: !opts.showText, tree };
}
