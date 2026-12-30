import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createCards } from '../js/cards.js';
const DAY = 24 * 60 * 60 * 1000;
const cacheKey = 'chase-set-order:en';
// Model the /sets response sorted descending by full releaseDate, including multiple months in one year.
const sets = ['30th-c', 'september2025', 'march2025', 'base1'].map(id => ({ id }));
const card = (id, image = undefined) => ({ id, localId: id.slice(id.lastIndexOf('-') + 1), name: 'Bulbasaur', image });
const results = [card('base1-44'), card('march2025-166'), card('september2025-10'), card('september2025-002'),
  card('30th-c-1'), card('unknown-9'), card('other-1'), card('A1-001', 'https://assets.tcgdex.net/en/tcgp/A1/001')];
const expected = ['en:30th-c-1', 'en:september2025-002', 'en:september2025-10', 'en:march2025-166', 'en:base1-44', 'en:unknown-9', 'en:other-1'];
const ids = found => Array.from(found, item => item.id);

function app({ storage = new Map(), clock = { now: 1800000000000 }, getSets = () => Response.json(sets),
  getYears = () => new Response(null, { status: 503 }), storageFails = false, online = true } = {}) {
  const requests = [];
  class Clock extends Date { static now() { return clock.now; } }
  const context = {
    Date: Clock, URLSearchParams, AbortSignal, navigator: { onLine: online },
    localStorage: {
      getItem(key) { if (storageFails) throw new Error('Storage blocked'); return storage.get(key) ?? null; },
      setItem(key, value) { if (storageFails) throw new Error('Storage full'); storage.set(key, value); }
    },
    fetch: async (url, options) => {
      const parsed = new URL(url);
      requests.push(parsed);
      if (parsed.pathname.endsWith('/sets')) return getSets(parsed);
      if (parsed.pathname === '/v2/graphql') return getYears(options);
      assert.ok(parsed.pathname.endsWith('/cards'), 'No individual card or set details are requested');
      return Response.json(results);
    }
  };
  context.ChaseCards = createCards(context);
  return { cards: context.ChaseCards, requests, storage, clock, setRequests: () => requests.filter(url => url.pathname.endsWith('/sets')) };
}

test('search sorts by API set order, then natural collector number, keeping unknown sets last', async () => {
  const page = app();
  assert.deepEqual(ids(await page.cards.search('Bulbasaur')), expected);
  const [request] = page.setRequests();
  assert.equal(request.searchParams.get('sort:field'), 'releaseDate');
  assert.equal(request.searchParams.get('sort:order'), 'DESC');
  assert.equal(request.searchParams.get('cards.length'), 'gt:0');
  assert.equal(page.requests.length, 2);
});

test('set order survives reopening and is reused across searches for 24 hours', async () => {
  const first = app();
  await first.cards.search('Bulbasaur');
  await first.cards.search('Bulbasaur IR');
  assert.equal(first.setRequests().length, 1);
  const reopened = app({ storage: first.storage, clock: first.clock });
  assert.deepEqual(ids(await reopened.cards.search('Bulbasaur')), expected);
  reopened.clock.now += DAY - 1;
  await reopened.cards.search('Bulbasaur');
  assert.equal(reopened.setRequests().length, 0);
});

test('expired set order refreshes on search in both an open app and a reopened app', async () => {
  const page = app();
  await page.cards.search('Bulbasaur');
  page.clock.now += DAY;
  await page.cards.search('Bulbasaur');
  assert.equal(page.setRequests().length, 2);
  assert.equal(JSON.parse(page.storage.get(cacheKey)).updatedAt, page.clock.now);
  page.clock.now += DAY;
  const refreshedSets = [sets[2], sets[1], sets[0], sets[3]];
  const reopened = app({ storage: page.storage, clock: page.clock, getSets: () => Response.json(refreshedSets) });
  const found = ids(await reopened.cards.search('Bulbasaur'));
  assert.equal(found[0], 'en:30th-c-1', 'The current search uses the cached order');
  assert.equal(ids(await reopened.cards.search('Bulbasaur'))[0], 'en:march2025-166', 'Following searches use the refreshed catalog');
  assert.equal(reopened.setRequests().length, 1);
  assert.deepEqual(JSON.parse(page.storage.get(cacheKey)).ids, refreshedSets.map(set => set.id));
});

