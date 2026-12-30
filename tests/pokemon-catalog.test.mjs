import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPokemon } from '../js/pokemon.js';
const STORE = 'chase-pokemon-catalog:en';
const DAY = 24 * 60 * 60 * 1000;
const csv = rows => 'pokemon_species_id,local_language_id,name,genus\r\n' + rows.join('\r\n') + '\r\n';
const futureNames = csv(['1,9,Bulbasaur,Seed Pokémon', '1030,1,Japanese name,Other',
  '1030,9,"Futuré, Mon","A ""quoted"" genus"']);

function catalog({ stored, fetch, offline = false, storageUnavailable = false } = {}) {
  let now = Date.now();
  const storage = new Map(stored ? [[STORE, JSON.stringify(stored)]] : []), calls = [];
  const navigator = { onLine: !offline };
  const context = {
    navigator, AbortSignal, Date: { now: () => now },
    localStorage: {
      getItem: key => { if (storageUnavailable) throw new Error('Storage unavailable'); return storage.get(key) || null; },
      setItem: (key, value) => { if (storageUnavailable) throw new Error('Storage unavailable'); storage.set(key, value); }
    },
    fetch: async (url, options) => {
      calls.push(url);
      assert.equal(options.cache, 'no-cache');
      assert.equal(options.credentials, 'omit');
      return fetch ? fetch(url) : url.endsWith('/dex-ids') ? Response.json([1, 1030]) : new Response(futureNames);
    }
  };
  context.ChasePokemon = createPokemon(context);
  return { api: context.ChasePokemon, calls, navigator, storage, advance: time => { now += time; } };
}

test('live IDs and English CSV names add future species, refresh daily, and coalesce callers', async () => {
  const c = catalog();
  assert.equal(c.api.ids.length, 0);
  const first = c.api.refresh();
  assert.equal(c.api.refresh(), first);
  assert.equal(await first, true);
  assert.equal(c.calls.length, 2);
  assert.equal(c.api.ids.length, 2, 'Sparse future IDs do not manufacture intermediate species');
  assert.ok(c.api.ids.includes(1030));
  assert.equal(c.api.species({ name: 'Futuré, Mon ex' }).id, 1030);
  assert.equal(c.api.species({ dexIds: [1030] }).name, 'Futuré, Mon');
  assert.equal(await c.api.refresh(), false);
  c.advance(DAY - 1);
  await c.api.refresh();
  assert.equal(c.calls.length, 2);
  c.advance(1);
  assert.equal(await c.api.refresh(), false, 'Unchanged daily data does not redraw the info sheet');
  assert.equal(c.calls.length, 4);
});

