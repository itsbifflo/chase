import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCards } from '../js/cards.js';
import { createPokemon } from '../js/pokemon.js';
import { buildSuggestions } from '../js/suggestions.js';

const fixtureNames = [
  [4, 'Charmander'], [5, 'Charmeleon'], [6, 'Charizard'],
  [25, 'Pikachu'], [26, 'Raichu'], [29, 'Nidoran♀'], [32, 'Nidoran♂'],
  [46, 'Paras'], [47, 'Parasect'], [83, 'Farfetch’d'], [122, 'Mr. Mime'],
  [137, 'Porygon'], [150, 'Mewtwo'], [151, 'Mew'], [172, 'Pichu'],
  [233, 'Porygon2'], [250, 'Ho-Oh'], [417, 'Pachirisu'], [439, 'Mime Jr.'],
  [474, 'Porygon-Z'], [484, 'Palkia'], [504, 'Patrat'], [536, 'Palpitoad'],
  [669, 'Flabébé'], [674, 'Pancham'], [731, 'Pikipek'], [772, 'Type: Null'],
  [785, 'Tapu Koko'], [786, 'Tapu Lele'], [866, 'Mr. Rime'],
  [987, 'Flutter Mane'], [1006, 'Iron Valiant']
];

const fixtureSets = [
  { id: 'sv08.5', name: 'Prismatic Evolutions', releaseYear: 2025 },
  { id: 'sv08', name: 'Surging Sparks', releaseYear: 2024 },
  { id: 'sv04.5', name: 'Paldean Fates', releaseYear: 2024 },
  { id: 'sv04', name: 'Paradox Rift', releaseYear: 2023 },
  { id: 'sv03.5', name: '151', releaseYear: 2023 },
  { id: 'sv03', name: 'Obsidian Flames', releaseYear: 2023 },
  { id: 'sv02', name: 'Paldea Evolved', releaseYear: 2023 },
  { id: 'sv01', name: 'Scarlet & Violet', releaseYear: 2023 },
  { id: 'swsh6', name: 'Chilling Reign', releaseYear: 2021 },
  { id: 'swsh4.5', name: 'Shining Fates', releaseYear: 2021 },
  { id: 'sm115', name: 'Hidden Fates', releaseYear: 2019 },
  { id: 'xy12', name: 'Evolutions', releaseYear: 2016 },
  { id: 'ex8', name: 'EX Deoxys', releaseYear: 2005 },
  { id: 'ex1', name: 'EX Ruby & Sapphire', releaseYear: 2003 },
  { id: 'base4', name: 'Base Set 2', releaseYear: 2000 },
  { id: 'base1', name: 'Base Set', releaseYear: 1999 },
];

async function seededCatalog() {
  const csv = 'pokemon_species_id,local_language_id,name,genus\n' +
    fixtureNames.map(([id, name]) => `${id},9,${name},Fixture`).join('\n');
  const storage = new Map();
  const api = createPokemon({
    navigator: { onLine: true },
    AbortSignal,
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    fetch: async url => url.endsWith('/dex-ids') ? Response.json(fixtureNames.map(([id]) => id)) : new Response(csv)
  });
  await api.refresh();
  return { pokemon: api.catalog, sets: fixtureSets };
}

