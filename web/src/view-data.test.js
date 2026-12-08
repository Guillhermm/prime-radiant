import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildResult, sliceCells, sliceSeries, csvMeta, isSyntheticManifest, partialMonthsOf, factorFor, sourcesOf } from './view-data.js';
import { validateCalendarCell, validateSeries } from '../../core/schema.js';
import { buildGlobalLevel } from '../../pipeline/levels.js';

const fx = (p) => JSON.parse(readFileSync(new URL(`../../fixtures/${p}`, import.meta.url), 'utf8'));
const manifest = fx('manifest.json');
const domain = fx('domain.json');
const tiles = { fine: { x17y13: fx('tiles/0.1/x17y13.json'), x0y15: fx('tiles/0.1/x0y15.json') }, coarse: { x17y13: fx('tiles/1/x17y13.json') } };
const BOX = [-10, 40, 0, 50];
const result = (o = {}) => buildResult({ bbox: BOX, from: null, to: null, manifest, tiles, domain, ...o });

test('slices cells to the inclusive range', () => {
  const cells = [{ year: 2012, month: 7 }, { year: 2012, month: 8 }, { year: 2012, month: 9 }, { year: 2012, month: 10 }];
  assert.deepEqual(sliceCells(cells, '2012-08', '2012-09').map((c) => c.month), [8, 9]);
  assert.equal(sliceCells(cells, null, null).length, 4);
});

test('slices a series and moves its start', () => {
  const s = { id: 'x', start: '2000-01', values: Array.from({ length: 24 }, (_, i) => i) };
  const r = sliceSeries(s, '2000-03', '2000-05');
  assert.equal(r.start, '2000-03');
  assert.deepEqual(r.values, [2, 3, 4]);
  assert.deepEqual(sliceSeries(s, '1999-01', '2005-01').values.length, 24);
  assert.equal(sliceSeries(s, '2001-01', '2001-12').values.length, 12);
});

test('fixture box: core sensor totals match fixtures/README.md and the harmonized series is S-NPP where it flew', () => {
  const r = result();
  const sum = (s) => s.values.reduce((a, v) => a + (v ?? 0), 0);
  assert.deepEqual([sum(r.sensors.modis), sum(r.sensors.viirs), sum(r.sensors.noaa20)], [35, 35, 14]);
  assert.deepEqual(r.sensors.viirs.values, [null, null, 15, 0, 10, 10]);
  assert.deepEqual(r.cells.map((c) => c.value), [null, null, 15, 0, 10, 10]);
  assert.equal(r.kpis.total, 35);
  assert.equal(r.aoiCells, 10000);
  for (const c of r.allCells) assert.deepEqual(validateCalendarCell(c, { manifest }), []);
  assert.deepEqual(validateSeries(r.series, { manifest }), []);
});

test('zero is a value, null is not: the empty month reads 0, months before S-NPP stay null without R', () => {
  const r = result({ from: '2023-01', to: '2023-04' });
  assert.deepEqual(r.cells.map((c) => [c.value, c.status]), [[null, 'no-data'], [null, 'no-data'], [15, 'observed'], [0, 'observed']]);
  assert.equal(r.harmonized.R.value, null, 'the fixture has no month in the R window (2002-08..2021-12)');
  assert.ok(r.harmonized.reasons.some((x) => /R undefined/.test(x)));
});

test('partial months from the manifest reach the cells; cells carry their source and the years behind the median', () => {
  const r = result();
  const june = r.cells.at(-1);
  assert.equal(june.status, 'partial');
  assert.deepEqual(june.source, { id: 'viirs', factor: null });
  assert.deepEqual(june.medianYears, []);
  assert.deepEqual(partialMonthsOf(manifest), ['2023-06']);
  assert.equal(r.typical.length, 12);
  assert.ok(r.typical.every((t) => t.median === null), 'six months of history give no typical year');
});

test('domain: inside, partly inside and wholly outside', () => {
  assert.deepEqual(result().domain, { cells: 10000, inside: 10000, partial: false, outside: false, info: manifest.domain });
  const half = result({ bbox: [-15, 40, 0, 50] });
  assert.equal(half.domain.partial, true);
  assert.equal(half.aoiCells, 10000, 'density counts in-domain cells only');
  assert.ok(half.harmonized.series.flags.some((f) => f.flag === 'partial-domain'));
  const out = result({ bbox: [-180, 60, -175, 65] });
  assert.equal(out.domain.outside, true);
  assert.ok(out.cells.every((c) => c.value === null && c.flags.includes('outside-domain')), 'outside the domain is null, never 0');
  assert.equal(out.aoiCells, 0);
  const noDomain = buildResult({ bbox: BOX, from: null, to: null, manifest: { ...manifest, domain: undefined }, tiles });
  assert.deepEqual([noDomain.domain.inside, noDomain.domain.info], [10000, null]);
});

