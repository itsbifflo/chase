import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChaseCards } from '../js/cards.js';
import { createBackup } from '../js/backup.js';

const { create, read, Error: BackupError } = createBackup(ChaseCards);
const records = [
  { id: 'en:sv03.5-176', card: { id: 'sv03.5-176', language: 'en', name: 'Poliwhirl', localId: '176', image: 'https://assets.tcgdex.net/en/sv/sv03.5/176', setName: '151', tcgplayerPrice: { amount: 39.72, productId: 517034, updated: '2026-09-29T10:32:41.283Z' } }, starred: true, order: 0, createdAt: 1720000000123, blob: new Blob(['original-image-bytes'], { type: 'image/png' }) },
  { id: 'en:test-1', card: { id: 'test-1', language: 'en', name: 'Flabébé', localId: '1', image: null, setName: '', tcgplayerPrice: null }, starred: false, order: 1, createdAt: 1710000000456, blob: new Blob(['other-image-bytes'], { type: 'image/svg+xml' }) }
].map(item => ({ ...item, note: '' }));
const metadata = records.map(({ blob, ...item }) => item);
const compact = records.map(item => ({ id: item.card.id, starred: item.starred, note: item.note }));
const identities = records.map(item => ({ id: item.id, card: { id: item.card.id, language: 'en' }, starred: item.starred, note: item.note }));
const backup = await create(records);
const manifest = JSON.parse(await backup.text());
const changed = (modify, source = manifest) => {
  const edited = structuredClone(source);
  modify(edited);
  return new Blob([JSON.stringify(edited)], { type: 'text/plain' });
};

test('exports ordered card IDs, stars and private notes as readable plain text', async () => {
  assert.equal(backup.type, 'text/plain;charset=utf-8');
  assert.deepEqual(manifest, { format: 'chase-cards-backup', version: 1, cards: compact });
  const text = await backup.text();
  assert.ok(text.includes('\n  "cards": ['));
  assert.ok(!text.includes('image-bytes'));
  assert.deepEqual(await read(backup), identities);
});

test('exports records with no local artwork and normalizes missing stars and order', async () => {
  const items = metadata.map(({ starred, ...item }) => ({ ...item, order: 99 }));
  assert.deepEqual(await read(await create(items)), identities.map(item => ({ ...item, starred: false })));
});

test('excludes artwork mappings, Pocket cards and non-English records', async () => {
  const physical = { ...metadata[0], card: { ...metadata[0].card, imageProductId: 562088 } };
  const pocket = { ...metadata[1], id: 'en:B2a-037', card: { ...metadata[1].card, id: 'B2a-037' } };
  const japanese = { ...metadata[1], id: 'ja:test-1', card: { ...metadata[1].card, language: 'ja' } };
  assert.deepEqual(JSON.parse(await (await create([pocket, physical, japanese])).text()).cards, [compact[0]]);
});

test('round-trips an empty chase', async () => {
  assert.deepEqual(await read(await create([])), []);
});

test('preserves full plain-text notes and line breaks through export and read', async () => {
  const notes = ['Target €40\nNear mint only\n<script>plain text</script>', 'x'.repeat(500)];
  const input = await read(await create(records.map((item, index) => ({ ...item, note: notes[index] }))));
  assert.deepEqual(input.map(item => item.note), notes);
  assert.deepEqual(JSON.parse(await (await create(input)).text()).cards.map(item => item.note), notes);
});

test('normalizes whitespace-only notes to empty notes', async () => {
  assert.equal((await read(changed(m => { m.cards[0].note = ' \n\t'; })))[0].note, '');
  assert.equal(JSON.parse(await (await create([{ ...records[0], note: ' \n\t' }])).text()).cards[0].note, '');
});

