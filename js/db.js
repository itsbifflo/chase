import { ChaseCards as defaultCards } from './cards.js';
import { createIndexedDB } from './idb.js';

// Device-local saved cards; every write commits in a single atomic IndexedDB transaction.
const MAX_NOTE_LENGTH = 500;

export function createDatabase(ChaseCards = defaultCards, environment = globalThis) {
  const validImage = blob => blob instanceof Blob && blob.size > 0 && blob.type.startsWith('image/');
  const validIdentity = card => !!card && ChaseCards.supported(card) && ChaseCards.validId(card.id);
  const storableCard = card => ChaseCards.valid(card) || validIdentity(card);
  const normalizeRecord = (item, order = item.order) => ({
    id: item.id,
    card: item.card,
    hasImage: item.hasImage === true,
    starred: item.starred === true,
    ...(item.note === undefined ? {} : { note: item.note }),
    order,
    createdAt: item.createdAt
  });

  const { open, finish: finishTransaction } = createIndexedDB({
    name: 'chase-cards',
    onUpgrade(db) {
      db.createObjectStore('cards', { keyPath: 'id' });
      db.createObjectStore('card_images', { keyPath: 'id' });
    },
    validate(db) {
      const stores = Array.from(db.objectStoreNames);
      if (stores.length !== 2 || !stores.includes('cards') || !stores.includes('card_images')) {
        return new Error('Unsupported storage schema');
      }
    },
    environment
  });

  // Transactions

  async function transaction(change, withImages = false) {
    const db = await open();
    const tx = db.transaction(withImages ? ['cards', 'card_images'] : ['cards'], change ? 'readwrite' : 'readonly');
    const store = tx.objectStore('cards');
    const request = store.getAll();
    let result;
    let error;
    request.onsuccess = () => {
      try {
        const items = request.result.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
        if (!change) { result = items.filter(item => ChaseCards.supported(item.card)); return; }
        const original = new Map(items.map(item => [item.id, item]));
        const value = change(items, withImages ? tx.objectStore('card_images') : null);
        const remaining = new Set(items.map(item => item.id));
        for (const id of original.keys()) if (!remaining.has(id)) store.delete(id);
        items.forEach((item, order) => {
          if (original.get(item.id) !== item || item.order !== order) {
            items[order] = normalizeRecord(item, order);
            store.put(items[order]);
          }
        });
        result = { items: items.filter(item => ChaseCards.supported(item.card)), value };
      } catch (cause) {
        error = cause;
        tx.abort();
      }
    };
    return finishTransaction(db, tx, () => result).catch(cause => { throw error || cause; });
  }

  async function mutateRecord(id, change, withImages = false) {
    const db = await open();
    const tx = db.transaction(withImages ? ['cards', 'card_images'] : ['cards'], 'readwrite');
    const store = tx.objectStore('cards');
    const request = store.get(id);
    let result;
    let error;
    request.onsuccess = () => {
      try {
        const current = request.result;
        const updated = current && ChaseCards.supported(current.card)
          ? change(current, withImages ? tx.objectStore('card_images') : null)
          : null;
        if (!updated) { result = { item: null, value: false }; return; }
        const record = normalizeRecord(updated);
        store.put(record);
        result = { item: record, value: true };
      } catch (cause) {
        error = cause;
        tx.abort();
      }
    };
    return finishTransaction(db, tx, () => result).catch(cause => { throw error || cause; });
  }

  // Queries

  const list = () => transaction();

  async function image(id) {
    const db = await open();
    const tx = db.transaction('card_images', 'readonly');
    const request = tx.objectStore('card_images').get(id);
    return finishTransaction(db, tx, () => request.result?.blob || null);
  }

  // Mutations

  function append(card, blob = null, before = []) {
    return transaction((items, images) => {
      if (!ChaseCards.valid(card) || (blob != null && !validImage(blob))) throw new Error('Invalid card');
      const id = ChaseCards.key(card);
      if (items.some(item => item.id === id)) return false;
      const index = items.findIndex(item => before.includes(item.id));
      items.splice(index < 0 ? items.length : index, 0,
        { id, card, hasImage: validImage(blob), starred: false, order: items.length, createdAt: Date.now() });
      if (blob) images.put({ id, blob });
      return true;
    }, true);
  }

  function saveImage(id, blob, createdAt) {
    if (!validImage(blob)) return Promise.reject(new Error('Invalid image'));
    return mutateRecord(id, (item, images) => {
      if (item.createdAt !== createdAt || item.hasImage) return null;
      images.put({ id, blob });
      return { ...item, hasImage: true };
    }, true);
  }

  function toggleStar(id) {
    return transaction(items => {
      const index = items.findIndex(item => item.id === id);
      if (index < 0) return null;
      const starred = items[index].starred === true;
      items[index] = { ...items[index], starred: !starred };
      return { id, starred };
    });
  }

  function setNote(id, note, createdAt) {
    return transaction(items => {
      if (typeof note !== 'string' || note.length > MAX_NOTE_LENGTH) throw new Error('Invalid note');
      // A draft belongs to this saved record even if another tab removes and
      // re-adds the same card while the editor is open.
      const index = items.findIndex(item => item.id === id && item.createdAt === createdAt);
      if (index < 0) throw new Error('Card no longer saved');
      const nextNote = note.trim() ? note : '';
      const added = !items[index].note?.trim() && !!nextNote;
      items[index] = { ...items[index], note: nextNote };
      return added;
    });
  }

  function updateCard(card, createdAt) {
    if (!ChaseCards.valid(card)) return Promise.reject(new Error('Invalid card'));
    return mutateRecord(ChaseCards.key(card), item => {
      if (createdAt !== undefined && item.createdAt !== createdAt) return null;
      return { ...item, card };
    });
  }

  function restoreBackup(records, { requireEmpty = false } = {}) {
    return transaction((items, images) => {
      if (requireEmpty && items.length) return false;
      const previous = new Map(items.map(item => [item.id, item]));
      items.length = 0;
      const keepImages = new Set();
      const seen = new Set();
      const now = Date.now();
      for (const record of records) {
        if (!storableCard(record.card) || record.id !== ChaseCards.key(record.card) ||
            (record.blob != null && !validImage(record.blob)) ||
            typeof record.starred !== 'boolean' || typeof record.note !== 'string' ||
            record.note.length > MAX_NOTE_LENGTH || seen.has(record.id)) throw new Error('Invalid card');
        seen.add(record.id);
        const existing = previous.get(record.id);
        const reuse = !ChaseCards.valid(record.card) && record.blob == null && existing && ChaseCards.valid(existing.card);
        const card = reuse ? existing.card : record.card;
        const hasImage = record.blob != null || (reuse && existing.hasImage === true);
        const createdAt = Number.isFinite(record.createdAt) ? record.createdAt
          : existing ? Math.max(now, existing.createdAt + 1) : now;
        items.push({ id: record.id, card, hasImage, starred: record.starred,
          note: record.note.trim() ? record.note : '', order: items.length, createdAt });
        if (hasImage) keepImages.add(record.id);
        if (record.blob) images.put({ id: record.id, blob: record.blob });
      }
      const keysRequest = images.getAllKeys();
      keysRequest.onsuccess = () => {
        for (const key of keysRequest.result) {
          if (!keepImages.has(key)) images.delete(key);
        }
      };
      return true;
    }, true);
  }

  function reorder(id, destination, after = false) {
    return transaction(items => {
      const index = items.findIndex(item => item.id === id);
      if (index < 0 || id === destination || !items.some(item => item.id === destination)) return;
      // Move only this card beside its destination in the latest complete list
      // so hidden cards and concurrent additions preserve their relative order.
      const [item] = items.splice(index, 1);
      const target = items.findIndex(item => item.id === destination);
      items.splice(target + (after ? 1 : 0), 0, item);
    });
  }

  async function remove(id) {
    const retry = Symbol('retry removal');
    for (;;) {
      const db = await open();
      const tx = db.transaction(['cards', 'card_images'], 'readonly');
      const card = tx.objectStore('cards').get(id);
      const imageRequest = tx.objectStore('card_images').get(id);
      const snapshot = await finishTransaction(db, tx, () => ({ item: card.result, blob: imageRequest.result?.blob || null }));
      // Stored Blobs can reference database files. Copy independent bytes for
      // Undo before deleting them; wrapping the Blob alone does not copy bytes.
      const blob = snapshot.item && snapshot.blob
        ? new Blob([await snapshot.blob.arrayBuffer()], { type: snapshot.blob.type }) : null;
      const result = await transaction((items, images) => {
        const index = items.findIndex(item => item.id === id);
        if (index < 0) return null;
        const item = items[index];
        // Another tab can replace the record or attach its first image while
        // bytes are being read. Retry the snapshot while retaining current edits.
        if (!snapshot.item || item.createdAt !== snapshot.item.createdAt || item.hasImage !== snapshot.item.hasImage) return retry;
        const deletion = { item: { ...items.splice(index, 1)[0], blob }, index };
        images.delete(id);
        return deletion;
      }, true);
      if (result.value !== retry) return result;
    }
  }

  function undoRemove(deletion) {
    return transaction((items, images) => {
      if (!storableCard(deletion.item.card)) throw new Error('Invalid card');
      if (items.some(item => item.id === deletion.item.id)) return false;
      const { blob, ...item } = deletion.item;
      items.splice(Math.min(deletion.index, items.length), 0, item);
      if (blob) images.put({ id: item.id, blob });
      return true;
    }, true);
  }

  return {
    list,
    image,
    append,
    saveImage,
    toggleStar,
    setNote,
    updateCard,
    restoreBackup,
    reorder,
    remove,
    undoRemove
  };
}

export const ChaseDB = createDatabase();
