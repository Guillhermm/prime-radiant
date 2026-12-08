import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPersistent, persistentInfo } from './persistent.js';
import { validatePersistent } from '../core/schema.js';
import { PERSISTENT_RULE } from '../core/persistent.js';

// window 2026-01 .. 2026-12 with month0 2026-01: month index = month - 1
const acq = (sat, n) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`2026-${String(i + 1).padStart(2, '0')}`, n]));
const manifest = { month0: '2026-01', last_month: '2026-12', dataVersion: 'v1', acquisition_days: { SNPP: acq('SNPP', 30), NOAA20: acq('NOAA20', 30) } };
const months = (n) => new Map(Array.from({ length: 12 }, (_, i) => [i, n]));

test('only cells with both sensors at 25% or more in 10+ months are written, sorted, with the S-NPP series sum', () => {
  const counts = {
    viirs: { x17y13: { 5: months(30), 6: months(30), 7: months(1) } },
    noaa20: { x17y13: { 5: months(30), 6: new Map([[0, 30]]), 7: months(30) } },
  };
  const doc = buildPersistent(manifest, [['x17y13', counts]]);
  assert.deepEqual(doc.cells, [[1705, 1300, 360]]);
  assert.deepEqual(doc.series, Array(12).fill('viirs'));
  assert.equal(doc.from, '2026-01');
  assert.deepEqual(validatePersistent(doc), []);
  assert.deepEqual(persistentInfo(manifest), { file: 'persistent.json', from: '2026-01', to: '2026-12', rule: PERSISTENT_RULE });
});

test('months outside the window are ignored', () => {
  const m = { ...manifest, month0: '2025-01', last_month: '2026-12', acquisition_days: manifest.acquisition_days };
  const counts = { viirs: { x0y0: { 0: new Map(Array.from({ length: 12 }, (_, i) => [i, 30])) } }, noaa20: { x0y0: { 0: new Map(Array.from({ length: 12 }, (_, i) => [i, 30])) } } };
  assert.deepEqual(buildPersistent(m, [['x0y0', counts]]).cells, []); // months 0-11 are 2025, before the window
});

test('validators reject a bad document and a bad manifest block', () => {
  const ok = { schema: 1, dataVersion: 'v1', unit: 'fire-cell-days', from: '2026-01', to: '2026-12', rule: 'r', series: Array(12).fill('viirs'), cells: [[1, 2, 3]] };
  const codes = (o) => validatePersistent(o).map((e) => e.code);
  assert.deepEqual(codes(ok), []);
  assert.ok(codes({ ...ok, to: '2026-11' }).includes('BAD_FIELD'));
  assert.ok(codes({ ...ok, series: ['viirs'] }).includes('BAD_FIELD'));
  assert.ok(codes({ ...ok, cells: [[3600, 0, 1]] }).includes('BAD_CELL'));
  assert.ok(codes({ ...ok, cells: [[1, 2, 1], [1, 2, 2]] }).includes('DUPLICATE_CELL'));
  assert.deepEqual(codes(null), ['NOT_OBJECT']);
});

test('validateManifest checks the persistent block', async () => {
  const { validateManifest } = await import('../core/schema.js');
  const fs = await import('node:fs');
  const m = JSON.parse(fs.readFileSync(new URL('../fixtures/golden/manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateManifest(m), []);
  assert.deepEqual(validateManifest({ ...m, persistent: { ...m.persistent, file: 'x.json' } }).map((e) => e.code), ['BAD_PERSISTENT']);
  assert.deepEqual(validateManifest({ ...m, persistent: { ...m.persistent, from: '2024-01', to: '2023-01' } }).map((e) => e.code), ['BAD_PERSISTENT']);
});
