// Two-way sync between the on-device IndexedDB and the server's SQLite.
// Works whenever the network is available; otherwise changes wait in IndexedDB.
import { db } from './db.js';

export function createSync({ onRemoteChange, onStatus }) {
  let running = false, again = false, timer = null;

  async function syncNow() {
    if (running) { again = true; return; }
    if (!navigator.onLine) { onStatus('offline'); return; }
    running = true;
    onStatus('syncing');
    try {
      const since = await db.getMeta('lastSeq', 0);
      const changes = await db.collectDirty();
      const res = await fetch('api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ since, changes }),
        cache: 'no-store',
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      await db.markClean(changes);
      const changed = await db.applyRemote(data.changes || {});
      await db.setMeta('lastSeq', data.seq);
      await db.setMeta('lastSyncAt', Date.now());
      onStatus('synced');
      if (changed) onRemoteChange();
    } catch (err) {
      onStatus(navigator.onLine ? 'no-server' : 'offline');
    } finally {
      running = false;
      if (again) { again = false; syncNow(); }
    }
  }

  /** Sync soon (batches quick bursts of changes). */
  function schedule(delay = 800) {
    clearTimeout(timer);
    timer = setTimeout(syncNow, delay);
  }

  window.addEventListener('online', () => syncNow());
  window.addEventListener('offline', () => onStatus('offline'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
  setInterval(() => { if (!document.hidden) syncNow(); }, 30_000);

  return { syncNow, schedule };
}
