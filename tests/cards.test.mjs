import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChaseCards, createCards } from '../js/cards.js';
const cards = ChaseCards;

test('parses names, collector numbers, prefixes, fractions, and search shortcuts', () => {
  assert.deepEqual(cards.parse(' poliwhirl 176 '), { name: 'poliwhirl', localId: '176', groups: [] });
  assert.deepEqual(cards.parse('Snorlax'), { name: 'Snorlax', localId: '', groups: [] });
  assert.deepEqual(cards.parse('IR'), { name: '', localId: '', groups: ['ir'] });
  assert.deepEqual(cards.parse('Snorlax sir'), { name: 'Snorlax', localId: '', groups: ['sir'] });
  assert.deepEqual(cards.parse('Snorlax #051/165'), { name: 'Snorlax', localId: '51', groups: [] });
  assert.deepEqual(cards.parse('Snorlax tg10'), { name: 'Snorlax', localId: 'TG10', groups: [] });
  assert.equal(cards.parse('Mr. Mime 122').name, 'Mr. Mime');
});

test('uses normal pricing before holo and never substitutes reverse or first edition', () => {
  const normal = { marketPrice: 0, productId: 123 };
  const holofoil = { marketPrice: 4.5, productId: 124 };
  assert.equal(cards.prices({ pricing: { tcgplayer: { normal, holofoil } } }).tcgplayerPrice.amount, 0);
  assert.equal(cards.prices({ pricing: { tcgplayer: { holofoil } } }).tcgplayerPrice.productId, 124);
  assert.equal(cards.prices({ pricing: { tcgplayer: { reverse: normal, '1stEditionHolofoil': holofoil } } }).tcgplayerPrice.amount, null);
  assert.equal(cards.prices({}).tcgplayerPrice.amount, null);
  assert.equal(cards.prices({ pricing: { tcgplayer: { normal: { marketPrice: -2, productId: 'bad' } } } }).tcgplayerPrice.productId, null);
});

test('search filters exact collector numbers, preserves leading-zero matches, and excludes Pocket', async () => {
  const original = globalThis.fetch;
  let requested;
  globalThis.fetch = async url => {
    if (new URL(url).pathname.endsWith('/sets')) return Response.json([{ id: 'svp' }, { id: 'test' }]);
    requested = new URL(url);
    return Response.json([
      { id: 'svp-051', localId: '051', name: 'Snorlax', image: 'https://assets.tcgdex.net/en/sv/svp/051' },
      { id: 'test-151', localId: '151', name: 'Snorlax' },
      { id: 'A1-051', localId: '051', name: 'Snorlax', image: 'https://assets.tcgdex.net/en/tcgp/A1/051' },
      { id: 'B2a-051', localId: '051', name: 'Snorlax' },
      { id: 'P-B-051', localId: '051', name: 'Snorlax' }
    ]);
  };
  try {
    const found = await cards.search('Snorlax 51');
    assert.equal(requested.searchParams.get('localId'), '51');
    assert.equal(found.length, 1);
    assert.equal(found[0].id, 'en:svp-051');
    await cards.search('sir');
    assert.equal(requested.pathname, '/v2/en/cards');
    assert.equal(requested.searchParams.get('rarity'), 'eq:Special illustration rare');
  } finally { globalThis.fetch = original; }
});

test('missing images and prices remain explicit; unexpected asset hosts are rejected', () => {
  const base = { id: 'test-1', language: 'en', name: 'Test', localId: '1', image: null, setName: '', tcgplayerPrice: null };
  assert.equal(cards.valid(base), true);
  assert.equal(cards.imageURL(base), '');
  assert.equal(cards.valid({ ...base, image: 'javascript:alert(1)' }), false);
  for (const id of ['bad id', 'bad/id', 'x'.repeat(198)]) {
    assert.equal(cards.valid({ ...base, id }), false);
  }
  assert.equal(cards.valid({ ...base, setId: 'A1' }), false);
  for (const language of ['ja', 'id']) {
    assert.equal(cards.valid({ ...base, language }), false);
    assert.equal(cards.valid({ ...base, image: `https://assets.tcgdex.net/${language}/test/1` }), false);
  }
  assert.equal(cards.key(base), 'en:test-1');
});

