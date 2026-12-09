import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { areaKm2, seriesForAoi, cellCount, MAX_FINE_CELLS, fallbackLevels, seriesForLevels } from './aggregate.js';
import { validateSeries } from './schema.js';
import { regionMasks } from './regions.js';
import { cellAreaKm2 } from './grid.js';
import { persistentExclusion } from './persistent.js';

const fx = (p) => JSON.parse(readFileSync(new URL(`../fixtures/${p}`, import.meta.url), 'utf8'));
const manifest = fx('manifest.json');
const fine = { x0y15: fx('tiles/0.1/x0y15.json'), x17y13: fx('tiles/0.1/x17y13.json') };
const coarse = { x17y13: fx('tiles/1/x17y13.json') };
const sum = (a) => a.reduce((s, v) => s + (v ?? 0), 0);
const domain = fx('domain.json'); // fixture domain: all of tile x17y13, lon -10..0, lat 40..50
const world = [-180, -90, 180, 90];
const tile = [-10, 40, 0, 50]; // whole-degree AOI = tile x17y13

test('fixture totals match fixtures/README.md', () => {
  const r = seriesForAoi(tile, fine, manifest);
  assert.equal(sum(r.modis.values), 35);
  assert.equal(sum(r.viirs.values), 35);
  assert.deepEqual(r.modis.values, [7, 7, 7, 0, 7, 7]);
  assert.deepEqual(r.viirs.values, [null, null, 15, 0, 10, 10]);
  assert.equal(r.res, 0.1);
});

test('viirs is null before its coverage start, 0 inside it with no rows', () => {
  const r = seriesForAoi([0, 0, 1, 1], fine, manifest);
  assert.deepEqual(r.viirs.values, [null, null, 0, 0, 0, 0]);
  assert.deepEqual(r.modis.values, [0, 0, 0, 0, 0, 0]);
});

test('coarse and fine agree for a whole-degree AOI', () => {
  const f = seriesForAoi(tile, { fine }, manifest);
  const c = seriesForAoi(tile, { fine, coarse }, manifest, { res: 1 });
  assert.equal(c.res, 1);
  assert.deepEqual(c.modis.values, f.modis.values);
  assert.deepEqual(c.viirs.values, f.viirs.values);
});

test('cellCount and the automatic switch at MAX_FINE_CELLS', () => {
  assert.equal(cellCount([-10, 40, 0, 50]), 10000);
  assert.equal(cellCount([-10, 40, -9.9, 40.1]), 1);
  assert.equal(cellCount([179, 60, -179, 70]), 2000);
  assert.equal(MAX_FINE_CELLS, 20000);
  // 10x20 deg = 20000 cells: not above the threshold, stays fine
  assert.equal(seriesForAoi([-10, 40, 10, 50], { fine, coarse }, manifest).res, 0.1);
  // 20 x 10.1 deg = 200 x 101 = 20200 cells: coarse
  const r = seriesForAoi([-10, 40, 10, 50.1], { fine, coarse }, manifest);
  assert.equal(r.res, 1);
  assert.equal(sum(r.modis.values), 35);
  // no coarse tiles supplied: stays fine
  assert.equal(seriesForAoi(world, { fine }, manifest).res, 0.1);
});

test('antimeridian bbox wraps; flat tile map still reads as fine', () => {
  const r = seriesForAoi([179, 60, -179, 70], fine, manifest);
  assert.equal(sum(r.modis.values), 2);
  assert.equal(r.res, 0.1);
});

test('bad bbox throws instead of returning zeros', () => {
  assert.throws(() => seriesForAoi([0, 0, NaN, 1], fine, manifest), RangeError);
});

test('domain: AOI fully inside keeps the data and is not partial', () => {
  const r = seriesForAoi(tile, fine, manifest, { domain });
  assert.deepEqual(r.domain, { cells: 10000, inside: 10000, partial: false });
  assert.deepEqual(r.modis.values, [7, 7, 7, 0, 7, 7]);
  assert.deepEqual(r.viirs.values, [null, null, 15, 0, 10, 10]);
  assert.equal(r.modis.flags, undefined);
});

