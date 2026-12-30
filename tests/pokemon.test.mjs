import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChasePokemon } from '../js/pokemon.js';
import { ChaseCards } from '../js/cards.js';

const species = ChasePokemon.species;
const fixtureNames = [[6, 'Charizard'], [25, 'Pikachu'], [29, 'Nidoran♀'], [32, 'Nidoran♂'], [61, 'Poliwhirl'],
  [83, 'Farfetch’d'], [122, 'Mr. Mime'], [150, 'Mewtwo'], [151, 'Mew'], [474, 'Porygon-Z'],
  [483, 'Dialga'], [571, 'Zoroark'], [669, 'Flabébé'], [1025, 'Pecharunt']];
const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async url => url.endsWith('/dex-ids') ? Response.json(fixtureNames.map(([id]) => id))
    : new Response('pokemon_species_id,local_language_id,name,genus\n' + fixtureNames.map(([id,name]) => `${id},9,${name},Fixture`).join('\n'));
  await ChasePokemon.refresh();
} finally { globalThis.fetch = originalFetch; }

test('Pokédex metadata identifies the species independently of card names and forms', () => {
  for (const name of ['Pikachu ex', "Team Rocket’s Pikachu", 'Flying Pikachu VMAX']) {
    assert.deepEqual(species({ name, category: 'Pokemon', dexIds: [25] }), {
      id: 25, name: 'Pikachu', query: 'Pikachu ',
      sprite: 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/25.png'
    });
  }
  assert.equal(species({ name: 'Hisuian Zoroark VSTAR', dexIds: [571] }).name, 'Zoroark');
  assert.equal(species({ name: 'Pecharunt ex', dexIds: [1025] }).name, 'Pecharunt');
});

test('search summaries recognize live species names, owners, suffixes, punctuation, and known forms', () => {
  for (const [name, id] of [['Poliwhirl', 61], ['Pikachu ex', 25], ['Mewtwo-EX', 150],
    ["Rocket’s Mew", 151], ["Lt. Surge's Pikachu", 25], ['M Charizard-EX', 6], ['Galarian Mr. Mime', 122],
    ['Flabébé', 669], ['Farfetch’d', 83], ['Nidoran♀', 29], ['Nidoran♂', 32], ['Porygon-Z', 474],
    ['Origin Forme Dialga VSTAR', 483], ['Flying Pikachu VMAX', 25], ['Shining Mew', 151], ['Mew ★', 151]]) {
    assert.equal(species({ name })?.id, id, name);
  }
});

test('Trainer, Energy, unknown, and multi-Pokémon cards retain the text-only heading', () => {
  for (const card of [{ name: 'Pikachu', category: 'Trainer' }, { name: 'Mew', category: 'Energy' },
    { name: 'Pikachu V-UNION', dexIds: [] }, { name: 'Pikachu & Zekrom-GX', dexIds: [25, 644] },
    { name: 'Pikachu & Zekrom-GX' }, { name: 'Mewtwo Spirit Link' }, { name: 'Rare Candy' },
    { name: 'Unknown', dexIds: [10001] }, { dexIds: [1026] }, { name: 'Pikachu', dexIds: [0] }, null]) {
    assert.equal(species(card), null, JSON.stringify(card));
  }
});

test('new species use TCGdex Pokédex IDs before the English-name source catches up', () => {
  assert.deepEqual(species({ name: "Trainer’s Futuremon ex", category: 'Pokemon', dexIds: [1026] }), {
    id: 1026, name: 'Futuremon', query: 'Futuremon ',
    sprite: 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/1026.png'
  });
});

test('details preserve category and unique Pokédex IDs without extra requests', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(url);
    return Response.json({ id: 'test-25', name: 'Pikachu ex', localId: '25', category: 'Pokemon', dexId: [25, 25] });
  };
  try {
    const card = await ChaseCards.detail({ id: 'test-25', language: 'en' });
    assert.equal(card.category, 'Pokemon');
    assert.deepEqual(card.dexIds, [25]);
    assert.equal(ChaseCards.valid(card), true);
    assert.equal(species(card).id, 25);
    assert.deepEqual(calls, ['https://api.tcgdex.net/v2/en/cards/test-25']);
    for (const dexIds of ['25', [25, 25], [0], [-1], [1.5], [10001], [1, 2, 3, 4]]) {
      assert.equal(ChaseCards.valid({ ...card, dexIds }), false);
    }
    assert.equal(ChaseCards.valid({ ...card, category: 'unknown' }), false);
  } finally { globalThis.fetch = original; }
});
