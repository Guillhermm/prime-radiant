import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExcluded, excludedInfo } from './excluded.js';
import { validateExcluded, validateManifest } from '../core/schema.js';

const manifest = { dataVersion: 'v1', month0: '2026-01', last_month: '2026-04' };
const flagged = { cells: [[1705, 1300, 9]] }; // block x1704..1706, y1299..1301: 1 deg cells 170,129 (3 cells) and 170,130 (6)
const mk = (cells) => ({ viirs: { x17y13: cells }, noaa20: { x17y13: { 5: new Map([[1, 4]]) } } });

test('block cells are summed per 1 deg cell, month and sensor; world holds the same totals', () => {
  const counts = mk({
    5: new Map([[0, 2], [1, 3]]), // x1705 y1300: in
    6: new Map([[0, 1]]), // x1706 y1300: in
    7: new Map([[0, 50]]), // x1707 y1300: outside the block
    [100 * 99 + 5]: new Map([[0, 7]]), // x1705 y1399: far away
  });
  const doc = buildExcluded(manifest, flagged, [['x17y13', counts]]);
  assert.deepEqual(doc.cells, [[170, 129, 3, {}], [170, 130, 6, { viirs: [[0, 3], [1, 3]], noaa20: [[1, 4]] }]]);
  assert.deepEqual(doc.world, { modis: [0, 0, 0, 0], viirs: [3, 3, 0, 0], noaa20: [0, 4, 0, 0] });
  assert.equal(doc.months, 4);
  assert.deepEqual(validateExcluded(doc, { manifest }), []);
});

test('a block across 1 deg and 10 deg cell edges and the antimeridian is split by 1 deg cell', () => {
  const doc = buildExcluded(manifest, { cells: [[0, 899, 1]] }, []);
  assert.deepEqual(doc.cells.map((c) => [c[0], c[1], c[2]]), [[0, 89, 4], [359, 89, 2], [0, 90, 2], [359, 90, 1]]);
  assert.equal(doc.cells.reduce((a, c) => a + c[2], 0), 9);
});

test('no flagged cell, no entries; the manifest names the file', () => {
  const doc = buildExcluded(manifest, { cells: [] }, [['x17y13', mk({ 5: new Map([[0, 1]]) })]]);
  assert.deepEqual(doc.cells, []);
  assert.deepEqual(doc.world.viirs, [0, 0, 0, 0]);
  assert.deepEqual(excludedInfo(), { file: 'excluded.json' });
});

test('validators reject a bad document, a wrong span and a bad manifest entry', () => {
  const ok = buildExcluded(manifest, flagged, []);
  const codes = (o, ctx) => validateExcluded(o, ctx).map((e) => e.code);
  assert.deepEqual(codes(ok, { manifest }), []);
  assert.ok(codes({ ...ok, dataVersion: 'v2' }, { manifest }).includes('VERSION_MISMATCH'));
  assert.ok(codes({ ...ok, months: 5 }, { manifest }).length > 0);
  assert.ok(codes({ ...ok, cells: [[360, 0, 1, {}]] }).includes('BAD_CELL'));
  assert.ok(codes({ ...ok, cells: [[1, 1, 1, { viirs: [[9, 1]] }]] }).includes('BAD_CELL'), 'month beyond the span');
  assert.ok(codes({ ...ok, cells: [[1, 1, 1, {}], [1, 1, 2, {}]] }).includes('DUPLICATE_CELL'));
  assert.ok(codes({ ...ok, world: { modis: [1] } }).includes('BAD_FIELD'));
  assert.deepEqual(codes(null), ['NOT_OBJECT']);
  const m = { schema: 1, dataVersion: 'x' };
  assert.ok(validateManifest({ ...m, excluded: { file: 'a.json' } }).some((e) => e.code === 'BAD_EXCLUDED'));
});
