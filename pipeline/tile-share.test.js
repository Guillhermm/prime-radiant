import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTileShare, monthShare, buildDailyShare } from './tile-share.js';

const year = (total, byDay) => { let c = 0; return { total, cum: Array.from({ length: 31 }, (_, i) => (c += byDay[i + 1] ?? 0) / total) }; };
// four years with 1/3 of the month by day 5, 2/3 by day 12 and all by day 25; one with 2/3 by day 5 and all by day 15
const typical = year(30, { 5: 10, 12: 10, 25: 10 });
const early = year(30, { 5: 20, 15: 10 });

test('monthShare: mean cumulative share and the leave-one-year-out error, by hand', () => {
  const t = monthShare([typical, typical, typical, typical, early]);
  assert.equal(t.n, 5);
  assert.equal(t.s[0], 0);
  assert.equal(t.s[4], 0.4); // (4 / 3 + 2 / 3) / 5
  assert.equal(t.s[9], 0.4);
  assert.equal(t.s[14], 0.733); // (4 x 2 / 3 + 1) / 5
  assert.equal(t.s[30], 1);
  // day 10: typical years project 1/3 over the other four's 5/12 = 0.8 (error 0.2), the early year 2/3 over 1/3 (error 1)
  // day 15 and 20: 2/3 over 3/4 = 0.889 (0.111) four times, 1 over 2/3 = 1.5 (0.5)
  assert.deepEqual(t.e, [0.2, 0.111, 0.111]);
});

test('monthShare: fewer than minYears usable years gives null', () => {
  assert.equal(monthShare([typical, typical, typical, typical]), null);
  assert.notEqual(monthShare([typical, typical, typical, typical], 4), null);
});

test('monthShare: an error day nothing was counted before has no error (null), never 0', () => {
  const late = year(10, { 28: 10 });
  assert.deepEqual(monthShare([late, late, late, late, late]).e, [null, null, null]);
});

const manifest = (o = {}) => ({ dataVersion: 'v1', coverage: { viirs: ['2013-01', '2018-12'] }, partial_months: { viirs: [] }, ...o });
const feed = (acc, tile, ym, byDay) => { for (const [d, n] of Object.entries(byDay)) for (let i = 0; i < n; i++) acc.add(tile, `${ym}-${String(d).padStart(2, '0')}`); };

test('buildDailyShare: March from six years, the empty sixth year counts in the expected median only', () => {
  const acc = createTileShare();
  for (const y of [2013, 2014, 2015, 2016]) feed(acc, 'x17y13', `${y}-03`, { 5: 10, 12: 10, 25: 10 });
  feed(acc, 'x17y13', '2017-03', { 5: 20, 15: 10 });
  const doc = buildDailyShare(acc, manifest());
  const mar = doc.tiles.x17y13[2];
  assert.deepEqual({ n: mar.n, exp: mar.exp, e: mar.e }, { n: 5, exp: 30, e: [0.2, 0.111, 0.111] });
  assert.equal(mar.s[14], 0.733);
  assert.equal(doc.tiles.x17y13.filter(Boolean).length, 1);
  assert.deepEqual([doc.unit, doc.sensor, doc.expected, doc.min_years, doc.error_days], ['fire-cell-days', 'viirs', 'median', 5, [10, 15, 20]]);
});

test('buildDailyShare: partial and NRT months are left out, a tile with no 5-year month is omitted', () => {
  const acc = createTileShare();
  for (const y of [2013, 2014, 2015, 2016, 2017]) feed(acc, 'x17y13', `${y}-01`, { 3: 5 });
  for (const y of [2013, 2014, 2015, 2016]) feed(acc, 'x17y14', `${y}-03`, { 3: 5 });
  const withPartial = buildDailyShare(acc, manifest({ partial_months: { viirs: ['2013-01'] } }));
  assert.deepEqual(Object.keys(withPartial.tiles), []);
  assert.deepEqual(Object.keys(buildDailyShare(acc, manifest()).tiles), ['x17y13']);
  assert.deepEqual(Object.keys(buildDailyShare(acc, manifest({ nrt_months: { viirs: ['2017-01'] } })).tiles), []);
});

test('buildDailyShare: a build with no S-NPP coverage writes an empty table', () => {
  assert.deepEqual(buildDailyShare(createTileShare(), manifest({ coverage: { viirs: null } })).tiles, {});
});
