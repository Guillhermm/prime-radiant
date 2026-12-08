import test from 'node:test';
import assert from 'node:assert/strict';
import { createDedupe } from './dedupe.js';
import { createMaskedTally } from './masked.js';
import { validateMasked } from '../core/schema.js';

const rec = (lat, lon, utcDay, satellite = 'SNPP') => ({ sensor: 'viirs', satellite, lat, lon, utcDay, hasType: true });

test('a masked cell-day counts once and only when no record kept it', () => {
  const dedupe = createDedupe();
  const t = createMaskedTally(dedupe);
  t.add(rec(41.23, -5.51, '2023-05-01'));
  t.add(rec(41.24, -5.52, '2023-05-01')); // same 0.1 cell and day
  t.add(rec(41.23, -5.51, '2023-04-01'));
  dedupe.add('viirs', 'x17y13', 12 * 100 + 44, '2023-04-01'); // kept by an unmasked record (cell row 12, col 44)
  t.closeYear(2023);
  const m = t.result('v1');
  assert.deepEqual(m.fine.cells, [[1744, 1312, 1]]);
  assert.deepEqual(m.coarse.cells, [[174, 131, 1]]);
  assert.deepEqual(validateMasked(m), []);
});

test('other sensors, 2026 and pre-window records are ignored', () => {
  const t = createMaskedTally(createDedupe());
  t.add(rec(10, 10, '2023-05-01', 'NOAA20'));
  t.add({ ...rec(10, 10, '2023-05-01'), sensor: 'modis', satellite: 'Aqua' });
  t.add(rec(10, 10, '2026-01-01'));
  t.add(rec(10, 10, '2011-12-31'));
  t.closeYear(2023);
  t.closeYear(2026);
  assert.equal(t.total(), 0);
  assert.deepEqual(t.result('v1').fine.cells, []);
});

test('validateMasked rejects bad cells and a coarse level that does not sum the fine one', () => {
  const ok = { schema: 1, dataVersion: 'v1', sensor: 'viirs', unit: 'fire-cell-days', from: '2012-01', to: '2025-12',
    fine: { res: 0.1, cells: [[1, 2, 3]] }, coarse: { res: 1, cells: [[0, 0, 3]] } };
  assert.deepEqual(validateMasked(ok), []);
  const codes = (o) => validateMasked(o).map((e) => e.code);
  assert.deepEqual(codes({ ...ok, coarse: { res: 1, cells: [[0, 0, 4]] } }), ['LEVEL_MISMATCH']);
  assert.ok(codes({ ...ok, fine: { res: 0.1, cells: [[3600, 0, 3]] } }).includes('BAD_CELL'));
  assert.ok(codes({ ...ok, fine: { res: 0.1, cells: [[1, 2, 1], [1, 2, 2]] } }).includes('DUPLICATE_CELL'));
  assert.ok(codes({ ...ok, to: '2011-01' }).includes('BAD_FIELD'));
  assert.deepEqual(codes(null), ['NOT_OBJECT']);
});
