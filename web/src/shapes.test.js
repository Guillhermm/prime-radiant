import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regionMasks } from '../../core/regions.js';
import { validateRegionMask } from '../../core/schema.js';
import {
  haversineKm, roundShape, segmentsMeet, pathCrosses, wouldCross, selfIntersects, simplifyRing, shapeBbox, shapeMask,
  shapeParam, parseShapeParam, shapeChipText, shapeChipLabel, shapeError, shapeSetText, sameShape, SHAPE_ERRORS, POLY_MAX,
} from './shapes.js';

const triangle = { kind: 'poly', ring: [[0, 0], [0.42, 0], [0, 0.42]] };

test('a triangle holds the cells whose center is inside it, counted by hand', () => {
  // Centers at 0.05 + 0.1k; inside while x + y < 0.42: 4, 3, 2 and 1 cells in the four bottom rows.
  const m = shapeMask(triangle);
  assert.deepEqual(m.rows, { 900: [[1800, 1803]], 901: [[1800, 1802]], 902: [[1800, 1801]], 903: [[1800, 1800]] });
  assert.equal(m.cells, 10);
  assert.deepEqual(m.bbox, [0, 0, 0.4, 0.4]);
  assert.equal(m.res, 0.1);
});

test('a circle of 12 km on a cell center holds it and its four side neighbors, not the corners', () => {
  // 0.1 deg is about 11.1 km north and east at the equator; the diagonal is about 15.7 km.
  const m = shapeMask({ kind: 'circle', lon: 0.05, lat: 0.05, km: 12 });
  assert.deepEqual(m.rows, { 899: [[1800, 1800]], 900: [[1799, 1801]], 901: [[1800, 1800]] });
  assert.equal(m.cells, 5);
  assert.deepEqual(m.bbox, [-0.1, -0.1, 0.2, 0.2]);
});

test('a polygon mask equals the region mask core builds for the same polygon', () => {
  const ring = [[-50.03, -10.11], [-46.2, -11.94], [-44.51, -8.3], [-47.77, -6.02], [-49.6, -7.5]];
  const [region] = regionMasks({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'T', country: 'T', iso_3166_2: 'TS-T' }, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } }] });
  const m = shapeMask({ kind: 'poly', ring });
  assert.deepEqual(m.rows, region.rows);
  assert.deepEqual(m.bbox, region.bbox);
  assert.deepEqual(validateRegionMask({ ...region, rows: m.rows, bbox: m.bbox }), []);
});

test('a shape with no cell center inside has no mask', () => {
  assert.equal(shapeMask({ kind: 'poly', ring: [[0.01, 0.01], [0.04, 0.01], [0.01, 0.04]] }), null);
  assert.equal(shapeError({ kind: 'circle', lon: 0, lat: 0, km: 1 }), 'tooSmall');
});

test('haversine: one degree of latitude is about 111.2 km', () => {
  assert.ok(Math.abs(haversineKm([0, 0], [0, 1]) - 111.195) < 0.01);
});

test('rounding: 2 decimals, whole km, repeated and closing vertices dropped', () => {
  assert.deepEqual(roundShape({ kind: 'circle', lon: -46.1234, lat: -8.3961, km: 49.6 }), { kind: 'circle', lon: -46.12, lat: -8.4, km: 50 });
  assert.deepEqual(roundShape({ kind: 'poly', ring: [[1.001, 2.004], [1.004, 2.001], [3, 2], [3, 4], [1, 2]] }).ring, [[1, 2], [3, 2], [3, 4]]);
});

test('rounding happens before the mask: a link and the drawing give the same cells', () => {
  const drawn = roundShape({ kind: 'poly', ring: [[-45.1234, -8.0071], [-44.0049, -8.0071], [-44.5, -7.1]] });
  const { shape } = parseShapeParam(shapeParam(drawn));
  assert.deepEqual(shapeMask(shape).rows, shapeMask(drawn).rows);
});

test('self-intersection: bow tie yes, convex no, shared vertex no, fold back yes', () => {
  assert.equal(selfIntersects([[0, 0], [1, 1], [1, 0], [0, 1]]), true);
  assert.equal(selfIntersects([[0, 0], [1, 0], [1, 1], [0, 1]]), false);
  assert.equal(selfIntersects([[0, 0], [2, 0], [1, 1]]), false);
  assert.equal(selfIntersects([[0, 0], [2, 0], [1, 0], [1, 1]]), true);
  assert.equal(segmentsMeet([0, 0], [1, 0], [1, 0], [1, 1]), true, 'touching ends meet');
  assert.equal(segmentsMeet([0, 0], [1, 0], [2, 0], [3, 0]), false, 'collinear, apart');
});

