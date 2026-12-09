import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaShare } from './tile-share.js';
import { validateDailyShare } from './schema.js';

const ramp = (a) => Array.from({ length: 31 }, (_, i) => Math.min(1, +(a * (i + 1)).toFixed(3)));
const row = (a, e = [0.2, 0.1, 0.05]) => ({ n: 8, exp: 500, s: ramp(a), e });
const table = { error_days: [10, 15, 20], tiles: { a: Array(12).fill(row(0.05)), b: Array(12).fill(row(0.04, [0.4, 0.3, 0.2])), c: [null, ...Array(11).fill(row(0.05, [null, null, null]))] } };
const o = (tiles, day = 15, extra = {}) => ({ tiles, month: 3, day, ...extra });

test('areaShare: weighted mean share and error band of the latest error day not after the day', () => {
  const r = areaShare(table, o([{ tile: 'a', weight: 300 }, { tile: 'b', weight: 100 }], 15));
  assert.equal(r.usable, true);
  assert.ok(Math.abs(r.share - (300 * 0.75 + 100 * 0.6) / 400) < 1e-12);
  assert.ok(Math.abs(r.errorBand - (300 * 0.1 + 100 * 0.3) / 400) < 1e-12);
  assert.equal(areaShare(table, o([{ tile: 'a', weight: 400 }], 12)).errorBand, 0.2); // between 10 and 15: the day-10 error
  assert.equal(areaShare(table, o([{ tile: 'a', weight: 400 }], 28)).errorBand, 0.05);
});

test('areaShare: not usable before day 10, under 300 expected fire-cell-days, or for a flagged tile', () => {
  const a = [{ tile: 'a', weight: 400 }];
  assert.deepEqual(areaShare(table, o(a, 9)), { share: null, errorBand: null, usable: false, reason: 'early-day' });
  assert.equal(areaShare(table, o(a, 10)).usable, true);
  assert.equal(areaShare(table, o([{ tile: 'a', weight: 299 }])).reason, 'low-expected');
  assert.equal(areaShare(table, o([{ tile: 'a', weight: 299 }, { tile: 'z', weight: 0 }, { tile: 'b', weight: 1 }])).usable, true);
  assert.equal(areaShare(table, o(a, 15, { unusable: ['a'] })).reason, 'tile-unusable');
  assert.equal(areaShare(table, o(a, 15, { unusable: ['a:3'] })).usable, false);
  assert.equal(areaShare(table, o(a, 15, { unusable: ['a:4'] })).usable, true);
});

test('areaShare: a weighted tile without a table or an error makes the area unusable, a tile with no weight is ignored', () => {
  assert.equal(areaShare(table, o([{ tile: 'a', weight: 400 }, { tile: 'z', weight: 5 }])).reason, 'no-table');
  assert.equal(areaShare(table, o([{ tile: 'a', weight: 400 }, { tile: 'c', weight: 5 }])).reason, 'no-table'); // error null at day 15
  assert.equal(areaShare(table, { tiles: [{ tile: 'a', weight: 400 }, { tile: 'c', weight: 5 }], month: 1, day: 15 }).reason, 'no-table'); // January null
  assert.equal(areaShare(table, o([{ tile: 'a', weight: 400 }, { tile: 'z', weight: 0 }])).usable, true);
});

test('areaShare rejects a month or day out of range', () => {
  assert.throws(() => areaShare(table, o([], 0)), RangeError);
  assert.throws(() => areaShare(table, { tiles: [], month: 13, day: 15 }), RangeError);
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
