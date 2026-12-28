import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harmonize } from '../../core/index.js';
import { fromCore, monthAt, sensorPoints, sensorsSummary } from './sensors-model.js';

const series = (id, start, values) => ({ id, unit: 'fire-cell-days', start, values, method: { id: 'raw', version: 1 }, comparable: false });
const months = (n, f) => Array.from({ length: n }, (_, i) => f(i));
// 2010-01 to 2013-12: MODIS throughout; S-NPP 2012-01 to 2013-06 at twice MODIS; NOAA-20 from 2012-07, equal to S-NPP.
const sample = () => {
  const m = months(48, (i) => 10 + (i % 12));
  const sensors = {
    modis: series('modis', '2010-01', m),
    viirs: series('viirs', '2010-01', m.map((v, i) => (i >= 24 && i <= 41 ? 2 * v : null))),
    noaa20: series('noaa20', '2010-01', m.map((v, i) => (i >= 30 ? 2 * v : null))),
  };
  const manifest = {
    month0: '2010-01', last_month: '2013-12',
    coverage: { modis: ['2010-01', '2013-12'], viirs: ['2012-01', '2013-06'], noaa20: ['2012-07', '2013-12'] },
    partial_months: { modis: [], viirs: [], noaa20: [] },
  };
  return { sensors, manifest, h: harmonize([{ level: 'aoi', ...sensors }], manifest) };
};

test('monthAt rolls over years', () => {
  assert.equal(monthAt('2011-11', 2), '2012-01');
});

test('fromCore names the source of every month of core\'s series: MODIS × R, S-NPP, NOAA-20 × K', () => {
  const { sensors, manifest, h } = sample();
  const m = fromCore(sensors, h, manifest);
  assert.deepEqual([m[0].source, m[24].source, m[42].source], ['MODIS × R', 'S-NPP', 'NOAA-20 × K']);
  assert.deepEqual([m[0].estimated, m[24].estimated, m[42].estimated], [true, false, true]);
  assert.equal(m[0].value, h.series.values[0]);
  assert.equal(m[0].value, 20, 'R = 2 here, applied by core');
  assert.equal(m[42].value, 2 * (10 + 6), 'NOAA-20 × K with K = 1');
  assert.deepEqual(m[42].factor, { name: 'K', value: 1 });
  assert.throws(() => fromCore({ ...sensors, modis: { ...sensors.modis, start: '2009-01' } }, h, manifest), /does not align/);
});

test('summary: core R and K, the overlap span, the busiest month scaled from MODIS and from NOAA-20', () => {
  const { sensors, manifest, h } = sample();
  const s = sensorsSummary(sensors, h, manifest);
  assert.equal(s.R.value, 2);
  assert.equal(s.K.value, 1);
  assert.equal(s.state, 'ok');
  assert.deepEqual(s.overlap, { from: '2012-01', to: '2013-06' });
  assert.deepEqual(s.example, { month: '2010-12', count: 21, core: 42, factor: { name: 'R', value: 2 } });
  assert.deepEqual(s.kExample, { month: '2013-12', count: 42, core: 42, factor: { name: 'K', value: 1 } });
  const none = { ...sensors, modis: { ...sensors.modis, values: sensors.modis.values.map(() => 0) } };
  assert.equal(sensorsSummary(none, harmonize([{ level: 'aoi', ...none }], manifest), manifest).state, 'no-r');
});

test('points by year sum each sensor and mark a year estimated when any month is', () => {
  const { sensors, manifest, h } = sample();
  const ms = fromCore(sensors, h, manifest);
  const years = sensorPoints(sensors, ms, 'year');
  assert.deepEqual(years.map((p) => p.key), ['2010', '2011', '2012', '2013']);
  assert.equal(years[0].viirs, null);
  assert.equal(years[0].noaa20, null);
  assert.equal(years[0].harmonized, 2 * years[0].modis);
  assert.deepEqual(years[3].sources, ['S-NPP', 'NOAA-20 × K']);
  assert.equal(years[3].estimated, true);
  assert.equal(years[2].estimated, false);
  assert.equal(sensorPoints(sensors, ms, 'month').length, 48);
});