test('domain: AOI fully outside gives all-null series, never zeros', () => {
  const r = seriesForAoi([0, 0, 1, 1], fine, manifest, { domain });
  assert.deepEqual(r.domain, { cells: 100, inside: 0, partial: false });
  assert.deepEqual(r.modis.values, [null, null, null, null, null, null]);
  assert.deepEqual(r.viirs.values, [null, null, null, null, null, null]);
  assert.deepEqual(r.modis.flags, [{ month: null, flag: 'outside-domain' }]);
  assert.deepEqual(validateSeries(r.modis, { manifest }), []);
});

test('domain: partial AOI sums the in-domain part and is flagged', () => {
  const r = seriesForAoi([-10, 40, 10, 50], fine, manifest, { domain });
  assert.deepEqual(r.domain, { cells: 20000, inside: 10000, partial: true });
  assert.equal(sum(r.modis.values), 35);
  assert.deepEqual(r.viirs.flags, [{ month: null, flag: 'partial-domain' }]);
  // west edge of the domain: AOI lon -11..-9.95 holds fine cell centers -10.95..-9.95, 10 of them in domain
  const e = seriesForAoi([-11, 40, -9.95, 40.1], fine, manifest, { domain });
  assert.deepEqual(e.domain, { cells: 11, inside: 1, partial: true });
  assert.deepEqual(e.modis.values, [3, 3, 3, 0, 3, 3]);
});

test('domain: antimeridian AOI and coarse level count domain cells', () => {
  const w = seriesForAoi([179, 60, -179, 70], fine, manifest, { domain });
  assert.equal(w.domain.inside, 0);
  assert.equal(w.domain.cells, 2000);
  const c = seriesForAoi(tile, { fine, coarse }, manifest, { res: 1, domain });
  assert.deepEqual(c.domain, { cells: 100, inside: 100, partial: false });
  const half = seriesForAoi([-10, 40, 10, 50], { fine, coarse }, manifest, { res: 1, domain });
  assert.deepEqual(half.domain, { cells: 200, inside: 100, partial: true });
});

test('areaKm2 sums cellAreaKm2 over the cells seriesForAoi counts as inside', () => {
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);
  const rowsOf = (lat0, lat1) => Array.from({ length: Math.round((lat1 - lat0) * 10) }, (_, i) => Math.round((lat0 + 90) * 10) + i);
  const strip = (j0, j1, cols) => rowsOf(j0, j1).reduce((a, j) => a + cols * cellAreaKm2(j), 0);
  close(areaKm2([0, 0, 0.1, 0.1]), cellAreaKm2(900));
  close(areaKm2(tile), strip(40, 50, 100));
  close(areaKm2(tile, { domain }), strip(40, 50, 100));
  close(areaKm2([-10, 40, 10, 50], { domain }), strip(40, 50, 100), 'only the in-domain half');
  assert.equal(areaKm2([0, 0, 1, 1], { domain }), 0);
  close(areaKm2([179, 60, -179, 70]), strip(60, 70, 20), 'antimeridian');
  const mask = { res: 0.1, rows: { 1300: [[1700, 1701]], 1301: [[1700, 1700]] } };
  close(areaKm2(tile, { mask }), 2 * cellAreaKm2(1300) + cellAreaKm2(1301));
  close(areaKm2(tile, { mask, domain }), areaKm2(tile, { mask }));
  // A high-latitude cell has about half the area of an equatorial one.
  assert.ok(Math.abs(areaKm2([110, 61.4, 110.1, 61.5]) / areaKm2([110, 0, 110.1, 0.1]) - Math.cos(61.45 * Math.PI / 180)) < 1e-3);
});

test('no domain given: inside equals cells', () => {
  assert.deepEqual(seriesForAoi(tile, fine, manifest).domain, { cells: 10000, inside: 10000, partial: false });
});

