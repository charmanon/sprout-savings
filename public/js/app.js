import { db } from './db.js';
import { hashPin } from './sha256.js';
import { simulate, project, currentRate, activeRates, ticksToGoal, PERIODS } from './growth.js';
import { renderChart, timeFormatter } from './chart.js';
import { createSync, normalizeCode } from './sync.js';
import { CLOUD_URL } from './config.js';

const AVATARS = ['🦊', '🐼', '🐸', '🦁', '🐯', '🐨', '🐙', '🦄', '🐢', '🐝', '🐧', '🐶', '🐱', '🐰', '🦖', '🚀'];
const COLORS = ['#ffd6a5', '#caffbf', '#9bf6ff', '#bdb2ff', '#ffc6ff', '#fdffb6', '#ffadad', '#a0c4ff'];
const TIPS = [
  'When your money grows, the new money grows too. That is called <b>compound interest</b>!',
  'The longer you leave your money alone, the faster it grows. Patience pays!',
  'Saving a little bit often can beat saving a lot just once.',
  'Taking money out means it stops growing. Think before you spend!',
  'Setting a goal helps you save. What are you saving for?',
  'Real banks pay interest too, but usually much slower than in Sprout.',
  'Investing means putting money to work so it can grow over time.',
];

const app = document.getElementById('app');
const state = {
  kids: [], txns: [], rates: [], settings: {},
  view: 'home', kidId: null, admin: false,
  sync: 'idle', lastSyncAt: 0, familyCode: null,
  wait: 12, chartView: 'chart',
  tip: Math.floor(Math.random() * TIPS.length),
};

// ---------- helpers ----------
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const setting = (k, d) => (state.settings[k] !== undefined ? state.settings[k] : d);
const money = (v, digits = 2) => esc(setting('currency', '$')) + Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const moneyPlain = (v, digits = 2) => setting('currency', '$') + Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const kid = () => state.kids.find((k) => k.id === state.kidId);
const kidTxns = (id) => state.txns.filter((t) => t.kidId === id && !t.deleted);
const rateNow = () => currentRate(state.rates);
const pct = (r) => `${Number(r).toLocaleString(undefined, { maximumFractionDigits: 3 })}%`;

