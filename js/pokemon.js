// English Pokémon species catalog and sprite lookup.
export const normalizeSearchText = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/['’]/g, '').replace(/♀/g, ' female').replace(/♂/g, ' male')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const STORE = 'chase-pokemon-catalog:en';
const TTL = 24 * 60 * 60 * 1000;
const ID_URL = 'https://api.tcgdex.net/v2/en/dex-ids';
const NAME_URL = 'https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/pokemon_species_names.csv';
const SPRITE_ROOT = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/';

export function createPokemon(environment = globalThis) {
  const Date = environment.Date || globalThis.Date;
  const navigator = environment.navigator;
  const localStorage = {
    getItem: key => environment.localStorage.getItem(key),
    setItem: (key, value) => environment.localStorage.setItem(key, value)
  };
  const fetch = (...args) => environment.fetch(...args);

  // Validation and state

  const validId = id => Number.isSafeInteger(id) && id > 0 && id <= 10000;
  const validIds = ids => Array.isArray(ids) && ids.length > 0 && ids.length <= 10000 && ids.every(validId) && new Set(ids).size === ids.length;
  const validNames = values => Array.isArray(values) && values.length > 0 && values.length <= 10000 &&
    values.every(value => Array.isArray(value) && value.length === 2 && validId(value[0]) &&
      typeof value[1] === 'string' && value[1].trim().length > 0 && value[1].length <= 300 && !/[\r\n\u0000]/.test(value[1])) &&
    new Set(values.map(value => value[0])).size === values.length;
  const validTime = time => Number.isFinite(time) && time > 0 && time <= Date.now();

  const names = new Map();
  const byName = new Map();
  const catalog = {};
  let refreshing;
  let namesRevision = 0;
  let cachedCatalog = [];
  let cachedCatalogRevision = -1;

  // Catalog persistence and parsing

  function applyNames(values) {
    let changed = false;
    for (const [id, name] of values) if (names.get(id) !== name) { names.set(id, name); changed = true; }
    if (changed) {
      namesRevision++;
      byName.clear();
      names.forEach((name, id) => byName.set(normalizeSearchText(name), id));
    }
  }

  function readStored() {
    try {
      const stored = JSON.parse(localStorage.getItem(STORE));
      const result = {};
      if (validTime(stored?.ids?.updatedAt) && validIds(stored.ids.values)) result.ids = stored.ids;
      if (validTime(stored?.names?.updatedAt) && validNames(stored.names.values)) result.names = stored.names;
      return result;
    } catch { return {}; }
  }

  const initial = readStored();
  if (initial.ids) catalog.ids = initial.ids;
  if (initial.names) {
    catalog.names = initial.names;
    applyNames(initial.names.values);
  }

  const ids = () => [...new Set([...(catalog.ids?.values || []), ...names.keys()])].sort((a, b) => a - b);

  function parseNames(csv) {
    if (typeof csv !== 'string' || csv.length > 4 * 1024 * 1024) throw new Error('Invalid species names');
    const values = [];
    let field = '', row = [], quoted = false, header = false;
    const finishRow = () => {
      row.push(field.replace(/\r$/, '')); field = '';
      if (!header) {
        if (row.length !== 4 || row[0].replace(/^\uFEFF/, '') !== 'pokemon_species_id' || row[1] !== 'local_language_id' || row[2] !== 'name') throw new Error('Invalid species header');
        header = true;
      } else if (row.length !== 1 || row[0]) {
        if (row.length !== 4) throw new Error('Invalid species row');
        if (row[1] === '9') values.push([Number(row[0]), row[2]]);
      }
      row = [];
    };
    for (let i = 0; i < csv.length; i++) {
      const char = csv[i];
      if (char === '"') {
        if (quoted && csv[i + 1] === '"') { field += '"'; i++; }
        else quoted = !quoted;
      } else if (char === ',' && !quoted) { row.push(field); field = ''; }
      else if (char === '\n' && !quoted) finishRow();
      else field += char;
    }
    if (quoted) throw new Error('Incomplete species names');
    if (field || row.length) finishRow();
    if (!validNames(values)) throw new Error('Invalid English species names');
    return values;
  }

  function refresh() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve(false);
    if (refreshing) return refreshing;
    const sources = [
      { key: 'ids', url: ID_URL, read: response => response.json(), valid: validIds },
      { key: 'names', url: NAME_URL, read: async response => parseNames(await response.text()) }
    ].filter(source => !catalog[source.key] || Date.now() - catalog[source.key].updatedAt >= TTL);
    if (!sources.length) return Promise.resolve(false);
    refreshing = (async () => {
      const beforeIds = ids().join(','), beforeNames = namesRevision;
      const results = await Promise.allSettled(sources.map(async source => {
        const response = await fetch(source.url, { cache: 'no-cache', credentials: 'omit', signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error('Species catalog unavailable');
        const values = await source.read(response);
        if (source.valid && !source.valid(values)) throw new Error('Invalid species catalog');
        return values;
      }));
      const latest = readStored();
      for (const key of ['ids', 'names']) {
        if (latest[key] && (!catalog[key] || latest[key].updatedAt > catalog[key].updatedAt)) {
          catalog[key] = latest[key];
          if (key === 'names') applyNames(latest[key].values);
        }
      }
      let updatedAny = false;
      results.forEach((result, index) => {
        if (result.status !== 'fulfilled') return;
        updatedAny = true;
        const key = sources[index].key;
        const previous = catalog[key]?.values || [];
        const values = key === 'ids' ? [...new Set([...previous, ...result.value])]
          : [...new Map([...previous, ...result.value].map(value => [value[0], value[1]]))];
        catalog[key] = { updatedAt: Date.now(), values };
        if (key === 'names') applyNames(values);
      });
      if (updatedAny) {
        try { localStorage.setItem(STORE, JSON.stringify(catalog)); } catch {}
      }
      return beforeIds !== ids().join(',') || beforeNames !== namesRevision;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  // Species lookup and catalog

  const createSpeciesEntry = (id, name) => ({
    id,
    name,
    query: `${name} `,
    sprite: `${SPRITE_ROOT}${id}.png`
  });

  const plainName = name => (typeof name === 'string' ? name : '').replace(/^.*?['’]s\s+/i, '')
    .replace(/(?:[-\s]+(?:ex|gx|v|vmax|vstar|v-union|lv\.\s*x|break|star|prime)|\s*[★☆δ])$/i, '')
    .replace(/^(?:(?:dark|light|radiant|shining|alolan|galarian|hisuian|paldean|mega|m|primal|flying|surfing|detective|armored|ice rider|shadow rider|black|white|dawn wings|dusk mane|origin forme)\s+)+/i, '').trim();

  function species(card) {
    if (!card || (card.category && card.category !== 'Pokemon')) return null;
    let id;
    if (Array.isArray(card.dexIds)) {
      // A single sprite must not misrepresent a multi-Pokémon card.
      if (card.dexIds.length !== 1) return null;
      id = card.dexIds[0];
    } else {
      // Search summaries omit Pokédex IDs. Match complete species names with
      // known card modifiers; Trainer names never use partial matches.
      id = byName.get(normalizeSearchText(plainName(card.name)));
    }
    if (!validId(id)) return null;
    // Fall back to the card name when the species name catalog lacks this ID.
    const name = names.get(id) || plainName(card.name);
    if (!name || name.length > 300) return null;
    return createSpeciesEntry(id, name);
  }

  return {
    species,
    refresh,
    get ids() { return ids(); },
    get catalog() {
      if (cachedCatalogRevision !== namesRevision) {
        cachedCatalogRevision = namesRevision;
        cachedCatalog = [...names].sort((a, b) => a[0] - b[0]).map(([id, name]) => createSpeciesEntry(id, name));
      }
      return cachedCatalog;
    }
  };
}

export const ChasePokemon = createPokemon();
