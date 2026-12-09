import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { liveComparison, liveCaveats, isStale, liveSeriesFromTiles, type0Share, typeBiasStatement, LIVE_MIN_CELLS } from './live.js';

// Archive: November 2012..2021 (10 years) = 100,200,...,1000; other months 0. Series starts 2012-01.
// Pool median 550, p25 325, p75 775 (type 7). Band uses VIIRS-era years only (2012-02 on).
const archive = (start = '2012-01', years = 10) => {
  const values = [];
  for (let y = 2012; y < 2012 + years; y++) for (let m = 1; m <= 12; m++) values.push(m === 11 ? (y - 2011) * 100 : 0);
  return { id: 'harmonized', unit: 'fire-cell-days', start, values, method: { id: 'h', version: 1 }, comparable: true };
};
// Hand-built per-tile table (daily-share.json): by the end of day d a month has d/31 of its fire-cell-days,
// 1000 expected every month, error 0.15 / 0.1 / 0.05 at days 10 / 15 / 20.
const RAMP = Array.from({ length: 31 }, (_, d) => (d + 1) / 31);
const rowOf = (o = {}) => ({ n: 10, exp: 1000, s: RAMP, e: [0.15, 0.1, 0.05], ...o });
const DOC = { error_days: [10, 15, 20], tiles: { x17y13: Array(12).fill(rowOf()) } };
const TILES = ['x17y13'];
const day = (start, values, extra = {}) => ({ id: 'live', unit: 'fire-cell-days', units: 'snpp-equivalent', comparable: false, step: 'day', start, values, method: { id: 'x', version: 1 }, ...extra });
const NOW = new Date('2026-11-15T12:00:00Z');
const run = (live, o = {}) => liveComparison({ live, harmonized: archive(), tileShare: DOC, tiles: TILES, now: NOW, ...o });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test('real daily-share table, when present, is 12 x 31 and cumulative', () => {
  const f = new URL('./data/daily-share.json', import.meta.url);
  if (!existsSync(f)) return;
  const t = JSON.parse(readFileSync(f, 'utf8')).share;
  assert.equal(t.length, 12);
  for (const row of t) {
    assert.equal(row.length, 31);
    row.forEach((v, i) => { if (i) assert.ok(v >= row[i - 1]); });
  }
});

test('month to date before day 10: running total and the share of the days counted, no expectation', () => {
  const r = run(day('2026-11-01', [2, 0, 5]), { fetchedAt: '2026-11-15T06:00:00Z' });
  const m = r.month;
  assert.equal(m.live.comparable, false);
  assert.equal(m.live.step, 'day');
  assert.deepEqual(m.live.values, [2, 2, 7]);
  assert.equal(m.band, null);
  assert.deepEqual(r.timing, { usable: false, reason: 'early', e: null });
  close(m.basis.share, 3 / 31);
  assert.equal(m.basis.expected, 550);
  assert.equal(m.basis.years, 10);
  assert.equal(r.lastCompleteDay, '2026-11-03');
  assert.equal(r.stale, false);
});

test('from day 10: expected so far = the area median x the share counted, band ±2 e_area at the latest error day', () => {
  const r = run(day('2026-11-01', Array(16).fill(1)));
  const b = r.month.band;
  assert.equal(b.kind, 'timing');
  assert.deepEqual(r.timing, { usable: true, reason: null, e: 0.1 });
  b.median.forEach((v, i) => close(v, 550 * (i + 1) / 31));
  assert.deepEqual(b.p25.slice(0, 9), Array(9).fill(null), 'no band before the first error day');
  // e_area = √(e² + 10 / 550)
  const w = (e) => 2 * Math.sqrt(e * e + 10 / 550);
  close(b.p25[9], 550 * 10 / 31 * (1 - w(0.15)));
  close(b.p75[13], 550 * 14 / 31 * (1 + w(0.15)));
  close(b.p25[14], 550 * 15 / 31 * (1 - w(0.1)));
  close(b.p75[15], 550 * 16 / 31 * (1 + w(0.1)));
});

test('the timing band is floored at 0', () => {
  const doc = { error_days: [10, 15, 20], tiles: { x17y13: Array(12).fill(rowOf({ e: [0.6, 0.1, 0.05] })) } };
  const r = run(day('2026-11-01', Array(16).fill(1)), { tileShare: doc });
  assert.equal(r.month.band.p25[10], 0);
  close(r.month.band.p75[10], 550 * 11 / 31 * (1 + 2 * Math.sqrt(0.36 + 10 / 550)));
  assert.ok(r.month.band.p25[15] > 0);
});

