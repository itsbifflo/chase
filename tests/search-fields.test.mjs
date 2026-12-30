import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createCards } from '../js/cards.js';
const DAY = 24 * 60 * 60 * 1000;
const cacheKey = 'chase-set-order:en';
const catalog = [
  { id: 'sv03.5', name: '151' }, { id: 'sv08', name: 'Surging Sparks' },
  { id: 'swsh12tg', name: 'Silver Tempest Trainer Gallery' }, { id: 'base1', name: 'Base Set' }
];
const card = (id, name, illustrator, rarity = 'Illustration rare') => ({
  id, name, illustrator, rarity, localId: id.slice(id.lastIndexOf('-') + 1),
  image: 'https://assets.tcgdex.net/en/test/' + id,
  set: { id: id.slice(0, id.lastIndexOf('-')) }
});
const fixtures = [card('sv03.5-176', 'Poliwhirl', 'Gemi'), card('sv03.5-061', 'Poliwhirl', 'Gemi', 'Common'),
  card('sv08-238', 'Pikachu ex', 'Gemi', 'Special illustration rare'),
  card('swsh12tg-TG10', 'Pikachu', 'Tomokazu Komiya', 'Full Art Trainer'),
  card('base1-58', 'Pikachu', 'Mitsuhiro Arita', 'Common'), card('A1-176', 'Poliwhirl', 'Gemi')];
const ids = items => Array.from(items, item => item.card.id);

function app({ storage = new Map(), sets = catalog, clock = { now: 1800000000000 }, failSets = false } = {}) {
  const requests = [];
  class Clock extends Date { static now() { return clock.now; } }
  const context = {
    URLSearchParams, AbortSignal, Date: Clock,
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async url => {
      const parsed = new URL(url);
      requests.push(parsed);
      if (parsed.pathname.endsWith('/sets')) {
        if (failSets) throw new Error('Set list unavailable');
        return Response.json(sets);
      }
      assert.equal(parsed.pathname, '/v2/en/cards', 'Search must not fetch individual card details');
      const p = parsed.searchParams;
      const match = (value, filter) => !filter || (filter.startsWith('eq:')
        ? filter.slice(3).split('|').includes(value) : String(value || '').toLowerCase().includes(filter.toLowerCase()));
      return Response.json(fixtures.filter(card => match(card.name, p.get('name')) && match(card.id, p.get('id')) &&
        match(card.localId, p.get('localId')) && match(card.illustrator, p.get('illustrator')) &&
        match(card.rarity, p.get('rarity')) && match(card.set.id, p.get('set.id')) &&
        (!p.has('set') || match(card.set.id, p.get('set')) || match(sets.find(set => set.id === card.set.id)?.name, p.get('set')))));
    }
  };
  context.ChaseCards = createCards(context);
  return { cards: context.ChaseCards, requests, storage, clock, sets,
    searches: () => requests.filter(url => url.pathname.endsWith('/cards')),
    setRequests: () => requests.filter(url => url.pathname.endsWith('/sets')) };
}

test('parses quoted set/artist filters, exact IDs, and existing shortcuts in any order', () => {
  const { cards } = app();
  const parse = query => JSON.parse(JSON.stringify(cards.parse(query)));
  assert.deepEqual(parse('poliwhirl set:151 IR #0176/165'), {
    name: 'poliwhirl', localId: '176', groups: ['ir'], set: '151'
  });
  assert.deepEqual(parse('SeT:"Surging Sparks" artist:"Tomokazu Komiya" SIR pikachu'), {
    name: 'pikachu', localId: '', groups: ['sir'], set: 'Surging Sparks', artist: 'Tomokazu Komiya'
  });
  assert.equal(parse('artist:' + JSON.stringify('Artist "Name" \\ Studio')).artist, 'Artist "Name" \\ Studio');
  for (const query of ['sv03.5-176', 'id:sv03.5-176', 'en:sv03.5-176']) assert.equal(parse(query).id, 'sv03.5-176');
  assert.equal(parse('ho-oh').name, 'ho-oh');
  assert.equal(parse('porygon-z').name, 'porygon-z');
  for (const query of ['set:', 'artist:""', 'id:bad/id', 'artist:"unfinished']) assert.throws(() => cards.parse(query));
});

test('ID search rejects partial matches and Pocket while artist search uses one card-list request', async () => {
  const page = app();
  assert.deepEqual(ids(await page.cards.search('sv03.5-176')), ['sv03.5-176']);
  assert.deepEqual(ids(await page.cards.search('id:SV03.5-176')), ['sv03.5-176']);
  assert.deepEqual(ids(await page.cards.search('sv03.5-17')), []);
  assert.deepEqual(ids(await page.cards.search('A1-176')), []);
  const before = page.searches().length;
  assert.deepEqual(ids(await page.cards.search('artist:"tomokazu komiya"')), ['swsh12tg-TG10']);
  assert.equal(page.searches().length, before + 1);
  assert.equal(page.searches().at(-1).searchParams.get('illustrator'), 'tomokazu komiya');
  assert.equal(page.setRequests().length, 1);
});