test('failed refreshes keep stale set order and do not block card search without a cache', async () => {
  const first = app();
  await first.cards.search('Bulbasaur');
  const stored = first.storage.get(cacheKey);
  first.clock.now += DAY;
  const offlineSets = () => { throw new Error('Set service unavailable'); };
  const reopened = app({ storage: first.storage, clock: first.clock, getSets: offlineSets });
  assert.deepEqual(ids(await reopened.cards.search('Bulbasaur')), expected);
  assert.equal(first.storage.get(cacheKey), stored, 'Failed refresh must not replace the last usable cache');
  const noCache = app({ getSets: () => new Response('Unavailable', { status: 503 }) });
  assert.deepEqual(ids(await noCache.cards.search('Bulbasaur')), results.slice(0, -1).map(item => `en:${item.id}`));
});

test('a held daily catalog refresh cannot delay results when an older catalog exists', async () => {
  const first = app();
  await first.cards.search('Bulbasaur');
  first.clock.now += DAY;
  let release;
  const page = app({ storage: first.storage, clock: first.clock,
    getSets: () => new Promise(resolve => { release = resolve; }) });
  assert.deepEqual(ids(await page.cards.search('Bulbasaur')), expected);
  assert.deepEqual(ids(await page.cards.search('Bulbasaur IR')), expected);
  assert.equal(page.setRequests().length, 1, 'Concurrent background refreshes are shared');
  release(Response.json([...sets].reverse()));
  await page.cards.sets();
  assert.equal(ids(await page.cards.search('Bulbasaur'))[0], 'en:base1-44');
});

test('invalid saved or fetched set lists never replace usable ordering', async () => {
  const clock = { now: 1800000000000 };
  for (const invalid of ['broken JSON', JSON.stringify({ updatedAt: clock.now, ids: [] }),
    JSON.stringify({ updatedAt: clock.now, ids: ['base1', 'base1'] }),
    JSON.stringify({ updatedAt: clock.now + DAY, ids: ['base1'] }),
    JSON.stringify({ updatedAt: 'yesterday', ids: ['base1'] })]) {
    const page = app({ clock, storage: new Map([[cacheKey, invalid]]) });
    assert.deepEqual(ids(await page.cards.search('Bulbasaur')), expected);
    assert.equal(page.setRequests().length, 1);
  }
  const first = app();
  await first.cards.search('Bulbasaur');
  first.clock.now += DAY;
  for (const invalid of [[], [{ id: null }], [{ id: 'base1' }, { id: 'base1' }], { error: 'bad response' }]) {
    const page = app({ storage: first.storage, clock: first.clock, getSets: () => Response.json(invalid) });
    assert.deepEqual(ids(await page.cards.search('Bulbasaur')), expected);
  }
});

test('concurrent searches share set loading and aborting one does not break the next', async () => {
  let finishSets;
  const page = app({ getSets: () => new Promise(resolve => { finishSets = resolve; }) });
  const controller = new AbortController();
  const first = page.cards.search('Bulbasaur', controller.signal);
  const canceled = assert.rejects(first, { name: 'AbortError' });
  const second = page.cards.search('Bulbasaur IR');
  assert.equal(page.setRequests().length, 1);
  controller.abort();
  finishSets(Response.json(sets));
  await canceled;
  assert.deepEqual(ids(await second), expected);
  assert.equal(page.setRequests().length, 1);
});

test('search and set ordering always use English, including obsolete language arguments', async () => {
  const page = app();
  await page.cards.search('Bulbasaur');
  await page.cards.search('Bulbasaur', undefined, 'ja');
  await page.cards.search('Bulbasaur', undefined, 'id');
  await page.cards.search('Bulbasaur');
  assert.deepEqual(page.setRequests().map(url => url.pathname), ['/v2/en/sets']);
  assert.ok(page.requests.every(url => url.pathname.startsWith('/v2/en/')));
  assert.deepEqual([...page.storage.keys()], [cacheKey]);
});

test('unavailable local storage still sorts searches and reuses the in-memory list', async () => {
  const page = app({ storageFails: true });
  assert.deepEqual(ids(await page.cards.search('Bulbasaur')), expected);
  assert.deepEqual(ids(await page.cards.search('Bulbasaur')), expected);
  assert.equal(page.setRequests().length, 1);
});