test('seriesForAoi returns noaa20: null outside coverage, values inside, null when coverage is null', () => {
  const r = seriesForAoi(tile, fine, manifest);
  assert.deepEqual(r.noaa20.values.slice(0, 4), [null, null, null, null]);
  assert.equal(sum(r.noaa20.values), 14);
  const none = seriesForAoi(tile, {}, { ...manifest, coverage: { ...manifest.coverage, noaa20: null } });
  assert.ok(none.noaa20.values.every((v) => v === null));
  const out = seriesForAoi([-10, 40, 0, 50], fine, manifest, { domain: { rows: {} } });
  assert.ok(out.noaa20.values.every((v) => v === null));
});

test('fallbackLevels: aoi, tiles, ring, global', () => {
  const l = fallbackLevels([-7.5, 42, -3, 47], manifest);
  assert.deepEqual(l.map((x) => x.level), ['aoi', 'tiles', 'ring', 'global']);
  assert.deepEqual(l[0].bbox, [-7.5, 42, -3, 47]);
  assert.deepEqual(l[1].bbox, [-10, 40, 0, 50]);
  assert.deepEqual(l[2].bbox, [-20, 30, 10, 60]);
  assert.deepEqual(l[3].bbox, world);
});

test('fallbackLevels: tile-aligned AOI stays one tile; poles clamp', () => {
  assert.deepEqual(fallbackLevels(tile, manifest)[1].bbox, tile);
  const p = fallbackLevels([0, 85, 5, 90], manifest);
  assert.deepEqual(p[1].bbox, [0, 80, 10, 90]);
  assert.deepEqual(p[2].bbox, [-10, 70, 20, 90]);
  const s = fallbackLevels([0, -90, 5, -85], manifest);
  assert.deepEqual(s[2].bbox, [-10, -90, 20, -70]);
});

test('fallbackLevels: antimeridian and world edges wrap', () => {
  const a = fallbackLevels([175, 0, -175, 5], manifest);
  assert.deepEqual(a[1].bbox, [170, 0, -170, 10]);
  assert.deepEqual(a[2].bbox, [160, -10, -160, 20]);
  const same = fallbackLevels([5, 0, 3, 5], manifest); // crosses, wraps the globe
  assert.deepEqual(same[1].bbox, [-180, 0, 180, 10]);
  const edge = fallbackLevels([-180, 0, -175, 5], manifest);
  assert.deepEqual(edge[2].bbox, [170, -10, -160, 20]);
  const east = fallbackLevels([175, 0, 180, 5], manifest);
  assert.deepEqual(east[1].bbox, [170, 0, 180, 10]);
  assert.deepEqual(east[2].bbox, [160, -10, -170, 20]);
  assert.throws(() => fallbackLevels([0, 10, 5, 0], manifest), RangeError);
});

test('seriesForLevels: one entry per level, widening sums are monotone', () => {
  const r = seriesForLevels([-7.5, 42, -3, 47], fine, manifest, { res: 0.1 });
  assert.deepEqual(r.map((x) => x.level), ['aoi', 'tiles', 'ring', 'global']);
  for (const x of r) assert.deepEqual(Object.keys(x).sort(), ['level', 'modis', 'noaa20', 'viirs']);
  assert.equal(sum(r[1].modis.values), 35);
  assert.equal(sum(r[3].modis.values), 38);
  assert.ok(sum(r[0].modis.values) <= sum(r[1].modis.values));
});

test('mask: two regions that split the tile sum to the whole tile, cells and domain overlap included', () => {
  const [w, e] = regionMasks(JSON.parse(readFileSync(new URL('../fixtures/regions/split.geojson', import.meta.url), 'utf8')));
  const whole = seriesForAoi(tile, fine, manifest, { domain });
  const a = seriesForAoi(w.bbox, fine, manifest, { mask: w, domain });
  const b = seriesForAoi(e.bbox, fine, manifest, { mask: e, domain });
  for (const s of ['modis', 'viirs', 'noaa20']) {
    assert.deepEqual(a[s].values.map((v, i) => (v === null ? null : v + b[s].values[i])), whole[s].values, s);
  }
  assert.deepEqual([a.res, a.domain], [0.1, { cells: 5000, inside: 5000, partial: false }]);
  assert.equal(a.domain.cells + b.domain.cells, whole.domain.cells);
});

