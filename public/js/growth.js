// The growth engine. Balances are never stored: they are re-computed from
// deposits, withdrawals and the grown-up's rate history. That keeps every
// device in agreement after syncing, with no duplicated interest.
//
// Growth happens at fixed "ticks" on a calendar grid (every minute, hour,
// day, week, 30-day month or 365-day year, counted from 1 Jan 1970 UTC).
// At each tick the balance is multiplied by (1 + rate%).

export const PERIODS = {
  minute: { ms: 60_000, one: 'minute', many: 'minutes', every: 'every minute' },
  hour: { ms: 3_600_000, one: 'hour', many: 'hours', every: 'every hour' },
  day: { ms: 86_400_000, one: 'day', many: 'days', every: 'every day' },
  week: { ms: 604_800_000, one: 'week', many: 'weeks', every: 'every week' },
  month: { ms: 2_592_000_000, one: 'month', many: 'months', every: 'every month' },
  year: { ms: 31_536_000_000, one: 'year', many: 'years', every: 'every year' },
};

export function activeRates(rates) {
  return rates
    .filter((r) => !r.deleted && PERIODS[r.period])
    .sort((a, b) => a.effectiveAt - b.effectiveAt || a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1));
}

export function currentRate(rates, now = Date.now()) {
  const list = activeRates(rates).filter((r) => r.effectiveAt <= now);
  return list[list.length - 1] || { rate: 0, period: 'week', effectiveAt: 0 };
}

/**
 * Replay a kid's money from the start until `until`.
 * @param {object} o
 * @param {Array} o.txns        this kid's transactions
 * @param {Array} o.rates       all rate records
 * @param {number} [o.until]    stop time (ms)
 * @param {number[]} [o.sampleTimes] extra times at which to record a chart point
 */
export function simulate({ txns, rates, until = Date.now(), sampleTimes = [] }) {
  const events = [];
  for (const r of activeRates(rates)) events.push({ t: r.effectiveAt, order: 0, rate: r });
  for (const tx of txns) if (!tx.deleted) events.push({ t: tx.at, order: 1, tx });
  for (const t of sampleTimes) events.push({ t, order: 2 });
  events.sort((a, b) => a.t - b.t || a.order - b.order || ((a.tx?.id || '') < (b.tx?.id || '') ? -1 : 1));

  let balance = 0, deposited = 0, withdrawn = 0, earned = 0;
  let rate = 0, P = null, lastTick = 0, currentPeriod = 'week';
  const points = [];
  const growth = []; // grouped growth entries for the history list
  let pendingGrowth = null;

  const flushGrowth = () => {
    if (pendingGrowth && Math.abs(pendingGrowth.amount) >= 0.005) growth.push(pendingGrowth);
    pendingGrowth = null;
  };

  const advance = (t) => {
    if (!P) return;
    const tick = Math.floor(t / P);
    if (tick <= lastTick) return;
    const ticks = tick - lastTick;
    lastTick = tick;
    if (balance <= 0 || rate === 0) return;
    const before = balance;
    balance *= Math.pow(1 + rate / 100, ticks);
    const gain = balance - before;
    earned += gain;
    if (!pendingGrowth) pendingGrowth = { type: 'growth', amount: 0, ticks: 0, from: (tick - ticks + 1) * P, at: tick * P, period: currentPeriod };
    pendingGrowth.amount += gain;
    pendingGrowth.ticks += ticks;
    pendingGrowth.at = tick * P;
  };

  for (const e of events) {
    if (e.t > until) break;
    advance(e.t);
    if (e.rate) {
      flushGrowth();
      rate = e.rate.rate;
      currentPeriod = e.rate.period;
      P = PERIODS[e.rate.period].ms;
      lastTick = Math.floor(e.t / P);
    } else if (e.tx) {
      flushGrowth();
      const before = balance;
      let amount = e.tx.amount;
      if (e.tx.type === 'deposit') { balance += amount; deposited += amount; }
      else { amount = Math.min(amount, balance); balance -= amount; withdrawn += amount; }
      points.push({ t: e.t, v: before }, { t: e.t, v: balance, tx: e.tx });
    } else {
      points.push({ t: e.t, v: balance });
    }
  }
  advance(until);
  flushGrowth();
  points.push({ t: until, v: balance });

  return {
    balance, deposited, withdrawn, earned, rate, period: currentPeriod,
    points, growth,
    nextGrowthAt: P ? (Math.floor(until / P) + 1) * P : null,
  };
}

/** Future points if the money is left alone for `ticks` growth ticks. */
export function project({ balance, rate, period, from = Date.now(), ticks = 12 }) {
  const P = PERIODS[period].ms;
  const pts = [{ t: from, v: balance }];
  const first = Math.floor(from / P) + 1;
  for (let k = 0; k < ticks; k++) {
    pts.push({ t: (first + k) * P, v: balance * Math.pow(1 + rate / 100, k + 1) });
  }
  return pts;
}

/** How many growth ticks until `balance` reaches `goal` with no more deposits. */
export function ticksToGoal(balance, goal, rate) {
  if (balance >= goal) return 0;
  if (balance <= 0 || rate <= 0) return Infinity;
  return Math.ceil(Math.log(goal / balance) / Math.log(1 + rate / 100));
}
