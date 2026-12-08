import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BINS, EDGES, NODATA, binClass, density } from './bins.js';
import { cellAreaKm2 } from '../../core/grid.js';

const KM2 = 128000; // density = count / 128, so the old per-cell edges 4, 16, ... land on the new ones

test('seven classes with the documented labels', () => {
  assert.deepEqual(BINS.map((b) => b.label), ['0', 'Under 0.03', '0.03–0.13', '0.13–0.5', '0.5–2', '2–8', '8+']);
  assert.deepEqual(EDGES, [0.03125, 0.125, 0.5, 2, 8]);
});

test('class edges at 4^k / 128 per 1,000 km2, lower edge inclusive', () => {
  const at = (n) => binClass(n, KM2);
  assert.deepEqual([1, 3, 4, 15, 16, 63, 64, 255, 256, 1023, 1024, 50000].map(at), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]);
  assert.equal(density(4, KM2), 1 / 32);
});

test('zero is its own class, null is no data, never the same', () => {
  assert.equal(binClass(0, KM2), 0);
  assert.equal(binClass(null, KM2), NODATA);
  assert.notEqual(binClass(0, KM2), binClass(null, KM2));
});

test('a positive density below the first edge is class 1, not 0', () => {
  assert.equal(binClass(1, 100000), 1);
  assert.equal(density(1, 100000), 0.01);
});

test('the same count bins lower in a larger area', () => {
  assert.equal(binClass(1100, 1000), 6);
  assert.equal(binClass(1100, 10000000), 2);
});

test('an equatorial area keeps its old class; the same cells near 62N land one class warmer', () => {
  const cells = 1000;
  const old = (n) => 1 + [4, 16, 64, 256, 1024].filter((e) => (n / cells) * 1000 >= e).length;
  const equator = cells * cellAreaKm2(900);
  const yakutia = cells * cellAreaKm2(1514); // 61.45N, cos = 0.478
  for (const n of [5, 20, 100, 300, 2000]) assert.equal(binClass(n, equator), old(n), `equator ${n}`);
  assert.equal(old(40), 3);
  assert.equal(binClass(40, yakutia), 4);
});

test('a positive count with no area throws; density is null', () => {
  assert.throws(() => binClass(5, 0), RangeError);
  assert.equal(density(5, 0), null);
  assert.equal(density(null, 10), null);
});
