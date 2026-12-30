// Hashtag parsing, list filtering, and memoized collection counts.

// Preserve complete emoji, including flags, skin tones, joiners, and selectors.
const TAG_PATTERN = /(?:^|[^\p{L}\p{N}\p{M}\p{Extended_Pictographic}\p{Emoji_Presentation}\u200d\u{E0020}-\u{E007F}_/#])#([\p{L}\p{N}\p{Extended_Pictographic}\p{Emoji_Presentation}_][\p{L}\p{N}\p{M}\p{Extended_Pictographic}\p{Emoji_Presentation}\u200d\u{E0020}-\u{E007F}_-]*)/gu;
const tagCache = new Map();
const listsCache = new WeakMap();
const customTagsCache = new WeakMap();

function cachedNoteTags(note = '') {
  if (tagCache.has(note)) return tagCache.get(note);
  const tags = new Set();
  for (const match of note.normalize('NFC').matchAll(TAG_PATTERN)) {
    const tag = match[1].toLowerCase();
    // Reserve "untagged" for the automatic list of cards without custom tags.
    if (tag !== 'untagged') tags.add(tag);
  }
  tagCache.set(note, tags);
  if (tagCache.size > 1000) tagCache.delete(tagCache.keys().next().value);
  return tags;
}

export function noteTags(note = '') {
  return new Set(cachedNoteTags(note));
}

export function matchesTag(item, tag) {
  const tags = cachedNoteTags(item.note);
  return tag === 'untagged' ? tags.size === 0 : tags.has(tag);
}

export function hasCustomTags(records) {
  if (customTagsCache.has(records)) return customTagsCache.get(records);
  const has = records.some(item => cachedNoteTags(item.note).size > 0);
  customTagsCache.set(records, has);
  return has;
}

export function collectionLists(records) {
  if (listsCache.has(records)) return listsCache.get(records);
  const counts = new Map();
  let untagged = 0;
  for (const item of records) {
    const tags = cachedNoteTags(item.note);
    if (!tags.size) untagged++;
    for (const tag of tags) counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  const lists = [['', records.length], ...[...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en')),
    ...(counts.size && untagged ? [['untagged', untagged]] : [])];
  listsCache.set(records, lists);
  customTagsCache.set(records, counts.size > 0);
  return lists;
}
