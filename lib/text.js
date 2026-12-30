// The text check: what we typed must be exactly what we were asked to send.
// Only line endings, Unicode composition and the outer whitespace are normalised.

export function normalizeText(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029]/g, '\n')
    .normalize('NFC')
    .trim();
}

// Returns { match, expectedLength, actualLength, firstDifference } (lengths in characters).
export function compareText(actual, expected) {
  const a = [...normalizeText(actual)];
  const e = [...normalizeText(expected)];
  let i = 0;
  while (i < a.length && i < e.length && a[i] === e[i]) i++;
  const match = a.length === e.length && i === e.length;
  return { match, expectedLength: e.length, actualLength: a.length, firstDifference: match ? null : i };
}

// Chat titles: compare after composition and whitespace clean-up only.
export function normalizeTitle(value) {
  return String(value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function titleMatches(actual, expected, mode = 'exact') {
  const a = normalizeTitle(actual);
  const e = normalizeTitle(expected);
  if (!a || !e) return false;
  if (mode === 'prefix') return a.startsWith(e);
  return a === e;
}
