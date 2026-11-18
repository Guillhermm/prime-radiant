import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARM_TEXT, areaSetText, bboxFromCorners, isTooSmall, bboxToBounds, boundsToBbox, ringsToLatLngs, outlineHint, stepText, crossText, tooSmallBox, TOOLS } from './map-picker.js';

test('corners in any order give [west, south, east, north]', () => {
  const a = { lat: -15.3, lng: -55 };
  const b = { lat: -20.1, lng: -58.2 };
  assert.deepEqual(bboxFromCorners(a, b), [-58.2, -20.1, -55, -15.3]);
  assert.deepEqual(bboxFromCorners(b, a), [-58.2, -20.1, -55, -15.3]);
});

test('coordinates are rounded to four decimals', () => {
  assert.deepEqual(bboxFromCorners({ lat: 0.123456, lng: 1.987654 }, { lat: 1.5, lng: 3 }), [1.9877, 0.1235, 3, 1.5]);
});

test('a box outside the world is clamped, and the antimeridian is never crossed', () => {
  assert.deepEqual(bboxFromCorners({ lat: -95, lng: -190 }, { lat: 95, lng: 200 }), [-180, -90, 180, 90]);
});

test('two identical points, or a flat box, give null', () => {
  assert.equal(bboxFromCorners({ lat: 1, lng: 1 }, { lat: 1, lng: 1 }), null);
  assert.equal(bboxFromCorners({ lat: 1, lng: 1 }, { lat: 1, lng: 2 }), null);
});

test('isTooSmall flags sides under one grid cell', () => {
  assert.equal(isTooSmall([0, 0, 0.05, 1]), true);
  assert.equal(isTooSmall([0, 0, 0.1, 0.1]), false);
});

test('bounds round-trip', () => {
  const b = [-58.2, -20.1, -55, -15.3];
  assert.deepEqual(bboxToBounds(b), [[-20.1, -58.2], [-15.3, -55]]);
  assert.deepEqual(boundsToBbox(bboxToBounds(b)), b);
});

test('sameBbox compares by value and handles null', async () => {
  const { sameBbox } = await import('./map-picker.js');
  assert.equal(sameBbox([1, 2, 3, 4], [1, 2, 3, 4]), true);
  assert.equal(sameBbox([1, 2, 3, 4], [1, 2, 3, 5]), false);
  assert.equal(sameBbox(null, null), true);
  assert.equal(sameBbox(null, [1, 2, 3, 4]), false);
});

test('the status after a draw reads north to south, then east to west, at one decimal', () => {
  assert.equal(areaSetText([-50, -12.5, -45, -8]), 'Area set: 8.0°S to 12.5°S, 45.0°W to 50.0°W.');
  assert.equal(areaSetText([-1.25, -0.5, 3, 2]), 'Area set: 2.0°N to 0.5°S, 3.0°E to 1.3°W.');
  assert.equal(ARM_TEXT, 'Click two opposite corners.');
});

test('outline rings swap to [lat, lng] for Leaflet, holes kept as their own rings', () => {
  const outer = [[0, 0], [0.3, 0], [0.3, 0.3], [0, 0.3]];
  const hole = [[0.1, 0.1], [0.1, 0.2], [0.2, 0.2], [0.2, 0.1]];
  assert.deepEqual(ringsToLatLngs([outer, hole]), [
    [[0, 0], [0, 0.3], [0.3, 0.3], [0.3, 0]],
    [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2], [0.1, 0.2]],
  ]);
});

test('outlineHint names the region shown, with a fallback when its name is not known yet', () => {
  assert.equal(outlineHint('Maranhão'), 'Maranhão boundary. Draw a shape to replace it.');
  assert.equal(outlineHint(null), 'Region boundary. Draw a shape to replace it.');
});

test('five tools, named as their tooltips', () => {
  assert.deepEqual(TOOLS.map((t) => t.label), ['Rectangle', 'Circle', 'Triangle', 'Polygon', 'Freehand lasso']);
});

test('every step of every tool has its line', () => {
  assert.deepEqual([0, 1].map((n) => stepText('rect', n)), [ARM_TEXT, 'First corner set. Click the opposite corner.']);
  assert.deepEqual([0, 1].map((n) => stepText('circle', n)), ['Click the center of the circle.', 'Click the edge to set the radius.']);
  assert.deepEqual([0, 1, 2].map((n) => stepText('triangle', n)), ['Click three points.', 'Point 1 of 3 set.', 'Point 2 of 3 set.']);
  assert.deepEqual([0, 1, 2, 5, 100].map((n) => stepText('poly', n)), [
    'Click to add points. Click the first point to close.', '1 point. Keep clicking.', '2 points. Keep clicking.',
    '5 points. Click the first point, double-click or press Enter to close.', 'Point limit reached. Close the shape.']);
  assert.equal(stepText('poly', 4, { touch: true }), '4 points. Tap the first point or Finish to close.');
  assert.equal(stepText('lasso', 0), 'Drag around the area. Release to close.');
});

test('the hints say Tap for a finger and Click otherwise, for every tool', () => {
  assert.deepEqual(['rect', 'circle', 'triangle', 'poly'].map((t) => stepText(t, 0, { touch: true })),
    ['Tap two opposite corners.', 'Tap the center of the circle.', 'Tap three points.', 'Tap to add points. Tap the first point to close.']);
  assert.deepEqual([stepText('rect', 1, { touch: true }), stepText('circle', 1, { touch: true }), stepText('poly', 2, { touch: true })],
    ['First corner set. Tap the opposite corner.', 'Tap the edge to set the radius.', '2 points. Keep tapping.']);
  assert.equal(crossText(), 'That edge would cross another. Click somewhere else or undo.');
  assert.equal(crossText({ touch: true }), 'That edge would cross another. Tap somewhere else or undo.');
  assert.equal(tooSmallBox({ touch: true }), 'That area is too small. Tap two corners at least 0.1 degrees apart.');
});