function duration(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function plural(n, period) {
  const p = PERIODS[period];
  return `${n.toLocaleString()} ${n === 1 ? p.one : p.many}`;
}

function summary(k, until = Date.now()) {
  const txns = kidTxns(k.id);
  const start = Math.min(k.createdAt, ...txns.map((t) => t.at));
  const N = 90;
  const sampleTimes = [];
  for (let i = 0; i <= N; i++) sampleTimes.push(start + ((until - start) * i) / N);
  return simulate({ txns, rates: state.rates, until, sampleTimes });
}

// ---------- data ----------
async function load() {
  const [kids, txns, rates, settings] = await Promise.all(['kids', 'transactions', 'rates', 'settings'].map((s) => db.all(s)));
  state.kids = kids.filter((k) => !k.deleted).sort((a, b) => a.createdAt - b.createdAt);
  state.txns = txns;
  state.rates = rates;
  state.settings = Object.fromEntries(settings.map((s) => [s.id, s.value]));
  state.lastSyncAt = await db.getMeta('lastSyncAt', 0);
  state.familyCode = await db.getMeta('familyCode', null);
  if (state.kidId && !kid()) { state.kidId = null; if (state.view === 'kid') state.view = 'home'; }
}

async function save(store, rec) {
  await db.put(store, rec);
  await load();
  render();
  sync.schedule();
}

const sync = createSync({
  onStatus: (s) => { state.sync = s; updateSyncBadge(); },
  onRemoteChange: async () => { await load(); if (!document.querySelector('.modal')) render(); },
});

// ---------- rendering ----------
function syncLabel() {
  return {
    idle: ['☁️', 'Checking…'], syncing: ['🔄', 'Saving…'], synced: ['✅', 'Saved & synced'],
    offline: ['📴', 'Offline — saved on this device'], 'no-server': ['💾', 'Saved on this device'],
    'bad-code': ['⚠️', 'Family code not recognised'],
  }[state.sync] || ['💾', 'Saved on this device'];
}

function updateSyncBadge() {
  const b = document.getElementById('sync-badge');
  if (!b) return;
  const [icon, text] = syncLabel();
  b.innerHTML = `<span aria-hidden="true">${icon}</span><span class="sync-text">${text}</span>`;
  b.title = text;
}

function header(title, { back = false } = {}) {
  const [icon, text] = syncLabel();
  return `
  <header class="topbar">
    ${back ? `<button class="icon-btn" data-action="home" aria-label="Back">←</button>` : `<div class="brand"><span class="brand-mark" aria-hidden="true">🌱</span> Sprout</div>`}
    <h1 class="topbar-title">${title}</h1>
    <div class="topbar-right">
      <span id="sync-badge" class="sync-badge" title="${text}"><span aria-hidden="true">${icon}</span><span class="sync-text">${text}</span></span>
      ${state.view !== 'admin' ? `<button class="icon-btn" data-action="admin" aria-label="Grown-up settings">⚙️</button>` : ''}
    </div>
  </header>`;
}

function render() {
  if (state.view === 'kid' && kid()) renderKid();
  else if (state.view === 'admin' && state.admin) renderAdmin();
  else { state.view = 'home'; renderHome(); }
}

function renderHome() {
  const r = rateNow();
  const cards = state.kids.map((k) => {
    const s = summary(k);
    return `
      <button class="kid-card" data-action="open-kid" data-id="${k.id}" style="--kid:${esc(k.color)}">
        <span class="avatar big" aria-hidden="true">${esc(k.avatar)}</span>
        <span class="kid-name">${esc(k.name)}</span>
        <span class="kid-balance">${money(s.balance)}</span>
        <span class="kid-earned">🌱 +${money(s.earned)} grown</span>
      </button>`;
  }).join('');
  app.innerHTML = `
    ${header('Who is saving today?')}
    <main class="page">
      <section class="hello">
        <div class="hello-plant" aria-hidden="true">🪴</div>
        <div>
          <h2>Watch your money grow!</h2>
          <p>Right now money grows <b>${pct(r.rate)} ${PERIODS[r.period].every}</b>.</p>
        </div>
      </section>
      ${state.kids.length ? `<div class="kid-grid">${cards}</div>` : `
        <div class="empty card">
          <div class="empty-emoji" aria-hidden="true">👋</div>
          <h2>No savers yet</h2>
          <p>Ask a grown-up to tap <b>⚙️</b> and add you!</p>
          <button class="btn primary" data-action="admin">Grown-up: add a saver</button>
        </div>`}
    </main>`;
}

function historyItems(k, s) {
  const items = kidTxns(k.id).map((t) => ({ ...t, kind: t.type }))
    .concat(s.growth.map((g) => ({ ...g, kind: 'growth' })))
    .sort((a, b) => b.at - a.at)
    .slice(0, 40);
  if (!items.length) return `<p class="muted">Nothing yet. Add some money to get started!</p>`;
  return `<ul class="history">${items.map((it) => {
    const date = new Date(it.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    let icon, label, amt, cls;
    if (it.kind === 'deposit') { icon = '🪙'; label = it.note || 'Added money'; amt = '+' + money(it.amount); cls = 'pos'; }
    else if (it.kind === 'withdraw') { icon = '🛍️'; label = it.note || 'Took money out'; amt = '−' + money(it.amount); cls = 'neg'; }
    else { icon = '🌱'; label = `Money grew${it.ticks > 1 ? ` (${plural(it.ticks, it.period)})` : ''}`; amt = (it.amount >= 0 ? '+' : '−') + money(Math.abs(it.amount)); cls = it.amount >= 0 ? 'grow' : 'neg'; }
    const del = state.admin && it.kind !== 'growth' ? `<button class="icon-btn small" data-action="delete-tx" data-id="${it.id}" aria-label="Delete this entry">🗑️</button>` : '';
    return `<li class="hist-item"><span class="hist-icon" aria-hidden="true">${icon}</span><span class="hist-main"><span class="hist-label">${esc(label)}</span><span class="hist-date">${date}</span></span><span class="hist-amt ${cls}">${amt}</span>${del}</li>`;
  }).join('')}</ul>`;
}

function renderKid() {
  const k = kid();
  const now = Date.now();
  const s = summary(k, now);
  const r = rateNow();
  const per = PERIODS[r.period];
  const nextGain = s.balance * (r.rate / 100);
  const proj = project({ balance: s.balance, rate: r.rate, period: r.period, from: now, ticks: state.wait });
  const future = proj[proj.length - 1].v;
  const goal = k.goalAmount > 0 ? k.goalAmount : 0;
  const goalPct = goal ? Math.min(100, (s.balance / goal) * 100) : 0;
  const ticksGoal = goal ? ticksToGoal(s.balance, goal, r.rate) : 0;
  const per100 = 100 * (r.rate / 100);

  let goalText = '';
  if (goal) {
    if (s.balance >= goal) goalText = `🎉 You did it! You have enough for <b>${esc(k.goalName || 'your goal')}</b>!`;
    else if (ticksGoal === Infinity) goalText = `You need <b>${money(goal - s.balance)}</b> more. Add some money to start growing!`;
    else goalText = `You need <b>${money(goal - s.balance)}</b> more. If you just wait, you'll get there in about <b>${plural(ticksGoal, r.period)}</b>.`;
  }

  const maxWait = r.period === 'minute' ? 120 : r.period === 'hour' ? 72 : r.period === 'day' ? 120 : r.period === 'week' ? 104 : r.period === 'month' ? 60 : 30;
  if (state.wait > maxWait) state.wait = maxWait;

  app.innerHTML = `
    ${header(esc(k.name), { back: true })}
    <main class="page kid-page" style="--kid:${esc(k.color)}">
      <section class="card hero">
        <div class="hero-top">
          <span class="avatar huge" aria-hidden="true">${esc(k.avatar)}</span>
          <div>
            <div class="hero-label">My money</div>
            <div class="hero-balance" id="hero-balance" data-value="${s.balance}">${money(s.balance)}</div>
            <div class="hero-sub">🌱 Grown so far: <b>${money(s.earned)}</b></div>
          </div>
        </div>
        <div class="rate-pill">
          <span>📈 Grows <b>${pct(r.rate)} ${per.every}</b></span>
          <span class="next" id="next-growth" data-at="${s.nextGrowthAt || ''}">${s.balance > 0 && r.rate !== 0 ? `Next: ${nextGain >= 0 ? '+' : '−'}${money(Math.abs(nextGain))} in <span class="countdown">${duration((s.nextGrowthAt || now) - now)}</span>` : ''}</span>
        </div>
        <div class="actions">
          <button class="btn big primary" data-action="deposit">➕ Add money</button>
          <button class="btn big secondary" data-action="withdraw" ${s.balance <= 0 ? 'disabled' : ''}>➖ Take out</button>
        </div>
      </section>

      ${goal ? `
      <section class="card goal">
        <div class="goal-head"><h2>🎯 Saving for: ${esc(k.goalName || 'My goal')}</h2><span class="goal-num">${money(s.balance, 0)} / ${money(goal, 0)}</span></div>
        <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${goalPct.toFixed(0)}" aria-label="Goal progress">
          <div class="progress-fill" style="width:${goalPct}%"></div>
          <span class="progress-emoji" style="left:${goalPct}%" aria-hidden="true">${esc(k.avatar)}</span>
        </div>
        <p>${goalText}</p>
      </section>` : ''}

      <section class="card chart-card viz-root">
        <div class="chart-head">
          <h2>Watch your money grow</h2>
          <div class="seg" role="group" aria-label="Show as">
            <button class="seg-btn ${state.chartView === 'chart' ? 'on' : ''}" data-action="chart-view" data-v="chart" aria-pressed="${state.chartView === 'chart'}">📈 Chart</button>
            <button class="seg-btn ${state.chartView === 'table' ? 'on' : ''}" data-action="chart-view" data-v="table" aria-pressed="${state.chartView === 'table'}">📋 Table</button>
          </div>
        </div>
        <div class="legend">
          <span><i class="swatch actual"></i>My money</span>
          <span><i class="swatch projection"></i>If I wait ${plural(state.wait, r.period)}</span>
        </div>
        <div id="chart" class="chart" ${state.chartView === 'table' ? 'hidden' : ''}></div>
        <div id="chart-table" class="chart-table" ${state.chartView === 'chart' ? 'hidden' : ''}></div>
        <div class="time-machine">
          <label for="wait">🕰️ Time machine: wait <b id="wait-label">${plural(state.wait, r.period)}</b></label>
          <input id="wait" type="range" min="0" max="${maxWait}" step="1" value="${state.wait}">
          <p class="future" id="future-text">${futureText(s.balance, future, r)}</p>
        </div>
      </section>

      <section class="card learn">
        <h2>💡 How does it grow?</h2>
        <p>${pct(r.rate)} ${per.every} means for every <b>${money(100, 0)}</b> you have, you get <b>${money(per100)}</b> more ${per.every}.</p>
        <p class="tip">${TIPS[state.tip % TIPS.length]}</p>
        <button class="btn link" data-action="next-tip">Another tip →</button>
      </section>

      <section class="card">
        <h2>📒 My money diary</h2>
        ${historyItems(k, s)}
      </section>
    </main>`;

  drawChart(s, proj);
  document.getElementById('wait').addEventListener('input', (e) => {
    state.wait = Number(e.target.value);
    const p2 = project({ balance: s.balance, rate: r.rate, period: r.period, from: now, ticks: state.wait });
    document.getElementById('wait-label').textContent = plural(state.wait, r.period);
    document.querySelector('.legend span:last-child').lastChild.textContent = `If I wait ${plural(state.wait, r.period)}`;
    document.getElementById('future-text').innerHTML = futureText(s.balance, p2[p2.length - 1].v, r);
    drawChart(s, p2);
  });
}

function futureText(balance, future, r) {
  if (balance <= 0) return 'Add some money and see what the future looks like!';
  if (state.wait === 0) return 'Slide to look into the future!';
  const diff = future - balance;
  if (r.rate === 0) return 'Your money is not growing right now.';
  return diff >= 0
    ? `If you wait ${plural(state.wait, r.period)}, you could have <b>${money(future)}</b>. That's <b>${money(diff)}</b> more, without adding a thing! ✨`
    : `If you wait ${plural(state.wait, r.period)}, you'd have <b>${money(future)}</b>. Sometimes investments go down!`;
}

let lastChartArgs = null;
function drawChart(s, proj) {
  lastChartArgs = [s, proj];
  const host = document.getElementById('chart');
  const actual = s.points;
  const projection = state.wait > 0 ? proj : [];
  if (host && !host.hidden) renderChart(host, { actual, projection, money: moneyPlain });
  const table = document.getElementById('chart-table');
  if (table && !table.hidden) {
    const rows = [];
    const step = Math.max(1, Math.floor(actual.length / 10));
    for (let i = 0; i < actual.length; i += step) rows.push({ ...actual[i], kind: 'My money' });
    rows.push({ ...actual[actual.length - 1], kind: 'My money (now)' });
    const pStep = Math.max(1, Math.floor(projection.length / 6));
    for (let i = pStep; i < projection.length; i += pStep) rows.push({ ...projection[i], kind: 'If I wait' });
    if (projection.length > 1 && (projection.length - 1) % pStep) rows.push({ ...projection[projection.length - 1], kind: 'If I wait' });
    const fmt = timeFormatter(rows[rows.length - 1].t - rows[0].t);
    table.innerHTML = `<table><thead><tr><th>When</th><th>What</th><th class="num">Money</th></tr></thead><tbody>${
      rows.map((d) => `<tr><td>${new Date(d.t).toLocaleDateString([], { month: 'short', day: 'numeric' })} ${fmt(d.t).includes(':') ? fmt(d.t) : ''}</td><td>${d.kind}</td><td class="num">${money(d.v)}</td></tr>`).join('')
    }</tbody></table>`;
  }
}

let lastWidth = 0;
new ResizeObserver(() => {
  const w = app.clientWidth;
  if (w === lastWidth) return;
  lastWidth = w;
  if (state.view === 'kid' && lastChartArgs && document.getElementById('chart')) drawChart(...lastChartArgs);
}).observe(app);

function renderAdmin() {
  const r = rateNow();
  const history = activeRates(state.rates).slice().reverse();
  const kidsRows = state.kids.map((k) => {
    const s = summary(k);
    return `<li class="admin-kid"><span class="avatar" style="background:${esc(k.color)}" aria-hidden="true">${esc(k.avatar)}</span>
      <span class="hist-main"><b>${esc(k.name)}</b><span class="muted">${money(s.balance)} · put in ${money(s.deposited)} · grew ${money(s.earned)}</span></span>
      <button class="btn small" data-action="edit-kid" data-id="${k.id}">Edit</button></li>`;
  }).join('');
  const lastSync = state.lastSyncAt ? new Date(state.lastSyncAt).toLocaleString() : 'never';

  app.innerHTML = `
    ${header('Grown-up settings', { back: true })}
    <main class="page admin">
      <section class="card">
        <h2>📈 Growth rate</h2>
        <p>Right now: <b>${pct(r.rate)} ${PERIODS[r.period].every}</b> (since ${r.effectiveAt ? new Date(r.effectiveAt).toLocaleString() : 'the start'}).</p>
        <form id="rate-form" class="rate-form">
          <label>Grow by
            <span class="input-suffix"><input name="rate" type="number" inputmode="decimal" step="0.01" min="-50" max="1000" value="${r.rate}" required><span>%</span></span>
          </label>
          <label>every
            <select name="period">${Object.entries(PERIODS).map(([key, p]) => `<option value="${key}" ${key === r.period ? 'selected' : ''}>${p.one}</option>`).join('')}</select>
          </label>
          <button class="btn primary" type="submit">Save rate</button>
        </form>
        <p class="muted small">New rates start now. Money already grown stays. Tip: use “every minute” for a fast demo, and a small rate like 1–5% “every week” for everyday use.</p>
        <details><summary>Rate history (${history.length})</summary>
          <ul class="rate-history">${history.map((h) => `<li>${pct(h.rate)} ${PERIODS[h.period].every} <span class="muted">from ${h.effectiveAt ? new Date(h.effectiveAt).toLocaleString() : 'the start'}</span></li>`).join('')}</ul>
        </details>
      </section>

      <section class="card">
        <div class="row-head"><h2>👧 Savers</h2><button class="btn primary small" data-action="add-kid">+ Add saver</button></div>
        ${state.kids.length ? `<ul class="admin-kids">${kidsRows}</ul>` : '<p class="muted">No savers yet.</p>'}
        <p class="muted small">While grown-up mode is on, a 🗑️ button appears in each saver's money diary to undo mistakes.</p>
      </section>

      <section class="card">
        <h2>⚙️ Other settings</h2>
        <form id="currency-form" class="inline-form">
          <label>Money symbol <input name="currency" maxlength="4" value="${esc(setting('currency', '$'))}" required></label>
          <button class="btn small" type="submit">Save</button>
        </form>
        <button class="btn" data-action="change-pin">🔑 Change grown-up PIN</button>
        ${setting('adminPin') === hashPin('1234') ? '<p class="warn">⚠️ You are still using the starting PIN <b>1234</b>. Please change it.</p>' : ''}
      </section>

      <section class="card">
        <h2>☁️ Data & sync</h2>
        ${syncSection(lastSync)}
        <div class="btn-row">
          <button class="btn" data-action="export">⬇️ Download backup</button>
          <label class="btn">⬆️ Restore backup<input type="file" accept="application/json" id="import-file" hidden></label>
        </div>
      </section>

      <button class="btn danger wide" data-action="lock">🔒 Leave grown-up mode</button>
    </main>`;

  document.getElementById('rate-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const rate = Number(f.get('rate'));
    const period = f.get('period');
    if (!Number.isFinite(rate) || rate < -50 || rate > 1000 || !PERIODS[period]) return toast('Please enter a rate between -50% and 1000%.');
    await save('rates', { id: uid(), rate, period, effectiveAt: Date.now(), deleted: false });
    toast(`Saved! Money now grows ${pct(rate)} ${PERIODS[period].every}.`);
  });
  document.getElementById('currency-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = String(new FormData(e.target).get('currency')).trim().slice(0, 4) || '$';
    await save('settings', { id: 'currency', value: v, updatedAt: 0 });
    toast('Money symbol saved.');
  });
  document.getElementById('import-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== 'sprout-savings') throw new Error();
      if (!confirm('Restore this backup? It will be merged with what is on this device.')) return;
      await db.importAll(data);
      await load(); render(); sync.schedule(0);
      toast('Backup restored.');
    } catch { toast('That file is not a Sprout backup.'); }
  });
}

