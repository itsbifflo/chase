import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';
import { readShellPaths } from '../scripts/shell-manifest.mjs';

const project = new URL('../', import.meta.url);
const sw = await readFile(new URL('sw.js', project));
const paths = await readShellPaths(project);
const resources = new Map(paths.map(path => [path, '// Fixture']));
for (const path of ['js/cards.js', 'js/idb.js', 'js/db.js', 'assets/icon-192.png']) {
  resources.set(path, await readFile(new URL(path, project)));
}
const requests = [];
let broken = false;
let staleShellVersion = null;
let staleImportVersion = null;
let staleAppJs = null;
let swRevision = 0;
function shellHashes() {
  const hashes = {};
  for (const path of paths) {
    if (path === './' || path.endsWith('.png')) continue;
    hashes[path] = createHash('sha256').update(resources.get(path)).digest('hex');
  }
  return `globalThis.CHASE_SHELL_HASHES = ${JSON.stringify(hashes)};\n`;
}
function release(version) {
  resources.set('./', `<!doctype html><title>Release ${version}</title><body><textarea id="draft"></textarea>
    <script src="./js/version.js"></script><script src="./js/app.js" type="module"></script></body>`);
  resources.set('js/version.js', `globalThis.CHASE_VERSION = '${version}';`);
  resources.set('js/app.js', `import { ChaseDB } from './db.js'; window.ChaseDB = ChaseDB; document.body.dataset.release = '${version}'; window.documentMarker = crypto.randomUUID();`);
  resources.set('js/viewer.js', `// Viewer ${version}`);
  resources.set('shell-hashes.js', shellHashes());
}
release('0.0.1');
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  requests.push(path);
  response.setHeader('Cache-Control', 'no-store');
  if (path === '/sw.js') { response.setHeader('Content-Type', 'application/javascript'); response.end(swRevision ? Buffer.concat([sw, Buffer.from(`\n// revision ${swRevision}\n`)]) : sw); return; }
  const key = path === '/' ? './' : path.slice(1);
  if (!resources.has(key)) { response.writeHead(404); response.end(); return; }
  response.setHeader('Content-Type', key.endsWith('.js') ? 'application/javascript'
    : key.endsWith('.png') ? 'image/png' : key === './' ? 'text/html' : 'application/octet-stream');
  if (broken && key === 'js/cards.js') { response.writeHead(503); response.end('Unavailable'); return; }
  if (key === 'js/version.js' && staleImportVersion && request.headers['sec-fetch-dest'] === 'script') {
    response.end(`globalThis.CHASE_VERSION = '${staleImportVersion}';`);
    return;
  }
  if (key === 'js/version.js' && staleShellVersion && request.headers['sec-fetch-dest'] !== 'script') {
    response.end(`globalThis.CHASE_VERSION = '${staleShellVersion}';`);
    return;
  }
  if (key === 'js/app.js' && staleAppJs) {
    response.end(staleAppJs);
    return;
  }
  response.end(resources.get(key));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const c = await browserClient(process.argv[2] || 'http://127.0.0.1:9331/');
const until = async (work, description) => {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await work()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out: ' + description);
};
const evaluate = async (sessionId, expression) => {
  const result = await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
};
const snapshot = `(async () => ({
  cards: await ChaseDB.list(),
  artwork: Array.from(new Uint8Array(await (await ChaseDB.image('en:release-1')).arrayBuffer()))
}))()`;
let contextId;
const page = async () => {
  const { targetId } = await c.send('Target.createTarget', { url: 'about:blank', browserContextId: contextId });
  const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
  await c.send('Runtime.enable', {}, sessionId);
  await c.send('Page.enable', {}, sessionId);
  await c.send('Network.enable', {}, sessionId);
  const value = expression => evaluate(sessionId, expression);
  return {
    sessionId, value,
    go: () => c.send('Page.navigate', { url }, sessionId),
    wait: expression => until(() => value(expression), expression),
    close: () => c.send('Target.closeTarget', { targetId })
  };
};

