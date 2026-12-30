import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = new URL(process.argv[2] || 'http://127.0.0.1:5520/');
const production = 'https://chase.bifflo.com';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const requests = [];
const fixtureErrors = [];

// Engagement tracking only fires on the production origin; intercept it so no live events leave the test.
async function reply({ requestId, request }) {
  const url = new URL(request.url);
  if (url.origin === production || url.origin === appURL.origin) {
    if (url.pathname.startsWith('/__events/')) {
      requests.push(request);
      await c.send('Fetch.fulfillRequest', { requestId, responseCode: 204 });
      return;
    }
    const response = await fetch(new URL(url.pathname + url.search, appURL));
    await c.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: response.status,
      responseHeaders: [{ name: 'Content-Type', value: response.headers.get('Content-Type') || 'text/plain' }],
      body: Buffer.from(await response.arrayBuffer()).toString('base64')
    });
    return;
  }
  const id = url.pathname.split('/').at(-1);
  if (url.hostname === 'api.tcgdex.net' && url.pathname.startsWith('/v2/en/cards/')) {
    await c.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'application/json' },
        { name: 'Access-Control-Allow-Origin', value: production }
      ],
      body: Buffer.from(JSON.stringify({ id, name: 'Fixture ' + id, localId: '1', set: { name: 'Fixture' } })).toString('base64')
    });
    return;
  }
  await c.send('Fetch.fulfillRequest', { requestId, responseCode: 404 });
}

const navigate = url => c.send('Page.navigate', { url });
const openCard = id => c.click(`#grid button[data-id="en:${id}"]`);
const actionLabel = label => c.wait(`document.querySelector('#card-action').getAttribute('aria-label') === '${label}' &&
  !document.querySelector('#card-action').disabled`);
const openSharing = async () => {
  await c.click('#menu-toggle');
  await c.click('#share-list');
  await c.wait("document.querySelector('#share-dialog').open");
};
const saveNote = async value => {
  await c.click('#card-note-toggle');
  await c.wait("!document.querySelector('#card-note').disabled && !document.querySelector('#viewer-sheet-layer').hidden");
  await c.evaluate(`(() => {
    const note = document.querySelector('#card-note');
    note.value = ${JSON.stringify(value)};
    note.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await c.click('#card-note-save');
  await c.wait("document.querySelector('#viewer-sheet-layer').hidden");
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    delete Navigator.prototype.serviceWorker;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } });
  ` });
  c.on('Fetch.requestPaused', event => {
    reply(event).catch(error => {
      fixtureErrors.push(error);
      void c.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' }).catch(() => {});
    });
  });
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });

  await navigate(new URL('#share=v1&cards=fixture-private', appURL).href);
  await c.wait("!document.querySelector('#shared-actions').hidden && document.querySelector('#grid button')");
  await navigate(production + '/#share=v1&cards=');
  await c.wait("!document.querySelector('#shared-actions').hidden && !document.querySelector('#grid button')");
  await c.evaluate("document.cookie = 'fixture=private'; location.hash = 'share=v1&cards=analytics-A,analytics-B'");
  await c.wait("document.querySelector('#grid button[data-id=\"en:analytics-B\"]')");
  await openCard('analytics-A');
  await actionLabel('Add card');
  await c.click('#card-action');
  await actionLabel('Remove card');
  await c.click('#star-card');
  await c.wait("document.querySelector('#star-card').getAttribute('aria-pressed') === 'true'");
  await c.click('#star-card');
  await c.wait("document.querySelector('#star-card').getAttribute('aria-pressed') === 'false'");
  await saveNote('#private');
  await saveNote('Edited #private');
  await c.click('#viewer-close');
  await c.wait("document.querySelector('#viewer').hidden");

  // A second tab can finish saving the same card before this tab's write.
  await c.evaluate(`(() => {
    const append = ChaseDB.append;
    ChaseDB.append = async (...args) => {
      ChaseDB.append = append;
      await append(...args);
      return append(...args);
    };
  })()`);
  await openCard('analytics-B');
  await actionLabel('Add card');
  await c.click('#card-action');
  await actionLabel('Remove card');
  await c.click('#viewer-close');
  await c.wait("document.querySelector('#viewer').hidden");
  await c.click('#shared-home');
  await c.wait("document.querySelector('#shared-actions').hidden");
  await c.evaluate('history.back()');
  await c.wait("!document.querySelector('#shared-actions').hidden");
  await c.click('#shared-home');

  await openSharing();
  await c.click('#share-all');
  await c.wait("!document.querySelector('#share-dialog').open");
  await c.evaluate(`
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Android' });
    Object.defineProperty(navigator, 'canShare', { value: () => true });
    Object.defineProperty(navigator, 'share', { value: async () => {
      if (!window.finishShare) throw new DOMException('Canceled', 'AbortError');
    } });
  `);
  await openSharing();
  await c.click('#share-all');
  await c.wait("document.querySelector('#share-dialog').open && !document.querySelector('#share-all').disabled");
  await c.evaluate('window.finishShare = true');
  await c.click('#share-all');
  await c.wait("!document.querySelector('#share-dialog').open");

  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(requests.map(request => request.url), [
    'shared_list_opened', 'card_added', 'card_starred', 'note_added', 'list_shared', 'list_shared'
  ].map(name => `${production}/__events/${name}`));
  for (const request of requests) {
    assert.equal(request.method, 'POST');
    assert.ok(!request.hasPostData && !request.postData);
    const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value]));
    assert.equal(headers.origin, production);
    assert.equal(headers.referer, undefined);
    assert.equal(headers.cookie, undefined);
  }
  console.log('PASS production-only engagement events, successful actions, shared-view deduplication, and empty requests');
} finally {
  await c.close();
}
