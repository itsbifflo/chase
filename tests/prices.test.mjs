import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChaseCards } from '../js/cards.js';

const cards = ChaseCards;
const stamp = '2026-10-01T10:33:06.947Z';
const missing = { amount: null, productId: null, updated: null };
const sv01Set = {
  cardCount: { official: 198, total: 258 }, id: 'sv01',
  logo: 'https://assets.tcgdex.net/en/sv/sv01/logo', name: 'Scarlet & Violet',
  symbol: 'https://assets.tcgdex.net/univ/sv/sv01/symbol'
};
// Relevant fields captured from the English TCGdex card API on 2026-10-02.
const snapshots = [
  {
    id: 'sv01-207', name: 'Dondozo', localId: '207', image: 'https://assets.tcgdex.net/en/sv/sv01/207', set: sv01Set,
    variants: { firstEdition: false, holo: true, normal: false, reverse: false, wPromo: false },
    variants_detailed: [{ type: 'holo', size: 'standard', variantId: 'jr7oetx1mqug9' }],
    thirdParty: { cardmarket: 702503, tcgplayer: 487060 },
    pricing: {
      cardmarket: {
        updated: '2026-10-01T10:33:06.947Z', unit: 'EUR', idProduct: 702503,
        avg: 15.82, low: 4.8, trend: 13.84, avg1: 17.5, avg7: 13.07, avg30: 15.62,
        'avg-holo': null, 'low-holo': null, 'trend-holo': 0, 'avg1-holo': null, 'avg7-holo': null, 'avg30-holo': null
      },
      tcgplayer: {
        unit: 'USD', updated: '2026-10-01T10:33:31.269Z',
        holofoil: { productId: 487060, lowPrice: 11, midPrice: 15, highPrice: 266.6, marketPrice: 15.31, directLowPrice: 15 }
      }
    }
  },
  {
    id: 'sv01-210', name: 'Drowzee', localId: '210', image: 'https://assets.tcgdex.net/en/sv/sv01/210', set: sv01Set,
    variants: { firstEdition: false, holo: true, normal: false, reverse: false, wPromo: false },
    variants_detailed: [{ type: 'holo', size: 'standard', variantId: 'jr7oetx1mqug9' }],
    thirdParty: { cardmarket: 702506, tcgplayer: 490070 },
    pricing: {
      cardmarket: {
        updated: '2026-10-01T10:33:06.975Z', unit: 'EUR', idProduct: 702506,
        avg: 48.43, low: 18.9, trend: 36.98, avg1: 38, avg7: 38.4, avg30: 48.18,
        'avg-holo': null, 'low-holo': null, 'trend-holo': 0, 'avg1-holo': null, 'avg7-holo': null, 'avg30-holo': null
      },
      tcgplayer: {
        unit: 'USD', updated: '2026-10-01T10:33:31.269Z',
        holofoil: { productId: 490070, lowPrice: 41.15, midPrice: 58, highPrice: 444.94, marketPrice: 49.3, directLowPrice: 47.25 }
      }
    }
  },
  {
    id: 'sv01-001', name: 'Pineco', localId: '001', image: 'https://assets.tcgdex.net/en/sv/sv01/001', set: sv01Set,
    variants: { firstEdition: false, holo: false, normal: true, reverse: true, wPromo: false },
    variants_detailed: [
      { type: 'normal', size: 'standard', variantId: 'endfynwn4n10gzq' },
      { type: 'reverse', size: 'standard', variantId: 'cm4kqul3x1bwlz1f' }
    ],
    thirdParty: { cardmarket: 702298, tcgplayer: 487828 },
    pricing: {
      cardmarket: {
        updated: '2026-10-01T10:33:07.047Z', unit: 'EUR', idProduct: 702298,
        avg: 0.06, low: 0.02, trend: 0.02, avg1: 0.02, avg7: 0.03, avg30: 0.06,
        'avg-holo': 0.15, 'low-holo': 0.02, 'trend-holo': 0.18, 'avg1-holo': 0.2, 'avg7-holo': 0.2, 'avg30-holo': 0.15
      },
      tcgplayer: {
        unit: 'USD', updated: '2026-10-01T10:33:31.269Z',
        normal: { productId: 487828, lowPrice: 0.01, midPrice: 0.15, highPrice: 19.84, marketPrice: 0.13, directLowPrice: null },
        'reverse-holofoil': { productId: 487828, lowPrice: 0.04, midPrice: 0.25, highPrice: 19.84, marketPrice: 0.19, directLowPrice: null }
      }
    }
  }
];
// English TCGdex records captured on 2026-10-03; both pricing entries are null and product IDs are absent.
const celebrations = [
  ['30th-155', '155', 'Jirachi ex'],
  ['30th-134', '134', 'Toxtricity']
].map(([id, localId, name]) => ({
  id, localId, name, set: { cardCount: { official: 128, total: 158 }, id: '30th', name: '30th Celebration' },
  variants: { firstEdition: false, holo: false, normal: true, reverse: false, wPromo: false },
  variants_detailed: [{ type: 'normal', size: 'standard', variantId: 'generated' }],
  pricing: { cardmarket: null, tcgplayer: null }
}));
const variant = (type, id, value, extra = {}) => ({
  type, size: 'standard', thirdParty: { tcgplayer: id, cardmarket: id + 100 },
  pricing: {
    tcgplayer: { unit: 'USD', updated: stamp, [type === 'normal' ? 'normal' : 'holofoil']: { productId: id, marketPrice: value } },
    cardmarket: { unit: 'EUR', updated: stamp, idProduct: id + 100, avg30: value + 1, 'avg30-holo': 999 }
  }, ...extra
});

