import test from 'node:test';
import assert from 'node:assert/strict';
import { PERSISTENT, persistentCell, persistentInBbox, persistentSeries, persistentShare, persistentWarns, persistentWindow, seasonOf, persistentExclusion, exclusionSummary, cellKey } from './persistent.js';

const win = persistentWindow('2026-11'); // 2025-12 .. 2026-11
const ones = (v) => Array(12).fill(v);
// 30 acquisition days a month; `n` counts per month for each sensor
const cell = (viirs, noaa20 = viirs, acq = { viirs: ones(30), noaa20: ones(30) }) => persistentCell({ months: win.months, counts: { viirs, noaa20 }, acq });

test('window is the 12 months ending at last_month; seasons are Dec-Feb, Mar-May, Jun-Aug, Sep-Nov', () => {
  assert.equal(win.from, '2025-12');
  assert.equal(win.months.length, 12);
  assert.deepEqual(['2025-12', '2026-02', '2026-03', '2026-05', '2026-06', '2026-08', '2026-09', '2026-11'].map(seasonOf), [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.deepEqual(PERSISTENT, { windowMonths: 12, minAcqDays: 20, minShare: 0.25, minMonths: 10 });
});

test('a share of exactly 0.25 counts, just under does not', () => {
  assert.equal(cell(ones(7.5), ones(7.5)).counting, 12); // 7.5 / 30
  assert.equal(cell(ones(7)).counting, 0);
  assert.equal(cell(ones(30)).flagged, true);
});

test('9 counting months are not enough, 10 are', () => {
  const first = (k) => Array.from({ length: 12 }, (_, i) => (i < k ? 10 : 0));
  // the first 9 months end in August: no Sep-Nov, so 9 fails on both counts; 10 adds September
  assert.deepEqual(cell(first(9)), { flagged: false, counting: 9, seasons: 3 });
  assert.deepEqual(cell(first(10)), { flagged: true, counting: 10, seasons: 4 });
  const skip = (...off) => Array.from({ length: 12 }, (_, i) => (off.includes(i) ? 0 : 10));
  assert.deepEqual(cell(skip(0, 1)), { flagged: true, counting: 10, seasons: 4 });
  assert.deepEqual(cell(skip(0, 3, 6)), { flagged: false, counting: 9, seasons: 4 }); // every season covered, still 9
});

test('the minimum over sensors decides: one quiet sensor stops the month', () => {
  assert.equal(cell(ones(30), ones(0)).counting, 0);
  const noaaHalf = Array.from({ length: 12 }, (_, i) => (i % 2 ? 30 : 0));
  assert.equal(cell(ones(30), noaaHalf).counting, 6);
});

test('a missing season blocks the flag even with 9 or more counting months', () => {
  // the three months of Jun-Aug are indexes 6, 7, 8
  const noSummer = Array.from({ length: 12 }, (_, i) => (i >= 6 && i <= 8 ? 0 : 10));
  assert.deepEqual(cell(noSummer), { flagged: false, counting: 9, seasons: 3 });
  // two summer months silent and one counting keeps the season
  const oneSummer = Array.from({ length: 12 }, (_, i) => (i === 6 || i === 7 ? 0 : 10));
  assert.deepEqual(cell(oneSummer), { flagged: true, counting: 10, seasons: 4 });
});

test('a sensor with 19 acquisition days is ignored, 20 counts', () => {
  const acq19 = { viirs: ones(30), noaa20: ones(19) };
  // NOAA-20 silent but under 20 days: only S-NPP decides
  assert.equal(cell(ones(30), ones(0), acq19).flagged, true);
  const acq20 = { viirs: ones(30), noaa20: ones(20) };
  assert.equal(cell(ones(30), ones(0), acq20).flagged, false);
  // 5 of 20 days is exactly 0.25
  assert.equal(cell(ones(30), ones(5), acq20).flagged, true);
  // no sensor with 20 days: nothing counts
  assert.equal(cell(ones(30), ones(30), { viirs: ones(19), noaa20: ones(19) }).counting, 0);
});

test('S-NPP ending mid-window leaves NOAA-20 alone for the later months', () => {
  const m = { acquisition_days: { SNPP: {}, NOAA20: {} } };
  win.months.forEach((ym, i) => {
    m.acquisition_days.NOAA20[ym] = 30;
    if (i < 6) m.acquisition_days.SNPP[ym] = 30;
  });
  assert.deepEqual(persistentSeries(m, win.months), [...Array(6).fill('viirs'), ...Array(6).fill('noaa20')]);
  const acq = { viirs: win.months.map((ym) => m.acquisition_days.SNPP[ym] ?? 0), noaa20: ones(30) };
  // S-NPP silent: the first 6 months fail on it, the last 6 pass on NOAA-20 alone
  assert.equal(cell(ones(0), ones(30), acq).counting, 6);
  assert.equal(cell(ones(30), ones(30), acq).flagged, true);
});

test('series falls back to null when no sensor has 20 days', () => {
  assert.deepEqual(persistentSeries({ acquisition_days: { SNPP: { '2026-11': 19 } } }, ['2026-11']), [null]);
  assert.deepEqual(persistentSeries({}, ['2026-11']), [null]);
});

test('persistentInBbox sums flagged cells by center', () => {
  const doc = { cells: [[1000, 900, 300], [1010, 900, 200]] };
  assert.deepEqual(persistentInBbox(doc, [-80, 0, -79.9, 0.1]), { cells: 1, fcd: 300 });
  assert.deepEqual(persistentInBbox(doc, [-80, 0, -78, 1]), { cells: 2, fcd: 500 });
  assert.deepEqual(persistentInBbox(doc, [10, 10, 11, 11]), { cells: 0, fcd: 0 });
});

test('share is flagged over total; unknown or empty is null, never 0; bad counts throw', () => {
  assert.equal(persistentShare(25, 100), 0.25);
  assert.equal(persistentShare(0, 40), 0);
  assert.equal(persistentShare(0, 0), null);
  assert.equal(persistentShare(null, 5), null);
  assert.equal(persistentShare(5, null), null);
  assert.throws(() => persistentShare(6, 5), RangeError);
  assert.throws(() => persistentShare(-1, 5), RangeError);
  assert.equal(persistentWarns(0), false);
  assert.equal(persistentWarns(1), true);
});

const block = (x, y) => [...persistentExclusion({ cells: [[x, y, 1]] })].sort((a, b) => a - b);

test('exclusion is the 3x3 block of 0.1 deg cells around each flagged cell', () => {
  assert.equal(persistentExclusion({ cells: [[1700, 1300, 5]] }).size, 9);
  assert.deepEqual(block(1700, 1300), [1299, 1300, 1301].flatMap((y) => [1699, 1700, 1701].map((x) => cellKey(x, y))));
  assert.equal(persistentExclusion({ cells: [[10, 10, 1], [11, 10, 1]] }).size, 12, 'touching blocks share cells');
  assert.equal(persistentExclusion(null).size, 0);
  assert.equal(persistentExclusion({ cells: [] }).size, 0);
});

test('the block crosses a 10 deg tile edge as plain neighbors (tiles do not matter)', () => {
  const xs = new Set(block(1699, 1399).map((k) => k % 3600));
  const ys = new Set(block(1699, 1399).map((k) => Math.floor(k / 3600)));
  assert.deepEqual([...xs].sort(), [1698, 1699, 1700], 'x 1699 is the last cell of tile x16, 1700 the first of tile x17');
  assert.deepEqual([...ys].sort(), [1398, 1399, 1400]);
});

test('the block wraps at the antimeridian and stops at the poles', () => {
  assert.deepEqual([...new Set(block(0, 900).map((k) => k % 3600))].sort((a, b) => a - b), [0, 1, 3599]);
  assert.deepEqual([...new Set(block(3599, 900).map((k) => k % 3600))].sort((a, b) => a - b), [0, 3598, 3599]);
  assert.equal(block(5, 0).length, 6, 'no row below the south pole');
  assert.equal(block(5, 1799).length, 6, 'no row above the north pole');
  assert.equal(block(0, 0).length, 6);
});

test('exclusion summary: cells, fire-cell-days removed in the window; null is not 0', () => {
  const full = { start: '2023-01', values: [null, 10, 20, 0, 8] };
  const kept = { start: '2023-01', values: [null, 6, 15, 0, 8] };
  assert.deepEqual(exclusionSummary({ cells: 3, full, kept }), { cells: 3, fireCellDays: 9, all: false });
  assert.deepEqual(exclusionSummary({ cells: 3, full, kept, from: '2023-03', to: '2023-04' }), { cells: 3, fireCellDays: 5, all: false });
  assert.equal(exclusionSummary({ cells: 1, full, kept, from: '2023-01', to: '2023-01' }).fireCellDays, null, 'a sensor not operating that month: nothing to report');
  assert.equal(exclusionSummary({ cells: 1, full, kept: full }).fireCellDays, 0, 'operating, none removed: 0');
  // every cell excluded: the kept series is all null, the whole full series is what was removed
  assert.deepEqual(exclusionSummary({ cells: 1, all: true, full, kept: { start: '2023-01', values: Array(5).fill(null) } }), { cells: 1, fireCellDays: 38, all: true });
});
