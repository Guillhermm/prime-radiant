import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionMasks } from './regions.js';
import { createMask } from './domain.js';
import { validateRegionMask } from './schema.js';
import { MAX_FINE_CELLS, cellCount } from './aggregate.js';

const split = JSON.parse(readFileSync(new URL('../fixtures/regions/split.geojson', import.meta.url), 'utf8'));
const count = (m) => Object.values(m.rows).reduce((a, runs) => a + runs.reduce((b, [x, y]) => b + y - x + 1, 0), 0);
const feature = (id, ring, props = {}) => ({ type: 'Feature', properties: { name: id, country: 'T', iso_3166_2: id, ...props }, geometry: { type: 'Polygon', coordinates: [ring] } });
const box = (w, s, e, n) => [[w, s], [e, s], [e, n], [w, n], [w, s]];
const fc = (...features) => ({ type: 'FeatureCollection', features });

test('two regions that split a box own 5,000 cells each and together exactly the box', () => {
  const [w, e] = regionMasks(split);
  assert.deepEqual([w.id, w.res, w.bbox, count(w)], ['FX-W', 0.1, [-10, 40, -5, 50], 5000]);
  assert.deepEqual([e.id, e.res, e.bbox, count(e)], ['FX-E', 0.1, [-5, 40, 0, 50], 5000]);
  for (const j of Object.keys(w.rows)) assert.deepEqual([w.rows[j], e.rows[j]], [[[1700, 1749]], [[1750, 1799]]]);
  assert.equal(count(w) + count(e), cellCount([-10, 40, 0, 50]));
  for (const m of [w, e]) assert.deepEqual(validateRegionMask(m), []);
});

test('a cell inside two overlapping regions belongs to the first one only', () => {
  const [a, b] = regionMasks(fc(feature('FX-A', box(10, 20, 10.5, 20.3)), feature('FX-B', box(10.3, 20, 10.8, 20.3))));
  assert.equal(count(a), 15);
  assert.equal(count(b), 9);
  const [x0, x1] = [a.rows[1100][0], b.rows[1100][0]];
  assert.ok(x0[1] < x1[0]);
});

test('features without an ISO 3166-2 id are skipped, and a region with no cell center is left out', () => {
  const masks = regionMasks(fc(feature('FX-A', box(10, 20, 10.5, 20.3)), feature('nope', box(11, 20, 11.5, 20.3)), feature('FX-T', box(12.01, 20.01, 12.04, 20.04))));
  assert.deepEqual(masks.map((m) => m.id), ['FX-A']);
});

test('a region bigger than MAX_FINE_CELLS is still a 0.1 deg mask', () => {
  assert.ok(cellCount([20.5, 0, 35.5, 15]) > MAX_FINE_CELLS);
  const [big] = regionMasks(fc(feature('FX-L', box(20.5, 0, 35.5, 15))));
  assert.deepEqual([big.res, big.bbox, count(big)], [0.1, [20.5, 0, 35.5, 15], 150 * 150]);
  assert.deepEqual(validateRegionMask(big), []);
  const m = createMask(big);
  assert.equal(m.has(2005, 900), true);
  assert.equal(m.has(2004, 900), false);
});

test('cells in no polygon belong to no region, and none is counted twice', () => {
  const masks = regionMasks(fc(feature('FX-A', box(10, 20, 10.5, 20.3)), feature('FX-B', box(10.6, 20, 11, 20.3))));
  assert.equal(count(masks[0]) + count(masks[1]), 15 + 12);
  assert.equal(createMask(masks[0]).has(1105 + 0, 1100) || createMask(masks[1]).has(1105, 1100), false);
});

test('features that share an ISO id form one region, named by their distinct names, so ids stay unique', () => {
  const masks = regionMasks(fc(
    feature('FX-A', box(10, 20, 10.5, 20.3), { name: 'North' }),
    feature('FX-B', box(12, 20, 12.5, 20.3)),
    feature('FX-A', box(11, 20, 11.5, 20.3), { name: 'South' }),
    feature('FX-C', box(13, 20, 13.2, 20.3), { name: 'One' }),
    feature('FX-C', box(13.5, 20, 13.7, 20.3), { name: 'One' }),
    ...['a', 'b', 'c', 'd'].map((n, i) => feature('FX-D', box(14 + i, 20, 14.2 + i, 20.3), { name: n })),
  ));
  assert.deepEqual(masks.map((m) => [m.id, m.name]), [['FX-A', 'North / South'], ['FX-B', 'FX-B'], ['FX-C', 'One'], ['FX-D', 'a, b and 2 more']]);
  const [a] = masks;
  assert.deepEqual([a.bbox, count(a)], [[10, 20, 11.5, 20.3], 30]);
  for (const m of masks) assert.deepEqual(validateRegionMask(m), []);
});