test('factorFor reads per-month ratios when core used them', () => {
  assert.equal(factorFor({ value: 2, perMonth: Array.from({ length: 12 }, (_, i) => ({ value: i })) }, '2010-03'), 2);
  assert.equal(factorFor({ value: 2.5 }, '2010-03'), 2.5);
  assert.equal(factorFor(null, '2010-03'), null);
});

test('csv meta is core.toCsv\'s header: bbox, method, R and K, data version, domain, citation, caveat ids, flags', () => {
  const m = csvMeta(result(), { generated: '2026-11-15' });
  assert.deepEqual(m.bbox, BOX);
  assert.deepEqual(m.method, { id: 'ratio-of-sums', version: 1 });
  assert.equal(m.dataVersion, 'fixture-1');
  assert.equal(m.domain, 'fixture-box 1');
  assert.equal(m.generated, '2026-11-15');
  assert.equal(m.aoi, '');
  assert.equal(csvMeta(result(), { aoi: 'Pantanal' }).aoi, 'Pantanal', 'the area name goes in the header');
  assert.ok(m.caveats.includes('domain-only') && !m.caveats.includes('not-validated'));
  assert.ok(Array.isArray(m.flags));
});

test('csv meta: global domain, share link, method link, acknowledgment, Natural Earth credit, current product DOIs', () => {
  const r = result();
  const legacy = 'We acknowledge the use of data and/or imagery from NASA\'s Fire Information for Resource Management System (FIRMS), part of NASA\'s Land, Atmosphere Near real-time Capability for Earth observations (LANCE) and NASA\'s Earth Science Data and Information System (ESDIS). Products: MODIS Collection 6.1 active fire (Giglio et al. 2016, doi:10.1016/j.rse.2016.02.054); VIIRS 375 m active fire, S-NPP and NOAA-20 (Schroeder et al. 2014, doi:10.1016/j.rse.2013.12.008). Standard (archive) products MCD14ML and VNP14IMGT/VJ114IMGT; no product DOI found for them.';
  const g = csvMeta({ ...r, manifest: { ...r.manifest, domain: undefined, citation: legacy } }, { url: 'https://x/#aoi=bbox:-60,-10,-50,-5&view=calendar' });
  assert.equal(g.domain, 'global');
  assert.equal(g.url, 'https://x/#aoi=bbox:-60%2C-10%2C-50%2C-5&view=calendar');
  assert.match(g.methodUrl, /github\.com\/Guillhermm\/prime-radiant\/blob\/main\/docs\/method\.md$/);
  assert.match(g.acknowledgment, /^We acknowledge the use of data/);
  assert.match(g.credits, /Natural Earth \(public domain\)/);
  assert.match(g.citation, /doi:10\.5067\/FIRMS\/MODIS\/MCD14ML.*doi:10\.5067\/VIIRS\/VNP14IMG\.002.*doi:10\.5067\/VIIRS\/VJ114IMG\.002/);
  assert.doesNotMatch(g.citation, /no product DOI|We acknowledge/, 'acknowledgment has its own line');
});

test('a synthetic-* dataVersion marks the manifest synthetic', () => {
  assert.equal(isSyntheticManifest({ dataVersion: 'synthetic-20261114' }), true);
  assert.equal(isSyntheticManifest(manifest), false);
  assert.equal(isSyntheticManifest(null), false);
});