test('name search respects completed words, partial final words, punctuation, and accents', async () => {
  const original = globalThis.fetch;
  const fixtures = ['Mew', 'Mew ex', 'Mewtwo', "Rocket’s Mew", 'Smew', 'Mr. Mime', 'Flabébé', "Farfetch’d"]
    .map((name, index) => ({ id: `names-${index}`, name, localId: '25' }));
  globalThis.fetch = async url => Response.json(new URL(url).pathname.endsWith('/sets') ? [{ id: 'names' }] : fixtures);
  const names = async (query, selection) => (await cards.search(query, undefined, selection)).map(item => item.card.name);
  try {
    assert.deepEqual(await names('mew'), ['Mew', 'Mew ex', 'Mewtwo', 'Rocket’s Mew']);
    assert.deepEqual(await names('mew '), ['Mew', 'Mew ex', 'Rocket’s Mew']);
    assert.deepEqual(await names('Mew', { exactName: true }), ['Mew', 'Mew ex', 'Rocket’s Mew']);
    assert.deepEqual(await names('  MEW   '), ['Mew', 'Mew ex', 'Rocket’s Mew']);
    assert.deepEqual(await names('mew 25'), ['Mew', 'Mew ex', 'Rocket’s Mew']);
    assert.deepEqual(await names('mew IR'), ['Mew', 'Mew ex', 'Rocket’s Mew']);
    assert.deepEqual(await names('mewt'), ['Mewtwo']);
    assert.deepEqual(await names('mr. m'), ['Mr. Mime']);
    assert.deepEqual(await names('flabebe '), ['Flabébé']);
    assert.deepEqual(await names('farfetchd '), ['Farfetch’d']);
  } finally { globalThis.fetch = original; }
});

test('Nidoran searches include both spacings and distinguish the gender symbols', async () => {
  const fixtures = ['Nidoran♀', 'Nidoran ♂', "Giovanni's Nidoran ♀", 'Nidoran♂ δ']
    .map((name, index) => ({ id: `names-${index}`, name, localId: String(index) }));
  const adapter = createCards({ fetch: async input => {
    const url = new URL(input);
    if (url.pathname.endsWith('/sets')) return Response.json([{ id: 'names' }]);
    const name = url.searchParams.get('name').toLowerCase();
    return Response.json(fixtures.filter(card => card.name.toLowerCase().includes(name)));
  } });
  const names = async query => (await adapter.search(query)).map(item => item.card.name);
  assert.deepEqual(await names('Nidoran♀ '), ['Nidoran♀', "Giovanni's Nidoran ♀"]);
  assert.deepEqual(await names('Nidoran ♂'), ['Nidoran ♂', 'Nidoran♂ δ']);
  assert.deepEqual(await names('Nidoran♂ #3'), ['Nidoran♂ δ']);
  assert.deepEqual(await names('nidoran '), fixtures.map(card => card.name));
});

test('missing artwork uses the exact English TCGplayer product', () => {
  const card = { language: 'en', image: null, tcgplayerPrice: { productId: 664010 } };
  assert.equal(cards.imageURL(card), './card-image/664010.jpg');
  assert.equal(cards.imageURL(card, 'low'), './card-image/664010-low.jpg');
  assert.equal(cards.fallbackURL(card, 'low'), './card-image/664010-low.jpg');
  assert.equal(cards.fallbackURL(card), './card-image/664010.jpg');
  assert.equal(cards.imageURL({ ...card, language: 'ja' }), '');
  assert.equal(cards.imageURL({ ...card, language: 'ja' }, 'low'), '');
  assert.equal(cards.imageURL({ ...card, tcgplayerPrice: null }), '');
  assert.equal(cards.imageURL({ ...card, tcgplayerPrice: null }, 'low'), '');
  assert.equal(cards.imageURL({ ...card, image: 'https://assets.tcgdex.net/en/sv/sv03.5/176' }), 'https://assets.tcgdex.net/en/sv/sv03.5/176/high.webp');
  assert.equal(cards.imageURL({ ...card, image: 'https://assets.tcgdex.net/en/sv/sv03.5/176' }, 'low'), 'https://assets.tcgdex.net/en/sv/sv03.5/176/low.webp');
});

test('unsupported cards cannot request details or download artwork', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Must not request unsupported cards'); };
  try {
    for (const language of ['ja', 'id']) {
      const card = { id: 'test-1', language, image: `https://assets.tcgdex.net/${language}/test/1`, tcgplayerPrice: { productId: 664010 } };
      await assert.rejects(cards.detail(card), /Only English/);
      await assert.rejects(cards.download(card), /Only English/);
      assert.equal(cards.imageURL(card), '');
      assert.equal(cards.fallbackURL(card), '');
    }
  } finally { globalThis.fetch = original; }
});

test('details select later mapped and jumbo artwork in one metadata request, independently of prices', async () => {
  const original = globalThis.fetch;
  const calls = [];
  const fixtures = [
    { id: 'svp-190', name: 'Pikachu', localId: '190', variants_detailed: [
      { type: 'normal', size: 'standard', thirdParty: { cardmarket: 784938 } },
      { type: 'normal', size: 'standard', stamp: ['worlds-2024'], thirdParty: { tcgplayer: 562088 } }
    ] },
    { id: 'mep-Museum', name: 'Pikachu at the Museum', localId: 'Museum', variants_detailed: [
      { type: 'normal', size: 'jumbo', thirdParty: { tcgplayer: 678659 } }
    ] },
    { id: 'test-1', name: 'Test', localId: '1', variants_detailed: [
      { type: 'reverse', size: 'standard', thirdParty: { tcgplayer: 1 } },
      null,
      { type: 'normal', size: 'standard', firstEdition: true, thirdParty: { tcgplayer: 2 } },
      { type: 'normal', size: 'jumbo', thirdParty: { tcgplayer: 3 } },
      { type: 'holo', size: 'standard', stamp: ['worlds'], thirdParty: { tcgplayer: 4 } },
      { type: 'normal', size: 'standard', thirdParty: { tcgplayer: 5 } }
    ] }
  ];
  globalThis.fetch = async url => {
    calls.push(url);
    return Response.json(fixtures.find(card => url.endsWith('/' + card.id)));
  };
  try {
    for (const [index, id] of [562088, 678659, 5].entries()) {
      const data = fixtures[index];
      const card = await cards.detail({ ...data, language: 'en' });
      assert.equal(card.imageProductId, id);
      assert.deepEqual(card.tcgplayerPrice, cards.prices(data).tcgplayerPrice, 'artwork selection must preserve pricing');
      assert.equal(cards.fallbackURL(card), './card-image/' + id + '.jpg');
      assert.equal(cards.imageURL(card, 'low'), './card-image/' + id + '-low.jpg');
      assert.equal(cards.valid(card), true);
    }
    assert.deepEqual(calls, fixtures.map(card => 'https://api.tcgdex.net/v2/en/cards/' + card.id));
  } finally { globalThis.fetch = original; }
});

