import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fewLine, liveInput, LIVE_REASONS, TIMING_CAVEAT, TIMING_COPY, runningTotalDisclaimer } from './live-data.js';

const read = (p) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), 'utf8'));
const archive = read('../../fixtures/manifest.json');
const domain = read('../../fixtures/domain.json');

// Archive harmonized series: 300 fire-cell-days every month, 2013-01 to 2026-10.
const months = (2026 - 2013) * 12 + 10;
const harmonized = { id: 'harmonized', unit: 'fire-cell-days', step: 'month', start: '2013-01', values: Array(months).fill(300), comparable: true, method: { id: 'h', version: 1 } };
const bbox = [-10, 40, 0, 50];
const result = (o = {}) => ({ bbox, manifest: archive, harmonized: { K: { value: 1.2, usable: true }, series: harmonized }, partialMonths: [], domain: null, ...o });

// NOAA-20 from 2026-11-01 to 11-12, 10 detections a day in one cell of x17y13.
const lm = {
  schema: 1, kind: 'live', fetched_at: '2026-11-13T03:30:00Z', base_url: 'data/live/', grid: { res: 0.1, tile_deg: 10 }, granularity: 'day',
  day0: '2026-11-01', last_day: '2026-11-12', coverage: { modis: null, viirs: null, noaa20: ['2026-11-01', '2026-11-12'] },
  partial_days: { modis: [], viirs: [], noaa20: [] }, tiles: ['x17y13'], static_mask: { data_version: 'v1', cells: 10 },
};
const tile = { cell: Array(12).fill(0), day: [...Array(12).keys()], modis: Array(12).fill(null), viirs: Array(12).fill(null), noaa20: Array(12).fill(10) };
const now = new Date('2026-11-13T06:00:00Z');
// The build's daily-share.json for tile x17y13: an even ramp, 1000 expected a month, errors 0.15 / 0.1 / 0.05.
const ramp = Array.from({ length: 31 }, (_, d) => (d + 1) / 31);
const month = (exp = 1000) => ({ n: 10, exp, s: ramp, e: [0.15, 0.1, 0.05] });
const tileShare = { schema: 1, error_days: [10, 15, 20], tiles: { x17y13: Array(12).fill(month()) } };

test('no live data gives the unavailable reason', () => {
  assert.deepEqual(liveInput({ result: result(), live: null, tileShare, now }), { reason: LIVE_REASONS.unavailable, fetched_at: null });
});

test('an area outside the live domain has no comparison', () => {
  const out = liveInput({ result: result({ bbox: [100, -10, 101, -9] }), live: { manifest: lm, domain, tiles: {} }, tileShare, now });
  assert.equal(out.reason, LIVE_REASONS.outside);
  assert.equal(out.fetched_at, lm.fetched_at);
});

test('no usable K: live values cannot be put in archive units', () => {
  const out = liveInput({ result: result({ harmonized: { K: null, series: harmonized } }), live: { manifest: lm, domain: null, tiles: { x17y13: tile } }, tileShare, now });
  assert.equal(out.reason, LIVE_REASONS.noK);
});

test('month to date from day 10: NOAA-20 x K against the expected total, with the timing caveat', () => {
  const out = liveInput({ result: result(), live: { manifest: lm, domain: null, tiles: { x17y13: tile } }, tileShare, now });
  assert.equal(out.reason, undefined);
  assert.equal(out.preview, false);
  assert.equal(out.live.step, 'day');
  assert.equal(out.live.start, '2026-11-01');
  assert.equal(out.live.values.length, 12);
  // 12 days x 10 x K 1.2
  assert.ok(Math.abs(out.live.values.at(-1) - 12 * 10 * 1.2) < 1e-9);
  assert.equal(out.band.kind, 'timing');
  assert.equal(out.band.median.length, 12);
  assert.ok(Math.abs(out.band.median[11] - 300 * 12 / 31) < 1e-9, 'the area median (300) x the share of 12 days');
  assert.deepEqual(out.disclaimer, TIMING_CAVEAT);
  assert.equal(out.title, 'This month so far against the usual pace');
  assert.ok(out.notes.some((n) => n.startsWith('12 complete days counted through 2026-11-12')));
  assert.equal(out.lowConfidence, false);
});