test('without a usable timing the month has no band and says why', () => {
  const few = run(day('2026-11-01', Array(16).fill(1)), { harmonized: { ...archive(), values: archive().values.map((v) => v / 10) } });
  assert.deepEqual([few.month.band, few.timing.reason], [null, 'few'], 'the area expects 55, under 300');
  assert.equal(run(day('2026-11-01', Array(16).fill(1)), { tiles: ['x17y14'] }).timing.reason, 'boreal');
  const none = run(day('2026-11-01', Array(16).fill(1)), { tileShare: null });
  assert.equal(none.timing.reason, 'missing');
  close(none.month.basis.share, 16 / 30, 'no table: an even split over the 30 days of November');
});

test('a missing day is skipped, never 0; later complete days count and the share uses exactly those increments', () => {
  const r = run(day('2026-11-01', [4, 1, null, 9]));
  assert.deepEqual(r.month.live.values, [4, 5, null, 14]);
  close(r.month.basis.share, 3 / 31);
  assert.equal(r.daysCounted, 3);
  assert.deepEqual(r.daysMissing, ['2026-11-03']);
  assert.equal(r.lastCompleteDay, '2026-11-04');
  assert.equal(r.lowConfidenceReasons.some((x) => /missing/.test(x)), false); // 1 of 4 missing is not over a third
  assert.equal(r.stale, true); // no fetched_at
  const late = run(day('2026-11-01', [...Array(11).fill(1), null, 1, 1, 1]));
  close(late.month.band.median[11], late.month.band.median[10]);
  close(late.month.band.median[14], 550 * 14 / 31);
});

test('increments come from the tile table, weighted by exp, not from the day number', () => {
  const s = RAMP.map((_, i) => [0.1, 0.5, 0.6][i] ?? 1); // day 1 0.1, day 2 0.5, day 3 0.6
  const doc = { error_days: [10, 15, 20], tiles: { x17y13: Array(12).fill(rowOf({ s })), x18y13: Array(12).fill(rowOf({ exp: 3000 })) } };
  const r = run(day('2026-11-01', [1, null, 1]), { tileShare: doc, tiles: ['x17y13', 'x18y13'] });
  close(r.month.basis.share, (1000 * 0.2 + 3000 * 2 / 31) / 4000); // inc day 1 + inc day 3
});

test('more than a third of the days so far missing: low confidence with the reason', () => {
  const r = run(day('2026-11-01', [1, null, null, 5]));
  assert.equal(r.lowConfidence, true);
  assert.ok(r.lowConfidenceReasons.some((x) => /2 of 4 days/.test(x)));
  assert.equal(run(day('2026-11-01', [1, null, 1, 5, 1, 1, 1], { cells: 5000 })).lowConfidence, false);
});

test('fewer than 7 days so far in the month: low confidence with the reason; 7 days is enough', () => {
  const six = run(day('2026-11-01', Array(6).fill(1), { cells: 5000 }));
  assert.equal(six.lowConfidence, true);
  assert.deepEqual(six.lowConfidenceReasons, ['early in the month (fewer than 7 days)']);
  assert.equal(run(day('2026-11-01', Array(7).fill(1), { cells: 5000 })).lowConfidence, false);
});

test('trailing null (the open fetch day) is left out and does not count as missing; a zero day stays 0', () => {
  const r = run(day('2026-11-01', [0, 0, null]));
  assert.deepEqual(r.month.live.values, [0, 0]);
  assert.deepEqual(r.daysMissing, []);
});

test('no complete day at all: no month, a reason', () => {
  const r = run(day('2026-11-01', [null, null]));
  assert.equal(r.month, null);
  assert.equal(r.season, null);
  assert.equal(r.reason, 'no complete live day');
});

test('expected uses VIIRS-era years only: a pre-2012-02 Nov and the own year never count', () => {
  const r = run(day('2026-11-01', [1]), { harmonized: archive('2010-01', 12) }); // Novembers 2010..2021, 2010 and 2011 out
  assert.equal(r.month.basis.years, 10); // 2012..2021, not 12
  assert.equal(r.month.basis.expected, 750); // sorted 300..1200
});