test('Pokémon ranking, normalization, and trailing spaces work as expected', async () => {
  const catalogs = await seededCatalog();
  const suggest = (query, limit) => buildSuggestions(query, { ...catalogs, limit });
  assert.deepEqual(suggest('mew').map(item => item.name), ['Mew', 'Mewtwo']);
  assert.deepEqual(suggest('char').map(item => item.name), ['Charmander', 'Charmeleon', 'Charizard']);
  assert.deepEqual(suggest('mime').map(item => item.name), ['Mime Jr.', 'Mr. Mime']);
  assert.deepEqual(suggest('chu').map(item => item.name), ['Pikachu', 'Raichu', 'Pichu']);
  assert.deepEqual(suggest('mane').map(item => item.name), ['Flutter Mane']);
  assert.deepEqual(suggest('pi', 3).map(item => item.name), ['Pikachu', 'Pichu', 'Pikipek']);

  assert.deepEqual(suggest('flabebe').map(item => item.name), ['Flabébé']);
  assert.deepEqual(suggest('farfetchd').map(item => item.name), ['Farfetch’d']);
  assert.deepEqual(suggest("farfetch'd").map(item => item.name), ['Farfetch’d']);
  assert.deepEqual(suggest('hooh').map(item => item.name), ['Ho-Oh']);
  assert.deepEqual(suggest('ho-oh').map(item => item.name), ['Ho-Oh']);
  assert.deepEqual(suggest('porygonz').map(item => item.name), ['Porygon-Z']);
  assert.deepEqual(suggest('porygon2').map(item => item.name), ['Porygon2']);
  assert.deepEqual(suggest('type null').map(item => item.name), ['Type: Null']);
  assert.deepEqual(suggest('nidoran f').map(item => item.name), ['Nidoran♀']);
  assert.deepEqual(suggest('nidoran♀').map(item => item.name), ['Nidoran♀']);
  assert.deepEqual(suggest('nidoran m').map(item => item.name), ['Nidoran♂']);
  assert.deepEqual(suggest('nidoran♂').map(item => item.name), ['Nidoran♂']);

  assert.deepEqual(suggest('Pikachu '), []);
  assert.deepEqual(suggest('Mew '), []);
  assert.deepEqual(suggest('Mr. Mime '), []);
  assert.deepEqual(suggest('Mr. ').map(item => item.name), ['Mr. Mime', 'Mr. Rime']);
  assert.deepEqual(suggest('Tapu ').map(item => item.name), ['Tapu Koko', 'Tapu Lele']);
  assert.deepEqual(suggest('Nidoran ').map(item => item.name), ['Nidoran♀', 'Nidoran♂']);
});

test('set matching ranks exact, prefix, word-prefix, ID, and explicit set: filters newest first', async () => {
  const catalogs = await seededCatalog();
  const suggest = (query, limit) => buildSuggestions(query, { ...catalogs, limit });
  assert.deepEqual(suggest('151').map(item => [item.kind, item.name, item.value]), [
    ['set', '151', 'set:"151"']
  ]);
  assert.deepEqual(suggest('surging').map(item => [item.kind, item.name, item.value]), [
    ['set', 'Surging Sparks', 'set:"Surging Sparks"']
  ]);
  assert.deepEqual(suggest('fates').map(item => item.name), ['Paldean Fates', 'Shining Fates', 'Hidden Fates']);
  assert.deepEqual(suggest('evolutions').map(item => item.name), ['Evolutions', 'Prismatic Evolutions']);
  assert.deepEqual(suggest('sv03.5').map(item => item.name), ['151']);
  assert.deepEqual(suggest('set:sv03').map(item => item.name), ['Obsidian Flames', '151']);
  assert.deepEqual(suggest('set:s').map(item => item.name), ['Surging Sparks', 'Scarlet & Violet', 'Shining Fates']);
  assert.deepEqual(suggest('set:"s').map(item => item.name), ['Surging Sparks', 'Scarlet & Violet', 'Shining Fates']);
  assert.deepEqual(suggest('set:"sv03'), []);
  const withIdCollision = [{ id: 'ex16', name: 'Power Keepers', releaseYear: 2007 }, ...catalogs.sets];
  assert.deepEqual(buildSuggestions('set:ex', { ...catalogs, sets: withIdCollision }).map(item => item.name),
    ['EX Deoxys', 'EX Ruby & Sapphire', 'Power Keepers']);
  assert.deepEqual(suggest('set:surg').map(item => item.value), ['set:"Surging Sparks"']);
  assert.deepEqual(suggest('set:"Surging').map(item => item.value), ['set:"Surging Sparks"']);
  assert.deepEqual(suggest('set:1').map(item => item.name), ['151']);
  assert.deepEqual(suggest('Surging ').map(item => item.name), ['Surging Sparks']);
  assert.deepEqual(suggest('Surging Sparks '), []);
  assert.deepEqual(suggest('set:"151"'), []);
});

