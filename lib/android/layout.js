// Questions about the layout tree that Google's `android layout` prints. No device needed.

function numbers(value) {
  return (String(value ?? '').match(/-?\d+/g) ?? []).map(Number);
}

// Every element of one app's windows, in reading order, as a flat list. `state` is what it is, such as
// SELECTED, and `can` what may be done with it, such as SCROLLABLE. `window` is the number of its window,
// and `depth` how deep it lies in it.
export function elements(windows, packageName) {
  const out = [];
  const walk = (node, window, depth) => {
    out.push({
      cls: String(node.class ?? '').split('.').pop(),
      id: String(node['resource-id'] ?? '').split('/').pop(),
      text: node.text ?? '',
      desc: node['content-desc'] ?? '',
      state: node.state ?? [],
      can: node.interactions ?? [],
      bounds: numbers(node.bounds),
      center: numbers(node.center),
      window,
      depth,
    });
    for (const child of node.children ?? []) walk(child, window, depth + 1);
  };
  windows.forEach((w, i) => {
    if (w.package === packageName) for (const node of w.content ?? []) walk(node, i, 0);
  });
  return out;
}

// Whether the tablet is held upright: its windows reach further down than to the right.
export function isUpright(windows) {
  const [right, bottom] = [2, 3].map((side) => Math.max(...windows.map((w) => numbers(w.bounds)[side])));
  return bottom > right;
}

// The elements that lie in `e`.
export function inside(list, e) {
  const from = list.indexOf(e) + 1;
  const end = list.findIndex((other, i) => i >= from && other.depth <= e.depth);
  return list.slice(from, end < 0 ? undefined : end);
}

export function byText(list, text) {
  return list.find((e) => (text instanceof RegExp ? text.test(e.text) : e.text === text)) ?? null;
}

export function byId(list, id) {
  return list.find((e) => e.id === id) ?? null;
}

export function allById(list, id) {
  return list.filter((e) => e.id === id);
}

export function byDesc(list, desc) {
  return list.find((e) => (desc instanceof RegExp ? desc.test(e.desc) : e.desc === desc)) ?? null;
}