test('unmapped artwork stays unavailable and invalid artwork product IDs are rejected', () => {
  const card = { id: 'bwp-BW96', language: 'en', name: 'Tornadus-EX', localId: 'BW96', image: null, setName: '', tcgplayerPrice: null };
  assert.equal(cards.imageURL(card), '');
  assert.equal(cards.fallbackURL(card), '');
  assert.equal(cards.valid(card), true);
  assert.equal(cards.valid({ ...card, imageProductId: null }), true);
  for (const imageProductId of ['bad', -1, 0, 1.5, 10000000000]) {
    assert.equal(cards.valid({ ...card, imageProductId }), false);
    assert.equal(cards.fallbackURL({ ...card, imageProductId }), '');
  }
});

test('all Pocket set families are excluded with or without images, before details or downloads', async () => {
  const original = globalThis.fetch;
  const setIds = ['A1', 'A1a', 'A2', 'A2a', 'A2b', 'A3', 'A3a', 'A3b', 'A4', 'A4a', 'B1', 'B1a', 'B2', 'B2a', 'P-A', 'P-B', 'C1'];
  const fixtures = setIds.flatMap(id => [null, 'https://assets.tcgdex.net/en/tcgp/' + id + '/037'].map(image => ({
    id: id + '-037', language: 'en', name: 'Chien-Pao', localId: '037', image, setName: '', tcgplayerPrice: null
  })));
  let detailRequests = 0;
  globalThis.fetch = async url => {
    if (new URL(url).pathname.endsWith('/sets')) return Response.json([{ id: 'sv02' }]);
    if (new URL(url).pathname === '/v2/en/cards') return Response.json([
      ...fixtures, { id: 'sv02-037', name: 'Chien-Pao', localId: '037' }
    ]);
    if (url.endsWith('/sv02-999')) return Response.json({ id: 'sv02-999', name: 'Chien-Pao', localId: '999', set: { id: 'A1' } });
    detailRequests++;
    throw new Error('Pocket must not request metadata or images');
  };
  try {
    assert.deepEqual((await cards.search('Chien-Pao 37')).map(item => item.id), ['en:sv02-037']);
    await assert.rejects(cards.detail({ id: 'sv02-999', language: 'en' }), /Invalid card response/);
    for (const card of fixtures) {
      assert.equal(cards.supported(card), false);
      assert.equal(cards.valid(card), false);
      assert.equal(cards.imageURL(card), '');
      assert.equal(cards.fallbackURL(card), '');
      await assert.rejects(cards.detail(card), /physical/);
      await assert.rejects(cards.download(card), /physical/);
    }
    assert.equal(detailRequests, 0);
  } finally { globalThis.fetch = original; }
});

test('download tries the fallback after a failed or corrupt primary image', async () => {
  const original = globalThis.fetch;
  const bitmap = globalThis.createImageBitmap;
  const calls = [];
  globalThis.fetch = async url => { calls.push(url); return new Response(url.startsWith('https:') ? 'corrupt' : 'valid', { headers: { 'Content-Type': 'image/jpeg' } }); };
  globalThis.createImageBitmap = async blob => {
    if (await blob.text() === 'corrupt') throw new Error('Bad image');
    return { close() {} };
  };
  try {
    const card = { language: 'en', image: 'https://assets.tcgdex.net/en/test/1', tcgplayerPrice: { productId: 664010 } };
    assert.equal(await (await cards.download(card)).text(), 'valid');
    assert.deepEqual(calls, ['https://assets.tcgdex.net/en/test/1/high.webp', './card-image/664010.jpg']);
    calls.length = 0;
    assert.equal(await (await cards.download({ ...card, image: null })).text(), 'valid');
    assert.deepEqual(calls, ['./card-image/664010.jpg']);
    globalThis.fetch = async () => new Response('missing', { status: 404 });
    await assert.rejects(cards.download(card), /Card image unavailable/);
  } finally { globalThis.fetch = original; globalThis.createImageBitmap = bitmap; }
});
