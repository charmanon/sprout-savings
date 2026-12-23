// Address of the Cloudflare sync Worker (see /worker). Empty = cloud sync is off.
const SYNC_URL = 'https://sprout-sync.sprout-sync.workers.dev';

// Only the public GitHub Pages site uses the cloud. At home, server.js syncs by itself.
export const CLOUD_URL = location.hostname.endsWith('.github.io') ? SYNC_URL : '';
export const IS_PUBLIC_SITE = location.hostname.endsWith('.github.io');