test('both prices choose regular normal before holo, regardless of variant order or top-level pricing', () => {
  const holo = variant('holo', 10, 20);
  const normal = variant('normal', 11, 30);
  const result = cards.prices({ variants_detailed: [holo, normal], pricing: holo.pricing });
  assert.deepEqual(result.tcgplayerPrice, { amount: 30, productId: 11, updated: stamp });
  assert.deepEqual(result.cardmarketPrice, { amount: 31, productId: 111, updated: stamp });
});

test('30th Celebration missing upstream mappings stay unavailable; supplied mappings and prices are accepted', () => {
  for (const data of celebrations) {
    assert.deepEqual(cards.prices(data), { tcgplayerPrice: missing, cardmarketPrice: missing }, data.name);
    const mapped = structuredClone(data);
    mapped.variants_detailed = [variant('holo', 11, 30)];
    assert.equal(cards.prices(mapped).tcgplayerPrice.productId, 11);
    assert.equal(cards.prices(mapped).tcgplayerPrice.amount, 30);
    assert.equal(cards.prices(mapped).cardmarketPrice.productId, 111);
    assert.equal(cards.prices(mapped).cardmarketPrice.amount, 31);
  }
});

test('holo-only products use their mapped Cardmarket base average, including when the reverse series is populated', () => {
  const result = cards.prices({ variants_detailed: [variant('holo', 10, 20)] });
  assert.equal(result.tcgplayerPrice.amount, 20);
  assert.equal(result.cardmarketPrice.amount, 21);
});