test('mask: a cell outside the mask is not counted even when it is inside the bbox', () => {
  const [w] = regionMasks(JSON.parse(readFileSync(new URL('../fixtures/regions/split.geojson', import.meta.url), 'utf8')));
  const wide = seriesForAoi(tile, fine, manifest, { mask: w }); // bbox is the whole tile, mask only the west half
  const west = seriesForAoi(w.bbox, fine, manifest, { mask: w });
  assert.deepEqual(wide.viirs.values, west.viirs.values);
  assert.deepEqual(wide.domain.cells, 5000);
  const none = seriesForAoi(tile, fine, manifest, { mask: { res: 0.1, rows: { 0: [[0, 0]] } } });
  assert.equal(none.domain.cells, 0);
  assert.equal(sum(none.modis.values), 0);
});

test('mask: the mask level wins over opts.res and a domain that misses the mask nulls the series', () => {
  const m = { res: 1, rows: Object.fromEntries(Array.from({ length: 10 }, (_, d) => [1300 + d, [[1700, 1709]]])) };
  const r = seriesForAoi([-10, 40, -9, 41], { fine, coarse }, manifest, { res: 0.1, mask: m });
  assert.equal(r.res, 1);
  assert.deepEqual(r.domain, { cells: 1, inside: 1, partial: false });
  assert.equal(r.modis.values.reduce((a, v) => a + v, 0), seriesForAoi([-10, 40, -9, 41], fine, manifest).modis.values.reduce((a, v) => a + v, 0));
  const out = seriesForAoi([-10, 40, -9, 41], { fine, coarse }, manifest, { mask: m, domain: { rows: { 0: [[0, 0]] } } });
  assert.equal(out.modis.values[0], null);
  assert.deepEqual(out.modis.flags, [{ month: null, flag: 'outside-domain' }]);
});

test('seriesForLevels: the mask applies to the aoi level only', () => {
  const [w] = regionMasks(JSON.parse(readFileSync(new URL('../fixtures/regions/split.geojson', import.meta.url), 'utf8')));
  const [aoi, tiles] = seriesForLevels(w.bbox, fine, manifest, { mask: w });
  const full = seriesForAoi(tile, fine, manifest);
  assert.equal(aoi.level, 'aoi');
  assert.ok(sum(aoi.viirs.values) < sum(full.viirs.values));
  assert.equal(sum(tiles.viirs.values), sum(full.viirs.values));
});

// The tiles and ring levels are 10 deg boxes on the 1 deg grid, read from the coarse tiles.
// Values and flags must be what the fine tiles give.
const clipped = { rows: { ...domain.rows, 1300: [[1700, 1700]] } }; // 1 deg cell (1700, 1300) keeps one fine cell
const toCoarse = (t) => {
  const acc = new Map();
  t.cell.forEach((c, i) => {
    const key = `${Math.floor(c / 1000) * 10 + Math.floor((c % 100) / 10)}|${t.month[i]}`;
    const row = acc.get(key) ?? { modis: null, viirs: null, noaa20: null };
    for (const s of ['modis', 'viirs', 'noaa20']) if (t[s][i] !== null) row[s] = (row[s] ?? 0) + t[s][i];
    acc.set(key, row);
  });
  const keys = [...acc.keys()].sort((a, b) => a.split('|')[0] - b.split('|')[0] || a.split('|')[1] - b.split('|')[1]);
  return {
    cell: keys.map((k) => Number(k.split('|')[0])), month: keys.map((k) => Number(k.split('|')[1])),
    ...Object.fromEntries(['modis', 'viirs', 'noaa20'].map((s) => [s, keys.map((k) => acc.get(k)[s])])),
  };
};
const derived = { x0y15: toCoarse(fine.x0y15), x17y13: toCoarse(fine.x17y13) };
const levelDomains = { none: undefined, fixture: domain, clipped, elsewhere: { rows: { 0: [[0, 0]] } } };
const levelAois = [[-7.5, 42, -3, 47], [-10, 40, 0, 50], [-3, 41, 1, 44], [-175, 62, -171, 66], [179, 60, -179, 70]];

