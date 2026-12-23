// What a valid synced record looks like. Used by both the home server
// (server.js) and the Cloudflare Worker (worker/src/index.js).
const str = (max) => (v) => (typeof v === 'string' && v.length <= max ? v : undefined);
const num = (min, max) => (v) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined);
const int = (v) => (Number.isInteger(v) && v >= 0 ? v : undefined);
const bool = (v) => (v ? 1 : 0);
const oneOf = (...opts) => (v) => (opts.includes(v) ? v : undefined);

export const TABLES = {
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

/** Returns the record with only known, valid columns, or null if it is invalid. */
export function clean(table, rec) {
  if (!rec || typeof rec !== 'object') return null;
  const out = {};
  for (const [col, check] of Object.entries(TABLES[table])) {
    const v = check(rec[col]);
    if (v === undefined) return null;
    out[col] = v;
  }
  return out;
}