test('synthetic Brazil record: MODIS × R before S-NPP, medians from 5 earlier years, R usable at the area', async () => {
  const { generate } = await import('../../tools/mock-data.mjs');
  const d = generate({ last: '2016-12', now: new Date('2026-11-14T00:00:00Z') });
  const r = buildResult({ bbox: [-58, -20, -55, -15], from: null, to: null, manifest: d.manifest, tiles: { fine: d.tiles, coarse: d.coarse }, domain: d.domain });
  const at = (ym) => r.allCells.find((c) => `${c.year}-${String(c.month).padStart(2, '0')}` === ym);
  assert.deepEqual([at('2001-09').value, at('2001-09').flags], [null, ['partial-domain', 'terra-only']]);
  assert.equal(at('2005-09').estimated, true);
  assert.equal(at('2005-09').source.id, 'modis');
  assert.equal(at('2015-09').source.id, 'viirs');
  assert.equal(at('2012-01').status, 'partial', 'S-NPP starts 2012-01-20');
  assert.equal(typeof at('2015-09').median, 'number');
  assert.ok(at('2015-09').medianYears.length >= 5);
  assert.ok(r.harmonized.R.value > 2 && r.harmonized.R.value < 4.5);
  assert.equal(r.domain.partial, true, 'the box reaches into Bolivia');
  assert.ok(r.typical.some((t) => t.median !== null));
});

test('buildResult carries core\'s anomaly Series in the contract shape', () => {
  const r = result();
  assert.equal(r.anomaly.id, 'anomaly');
  assert.deepEqual(r.anomaly.method, { id: 'percentile-rank', version: 2 });
  assert.equal(r.anomaly.flags.length, r.anomaly.values.length);
  assert.ok(r.anomaly.values.every((v) => v === null)); // fixture has under 9 baseline years
  assert.ok(r.anomaly.flags.every((f) => f === false));
  assert.deepEqual(validateSeries(r.anomaly, { manifest }), []);
  assert.equal(r.kpis.anomaly.flagged, 0);
  assert.deepEqual(r.yearRank, { n: 0, years: [], excluded: [{ year: 2023, reason: 'year not fully in the series' }] }, 'six fixture months make no complete year');
});

test('a precomputed global level gives the same result as summing every coarse tile', () => {
  const global = buildGlobalLevel(manifest, tiles.coarse, domain);
  const a = result();
  const b = result({ global });
  assert.deepEqual(b.harmonized, a.harmonized);
  assert.deepEqual(b.allCells, a.allCells);
});

test('a region mask: the two halves of the fixture box add up to the box, each counts its own cells', async () => {
  const { regionMasks } = await import('../../core/regions.js');
  const masks = regionMasks(fx('regions/split.geojson'));
  const sum = (s) => s.values.reduce((a, v) => a + (v ?? 0), 0);
  const whole = result();
  const parts = masks.map((mask) => buildResult({ bbox: mask.bbox, from: null, to: null, manifest, tiles, domain, mask }));
  for (const id of ['modis', 'viirs', 'noaa20']) assert.equal(parts.reduce((a, r) => a + sum(r.sensors[id]), 0), sum(whole.sensors[id]), id);
  assert.deepEqual(parts.map((r) => r.aoiCells), [5000, 5000]);
  assert.deepEqual(parts.map((r) => r.region), masks.map((m) => ({ id: m.id })));
  assert.equal(whole.region, null);
});

test('sourcesOf: an S-NPP outage month filled from NOAA-20 names NOAA-20 x K, not MODIS x R', () => {
  const K = { value: 0.94, usable: true };
  const R = { value: 2.1, usable: true };
  const series = {
    start: '2024-05', values: [10, 20, 30, 40],
    flags: [{ month: '2024-06', flag: 'estimated' }, { month: '2024-06', flag: 'viirs-outage-filled' }, { month: '2024-07', flag: 'estimated' }],
  };
  const sensors = { noaa20: { values: [1, 2, 3, 4] } };
  const manifest = { coverage: { viirs: ['2012-01', '2026-06'] } };
  const out = sourcesOf({ series, K, R }, sensors, manifest);
  assert.deepEqual(out[0], { id: 'viirs', factor: null });
  assert.deepEqual(out[1], { id: 'noaa20', factor: { name: 'K', value: 0.94 } });
  assert.deepEqual(out[2], { id: 'modis', factor: { name: 'R', value: 2.1 } }, 'estimated without the flag keeps the old rule');
});