test('both 30th sets price their anniversary printings through the general stamped fallback', () => {
  // Finish, stamp, and product IDs match the published TCGdex source records.
  for (const [setId, localId, type, tcgId, marketId] of [
    ['30th', '001', 'normal', 716435, 907607],
    ['30th', '066', 'holo', 716465, 907673],
    ['30th-c', '026', 'holo', 716207, 907966]
  ]) {
    const anniversary = variant(type, tcgId, 20, { stamp: ['30th-anniversary'] });
    anniversary.thirdParty.cardmarket = anniversary.pricing.cardmarket.idProduct = marketId;
    const data = { id: `${setId}-${localId}`, set: { id: setId }, variants_detailed: [anniversary] };
    const result = cards.prices(data);
    assert.deepEqual(result.tcgplayerPrice, { amount: 20, productId: tcgId, updated: stamp }, data.id);
    assert.deepEqual(result.cardmarketPrice, { amount: 21, productId: marketId, updated: stamp }, data.id);
    for (const extra of [{ firstEdition: true }, { size: 'jumbo' }, { languages: ['ja'] }]) {
      assert.deepEqual(cards.prices({ ...data, variants_detailed: [{ ...anniversary, ...extra }] }),
        { tcgplayerPrice: missing, cardmarketPrice: missing }, data.id);
    }
    delete anniversary.pricing;
    assert.deepEqual(cards.prices(data), {
      tcgplayerPrice: { amount: null, productId: tcgId, updated: null },
      cardmarketPrice: { amount: null, productId: marketId, updated: null }
    }, 'A known anniversary product keeps its direct link while its price is unavailable');
  }
});

test('a sole stamped printing is accepted for any set without an unstamped printing', () => {
  for (const type of ['normal', 'holo']) {
    for (const stamps of [['pokemon-center'], ['trick-or-trade'], ['worlds-2024'], ['pre-release', 'staff']]) {
      const stamped = variant(type, 11, 30, { stamp: stamps });
      const data = { id: 'future-001', set: { id: 'future' }, variants_detailed: [stamped] };
      assert.deepEqual(cards.prices(data), {
        tcgplayerPrice: { amount: 30, productId: 11, updated: stamp },
        cardmarketPrice: { amount: 31, productId: 111, updated: stamp }
      }, `${type}: ${stamps}`);
      // A printing unavailable in English does not disqualify the English fallback.
      data.variants_detailed.unshift(variant('normal', 12, 500, { languages: ['ja'] }));
      assert.equal(cards.prices(data).tcgplayerPrice.productId, 11);
    }
  }
});

test('unstamped printings retain their prices and mappings even when stamped prices are available', () => {
  const stamped = variant('normal', 12, 500, { stamp: ['worlds-2024'] });
  for (const type of ['normal', 'holo']) {
    for (const mapped of [true, false]) {
      const regular = variant(type, 11, 30);
      regular.pricing = { tcgplayer: null, cardmarket: null };
      if (!mapped) delete regular.thirdParty;
      for (const variants of [[stamped, regular], [regular, stamped]]) {
        const result = cards.prices({ variants_detailed: variants, pricing: stamped.pricing });
        assert.deepEqual(result, {
          tcgplayerPrice: { amount: null, productId: mapped ? 11 : null, updated: null },
          cardmarketPrice: { amount: null, productId: mapped ? 111 : null, updated: null }
        });
      }
      const bare = { type, size: 'standard' };
      assert.deepEqual(cards.prices({ variants_detailed: [stamped, bare], pricing: stamped.pricing }),
        { tcgplayerPrice: missing, cardmarketPrice: missing }, 'An unpriced, unmapped regular printing still takes priority');
    }
  }
});

test('multiple stamped-only printings stay unavailable regardless of order or available prices', () => {
  const first = variant('normal', 11, 30, { stamp: ['pokemon-center'] });
  for (const second of [variant('normal', 12, 500, { stamp: ['pre-release', 'staff'] }),
    variant('holo', 12, 500, { stamp: ['pokemon-center'] })]) {
    for (const variants of [[first, second], [second, first]]) {
      assert.deepEqual(cards.prices({ variants_detailed: variants, pricing: second.pricing }),
        { tcgplayerPrice: missing, cardmarketPrice: missing });
    }
    delete second.pricing;
    delete second.thirdParty;
    assert.deepEqual(cards.prices({ variants_detailed: [first, second], pricing: first.pricing }),
      { tcgplayerPrice: missing, cardmarketPrice: missing }, 'Missing marketplace data does not resolve an ambiguous printing');
  }
});