test('rejects invalid notes and card IDs during export without truncating them', async () => {
  for (const note of [null, 123, {}, 'x'.repeat(501)]) {
    await assert.rejects(create([{ ...records[0], note }]), BackupError);
  }
  for (const id of ['bad id', 'bad/id', '.', '..', 'x'.repeat(198)]) {
    await assert.rejects(create([{ ...records[0], card: { ...records[0].card, id } }]), BackupError);
  }
});

const malformed = {
  'missing cards': m => { delete m.cards; },
  'non-array cards': m => { m.cards = {}; },
  'null card record': m => { m.cards[0] = null; },
  'Japanese card': m => { m.cards[1].id = 'ja:test-1'; },
  'Indonesian card': m => { m.cards[1].id = 'id:test-1'; },
  'Pocket card': m => { m.cards[1].id = 'B2a-037'; },
  'unsafe id': m => { m.cards[0].id = '../sv03.5-176'; },
  'dot id': m => { m.cards[0].id = '.'; },
  'parent dot id': m => { m.cards[0].id = '..'; },
  'URL id': m => { m.cards[0].id = 'https://example.com/card'; },
  'whitespace id': m => { m.cards[0].id = ' sv03.5-176'; },
  'oversized id': m => { m.cards[0].id = 'x'.repeat(198); },
  'non-string id': m => { m.cards[0].id = 176; },
  'missing version': m => { delete m.version; },
  'future version': m => { m.version = 200; },
  'retired TXT version 4': m => { m.version = 4; },
  'original version 1 ZIP manifest': m => { delete m.cards; m.images = []; m.exportedAt = '2026-09-30T00:00:00.000Z'; },
  'previous TXT format identifier': m => { m.format = 'chase-collection-backup'; },
  'retired Stack format': m => { m.format = 'stack-cards-backup'; },
  'duplicate id': m => { m.cards[1] = { ...m.cards[0] }; },
  'empty id': m => { m.cards[0].id = ''; },
  'missing star': m => { delete m.cards[0].starred; },
  'string star': m => { m.cards[0].starred = 'true'; },
  'null star': m => { m.cards[0].starred = null; },
  'number star': m => { m.cards[0].starred = 1; },
  'missing note': m => { delete m.cards[0].note; },
  'null note': m => { m.cards[0].note = null; },
  'number note': m => { m.cards[0].note = 1; },
  'object note': m => { m.cards[0].note = {}; },
  'oversized note': m => { m.cards[0].note = 'x'.repeat(501); }
};

for (const [name, modify] of Object.entries(malformed)) {
  test(`rejects ${name} before returning any records`, async () => {
    await assert.rejects(read(changed(modify)), BackupError);
  });
}

test('rejects truncated, invalid UTF-8, non-JSON, and ZIP files with matching messages', async () => {
  await assert.rejects(read(backup.slice(0, backup.size - 1)), { message: 'The backup is damaged.' });
  const truncatedUtf8 = new Blob([
    new TextEncoder().encode(JSON.stringify({ format: 'chase-cards-backup', version: 1, cards: [{ id: 'test-1', starred: false, note: 'é' }] })).slice(0, -5)
  ]);
  await assert.rejects(read(truncatedUtf8), { message: 'The backup is damaged.' });
  for (const file of [new Blob(['{broken']), new Blob(['null']), new Blob(['not a backup']), new Blob([Uint8Array.of(0xff)]), new Blob(['PK\x03\x04old ZIP backup'])]) {
    await assert.rejects(read(file), { message: "The file isn't a Chase backup." });
  }
});

test('rejects oversized input before reading its contents', async () => {
  await assert.rejects(read({ size: 16 * 1024 * 1024 + 1, arrayBuffer() { throw new Error('Must not read'); } }), /The backup is too large\./);
});

test('rejects exports above the text file size limit', async () => {
  const item = { ...metadata[0], card: { ...metadata[0].card, id: 'x'.repeat(190) } };
  await assert.rejects(create(Array(70000).fill(item)), /The backup is too large\./);
});
