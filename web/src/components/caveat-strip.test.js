import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripModel, areaSummary } from './caveat-strip.js';
import { NO_GATES, triggeredCaveats } from '../../../core/caveats.js';

test('gate V1 passed: no Preliminary badge by default; before the gate the badge shows', () => {
  assert.equal(stripModel().badge, null);
  assert.equal(stripModel().preliminary, false);
  assert.equal(stripModel({ gates: NO_GATES }).badge, 'Preliminary');
});

test('strip is not dismissible, holds the two fixed caveats (gate V12 D) and links to all caveats', () => {
  const m = stripModel();
  assert.equal(m.text, 'Counts are fire-cell-days, not burned area. Zero means none detected, not none burning.');
  assert.equal(m.readMore, 'More caveats');
  assert.equal('dismiss' in m, false);
});

test('phone summary names the triggered caveats', () => {
  assert.equal(areaSummary([]), '');
  const t = triggeredCaveats({ staticSources: { share: 0.2, warn: true }, estimate: { months: 4 } });
  assert.equal(areaSummary(t.slice(0, 2)), 'Static heat sources · Estimates');
});
