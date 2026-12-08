import { test } from 'node:test';
import assert from 'node:assert/strict';
import { binPaths } from './heat-map.js';

test('binPaths draws one path per bin, each square the inset rounded rect of a rect square', () => {
  const squares = [{ w: 0, s: 0, bin: 'a' }, { w: 1, s: 0, bin: 'b' }, { w: 2, s: 0, bin: 'a' }];
  const paths = binPaths(squares, (q) => q.w * 10, () => 0);
  assert.deepEqual([...paths.keys()], ['a', 'b']);
  assert.equal(paths.get('a').match(/M/g).length, 2);
  assert.equal(paths.get('b'), 'M12.3 0.5h5.4a1.8 1.8 0 0 1 1.8 1.8v5.4a1.8 1.8 0 0 1-1.8 1.8h-5.4a1.8 1.8 0 0 1-1.8-1.8v-5.4a1.8 1.8 0 0 1 1.8-1.8z');
  // Closed: the moves and lines add back to the start, a 9 by 9 square.
  const sides = paths.get('b').match(/[hv]-?[\d.]+/g).map((x) => Number(x.slice(1)));
  assert.equal(sides.reduce((a, b) => a + Math.abs(b), 0), 4 * 5.4);
  assert.equal(binPaths([], () => 0, () => 0).size, 0);
});
