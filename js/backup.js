import { ChaseCards as defaultCards } from './cards.js';

// Ordered card IDs, stars, and private notes saved as plain-text JSON.
const FORMAT = 'chase-cards-backup';
const VERSION = 1;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_NOTE_LENGTH = 500;
const decoder = new TextDecoder('utf-8', { fatal: true });
const lossyDecoder = new TextDecoder('utf-8', { fatal: false });
const looksLikeChaseBackup = text => /"format"\s*:\s*"chase-cards-backup"/.test(text);
const normalizeNote = note => (note.trim() ? note : '');

export function createBackup(ChaseCards = defaultCards) {
  class BackupError extends Error {}
  const require = (condition, message = 'The backup is damaged.') => {
    if (!condition) throw new BackupError(message);
  };
  const unrecognizedOrDamaged = text => new BackupError(
    looksLikeChaseBackup(text) ? 'The backup is damaged.' : "The file isn't a Chase backup."
  );

  async function create(items) {
    const cards = items.filter(item => ChaseCards.supported(item.card)).map(item => {
      require(ChaseCards.validId(item.card.id), "Couldn't save backup.");
      const note = item.note === undefined ? '' : item.note;
      require(typeof note === 'string' && note.length <= MAX_NOTE_LENGTH, "Couldn't save backup.");
      return { id: item.card.id, starred: item.starred === true, note: normalizeNote(note) };
    });
    const file = new Blob([JSON.stringify({
      format: FORMAT, version: VERSION, cards
    }, null, 2)], { type: 'text/plain;charset=utf-8' });
    require(file.size <= MAX_BYTES, 'The backup is too large.');
    return file;
  }

  async function read(file) {
    try {
      require(file.size <= MAX_BYTES, 'The backup is too large.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      let text;
      try {
        text = decoder.decode(bytes);
      } catch {
        throw unrecognizedOrDamaged(lossyDecoder.decode(bytes));
      }
      let manifest;
      try {
        manifest = JSON.parse(text);
      } catch {
        throw unrecognizedOrDamaged(text);
      }
      require(manifest?.format === FORMAT, "The file isn't a Chase backup.");
      require(manifest.version === VERSION, "The backup version isn't supported.");
      require(Array.isArray(manifest.cards));
      const ids = new Set();
      const records = [];
      for (const item of manifest.cards) {
        require(item && ChaseCards.validId(item.id) && !ids.has(item.id));
        require(typeof item.starred === 'boolean');
        require(typeof item.note === 'string' && item.note.length <= MAX_NOTE_LENGTH);
        const card = { id: item.id, language: ChaseCards.LANGUAGE };
        records.push({ id: ChaseCards.key(card), card, starred: item.starred, note: normalizeNote(item.note) });
        ids.add(item.id);
      }
      return records;
    } catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError('The backup is damaged.');
    }
  }

  return { create, read, Error: BackupError };
}

export const ChaseBackup = createBackup();
