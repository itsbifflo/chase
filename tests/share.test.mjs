import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChaseShare } from '../js/share.js';

const ids = ['sv03.5-176', 'svp-051', 'mep-Museum'];
test('static links preserve ordered identities and remove unrelated path, search, and hash state', () => {
  const { url, count } = ChaseShare.createSnapshot('https://chase.example/other?q=old#old', ids);
  assert.equal(count, ids.length);
  assert.equal(url, 'https://chase.example/#share=v1&cards=sv03.5-176,svp-051,mep-Museum');
  assert.deepEqual(ChaseShare.read(url), ids);
  assert.equal(ChaseShare.read('https://chase.example/#other'), null);
  assert.equal(ChaseShare.read('https://chase.example/'), null);
});

test('a snapshot uses the app origin and discards other parts of the page address', () => {
  const { url } = ChaseShare.createSnapshot('http://127.0.0.1:5520/other?v=2#old', ['svp-051']);
  assert.equal(url, 'http://127.0.0.1:5520/#share=v1&cards=svp-051');
});

test('a snapshot fits the longest ordered prefix into the 2,000-character URL limit', () => {
  const base = 'https://chase.bifflo.com/';
  const cards = Array.from({ length: 20 }, (_, index) => `${index}-` + 'x'.repeat(94));
  const baseline = ChaseShare.createSnapshot(base, cards);
  assert.equal(ChaseShare.MAX_URL, 2000);
  assert.equal(baseline.count, cards.length);
  const padding = 2000 - baseline.url.length;
  const [first, ...rest] = cards;
  const exactCards = [first + 'x'.repeat(padding), ...rest];
  const exact = ChaseShare.createSnapshot(base, [...exactCards, 'short']);
  assert.equal(exact.url.length, 2000);
  assert.equal(exact.url, `${base}#share=v1&cards=${exactCards.join(',')}`);
  assert.equal(exact.count, cards.length);
  assert.deepEqual(ChaseShare.read(exact.url), exactCards);

  const longerCards = [exactCards[0] + 'x', ...rest];
  const oversizedURL = `${base}#share=v1&cards=${longerCards.join(',')}`;
  assert.equal(oversizedURL.length, 2001);
  assert.throws(() => ChaseShare.read(oversizedURL), ChaseShare.Error);
  const shorter = ChaseShare.createSnapshot(base, [...longerCards, 'short']);
  assert.equal(shorter.count, cards.length - 1);
  assert.deepEqual(ChaseShare.read(shorter.url), longerCards.slice(0, -1));
});

test('a snapshot can share more than 500 cards when their IDs fit the URL', () => {
  const cards = Array.from({ length: 501 }, (_, index) => index.toString(36));
  const { url, count } = ChaseShare.createSnapshot('https://chase.bifflo.com', cards);
  assert.equal(count, cards.length);
  assert.ok(url.length < ChaseShare.MAX_URL);
  assert.equal(url, `https://chase.bifflo.com/#share=v1&cards=${cards.join(',')}`);
  assert.deepEqual(ChaseShare.read(url), cards);
});

for (const invalid of [[], ['same', 'same'], ['https://evil.example/'], ['bad/id'], ['.'], ['..'], ['<script>'], ['bad id'], ['B2a-037'], ['P-B-001'], ['x'.repeat(198)]]) {
  test(`rejects unsafe or unsupported shared identities ${JSON.stringify(invalid)}`, () => {
    assert.throws(() => ChaseShare.createSnapshot('https://chase.example', invalid), ChaseShare.Error);
    assert.throws(() => ChaseShare.read('https://chase.example/#share=v1&cards=' + invalid.join(',')), ChaseShare.Error);
  });
}

for (const hash of ['share=v2&cards=svp-051', 'share=v1', 'share=v1&cards=svp-051&cards=svp-052',
  'share=v1&share=v1&cards=svp-051', 'share=v1&cards=svp-051&extra=1', 'share=v1&cards=%2Funsafe',
  'share=v1&cards=' + 'x,'.repeat(1100)]) {
  test(`rejects incomplete, ambiguous, or oversized payload ${hash.slice(0, 80)}`, () => {
    assert.throws(() => ChaseShare.read('https://chase.example/#' + hash), ChaseShare.Error);
  });
}

test('rejects a snapshot when not even the first card fits within the URL limit', () => {
  const oversizedOrigin = `https://${'a.'.repeat(990)}example`;
  assert.throws(() => ChaseShare.createSnapshot(oversizedOrigin, ['sv03.5-176']), ChaseShare.Error);
});
