import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate, validateAll, latestCompleteMonth } from './mock-data.mjs';
import { seriesForAoi } from '../core/index.js';
import { addMonths } from '../core/months.js';

const monthOfIndex = (start, i) => addMonths(start, i);

const opts = { last: '2019-12', now: new Date('2026-11-14T10:00:00Z') };
const data = generate(opts);
const month = (mo) => 2000 * 12 + 10 + mo; // index from 2000-11 to months since year 0
const yearOf = (mo) => Math.floor(month(mo) / 12);

test('latest complete month is the month before today', () => {
  assert.equal(latestCompleteMonth(new Date('2026-11-14T00:00:00Z')), '2026-10');
  assert.equal(latestCompleteMonth(new Date('2027-01-02T00:00:00Z')), '2026-12');
});

test('manifest, fine and coarse tiles pass core/schema.js', () => {
  assert.deepEqual(validateAll(data), []);
  assert.ok(data.manifest.tiles.length > 5);
  assert.deepEqual(Object.keys(data.coarse).sort(), Object.keys(data.tiles).sort());
  assert.equal(data.global.dataVersion, data.manifest.dataVersion, 'global.json ships with the synthetic build too');
});

test('overview: the newest full VIIRS year, and each hotspot is one of its cells with the same value', () => {
  const o = data.overview;
  assert.equal(o.sensor, 'viirs');
  assert.equal(o.year, 2019);
  assert.equal(o.region, null, 'a worldwide build names no region');
  assert.ok(o.hotspots.length > 0 && o.cells.length > 0);
  for (const h of o.hotspots) assert.ok(o.cells.some((c) => c[0] === h.bbox[0] && c[1] === h.bbox[1] && c[2] === h.value));
});
test('places: the synthetic build ships the whole gazetteer, no clip', () => {
  const names = data.places.entries.map((e) => e.name);
  assert.ok(names.includes('Pantanal') && names.includes('Mato Grosso') && names.includes('Sahel') && names.includes('Bolivia'));
});
test('manifest has the pipeline shape: noaa20 coverage, partial months, no domain, satellite names', () => {
  const m = data.manifest;
  assert.deepEqual(m.coverage, { modis: ['2000-11', '2019-12'], viirs: ['2012-01', '2019-12'], noaa20: ['2018-04', '2019-12'] });
  assert.deepEqual(m.partial_months, { modis: [], viirs: ['2012-01'], noaa20: [] });
  assert.equal(m.domain, undefined);
  assert.deepEqual(m.satellites.viirs, ['S-NPP']);
  assert.ok(m.tiles.every((id) => /^x\d+y\d+$/.test(id)));
});

test('S-NPP ends at 2026-10 while MODIS and NOAA-20 go on; a sensor with no month yet has null coverage', () => {
  const late = generate({ ...opts, last: '2026-12' }).manifest.coverage;
  assert.deepEqual(late.viirs, ['2012-01', '2026-10']);
  assert.deepEqual(late.noaa20, ['2018-04', '2026-12']);
  const early = generate({ ...opts, last: '2005-12' }).manifest;
  assert.equal(early.coverage.viirs, null);
  assert.equal(early.coverage.noaa20, null);
  assert.deepEqual(early.partial_months.viirs, []);
});

test('marked synthetic through dataVersion and citation', () => {
  assert.equal(data.manifest.dataVersion, 'synthetic-20261114');
  assert.match(data.manifest.citation, /SYNTHETIC/);
});

test('same seed gives the same output, another seed does not', () => {
  assert.deepEqual(generate(opts), data);
  assert.notDeepEqual(generate({ ...opts, seed: 1 }).tiles, data.tiles);
});

test('fire on several continents: Brazil, Africa, Australia, Asia and North America all have detections, the open ocean none', () => {
  const tiles = { fine: data.tiles, coarse: data.coarse };
  const total = (bbox) => seriesForAoi(bbox, tiles, data.manifest, {}).viirs.values.reduce((a, v) => a + (v ?? 0), 0);
  for (const [name, bbox] of [['Brazil', [-58, -20, -55, -15]], ['Angola and Congo', [17, -13, 22, -8]], ['Sahel', [3, 10, 8, 14]], ['Australia', [133, -17, 137, -13]],
    ['Siberia', [92, 59, 98, 64]], ['Canada', [-108, 55, -102, 59]], ['India', [76, 19, 80, 23]]]) assert.ok(total(bbox) > 0, name);
  assert.equal(total([-30, -20, -28, -18]), 0, 'Atlantic');
  assert.equal(total([-150, -10, -140, 0]), 0, 'Pacific');
});

test('VIIRS a few times MODIS, NOAA-20 close to VIIRS, MODIS never above the days of a month', () => {
  const sum = { modis: 0, viirs: 0, noaa20: 0, overlapModis: 0, overlapViirs: 0 };
  for (const t of Object.values(data.tiles)) {
    t.month.forEach((mo, i) => {
      assert.ok(t.modis[i] <= 31);
      if (t.viirs[i] !== null) { sum.overlapModis += t.modis[i]; sum.overlapViirs += t.viirs[i]; }
      if (t.noaa20[i] !== null) { sum.noaa20 += t.noaa20[i]; sum.viirs += t.viirs[i]; }
    });
  }
  const r = sum.overlapViirs / sum.overlapModis;
  assert.ok(r > 1.8 && r < 4.5, `R ${r}`);
  const k = sum.viirs / sum.noaa20;
  assert.ok(k > 0.85 && k < 1.15, `K ${k}`);
});

test('Brazil south of the equator peaks in Aug-Oct, the Sahel in winter, and extreme years stand out', () => {
  const byMonth = Array(12).fill(0);
  const years = {};
  for (const id of ['x12y7', 'x12y8', 'x13y7']) {
    const t = data.tiles[id];
    t.month.forEach((mo, i) => {
      assert.ok(t.modis[i] > 0 || t.viirs[i] > 0 || t.noaa20[i] > 0, 'rows are sparse');
      byMonth[month(mo) % 12] += t.modis[i];
      years[yearOf(mo)] = (years[yearOf(mo)] ?? 0) + t.modis[i];
    });
  }
  assert.ok([8, 9, 10].includes(byMonth.indexOf(Math.max(...byMonth)) + 1));
  const sahel = seriesForAoi([3, 10, 8, 14], { fine: data.tiles, coarse: data.coarse }, data.manifest, {}).modis;
  const winter = sahel.values.reduce((a, v, i) => a + (['11', '12', '01', '02'].includes(String(monthOfIndex(sahel.start, i)).slice(5)) ? v ?? 0 : 0), 0);
  assert.ok(winter > 0.5 * sahel.values.reduce((a, v) => a + (v ?? 0), 0), 'the Sahel burns Nov-Feb');
  assert.ok(years[2010] > 1.5 * years[2009], `2010 ${years[2010]} vs 2009 ${years[2009]}`);
});

test('regions carry their in-domain area in km2 from the pipeline (gate V6)', () => {
  assert.ok(data.overview.regions.length > 0);
  for (const r of data.overview.regions) assert.ok(r.res === 0.1 && r.area_km2 > 0 && r.area_km2 < r.cells * 124, r.id);
});