test('seriesForLevels: tiles and ring read at 1 deg give the same values and flags as at 0.1 deg', () => {
  for (const [name, d] of Object.entries(levelDomains)) {
    for (const bbox of levelAois) {
      const opts = d ? { domain: d } : {};
      const viaCoarse = seriesForLevels(bbox, { fine, coarse: derived }, manifest, opts);
      const viaFine = seriesForLevels(bbox, { fine, coarse: derived }, manifest, { ...opts, res: 0.1 });
      for (const level of ['tiles', 'ring']) {
        const a = viaCoarse.find((l) => l.level === level);
        const b = viaFine.find((l) => l.level === level);
        for (const s of ['modis', 'viirs', 'noaa20']) assert.deepEqual(a[s], b[s], `${name} ${bbox} ${level} ${s}`);
      }
    }
  }
});

test('the derived coarse fixture tile matches the committed one', () => {
  assert.deepEqual(derived.x17y13, coarse.x17y13);
});

test('seriesForLevels: the tiles and ring levels use the coarse tiles, the aoi level keeps its rule', () => {
  const only = { coarse: { x17y13: { ...coarse.x17y13, month: [], cell: [] } } };
  const [aoi, tiles, ring] = seriesForLevels([-7.5, 42, -3, 47], { fine, ...only }, manifest);
  assert.equal(sum(tiles.modis.values), 0);
  assert.equal(sum(ring.modis.values), 0);
  assert.equal(sum(aoi.modis.values) > 0, true);
});

// Gate V12 claim C. Tile x17y13: cells 0 (x1700,y1300) and 1 (x1701,y1300) sit in the 3x3 block of a flagged cell at 1700,1300.
const flagged = persistentExclusion({ cells: [[1700, 1300, 9]] });

test('exclude drops the 3x3 block of a flagged cell in every month, other cells stay', () => {
  const r = seriesForAoi(tile, fine, manifest, { exclude: flagged });
  assert.deepEqual(r.modis.values, [2, 2, 2, 0, 2, 2]);
  assert.deepEqual(r.viirs.values, [null, null, 9, 0, 6, 6]);
  assert.deepEqual(r.noaa20.values, [null, null, null, null, 3, 6]);
  assert.deepEqual(r.excluded, { cells: 4, applied: true, all: false }, 'the block half outside the tile box does not count');
  assert.deepEqual(seriesForAoi(tile, fine, manifest).viirs.values, [null, null, 15, 0, 10, 10], 'without the set nothing changes');
  assert.deepEqual(seriesForAoi(tile, fine, manifest).excluded, { cells: 0, applied: false, all: false });
});

test('exclude counts only cells inside the area and domain; a block across the antimeridian counts both sides', () => {
  const out = seriesForAoi([-9.8, 40.5, -9.7, 40.6], fine, manifest, { exclude: flagged });
  assert.equal(out.excluded.cells, 0);
  assert.deepEqual(out.viirs.values, seriesForAoi([-9.8, 40.5, -9.7, 40.6], fine, manifest).viirs.values);
  const across = persistentExclusion({ cells: [[0, 1505, 1]] });
  assert.equal(seriesForAoi([179, 60, -179, 61], {}, manifest, { exclude: across }).excluded.cells, 9);
  assert.equal(seriesForAoi([179, 60, 180, 61], {}, manifest, { exclude: across }).excluded.cells, 3, 'east side only');
});

test('an area whose every cell is excluded has no value (null), never 0 fires', () => {
  const one = [-10, 40, -9.9, 40.1]; // cell x1700,y1300 only
  assert.deepEqual(seriesForAoi(one, fine, manifest).viirs.values, [null, null, 3, 0, 2, 2]);
  const r = seriesForAoi(one, fine, manifest, { domain, exclude: flagged });
  assert.deepEqual(r.excluded, { cells: 1, applied: true, all: true });
  for (const s of [r.modis, r.viirs, r.noaa20]) assert.ok(s.values.every((v) => v === null));
});

test('a 1 deg read cannot drop 0.1 deg cells: the set is ignored and the result says so', () => {
  const r = seriesForAoi(tile, { fine, coarse }, manifest, { res: 1, exclude: flagged });
  assert.deepEqual(r.viirs.values, seriesForAoi(tile, { fine, coarse }, manifest, { res: 1 }).viirs.values);
  assert.equal(r.excluded.applied, false);
});