test('fewer than minYears VIIRS-era years: no expectation, not zeros', () => {
  const a = archive();
  a.values = a.values.slice(0, 12 * 4);
  const r = run(day('2026-11-01', Array(16).fill(1)), { harmonized: a });
  assert.equal(r.month.basis.expected, null);
  assert.equal(r.month.band, null);
  assert.equal(r.timing.usable, false);
});

test('a partial archive month leaves the pool', () => {
  const r = run(day('2026-11-01', [0]), { partialMonths: ['2020-11'] });
  assert.equal(r.month.basis.years, 9);
  assert.equal(r.month.basis.expected, 500); // 100..800, 1000
});

test('live data starting after the 1st: the days before are not observed, skipped, named apart, low confidence', () => {
  const r = run(day('2026-11-05', Array(10).fill(1))); // Nov 5..14, the last one open
  assert.equal(r.season, null);
  assert.deepEqual(r.month.daysNotObserved, ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04']);
  assert.deepEqual(r.month.daysMissing, []);
  assert.equal(r.month.live.values.length, r.month.band.median.length);
  assert.deepEqual(r.month.live.values.slice(0, 5), [null, null, null, null, 1]);
  assert.equal(r.month.band.median[3], null, 'nothing counted yet: no expectation, never 0');
  assert.ok(r.month.band.median[4] > 0);
  assert.equal(r.lowConfidence, true);
  assert.ok(r.lowConfidenceReasons.some((x) => /not observed/.test(x)));
});

test('with days not observed, under 7 complete days gives no month and a reason', () => {
  const r = run(day('2026-11-10', Array(6).fill(1)));
  assert.equal(r.month, null);
  assert.match(r.reason, /under 7/);
});

test('season: whole months, current month to its last complete day with the share band', () => {
  const values = [...Array(12).fill(1), ...Array(30).fill(1), ...Array(31).fill(1), 1, 1, 1, null]; // Aug 20.. Nov 3, Nov 4 null
  const r = run(day('2026-08-20', values));
  const s = r.season;
  assert.equal(s.live.start, '2026-09');
  assert.deepEqual(s.live.values, [30, 31, 3]);
  assert.equal(s.band.kind, 'percentiles');
  assert.deepEqual(s.band.median.slice(0, 2), [0, 0]);
  close(s.band.median[2], 550 * (3 / 31));
  close(s.band.p75[2], 775 * (3 / 31));
});

test('season: a past month with a partial day sums its complete days and gets the increment band, not null', () => {
  const l = [...Array(31).fill(2), 1, 1, 1];
  l[11] = null;
  const q = run(day('2026-10-01', l));
  assert.deepEqual(q.season.live.values, [60, 3]);
  assert.deepEqual(q.season.daysMissing, [1, 0]);
  assert.deepEqual(q.season.daysCounted, [30, 3]);
});

test('units must be snpp-equivalent: others are refused', () => {
  assert.throws(() => run(day('2026-11-01', [1], { units: 'modis' })), RangeError);
  assert.throws(() => run({ ...day('2026-11-01', [1]), units: undefined }), /snpp-equivalent/);
});

test('small AOI: low confidence under the cell threshold, null when unknown', () => {
  const w = Array(7).fill(1);
  assert.equal(run(day('2026-11-01', w, { cells: LIVE_MIN_CELLS - 1 })).lowConfidence, true);
  assert.equal(run(day('2026-11-01', w, { cells: LIVE_MIN_CELLS })).lowConfidence, false);
  assert.equal(run(day('2026-11-01', w)).lowConfidence, null);
});

test('type filter: without a table the value stays and the month bias is stated; with one it is scaled', () => {
  const plain = run(day('2026-11-01', [10]));
  assert.equal(plain.typeAdjusted, false);
  assert.equal(plain.typeBias, typeBiasStatement(11));
  assert.match(plain.typeBias, /0\.4% to 1\.5%/);
  assert.deepEqual(plain.month.live.values, [10]);
  const t0 = Array(12).fill(0.98);
  const adj = run(day('2026-11-01', [10]), { type0Share: t0 });
  assert.equal(adj.typeAdjusted, true);
  assert.equal(adj.typeBias, null);
  assert.deepEqual(adj.month.live.values, [9.8]);
  assert.match(typeBiasStatement(3), /3% to 10%/);
  assert.match(typeBiasStatement(1), /not measured/);
});

test('type0Share: per calendar month ratio, VIIRS era, null when no detections', () => {
  const all = { start: '2012-01', values: [10, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 20, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  const t0 = { start: '2012-01', values: [9, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  const r = type0Share(all, t0);
  assert.equal(r[0], 0.5); // 2012-01 is before the VIIRS era and out; 2013-01 = 10 / 20
  assert.equal(r[1], 19 / 20); // Feb 2012 9/10 + Feb 2013 10/10
  assert.equal(r[5], null);
});

test('liveSeriesFromTiles: NOAA-20 x K inside the bbox; partial, uncovered and fetch days are null', () => {
  const manifest = { day0: '2026-11-01', last_day: '2026-11-05', fetched_at: '2026-11-05T10:00:00Z',
    coverage: { noaa20: ['2026-11-02', '2026-11-05'] }, partial_days: { noaa20: ['2026-11-04'] } };
  // tile x17y13 cell 0 center (-9.95, 40.05); cell 1 center (-9.85, 40.05)
  const tile = { cell: [0, 0, 0, 0, 1, 2], day: [1, 2, 3, 4, 2, 2], noaa20: [3, 2, 7, 9, 4, 1] };
  // day index 2 (11-03): cell 0 count 2 + cell 1 count 4 = 6; cell 2 (center -9.75) is outside the bbox
  const s = liveSeriesFromTiles({ x17y13: tile }, manifest, [-10, 40, -9.8, 40.1], { K: 2, cells: 4 });
  assert.deepEqual(s.values, [null, 6, 12, null, null]); // 11-02: 3 x 2; 11-03: 6 x 2; 11-04 partial; 11-05 fetch day
  assert.equal(s.units, 'snpp-equivalent');
  assert.equal(s.comparable, false);
  assert.equal(s.cells, 4);
  const only0 = liveSeriesFromTiles({ x17y13: tile }, manifest, [-10, 40, -9.9, 40.1], { K: 2 });
  assert.deepEqual(only0.values, [null, 6, 4, null, null]); // cell 1 left out: 11-03 = 2 x 2
  assert.throws(() => liveSeriesFromTiles({}, manifest, [-10, 40, -9.9, 40.1], { K: null }), RangeError);
  assert.throws(() => liveSeriesFromTiles({}, manifest, [-10, 40, -9.9, 40.1], { K: { value: 0 } }), RangeError);
});

test('isStale: older than 48 h or missing', () => {
  assert.equal(isStale('2026-11-13T12:00:00Z', NOW), false);
  assert.equal(isStale('2026-11-13T11:59:00Z', NOW), true);
  assert.equal(isStale(null, NOW), true);
  assert.equal(isStale('garbage', NOW), true);
});

test('K not usable marks the built Series and the comparison low confidence', () => {
  const manifest = { day0: '2026-11-01', last_day: '2026-11-02', fetched_at: '2026-11-02T10:00:00Z', coverage: { noaa20: ['2026-11-01', '2026-11-02'] }, partial_days: { noaa20: [] } };
  const tile = { cell: [0], day: [0], noaa20: [1] };
  const bad = liveSeriesFromTiles({ x17y13: tile }, manifest, [-10, 40, -9.9, 40.1], { K: { value: 1, usable: false } });
  assert.equal(bad.lowConfidence, true);
  assert.equal(run(bad).lowConfidence, true);
  assert.ok(run(bad).lowConfidenceReasons.includes('the NOAA-20 to S-NPP scaling is uncertain here'));
  assert.equal(liveSeriesFromTiles({ x17y13: tile }, manifest, [-10, 40, -9.9, 40.1], { K: { value: 1, usable: true } }).lowConfidence, false);
});

test('liveCaveats: kind live, validated at the V3 re-check, carry the V3 wording', () => {
  const c = liveCaveats();
  assert.equal(c.length, 9);
  assert.ok(c.every((x) => x.kind === 'live' && !x.preliminary));
  const text = c.map((x) => x.long).join(' ');
  for (const w of ['approximate', 'NOAA-20', 'S-NPP', 'last complete day of the live data', '2026-11-02', 'Earthdata Login', '2-3 month lag', 'type', 'fails worldwide', '50° N', 'usual timing within the month']) assert.ok(text.includes(w), w);
});