test('mixed queries balance Pokémon and sets cleanly without section headers', async () => {
  const catalogs = await seededCatalog();
  const suggest = (query, limit) => buildSuggestions(query, { ...catalogs, limit });
  const pa = suggest('pa', 8);
  assert.equal(pa.length, 8);
  assert.deepEqual(pa.filter(item => item.kind === 'pokemon').map(item => item.name), [
    'Paras', 'Parasect', 'Pachirisu', 'Palkia', 'Patrat'
  ]);
  assert.deepEqual(pa.filter(item => item.kind === 'set').map(item => item.name), [
    'Paldean Fates', 'Paradox Rift', 'Paldea Evolved'
  ]);
});

test('Pokémon and set suggestions compose in both directions while guarding card suffixes and syntax', async () => {
  const catalogs = await seededCatalog();
  const suggest = (query, limit) => buildSuggestions(query, { ...catalogs, limit });
  assert.deepEqual(suggest('sir pika').map(item => item.value), ['sir Pikachu']);
  assert.deepEqual(suggest('sir surg').map(item => item.value), ['sir set:"Surging Sparks"']);
  assert.deepEqual(suggest('set:"151" char').map(item => [item.kind, item.value]), [
    ['pokemon', 'set:"151" Charmander'],
    ['pokemon', 'set:"151" Charmeleon'],
    ['pokemon', 'set:"151" Charizard'],
  ]);
  assert.deepEqual(suggest('set:"151" pa').every(item => item.kind === 'pokemon'), true);
  assert.deepEqual(suggest('artist:"Mitsuhiro Arita" mew').map(item => item.value), [
    'artist:"Mitsuhiro Arita" Mew', 'artist:"Mitsuhiro Arita" Mewtwo'
  ]);
  assert.deepEqual(suggest('artist:"Studio id: Archive" mew').map(item => item.value), [
    'artist:"Studio id: Archive" Mew', 'artist:"Studio id: Archive" Mewtwo'
  ]);
  assert.deepEqual(suggest('176 pika').map(item => item.value), ['176 Pikachu']);
  assert.deepEqual(suggest('Pikachu surg').map(item => [item.kind, item.value]), [
    ['set', 'Pikachu set:"Surging Sparks"']
  ]);
  assert.deepEqual(suggest('Pikachu 151').map(item => [item.kind, item.value]), [
    ['set', 'Pikachu set:"151"']
  ]);
  assert.deepEqual(suggest('Mr. Mime base').map(item => item.value), [
    'Mr. Mime set:"Base Set 2"', 'Mr. Mime set:"Base Set"'
  ]);
  assert.deepEqual(suggest('Pikachu sir surg').map(item => item.value), [
    'Pikachu sir set:"Surging Sparks"'
  ]);
  assert.deepEqual(suggest('Pikachu set:surg').map(item => item.value), [
    'Pikachu set:"Surging Sparks"'
  ]);
  assert.deepEqual(suggest('Pikachu ex'), []);
  assert.deepEqual(suggest('Pikachu ex de').map(item => item.value), ['Pikachu set:"EX Deoxys"']);
  assert.deepEqual(suggest('Pikachu set:ex').map(item => item.name), ['EX Deoxys', 'EX Ruby & Sapphire']);
  assert.deepEqual(suggest('Pikachu TG10'), []);
  for (const query of ['', ' ', 'p', '025', '176', '151/165', '#25', 'sv3pt5-199', 'base1-4',
    'set:', 'set:"151"', 'set:"151" set:surg', 'id:base1-4 pika', 'id:base1-4 set:base', 'pikachu 025']) {
    assert.deepEqual(suggest(query), [], JSON.stringify(query));
  }
});