test('NRT months: cells and the result carry provisional, csvMeta lists the months and adds the NRT citation', () => {
  const plain = result();
  assert.equal(plain.provisional, false);
  assert.ok(plain.cells.every((c) => c.provisional === false));
  const last = plain.cells.filter((c) => c.value !== null).at(-1);
  const ym = `${last.year}-${String(last.month).padStart(2, '0')}`;
  const nrt = { ...manifest, nrt_months: { modis: [ym], viirs: [ym], noaa20: [ym] } };
  const r = result({ manifest: nrt });
  const c = r.cells.find((x) => x.year === last.year && x.month === last.month);
  assert.equal(c.provisional, true);
  assert.deepEqual(c.provisionalSensors, { modis: true, viirs: true, noaa20: true });
  assert.equal(r.provisional, true);
  assert.ok(r.caveats.some((x) => x.id === 'nrt-provisional'));
  assert.ok(!plain.caveats.some((x) => x.id === 'nrt-provisional'));
  const m = csvMeta(r);
  assert.deepEqual(m.nrt.harmonized, [ym]);
  assert.match(m.citation, /MCD14DL NRT.*VNP14IMGT NRT.*VJ114IMGT NRT/);
  assert.doesNotMatch(csvMeta(plain).citation, /MCD14DL NRT/);
});

test('csv R window is the fitted span (R.fit), not the search window', () => {
  const r = result();
  const m = csvMeta(r);
  assert.deepEqual(m.R.fit, r.harmonized.fit);
});

// masked.json over the fixture window: 12 fire-cell-days removed inside BOX, 50 outside it.
const removedFile = (fine) => {
  const coarse = new Map();
  for (const [x, y, v] of fine) { const k = `${Math.floor(x / 10)},${Math.floor(y / 10)}`; coarse.set(k, (coarse.get(k) ?? 0) + v); }
  return { schema: 1, dataVersion: 'fixture-1', sensor: 'viirs', unit: 'fire-cell-days', from: '2023-01', to: '2023-06',
    fine: { res: 0.1, cells: fine }, coarse: { res: 1, cells: [...coarse].map(([k, v]) => [...k.split(',').map(Number), v]) } };
};
const REMOVED = removedFile([[1700, 1300, 7], [1720, 1310, 5], [100, 1600, 50]]);

test('static sources (gate V9 rule W): share over the area against its S-NPP months, warning and caveat', async () => {
  const { validateMasked } = await import('../../core/schema.js');
  assert.deepEqual(validateMasked(REMOVED), []);
  const r = result({ staticRemoved: REMOVED });
  assert.deepEqual({ removed: r.staticSources.removed, kept: r.staticSources.kept, warn: r.staticSources.warn }, { removed: 12, kept: 35, warn: true });
  assert.equal(r.staticSources.share, 12 / 47);
  assert.ok(r.caveats.some((c) => c.id === 'static-sources'));
  const few = result({ staticRemoved: removedFile([[1700, 1300, 9]]) });
  assert.equal(few.staticSources.warn, false, '20% but fewer than 10 removed');
  assert.ok(!few.caveats.some((c) => c.id === 'static-sources'));
  assert.equal(result().staticSources, null, 'no masked.json, no share and no caveat');
  assert.ok(!result().caveats.some((c) => c.id === 'static-sources'));
  const late = result({ staticRemoved: { ...REMOVED, from: '2023-05', to: '2023-06' } });
  assert.equal(late.staticSources.kept, 20, 'kept counts only the window: VIIRS 10 + 10 in May and June');
});

test('static sources: a region mask sums its own cells; a bbox across the antimeridian sums both sides', async () => {
  const { staticSources } = await import('./view-data.js');
  const viirs = { start: '2023-01', values: [null, null, 1, 0, 0, 0] };
  const mask = { res: 0.1, rows: { 1300: [[1700, 1700]] } };
  assert.equal(staticSources(REMOVED, { bbox: BOX, mask, viirs }).removed, 7);
  const anti = removedFile([[0, 1500, 4], [3599, 1500, 6]]);
  assert.equal(staticSources(anti, { bbox: [179, 60, -179, 61], viirs }).removed, 10);
  assert.equal(staticSources(REMOVED, { bbox: BOX, viirs: { start: '2023-01', values: [null, null, null, null, null, null] } }), null, 'S-NPP never operating: no share');
});

test('NRT months are provisional anywhere in a global build: the label follows the month, not the place', () => {
  const ym = '2023-06';
  const world = { ...manifest, domain: undefined, nrt_months: { modis: [], viirs: [ym], noaa20: [ym] } };
  for (const bbox of [BOX, [-180, 60, -175, 65]]) {
    const r = buildResult({ bbox, from: null, to: null, manifest: world, tiles, domain: null });
    const c = r.cells.find((x) => x.year === 2023 && x.month === 6);
    assert.equal(c.provisional, true, String(bbox));
    assert.ok(r.caveats.some((x) => x.id === 'nrt-provisional') && r.caveats.some((x) => x.id === 'global-extent'), String(bbox));
  }
});
