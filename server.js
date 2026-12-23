// Sprout Savings — tiny sync server.
// Zero dependencies: Node's built-in http + node:sqlite (Node 22.13+ / 24+).
//
//   node server.js                 -> http://localhost:8080
//   PORT=3000 node server.js
//   SSL_KEY=key.pem SSL_CERT=cert.pem node server.js   -> https (needed for phones on your Wi-Fi)

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'sprout.db');
const PORT = Number(process.env.PORT || 8080);
const MAX_BODY = 2 * 1024 * 1024;

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO meta (key, value) VALUES ('seq', 0);

  CREATE TABLE IF NOT EXISTS kids (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    avatar     TEXT NOT NULL DEFAULT '🦊',
    color      TEXT NOT NULL DEFAULT '#caffbf',
    goalName   TEXT NOT NULL DEFAULT '',
    goalAmount REAL NOT NULL DEFAULT 0,
    createdAt  INTEGER NOT NULL,
    updatedAt  INTEGER NOT NULL,
    deleted    INTEGER NOT NULL DEFAULT 0,
    seq        INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id        TEXT PRIMARY KEY,
    kidId     TEXT NOT NULL,
    type      TEXT NOT NULL CHECK (type IN ('deposit', 'withdraw')),
    amount    REAL NOT NULL CHECK (amount > 0),
    note      TEXT NOT NULL DEFAULT '',
    at        INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL,
    deleted   INTEGER NOT NULL DEFAULT 0,
    seq       INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tx_kid ON transactions (kidId, at);

  CREATE TABLE IF NOT EXISTS rates (
    id          TEXT PRIMARY KEY,
    rate        REAL NOT NULL,
    period      TEXT NOT NULL CHECK (period IN ('minute', 'hour', 'day', 'week', 'month', 'year')),
    effectiveAt INTEGER NOT NULL,
    updatedAt   INTEGER NOT NULL,
    deleted     INTEGER NOT NULL DEFAULT 0,
    seq         INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    id        TEXT PRIMARY KEY,
    value     TEXT NOT NULL,  -- JSON
    updatedAt INTEGER NOT NULL,
    seq       INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_kids_seq     ON kids (seq);
  CREATE INDEX IF NOT EXISTS idx_tx_seq       ON transactions (seq);
  CREATE INDEX IF NOT EXISTS idx_rates_seq    ON rates (seq);
  CREATE INDEX IF NOT EXISTS idx_settings_seq ON settings (seq);
`);

// Column definitions + validators for each synced table.
const str = (max) => (v) => (typeof v === 'string' && v.length <= max ? v : undefined);
const num = (min, max) => (v) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined);
const int = (v) => (Number.isInteger(v) && v >= 0 ? v : undefined);
const bool = (v) => (v ? 1 : 0);
const oneOf = (...opts) => (v) => (opts.includes(v) ? v : undefined);

const TABLES = {
  kids: {
    id: str(64), name: str(40), avatar: str(16), color: str(16), goalName: str(60),
    goalAmount: num(0, 1e9), createdAt: int, updatedAt: int, deleted: bool,
  },
  transactions: {
    id: str(64), kidId: str(64), type: oneOf('deposit', 'withdraw'), amount: num(0.01, 1e9),
    note: str(80), at: int, updatedAt: int, deleted: bool,
  },
  rates: {
    id: str(64), rate: num(-99, 1000), period: oneOf('minute', 'hour', 'day', 'week', 'month', 'year'),
    effectiveAt: int, updatedAt: int, deleted: bool,
  },
  settings: {
    id: str(40), value: (v) => { const s = JSON.stringify(v ?? null); return s.length <= 2000 ? s : undefined; },
    updatedAt: int,
  },
};

const stmts = {};
for (const [table, cols] of Object.entries(TABLES)) {
  const names = Object.keys(cols);
  stmts[table] = {
    get: db.prepare(`SELECT updatedAt FROM ${table} WHERE id = ?`),
    upsert: db.prepare(
      `INSERT INTO ${table} (${names.join(', ')}, seq) VALUES (${names.map(() => '?').join(', ')}, ?)
       ON CONFLICT (id) DO UPDATE SET ${names.filter((n) => n !== 'id').map((n) => `${n} = excluded.${n}`).join(', ')}, seq = excluded.seq`
    ),
    since: db.prepare(`SELECT ${names.join(', ')} FROM ${table} WHERE seq > ? ORDER BY seq`),
  };
}
const nextSeq = db.prepare(`UPDATE meta SET value = value + 1 WHERE key = 'seq' RETURNING value`);
const currentSeq = db.prepare(`SELECT value FROM meta WHERE key = 'seq'`);

function clean(table, rec) {
  if (!rec || typeof rec !== 'object') return null;
  const out = {};
  for (const [col, check] of Object.entries(TABLES[table])) {
    const v = check(rec[col]);
    if (v === undefined) return null;
    out[col] = v;
  }
  return out;
}

// Last-write-wins merge. Every accepted row gets a new server sequence number,
// so clients can ask "what changed since seq N?".
function sync({ since = 0, changes = {} }) {
  let accepted = 0, rejected = 0;
  db.exec('BEGIN');
  try {
    for (const table of Object.keys(TABLES)) {
      const rows = Array.isArray(changes[table]) ? changes[table] : [];
      for (const raw of rows) {
        const rec = clean(table, raw);
        if (!rec) { rejected++; continue; }
        const existing = stmts[table].get.get(rec.id);
        if (existing && existing.updatedAt >= rec.updatedAt) continue;
        const seq = nextSeq.get().value;
        stmts[table].upsert.run(...Object.keys(TABLES[table]).map((c) => rec[c]), seq);
        accepted++;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const out = {};
  const sinceSeq = Number.isInteger(since) ? since : 0;
  for (const table of Object.keys(TABLES)) {
    out[table] = stmts[table].since.all(sinceSeq).map((r) => {
      const row = { ...r };
      if (table === 'settings') row.value = JSON.parse(row.value);
      if ('deleted' in row) row.deleted = !!row.deleted;
      return row;
    });
  }
  return { seq: currentSeq.get().value, accepted, rejected, changes: out };
}

// ---------- HTTP ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('bad json'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://x');

  if (url.pathname === '/api/health') {
    return send(res, 200, JSON.stringify({ ok: true, seq: currentSeq.get().value }), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  }
  if (url.pathname === '/api/sync' && req.method === 'POST') {
    try {
      const body = await readJson(req);
      const result = sync(body);
      return send(res, 200, JSON.stringify(result), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    } catch (err) {
      console.error('sync failed:', err.message);
      return send(res, err.status || 500, JSON.stringify({ error: err.message }), { 'Content-Type': 'application/json' });
    }
  }
  if (url.pathname.startsWith('/api/')) return send(res, 404, 'Not found');

  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    const ext = path.extname(file);
    const noCache = ext === '.html' || file.endsWith('sw.js') || ext === '.webmanifest';
    send(res, 200, req.method === 'HEAD' ? undefined : data, {
      'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=300',
    });
  });
}

const { SSL_KEY, SSL_CERT } = process.env;
const server = SSL_KEY && SSL_CERT
  ? https.createServer({ key: fs.readFileSync(SSL_KEY), cert: fs.readFileSync(SSL_CERT) }, handler)
  : http.createServer(handler);

server.listen(PORT, () => {
  const proto = SSL_KEY && SSL_CERT ? 'https' : 'http';
  console.log(`🌱 Sprout Savings running at ${proto}://localhost:${PORT}`);
  console.log(`   Database: ${DB_PATH}`);
});