test('search shortcuts match codes and full names, compose anywhere, and suppress covered groups', async () => {
  const catalogs = await seededCatalog();
  const suggest = (query, limit) => buildSuggestions(query, { ...catalogs, limit });

  assert.deepEqual(suggest('ir').map(item => [item.kind, item.name, item.value]), [
    ['shortcut', 'Illustration Rare', 'IR'],
    ['pokemon', 'Iron Valiant', 'Iron Valiant'],
  ]);
  assert.deepEqual(suggest('sir').map(item => [item.kind, item.name, item.value]), [
    ['shortcut', 'Special Illustration Rare', 'SIR'],
  ]);
  assert.deepEqual(suggest('tg').map(item => [item.kind, item.name, item.value]), [
    ['shortcut', 'Trainer Gallery', 'TG'],
  ]);
  assert.deepEqual(suggest('gg').map(item => [item.kind, item.name, item.value]), [
    ['shortcut', 'Galarian Gallery', 'GG'],
  ]);
  assert.deepEqual(suggest('art').map(item => [item.kind, item.name, item.value]), [
    ['shortcut', 'All Art Rares', 'ART'],
  ]);
  assert.deepEqual(suggest('promo').map(item => [item.kind, item.name, item.value]), [
    ['shortcut', 'Promo', 'PROMO'],
  ]);
  assert.deepEqual(suggest('illustration').map(item => [item.code, item.name]), [
    ['IR', 'Illustration Rare'],
    ['SIR', 'Special Illustration Rare'],
  ]);
  assert.deepEqual(suggest('gallery').map(item => [item.code, item.name]), [
    ['TG', 'Trainer Gallery'],
    ['GG', 'Galarian Gallery'],
  ]);
  assert.deepEqual(suggest('Illustration ').map(item => item.code), ['IR']);
  assert.deepEqual(suggest('Promo '), []);

  assert.deepEqual(suggest('Pikachu illu').map(item => item.value), ['Pikachu IR', 'Pikachu SIR']);
  assert.deepEqual(suggest('Pikachu ill').map(item => item.value), [
    'Pikachu IR', 'Pikachu SIR', 'Pikachu set:"Chilling Reign"'
  ]);
  assert.deepEqual(suggest('Pikachu promo').map(item => item.value), ['Pikachu PROMO']);
  assert.deepEqual(suggest('set:"151" sir').map(item => [item.kind, item.value]), [
    ['shortcut', 'set:"151" SIR'],
  ]);
  assert.deepEqual(suggest('Pikachu set:"151" ir').map(item => [item.kind, item.value]), [
    ['shortcut', 'Pikachu set:"151" IR'],
  ]);
  assert.deepEqual(suggest('set:"151" Pikachu sir').map(item => [item.kind, item.value]), [
    ['shortcut', 'set:"151" Pikachu SIR'],
  ]);
  assert.deepEqual(suggest('Pikachu set:"151" IR sir').map(item => item.value), [
    'Pikachu set:"151" IR SIR',
  ]);
  assert.deepEqual(suggest('Pikachu set:"151" IR ir'), []);
  assert.deepEqual(suggest('Pikachu set:"151" ART sir'), []);
  assert.deepEqual(suggest('Pikachu set:"151" ART promo').map(item => item.value), [
    'Pikachu set:"151" ART PROMO',
  ]);
  assert.deepEqual(suggest('ART ir').every(item => item.kind !== 'shortcut'), true);
  assert.deepEqual(suggest('ART promo').map(item => item.value), ['ART PROMO']);
  assert.deepEqual(suggest('ART PROMO promo'), []);
});

test('cachedSets memoizes its array reference and sets({ includeYears: false }) skips GraphQL', async () => {
  const storage = new Map();
  const calls = [];
  const cards = createCards({
    navigator: { onLine: true },
    AbortSignal,
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    fetch: async url => {
      calls.push(url);
      if (url.includes('/sets?')) return Response.json([{ id: 'sv03.5', name: '151' }, { id: 'A1', name: 'Pocket' }]);
      if (url.endsWith('/graphql')) return Response.json({ data: { sets: [{ id: 'sv03.5', releaseDate: '2023-09-22' }] } });
      throw new Error('Unexpected fetch: ' + url);
    }
  });
  await cards.sets(undefined, { includeYears: false });
  assert.equal(calls.filter(url => url.endsWith('/graphql')).length, 0);
  const first = cards.cachedSets;
  assert.equal(cards.cachedSets, first, 'Unchanged set catalog reuses the memoized array');
  assert.deepEqual(first, [{ id: 'sv03.5', name: '151', releaseYear: null }]);
  await cards.sets();
  assert.equal(calls.filter(url => url.endsWith('/graphql')).length, 1);
  assert.notEqual(cards.cachedSets, first, 'Adding release years refreshes the memoized catalog array');
  assert.equal(cards.cachedSets[0].releaseYear, 2023);
  assert.equal(cards.cachedSets, cards.cachedSets);
});