test('set names and IDs resolve from the daily list and constrain every shortcut branch', async () => {
  const page = app();
  const found = await page.cards.search('set:151');
  assert.deepEqual(ids(found), ['sv03.5-061', 'sv03.5-176']);
  assert.equal(found[0].card.setName, '151', 'Brief results reuse cached set names');
  assert.equal(page.searches().at(-1).searchParams.get('set.id'), 'eq:sv03.5');
  assert.deepEqual(ids(await page.cards.search('poliwhirl set:SV03.5 artist:Gemi ART')), ['sv03.5-176']);
  assert.deepEqual(ids(await page.cards.search('set:151 TG')), []);
  assert.deepEqual(ids(await page.cards.search('set:"Silver Tempest Trainer Gallery" ART')), ['swsh12tg-TG10']);
  assert.deepEqual(ids(await page.cards.search('set:"surging sparks" SIR')), ['sv08-238']);
  assert.equal(page.setRequests().length, 1);
});

test('new set names become searchable after the usual refresh and survive reopening', async () => {
  const page = app({ sets: [...catalog] });
  await page.cards.search('set:151');
  page.sets.unshift({ id: 'brandnew', name: 'Brand New Expansion' });
  page.clock.now += DAY;
  await page.cards.search('set:"brand new expansion"');
  assert.equal(page.searches().at(-1).searchParams.get('set'), 'brand new expansion', 'Unknown cached sets use the API filter immediately');
  await page.cards.search('set:"brand new expansion"');
  assert.equal(page.searches().at(-1).searchParams.get('set.id'), 'eq:brandnew');
  assert.equal(page.setRequests().length, 2);
  const reopened = app({ storage: page.storage, clock: page.clock });
  await reopened.cards.search('set:"brand new expansion"');
  assert.equal(reopened.searches().at(-1).searchParams.get('set.id'), 'eq:brandnew');
  assert.equal(reopened.setRequests().length, 0);
});

test('an explorer selection retains its exact set ID behind a quoted display name', async () => {
  const page = app({ sets: [{ id: 'sv03.5', name: 'Same Name' }, { id: 'base1', name: 'Same Name' }] });
  assert.deepEqual(ids(await page.cards.search('set:"Same Name"')), ['sv03.5-061', 'sv03.5-176', 'base1-58']);
  assert.deepEqual(ids(await page.cards.search('set:"Same Name"', undefined, { setId: 'base1' })), ['base1-58']);
  assert.equal(page.searches().at(-1).searchParams.get('set.id'), 'eq:base1');
  assert.deepEqual(ids(await page.cards.search('set:"Same Name"', undefined, { setId: 'sv03.5' })), ['sv03.5-061', 'sv03.5-176']);
});

test('retired ID-only caches refresh and unavailable set lists use server matching', async () => {
  const clock = { now: 1800000000000 };
  const storage = new Map([[cacheKey, JSON.stringify({ updatedAt: clock.now, ids: catalog.map(set => set.id) })]]);
  const refreshed = app({ storage, clock });
  assert.deepEqual(ids(await refreshed.cards.search('set:151')), ['sv03.5-061', 'sv03.5-176']);
  assert.equal(refreshed.setRequests().length, 1);
  assert.equal(refreshed.searches().at(-1).searchParams.get('set.id'), 'eq:sv03.5');
  const outage = app({ failSets: true });
  assert.deepEqual(ids(await outage.cards.search('set:151')), ['sv03.5-176', 'sv03.5-061']);
  assert.equal(outage.searches().length, 1);
});

test('existing detail requests retain artist, rarity, and the official printed count; old saved cards remain valid', async () => {
  const requests = [];
  const context = { URLSearchParams, AbortSignal, fetch: async url => {
    requests.push(url);
    return Response.json({ ...fixtures[0], set: { id: 'sv03.5', name: '151', cardCount: { official: 165, total: 207 } } });
  } };
  context.ChaseCards = createCards(context);
  const cards = context.ChaseCards;
  const old = { id: 'sv03.5-176', language: 'en', name: 'Poliwhirl', localId: '176', image: null, setName: '151', tcgplayerPrice: null };
  assert.equal(cards.valid(old), true);
  const detailed = await cards.detail(old);
  assert.equal(detailed.artist, 'Gemi');
  assert.equal(detailed.rarity, 'Illustration rare');
  assert.equal(detailed.setId, 'sv03.5');
  assert.equal(detailed.setOfficialCount, 165);
  assert.equal(requests.length, 1);
  assert.equal(cards.valid(detailed), true);
  assert.equal(cards.valid({ ...detailed, artist: {} }), false);
  assert.equal(cards.valid({ ...detailed, rarity: {} }), false);
  assert.equal(cards.valid({ ...detailed, setOfficialCount: -1 }), false);
});
