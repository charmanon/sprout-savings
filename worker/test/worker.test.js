// Runs the real Worker and a throwaway local D1 database through wrangler.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 19000 + Math.floor(Math.random() * 1000);
const cwd = path.join(import.meta.dirname, '..');
const wrangler = path.join(cwd, 'node_modules/wrangler/bin/wrangler.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sprout-worker-'));
const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };
const ORIGIN = 'https://charmanon.github.io';
let proc;

const post = (p, body, code) => fetch(`http://127.0.0.1:${PORT}${p}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(code && { Authorization: `Bearer ${code}` }) },
  body: typeof body === 'string' ? body : JSON.stringify(body ?? {}),
});
const sync = async (code, body) => { const r = await post('/api/sync', body, code); assert.equal(r.status, 200); return r.json(); };
const family = async () => (await (await post('/api/family')).json()).code;

before(async () => {
  execFileSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', dir], { cwd, env, stdio: 'pipe' });
  proc = spawn(process.execPath, [wrangler, 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', dir], { cwd, env, stdio: 'ignore' });
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${PORT}/`); return; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  throw new Error('wrangler dev did not start');
});
after(async () => {
  const exited = new Promise((r) => proc.once('exit', r));
  proc.kill(); await exited;
  fs.rmSync(dir, { recursive: true, force: true });
});

const kid = { id: 'k1', name: 'Ava', avatar: '🦊', color: '#caffbf', goalName: '', goalAmount: 0, createdAt: 1, updatedAt: 10, deleted: false };

test('push, pull, last-write-wins, validation', async () => {
  const code = await family();
  assert.match(code, /^([0-9A-Z]{4}-){5}[0-9A-Z]{4}$/);
  const r1 = await sync(code, { since: 0, changes: {
    kids: [kid],
    transactions: [{ id: 't1', kidId: 'k1', type: 'steal', amount: 5, note: '', at: 2, updatedAt: 10, deleted: false }],
    settings: [{ id: 'currency', value: '€', updatedAt: 5 }],
  } });
  assert.equal(r1.rejected, 1);
  const r2 = await sync(code, { since: r1.seq, changes: { kids: [{ ...kid, name: 'Old', updatedAt: 5 }] } });
  assert.equal(r2.changes.kids.length, 0);
  const r3 = await sync(code, { since: r1.seq, changes: { kids: [{ ...kid, name: 'Ava B', updatedAt: 20 }] } });
  assert.equal(r3.changes.kids[0].name, 'Ava B');
  const all = await sync(code, { since: 0 });
  assert.deepEqual(all.changes.kids, [{ ...kid, name: 'Ava B', updatedAt: 20 }]);
  assert.equal(all.changes.settings[0].value, '€');
});

test('families cannot see or change each other', async () => {
  const [a, b] = [await family(), await family()];
  await sync(a, { since: 0, changes: { kids: [kid] } });
  assert.equal((await sync(b, { since: 0 })).changes.kids.length, 0);
  await sync(b, { since: 0, changes: { kids: [{ ...kid, name: 'Bea', updatedAt: 99 }] } });
  assert.equal((await sync(a, { since: 0 })).changes.kids[0].name, 'Ava');
});

test('refuses missing or unknown codes, bad input and other websites', async () => {
  assert.equal((await post('/api/sync', {})).status, 401);
  assert.equal((await post('/api/sync', {}, '0000-0000-0000-0000-0000-0000')).status, 401);
  const code = await family();
  assert.equal((await post('/api/sync', '{nope', code)).status, 400);
  assert.equal((await post('/api/sync', 'null', code)).status, 400);
  assert.equal((await post('/api/sync', JSON.stringify('x'.repeat(1024 * 1024)), code)).status, 413);
  const preflight = (Origin) => fetch(`http://127.0.0.1:${PORT}/api/sync`, { method: 'OPTIONS', headers: { Origin } });
  assert.equal((await preflight(ORIGIN)).headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal((await preflight('https://evil.example')).headers.get('access-control-allow-origin'), null);
});

test('limits how fast new families can be created', async () => {
  const statuses = [];
  for (let i = 0; i < 8; i++) statuses.push((await post('/api/family')).status);
  assert.ok(statuses.includes(429));
});