test('live data starting after the 1st names the days not observed', () => {
  const late = { ...lm, day0: '2026-11-04', coverage: { ...lm.coverage, noaa20: ['2026-11-04', '2026-11-12'] } };
  const t = { ...tile, cell: tile.cell.slice(3), day: [...Array(9).keys()], modis: tile.modis.slice(3), viirs: tile.viirs.slice(3), noaa20: tile.noaa20.slice(3) };
  const out = liveInput({ result: result(), live: { manifest: late, domain: null, tiles: { x17y13: t } }, tileShare, now });
  assert.ok(out.notes[0].startsWith('2026-11-01 to 2026-11-03 not observed'));
  assert.equal(out.lowConfidence, true);
});

test('fewer than 7 counted days after a late start: no comparison, with the reason', () => {
  const late = { ...lm, day0: '2026-11-09', coverage: { ...lm.coverage, noaa20: ['2026-11-09', '2026-11-12'] } };
  const t = { cell: [0, 0, 0, 0], day: [0, 1, 2, 3], modis: Array(4).fill(null), viirs: Array(4).fill(null), noaa20: Array(4).fill(10) };
  const out = liveInput({ result: result(), live: { manifest: late, domain: null, tiles: { x17y13: t } }, tileShare, now });
  assert.match(out.reason, /^No complete live day for this area yet\. \(live data starts on 2026-11-09/);
});

test('a live build without the static-source mask is not shown', () => {
  const old = { ...lm };
  delete old.static_mask;
  const out = liveInput({ result: result(), live: { manifest: old, domain: null, tiles: { x17y13: tile } }, tileShare, now });
  assert.deepEqual(out, { reason: LIVE_REASONS.unavailable, fetched_at: lm.fetched_at });
});

test('the live domain note names no country', () => {
  assert.ok(!/brazil/i.test(LIVE_REASONS.outside));
});

test('no usable timing: the running total alone, the reason as the caveat, the running-total note first', () => {
  const g = { ...lm, static_mask: { data_version: 'v1', cells: 10 } };
  const none = liveInput({ result: result(), live: { manifest: g, domain: null, tiles: { x17y13: tile } }, tileShare: null, now });
  assert.equal(none.reason, undefined);
  assert.equal(none.band, null);
  assert.equal(none.live.step, 'day');
  assert.ok(Math.abs(none.live.values.at(-1) - 12 * 10 * 1.2) < 1e-9, 'NOAA-20 x K, S-NPP units');
  assert.equal(none.title, 'This month so far');
  assert.deepEqual(none.disclaimer, TIMING_COPY.missing);
  assert.equal(none.notes[0], 'NOAA-20 near-real-time, scaled to S-NPP, approximate. Running total since 1 Nov only. Not a monthly total, no comparison to past years. Static heat sources are masked from the archive; newer flares or eruptions can leak in.');
  const boreal = liveInput({ result: result({ bbox: [-10, 40, 0, 55], manifest: { ...archive, tiles: ['x17y13', 'x17y14'] } }), live: { manifest: g, domain: null, tiles: { x17y13: tile } }, tileShare, now });
  assert.deepEqual(boreal.disclaimer, TIMING_COPY.boreal);
  // Live from 11-08 (prod, 2026-11-16): days 1 to 7 not observed and day 15, but the tile has no error yet at that size.
  const late = { ...g, fetched_at: '2026-11-09T03:30:00Z', day0: '2026-11-01', last_day: '2026-11-08', coverage: { ...g.coverage, noaa20: ['2026-11-01', '2026-11-08'] } };
  const t8 = { cell: Array(8).fill(0), day: [...Array(8).keys()], modis: Array(8).fill(null), viirs: Array(8).fill(null), noaa20: Array(8).fill(10) };
  const early = liveInput({ result: result(), live: { manifest: late, domain: null, tiles: { x17y13: t8 } }, tileShare, now: new Date('2026-11-09T06:00:00Z') });
  assert.equal(early.band, null);
  assert.deepEqual(early.disclaimer, TIMING_COPY.early);
  for (const [k, c] of Object.entries(TIMING_COPY)) {
    assert.ok(c.short.endsWith('.'));
    if (k !== 'missing') assert.ok(!/[.;] ./.test(c.text.slice(0, -1)) && c.tone === 'note' && !c.retry, `${k}: one sentence, a neutral note`);
  }
  assert.deepEqual([TIMING_COPY.missing.short, TIMING_COPY.missing.text, TIMING_COPY.missing.tone, TIMING_COPY.missing.retry],
    ['Usual timing unavailable.', 'It could not be loaded, so the month in progress is not compared.', 'caution', true]);
  assert.equal(TIMING_CAVEAT.tone, 'caution');
});

test('no usable timing with a whole past month: the season against past years, this month as a note', () => {
  // November is a fire season starting: October expects 100 in this tile.
  const onset = { ...tileShare, tiles: { x17y13: tileShare.tiles.x17y13.map((r, i) => (i === 9 ? month(100) : r)) } };
  const g = { ...lm, static_mask: { data_version: 'v1', cells: 10 }, day0: '2026-10-01', coverage: { ...lm.coverage, noaa20: ['2026-10-01', '2026-11-12'] } };
  const t = { cell: Array(43).fill(0), day: [...Array(43).keys()], modis: Array(43).fill(null), viirs: Array(43).fill(null), noaa20: Array(43).fill(10) };
  const oct = liveInput({ result: result(), live: { manifest: g, domain: null, tiles: { x17y13: t } }, tileShare: onset, now });
  assert.equal(oct.live.step, 'month');
  assert.equal(oct.live.start, '2026-10');
  assert.ok(Math.abs(oct.live.values[0] - 31 * 10 * 1.2) < 1e-9);
  assert.equal(oct.band.kind, 'percentiles');
  assert.equal(oct.band.median.length, 1);
  assert.deepEqual(oct.disclaimer, TIMING_COPY.onset);
  assert.match(oct.notes.at(-1), /^This month so far: [\d,]+ fire-cell-days through 12 Nov, not compared yet\.$/);
});

test('the running-total disclaimer names one unseen day without a range', () => {
  const m = { month: '2026-11', live: { values: [null, 5, 9] }, daysNotObserved: ['2026-11-01'] };
  assert.match(runningTotalDisclaimer(m), /Running total since 2 Nov only \(1 Nov not observed\)\./);
});

test('timing reason few: the 300 cutoff is named once, in the subtitle, and a month already past it says it cannot be projected', () => {
  // The area's median month is 30 (harmonized / 10), under 300.
  const low = result({ harmonized: { K: { value: 1.2, usable: true }, series: { ...harmonized, values: harmonized.values.map((v) => v / 10) } } });
  const out = liveInput({ result: low, live: { manifest: lm, domain: null, tiles: { x17y13: tile } }, tileShare, now });
  assert.deepEqual(out.disclaimer, TIMING_COPY.few);
  assert.equal(out.sub, 'Running total of NOAA-20 detections in S-NPP units, not compared with past years. This area has under 300 fire-cell-days in a usual month.');
  const all = [out.sub, out.disclaimer.short, out.disclaimer.text, ...out.notes, ...out.lowConfidenceReasons].join(' ');
  assert.equal(all.match(/300/g).length, 1, 'said once');
  // 12 days x 30 x K 1.2 = 432, already above 300.
  const busy = { ...tile, noaa20: Array(12).fill(30) };
  const over = liveInput({ result: low, live: { manifest: lm, domain: null, tiles: { x17y13: busy } }, tileShare, now });
  assert.equal(over.sub, 'Running total of NOAA-20 detections in S-NPP units, not compared with past years. This area usually has under 300 fire-cell-days in November; this month is already above that, so it cannot be projected.');
  assert.equal(fewLine('2026-02', 299.9), 'This area has under 300 fire-cell-days in a usual month.');
  assert.match(fewLine('2026-02', 300), /in February; this month is already above that/);
  // Other reasons add nothing to the subtitle.
  const none = liveInput({ result: result(), live: { manifest: lm, domain: null, tiles: { x17y13: tile } }, tileShare: null, now });
  assert.equal(none.sub, 'Running total of NOAA-20 detections in S-NPP units, not compared with past years.');
});
