import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 18000 + Math.floor(Math.random() * 1000);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sprout-'));
let proc;
const url = (p) => `http://localhost:${PORT}${p}`;
const post = (body) => fetch(url('/api/sync'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

before(async () => {
  proc = spawn(process.execPath, ['--no-warnings', 'server.js'], { env: { ...process.env, PORT, DB_PATH: path.join(dir, 't.db') }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(url('/api/health')); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
});
after(() => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

test('serves the app', async () => {
  const r = await fetch(url('/'));
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Sprout Savings/);
  assert.equal((await fetch(url('/../server.js'))).status, 404);
});

test('sync: push, pull, last-write-wins, validation', async () => {
  const kid = { id: 'k1', name: 'Ava', avatar: '🦊', color: '#caffbf', goalName: '', goalAmount: 0, createdAt: 1, updatedAt: 10, deleted: false };
  const tx = { id: 't1', kidId: 'k1', type: 'deposit', amount: 5, note: '', at: 2, updatedAt: 10, deleted: false };
  const bad = { id: 't2', kidId: 'k1', type: 'steal', amount: 5, note: '', at: 2, updatedAt: 10, deleted: false };
  const r1 = await post({ since: 0, changes: { kids: [kid], transactions: [tx, bad], settings: [{ id: 'currency', value: '€', updatedAt: 5 }] } });
  assert.equal(r1.accepted, 3);
  assert.equal(r1.rejected, 1);

  // older write loses
  const r2 = await post({ since: r1.seq, changes: { kids: [{ ...kid, name: 'Old', updatedAt: 5 }] } });
  assert.equal(r2.accepted, 0);
  assert.equal(r2.changes.kids.length, 0);

  // newer write wins and is returned to other devices
  const r3 = await post({ since: r1.seq, changes: { kids: [{ ...kid, name: 'Ava B', updatedAt: 20 }] } });
  assert.equal(r3.changes.kids[0].name, 'Ava B');

  const all = await post({ since: 0, changes: {} });
  assert.equal(all.changes.transactions.length, 1);
  assert.equal(all.changes.settings[0].value, '€');
  assert.equal(all.changes.kids[0].deleted, false);
});
