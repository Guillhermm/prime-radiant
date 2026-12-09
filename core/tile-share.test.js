import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { areaError, areaMonth, liveTiming, seasonShift, timingBand, TIMING } from './tile-share.js';
import { validateDailyShare } from './schema.js';

const ramp = (a) => Array.from({ length: 31 }, (_, i) => Math.min(1, +(a * (i + 1)).toFixed(3)));
const row = (o = {}) => ({ n: 8, exp: 500, s: ramp(0.05), e: [0.15, 0.1, 0.05], ...o });
const year = (r = row()) => Array(12).fill(r);
// Tile x17y13 is lat 40..50 (row 13, the last one below 50 N); x17y14 is 50..60.
const table = { error_days: [10, 15, 20], tiles: { x17y13: year(), x18y13: year(row({ exp: 100, s: ramp(0.04), e: [0.4, 0.3, 0.2] })), x17y14: year() } };
const t = (tiles, day = 15, extra = {}) => liveTiming(table, { tiles, month: 3, day, ...extra });

test('areaMonth: whole tiles weighted by exp; a tile without a table leaves the area incomplete', () => {
  const m = areaMonth(table, ['x17y13', 'x18y13'], 3);
  assert.equal(m.complete, true);
  assert.equal(m.exp, 600);
  assert.ok(Math.abs(m.s[14] - (500 * 0.75 + 100 * 0.6) / 600) < 1e-12);
  assert.ok(Math.abs(m.e[1] - (500 * 0.1 + 100 * 0.3) / 600) < 1e-12);
  const gap = areaMonth(table, ['x17y13', 'x1y1'], 3);
  assert.equal(gap.complete, false);
  assert.equal(gap.exp, 500);
  assert.equal(areaMonth(table, [], 3).complete, false);
  const none = areaMonth({ tiles: { a: year(row({ exp: 0 })) } }, ['a'], 3);
  assert.deepEqual([none.complete, none.s, none.e], [true, null, null]);
});

test('liveTiming: usable from day 10, with the error of the latest error day not after the day', () => {
  const r = t(['x17y13'], 15);
  assert.deepEqual([r.usable, r.reason], [true, null]);
  assert.deepEqual(r.errorDays, [10, 15, 20]);
  assert.equal(t(['x17y13'], 10).usable, true);
  assert.deepEqual([t(['x17y13'], 9).usable, t(['x17y13'], 9).reason], [false, 'early']);
});

test('liveTiming: each condition of gate V12 B, in order', () => {
  assert.equal(liveTiming(null, { tiles: ['x17y13'], month: 3, day: 15 }).reason, 'missing');
  assert.equal(t(['x17y13', 'x17y14']).reason, 'boreal');
  assert.equal(t(['x17y13', 'x1y1']).reason, 'few', 'a tile without a table');
  assert.equal(t(['x18y13']).reason, 'few', 'exp 100 under 300');
  assert.equal(t(['x17y13'], 15, { areaExpected: 299 }).reason, 'few', 'the area itself expects under 300');
  assert.equal(t(['x17y13'], 15, { areaExpected: 300 }).usable, true);
  // Onset: the previous month's exp must be over a third of this month's, summed over the tiles.
  const onset = (prev) => liveTiming({ tiles: { x1y1: [row({ exp: prev }), row({ exp: 900 }), ...Array(10).fill(null)] } }, { tiles: ['x1y1'], month: 2, day: 15 }).reason;
  assert.equal(onset(300), 'onset');
  assert.equal(onset(301), null);
  assert.equal(liveTiming({ tiles: { x1y1: [row({ exp: 900 }), ...Array(11).fill(null)] } }, { tiles: ['x1y1'], month: 1, day: 15 }).reason, 'onset', 'January looks back to December, here without a table');
  // The exp-weighted error at day 15: (500 x 0.1 + 100 x 0.3) / 600 = 0.133; at day 10, (500 x 0.15 + 100 x 0.4) / 600 = 0.19.
  assert.equal(t(['x17y13', 'x18y13'], 12).usable, true);
  const loose = { tiles: { x1y1: year(row({ e: [0.21, 0.2, null] })) } };
  assert.equal(liveTiming(loose, { tiles: ['x1y1'], month: 3, day: 12 }).reason, 'irregular');
  assert.equal(liveTiming(loose, { tiles: ['x1y1'], month: 3, day: 15 }).usable, true, 'e = 0.20 is allowed');
  assert.equal(liveTiming(loose, { tiles: ['x1y1'], month: 3, day: 25 }).reason, 'few', 'no error measured at day 20');
});

test('liveTiming rejects a month or day out of range', () => {
  assert.throws(() => t(['x17y13'], 0), RangeError);
  assert.throws(() => liveTiming(table, { tiles: [], month: 13, day: 15 }), RangeError);
});

