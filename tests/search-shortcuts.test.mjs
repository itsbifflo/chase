import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createCards } from '../js/cards.js';
const fixture = (id, name, rarity, image) => ({ id, name, rarity, image,
  localId: id.slice(id.lastIndexOf('-') + 1), set: { id: id.slice(0, id.lastIndexOf('-')) } });
const data = [
  fixture('sv08-238', 'Pikachu ex', 'Special illustration rare'),
  fixture('sv02-173', 'Pikachu', 'Illustration rare'),
  fixture('swsh9tg-TG10', 'Pikachu', 'Full Art Trainer'),
  fixture('swsh10tg-TG10', 'Pikachu', 'Full Art Trainer'),
  fixture('swsh11tg-TG05', 'Pikachu', 'Full Art Trainer'),
  fixture('swsh12tg-TG10', 'Pikachu', 'Full Art Trainer'),
  fixture('swsh12.5gg-GG30', 'Pikachu', 'Full Art Trainer'),
  fixture('svp-027', 'Pikachu', 'Promo'),
  fixture('svp-159', 'Magneton', 'Promo'),
  fixture('mep-024', 'Oricorio ex', 'Promo'),
  fixture('swsh7-215', 'Umbreon VMAX', 'Secret Rare'),
  fixture('base1-58', 'Pikachu', 'Common'),
  fixture('A1-001', 'Pikachu', 'Promo'),
  fixture('P-A-027', 'Pikachu', 'Promo'),
  fixture('other-001', 'Pikachu', 'Promo', 'https://assets.tcgdex.net/en/tcgp/A1/001')
];
const order = ['mep', 'svp', 'sv08', 'sv02', 'swsh12.5gg', 'swsh12tg', 'swsh11tg', 'swsh10tg', 'swsh9tg', 'swsh7', 'base1'];
const ids = results => Array.from(results, item => item.card.id);

function app({ fixtures = data, respond } = {}) {
  const calls = [];
  const matches = (value, filter) => !filter || filter.slice(3).split('|').includes(value);
  const context = { URLSearchParams, AbortSignal, fetch: async (url, options) => {
    const parsed = new URL(url);
    assert.ok(parsed.pathname.startsWith('/v2/en/'));
    calls.push({ url: parsed, signal: options.signal });
    if (parsed.pathname.endsWith('/sets')) return Response.json(order.map(id => ({ id })));
    assert.equal(parsed.pathname, '/v2/en/cards', 'Shortcuts must not request per-card metadata');
    if (respond) return respond(parsed, options);
    // The mock filters only by rarity and set, ignoring name and collector number
    // so the adapter's exact matching is exercised.
    const params = parsed.searchParams;
    return Response.json(fixtures.filter(card => matches(card.rarity, params.get('rarity')) && matches(card.set.id, params.get('set.id'))));
  } };
  context.ChaseCards = createCards(context);
  return { cards: context.ChaseCards, calls, searches: () => calls.filter(call => call.url.pathname.endsWith('/cards')) };
}

test('shortcuts match complete tokens, ignore case, and keep gallery numbers and names intact', () => {
  const { cards } = app();
  const parse = query => JSON.parse(JSON.stringify(cards.parse(query)));
  assert.deepEqual(parse(' magneton PrOmO #0159/225 '), { name: 'magneton', localId: '159', groups: ['promo'] });
  assert.deepEqual(parse('pikachu gG gg30'), { name: 'pikachu', localId: 'GG30', groups: ['gg'] });
  assert.deepEqual(parse('TG10'), { name: '', localId: 'TG10', groups: [] });
  assert.deepEqual(parse('ART ir ART sir PROMO promo'), { name: '', localId: '', groups: ['ir', 'sir', 'tg', 'gg', 'promo'] });
  assert.deepEqual(parse("Articuno Sirfetch’d Promotional FA ALT"), { name: "Articuno Sirfetch’d Promotional FA ALT", localId: '', groups: [] });
  assert.equal(parse('toString').name, 'toString');
});

test('each operator alone selects its group, including all four Trainer Galleries', async () => {
  const page = app();
  assert.deepEqual(ids(await page.cards.search('IR')), ['sv02-173']);
  assert.deepEqual(ids(await page.cards.search('sir')), ['sv08-238']);
  assert.deepEqual(ids(await page.cards.search('TG')), ['swsh12tg-TG10', 'swsh11tg-TG05', 'swsh10tg-TG10', 'swsh9tg-TG10']);
  assert.deepEqual(ids(await page.cards.search('gg')), ['swsh12.5gg-GG30']);
  assert.deepEqual(ids(await page.cards.search('PROMO')), ['mep-024', 'svp-027', 'svp-159']);
  assert.equal(page.calls.filter(call => call.url.pathname.endsWith('/sets')).length, 1);
});

