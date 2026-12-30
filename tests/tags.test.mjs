import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChaseCards, sameValue } from '../js/cards.js';
import { collectionLists, hasCustomTags, matchesTag, noteTags } from '../js/tags.js';

test('tags module parses Unicode/emoji hashtags, reserves untagged, and memoizes collection lists', () => {
  assert.deepEqual([...noteTags('Want #Trade #🔥 #untagged foo#bar ##skip #trade')], ['trade', '🔥']);
  const items = [
    { id: 'en:a', note: '#trade #komiya' },
    { id: 'en:b', note: '#komiya' },
    { id: 'en:c', note: 'plain note' }
  ];
  assert.equal(hasCustomTags(items), true);
  assert.equal(matchesTag(items[0], 'trade'), true);
  assert.equal(matchesTag(items[2], 'untagged'), true);
  const first = collectionLists(items);
  assert.deepEqual(first, [['', 3], ['komiya', 2], ['trade', 1], ['untagged', 1]]);
  assert.equal(collectionLists(items), first, 'Repeated reads for the same collection array reuse the memoized list');
  const next = items.slice(0, 2);
  assert.notEqual(collectionLists(next), first);
  assert.deepEqual(collectionLists(next), [['', 2], ['komiya', 2], ['trade', 1]]);
});

test('ChaseCards.validId and sameValue handle supported identities and structural card comparison', () => {
  assert.equal(ChaseCards.validId('sv03.5-176'), true);
  assert.equal(ChaseCards.validId('A1-037'), false);
  assert.equal(ChaseCards.validId('bad/id'), false);
  assert.equal(ChaseCards.validId('x'.repeat(198)), false);
  const card = { id: 'sv03.5-176', tcgplayerPrice: { amount: 12, productId: 101, updated: null }, dexIds: [61] };
  assert.equal(sameValue(card, { dexIds: [61], id: 'sv03.5-176', tcgplayerPrice: { productId: 101, amount: 12, updated: null }, extra: undefined }), true);
  assert.equal(sameValue(card, { ...card, tcgplayerPrice: { ...card.tcgplayerPrice, amount: 13 } }), false);
  assert.equal(sameValue(card, { ...card, dexIds: [61, 62] }), false);
});
