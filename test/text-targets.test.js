import assert from 'node:assert/strict';
import { test } from 'node:test';
import { idToUrl, isOfficialAccount, linkToUrl, parseTarget, targetLabel } from '../lib/targets.js';
import { compareText, normalizeText, titleMatches } from '../lib/text.js';

test('normalizeText: line endings, composition and outer whitespace only', () => {
  assert.equal(normalizeText('  a\r\nb\rc\u2028d\u2029e  \n'), 'a\nb\nc\nd\ne');
  // e + combining acute becomes é
  assert.equal(normalizeText('Cafe\u0301'), 'Café');
  assert.equal(normalizeText('two  spaces stay'), 'two  spaces stay');
  assert.equal(normalizeText(null), '');
});

test('compareText reports where the input differs', () => {
  assert.deepEqual(compareText('您好\r\n第二行', '您好\n第二行'), { match: true, expectedLength: 6, actualLength: 6, firstDifference: null });
  const c = compareText('Hello there', 'Hello where');
  assert.equal(c.match, false);
  assert.equal(c.firstDifference, 6);
  assert.equal(compareText('Hello', 'Hello!').match, false);
  assert.equal(compareText('', 'x').match, false);
  // Characters, not UTF-16 units: an emoji counts once.
  assert.equal(compareText('ok 👍', 'ok 👍').expectedLength, 4);
});

test('titleMatches: exact by default, prefix on request, never empty', () => {
  assert.equal(titleMatches(' Test  Shop ', 'Test Shop'), true);
  assert.equal(titleMatches('Test Shop (3)', 'Test Shop'), false);
  assert.equal(titleMatches('Test Shop (3)', 'Test Shop', 'prefix'), true);
  assert.equal(titleMatches('', ''), false);
});

test('LINE IDs become line://ti/p/ URLs; personal IDs take a ~', () => {
  assert.equal(idToUrl('@shop123'), 'line://ti/p/@shop123');
  assert.equal(idToUrl('some.user'), 'line://ti/p/~some.user');
  assert.throws(() => idToUrl('bad id'), { code: 'USAGE' });
  assert.throws(() => idToUrl('@x;rm -rf'), { code: 'USAGE' });
});

test('friend links: line://, https://line.me/ti/p/ and /R/ti/p/, with %40', () => {
  assert.equal(linkToUrl('https://line.me/R/ti/p/%40shop123'), 'line://ti/p/@shop123');
  assert.equal(linkToUrl('https://line.me/ti/p/@shop123?from=page'), 'line://ti/p/@shop123');
  assert.equal(linkToUrl('line://ti/p/AbCdEf123'), 'line://ti/p/AbCdEf123');
  assert.throws(() => linkToUrl('https://lin.ee/abc'), { code: 'LINK_UNSUPPORTED' });
  assert.throws(() => linkToUrl('https://example.com/ti/p/@x'), { code: 'LINK_UNSUPPORTED' });
  assert.throws(() => linkToUrl('line://ti/p/a%2Fb'), { code: 'LINK_UNSUPPORTED' });
});

test('isOfficialAccount: only an ID that starts with @; a link with a token may lead to a person', () => {
  assert.equal(isOfficialAccount(parseTarget({ id: '@shop123' })), true);
  assert.equal(isOfficialAccount(parseTarget({ link: 'https://line.me/R/ti/p/%40shop123' })), true);
  assert.equal(isOfficialAccount(parseTarget({ id: 'some.user' })), false);
  assert.equal(isOfficialAccount(parseTarget({ link: 'https://line.me/ti/p/AbCdEf12' })), false);
  assert.equal(isOfficialAccount(parseTarget({ chat: '@shop123' })), false);
});

test('parseTarget takes exactly one of --chat, --id, --link', () => {
  assert.deepEqual(parseTarget({ chat: '  Keep  Memo ' }), { kind: 'title', title: 'Keep Memo' });
  assert.deepEqual(parseTarget({ id: '@shop123' }), { kind: 'url', url: 'line://ti/p/@shop123' });
  assert.throws(() => parseTarget({}), { code: 'USAGE' });
  assert.throws(() => parseTarget({ chat: 'A', id: '@b' }), { code: 'USAGE' });
  assert.equal(targetLabel({ kind: 'title', title: 'A' }), 'chat:A');
});
