// Sprout Savings cloud sync: a Cloudflare Worker in front of a D1 database.
//
//   POST /api/family  -> { code }   start a new family (the code is shown once here, never stored)
//   POST /api/sync                  push/pull changes; needs "Authorization: Bearer <family code>"
import { TABLES, clean } from '../../shared/records.js';

const MAX_BODY = 1024 * 1024;
const MAX_RECORDS = 10_000; // per family
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // 32 symbols, no I L O U
const CODE_LENGTH = 24; // 120 random bits

const fail = (status, message) => Object.assign(new Error(message), { status });

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return Array.from(bytes, (b) => ALPHABET[b % 32]).join('').match(/.{4}/g).join('-');
}

async function familyId(code) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code.replaceAll('-', '')));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function createFamily(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const { success } = await env.CREATE_LIMIT.limit({ key: ip });
  if (!success) throw fail(429, 'Too many new families. Try again in a minute.');
  const code = newCode();
  await env.DB.prepare('INSERT INTO families (id, createdAt) VALUES (?, ?)').bind(await familyId(code), Date.now()).run();
  return { code };
}

async function authenticate(request, env) {
  const code = /^Bearer ([0-9A-Z-]{24,40})$/.exec(request.headers.get('Authorization') || '')?.[1];
  const id = code && await familyId(code);
  const family = id && await env.DB.prepare('SELECT id FROM families WHERE id = ?').bind(id).first();
  if (!family) throw fail(401, 'Unknown family code');
  return id;
}

async function readBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw fail(413, 'Too much data');
  let body;
  try { body = JSON.parse(text || '{}'); } catch { throw fail(400, 'Bad JSON'); }
  if (!body || typeof body !== 'object') throw fail(400, 'Bad JSON');
  return body;
}

// Last-write-wins merge. Each push gets the family's next sequence number,
// so devices can ask "what changed since seq N?".
async function sync(request, env) {
  const family = await authenticate(request, env);
  const { since, changes } = await readBody(request);
  const rows = [];
  let rejected = 0;
  for (const store of Object.keys(TABLES)) {
    for (const raw of Array.isArray(changes?.[store]) ? changes[store] : []) {
      const rec = clean(store, raw);
      if (!rec) { rejected++; continue; }
      if (store === 'settings') rec.value = JSON.parse(rec.value);
      else rec.deleted = !!rec.deleted;
      rows.push({ store, id: rec.id, updatedAt: rec.updatedAt, data: JSON.stringify(rec) });
    }
  }

  const statements = [];
  if (rows.length) {
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM records WHERE family = ?').bind(family).first();
    if (n + rows.length > MAX_RECORDS) throw fail(413, 'This family has reached its storage limit');
    statements.push(
      env.DB.prepare('UPDATE families SET seq = seq + 1 WHERE id = ?').bind(family),
      env.DB.prepare(`
        INSERT INTO records (family, store, id, data, updatedAt, seq)
        SELECT ?1, j.value ->> 'store', j.value ->> 'id', j.value ->> 'data', j.value ->> 'updatedAt',
               (SELECT seq FROM families WHERE id = ?1)
        FROM json_each(?2) AS j WHERE true
        ON CONFLICT (family, store, id) DO UPDATE
          SET data = excluded.data, updatedAt = excluded.updatedAt, seq = excluded.seq
          WHERE excluded.updatedAt > records.updatedAt`).bind(family, JSON.stringify(rows)),
    );
  }
  statements.push(
    env.DB.prepare('SELECT seq FROM families WHERE id = ?').bind(family),
    env.DB.prepare('SELECT store, data FROM records WHERE family = ? AND seq > ? ORDER BY seq')
      .bind(family, Number.isSafeInteger(since) ? since : 0),
  );
  // A D1 batch is one transaction, so the merge and the read agree with each other.
  const results = await env.DB.batch(statements);
  const [seqResult, changed] = results.slice(-2);

  const out = Object.fromEntries(Object.keys(TABLES).map((t) => [t, []]));
  for (const row of changed.results) out[row.store].push(JSON.parse(row.data));
  return { seq: seqResult.results[0].seq, rejected, changes: out };
}

export default {
  async fetch(request, env) {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' };
    const origin = request.headers.get('Origin');
    if (origin && env.ALLOWED_ORIGINS.split(',').includes(origin)) headers['Access-Control-Allow-Origin'] = origin;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        ...headers,
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '86400',
      } });
    }

    const route = `${request.method} ${new URL(request.url).pathname}`;
    try {
      if (route === 'POST /api/family') return Response.json(await createFamily(request, env), { headers });
      if (route === 'POST /api/sync') return Response.json(await sync(request, env), { headers });
      throw fail(404, 'Not found');
    } catch (err) {
      if (!err.status) console.error('request failed:', err.message);
      return Response.json({ error: err.status ? err.message : 'Something went wrong' }, { status: err.status || 500, headers });
    }
  },
};