test('set explorer adds release years in bulk, preserving daily catalog order and excluding Pocket', async () => {
  const catalog = [
    { id: 'A1', name: 'Pocket' },
    { id: 'sv03.5', name: '151', cardCount: { total: 207, official: 165 } },
    { id: 'base1', name: 'Base Set' },
    { id: 'unknown', name: 'Unknown Date' }
  ];
  let yearRequests = 0;
  let yearsAvailable = true;
  const page = app({ getSets: () => Response.json(catalog), getYears: options => {
    yearRequests++;
    assert.equal(options.method, 'POST');
    assert.equal(JSON.parse(options.body).query, '{ sets { id releaseDate } }');
    if (!yearsAvailable) return Response.json({ errors: [{ message: 'Unavailable' }], data: { sets: null } });
    return Response.json({ data: { sets: [
      { id: 'base1', releaseDate: '1999-01-01' }, { id: 'sv03.5', releaseDate: '2023-09-22' },
      { id: 'A1', releaseDate: '2024-10-30' }, { id: 'unknown', releaseDate: 'unknown' }
    ] } });
  } });
  await page.cards.search('Bulbasaur');
  assert.equal(yearRequests, 0, 'Search needs only the existing REST catalog');
  const expected = [
    { id: 'sv03.5', name: '151', releaseYear: 2023 },
    { id: 'base1', name: 'Base Set', releaseYear: 1999 },
    { id: 'unknown', name: 'Unknown Date', releaseYear: null }
  ];
  const catalogs = await Promise.all([page.cards.sets(), page.cards.sets()]);
  assert.deepEqual(catalogs, [expected, expected]);
  assert.equal(yearRequests, 1, 'Concurrent opens share the bulk date request');
  assert.equal(page.setRequests().length, 1, 'Opening the explorer reuses search catalog data');
  const offline = app({ storage: page.storage, clock: page.clock, online: false });
  assert.deepEqual(offline.cards.cachedSets, expected);
  page.clock.now += DAY;
  assert.deepEqual(await offline.cards.sets(), expected);
  assert.equal(offline.requests.length, 0, 'Cached years are available offline even after expiration');
  yearsAvailable = false;
  assert.deepEqual(await page.cards.sets(), expected, 'Failed date refresh preserves known years');
  assert.equal(yearRequests, 2);
  assert.equal(page.setRequests().length, 2);
});

test('a release date outage preserves cached names and order for sets without years', async () => {
  const clock = { now: 1800000000000 };
  const storage = new Map([[cacheKey, JSON.stringify({ updatedAt: clock.now,
    ids: ['sv03.5'], sets: [{ id: 'sv03.5', name: '151', cardCount: 207 }] })]]);
  const page = app({ clock, storage, getSets: () => { throw new Error('Unavailable'); } });
  assert.deepEqual(await page.cards.sets(), [{ id: 'sv03.5', name: '151', releaseYear: null }]);
  assert.equal(JSON.parse(storage.get(cacheKey)).sets[0].name, '151');
});

test('set catalog excludes empty sets via API filter, falls back if unsupported, and drops zero-count sets', async () => {
  const withEmpty = [
    { id: 'sv03.5', name: '151', cardCount: { total: 207, official: 165 } },
    { id: 'zero', name: 'Zero Cards', cardCount: { total: 0, official: 0 } },
    { id: 'sp', name: 'Sample', cardCount: { total: 10, official: 10 } }
  ];
  const filtered = app({
    getSets: url => Response.json(url.searchParams.get('cards.length') === 'gt:0'
      ? withEmpty.filter(set => set.id !== 'sp' && set.id !== 'zero') : withEmpty)
  });
  assert.deepEqual(await filtered.cards.sets(undefined, { includeYears: false }), [
    { id: 'sv03.5', name: '151', releaseYear: null }
  ]);
  assert.equal(filtered.setRequests().length, 1);
  assert.equal(filtered.setRequests()[0].searchParams.get('cards.length'), 'gt:0');

  const fallback = app({
    getSets: url => Response.json(url.searchParams.has('cards.length') ? [] : withEmpty)
  });
  assert.deepEqual(await fallback.cards.sets(undefined, { includeYears: false }), [
    { id: 'sv03.5', name: '151', releaseYear: null },
    { id: 'sp', name: 'Sample', releaseYear: null }
  ]);
  assert.deepEqual(fallback.setRequests().map(url => url.searchParams.get('cards.length')), ['gt:0', null]);

  for (const status of [400, 422]) {
    const rejected = app({
      getSets: url => url.searchParams.has('cards.length')
        ? new Response('Invalid filter', { status })
        : Response.json(withEmpty)
    });
    assert.deepEqual(await rejected.cards.sets(undefined, { includeYears: false }), [
      { id: 'sv03.5', name: '151', releaseYear: null },
      { id: 'sp', name: 'Sample', releaseYear: null }
    ]);
    assert.deepEqual(rejected.setRequests().map(url => url.searchParams.get('cards.length')), ['gt:0', null]);
  }

  const outage = app({
    getSets: () => new Response('Unavailable', { status: 503 })
  });
  assert.deepEqual(await outage.cards.sets(undefined, { includeYears: false }), []);
  assert.equal(outage.setRequests().length, 1);
});
