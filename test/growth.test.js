import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulate, project, ticksToGoal, PERIODS } from '../public/js/growth.js';

const DAY = PERIODS.day.ms;
const base = 20000 * DAY; // a UTC midnight
const rates = [{ id: 'r', rate: 10, period: 'day', effectiveAt: 0, updatedAt: 0 }];

test('deposit grows once per tick', () => {
  const txns = [{ id: 'a', kidId: 'k', type: 'deposit', amount: 100, at: base + 1000 }];
  assert.equal(simulate({ txns, rates, until: base + DAY / 2 }).balance, 100);
  assert.ok(Math.abs(simulate({ txns, rates, until: base + DAY }).balance - 110) < 1e-9);
  const s = simulate({ txns, rates, until: base + 3 * DAY });
  assert.ok(Math.abs(s.balance - 133.1) < 1e-9);
  assert.ok(Math.abs(s.earned - 33.1) < 1e-9);
  assert.equal(s.growth.length, 1);
  assert.equal(s.growth[0].ticks, 3);
});

test('rate change applies from its start only', () => {
  const r2 = [...rates, { id: 'r2', rate: 0, period: 'day', effectiveAt: base + DAY + 5, updatedAt: 1 }];
  const txns = [{ id: 'a', kidId: 'k', type: 'deposit', amount: 100, at: base + 1000 }];
  const s = simulate({ txns, rates: r2, until: base + 5 * DAY });
  assert.ok(Math.abs(s.balance - 110) < 1e-9);
});

test('withdrawals are capped at the balance and deleted rows ignored', () => {
  const txns = [
    { id: 'a', type: 'deposit', amount: 50, at: base + 10 },
    { id: 'b', type: 'withdraw', amount: 80, at: base + 20 },
    { id: 'c', type: 'deposit', amount: 999, at: base + 30, deleted: true },
  ];
  const s = simulate({ txns, rates, until: base + 100 });
  assert.equal(s.balance, 0);
  assert.equal(s.withdrawn, 50);
});

test('projection and goal math', () => {
  const p = project({ balance: 100, rate: 10, period: 'day', from: base + 1, ticks: 2 });
  assert.equal(p.length, 3);
  assert.ok(Math.abs(p[2].v - 121) < 1e-9);
  assert.equal(ticksToGoal(100, 121, 10), 2);
  assert.equal(ticksToGoal(0, 10, 10), Infinity);
});