try {
  const targets = await c.send('Target.getTargets');
  contextId = targets.targetInfos.find(target => target.type === 'page').browserContextId;
  const first = await page();
  await first.go();
  await first.wait(`document.body?.dataset.release === '0.0.1'`);
  await first.value(`navigator.serviceWorker.register('./sw.js', {updateViaCache:'none'})
    .then(() => navigator.serviceWorker.ready).then(() => true)`);
  assert.equal(await first.value('navigator.serviceWorker.controller === null'), true, 'Installation must not claim the open page');
  await c.send('Page.reload', {}, first.sessionId);
  await first.wait(`document.body?.dataset.release === '0.0.1' && !!navigator.serviceWorker.controller`);
  await first.value(`(async () => {
    const card = {id:'release-1', language:'en', name:'Saved card', localId:'1', image:null, setName:'Fixture', tcgplayerPrice:null};
    const blob = await (await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup([{id:'en:release-1', card, blob, starred:true, note:'Private note #trade', order:0, createdAt:123}]);
    document.querySelector('#draft').value = 'First unsaved draft';
    await (await caches.open('chase-pokemon-sprites-v1')).put('/sprite-fixture.png', new Response('Sprite fixture'));
  })()`);
  const saved = await first.value(snapshot);
  const marker = await first.value('documentMarker');
  const second = await page();
  await second.go();
  await second.wait(`document.body?.dataset.release === '0.0.1'`);
  await second.value(`document.querySelector('#draft').value = 'Second unsaved draft'`);
  console.log('PASS a complete versioned shell installs without claiming or reloading an open document');

  const previousViewer = resources.get('js/viewer.js');
  release('0.0.2');
  await first.value(`navigator.serviceWorker.getRegistration().then(registration => registration.update())`);
  await first.wait(`navigator.serviceWorker.getRegistration().then(registration => registration.waiting?.state === 'installed')`);
  assert.equal(await first.value('documentMarker'), marker);
  assert.equal(await first.value(`document.querySelector('#draft').value`), 'First unsaved draft');
  assert.equal(await second.value(`document.querySelector('#draft').value`), 'Second unsaved draft');
  assert.equal(await first.value(`fetch('./js/version.js').then(response => response.text())`), "globalThis.CHASE_VERSION = '0.0.1';");
  assert.equal(await second.value('document.body.dataset.release'), '0.0.1');
  assert.deepEqual(await first.value(snapshot), saved);
  console.log('PASS a newer release waits while old windows keep their own code, drafts, and saved data');

  await first.value(`caches.open('chase-shell-0.0.1').then(cache => cache.delete(new URL('js/viewer.js', location.href)))`);
  const beforeMissing = requests.filter(path => path === '/js/viewer.js').length;
  assert.equal(await first.value(`fetch('./js/viewer.js').then(() => false, () => true)`), true);
  assert.equal(requests.filter(path => path === '/js/viewer.js').length, beforeMissing);
  await first.value(`caches.open('chase-shell-0.0.1').then(cache => cache.put(new URL('js/viewer.js', location.href),
    new Response(${JSON.stringify(previousViewer)}, {headers:{'Content-Type':'application/javascript'}})))`);
  console.log('PASS an old release never fills a missing shell resource from a newer release');

  let waitingSession;
  for (const target of (await c.send('Target.getTargets')).targetInfos.filter(target => target.type === 'service_worker')) {
    const attached = await c.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    if (await evaluate(attached.sessionId, 'globalThis.CHASE_VERSION') === '0.0.2') waitingSession = attached.sessionId;
  }
  assert.ok(waitingSession, 'The waiting worker uses the new shared version');
  await first.close();
  assert.equal(await second.value(`navigator.serviceWorker.getRegistration().then(registration => registration.waiting?.state)`), 'installed');
  assert.equal(await second.value(`document.querySelector('#draft').value`), 'Second unsaved draft');
  await second.close();
  await until(() => evaluate(waitingSession, `!self.registration.waiting && self.registration.active?.state === 'activated'`), 'last-window activation');

  const current = await page();
  await current.go();
  await current.wait(`document.body?.dataset.release === '0.0.2' && !!navigator.serviceWorker.controller`);
  assert.equal(await current.value('CHASE_VERSION'), '0.0.2');
  assert.deepEqual(await current.value(snapshot), saved);
  assert.deepEqual(await current.value(`caches.keys().then(keys => keys.sort())`), ['chase-pokemon-sprites-v1', 'chase-shell-0.0.2']);
  assert.equal(await current.value(`caches.open('chase-pokemon-sprites-v1').then(cache => cache.match('/sprite-fixture.png')).then(response => response.text())`), 'Sprite fixture');
  console.log('PASS closing the last app window activates the new release and preserves cards, artwork, and sprites');

  release('0.0.3');
  broken = true;
  const outcome = await current.value(`(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const installed = new Promise(resolve => registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      const settled = () => { if (worker.state === 'installed' || worker.state === 'redundant') resolve(worker.state); };
      worker.addEventListener('statechange', settled); settled();
    }, {once:true}));
    await registration.update();
    return installed;
  })()`);
  assert.equal(outcome, 'redundant');
  assert.equal(await current.value(`navigator.serviceWorker.getRegistration().then(registration => registration.waiting === null)`), true);
  assert.equal(await current.value('document.body.dataset.release'), '0.0.2');
  assert.equal(await current.value(`caches.has('chase-shell-0.0.3')`), false);
  assert.equal(await current.value(`caches.open('chase-shell-0.0.3').then(cache => cache.keys()).then(keys => keys.length)`), 0);
  await current.value(`caches.delete('chase-shell-0.0.3')`);

  // Simulate a partial deploy where a new sw.js imports the active worker's old version.js while fetching a newer version.js.
  broken = false;
  release('0.0.4');
  swRevision++;
  staleImportVersion = '0.0.2';
  staleShellVersion = null;
  const staleImportOutcome = await current.value(`(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const installed = new Promise(resolve => registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      const settled = () => { if (worker.state === 'installed' || worker.state === 'redundant') resolve(worker.state); };
      worker.addEventListener('statechange', settled); settled();
    }, {once:true}));
    await registration.update();
    return installed;
  })()`);
  assert.equal(staleImportOutcome, 'redundant');
  assert.equal(await current.value(`navigator.serviceWorker.getRegistration().then(registration => registration.waiting === null)`), true);
  assert.equal(await current.value(`caches.has('chase-shell-0.0.2')`), true);
  assert.match(await current.value(`fetch('./js/app.js').then(response => response.text())`), /dataset\.release = '0\.0\.2'/);
  assert.equal(await current.value(`fetch('./js/version.js').then(response => response.text())`), "globalThis.CHASE_VERSION = '0.0.2';");
  staleImportVersion = null;
  console.log('PASS partial deploy importing the active version leaves the active cache and app.js intact');

  // Simulate the reverse split deploy where importScripts reads the new version while the precache fetch receives an older version.js.
  staleShellVersion = '0.0.2';
  const splitOutcome = await current.value(`(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const installed = new Promise(resolve => registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      const settled = () => { if (worker.state === 'installed' || worker.state === 'redundant') resolve(worker.state); };
      worker.addEventListener('statechange', settled); settled();
    }, {once:true}));
    await registration.update();
    return installed;
  })()`);
  assert.equal(splitOutcome, 'redundant');
  assert.equal(await current.value(`navigator.serviceWorker.getRegistration().then(registration => registration.waiting === null)`), true);
  assert.equal(await current.value(`caches.has('chase-shell-0.0.4')`), false);
  staleShellVersion = null;
  await current.value(`navigator.serviceWorker.getRegistration().then(registration => registration.update())`);
  await current.wait(`navigator.serviceWorker.getRegistration().then(registration => registration.waiting?.state === 'installed')`);
  assert.equal(await current.value(`caches.open('chase-shell-0.0.4').then(cache => cache.match(new URL('js/version.js', location.href))).then(response => response.text())`),
    "globalThis.CHASE_VERSION = '0.0.4';");
  console.log('PASS split-deploy version.js mismatch aborts install and retries cleanly once consistent');

  await c.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, current.sessionId);
  await c.send('Network.setCacheDisabled', { cacheDisabled: true }, current.sessionId);
  await c.send('Page.reload', {}, current.sessionId);
  await current.wait(`document.body?.dataset.release === '0.0.2'`);
  assert.deepEqual(await current.value(snapshot), saved);
  console.log('PASS failed installs retain the current complete release and saved data for offline reopening');

  // Simulate sw.js, version.js, and shell-hashes.js updating ahead of app.js so integrity hashing rejects the stale module.
  await c.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, current.sessionId);
  await c.send('Network.setCacheDisabled', { cacheDisabled: false }, current.sessionId);
  await current.close();
  const updated = await page();
  await updated.go();
  await updated.wait(`document.body?.dataset.release === '0.0.4' && CHASE_VERSION === '0.0.4' && !!navigator.serviceWorker.controller`);
  const staleAppBody = resources.get('js/app.js');
  release('0.0.5');
  swRevision++;
  staleAppJs = staleAppBody;
  const staleAppOutcome = await updated.value(`(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const installed = new Promise(resolve => registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      const settled = () => { if (worker.state === 'installed' || worker.state === 'redundant') resolve(worker.state); };
      worker.addEventListener('statechange', settled); settled();
    }, {once:true}));
    await registration.update();
    return installed;
  })()`);
  assert.equal(staleAppOutcome, 'redundant');
  assert.equal(await updated.value(`navigator.serviceWorker.getRegistration().then(registration => registration.waiting === null)`), true);
  assert.equal(await updated.value(`caches.has('chase-shell-0.0.5')`), false);
  staleAppJs = null;
  await updated.value(`navigator.serviceWorker.getRegistration().then(registration => registration.update())`);
  await updated.wait(`navigator.serviceWorker.getRegistration().then(registration => registration.waiting?.state === 'installed')`);
  await updated.close();

  const fresh = await page();
  await fresh.go();
  await fresh.wait(`document.body?.dataset.release === '0.0.5' && CHASE_VERSION === '0.0.5' && !!navigator.serviceWorker.controller`);
  assert.deepEqual(await fresh.value(`caches.keys().then(keys => keys.sort())`), ['chase-pokemon-sprites-v1', 'chase-shell-0.0.5']);
  assert.deepEqual(await fresh.value(snapshot), saved);
  assert.deepEqual(c.errors, []);
  console.log('PASS stale app.js during split deploy is rejected by integrity hashes and installs cleanly once caught up');
} finally {
  await c.close();
  await new Promise(resolve => server.close(resolve));
}
