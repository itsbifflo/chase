// Native Chrome debugging client with disposable, isolated storage per run.
export async function browserClient(debugURL) {
  const endpoint = debugURL.startsWith('ws') ? debugURL
    : (await (await fetch(new URL('/json/version', debugURL))).json()).webSocketDebuggerUrl;
  const ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  const listeners = new Map();
  const errors = [];
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const operation = pending.get(message.id);
      if (!operation) return;
      pending.delete(message.id);
      clearTimeout(operation.timeout);
      if (message.error) operation.reject(new Error(JSON.stringify(message.error)));
      else operation.resolve(message.result);
    } else {
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
      for (const listener of listeners.get(message.method) || []) listener(message.params);
    }
  };
  const request = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error('Timed out: ' + method)); }, 10000);
    pending.set(id, { resolve, reject, timeout });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { browserContextId } = await request('Target.createBrowserContext');
  const { targetId } = await request('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await request('Target.attachToTarget', { targetId, flatten: true });
  const send = async (method, params, targetSessionId) => {
    const result = await request(method, params, targetSessionId ?? (method.startsWith('Target.') ? undefined : sessionId));
    if (method === 'Page.enable') await request('Page.addScriptToEvaluateOnNewDocument', { source: `
      // Expose ES module services for test fixtures; production keeps them module-scoped.
      window.chaseTestDataReady = Promise.all(
        ['js/cards.js','js/pokemon.js','js/db.js','js/share.js','js/backup.js'].map(path => import(new URL(path, location.href).href))
      ).then(modules => {
        for (const module of modules) for (const [name, value] of Object.entries(module)) {
          if (name.startsWith('Chase')) window[name] = value;
        }
      }).catch(() => {});
    ` }, targetSessionId ?? sessionId);
    if (method === 'Target.getTargets') result.targetInfos = result.targetInfos.filter(target => target.browserContextId === browserContextId);
    return result;
  };
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const wait = async expression => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      // Wait until document.body exists because Page.navigate can resolve while the document is still parsing.
      if (await evaluate(`document.body ? (${expression}) : false`)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Timed out: ' + expression);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  return {
    send, evaluate, wait, errors,
    on: (method, listener) => {
      if (!listeners.has(method)) listeners.set(method, new Set());
      listeners.get(method).add(listener);
      return () => listeners.get(method).delete(listener);
    },
    click,
    installServiceWorker: async appURL => {
      // A neutral same-origin document lets fixtures exercise the first app
      // launch under an active worker without claiming an open app window.
      await send('Page.navigate', { url: new URL('manifest.json', appURL).href });
      await wait('!!navigator.serviceWorker');
      await evaluate(`navigator.serviceWorker.register(${JSON.stringify(new URL('sw.js', appURL).href)},
        {updateViaCache:'none'}).then(() => navigator.serviceWorker.ready).then(() => true)`);
    },
    selectList: async (tag = '') => {
      await click('#list-filter');
      if (!tag && !await evaluate(`document.querySelector('#list-filter').hasAttribute('aria-haspopup')`)) return;
      if (!await evaluate(`document.querySelector('#lists-dialog').open`)) await click('#list-filter');
      await wait(`document.querySelector('#lists-dialog').open`);
      await click(`#lists-options button[data-tag=${JSON.stringify(tag)}]`);
      await wait(`!document.querySelector('#lists-dialog').open && document.querySelector('#list-label').textContent===${JSON.stringify(tag || 'All')} &&
        !history.state?.chaseSheet && (history.state?.chaseTag || '')===${JSON.stringify(tag)}`);
    },
    close: async () => { await request('Target.disposeBrowserContext', { browserContextId }); ws.close(); }
  };
}