test('an S-NPP outage month filled by NOAA-20 is named NOAA-20 × K but is not the "after S-NPP" example', () => {
  const { sensors, manifest, h } = sample();
  // Core fills an outage only with a usable K, which this short fixture lacks, so the flags are set by hand.
  sensors.noaa20.values[34] = 500;
  h.series.flags = [...(h.series.flags ?? []), { month: '2012-11', flag: 'estimated' }, { month: '2012-11', flag: 'viirs-outage-filled' }];
  const s = sensorsSummary(sensors, h, manifest);
  assert.equal(s.months[34].source, 'NOAA-20 × K');
  assert.equal(s.kExample.month, '2013-12');
});

import { ratioBand, scatterModel, BAND_LABEL, BIG_FIRE_CAVEAT, OVERPASS_TEXT, emptyRange } from './sensors-model.js';

test('NRT: a month is provisional when the product that supplied it is NRT; raw sensors carry their own flag', () => {
  const { sensors, manifest, h } = sample();
  const nrt = { ...manifest, nrt_months: { modis: ['2010-01'], viirs: ['2012-02'], noaa20: ['2013-12'] } };
  const m = fromCore(sensors, h, nrt);
  assert.deepEqual([m[0].provisional, m[1].provisional, m[25].provisional, m[47].provisional], [true, false, true, true]);
  assert.deepEqual(m[0].provisionalSensors, { modis: true, viirs: false, noaa20: false });
  assert.equal(fromCore(sensors, h, manifest)[0].provisional, false, 'no nrt_months: nothing provisional');
  const pts = sensorPoints(sensors, m, 'month');
  assert.equal(pts.find((p) => p.key === '2010-01').provisional.modis, true);
  const y = sensorPoints(sensors, m, 'year');
  assert.equal(y.find((p) => p.key === '2012').provisional.viirs, true);
  assert.equal(y.find((p) => p.key === '2011').harmonizedProvisional, false);
});

test('ratioBand: middle half of the yearly ratios on the fit months, null with fewer than 5 years', () => {
  const mk = (ratios) => {
    const modis = series('modis', '2012-01', months(12 * ratios.length, () => 10));
    const viirs = series('viirs', '2012-01', months(12 * ratios.length, (i) => 10 * ratios[Math.floor(i / 12)]));
    return { modis, viirs };
  };
  const manifest = { partial_months: {} };
  const R = { window: { from: '2002-08', to: '2021-12' }, level: 'aoi' };
  const b = ratioBand(mk([1, 2, 3, 4, 5]), R, manifest);
  assert.equal(b.label, BAND_LABEL);
  assert.deepEqual([b.q1, b.q3, b.years, b.level], [2, 4, 5, 'aoi']);
  assert.deepEqual(b.yearly.map((y) => y.ratio), [1, 2, 3, 4, 5]);
  assert.equal(ratioBand(mk([1, 2, 3]), R, manifest), null);
  assert.equal(ratioBand(mk([1, 2, 3, 4]), R, manifest), null, 'four years are under the floor');
  assert.equal(ratioBand(mk([1, 2, 3, 4, 5]), { ...R, window: { from: '2012-01', to: '2014-12' } }, manifest), null, 'window leaves 3 years');
  assert.equal(ratioBand(mk([1, 2, 3, 4, 5]), null, manifest), null);
  assert.equal(ratioBand(mk([1, 2, 3, 4, 5]), R, { partial_months: { viirs: ['2012-01'] } }).years, 5, 'a partial month is skipped, its year stays');
});

test('summary: estimated MODIS × R months carry band = MODIS count x quartiles; other months do not', () => {
  const { sensors, manifest, h } = sample();
  const s = sensorsSummary(sensors, h, manifest);
  assert.equal(s.caveat, BIG_FIRE_CAVEAT);
  assert.match(s.overpass, /^Nominal local overpass times at the equator, for most of the record: Terra about 10:30.*Terra and Aqua have since drifted/);
  assert.equal(s.overpass, OVERPASS_TEXT);
  // only 2012 and part of 2013 overlap: fewer than 5 years, so no band
  assert.equal(s.band, null);
  assert.equal(s.months[0].band, undefined);
});