test('the explorer catalog is ordered by national number and exposes canonical names, searches and sprites', async () => {
  const c = catalog();
  await c.api.refresh();
  assert.deepEqual(Array.from(c.api.catalog, item => ({ ...item })), [
    { id: 1, name: 'Bulbasaur', query: 'Bulbasaur ', sprite: 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/1.png' },
    { id: 1030, name: 'Futuré, Mon', query: 'Futuré, Mon ', sprite: 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/1030.png' }
  ]);
  const firstSnapshot = c.api.catalog;
  assert.equal(c.api.catalog, firstSnapshot, 'Unchanged species names reuse the memoized catalog array');
  const offline = catalog({ stored: JSON.parse(c.storage.get(STORE)), offline: true });
  assert.equal(offline.api.catalog[1].name, 'Futuré, Mon');
  assert.equal(offline.calls.length, 0);
});

test('a refreshed catalog is restored synchronously offline and retains species if an upstream list shrinks', async () => {
  const c = catalog();
  await c.api.refresh();
  const stored = JSON.parse(c.storage.get(STORE));
  const offline = catalog({ stored, offline: true });
  assert.equal(offline.api.species({ name: 'Futuré, Mon' }).id, 1030);
  assert.ok(offline.api.ids.includes(1030));
  assert.equal(await offline.api.refresh(), false);
  assert.equal(offline.calls.length, 0);
  const later = catalog({ stored, fetch: async url => url.endsWith('/dex-ids') ? Response.json([1]) : new Response(csv(['1,9,Bulbasaur,Seed'])) });
  later.advance(DAY);
  await later.api.refresh();
  assert.ok(later.api.ids.includes(1030));
  assert.equal(later.api.species({ name: 'Futuré, Mon' }).id, 1030);
});

test('each source can succeed independently and only failed sources retry before the daily expiry', async () => {
  let failNames = true;
  const c = catalog({ fetch: async url => {
    if (url.endsWith('/dex-ids')) return Response.json([1, 1030]);
    if (failNames) throw new Error('Offline');
    return new Response(futureNames);
  } });
  assert.equal(await c.api.refresh(), true);
  assert.ok(c.api.ids.includes(1030));
  assert.equal(c.api.species({ name: 'Futuré, Mon' }), null);
  assert.equal(c.api.species({ name: 'Futuré, Mon ex', dexIds: [1030] }).name, 'Futuré, Mon');
  failNames = false;
  assert.equal(await c.api.refresh(), true);
  assert.equal(c.calls.filter(url => url.endsWith('/dex-ids')).length, 1);
  assert.equal(c.api.species({ name: 'Futuré, Mon' }).id, 1030);

  const namesOnly = catalog({ fetch: async url => url.endsWith('/dex-ids') ? new Response('', { status: 503 }) : new Response(futureNames) });
  await namesOnly.api.refresh();
  assert.ok(namesOnly.api.ids.includes(1030), 'The sprite source can discover a species ahead of TCGdex');
});

test('invalid responses and corrupt stored values cannot populate the catalog', async () => {
  const invalidIDs = [[], [1, 1], [0], [1.5], ['25'], [10001], {}];
  const invalidNames = ['', '<html>error</html>', csv(['1,9,Bulbasaur,Seed', '1,9,Duplicate,Seed']),
    csv(['10001,9,Invalid,Seed']), csv(['1030,9,"Unfinished,Seed']), csv(['1030,9,"Bad\nname",Seed'])];
  for (let i = 0; i < Math.max(invalidIDs.length, invalidNames.length); i++) {
    const c = catalog({ stored: { ids: { updatedAt: Date.now(), values: [10001] }, names: { updatedAt: Date.now(), values: [[1030, '']] } },
      fetch: async url => url.endsWith('/dex-ids') ? Response.json(invalidIDs[i % invalidIDs.length]) : new Response(invalidNames[i % invalidNames.length]) });
    assert.equal(await c.api.refresh(), false);
    assert.equal(c.api.ids.length, 0);
    assert.equal(c.api.species({ name: 'Pikachu' }), null);
  }
});

test('a first launch offline has no bundled species but can identify a card with a Pokédex ID', async () => {
  const c = catalog({ offline: true });
  assert.equal(await c.api.refresh(), false);
  assert.equal(c.calls.length, 0);
  assert.equal(c.api.ids.length, 0);
  assert.equal(c.api.species({ name: 'Pikachu ex' }), null);
  assert.equal(c.api.species({ name: 'Pikachu ex', dexIds: [25] }).name, 'Pikachu');
});

test('unavailable browser storage keeps successful data in memory without repeated network requests', async () => {
  const c = catalog({ storageUnavailable: true });
  assert.equal(await c.api.refresh(), true);
  assert.equal(c.api.species({ name: 'Futuré, Mon' }).id, 1030);
  await c.api.refresh();
  assert.equal(c.calls.length, 2);
});

test('partial concurrent refreshes across tabs merge into localStorage instead of erasing each other', async () => {
  const shared = new Map();
  let releaseIds;
  const makeTab = fetch => {
    const ctx = {
      navigator: { onLine: true },
      AbortSignal,
      Date,
      localStorage: {
        getItem: key => shared.get(key) || null,
        setItem: (key, value) => shared.set(key, value)
      },
      fetch
    };
    return createPokemon(ctx);
  };
  const tabA = makeTab(async url => {
    if (url.endsWith('/dex-ids')) {
      await new Promise(resolve => { releaseIds = resolve; });
      return Response.json([1, 1030]);
    }
    throw new Error('Names failed in tab A');
  });
  const tabB = makeTab(async url => {
    if (url.endsWith('/dex-ids')) throw new Error('IDs failed in tab B');
    return new Response(futureNames);
  });
  const refreshA = tabA.refresh();
  await tabB.refresh();
  releaseIds();
  await refreshA;
  const stored = JSON.parse(shared.get(STORE));
  assert.deepEqual(stored.ids.values, [1, 1030]);
  assert.equal(stored.names.values.length, 2);
});