function syncSection(lastSync) {
  const syncNow = `<p class="muted small">Last synced: ${lastSync}</p>
    <div class="btn-row"><button class="btn" data-action="sync-now">🔄 Sync now</button>`;
  if (state.familyCode) {
    return `<p>Sync is on. To add another device, open Sprout there, choose “I have a family code” and enter:</p>
      <p class="family-code"><code>${esc(state.familyCode)}</code></p>
      <p class="warn small">Keep this code private and somewhere safe. Anyone who has it can see and change your savers, and it can't be recovered if you lose it.</p>
      ${syncNow}<button class="btn" data-action="copy-code">📋 Copy code</button>
      <button class="btn" data-action="leave-family">Turn off sync here</button></div>`;
  }
  if (CLOUD_URL) {
    return `<p>Everything is saved only on this device. Turn on sync to share your savers between devices. Their names, entries and settings are then also stored online, behind a private family code.</p>
      <div class="btn-row"><button class="btn primary" data-action="start-family">☁️ Turn on sync</button>
      <button class="btn" data-action="join-family">I have a family code</button></div>`;
  }
  return `<p>Everything is saved on this device first, so the app works offline. When the server is reachable, changes sync to its database automatically.</p>${syncNow}</div>`;
}

// ---------- modals ----------
function openModal(html, { onClose } = {}) {
  closeModal();
  const wrap = document.createElement('div');
  wrap.className = 'modal';
  wrap.innerHTML = `<div class="modal-backdrop" data-action="close-modal"></div><div class="modal-sheet" role="dialog" aria-modal="true">${html}</div>`;
  wrap._onClose = onClose;
  document.body.append(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  return wrap;
}
function closeModal() {
  const m = document.querySelector('.modal');
  if (m) { m._onClose?.(); m.remove(); }
}

function keypad() {
  return `<div class="keypad">${['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'].map((k) => `<button type="button" class="key" data-key="${k}">${k}</button>`).join('')}</div>`;
}

function amountModal(type) {
  const k = kid();
  const s = summary(k);
  const max = type === 'withdraw' ? Math.floor(s.balance * 100) / 100 : 100000;
  let value = '';
  const m = openModal(`
    <h2>${type === 'deposit' ? '🪙 Add money' : '🛍️ Take money out'}</h2>
    <p class="muted">${type === 'deposit' ? 'How much do you want to put in?' : `You have ${money(s.balance)}. How much do you want to take out?`}</p>
    <div class="amount-display" aria-live="polite"><span class="cur">${esc(setting('currency', '$'))}</span><span id="amt">0</span></div>
    <div class="chips">${(type === 'deposit' ? [1, 5, 10, 20] : [1, 5, 10, max]).filter((v, i, a) => v > 0 && v <= max && a.indexOf(v) === i)
      .map((v) => `<button type="button" class="chip" data-chip="${v}">${v === max && type === 'withdraw' ? 'All' : money(v, v % 1 ? 2 : 0)}</button>`).join('')}</div>
    ${keypad()}
    <input id="note" class="note" maxlength="60" placeholder="${type === 'deposit' ? 'Where is it from? (birthday, chores…)' : 'What is it for? (optional)'}">
    <div class="btn-row">
      <button type="button" class="btn" data-action="close-modal">Cancel</button>
      <button type="button" class="btn primary" id="amt-ok" disabled>${type === 'deposit' ? 'Add it!' : 'Take it out'}</button>
    </div>`);
  const out = m.querySelector('#amt');
  const ok = m.querySelector('#amt-ok');
  const update = () => {
    out.textContent = value || '0';
    const n = Number(value);
    ok.disabled = !(n > 0 && n <= max);
    out.parentElement.classList.toggle('too-much', n > max);
  };
  m.querySelector('.keypad').addEventListener('click', (e) => {
    const key = e.target.dataset.key;
    if (!key) return;
    if (key === '⌫') value = value.slice(0, -1);
    else if (key === '.') { if (!value.includes('.')) value = (value || '0') + '.'; }
    else if (/\.\d{2}$/.test(value) || value.replace('.', '').length >= 7) return;
    else value = value === '0' ? key : value + key;
    update();
  });
  m.querySelector('.chips').addEventListener('click', (e) => {
    const v = e.target.closest('[data-chip]')?.dataset.chip;
    if (v) { value = String(Number(v)); update(); }
  });
  ok.addEventListener('click', async () => {
    const amount = Math.round(Number(value) * 100) / 100;
    if (!(amount > 0 && amount <= max)) return;
    const note = m.querySelector('#note').value.trim().slice(0, 60);
    closeModal();
    await save('transactions', { id: uid(), kidId: k.id, type, amount, note, at: Date.now(), deleted: false });
    if (type === 'deposit') { celebrate(); toast(`Yay! ${moneyPlain(amount)} is now growing 🌱`); }
    else toast(`You took out ${moneyPlain(amount)}. Spend it wisely!`);
  });
}

function pinModal({ title = 'Grown-ups only', subtitle = 'Enter your PIN', onDone }) {
  let pin = '';
  const m = openModal(`
    <h2>🔒 ${title}</h2>
    <p class="muted">${subtitle}</p>
    <div class="pin-dots" aria-live="polite">${'<span></span>'.repeat(4)}</div>
    ${keypad().replace('data-key="."', 'data-key="" disabled').replace('>.</button>', '> </button>')}
    <div class="btn-row"><button type="button" class="btn" data-action="close-modal">Cancel</button></div>`);
  const dots = m.querySelectorAll('.pin-dots span');
  const show = () => dots.forEach((d, i) => d.classList.toggle('on', i < pin.length));
  m.querySelector('.keypad').addEventListener('click', async (e) => {
    const key = e.target.dataset.key;
    if (!key) return;
    if (key === '⌫') pin = pin.slice(0, -1); else if (pin.length < 4) pin += key;
    show();
    if (pin.length === 4) {
      const ok = await onDone(pin);
      if (ok === false) {
        m.querySelector('.pin-dots').classList.add('shake');
        setTimeout(() => { pin = ''; show(); m.querySelector('.pin-dots')?.classList.remove('shake'); }, 450);
      }
    }
  });
}

function unlockAdmin(then) {
  if (state.admin) return then();
  pinModal({
    subtitle: 'Enter the 4-digit grown-up PIN (starts as 1234)',
    onDone: (pin) => {
      if (hashPin(pin) !== setting('adminPin')) return false;
      state.admin = true;
      closeModal();
      then();
    },
  });
}

async function startFamily() {
  try {
    await sync.startFamily();
    await load(); render();
    toast('Sync is on! ☁️');
  } catch { toast('Could not turn on sync. Please try again in a minute.'); }
}

function joinModal() {
  const m = openModal(`
    <h2>☁️ Join your family</h2>
    <p class="muted">Enter the family code from your other device.</p>
    ${state.kids.length ? '<p class="warn">The savers on this device will be <b>replaced</b> by your family\'s. Download a backup first if you want to keep them.</p>' : ''}
    <form id="join-form">
      <input name="code" class="note" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" aria-label="Family code" autocomplete="off" autocapitalize="characters" spellcheck="false" required>
      <div class="btn-row">
        <button type="button" class="btn" data-action="close-modal">Cancel</button>
        <button type="submit" class="btn primary">Join</button>
      </div>
    </form>`);
  m.querySelector('#join-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = normalizeCode(new FormData(e.target).get('code'));
    if (!code) return toast('A family code has 24 letters and numbers.');
    const button = e.target.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      await sync.joinFamily(code);
      closeModal();
      await load(); render();
      toast('This device is now in sync! ☁️');
    } catch (err) {
      button.disabled = false;
      toast(err.status === 401 ? 'That code was not recognised.' : 'Could not reach the server. Please try again.');
    }
  });
}