test('an existing unstamped special printing prevents a stamped fallback', () => {
  const stamped = variant('normal', 12, 500, { stamp: ['worlds-2024'] });
  for (const extra of [{ type: 'reverse' }, { foil: 'cosmos' }, { size: 'jumbo' },
    { subtype: 'shadowless' }, { firstEdition: true }]) {
    const unstamped = variant('normal', 11, 30, extra);
    assert.deepEqual(cards.prices({ variants_detailed: [stamped, unstamped], pricing: stamped.pricing }),
      { tcgplayerPrice: missing, cardmarketPrice: missing }, JSON.stringify(extra));
  }
});

test('Classic Collection marketplace searches identify the reprint instead of its internal position', () => {
  const card = { id: '30th-c-026', name: 'Mew VMAX', localId: '026', setName: '30th Classic Collection',
    tcgplayerPrice: null, cardmarketPrice: null };
  const links = cards.marketplaceLinks(card);
  assert.equal(new URL(links.tcgplayer).searchParams.get('q'), 'Mew VMAX 30th Celebration');
  assert.equal(new URL(links.pricecharting).searchParams.get('q'), 'Mew VMAX 30th Celebration');
  const market = new URL(links.cardmarket);
  assert.equal(market.searchParams.get('searchString'), 'Mew VMAX');
  assert.equal(market.searchParams.get('idExpansion'), '6601');
  const known = cards.marketplaceLinks({ ...card, tcgplayerPrice: { amount: null, productId: 716207 },
    cardmarketPrice: { amount: null, productId: 907966 } });
  assert.equal(known.tcgplayer, 'https://www.tcgplayer.com/product/716207');
  assert.equal(known.cardmarket, 'https://www.cardmarket.com/en/Pokemon/Products?idProduct=907966');
  assert.equal(new URL(cards.marketplaceLinks({ id: 'sv01-207', name: 'Dondozo', localId: '207' }).pricecharting)
    .searchParams.get('q'), 'Dondozo 207');
});

test('Dondozo 207 and Drowzee 210 retain prices and exact products with bare detailed variants', () => {
  for (const [index, [usd, tcgId, eur, marketId]] of [
    [15.31, 487060, 15.62, 702503], [49.30, 490070, 48.18, 702506]
  ].entries()) {
    const data = snapshots[index];
    const result = cards.prices(data);
    assert.deepEqual(result.tcgplayerPrice, { amount: usd, productId: tcgId, updated: data.pricing.tcgplayer.updated }, data.name);
    assert.deepEqual(result.cardmarketPrice, { amount: eur, productId: marketId, updated: data.pricing.cardmarket.updated }, data.name);
  }
});

test('unmapped normal and reverse variants keep the regular card-level finish and base average', () => {
  const data = snapshots[2];
  assert.equal(cards.prices(data).tcgplayerPrice.amount, 0.13);
  assert.equal(cards.prices(data).tcgplayerPrice.productId, 487828);
  assert.equal(cards.prices(data).cardmarketPrice.amount, 0.06);
  const withoutMappings = structuredClone(data);
  delete withoutMappings.thirdParty;
  assert.deepEqual(cards.prices(withoutMappings), cards.prices(data));
  delete withoutMappings.pricing.tcgplayer.normal;
  withoutMappings.pricing.cardmarket.avg30 = null;
  assert.equal(cards.prices(withoutMappings).tcgplayerPrice.amount, null);
  assert.equal(cards.prices(withoutMappings).cardmarketPrice.amount, null);
});

test('card-level mappings retain direct links without prices and reject mismatched snapshots', () => {
  const data = structuredClone(snapshots[0]);
  delete data.pricing;
  assert.deepEqual(cards.prices(data), {
    tcgplayerPrice: { amount: null, productId: 487060, updated: null },
    cardmarketPrice: { amount: null, productId: 702503, updated: null }
  });
  data.pricing = structuredClone(snapshots[1].pricing);
  assert.deepEqual(cards.prices(data), {
    tcgplayerPrice: { amount: null, productId: 487060, updated: null },
    cardmarketPrice: { amount: null, productId: 702503, updated: null }
  });
});

