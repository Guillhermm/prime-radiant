import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeOverview } from '../../pipeline/overview.js';
import { seriesForAoi } from '../../core/aggregate.js';
import { validateOverview, validateRegionMask } from '../../core/schema.js';
import { createMask } from '../../core/domain.js';
import { parseHash } from '../../web/src/state.js';
import { shapeMask } from '../../web/src/shapes.js';

const root = new URL('../../fixtures/', import.meta.url).pathname;
const split = JSON.parse(fs.readFileSync(path.join(root, 'regions', 'split.geojson'), 'utf8'));
const domain = JSON.parse(fs.readFileSync(path.join(root, 'domain.json'), 'utf8'));
const months = 12;

// Fine records of tile x17y13 (lon -10..0, lat 40..50): [row, col, month, viirs]; cols 0..49 are the west half.
const records = [[5, 3, 0, 4], [5, 3, 11, 6], [7, 49, 5, 2], [20, 50, 3, 9], [99, 99, 11, 1], [99, 99, 12, 50]];
const build = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-regions-'));
  const nulls = (n) => Array(n).fill(null);
  const kept = records.filter((r) => r[2] < months);
  const fine = { cell: kept.map((r) => r[0] * 100 + r[1]), month: kept.map((r) => r[2]), viirs: kept.map((r) => r[3]), noaa20: nulls(kept.length), modis: kept.map(() => 0) };
  const sums = new Map();
  for (const r of kept) {
    const k = `${Math.floor(r[0] / 10) * 10 + Math.floor(r[1] / 10)}:${r[2]}`;
    sums.set(k, (sums.get(k) ?? 0) + r[3]);
  }
  const coarse = { cell: [], month: [], viirs: [], noaa20: [], modis: [] };
  for (const [k, v] of sums) {
    const [c, m] = k.split(':').map(Number);
    coarse.cell.push(c); coarse.month.push(m); coarse.viirs.push(v); coarse.noaa20.push(null); coarse.modis.push(0);
  }
  const manifest = {
    schema: 1, dataVersion: 'reg-1', month0: '2024-01', last_month: '2024-12', granularity: 'month',
    coverage: { modis: ['2024-01', '2024-12'], viirs: ['2024-01', '2024-12'], noaa20: null }, partial_months: { modis: [], viirs: [], noaa20: [] },
    tiles: ['x17y13'],
  };
  const put = (rel, v) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), JSON.stringify(v)); };
  put('manifest.json', manifest); put('domain.json', domain); put('tiles/0.1/x17y13.json', fine); put('tiles/1/x17y13.json', coarse);
  return { dir, manifest, fine };
};

test('regions: ranked by the overview year, masks written, and the sum over the regions is the overview total', () => {
  const { dir } = build();
  const o = writeOverview(dir, null, null, split);
  assert.deepEqual(validateOverview(o), []);
  assert.deepEqual(o.regions.map((r) => [r.id, r.value, r.cells, r.res]), [['FX-W', 12, 5000, 0.1], ['FX-E', 10, 5000, 0.1]]);
  const km2 = (rows) => rows.reduce((a, j) => a + 50 * 11.132 ** 2 * Math.cos(((j + 0.5) / 10 - 90) * Math.PI / 180), 0);
  const rows = Array.from({ length: 100 }, (_, i) => 1300 + i);
  assert.deepEqual(o.regions.map((r) => r.area_km2), [Math.round(km2(rows)), Math.round(km2(rows))]);
  assert.equal(o.regions.reduce((a, r) => a + r.value, 0), o.cells.reduce((a, c) => a + c[2], 0));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'overview.json'), 'utf8')).regions, o.regions);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'regions')).sort(), ['FX-E.json', 'FX-W.json']);
});

test('invariant: a region value in overview.json equals the year sum of seriesForAoi on its mask file', () => {
  const { dir, manifest, fine } = build();
  const o = writeOverview(dir, null, null, split);
  for (const r of o.regions) {
    const mask = JSON.parse(fs.readFileSync(path.join(dir, 'regions', `${r.id}.json`), 'utf8'));
    assert.deepEqual(validateRegionMask(mask), []);
    const s = seriesForAoi(mask.bbox, { x17y13: fine }, manifest, { mask, domain });
    assert.equal(s.viirs.values.reduce((a, v) => a + v, 0), r.value, r.id);
    assert.equal(s.domain.inside, r.cells, r.id);
    assert.ok(createMask(mask).has(1700 + (r.id === 'FX-W' ? 3 : 60), 1305));
  }
});

test('a poly: link drawn on a region\'s outline gives the region\'s cells and totals through the same mask path', () => {
  const { dir, manifest, fine } = build();
  const o = writeOverview(dir, null, null, split);
  const west = o.regions.find((r) => r.id === 'FX-W');
  const regionFile = JSON.parse(fs.readFileSync(path.join(dir, 'regions', 'FX-W.json'), 'utf8'));
  const { state, errors } = parseHash('#aoi=poly:-10,40;-5,40;-5,50;-10,50&view=calendar');
  assert.deepEqual(errors, []);
  const mask = shapeMask(state.shape);
  assert.deepEqual([mask.rows, mask.bbox, mask.cells], [regionFile.rows, regionFile.bbox, west.cells]);
  const s = seriesForAoi(mask.bbox, { x17y13: fine }, manifest, { mask, domain });
  assert.equal(s.viirs.values.reduce((a, v) => a + v, 0), west.value);
  assert.equal(s.domain.inside, west.cells);
});

test('no admin-1 file, no regions and no regions folder', () => {
  const { dir } = build();
  const o = writeOverview(dir);
  assert.equal('regions' in o, false);
  assert.equal(fs.existsSync(path.join(dir, 'regions')), false);
});