test('ART unions only IR/SIR/TG/GG, preserves newest-first order, and does not fetch unfiltered cards', async () => {
  const page = app();
  assert.deepEqual(ids(await page.cards.search('ART')), ['sv08-238', 'sv02-173', 'swsh12.5gg-GG30',
    'swsh12tg-TG10', 'swsh11tg-TG05', 'swsh10tg-TG10', 'swsh9tg-TG10']);
  assert.equal(page.searches().length, 2);
  for (const { url } of page.searches()) assert.ok(url.searchParams.has('rarity') || url.searchParams.has('set.id'));
  assert.deepEqual(ids(await page.cards.search('Magneton ART')), []);
  assert.deepEqual(ids(await page.cards.search('Oricorio ART')), []);
  assert.deepEqual(ids(await page.cards.search('Umbreon ART')), []);
});

test('multiple groups select either group, and ART PROMO explicitly includes promos', async () => {
  const page = app();
  assert.deepEqual(ids(await page.cards.search('IR SIR')), ['sv08-238', 'sv02-173']);
  assert.equal(page.searches().length, 1, 'Combined rarities use one request');
  assert.deepEqual(ids(await page.cards.search('TG GG')), ['swsh12.5gg-GG30', 'swsh12tg-TG10',
    'swsh11tg-TG05', 'swsh10tg-TG10', 'swsh9tg-TG10']);
  assert.equal(page.searches().length, 2, 'Combined galleries use one request');
  assert.deepEqual(ids(await page.cards.search('ART PROMO')), ['mep-024', 'svp-027', 'svp-159',
    'sv08-238', 'sv02-173', 'swsh12.5gg-GG30', 'swsh12tg-TG10', 'swsh11tg-TG05', 'swsh10tg-TG10', 'swsh9tg-TG10']);
  assert.equal(page.searches().length, 4);
});

test('names and exact collector numbers narrow every branch of a combined query', async () => {
  const page = app();
  assert.deepEqual(ids(await page.cards.search('magneton PROMO 159')), ['svp-159']);
  assert.deepEqual(ids(await page.cards.search('oricorio PROMO 024')), ['mep-024']);
  assert.deepEqual(ids(await page.cards.search('pikachu ART PROMO GG30')), ['swsh12.5gg-GG30']);
  const calls = page.searches().slice(-2);
  assert.ok(calls.every(({ url }) => url.searchParams.get('name') === 'pikachu' && url.searchParams.get('localId') === 'GG30'));
  assert.deepEqual(ids(await page.cards.search('pikachu TG10')), ['swsh12tg-TG10', 'swsh10tg-TG10', 'swsh9tg-TG10']);
  const mew = app({ fixtures: [fixture('svp-001', 'Mew', 'Promo'), fixture('svp-002', 'Mewtwo', 'Promo')] });
  assert.deepEqual(ids(await mew.cards.search('mew PROMO')), ['svp-001']);
});

test('overlapping results and repeated shortcuts show one card and make no duplicate requests', async () => {
  const card = fixture('swsh11tg-TG05', 'Pikachu', 'Illustration rare');
  const page = app({ fixtures: [card, card] });
  assert.deepEqual(ids(await page.cards.search('ART IR ART TG ir')), ['swsh11tg-TG05']);
  assert.equal(page.searches().length, 2);
});

test('failed or malformed group responses reject the search rather than showing a partial union', async () => {
  for (const response of [new Response('Unavailable', { status: 503 }), Response.json({ error: 'invalid' })]) {
    const page = app({ respond: url => url.searchParams.has('set.id') ? response : Response.json([data[0]]) });
    await assert.rejects(page.cards.search('ART'), /Card service unavailable|Invalid search response/);
  }
});

test('aborting a union cancels both group requests and cannot deliver late results', async () => {
  const pending = [];
  const page = app({ respond: (url, options) => new Promise((resolve, reject) => {
    pending.push({ resolve, signal: options.signal });
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
  }) });
  const controller = new AbortController();
  const search = page.cards.search('ART PROMO', controller.signal);
  const rejected = assert.rejects(search, { name: 'AbortError' });
  assert.equal(pending.length, 2);
  controller.abort();
  await rejected;
  assert.ok(pending.every(item => item.signal.aborted));
  assert.equal(page.calls.filter(call => call.url.pathname.endsWith('/sets'))[0].signal.aborted, false,
    'Shared set-order request must survive canceling a search');
});
