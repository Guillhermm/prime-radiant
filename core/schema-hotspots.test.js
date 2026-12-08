import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HOTSPOT_FIELDS, validateHotspots, validateManifest } from './schema.js';

const gold = (p) => JSON.parse(readFileSync(new URL(`../fixtures/golden/${p}`, import.meta.url), 'utf8'));
const codes = (errs) => errs.map((e) => e.code);
const row = () => [40.05, -9.95, '2023-05-01', '0212', 'viirs', 'SNPP', 'n', 3.1, 'D', 0, 'SP'];
const file = (rows = [row()]) => ({ schema: 1, month: '2023-05', fields: HOTSPOT_FIELDS, rows });

test('the golden manifest and hotspot tile are valid', () => {
  const manifest = gold('manifest.json');
  assert.deepEqual(validateManifest(manifest), []);
  assert.deepEqual(validateHotspots(gold('hotspots/x17y13.json'), { tile: 'x17y13', manifest }), []);
});

test('manifest.hotspots: month, tile ids, fields and count are checked', () => {
  const bad = (o) => codes(validateManifest({ ...gold('manifest.json'), hotspots: { ...gold('manifest.json').hotspots, ...o } }));
  assert.ok(bad({ month: '2023-13' }).includes('BAD_HOTSPOTS'));
  assert.ok(bad({ tiles: ['x99999y1'] }).includes('BAD_HOTSPOTS'));
  assert.ok(bad({ tiles: ['x17y13', 'x17y13'] }).includes('BAD_HOTSPOTS'));
  assert.ok(bad({ fields: ['latitude'] }).includes('BAD_HOTSPOTS'));
  assert.ok(bad({ count: -1 }).includes('BAD_HOTSPOTS'));
});

test('validateHotspots: nulls are allowed where a source has none, bad values are named', () => {
  assert.deepEqual(validateHotspots(file([[40.05, -9.95, '2023-05-01', '0212', 'modis', 'Aqua', null, null, null, null, 'NRT']])), []);
  const bad = (i, v) => codes(validateHotspots(file([row().map((x, k) => (k === i ? v : x))])));
  assert.ok(bad(0, 91).includes('BAD_LAT'));
  assert.ok(bad(2, '2023-06-01').includes('BAD_DATE'));
  assert.ok(bad(3, '2460').includes('BAD_TIME'));
  assert.ok(bad(4, 'goes').includes('BAD_SENSOR'));
  assert.ok(bad(5, 'NOAA21').includes('BAD_SATELLITE'));
  assert.ok(bad(7, -1).includes('BAD_FRP'));
  assert.ok(bad(8, 'X').includes('BAD_DAYNIGHT'));
  assert.ok(bad(9, 1.5).includes('BAD_TYPE'));
  assert.ok(bad(10, 'archive').includes('BAD_PRODUCT'));
});

test('validateHotspots: shape, tile bounds and month mismatch', () => {
  assert.deepEqual(codes(validateHotspots(null)), ['NOT_OBJECT']);
  assert.ok(codes(validateHotspots({ ...file(), fields: ['latitude'] })).includes('BAD_FIELDS'));
  assert.ok(codes(validateHotspots(file([[1, 2]]))).includes('BAD_ROW'));
  assert.ok(codes(validateHotspots(file(), { tile: 'x0y0' })).includes('OUTSIDE_TILE'));
  assert.ok(codes(validateHotspots(file(), { manifest: { hotspots: { month: '2023-04' } } })).includes('MONTH_MISMATCH'));
});