test('exclude with a region mask drops only masked cells', () => {
  const mask = { res: 0.1, rows: { 1300: [[1700, 1701]] } };
  const r = seriesForAoi(tile, fine, manifest, { mask, exclude: flagged });
  assert.deepEqual(r.excluded, { cells: 2, applied: true, all: true });
});

// Gate V12 claim C at 1 deg: excluded.json holds what the block cells 0 and 1 of tile x17y13 add to 1 deg cell 170,130.
const removed = {
  schema: 1, dataVersion: 'fixture-1', unit: 'fire-cell-days', month0: '2023-01', months: 6,
  cells: [[169, 129, 1, {}], [170, 129, 2, {}], [169, 130, 2, {}],
    [170, 130, 4, { modis: [[0, 5], [1, 5], [2, 5], [4, 5], [5, 5]], viirs: [[2, 6], [4, 4], [5, 4]], noaa20: [[4, 3], [5, 2]] }]],
  world: { modis: [5, 5, 5, 0, 5, 5], viirs: [0, 0, 6, 0, 4, 4], noaa20: [0, 0, 0, 0, 3, 2] },
};

test('a 1 deg read with excluded.json gives the 0.1 deg excluded series, month by month', () => {
  const f = seriesForAoi(tile, { fine, coarse }, manifest, { res: 0.1, exclude: flagged });
  const c = seriesForAoi(tile, { fine, coarse }, manifest, { res: 1, exclude: flagged, removed });
  for (const sensor of ['modis', 'viirs', 'noaa20']) assert.deepEqual(c[sensor].values, f[sensor].values, sensor);
  assert.deepEqual(c.excluded, f.excluded);
  assert.deepEqual(c.excluded, { cells: 4, applied: true, all: false });
});

test('a 1 deg read cannot be excluded without the file, and null months stay null', () => {
  const none = seriesForAoi(tile, { fine, coarse }, manifest, { res: 1, exclude: flagged });
  assert.equal(none.excluded.applied, false);
  assert.deepEqual(none.viirs.values, [null, null, 15, 0, 10, 10]);
  const c = seriesForAoi(tile, { fine, coarse }, manifest, { res: 1, exclude: flagged, removed });
  assert.deepEqual(c.viirs.values.slice(0, 2), [null, null]);
  assert.equal(c.viirs.values[3], 0, 'zero stays zero');
  assert.deepEqual(seriesForAoi([0, 0, 1, 1], { fine, coarse }, manifest, { res: 1, exclude: flagged, removed }).excluded.cells, 0, 'no listed cell in the area');
});

test('the 1 deg subtraction follows a coarse mask, and the world level loses the world counts', () => {
  const inMask = seriesForAoi(tile, { fine, coarse }, manifest, { mask: { res: 1, rows: { 1300: [[1700, 1709]] } }, exclude: flagged, removed });
  assert.deepEqual(inMask.excluded.cells, 4);
  const outMask = seriesForAoi(tile, { fine, coarse }, manifest, { mask: { res: 1, rows: { 1310: [[1700, 1709]] } }, exclude: flagged, removed });
  assert.equal(outMask.excluded.cells, 0);
  const global = { modis: { start: '2023-01', values: [10, 10, 10, 1, 10, 10] }, viirs: { start: '2023-01', values: [null, null, 8, 1, 6, 6] }, noaa20: { start: '2023-01', values: [null, null, null, null, 4, 3] } };
  const lv = seriesForLevels(tile, { fine, coarse }, manifest, { global, exclude: flagged, removed }).find((l) => l.level === 'global');
  assert.deepEqual(lv.modis.values, [5, 5, 5, 1, 5, 5]);
  assert.deepEqual(lv.viirs.values, [null, null, 2, 1, 2, 2]);
  assert.deepEqual(lv.noaa20.values, [null, null, null, null, 1, 1]);
  const keep = seriesForLevels(tile, { fine, coarse }, manifest, { global }).find((l) => l.level === 'global');
  assert.deepEqual(keep.viirs.values, global.viirs.values, 'no exclusion, no change');
});