test('card-level fallback is per marketplace and never replaces detailed provider data', () => {
  const data = structuredClone(snapshots[0]);
  data.variants_detailed[0].thirdParty = { cardmarket: 702503 };
  assert.equal(cards.prices(data).tcgplayerPrice.amount, 15.31);
  assert.equal(cards.prices(data).cardmarketPrice.amount, 15.62);
  data.variants_detailed[0].pricing = { tcgplayer: null };
  assert.deepEqual(cards.prices(data).tcgplayerPrice, missing);
  assert.equal(cards.prices(data).cardmarketPrice.amount, 15.62);
  data.variants_detailed.push(variant('holo', 12, 500, { stamp: ['worlds-2024'] }));
  delete data.variants_detailed[0].pricing;
  assert.deepEqual(cards.prices(data).tcgplayerPrice, missing);
});

test('missing normal market data never switches either marketplace to holo, reverse, or another metric', () => {
  const normal = variant('normal', 11, 30);
  normal.pricing.tcgplayer.normal.marketPrice = null;
  normal.pricing.cardmarket.avg30 = null;
  normal.pricing.cardmarket.trend = 50;
  const result = cards.prices({ variants_detailed: [variant('holo', 10, 20), normal] });
  assert.deepEqual(result.tcgplayerPrice, { amount: null, productId: 11, updated: stamp });
  assert.deepEqual(result.cardmarketPrice, { amount: null, productId: 111, updated: stamp });
});

test('an absent provider never borrows the other printing’s top-level snapshot', () => {
  const normal = variant('normal', 11, 30);
  normal.pricing.tcgplayer = null;
  delete normal.thirdParty.tcgplayer;
  const holo = variant('holo', 10, 20);
  const result = cards.prices({ variants_detailed: [normal, holo], pricing: holo.pricing });
  assert.deepEqual(result.tcgplayerPrice, missing);
  assert.equal(result.cardmarketPrice.amount, 31);
  normal.pricing.cardmarket = null;
  assert.equal(cards.prices({ variants_detailed: [normal], pricing: holo.pricing }).cardmarketPrice.amount, null);
});

test('top-level snapshots require an exact marketplace mapping when detailed pricing is absent', () => {
  const normal = variant('normal', 11, 30);
  const pricing = normal.pricing;
  delete normal.pricing;
  const data = { variants_detailed: [normal], pricing };
  assert.equal(cards.prices(data).tcgplayerPrice.amount, 30);
  assert.equal(cards.prices(data).cardmarketPrice.amount, 31);
  pricing.tcgplayer.normal.productId = 12;
  pricing.cardmarket.idProduct = 112;
  assert.equal(cards.prices(data).tcgplayerPrice.amount, null);
  assert.equal(cards.prices(data).cardmarketPrice.amount, null);
});

test('reverse, first-edition, special foil, shadowless, jumbo and foreign-language variants are excluded', () => {
  const extras = [
    { type: 'reverse' }, { firstEdition: true }, { stamp: ['1st-edition'] }, { stamp: ['1st-edition-error'] },
    { subtype: 'shadowless' }, { subtype: '1999-2000-copyright' }, { foil: 'cosmos' },
    { size: 'jumbo' }, { languages: ['ja'] }
  ];
  for (const extra of extras) {
    const special = variant('normal', 1, 100, extra);
    const result = cards.prices({ variants_detailed: [special], pricing: special.pricing });
    assert.deepEqual(result, { tcgplayerPrice: missing, cardmarketPrice: missing }, JSON.stringify(extra));
    const regular = variant('holo', 10, 20, { subtype: 'unlimited' });
    assert.equal(cards.prices({ variants_detailed: [special, regular], pricing: special.pricing }).tcgplayerPrice.amount, 20);
  }
});

