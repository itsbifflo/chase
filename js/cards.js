// English-only TCGdex metadata, search, pricing, and artwork adapter.
export const SEARCH_SHORTCUTS = Object.freeze({
  ir: Object.freeze(['ir']),
  sir: Object.freeze(['sir']),
  tg: Object.freeze(['tg']),
  gg: Object.freeze(['gg']),
  art: Object.freeze(['ir', 'sir', 'tg', 'gg']),
  promo: Object.freeze(['promo'])
});

export const SEARCH_TOKEN_PATTERN = /(?:[^\s"]+|"(?:\\.|[^"\\])*")+/g;
export const CARD_ID_PATTERN = /^(?:en:)?[a-z0-9][a-z0-9._-]*-[a-z0-9]*\d+[a-z0-9]*$/i;

const LANGUAGE = 'en';
const API = 'https://api.tcgdex.net/v2/en';
const GRAPHQL = 'https://api.tcgdex.net/v2/graphql';
const SET_ORDER_TTL = 24 * 60 * 60 * 1000;
const SET_ORDER_KEY = 'chase-set-order:en';
const SET_YEARS_KEY = 'chase-set-years:en';
const RARITIES = { ir: 'Illustration rare', sir: 'Special illustration rare', promo: 'Promo' };
const GALLERIES = {
  tg: ['swsh9tg', 'swsh10tg', 'swsh11tg', 'swsh12tg'],
  gg: ['swsh12.5gg']
};

export function createCards(environment = globalThis) {
  const Date = environment.Date || globalThis.Date;
  const navigator = environment.navigator;
  const localStorage = {
    getItem: key => environment.localStorage.getItem(key),
    setItem: (key, value) => environment.localStorage.setItem(key, value)
  };
  const fetch = (...args) => environment.fetch(...args);
  const createImageBitmap = (...args) => environment.createImageBitmap(...args);

  // Validators and cache state

  const text = value => typeof value === 'string' && value.length > 0 && value.length <= 300;
  const asset = value => typeof value === 'string' && /^https:\/\/assets\.tcgdex\.net\/en\/[a-zA-Z0-9/._-]+$/.test(value);
  const idPrefix = id => (typeof id === 'string' ? id.slice(0, id.lastIndexOf('-')) : '');
  const pocketSet = id => /^(?:[A-Z]\d+[a-z]?|P-[A-Z])$/.test(id);
  const pocket = card => (typeof card.image === 'string' && card.image.includes('/tcgp/')) ||
    pocketSet(card.set?.id) || pocketSet(card.setId) || pocketSet(idPrefix(card.id));
  const supported = card => card?.language === LANGUAGE && !pocket(card);
  const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 197 &&
    id !== '.' && id !== '..' && /^[a-zA-Z0-9._-]+$/.test(id) && supported({ id, language: LANGUAGE });
  const productId = id => Number.isSafeInteger(id) && id > 0 && id <= 9999999999;
  const validSetIds = ids => Array.isArray(ids) && ids.length > 0 && ids.every(text) && new Set(ids).size === ids.length;
  const validReleaseYear = year => Number.isInteger(year) && year >= 1000 && year <= 9999;
  const amount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const updated = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
  const key = card => `${card.language}:${card.id}`;
  const number = value => value.toUpperCase().replace(/^0+(?=\d)/, '');
  const cardSetId = card => card.setId || card.set?.id || (text(card.id) ? idPrefix(card.id) : '');

  let cachedSetOrder;
  let setOrderRequest;
  let cachedSetYears;
  let setYearsRequest;
  let cachedSetCatalog = [];
  let cachedSetCatalogOrder;
  let cachedSetCatalogYears;

  // Query parsing and name matching

  function parse(query) {
    const tokens = query.trim().match(SEARCH_TOKEN_PATTERN) || [];
    let localId = '';
    const fields = {};
    const groups = new Set();
    const name = tokens.filter(token => {
      const field = /^(set|artist|id):(.*)$/i.exec(token);
      if (field) {
        let value = field[2];
        if (value.startsWith('"')) {
          try { value = JSON.parse(value); } catch { throw new Error('Invalid search filter'); }
        }
        if (!text(value) || !value.trim()) throw new Error('Empty search filter');
        fields[field[1].toLowerCase()] = value.trim();
        return false;
      }
      if (CARD_ID_PATTERN.test(token)) {
        fields.id = token.replace(/^en:/i, '');
        return false;
      }
      const shortcut = token.toLowerCase();
      if (Object.hasOwn(SEARCH_SHORTCUTS, shortcut)) {
        SEARCH_SHORTCUTS[shortcut].forEach(group => groups.add(group));
        return false;
      }
      if (/^#?(?:[a-z]{0,5}\d+)(?:\/\d+)?$/i.test(token)) {
        localId = number(token.replace(/^#/, '').split('/')[0]);
        return false;
      }
      return true;
    }).join(' ');
    if (fields.id) {
      fields.id = fields.id.replace(/^en:/i, '');
      if (!/^[a-z0-9][a-z0-9._-]*-[a-z0-9]+$/i.test(fields.id)) throw new Error('Invalid card ID');
    }
    return { name, localId, groups: [...groups], ...fields };
  }

  const nameWords = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/['’]/g, '').match(/[\p{L}\p{N}]+|[♀♂]/gu) || [];

  function matchesName(cardName, name, query, exactName = false) {
    if (!name) return true;
    const words = nameWords(cardName);
    const terms = nameWords(name);
    // Complete the final name word after a trailing space, a trailing non-name token, or an exact suggestion.
    const complete = exactName || /\s$/.test(query) || query.trim().split(/\s+/).at(-1) !== name.split(' ').at(-1);
    return words.some((_, index) => terms.every((term, offset) => {
      const word = words[index + offset];
      return offset === terms.length - 1 && !complete ? word?.startsWith(term) : word === term;
    }));
  }

  // Network, card normalization, and validation

  async function request(url, signal, options = {}) {
    const timeout = AbortSignal.timeout(15000);
    const response = await fetch(url, { cache: 'default', ...options, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) {
      const error = new Error('Card service unavailable');
      error.status = response.status;
      throw error;
    }
    return response;
  }

  function brief(data) {
    if (!validId(data.id) || !text(data.name) || !text(data.localId)) throw new Error('Invalid card');
    return {
      id: data.id,
      language: LANGUAGE,
      name: data.name,
      localId: data.localId,
      image: asset(data.image) ? data.image : null,
      setName: text(data.set?.name) ? data.set.name : '',
      setId: text(data.set?.id) ? data.set.id : idPrefix(data.id),
      artist: text(data.illustrator) ? data.illustrator : '',
      rarity: text(data.rarity) ? data.rarity : '',
      ...(data.category === undefined ? {} : { category: data.category }),
      ...(Array.isArray(data.dexId) ? { dexIds: [...new Set(data.dexId.filter(id => Number.isSafeInteger(id) && id > 0 && id <= 10000))] } : {}),
      setOfficialCount: Number.isSafeInteger(data.set?.cardCount?.official) && data.set.cardCount.official > 0
        ? data.set.cardCount.official : null,
      tcgplayerPrice: null,
      cardmarketPrice: null
    };
  }

  function valid(card) {
    if (!card || !validId(card.id) || card.language !== LANGUAGE || pocket(card) || !text(card.name) || !text(card.localId) ||
        !(card.image === null || asset(card.image)) || typeof card.setName !== 'string' || card.setName.length > 300) return false;
    if (card.imageProductId !== undefined && card.imageProductId !== null && !productId(card.imageProductId)) return false;
    if (card.setId !== undefined && !text(card.setId)) return false;
    if (card.artist !== undefined && (typeof card.artist !== 'string' || card.artist.length > 300)) return false;
    if (card.rarity !== undefined && (typeof card.rarity !== 'string' || card.rarity.length > 300)) return false;
    if (card.category !== undefined && !['Pokemon', 'Trainer', 'Energy'].includes(card.category)) return false;
    if (card.dexIds !== undefined && (!Array.isArray(card.dexIds) || card.dexIds.length > 3 ||
        card.dexIds.some(id => !Number.isSafeInteger(id) || id <= 0 || id > 10000) || new Set(card.dexIds).size !== card.dexIds.length)) return false;
    if (card.setOfficialCount !== undefined && card.setOfficialCount !== null &&
        (!Number.isSafeInteger(card.setOfficialCount) || card.setOfficialCount <= 0)) return false;
    const validPrice = p => p === null || (!!p && (p.amount === null || amount(p.amount) !== null) &&
      (p.productId === null || productId(p.productId)) && (p.updated === null || updated(p.updated) !== null));
    return validPrice(card.tcgplayerPrice) && (card.cardmarketPrice === undefined || validPrice(card.cardmarketPrice));
  }

  // Set catalog and release years

  function readSetOrder() {
    let cached = cachedSetOrder;
    if (!cached) {
      try {
        const stored = JSON.parse(localStorage.getItem(SET_ORDER_KEY));
        if (stored && Number.isFinite(stored.updatedAt) && stored.updatedAt >= 0 && stored.updatedAt <= Date.now() && validSetIds(stored.ids) &&
            Array.isArray(stored.sets) && stored.sets.length === stored.ids.length &&
            stored.sets.every((set, index) => set?.id === stored.ids[index] && typeof set.name === 'string' && set.name.length <= 300)) {
          cachedSetOrder = cached = stored;
        }
      } catch {}
    }
    return cached;
  }

  async function setOrder(allowStale = false) {
    const cached = readSetOrder();
    if (cached && Date.now() - cached.updatedAt < SET_ORDER_TTL) return cached.ids;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return cached?.ids || [];
    if (setOrderRequest) return allowStale && cached ? cached.ids : setOrderRequest;

    // The cards endpoint cannot sort by set.releaseDate, so the ordered
    // non-empty sets list powers both card ranking and the set catalog.
    // Share this request across searches so aborting one search does not cancel it.
    const pending = (async () => {
      try {
        const base = { 'sort:field': 'releaseDate', 'sort:order': 'DESC' };
        const fetchSets = async params => (await request(`${API}/sets?${new URLSearchParams(params)}`)).json();
        let data;
        try {
          data = await fetchSets({ ...base, 'cards.length': 'gt:0' });
        } catch (error) {
          if (error?.status !== 400 && error?.status !== 422) throw error;
          data = [];
        }
        if (Array.isArray(data) && !data.length) data = await fetchSets(base);
        const populated = Array.isArray(data) ? data.filter(set => set?.cardCount?.total !== 0) : null;
        const ids = populated ? populated.map(set => set?.id) : null;
        if (!validSetIds(ids)) throw new Error('Invalid set response');
        const sets = populated.map(set => ({ id: set.id, name: text(set.name) ? set.name : '' }));
        const value = { updatedAt: Date.now(), ids, sets };
        cachedSetOrder = value;
        try { localStorage.setItem(SET_ORDER_KEY, JSON.stringify(value)); } catch {}
        return ids;
      } catch { return cached?.ids || []; }
    })().finally(() => { setOrderRequest = null; });
    setOrderRequest = pending;
    return allowStale && cached ? cached.ids : pending;
  }

  function readSetYears() {
    if (cachedSetYears === undefined) {
      cachedSetYears = null;
      try {
        const stored = JSON.parse(localStorage.getItem(SET_YEARS_KEY));
        if (Number.isFinite(stored?.updatedAt) && stored.updatedAt >= 0 && stored.updatedAt <= Date.now() &&
            stored.values && typeof stored.values === 'object' && !Array.isArray(stored.values)) cachedSetYears = stored;
      } catch {}
    }
    return cachedSetYears;
  }

  async function refreshSetYears() {
    const cached = readSetYears();
    if ((cached && Date.now() - cached.updatedAt < SET_ORDER_TTL) || navigator?.onLine === false) return;
    if (setYearsRequest) return setYearsRequest;

    // The REST list supplies the English names and order. GraphQL supplies the dates in bulk.
    setYearsRequest = (async () => {
      try {
        const response = await request(GRAPHQL, undefined, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: '{ sets { id releaseDate } }' })
        });
        const { data, errors } = await response.json();
        const sets = data?.sets;
        if (errors?.length || !Array.isArray(sets) || !validSetIds(sets.map(set => set?.id))) return;
        const years = sets.flatMap(({ id, releaseDate }) => {
          const year = typeof releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(releaseDate) ? Number(releaseDate.slice(0, 4)) : null;
          return validReleaseYear(year) ? [[id, year]] : [];
        });
        if (!years.length) return;
        cachedSetYears = { updatedAt: Date.now(), values: { ...cached?.values, ...Object.fromEntries(years) } };
        localStorage.setItem(SET_YEARS_KEY, JSON.stringify(cachedSetYears));
      } catch {}
    })().finally(() => { setYearsRequest = null; });
    return setYearsRequest;
  }

  function setCatalog() {
    const order = readSetOrder();
    const years = readSetYears();
    if (order !== cachedSetCatalogOrder || years !== cachedSetCatalogYears) {
      cachedSetCatalogOrder = order;
      cachedSetCatalogYears = years;
      const yearValues = years?.values;
      cachedSetCatalog = (order?.sets || []).filter(set => !pocketSet(set.id)).map(set => {
        const year = yearValues?.[set.id];
        return { id: set.id, name: set.name || set.id, releaseYear: validReleaseYear(year) ? year : null };
      });
    }
    return cachedSetCatalog;
  }

  async function sets(onCatalog, { includeYears = true } = {}) {
    const years = includeYears ? refreshSetYears() : Promise.resolve();
    await setOrder();
    onCatalog?.(setCatalog());
    await years;
    return setCatalog();
  }

  // Card search

  async function search(query, signal, selection) {
    const { name, localId, groups, id, set, artist } = parse(query);
    if (!name && !localId && !groups.length && !id && !set && !artist) return [];
    signal?.throwIfAborted();
    // Sorting can use yesterday's catalog while its daily refresh runs.
    const order = setOrder(true);
    const params = new URLSearchParams();
    if (name) {
      // TCGdex stores both Nidoran♀ and Nidoran ♀. Match the symbol locally.
      params.set('name', name.split(/[♀♂]/u, 1)[0].trimEnd() || name);
    }
    if (localId) params.set('localId', localId);
    if (id) params.set('id', id);
    if (artist) params.set('illustrator', artist);
    let filteredSets;
    if (set) {
      const ids = await order;
      signal?.throwIfAborted();
      const normalize = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      const wanted = normalize(set);
      const exactId = ids.find(id => normalize(id) === wanted);
      const catalog = (Array.isArray(cachedSetOrder?.sets) ? cachedSetOrder.sets : [])
        .filter(item => text(item?.id) && text(item?.name) && ids.includes(item.id));
      const exactNames = catalog.filter(item => normalize(item.name) === wanted);
      const selectedId = text(selection?.setId) ? selection.setId : '';
      filteredSets = selectedId ? [selectedId]
        : exactId ? [exactId]
        : (exactNames.length ? exactNames : catalog.filter(item => normalize(item.name).includes(wanted)))
          .map(item => item.id);
      // Fall back to API set matching when the local set catalog is unavailable or has no match.
      if (filteredSets.length) params.set('set.id', `eq:${filteredSets.join('|')}`);
      else { filteredSets = null; params.set('set', set); }
    }
    // Different API query fields are ANDed, so split rarity and gallery shortcuts into separate requests.
    const queries = [];
    const selectedRarities = groups.map(group => RARITIES[group]).filter(Boolean);
    const selectedSets = groups.flatMap(group => GALLERIES[group] || [])
      .filter(id => !filteredSets || filteredSets.includes(id));
    if (selectedRarities.length) {
      const rarityQuery = new URLSearchParams(params);
      rarityQuery.set('rarity', `eq:${selectedRarities.join('|')}`);
      queries.push(rarityQuery);
    }
    if (selectedSets.length) {
      const galleryQuery = new URLSearchParams(params);
      galleryQuery.set('set.id', `eq:${selectedSets.join('|')}`);
      queries.push(galleryQuery);
    }
    if (!groups.length) queries.push(params);
    signal?.throwIfAborted();
    const [batches, setIds] = await Promise.all([
      Promise.all(queries.map(async queryParams => {
        const data = await (await request(`${API}/cards?${queryParams}`, signal)).json();
        if (!Array.isArray(data)) throw new Error('Invalid search response');
        return data;
      })),
      order
    ]);
    signal?.throwIfAborted();
    const unique = new Map(batches.flat().map(card => [card.id, card]));
    const setById = new Map((cachedSetOrder?.sets || []).map(item => [item.id, item]));
    const exactName = selection?.exactName === true;
    const results = [...unique.values()].filter(card => !pocket(card) && (!localId || number(card.localId) === localId) &&
        (!id || card.id.toLowerCase() === id.toLowerCase()) &&
        (!filteredSets || filteredSets.includes(idPrefix(card.id))) &&
        matchesName(card.name, name, query, exactName))
      .map(data => {
        const card = brief(data);
        if (!card.setName) card.setName = setById.get(card.setId)?.name || '';
        return { id: key(card), card };
      });
    const ranks = new Map(setIds.map((setId, index) => [setId, index]));
    const rank = card => ranks.get(idPrefix(card.id));
    return results.sort((a, b) => {
      const first = rank(a.card), second = rank(b.card);
      if (first === undefined && second === undefined) return 0;
      return (first ?? Infinity) - (second ?? Infinity) || a.card.localId.localeCompare(b.card.localId, undefined, { numeric: true });
    });
  }

  // Marketplace links and pricing

  const tcgFinish = (pricing, finish) => finish === 'normal' ? pricing?.normal || pricing?.unlimited
    : finish === 'holo' ? pricing?.holofoil || pricing?.holo || pricing?.['unlimited-holofoil'] : null;

  function marketplaceLinks(card) {
    const classic = cardSetId(card) === '30th-c';
    // Classic Collection local IDs are catalog positions, not printed numbers.
    const query = encodeURIComponent([card.name, classic ? '30th Celebration' : card.localId].filter(Boolean).join(' '));
    const marketQuery = classic ? `${encodeURIComponent(card.name || '')}&idExpansion=6601` : query;
    return {
      tcgplayer: productId(card.tcgplayerPrice?.productId) ? `https://www.tcgplayer.com/product/${card.tcgplayerPrice.productId}`
        : `https://www.tcgplayer.com/search/pokemon/product?q=${query}`,
      cardmarket: productId(card.cardmarketPrice?.productId) ? `https://www.cardmarket.com/en/Pokemon/Products?idProduct=${card.cardmarketPrice.productId}`
        : `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${marketQuery}`,
      pricecharting: `https://www.pricecharting.com/search-products?type=prices&q=${query}`
    };
  }

  function defaultVariant(data) {
    if (Array.isArray(data.variants_detailed) && data.variants_detailed.length) {
      const english = data.variants_detailed.filter(item => item && (!item.languages || item.languages.includes(LANGUAGE)));
      const eligible = english.filter(item => ['normal', 'holo'].includes(item.type) &&
        (!item.size || item.size === 'standard') && !item.firstEdition &&
        !item.stamp?.some(stamp => stamp.startsWith('1st-edition')) &&
        (!item.subtype || item.subtype === 'unlimited') && !item.foil);
      const regular = eligible.filter(item => !item.stamp?.length);
      if (regular.length) return regular.find(item => item.type === 'normal') || regular.find(item => item.type === 'holo');
      // Never switch to a stamped variant when an unstamped English printing exists.
      if (english.some(item => !item.stamp?.length)) return null;
      // Stamped-only releases need no set-specific rule; ambiguous printings stay unavailable.
      return eligible.length === 1 ? eligible[0] : null;
    }
    // Cards without detailed mappings pick the finish once before reading either
    // marketplace; a missing normal price must not fall back to holo.
    const finish = data.variants ? data.variants.normal ? 'normal' : data.variants.holo ? 'holo' : null
      : tcgFinish(data.pricing?.tcgplayer, 'normal') ? 'normal' : tcgFinish(data.pricing?.tcgplayer, 'holo') ? 'holo' : null;
    return finish ? { type: finish, cardLevel: true } : null;
  }

  function marketplaceMapping(data, variant, provider) {
    if (!variant) return {};
    // TCGdex still generates bare variants for cards whose marketplace IDs and
    // snapshots live at the card level. Detect that shape per provider so a
    // missing provider on a mapped printing never falls back to another printing.
    const cardLevel = variant.cardLevel || data.variants_detailed.every(item =>
      item?.thirdParty?.[provider] === undefined && item?.pricing?.[provider] === undefined);
    return { cardLevel, id: cardLevel ? data.thirdParty?.[provider] : variant.thirdParty?.[provider] };
  }

  function mappedPricing(data, variant, provider, mapping) {
    if (!variant) return null;
    const pricing = variant.pricing?.[provider];
    // An explicitly unavailable provider stays unavailable even when another
    // printing has pricing in the top-level snapshot.
    if (pricing !== undefined) return pricing;
    const snapshot = data.pricing?.[provider];
    if (mapping.cardLevel) return snapshot;
    const mapped = mapping.id;
    const snapshotId = provider === 'tcgplayer' ? tcgFinish(snapshot, variant.type)?.productId : snapshot?.idProduct;
    return productId(mapped) && mapped === snapshotId ? snapshot : null;
  }

  function prices(data) {
    const variant = defaultVariant(data);
    const tcgMapping = marketplaceMapping(data, variant, 'tcgplayer');
    const marketMapping = marketplaceMapping(data, variant, 'cardmarket');
    const tcg = mappedPricing(data, variant, 'tcgplayer', tcgMapping);
    const tcgStandard = tcgFinish(tcg, variant?.type);
    const market = mappedPricing(data, variant, 'cardmarket', marketMapping);
    const snapshot = (pricing, id, value, currency, mapped) => {
      const matches = (!mapped || id === undefined || id === mapped) && (!pricing?.unit || pricing.unit === currency);
      return {
        amount: matches ? amount(value) : null,
        productId: productId(mapped) ? mapped : matches && productId(id) ? id : null,
        updated: matches ? updated(pricing?.updated) : null
      };
    };
    return {
      tcgplayerPrice: snapshot(tcg, tcgStandard?.productId, tcgStandard?.marketPrice, 'USD', tcgMapping.id),
      // Cardmarket's base average belongs to the mapped Pokémon printing, including
      // holo-only singles. The -holo series can price reverse holo and must never
      // replace a missing base average.
      cardmarketPrice: snapshot(market, market?.idProduct, market?.avg30, 'EUR', marketMapping.id)
    };
  }

  // Card detail and artwork

  function artworkProduct(data) {
    const pricing = data.pricing?.tcgplayer;
    const pricedProduct = (pricing?.normal || pricing?.holofoil || pricing?.holo)?.productId;
    if (productId(pricedProduct)) return pricedProduct;
    const variants = (Array.isArray(data.variants_detailed) ? data.variants_detailed : [])
      .filter(item => item && ['normal', 'holo'].includes(item.type) && ['standard', 'jumbo'].includes(item.size) &&
        !item.firstEdition && productId(item.thirdParty?.tcgplayer))
      .sort((a, b) => (a.size === 'jumbo') - (b.size === 'jumbo') || !!a.stamp?.length - !!b.stamp?.length);
    return variants[0]?.thirdParty.tcgplayer ?? null;
  }

  async function detail(card, signal) {
    if (card.language !== LANGUAGE) throw new Error('Only English cards are supported');
    if (pocket(card)) throw new Error('Only physical cards are supported');
    if (!validId(card.id)) throw new Error('Invalid card ID');
    const data = await (await request(`${API}/cards/${encodeURIComponent(card.id)}`, signal, { cache: 'no-cache' })).json();
    if (data.id !== card.id || pocket(data)) throw new Error('Invalid card response');
    return { ...brief(data), ...prices(data), imageProductId: artworkProduct(data) };
  }

  function fallbackURL(card, quality = 'high') {
    const id = card.imageProductId ?? card.tcgplayerPrice?.productId;
    return supported(card) && productId(id) ? `./card-image/${id}${quality === 'low' ? '-low' : ''}.jpg` : '';
  }

  function imageURL(card, quality = 'high') {
    if (card.language !== LANGUAGE || pocket(card)) return '';
    return asset(card.image) ? `${card.image}/${quality}.webp` : fallbackURL(card, quality);
  }

  async function download(card, quality = 'high') {
    if (card.language !== LANGUAGE) throw new Error('Only English cards are supported');
    if (pocket(card)) throw new Error('Only physical cards are supported');
    const sources = [...new Set([imageURL(card, quality), fallbackURL(card, quality)].filter(Boolean))];
    for (const source of sources) {
      try {
        const blob = await (await request(source)).blob();
        if (!blob.size || !blob.type.startsWith('image/')) continue;
        // Decode the response so corrupt image bytes on HTTP 200 fail and fall through to the next source.
        const bitmap = await createImageBitmap(blob);
        bitmap.close();
        return blob;
      } catch { /* Try the next artwork source. */ }
    }
    throw new Error('Card image unavailable');
  }

  return {
    LANGUAGE,
    key,
    parse,
    search,
    sets,
    get cachedSets() { return setCatalog(); },
    detail,
    imageURL,
    fallbackURL,
    download,
    prices,
    marketplaceLinks,
    valid,
    validId,
    supported
  };
}

export function sameValue(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameValue(value, b[index]));
  }
  const keysA = Object.keys(a).filter(key => a[key] !== undefined);
  const keysB = Object.keys(b).filter(key => b[key] !== undefined);
  return keysA.length === keysB.length && keysA.every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

export const ChaseCards = createCards();
