import test from 'node:test';
import assert from 'node:assert/strict';
import { hindcastOf, maxOf, minOf } from './outlook.js';

const s = (cell, T, y, med, value) => ({ tile: 'x10y10', cell, T, y, med, value });

test('hindcastOf takes the latest target month only and counts hits and Brier from the rounded p', () => {
  const rows = [s(0, 5, 1, 4, 9), s(1, 5, 0, 5, 2), s(2, 5, 1, 0.5, 3), s(3, 4, 1, 4, 9)];
  const fitted = { kind: 'gbt', counts: { train_to: '2020-12' }, raw: { all: { s: rows, p: [0.8, 0.6, 0.2, 0.9] } } };
  const { manifest: m, tiles } = hindcastOf(fitted, '2000-01');
  assert.equal(m.target_month, '2000-06');
  assert.equal(m.based_on_data_to, '2000-05-31');
  assert.equal(m.cells, 3);
  assert.equal(m.no_skill_cells, 1);
  assert.equal(m.cells_above_median, 2);
  assert.equal(m.p_ge_half_cells, 2);
  assert.equal(m.p_ge_half_above_median, 1);
  assert.equal(m.p_ge_half_hit_share, 0.5);
  assert.equal(m.skill_cells, 2);
  assert.equal(m.brier, +((0.04 + 0.36 + 0.64) / 3).toFixed(4));
  assert.equal(m.brier_skill_cells, +((0.04 + 0.36) / 2).toFixed(4));
  assert.deepEqual(tiles.get('x10y10').no_skill, [0, 0, 1]);
  assert.deepEqual(tiles.get('x10y10').observed, [1, 0, 1]);
});

test('hindcastOf returns null with no test samples', () => {
  assert.equal(hindcastOf({ kind: 'gbt', counts: {}, raw: { all: { s: [], p: [] } } }, '2000-01'), null);
});

test('maxOf and minOf handle a global-size sample list that Math.max(...spread) cannot', () => {
  const items = Array.from({ length: 2_000_000 }, (_, i) => ({ T: (i * 7919) % 1_000_003 }));
  assert.throws(() => Math.max(...items.map((s) => s.T)), RangeError, 'the spread overflows at this size');
  assert.equal(maxOf(items, (s) => s.T), 1_000_002);
  assert.equal(minOf(items, (s) => s.T), 0);
  assert.equal(maxOf([], (s) => s), -Infinity);
});
