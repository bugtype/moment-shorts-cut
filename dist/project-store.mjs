// One connection and a serialized write queue; audio changes don't rewrite large videos.
export function createProjectStore(factory = globalThis.indexedDB) {
  let connection, queue = Promise.resolve();
  let stored = new Map(), revision = 0, activeWrite = null, confirmed = null;
  function open() {
    if (!connection) connection = new Promise((resolve, reject) => {
      const request = factory.open('moment-studio', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('project');
      request.onsuccess = () => {
        const db = request.result, owner = connection;
        const invalidate = () => {
          if (connection !== owner) return;
          connection = null;
          // Late transactions may still finish, but must not refill the next connection's cache.
          stored = new Map();
          confirmed = null;
        };
        db.onversionchange = () => { db.close(); invalidate(); };
        db.onclose = invalidate;
        resolve(db);
      };
      request.onerror = () => { connection = null; reject(request.error); };
    }).catch(error => { connection = null; throw error; });
    return connection;
  }
  async function get(key) {
    const db = await open(), cache = stored;
    return new Promise((resolve, reject) => {
      const tx = db.transaction('project');
      const request = tx.objectStore('project').get(key);
      // A request may succeed just before a connection close aborts the transaction.
      tx.oncomplete = () => { cache.set(key, request.result ?? null); resolve(request.result); };
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('Media read failed'));
      request.onerror = () => reject(request.error);
    });
  }
  // A missing IDB record reads as undefined. Deletions use null in the cache.
  function setMedia(video = null, audio = null, canWrite = null) {
    const owner = revision;
    const requested = [['video', video], ['audio', audio]];
    queue = queue.catch(() => {}).then(async () => {
      // Earlier queued writes may have failed; compare only after they settle.
      const db = await open(), cache = stored;
      if (owner !== revision) throw new DOMException('Stored project changed', 'AbortError');
      const changed = requested.filter(([key, value]) => !cache.has(key) || cache.get(key) !== value);
      if (!changed.length) return;
      if (canWrite && !canWrite()) return;
      return new Promise((resolve, reject) => {
        const tx = activeWrite = db.transaction('project', 'readwrite');
        tx.oncomplete = () => { changed.forEach(([key, value]) => cache.set(key, value)); resolve(); };
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('Media storage failed'));
        try {
          const store = tx.objectStore('project');
          changed.forEach(([key, value]) => value ? store.put(value, key) : store.delete(key));
        } catch (error) {
          // Promise rejection alone does not cancel requests already queued.
          try { tx.abort(); } finally { reject(error); }
        }
      }).finally(() => { activeWrite = null; });
    });
    return queue;
  }
  function invalidateMedia() {
    // Another tab may have replaced or deleted either record. Cancel stale
    // requests and require both roles to be written on a confirmed overwrite.
    revision++;
    stored = new Map();
    confirmed = null;
    try { activeWrite?.abort(); } catch { /* A transaction already committed cannot be undone. */ }
  }
  function hasStoredMedia(video, audio) {
    // Confirm attached files only; metadata-only projects need no media connection.
    return (!video || stored.get('video') === video) && (!audio || stored.get('audio') === audio);
  }
  function sameMedia(video, audio) {
    return (stored.get('video') ?? null) === video && (stored.get('audio') ?? null) === audio;
  }
  // Keep the last matching pair until its replacement's settings commit.
  // Retain File references only, never a second serialized copy in IndexedDB.
  function confirmMedia(video = null, audio = null) {
    confirmed = sameMedia(video, audio) ? {video, audio} : null;
  }
  function restoreConfirmedMedia(stillCurrent) {
    const previous = confirmed;
    if (!previous || sameMedia(previous.video, previous.audio)) return null;
    return setMedia(previous.video, previous.audio, () => previous === confirmed && stillCurrent());
  }
  return { get, setMedia, hasStoredMedia, invalidateMedia, confirmMedia, restoreConfirmedMedia };
}
