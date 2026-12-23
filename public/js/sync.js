// Two-way sync between the on-device IndexedDB and a server: either the home
// server (server.js) or, on the public site, the Cloudflare Worker, where a
// family code says whose data it is. Changes wait in IndexedDB while offline.
import { db } from './db.js';
import { CLOUD_URL, IS_PUBLIC_SITE } from './config.js';

const MAX_PUSH = 500; // records per request
const EMPTY = { kids: [], transactions: [], rates: [], settings: [] };

async function post(path, body, code) {
  const res = await fetch(CLOUD_URL ? `${CLOUD_URL}/${path}` : path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(code && { Authorization: `Bearer ${code}` }) },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { status: res.status });
  return res.json();
}

/** Tidies a typed code: ignores case, spaces and dashes, and fixes look-alike letters. */
export function normalizeCode(text) {
  const c = String(text).toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return c.length === 24 ? c.match(/.{4}/g).join('-') : null;
}

/** At most MAX_PUSH records, plus whether any were left for the next request. */
function firstChunk(changes) {
  const out = {};
  let room = MAX_PUSH, more = false;
  for (const [store, recs] of Object.entries(changes)) {
    out[store] = recs.slice(0, room);
    if (out[store].length < recs.length) more = true;
    room -= out[store].length;
  }
  return { out, more };
}

export function createSync({ onRemoteChange, onStatus }) {
  let current = null, again = false, timer = null;

  async function run() {
    if (IS_PUBLIC_SITE && !CLOUD_URL) { onStatus('local'); return; }
    const code = CLOUD_URL ? await db.getMeta('familyCode', null) : null;
    if (CLOUD_URL && !code) { onStatus('local'); return; }
    if (!navigator.onLine) { onStatus('offline'); return; }
    onStatus('syncing');
    try {
      const since = await db.getMeta('lastSeq', 0);
      const { out: changes, more } = firstChunk(await db.collectDirty());
      const data = await post('api/sync', { since, changes }, code);
      await db.markClean(changes);
      const changed = await db.applyRemote(data.changes || {});
      await db.setMeta('lastSeq', data.seq);
      await db.setMeta('lastSyncAt', Date.now());
      if (more) again = true;
      onStatus('synced');
      if (changed) onRemoteChange();
    } catch (err) {
      onStatus(!navigator.onLine ? 'offline' : err.status === 401 ? 'bad-code' : 'no-server');
    }
  }

  function syncNow() {
    if (current) { again = true; return current.catch(() => {}); }
    current = run().finally(() => {
      current = null;
      if (again) { again = false; return syncNow(); }
    });
    return current;
  }

  /** Runs fn while no sync is in progress, then syncs. */
  async function exclusive(fn) {
    while (current) await current.catch(() => {});
    current = fn().finally(() => { current = null; again = false; });
    await current;
    await syncNow();
  }

  /** Start a new family from what is on this device. */
  const startFamily = () => exclusive(async () => {
    const { code } = await post('api/family', {});
    await db.linkFamily(code);
  });

  /** Join an existing family: its data replaces what is on this device. */
  const joinFamily = (code) => exclusive(async () => {
    const data = await post('api/sync', { since: 0, changes: EMPTY }, code); // fails if the code is wrong
    await db.replaceAll(data.changes);
    await db.linkFamily(code, data.seq);
  });

  /** Stop syncing on this device. Its data stays here. */
  const leaveFamily = () => exclusive(() => db.setMeta('familyCode', null));

  /** Sync soon (batches quick bursts of changes). */
  function schedule(delay = 800) {
    clearTimeout(timer);
    timer = setTimeout(syncNow, delay);
  }

  window.addEventListener('online', () => syncNow());
  window.addEventListener('offline', () => syncNow());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
  setInterval(() => { if (!document.hidden) syncNow(); }, 30_000);

  return { syncNow, schedule, startFamily, joinFamily, leaveFamily };
}
