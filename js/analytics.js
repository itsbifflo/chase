// Privacy-preserving engagement counters on the production origin.
export const ENGAGEMENT_EVENTS = Object.freeze({
  CARD_ADDED: 'card_added',
  CARD_STARRED: 'card_starred',
  NOTE_ADDED: 'note_added',
  LIST_SHARED: 'list_shared',
  SHARED_LIST_OPENED: 'shared_list_opened'
});

const allowedEvents = new Set(Object.values(ENGAGEMENT_EVENTS));

export function trackEngagementEvent(name) {
  if (globalThis.location?.origin !== 'https://chase.bifflo.com' ||
      navigator.onLine === false || !allowedEvents.has(name)) return;
  try {
    void fetch(`/__events/${name}`, {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      keepalive: true
    }).catch(() => {});
  } catch { /* Analytics must never interrupt the action being measured. */ }
}