function changePin() {
  pinModal({
    title: 'New PIN', subtitle: 'Choose a new 4-digit PIN',
    onDone: (first) => {
      pinModal({
        title: 'New PIN', subtitle: 'Type it again to check',
        onDone: async (second) => {
          if (second !== first) { toast('Those did not match. Try again.'); closeModal(); return; }
          closeModal();
          await save('settings', { id: 'adminPin', value: hashPin(first), updatedAt: 0 });
          toast('PIN changed. 🔑');
        },
      });
    },
  });
}

function kidModal(existing) {
  const k = existing || { id: uid(), name: '', avatar: AVATARS[state.kids.length % AVATARS.length], color: COLORS[state.kids.length % COLORS.length], goalName: '', goalAmount: 0, createdAt: Date.now(), deleted: false };
  const m = openModal(`
    <h2>${existing ? 'Edit saver' : 'New saver'}</h2>
    <form id="kid-form" class="kid-form">
      <label>Name <input name="name" maxlength="30" value="${esc(k.name)}" required autocomplete="off"></label>
      <fieldset><legend>Pick a buddy</legend><div class="avatar-pick">${AVATARS.map((a) => `<label><input type="radio" name="avatar" value="${a}" ${a === k.avatar ? 'checked' : ''}><span>${a}</span></label>`).join('')}</div></fieldset>
      <fieldset><legend>Favorite color</legend><div class="color-pick">${COLORS.map((c) => `<label><input type="radio" name="color" value="${c}" ${c === k.color ? 'checked' : ''}><span style="background:${c}"></span></label>`).join('')}</div></fieldset>
      <label>Saving for (optional) <input name="goalName" maxlength="40" value="${esc(k.goalName)}" placeholder="A new bike"></label>
      <label>Goal amount <input name="goalAmount" type="number" inputmode="decimal" min="0" step="0.01" value="${k.goalAmount || ''}" placeholder="50"></label>
      <div class="btn-row">
        ${existing ? '<button type="button" class="btn danger" id="kid-delete">Delete</button>' : ''}
        <button type="button" class="btn" data-action="close-modal">Cancel</button>
        <button type="submit" class="btn primary">Save</button>
      </div>
    </form>`);
  m.querySelector('#kid-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const name = String(f.get('name')).trim();
    if (!name) return;
    closeModal();
    await save('kids', { ...k, name, avatar: f.get('avatar') || k.avatar, color: f.get('color') || k.color, goalName: String(f.get('goalName')).trim(), goalAmount: Math.max(0, Number(f.get('goalAmount')) || 0) });
    toast(existing ? 'Saved.' : `Welcome, ${name}! 🎉`);
  });
  m.querySelector('#kid-delete')?.addEventListener('click', async () => {
    if (!confirm(`Delete ${k.name} and all their savings? This cannot be undone.`)) return;
    closeModal();
    await save('kids', { ...k, deleted: true });
  });
}

