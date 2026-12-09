import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRAWN_AREA_NOTE, REGIONS_CREDIT, REGIONS_NOTE, STEPS, TIMELINE, methodModel, statusText, timelineModel } from './method-drawer.js';
import { NO_GATES, caveat } from '../../../core/caveats.js';
import { CITATION, FIRMS_ACKNOWLEDGMENT } from '../../../core/citation.js';

const manifest = {
  dataVersion: 'v1', citation: 'FIRMS cite', last_month: '2025-12',
  coverage: { modis: ['2000-11', '2025-12'], viirs: ['2012-01', '2025-12'], noaa20: ['2018-04', '2025-12'] },
  satellites: { modis: ['Terra', 'Aqua'], viirs: ['S-NPP'], noaa20: ['NOAA-20'], eras: { modis_aqua_from: '2002-07-04' } },
  domain: { id: 'ne10m-brazil', version: '5.1.2', file: 'domain.json', res: 0.1 },
};

test('model carries unit, grid assumption, sensor dates, domain, citation and acknowledgment', () => {
  const m = methodModel(manifest);
  assert.match(m.unit, /fire-cell-day/);
  assert.match(m.unit, /fire-cell-days per 1,000 km² \(density\)/);
  assert.doesNotMatch(m.unit, /grid cells \(density\)|not per km²/);
  assert.match(m.unit, /The km² are those of the 0\.1° grid squares inside the area, the same density the regions use\.$/);
  assert.equal(m.densityCaveat.short, 'Colors across latitudes.');
  assert.match(m.densityCaveat.long, /^Satellites pass more often near the poles, .+ Lakes and sea inside an area count toward its km², so coastal areas read lower\.$/);
  assert.match(m.grid, /0\.1 degree/);
  assert.deepEqual(m.sensors.map((s) => s.label), ['MODIS', 'VIIRS S-NPP', 'VIIRS NOAA-20']);
  assert.deepEqual(m.sensors[0], { label: 'MODIS', text: '2000-11 to 2025-12 (Terra from 2000-11, Aqua from 2002-07)' });
  assert.match(m.domain, /ne10m-brazil, version 5\.1\.2/);
  assert.equal(m.citation, 'FIRMS cite');
  assert.equal(m.acknowledgment, FIRMS_ACKNOWLEDGMENT, 'a citation without the acknowledgment gets it added');
  assert.equal(methodModel({ ...manifest, citation: CITATION }).acknowledgment, null, 'never twice');
  assert.match(m.methodUrl, /github\.com\/Guillhermm\/prime-radiant\/blob\/main\/docs\/method\.md/);
  assert.equal(m.version, 'v1');
  assert.equal(m.method, 'ratio-of-sums, version 1');
  assert.equal(m.cite.href, 'https://doi.org/10.5281/zenodo.25025957');
  assert.match(m.cite.text, /^Zeni, G\. A\., and Melo, K\. \(2026\)\. Prime Radiant: .+ Zenodo\. doi:10\.5281\/zenodo\.25025957$/);
});

test('gate V1 passed: no Preliminary badge, a validated status, core caveats with only the pre-live placeholder preliminary', () => {
  const m = methodModel(manifest);
  assert.equal(m.preliminary, false);
  assert.match(m.status, /^Status: validated by independent checks \(November 2026\)/);
  assert.ok(!m.caveats.some((c) => c.id === 'not-validated'), 'no "not yet validated" caveat next to a validated status');
  assert.ok(methodModel(manifest, { gates: NO_GATES }).caveats.some((c) => c.id === 'not-validated'));
  assert.equal(methodModel(manifest, { gates: NO_GATES }).preliminary, true);
  assert.match(statusText(NO_GATES), /preliminary/);
});

