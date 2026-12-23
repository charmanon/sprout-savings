// Hand-built SVG line chart (no libraries, so it works offline).
// Series: "My money" (solid, filled) and "If I wait" (dashed projection).
// Hover / touch shows a crosshair and tooltip.

const NS = 'http://www.w3.org/2000/svg';

function niceMax(v) {
  if (v <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * exp >= v) return m * exp;
  return 10 * exp;
}

function thin(points, max = 260) {
  if (points.length <= max) return points;
  const step = points.length / max;
  const out = [];
  for (let i = 0; i < max; i++) out.push(points[Math.floor(i * step)]);
  out.push(points[points.length - 1]);
  return out;
}

export function timeFormatter(span) {
  if (span < 2 * 3_600_000) return (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (span < 3 * 86_400_000) return (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric' });
  if (span < 400 * 86_400_000) return (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
  return (t) => new Date(t).toLocaleDateString([], { month: 'short', year: 'numeric' });
}

const el = (name, attrs = {}, text) => {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
};

export function renderChart(host, { actual, projection = [], money }) {
  host.innerHTML = '';
  const W = Math.max(260, host.clientWidth || 320);
  const H = Math.round(Math.max(200, Math.min(320, W * 0.58)));
  const pad = { l: 8, r: 12, t: 28, b: 26 };

  const a = thin(actual);
  const p = projection.length > 1 ? thin(projection, 120) : [];
  const all = a.concat(p);
  const tMin = all[0].t;
  const tMax = Math.max(all[all.length - 1].t, tMin + 1);
  const yMax = niceMax(Math.max(...all.map((d) => d.v)) * 1.08);

  // left padding grows to fit the widest y label
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);
  const yLabel = (v) => money(v, v >= 100 || v === 0 ? 0 : 2);
  pad.l = 12 + Math.max(...yTicks.map((v) => yLabel(v).length)) * 7;

  const x = (t) => pad.l + ((t - tMin) / (tMax - tMin)) * (W - pad.l - pad.r);
  const y = (v) => H - pad.b - (v / yMax) * (H - pad.t - pad.b);
  const fmtT = timeFormatter(tMax - tMin);

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': 'Line chart of money over time', class: 'chart-svg' });
  const defs = el('defs');
  const grad = el('linearGradient', { id: 'areaFill', x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(el('stop', { offset: '0%', 'stop-color': 'var(--series-1)', 'stop-opacity': 0.28 }), el('stop', { offset: '100%', 'stop-color': 'var(--series-1)', 'stop-opacity': 0.02 }));
  defs.append(grad);
  svg.append(defs);

  // grid + y labels (recessive)
  for (const v of yTicks) {
    svg.append(el('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: v === 0 ? 'axis-line' : 'grid-line' }));
    svg.append(el('text', { x: pad.l - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'axis-text' }, yLabel(v)));
  }
  // x labels
  const xCount = W < 420 ? 3 : 5;
  for (let i = 0; i < xCount; i++) {
    const t = tMin + ((tMax - tMin) * i) / (xCount - 1);
    const anchor = i === 0 ? 'start' : i === xCount - 1 ? 'end' : 'middle';
    svg.append(el('text', { x: x(t), y: H - 6, 'text-anchor': anchor, class: 'axis-text' }, fmtT(t)));
  }

  const line = (pts) => pts.map((d, i) => `${i ? 'L' : 'M'}${x(d.t).toFixed(1)},${y(d.v).toFixed(1)}`).join('');
  const base = y(0);
  svg.append(el('path', { d: `${line(a)}L${x(a[a.length - 1].t).toFixed(1)},${base}L${x(a[0].t).toFixed(1)},${base}Z`, fill: 'url(#areaFill)' }));
  if (p.length) svg.append(el('path', { d: line(p), class: 'line-projection' }));
  svg.append(el('path', { d: line(a), class: 'line-actual' }));

  // end markers + direct labels
  const now = a[a.length - 1];
  svg.append(el('circle', { cx: x(now.t), cy: y(now.v), r: 5, class: 'dot-actual' }));
  const nowLabelRight = !p.length && x(now.t) > W - 90;
  svg.append(el('text', {
    x: x(now.t) + (p.length || nowLabelRight ? -8 : 8), y: y(now.v) - 10,
    'text-anchor': p.length || nowLabelRight ? 'end' : 'start', class: 'direct-label',
  }, `Now ${money(now.v)}`));
  if (p.length) {
    const end = p[p.length - 1];
    svg.append(el('circle', { cx: x(end.t), cy: y(end.v), r: 5, class: 'dot-projection' }));
    svg.append(el('text', { x: x(end.t) - 8, y: Math.max(14, y(end.v) - 10), 'text-anchor': 'end', class: 'direct-label' }, `Later ${money(end.v)}`));
  }

  // hover layer
  const cross = el('line', { y1: pad.t - 8, y2: H - pad.b, class: 'crosshair', visibility: 'hidden' });
  const hoverDot = el('circle', { r: 6, class: 'hover-dot', visibility: 'hidden' });
  svg.append(cross, hoverDot);
  const hit = el('rect', { x: pad.l, y: 0, width: W - pad.l - pad.r, height: H, fill: 'transparent' });
  svg.append(hit);

  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  tip.hidden = true;

  const series = a.map((d) => ({ ...d, kind: 'actual' })).concat(p.slice(1).map((d) => ({ ...d, kind: 'projection' })));
  const tipTime = timeFormatter(Math.min(tMax - tMin, 86_400_000 * 2));
  const showAt = (clientX) => {
    const box = svg.getBoundingClientRect();
    const px = ((clientX - box.left) / box.width) * W;
    let best = series[0], bd = Infinity;
    for (const d of series) { const dd = Math.abs(x(d.t) - px); if (dd < bd || (dd === bd && d.tx)) { bd = dd; best = d; } }
    cross.setAttribute('x1', x(best.t)); cross.setAttribute('x2', x(best.t));
    hoverDot.setAttribute('cx', x(best.t)); hoverDot.setAttribute('cy', y(best.v));
    hoverDot.setAttribute('class', 'hover-dot ' + best.kind);
    cross.setAttribute('visibility', 'visible'); hoverDot.setAttribute('visibility', 'visible');
    const when = new Date(best.t).toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' · ' + tipTime(best.t);
    tip.innerHTML = `<div class="tip-when">${when}</div><div class="tip-val"><span class="swatch ${best.kind}"></span>${best.kind === 'actual' ? 'My money' : 'If I wait'} <b>${money(best.v)}</b></div>`;
    tip.hidden = false;
    const left = (x(best.t) / W) * box.width;
    tip.style.left = Math.min(Math.max(left, 70), box.width - 70) + 'px';
    tip.style.top = Math.max(0, (y(best.v) / H) * box.height - 64) + 'px';
  };
  const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); hoverDot.setAttribute('visibility', 'hidden'); };
  hit.addEventListener('pointermove', (e) => showAt(e.clientX));
  hit.addEventListener('pointerdown', (e) => showAt(e.clientX));
  hit.addEventListener('pointerleave', hide);

  host.append(svg, tip);
}
