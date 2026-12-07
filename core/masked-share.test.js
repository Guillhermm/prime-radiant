import test from 'node:test';
import assert from 'node:assert/strict';
import { maskedShare, maskedShareWarns, maskedInBbox, MASKED_SHARE_WARN, MASKED_MIN_COUNT } from './masked-share.js';

test('share is masked over masked plus kept', () => {
  assert.equal(maskedShare(25, 75), 0.25);
  assert.equal(maskedShare(0, 40), 0);
  assert.equal(maskedShare(10, 0), 1);
});

test('null or an empty area is unknown, never 0', () => {
  assert.equal(maskedShare(null, 5), null);
  assert.equal(maskedShare(5, null), null);
  assert.equal(maskedShare(0, 0), null);
});

test('bad counts throw', () => {
  assert.throws(() => maskedShare(-1, 5), RangeError);
  assert.throws(() => maskedShare(NaN, 5), RangeError);
});

test('warning needs 5% and 10 removed; unknown never warns', () => {
  assert.equal(MASKED_SHARE_WARN, 0.05);
  assert.equal(MASKED_MIN_COUNT, 10);
  assert.equal(maskedShareWarns(5, 95), false); // 5% but under 10
  assert.equal(maskedShareWarns(10, 190), true); // exactly 5% and exactly 10
  assert.equal(maskedShareWarns(10, 191), false); // just under 5%
  assert.equal(maskedShareWarns(100, 9900), false); // 1%, a fire region
  assert.equal(maskedShareWarns(560, 440), true);
  assert.equal(maskedShareWarns(null, 5), false);
  assert.equal(maskedShareWarns(0, 0), false);
});

test('maskedInBbox sums by cell center, fine and coarse', () => {
  const m = { fine: { res: 0.1, cells: [[1000, 900, 4], [1010, 900, 6]] }, coarse: { res: 1, cells: [[100, 90, 10]] } };
  // fine cell (1000,900) has its center at lon -79.95, lat 0.05
  assert.equal(maskedInBbox(m, [-80, 0, -79.9, 0.1]), 4);
  assert.equal(maskedInBbox(m, [-80, 0, -78, 1]), 10);
  assert.equal(maskedInBbox(m, [10, 10, 11, 11]), 0);
  assert.equal(maskedInBbox(m, [-80, 0, -79, 1], { coarse: true }), 10);
});
