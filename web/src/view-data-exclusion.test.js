// Gate V12 claim C: records and anomalies leave out the 3x3 block around each rule-P cell, the calendar keeps it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildResult } from './view-data.js';
import { buildExcluded } from '../../pipeline/excluded.js';
import { validateExcluded } from '../../core/schema.js';

const base = JSON.parse(readFileSync(new URL('../../fixtures/manifest.json', import.meta.url), 'utf8'));
// S-NPP only, 2012-02 .. 2025-12: 13 earlier Octobers rank 2025-10.
const manifest = { ...base, month0: '2012-01', last_month: '2025-12', coverage: { modis: null, viirs: ['2012-02', '2025-12'], noaa20: null }, partial_months: {}, nrt_months: {} };
const months = Array.from({ length: 14 * 12 }, (_, i) => `${2012 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
const idx = (ym) => months.indexOf(ym);
const FLARE = 0; // x1700 y1300; its neighbor is cell 1
const NEIGHBOR = 1;
const FIRE = 5049; // far from the flare
// Ordinary fires: an unremarkable 2025-10; the flare block burns hot in 2022-10 and 2025-10.
const fire = (ym) => (ym.endsWith('-10') ? 10 + ((Number(ym.slice(0, 4)) * 7) % 13) : 4);
const hot = (ym) => (ym === '2025-10' ? 500 : ym === '2022-10' ? 300 : 5);
const rows = [];
for (const ym of months) {
  if (ym < '2012-02') continue;
  rows.push([FIRE, idx(ym), fire(ym)], [FLARE, idx(ym), hot(ym)], [NEIGHBOR, idx(ym), hot(ym) / 5]);
}
const tile = {
  cell: rows.map((r) => r[0]), month: rows.map((r) => r[1]),
  modis: rows.map(() => null), viirs: rows.map((r) => r[2]), noaa20: rows.map(() => null),
};
const tiles = { x17y13: tile };
const BOX = [-10, 40, 0, 50];
const PERSIST = { schema: 1, dataVersion: 'x', unit: 'fire-cell-days', from: '2025-01', to: '2025-12', rule: 'r', series: Array(12).fill('viirs'), cells: [[1700, 1300, 6000]] };
const run = (o = {}) => buildResult({ bbox: BOX, from: '2025-09', to: '2025-11', manifest, tiles: { fine: tiles }, ...o });
const oct = (r) => r.anomaly.values[idx('2025-10')];

test('without persistent.json nothing is excluded and 2025-10 is the record high', () => {
  const r = run();
  assert.equal(oct(r), 1);
  assert.equal(r.exclusion, null);
});

test('with a flagged cell, the flare block leaves the rank and the baseline: 2025-10 is no longer a record', () => {
  const r = run({ persistent: PERSIST });
  const rank = oct(r);
  assert.ok(rank > 0 && rank < 1, `rank ${rank}`);
  assert.equal(r.yearRank.n > 0, true);
  assert.deepEqual(r.exclusion.cells, 4);
  assert.equal(r.exclusion.applied, true);
  assert.equal(r.exclusion.all, false);
  assert.equal(r.kpis.anomaly.latest.rank, r.anomaly.values[idx('2025-12')], 'the KPI block reads the same excluded ranking');
});

test('the calendar, medians and totals keep every cell', () => {
  const full = run();
  const ex = run({ persistent: PERSIST });
  assert.deepEqual(ex.cells.map((c) => c.value), full.cells.map((c) => c.value));
  assert.deepEqual(ex.allCells.map((c) => c.median), full.allCells.map((c) => c.median));
  assert.equal(ex.kpis.total, full.kpis.total);
  const oc = ex.cells.find((c) => c.year === 2025 && c.month === 10);
  assert.equal(oc.value, 500 + 100 + fire('2025-10'));
});

test('the baseline leaves the block too: a 2022 flare burst does not lift the pool', () => {
  const full = run();
  const ex = run({ persistent: PERSIST });
  // full pool for 2025-10 holds 2022-10 at 300+60+fire; the excluded pool is the ordinary fire alone
  const below = (r) => r.anomaly.values[idx('2025-10')];
  assert.equal(below(full), 1);
  assert.ok(below(ex) < 1);
  assert.equal(ex.anomaly.values[idx('2022-10')] < 1, true, '2022-10 is not a record either without the block');
  assert.equal(full.anomaly.values[idx('2022-10')] > 0.9, true);
});

test('exclusion summary counts the fire-cell-days removed in the shown window', () => {
  const r = run({ persistent: PERSIST, from: '2025-10', to: '2025-10' });
  assert.equal(r.exclusion.fireCellDays, 500 + 100);
  const wide = run({ persistent: PERSIST, from: '2025-09', to: '2025-11' });
  assert.equal(wide.exclusion.fireCellDays, 500 + 100 + 5 + 1 + 5 + 1);
});

test('an area made only of the excluded block has no rank and no exclusion count of 0 fires', () => {
  const r = run({ bbox: [-10, 40, -9.8, 40.1], persistent: PERSIST, from: '2025-10', to: '2025-10' });
  assert.equal(r.exclusion.all, true);
  assert.ok(r.anomaly.values.every((v) => v === null), 'no rank, never a rank among zeros');
  assert.ok(r.cells.some((c) => c.value !== null && c.value > 0), 'the calendar still shows what was detected');
  assert.equal(r.exclusion.fireCellDays, 600);
  assert.equal(r.exclusion.applied, true);
});

test('a flagged cell outside the area changes nothing', () => {
  const far = { ...PERSIST, cells: [[100, 1600, 5]] };
  const r = run({ persistent: far });
  assert.equal(r.exclusion, null);
  assert.equal(oct(r), 1);
});

// The same data read at 1 deg: coarse cell of fine cell c in the tile is (c / 1000 | 0) * 10 + (c % 100 / 10 | 0).
const coarseTile = (() => {
  const sums = new Map();
  rows.forEach(([c, m, v]) => {
    const k = `${(Math.floor(c / 1000)) * 10 + Math.floor((c % 100) / 10)}:${m}`;
    sums.set(k, (sums.get(k) ?? 0) + v);
  });
  const keys = [...sums.keys()].sort((a, b) => Number(a.split(':')[0]) - Number(b.split(':')[0]) || Number(a.split(':')[1]) - Number(b.split(':')[1]));
  return { cell: keys.map((k) => Number(k.split(':')[0])), month: keys.map((k) => Number(k.split(':')[1])), modis: keys.map(() => null), viirs: keys.map((k) => sums.get(k)), noaa20: keys.map(() => null) };
})();
const counts = { viirs: { x17y13: Object.fromEntries([...new Set(rows.map((r) => r[0]))].map((c) => [c, new Map(rows.filter((r) => r[0] === c).map((r) => [r[1], r[2]]))])) }, noaa20: {}, modis: {} };
const excludedDoc = buildExcluded(manifest, PERSIST, [['x17y13', counts]]);
const BIG = [-15, 35, 5, 55]; // 40,000 fine cells: core reads it at 1 deg

test('a 1 deg read with excluded.json ranks like the 0.1 deg read of the same data', () => {
  assert.deepEqual(validateExcluded(excludedDoc, { manifest }), []);
  const big = (o) => buildResult({ bbox: BIG, from: '2025-09', to: '2025-11', manifest, tiles: { fine: tiles, coarse: { x17y13: coarseTile } }, persistent: PERSIST, ...o });
  const r = big({ excluded: excludedDoc });
  assert.equal(r.anomaly.values[idx('2025-10')] < 1, true, 'the flare block is out of the rank');
  assert.deepEqual(r.exclusion, { cells: 9, fireCellDays: 612, all: false, applied: true });
  const same = run({ persistent: PERSIST }); // the 0.1 deg read of the tile
  assert.deepEqual(r.anomaly.values, same.anomaly.values);
  assert.deepEqual(r.cells.map((c) => c.value), run().cells.map((c) => c.value), 'the calendar keeps every cell');
});

test('a 1 deg read without excluded.json is not excluded and says so', () => {
  const r = buildResult({ bbox: BIG, from: '2025-09', to: '2025-11', manifest, tiles: { fine: tiles, coarse: { x17y13: coarseTile } }, persistent: PERSIST });
  assert.equal(r.anomaly.values[idx('2025-10')], 1);
  assert.deepEqual(r.exclusion, { cells: 9, fireCellDays: null, all: false, applied: false }, 'the block cells are still counted so the caveat can name them');
  assert.equal(r.caveatView.triggered.find((t) => t.id === 'sources').short, 'Static heat sources: their exclusion from anomalies could not be applied.');
});
