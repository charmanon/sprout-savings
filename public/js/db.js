// IndexedDB storage: the on-device database that makes the app work offline.
// Every record carries `updatedAt` (for last-write-wins merging) and `_dirty`
// (1 = changed here and not yet sent to the server).
import { hashPin } from './sha256.js';

const DB_NAME = 'sprout-savings';
const STORES = ['kids', 'transactions', 'rates', 'settings'];

// Defaults share fixed ids and updatedAt 0, so every device seeds the same
// records and any real change made anywhere wins over them.
const DEFAULTS = {
  rates: [{ id: 'rate-default', rate: 2, period: 'week', effectiveAt: 0, updatedAt: 0, deleted: false }],
  settings: [
    { id: 'adminPin', value: hashPin('1234'), updatedAt: 0 },
    { id: 'currency', value: '$', updatedAt: 0 },
  ],
};

let dbPromise;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      for (const s of STORES) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export const db = {
  async init() {
    const d = await open();
    const tx = d.transaction(['rates', 'settings'], 'readwrite');
    for (const [store, recs] of Object.entries(DEFAULTS)) {
      const os = tx.objectStore(store);
      for (const rec of recs) {
        const existing = await wrap(os.get(rec.id));
        if (!existing) os.put({ ...rec, _dirty: 0 });
      }
    }
    await done(tx);
  },

  async all(store) {
    const d = await open();
    return wrap(d.transaction(store).objectStore(store).getAll());
  },

  /** Save a local change (marked dirty so it gets synced). */
  async put(store, rec) {
    const d = await open();
    const tx = d.transaction(store, 'readwrite');
    tx.objectStore(store).put({ ...rec, updatedAt: Math.max(Date.now(), (rec.updatedAt || 0) + 1), _dirty: 1 });
    await done(tx);
  },

  async getMeta(key, fallback) {
    const d = await open();
    const v = await wrap(d.transaction('meta').objectStore('meta').get(key));
    return v === undefined ? fallback : v;
  },

  async setMeta(key, value) {
    const d = await open();
    const tx = d.transaction('meta', 'readwrite');
    tx.objectStore('meta').put(value, key);
    await done(tx);
  },

  /** Everything changed locally since the last successful sync. */
  async collectDirty() {
    const out = {};
    for (const s of STORES) {
      out[s] = (await this.all(s)).filter((r) => r._dirty).map(({ _dirty, ...r }) => r);
    }
    return out;
  },

  async markClean(sent) {
    const d = await open();
    const tx = d.transaction(STORES, 'readwrite');
    for (const s of STORES) {
      const os = tx.objectStore(s);
      for (const rec of sent[s] || []) {
        const cur = await wrap(os.get(rec.id));
        if (cur && cur.updatedAt === rec.updatedAt) os.put({ ...cur, _dirty: 0 });
      }
    }
    await done(tx);
  },

  /** Merge records from the server. Returns how many local records changed. */
  async applyRemote(changes) {
    const d = await open();
    const tx = d.transaction(STORES, 'readwrite');
    let changed = 0;
    for (const s of STORES) {
      const os = tx.objectStore(s);
      for (const rec of changes[s] || []) {
        const cur = await wrap(os.get(rec.id));
        if (!cur || rec.updatedAt > cur.updatedAt || (rec.updatedAt === cur.updatedAt && !cur._dirty)) {
          if (!cur || JSON.stringify({ ...cur, _dirty: 0 }) !== JSON.stringify({ ...cur, ...rec, _dirty: 0 })) changed++;
          os.put({ ...rec, _dirty: 0 });
        }
      }
    }
    await done(tx);
    return changed;
  },

  /**
   * Connect this device to a family. Without `seq` the family is new, so every
   * record here is marked for upload.
   */
  async linkFamily(code, seq) {
    const d = await open();
    const tx = d.transaction([...STORES, 'meta'], 'readwrite');
    if (seq === undefined) {
      for (const s of STORES) {
        const os = tx.objectStore(s);
        for (const rec of await wrap(os.getAll())) if (rec.updatedAt > 0) os.put({ ...rec, _dirty: 1 });
      }
    }
    tx.objectStore('meta').put(code, 'familyCode');
    tx.objectStore('meta').put(seq || 0, 'lastSeq');
    await done(tx);
  },

  /** Swap this device's records for the ones given (plus the defaults they don't cover). */
  async replaceAll(data) {
    const d = await open();
    const tx = d.transaction(STORES, 'readwrite');
    for (const s of STORES) {
      const os = tx.objectStore(s);
      os.clear();
      for (const rec of [...(DEFAULTS[s] || []), ...(data[s] || [])]) os.put({ ...rec, _dirty: 0 });
    }
    await done(tx);
  },

  /** Replace everything (used by "restore backup"). Records are marked dirty so they upload. */
  async importAll(data) {
    const d = await open();
    const tx = d.transaction(STORES, 'readwrite');
    for (const s of STORES) {
      const os = tx.objectStore(s);
      for (const rec of data[s] || []) os.put({ ...rec, updatedAt: Math.max(rec.updatedAt || 0, Date.now()), _dirty: 1 });
    }
    await done(tx);
  },

  async exportAll() {
    const out = { app: 'sprout-savings', version: 1, exportedAt: new Date().toISOString() };
    for (const s of STORES) out[s] = (await this.all(s)).map(({ _dirty, ...r }) => r);
    return out;
  },
};