test('liveTiming on production rows: Brazil in September, Punjab at the October onset and in November', () => {
  const doc = JSON.parse(readFileSync(new URL('../fixtures/daily-share-sample.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateDailyShare(doc), []);
  const br = liveTiming(doc, { tiles: ['x13y8'], month: 9, day: 15 });
  assert.deepEqual([br.usable, br.e[1]], [true, 0.044]);
  assert.equal(liveTiming(doc, { tiles: ['x13y8'], month: 9, day: 9 }).reason, 'early');
  assert.equal(liveTiming(doc, { tiles: ['x25y12'], month: 10, day: 15 }).reason, 'onset');
  assert.equal(liveTiming(doc, { tiles: ['x25y12'], month: 11, day: 15 }).usable, true);
});

test('timingBand: expected x (1 ∓ k e_area), k 2.5 at error day 10 and 2 at 15 and 20, e_area = √(e² + 10 / area median), floored at 0', () => {
  assert.deepEqual({ ...TIMING.bandK }, { 10: 2.5, 15: 2, 20: 2 });
  assert.equal(TIMING.areaNoise, 10);
  // A small area (median 50): e_area = √(0.01 + 0.2) = 0.458, well above e.
  const small = areaError(0.1, 50);
  assert.ok(Math.abs(small - Math.sqrt(0.21)) < 1e-12 && small > 0.4);
  const b = timingBand(100, 0.1, 50, 15);
  assert.ok(Math.abs(b.hi - 100 * (1 + 2 * small)) < 1e-9);
  assert.equal(b.lo, 100 * (1 - 2 * small));
  const early = timingBand(100, 0.1, 50, 10);
  assert.ok(Math.abs(early.hi - 100 * (1 + 2.5 * small)) < 1e-9, 'day 10 is wider');
  assert.equal(timingBand(100, 0.1, 50).hi, timingBand(100, 0.1, 50, 20).hi, 'day 20 is the default');
  // A large area (median 100,000): e_area ≈ e.
  assert.ok(Math.abs(areaError(0.1, 1e5) - 0.1) < 1e-3);
  const big = timingBand(100, 0.1, 1e5);
  assert.ok(Math.abs(big.lo - 80) < 0.1 && Math.abs(big.hi - 120) < 0.1);
  assert.equal(timingBand(100, 0.6, 1e5).lo, 0);
});

const doc = (tiles) => ({ schema: 1, dataVersion: 'v1', unit: 'fire-cell-days', sensor: 'viirs', min_years: 5, error_days: [10, 15, 20], expected: 'median', tiles });
const month = (o = {}) => ({ n: 5, exp: 30, s: ramp(0.04).map((v, i) => (i === 30 ? 1 : v)), e: [0.2, 0.1, null], ...o });
const rows = (m) => [null, null, m, ...Array(9).fill(null)];
const codes = (e) => e.map((x) => x.code);

test('validateDailyShare: a good document, then each way a month can be wrong', () => {
  assert.deepEqual(validateDailyShare(doc({ x17y13: rows(month()) })), []);
  assert.deepEqual(validateDailyShare(doc({})), []);
  for (const bad of [month({ n: 4 }), month({ exp: -1 }), month({ s: ramp(0.04).slice(1) }), month({ e: [0.2, 0.1] }), month({ e: [0.2, -1, null] }),
    month({ s: ramp(0.01) }), month({ s: month().s.map((v, i) => (i === 10 ? 0 : v)) })]) {
    assert.deepEqual(codes(validateDailyShare(doc({ x17y13: rows(bad) }))), ['BAD_MONTH']);
  }
  assert.deepEqual(codes(validateDailyShare(doc({ x99y1: rows(month()) }))), ['BAD_TILE']);
  assert.deepEqual(codes(validateDailyShare(doc({ x17y13: [null] }))), ['BAD_TILE']);
  assert.deepEqual(codes(validateDailyShare({ ...doc({}), unit: 'x', schema: 2 })), ['BAD_SCHEMA', 'BAD_FIELD']);
  assert.deepEqual(codes(validateDailyShare({ ...doc({}), error_days: [] })), ['BAD_FIELD']);
  assert.deepEqual(codes(validateDailyShare(null)), ['NOT_OBJECT']);
});

test('seasonShift: onset at twice the previous month, retreat at half, nothing when both are under 10% of the peak or the tile has no table', () => {
  const exps = [10, 10, 10, 10, 10, 20, 100, 400, 100, 30, 10, 10];
  const d = { tiles: { x1y1: exps.map((exp) => ({ exp })) } };
  const at = (m) => seasonShift(d, 'x1y1', m);
  assert.equal(at(6), null, 'both under 10% of the 400 peak is not a shift, even at twice');
  assert.equal(at(7), 'onset', '100 over 20');
  assert.equal(at(8), 'onset', '400 over 100');
  assert.equal(at(9), 'retreat', '100 under half of 400');
  assert.equal(at(10), 'retreat', '30 under half of 100');
  assert.equal(at(11), null, '30 to 10 is a retreat in ratio, but both are under 40, 10% of the peak');
  assert.equal(at(1), null, 'December 10 to January 10');
  assert.equal(seasonShift(d, 'x9y9', 7), null, 'no table for the tile');
  assert.equal(seasonShift(null, 'x1y1', 7), null);
  const gap = { tiles: { x1y1: exps.map((exp, i) => (i === 6 ? null : { exp })) } };
  assert.equal(seasonShift(gap, 'x1y1', 7), null, 'a month without a table counts as 0: 0 after 20, both under 10% of the peak');
  assert.equal(seasonShift(gap, 'x1y1', 8), 'onset', 'a previous month without a table counts as 0: 400 after 0');
  const dead = { tiles: { x1y1: [null, null, null, { exp: 50 }, { exp: 400 }, { exp: 300 }, null, null, null, null, null, null] } };
  assert.equal(seasonShift(dead, 'x1y1', 4), 'onset', 'a season after months without fire starts where the table does');
  assert.equal(seasonShift(dead, 'x1y1', 7), 'retreat');
  assert.equal(seasonShift(dead, 'x1y1', 9), null, 'two months without fire');
  const wrap = { tiles: { x1y1: [200, 100, 10, 10, 10, 10, 10, 10, 10, 10, 10, 50].map((exp) => ({ exp })) } };
  assert.equal(seasonShift(wrap, 'x1y1', 1), 'onset', 'January reads December as the previous month');
});