test('summary band on a long record', () => {
  const n = 12 * 8;
  const ratios = [1.5, 1.8, 2, 2.2, 2.4, 2.6, 2.8, 3];
  const modis = series('modis', '2012-01', months(n, () => 10));
  const viirs = series('viirs', '2012-01', months(n, (i) => 10 * ratios[Math.floor(i / 12)]));
  const sensors = { modis: { ...modis, start: '2004-01' }, viirs: { ...viirs, start: '2004-01', values: viirs.values.map((v, i) => (i >= 12 ? v : null)) } };
  const manifest = { month0: '2004-01', last_month: '2011-12', coverage: { modis: ['2004-01', '2011-12'], viirs: ['2005-01', '2011-12'], noaa20: null }, partial_months: {} };
  const h = harmonize([{ level: 'aoi', ...sensors }], manifest, { rWindow: { to: '2030-12' } });
  const s = sensorsSummary(sensors, h, manifest);
  assert.equal(s.band.years, 7);
  const m0 = s.months[0];
  assert.deepEqual(m0.band, { low: m0.value * (s.band.q1 / s.band.median), high: m0.value * (s.band.q3 / s.band.median) });
  assert.ok(m0.band.low <= m0.value && m0.value <= m0.band.high, 'the estimate sits inside its own band');
  assert.equal(s.months[13].band, undefined, 'S-NPP months are observed');
});

test('scatterModel: months both sensors counted, zeros counted aside, fitted excludes partial months, R line through the points x range', () => {
  const sensors = { modis: series('modis', '2013-01', [10, 0, 100, null, 5, 40]), viirs: series('viirs', '2013-01', [20, 3, 210, 4, 0, 50]) };
  const manifest = { partial_months: { viirs: ['2013-06'] } };
  const sc = scatterModel(sensors, { value: 2 }, { from: '2013-01', to: '2013-06' }, manifest);
  assert.deepEqual(sc.points, [
    { month: '2013-01', modis: 10, viirs: 20, fitted: true },
    { month: '2013-03', modis: 100, viirs: 210, fitted: true },
    { month: '2013-06', modis: 40, viirs: 50, fitted: false },
  ]);
  assert.equal(sc.zeros, 2);
  assert.equal(sc.fittedZeros, 2);
  assert.equal(scatterModel(sensors, { value: 2 }, { from: '2013-01', to: '2013-03' }, manifest).fittedZeros, 1, '2013-05 is outside the fit');
  assert.deepEqual(sc.line, { slope: 2, from: { modis: 10, viirs: 20 }, to: { modis: 100, viirs: 200 } });
  assert.equal(scatterModel(sensors, { value: null }, null).line, null);
  assert.equal(scatterModel({ modis: series('m', '2012-01', [7]), viirs: series('v', '2012-01', [9]) }, { value: 2 }, { from: '2012-01', to: '2012-12' }).points[0].fitted, false, 'the partial S-NPP start month');
  assert.deepEqual(scatterModel({ modis: series('m', '2012-01', [null]), viirs: series('v', '2012-01', [null]) }, { value: 2 }, null), { points: [], zeros: 0, fittedZeros: 0, line: null });
});

test('emptyRange: the span with data when every count is 0, null with a detection or no data', () => {
  const s = (values) => ({ start: '2000-11', values });
  assert.deepEqual(emptyRange({ modis: s([0, 0, 0]), viirs: s([null, 0, 0]), noaa20: s([null, null, 0]) }), { from: '2000-11', to: '2001-01' });
  assert.equal(emptyRange({ modis: s([0, 1]), viirs: s([null, 0]) }), null);
  assert.equal(emptyRange({ modis: s([null, null]), viirs: s([null, null]) }), null, 'not operating is not zero');
});