test('caveats: only those the build implies without an area, the area\'s own when one is open', () => {
  const clipped = methodModel(manifest).caveats.map((c) => c.id);
  assert.ok(clipped.includes('domain-only') && !clipped.includes('global-extent'));
  assert.ok(!clipped.some((id) => ['regional-ratio', 'nrt-unfiltered', 'estimated-before-viirs'].includes(id)), 'area-specific items wait for an area');
  const global = methodModel({ ...manifest, domain: undefined }).caveats.map((c) => c.id);
  assert.ok(global.includes('global-extent') && !global.includes('domain-only'));
  const area = [caveat('unit-fire-cell-days'), caveat('regional-ratio'), caveat('anomaly-rule')];
  const m = methodModel(manifest, { caveats: area });
  assert.deepEqual(m.caveats.map((c) => c.id), ['unit-fire-cell-days', 'regional-ratio'], 'kind caveat only');
  assert.equal(m.caveatsTitle, 'More caveats for this area');
  assert.equal(methodModel(manifest).caveatsTitle, 'Caveats');
});

test('manifest acknowledgment wins and absent fields are skipped', () => {
  assert.equal(methodModel({ acknowledgment: 'x' }).acknowledgment, 'x');
  const m = methodModel({});
  assert.deepEqual(m.sensors, []);
  assert.deepEqual(methodModel(null).sensors, []);
  assert.equal(m.citation, null);
  assert.equal(m.domain, null);
});

test('timeline: one bar per satellite from its first to its last month, the overlap at the VIIRS start', () => {
  const m = { ...manifest, coverage: { ...manifest.coverage, viirs: ['2012-01', '2024-12'] } };
  const t = timelineModel(m);
  assert.deepEqual(t.rows.map((r) => r.label), ['Terra · MODIS · Nov 2000 to Dec 2025', 'Aqua · MODIS · Jul 2002 to Dec 2025', 'S-NPP · VIIRS · Jan 2012 to Dec 2024', 'NOAA-20 · VIIRS · Apr 2018 to Dec 2025']);
  assert.ok(t.rows[0].x0 < t.rows[1].x0 && t.rows[1].x0 < t.rows[2].x0);
  assert.equal(t.rows[0].x1, TIMELINE.width);
  assert.ok(t.rows[2].x1 < TIMELINE.width, 'S-NPP ends before the record does');
  assert.ok(Math.abs(t.overlap - t.rows[2].x0) < 1e-9);
  assert.equal(timelineModel({}), null);
  const narrow = timelineModel(m, 364);
  assert.equal(narrow.width, 364, 'drawn at the rendered width so CSS text sizes are real pixels');
  assert.equal(narrow.rows[0].x1, 364);
});

test('drawer steps follow the validated method; synthetic note only for synthetic data', () => {
  assert.deepEqual(STEPS.map((s) => s.title), ['Count fire-cell-days', 'Scale MODIS to VIIRS-equivalent', 'Continue after S-NPP', 'Compare with the median']);
  assert.match(STEPS[1].text, /2012 to 2021/);
  assert.equal(methodModel(manifest).synthetic, null);
  assert.match(methodModel({ dataVersion: 'synthetic-1' }).synthetic.sentence, /not real fire detections/);
});

test('regions note and credit follow gate V6: Natural Earth credit, states do not add up, density per km2 and our own, minimum of 100 squares', () => {
  assert.equal(REGIONS_CREDIT, 'Region boundaries: Natural Earth admin-1 (public domain).');
  const note = REGIONS_NOTE.join(' ');
  assert.match(note, /Some coastal and border squares belong to no state, so the states do not add up to the country total\./);
  assert.match(note, /per 1,000 km²/);
  assert.match(note, /our own measure: national agencies usually publish totals only/);
  assert.match(note, /fewer than 100 squares/);
  assert.doesNotMatch(note, /grid cells/, 'the calendar uses the same unit since gate V11');
  assert.doesNotMatch(note, /Brazil/, 'the note holds for every country');
});

test('the drawn-area line states the center rule, the same as states', () => {
  assert.equal(DRAWN_AREA_NOTE, 'A drawn area counts the 0.1° squares whose center is inside it, the same rule as states.');
});