test('wouldCross refuses the click that makes an edge cross, accepts the others', () => {
  const pts = [[0, 0], [2, 0], [2, 2]];
  assert.equal(wouldCross(pts, [1, -1]), true);
  assert.equal(wouldCross(pts, [0, 2]), false);
  assert.equal(wouldCross([[0, 0], [2, 0]], [1, 0]), true, 'folding back along the last edge');
  assert.equal(pathCrosses([[0, 0], [2, 0], [2, 2], [1, -1]]), true);
});

test('Douglas-Peucker keeps a freehand ring at 100 vertices or fewer', () => {
  const ring = Array.from({ length: 2000 }, (_, i) => {
    const a = (i / 2000) * 2 * Math.PI;
    const r = 5 + 0.3 * Math.sin(a * 40);
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  const out = simplifyRing(ring);
  assert.ok(out.length <= POLY_MAX && out.length >= 3, `${out.length} vertices`);
  assert.deepEqual(simplifyRing([[0, 0], [1, 0], [0, 1]]), [[0, 0], [1, 0], [0, 1]]);
});

test('circle bbox reaches out by the radius; a circle over a pole spans every longitude', () => {
  const [w, s, e, n] = shapeBbox({ kind: 'circle', lon: 0, lat: 0, km: 111.195 });
  assert.deepEqual([w, s, e, n], [-1, -1, 1, 1]);
  assert.deepEqual(shapeBbox({ kind: 'circle', lon: 10, lat: 89.5, km: 100 }).filter((_, i) => i % 2 === 0), [-180, 180]);
});

test('link values: round trip, and every malformed value has a reason', () => {
  assert.equal(shapeParam({ kind: 'circle', lon: -46.12, lat: -8.4, km: 50 }), 'circle:-46.12,-8.40,50');
  assert.deepEqual(parseShapeParam('circle:-46.12,-8.40,50').shape, { kind: 'circle', lon: -46.12, lat: -8.4, km: 50 });
  assert.deepEqual(parseShapeParam(`poly:${'0,0;0.42,0;0,0.42'}`).shape, triangle);
  const bad = {
    'circle:1,2': /circle:lon,lat,km/, 'circle:a,2,3': /circle:lon,lat,km/, 'circle:200,0,50': /out of range/,
    'circle:0,0,0': /Radius/, 'circle:0,0,1001': /Radius/, 'circle:0.01,0.01,1': /Too small/,
    'poly:0,0;1,1': /3 to 100/, 'poly:0,0;1;2,2': /poly:/, 'poly:0,0;1,1;1,0;0,1': /crosses itself/, 'poly:0,95;1,0;0,1': /out of range/,
    [`poly:${Array.from({ length: 101 }, (_, i) => `${Math.cos(i / 16).toFixed(2)},${Math.sin(i / 16).toFixed(2)}`).join(';')}`]: /3 to 100/,
  };
  for (const [v, re] of Object.entries(bad)) assert.match(parseShapeParam(v).reason, re, v);
});

test('status text names the shape, the cell count and the bounds', () => {
  const c = { kind: 'circle', lon: -46.12, lat: -8.4, km: 50 };
  assert.match(shapeSetText(c, shapeMask(c)), /^Area set: circle of 50 km around 8\.40°S, 46\.12°W, [\d,]+ squares of 0\.1°\.$/);
  assert.equal(shapeSetText(triangle, shapeMask(triangle)), 'Area set: shape of 10 squares of 0.1°, within 0.4°N to 0.0°N, 0.4°E to 0.0°E.');
  assert.equal(SHAPE_ERRORS.radius, 'Radius must be between 1 and 1,000 km.');
  assert.equal(sameShape(triangle, { kind: 'poly', ring: triangle.ring.map((p) => [...p]) }), true);
  assert.equal(sameShape(null, null), true);
});

test('the area chip names the shape, not its box', () => {
  const c = { kind: 'circle', lon: -46.12, lat: -8.4, km: 150 };
  assert.equal(shapeChipText(c), 'Circle 150 km · 8.40°S 46.12°W');
  assert.equal(shapeChipLabel(c), 'Area: circle of 150 km around 8.40°S, 46.12°W. Change area');
  assert.equal(shapeChipText(triangle), 'Drawn shape · 10 squares');
  assert.equal(shapeChipLabel(triangle), 'Area: drawn shape of 10 squares of 0.1°. Change area');
});
