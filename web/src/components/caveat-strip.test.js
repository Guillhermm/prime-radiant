import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripModel, staticLine, persistentLine, STRIP_TEXT } from './caveat-strip.js';
import { NO_GATES } from '../../../core/caveats.js';

test('gate V1 passed: no Preliminary badge by default; before the gate the badge shows', () => {
  assert.equal(stripModel().badge, null);
  assert.equal(stripModel().preliminary, false);
  assert.equal(stripModel({ gates: NO_GATES }).badge, 'Preliminary');
});

test('strip is not dismissible, links to the method and counts core caveats', () => {
  const m = stripModel();
  assert.equal(m.text, STRIP_TEXT);
  assert.match(m.text, /VIIRS-equivalent \(MODIS × R\)/);
  assert.equal(m.readMore, 'How this is made');
  assert.equal('dismiss' in m, false);
  assert.equal(m.count, 10);
});

test('static-source line: only when the area warns (gate V9 rule W)', () => {
  assert.equal(staticLine(null), null);
  assert.equal(staticLine({ share: 0.3, warn: false }), null);
  assert.equal(staticLine({ share: 0.214, warn: true }),
    'Persistent industrial heat sources are common here (21% of past detections were removed). Sources that appeared after 2025 may be counted as fire, in standard as well as near-real-time months.');
});

test('persistence line (gate V10 rule P): the gate wording, only when the area holds a flagged cell', () => {
  assert.equal(persistentLine(null), null);
  assert.equal(persistentLine({ cells: 0, share: null, warn: false }), null);
  assert.equal(persistentLine({ cells: 3, share: 0.214, warn: true }),
    '3 grid cells here showed heat on at least a quarter of days in 10 of the last 12 months, in every season. That fits an industrial source (gas flare, mine, plant) or a long-smoldering peat fire, not a passing vegetation fire. They hold 21% of this area\'s detections over the last 12 months, so recent highs here, especially outside the fire season, may come from them.');
  assert.match(persistentLine({ cells: 2, share: null, warn: true }), /^2 grid cells here showed .+ not a passing vegetation fire\.$/, 'no share, no share sentence');
  assert.match(persistentLine({ cells: 1, share: 0.5, warn: true }), /^1 grid cell here showed .+ It holds 50% of .+ may come from it\.$/);
  assert.match(persistentLine({ cells: 2, share: 0.001, warn: true }), /They hold less than 1% of/);
  assert.match(persistentLine({ cells: 2, share: 0.999, warn: true }), /They hold 99% of/, 'never 100 below a whole');
  assert.match(persistentLine({ cells: 2, share: 1, warn: true }), /They hold 100% of/);
});

test('the area box summary on phone (designer gate, wording pending the physicist)', async () => {
  const { AREA_SUMMARY } = await import('./caveat-strip.js');
  assert.equal(AREA_SUMMARY, 'Static heat sources may be counted in this area');
});