// ---------- fun ----------
function toast(msg) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.classList.add('gone'), 2600);
  setTimeout(() => t.remove(), 3200);
}

function celebrate() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = document.createElement('div');
  box.className = 'confetti';
  box.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 24; i++) {
    const s = document.createElement('span');
    s.textContent = ['🪙', '🌱', '✨', '💚', '⭐'][i % 5];
    s.style.left = Math.random() * 100 + 'vw';
    s.style.animationDelay = Math.random() * 0.4 + 's';
    s.style.fontSize = 18 + Math.random() * 18 + 'px';
    box.append(s);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 2400);
}

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  switch (action) {
    case 'home': state.view = 'home'; state.kidId = null; render(); scrollTo(0, 0); break;
    case 'open-kid': state.view = 'kid'; state.kidId = id; render(); scrollTo(0, 0); break;
    case 'admin': unlockAdmin(() => { state.view = 'admin'; render(); scrollTo(0, 0); }); break;
    case 'lock': state.admin = false; state.view = 'home'; render(); toast('Grown-up mode is off.'); break;
    case 'deposit': amountModal('deposit'); break;
    case 'withdraw': amountModal('withdraw'); break;
    case 'close-modal': closeModal(); break;
    case 'add-kid': kidModal(); break;
    case 'edit-kid': kidModal(state.kids.find((k) => k.id === id)); break;
    case 'change-pin': changePin(); break;
    case 'sync-now': await sync.syncNow(); await load(); render(); toast(state.sync === 'synced' ? 'All synced! ✅' : 'Could not reach the server. Your data is safe on this device.'); break;
    case 'start-family': btn.disabled = true; await startFamily(); btn.disabled = false; break;
    case 'join-family': joinModal(); break;
    case 'copy-code':
      try { await navigator.clipboard.writeText(state.familyCode); toast('Code copied.'); } catch { toast('Could not copy. Please write the code down.'); }
      break;
    case 'leave-family':
      if (confirm('Turn off sync on this device? Your savers stay here. Save the family code first if you want to reconnect later.')) { await sync.leaveFamily(); await load(); render(); toast('Sync is off on this device.'); }
      break;
    case 'next-tip': state.tip++; render(); break;
    case 'chart-view': state.chartView = btn.dataset.v; render(); break;
    case 'delete-tx': {
      const tx = state.txns.find((t) => t.id === id);
      if (tx && confirm('Delete this entry?')) await save('transactions', { ...tx, deleted: true });
      break;
    }
    case 'export': {
      const data = await db.exportAll();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = `sprout-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      break;
    }
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// Live updates: tick the countdown every second; re-draw when money grows.
setInterval(() => {
  const el = document.getElementById('next-growth');
  if (!el || !el.dataset.at) return;
  const left = Number(el.dataset.at) - Date.now();
  if (left <= 0) { if (!document.querySelector('.modal')) render(); return; }
  const cd = el.querySelector('.countdown');
  if (cd) cd.textContent = duration(left);
}, 1000);

// ---------- start ----------
(async function start() {
  await db.init();
  await load();
  render();
  sync.syncNow();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
