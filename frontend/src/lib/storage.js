/**
 * Browser storage that never throws (private mode, full disk): the site works without it, only
 * without memory. localStorage holds small values, IndexedDB the last known match for offline use.
 */
export const local = {
  get(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch { /* not remembered */ }
  },
};

let opening;
function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('krikbuzz', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('offline');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

async function run(mode, action) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('offline', mode);
    const request = action(tx.objectStore('offline'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

export const offline = {
  get: (key) => run('readonly', (s) => s.get(key)).then((v) => v ?? null, () => null),
  set: (key, value) => run('readwrite', (s) => s.put(value, key)).then(() => true, () => false),
  clear: () => run('readwrite', (s) => s.clear()).then(() => true, () => false),
};
