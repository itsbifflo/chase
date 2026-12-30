// Bounded IndexedDB lifecycle helper for saved storage and the optional cache.
export function createIndexedDB({
  name,
  version = 1,
  openTimeout = 10000,
  transactionTimeout = 30000,
  onUpgrade,
  validate,
  errors = {},
  environment = globalThis
}) {
  const setTimeout = (...args) => environment.setTimeout(...args);
  const clearTimeout = (...args) => environment.clearTimeout(...args);
  const timedOutMessage = errors.timedOut || 'Storage timed out';
  const busyMessage = errors.busy || 'Storage is busy';
  const unavailableMessage = errors.unavailable || 'Storage unavailable';
  let connection;

  function open() {
    if (connection) return connection;
    // Defer opening so synchronous failures also clear the cached promise.
    const pending = Promise.resolve().then(() => new Promise((resolve, reject) => {
      const request = environment.indexedDB.open(name, version);
      let settled = false;
      const fail = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error || new Error(unavailableMessage));
      };
      const timer = setTimeout(() => fail(new Error(timedOutMessage)), openTimeout);
      request.onblocked = () => fail(new Error(busyMessage));
      request.onupgradeneeded = () => {
        if (settled) { request.transaction.abort(); return; }
        onUpgrade?.(request.result);
      };
      request.onerror = () => fail(request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (settled) { db.close(); return; }
        const validationError = validate?.(db);
        if (validationError) {
          db.close();
          fail(validationError instanceof Error ? validationError : new Error(String(validationError)));
          return;
        }
        settled = true;
        clearTimeout(timer);
        const forget = () => { if (connection === pending) connection = null; };
        db.onversionchange = () => { db.close(); forget(); };
        db.onclose = forget;
        resolve(db);
      };
    })).catch(error => {
      if (connection === pending) connection = null;
      throw error;
    });
    connection = pending;
    return pending;
  }

  function finish(db, tx, result = () => undefined) {
    const opened = connection;
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        // Attempt to abort a timed-out transaction before rejecting; the settled flag ignores late callbacks.
        try { tx.abort(); } catch { /* The transaction may already be done. */ }
        db.close();
        if (connection === opened) connection = null;
        reject(new Error(timedOutMessage));
      }, transactionTimeout);
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { resolve(result()); } catch (error) { reject(error); }
      };
      tx.onabort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(tx.error || new Error(unavailableMessage));
      };
      // Reject through onabort after the transaction rolls back.
      tx.onerror = () => {};
    });
  }

  return { open, finish };
}