test('older responses choose their declared finish once and support unlimited TCGplayer fields', () => {
  const data = { variants: { normal: true, holo: true }, pricing: {
    tcgplayer: { holofoil: { productId: 1, marketPrice: 50 } },
    cardmarket: { idProduct: 101, avg30: 30, 'avg30-holo': 999 }
  } };
  assert.equal(cards.prices(data).tcgplayerPrice.amount, null);
  assert.equal(cards.prices(data).cardmarketPrice.amount, 30);
  data.pricing.tcgplayer.unlimited = { productId: 2, marketPrice: 20 };
  assert.equal(cards.prices(data).tcgplayerPrice.amount, 20);
  data.variants.normal = false;
  delete data.pricing.tcgplayer.holofoil;
  data.pricing.tcgplayer['unlimited-holofoil'] = { productId: 3, marketPrice: 40 };
  assert.equal(cards.prices(data).tcgplayerPrice.amount, 40);
});

test('zero prices remain valid, while invalid amounts, currencies and mismatched product IDs remain unavailable', () => {
  const normal = variant('normal', 11, 0);
  normal.pricing.cardmarket.avg30 = 0;
  assert.equal(cards.prices({ variants_detailed: [normal] }).tcgplayerPrice.amount, 0);
  assert.equal(cards.prices({ variants_detailed: [normal] }).cardmarketPrice.amount, 0);
  for (const invalid of [-1, NaN, Infinity, '20']) {
    normal.pricing.tcgplayer.normal.marketPrice = invalid;
    normal.pricing.cardmarket.avg30 = invalid;
    assert.equal(cards.prices({ variants_detailed: [normal] }).tcgplayerPrice.amount, null);
    assert.equal(cards.prices({ variants_detailed: [normal] }).cardmarketPrice.amount, null);
  }
  normal.pricing.tcgplayer.normal.marketPrice = 20;
  normal.pricing.cardmarket.avg30 = 30;
  normal.pricing.tcgplayer.unit = 'EUR';
  normal.pricing.cardmarket.unit = 'USD';
  assert.equal(cards.prices({ variants_detailed: [normal] }).tcgplayerPrice.amount, null);
  assert.equal(cards.prices({ variants_detailed: [normal] }).cardmarketPrice.amount, null);
  normal.pricing.tcgplayer.unit = 'USD';
  normal.pricing.cardmarket.unit = 'EUR';
  normal.pricing.tcgplayer.normal.productId = 12;
  normal.pricing.cardmarket.idProduct = 112;
  assert.equal(cards.prices({ variants_detailed: [normal] }).tcgplayerPrice.amount, null);
  assert.equal(cards.prices({ variants_detailed: [normal] }).cardmarketPrice.amount, null);
});

test('one details request returns both prices while stamped artwork recovery remains independent', async () => {
  const normal = variant('normal', 11, 30);
  normal.pricing.tcgplayer = null;
  delete normal.thirdParty.tcgplayer;
  const stamped = variant('normal', 12, 500, { stamp: ['worlds-2024'] });
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(url);
    return Response.json({ id: 'test-1', name: 'Test', localId: '1', variants_detailed: [stamped, normal] });
  };
  try {
    const card = await cards.detail({ id: 'test-1', language: 'en' });
    assert.equal(requests.length, 1);
    assert.equal(card.tcgplayerPrice.amount, null);
    assert.equal(card.tcgplayerPrice.productId, null);
    assert.equal(card.cardmarketPrice.amount, 31);
    assert.equal(card.imageProductId, 12);
    assert.equal(cards.valid(card), true);
  } finally { globalThis.fetch = original; }
});

test('old stored cards remain valid; unsafe new Cardmarket metadata is rejected', () => {
  const card = { id: 'test-1', language: 'en', name: 'Test', localId: '1', image: null, setName: '', tcgplayerPrice: null };
  assert.equal(cards.valid(card), true);
  assert.equal(cards.valid({ ...card, cardmarketPrice: missing }), true);
  for (const bad of [{ ...missing, amount: -1 }, { ...missing, amount: '10' },
    { ...missing, productId: 'javascript:bad' }, { ...missing, updated: 'invalid' }]) {
    assert.equal(cards.valid({ ...card, cardmarketPrice: bad }), false);
  }
});
