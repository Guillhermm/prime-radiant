import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countryAt, isInBrazil, nearBrazil, buildResult, sliceCells, sliceSeries, csvMeta, isSyntheticManifest, partialMonthsOf, factorFor, sourcesOf, areaSignals } from './view-data.js';
import { validateCalendarCell, validateSeries } from '../../core/schema.js';
import { buildGlobalLevel } from '../../pipeline/levels.js';
import { cellAreaKm2 } from '../../core/grid.js';

const fx = (p) => JSON.parse(readFileSync(new URL(`../../fixtures/${p}`, import.meta.url), 'utf8'));
const manifest = fx('manifest.json');
const domain = fx('domain.json');
const tiles = { fine: { x17y13: fx('tiles/0.1/x17y13.json'), x0y15: fx('tiles/0.1/x0y15.json') }, coarse: { x17y13: fx('tiles/1/x17y13.json') } };
const BOX = [-10, 40, 0, 50];
// 100 x 100 cells, rows 1300..1399 (40N to 50N), each cos(latitude) weighted.
const TILE_KM2 = Array.from({ length: 100 }, (_, i) => 100 * cellAreaKm2(1300 + i)).reduce((a, b) => a + b, 0);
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
  assert.ok(Math.abs(r.aoiKm2 - TILE_KM2) < 1e-6, 'the in-domain 0.1 deg cells, cos(latitude) weighted');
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
  assert.ok(Math.abs(half.aoiKm2 - TILE_KM2) < 1e-6, 'density counts in-domain cells only');
  assert.ok(half.harmonized.series.flags.some((f) => f.flag === 'partial-domain'));
  const out = result({ bbox: [-180, 60, -175, 65] });
  assert.equal(out.domain.outside, true);
  assert.ok(out.cells.every((c) => c.value === null && c.flags.includes('outside-domain')), 'outside the domain is null, never 0');
  assert.equal(out.aoiKm2, 0);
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
  assert.equal(g.softwareDoi, 'https://doi.org/10.5281/zenodo.25025957');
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

test('synthetic record in Brazil: MODIS × R before S-NPP, medians from 5 earlier years, R usable at the area', async () => {
  const { generate } = await import('../../tools/mock-data.mjs');
  const d = generate({ last: '2016-12', now: new Date('2026-11-14T00:00:00Z') });
  const r = buildResult({ bbox: [-58, -20, -55, -15], from: null, to: null, manifest: d.manifest, tiles: { fine: d.tiles, coarse: d.coarse } });
  const at = (ym) => r.allCells.find((c) => `${c.year}-${String(c.month).padStart(2, '0')}` === ym);
  assert.deepEqual([at('2001-09').value, at('2001-09').flags], [null, ['terra-only']]);
  assert.equal(at('2005-09').estimated, true);
  assert.equal(at('2005-09').source.id, 'modis');
  assert.equal(at('2015-09').source.id, 'viirs');
  assert.equal(at('2012-01').status, 'partial', 'S-NPP starts 2012-01-20');
  assert.equal(typeof at('2015-09').median, 'number');
  assert.ok(at('2015-09').medianYears.length >= 5);
  assert.ok(r.harmonized.R.value > 2 && r.harmonized.R.value < 4.5);
  assert.equal(r.domain.partial, false, 'a worldwide build has no domain to cross');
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
  assert.ok(Math.abs(parts[0].aoiKm2 + parts[1].aoiKm2 - TILE_KM2) < 1e-6, 'the halves add up to the box');
  assert.ok(parts.every((r) => r.aoiKm2 > 0));
  assert.deepEqual(parts.map((r) => r.region), masks.map((m) => ({ id: m.id })));
  assert.equal(whole.region, null);
  const { regionsOf } = await import('../../pipeline/overview.js');
  const ranked = regionsOf(manifest, { sensor: 'viirs', year: 2023 }, masks, () => tiles.fine, domain);
  assert.ok(ranked.length > 0);
  for (const r of ranked) assert.equal(r.area_km2, Math.round(parts[masks.findIndex((m) => m.id === r.id)].aoiKm2), `${r.id}: calendar area is the V6 area_km2`);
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

test('sourcesOf: a filled outage month reports the yearly K core applied, a month after S-NPP the monthly one', () => {
  const K = { value: 0.94, usable: true, perMonth: Array.from({ length: 12 }, (_, i) => ({ value: 1 + i / 100 })) };
  const series = {
    start: '2024-06', values: [20, 30],
    flags: [{ month: '2024-06', flag: 'estimated' }, { month: '2024-06', flag: 'viirs-outage-filled' }, { month: '2024-07', flag: 'estimated' }],
  };
  const out = sourcesOf({ series, K, R: { value: 2.1 } }, { noaa20: { values: [2, 3] } }, { coverage: { viirs: ['2012-01', '2024-06'] } });
  assert.deepEqual(out[0].factor, { name: 'K', value: 0.94 });
  assert.deepEqual(out[1].factor, { name: 'K', value: 1.06 });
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

// persistent.json over the fixture months: one flagged cell in BOX (6 fire-cell-days), one far outside.
const PERSIST = { schema: 1, dataVersion: 'fixture-1', unit: 'fire-cell-days', from: '2022-07', to: '2023-06', rule: 'test',
  series: [null, null, null, null, null, null, 'viirs', 'viirs', 'viirs', 'noaa20', 'noaa20', 'noaa20'], cells: [[1755, 1355, 6], [100, 1600, 50]] };

test('persistent sources (gate V10 rule P): flagged cells in the area, their share of the per-month series total', async () => {
  const { validatePersistent } = await import('../../core/schema.js');
  assert.deepEqual(validatePersistent(PERSIST), []);
  const r = result({ persistent: PERSIST });
  const sum = (id, from, to) => r.sensors[id].values.slice(from, to).reduce((a, v) => a + (v ?? 0), 0);
  const at = (ym) => (Number(ym.slice(0, 4)) - Number(r.sensors.viirs.start.slice(0, 4))) * 12 + Number(ym.slice(5, 7)) - Number(r.sensors.viirs.start.slice(5, 7));
  const total = sum('viirs', at('2023-01'), at('2023-04')) + sum('noaa20', at('2023-04'), at('2023-07'));
  assert.ok(total >= 6, `fixture total ${total}`);
  assert.deepEqual(r.persistentSources, { cells: 1, fcd: 6, total, share: 6 / total, warn: true });
  assert.equal(result().persistentSources, null, 'no persistent.json, no line');
  const empty = result({ persistent: { ...PERSIST, cells: [[100, 1600, 50]] } }).persistentSources;
  assert.equal(empty.cells, 0);
  assert.equal(empty.warn, false, 'no flagged cell in the area');
});

test('persistent sources: a mask counts its own cells, a bbox across the antimeridian both sides; no series, no share', async () => {
  const { persistentSources } = await import('./view-data.js');
  const sensors = { viirs: { start: '2022-07', values: Array(12).fill(10) }, noaa20: { start: '2022-07', values: Array(12).fill(5) } };
  const mask = { res: 0.1, rows: { 1355: [[1755, 1755]] } };
  assert.deepEqual(persistentSources(PERSIST, { bbox: BOX, mask, sensors }), { cells: 1, fcd: 6, total: 45, share: 6 / 45, warn: true });
  const coarseMask = { res: 1, rows: { 1350: [[1750, 1759]] } };
  assert.equal(persistentSources(PERSIST, { bbox: BOX, mask: coarseMask, sensors }).cells, 1, 'a coarse mask holds the fine cell');
  const anti = { ...PERSIST, cells: [[0, 1505, 4], [3599, 1505, 6]] };
  assert.equal(persistentSources(anti, { bbox: [179, 60, -179, 61], sensors }).fcd, 10);
  const off = { viirs: { start: '2022-07', values: Array(12).fill(null) }, noaa20: { start: '2022-07', values: Array(12).fill(null) } };
  assert.deepEqual([off, ].map((o) => persistentSources(PERSIST, { bbox: BOX, mask, sensors: o })).map((r) => [r.warn, r.share]), [[true, null]], 'no operating sensor: the line stays, without a share');
  const tiny = { viirs: { start: '2022-07', values: Array(12).fill(0) }, noaa20: { start: '2022-07', values: Array(12).fill(1) } };
  const over = persistentSources(PERSIST, { bbox: BOX, mask, sensors: tiny });
  assert.deepEqual([over.warn, over.share], [true, null], 'flagged count above the total: the line stays, no wrong share');
});

const cell = (year, month, o = {}) => ({ year, month, value: 5, median: 4, flags: [], provisional: false, source: { id: 'viirs' }, ...o });

test('area signals (gate V12 D): estimates are the shown MODIS x R months; drift only for one after 2021', () => {
  const R = { level: 'aoi', usable: true };
  const s = areaSignals({ cells: [cell(2015, 1), cell(2015, 2)], harmonized: { R } });
  assert.deepEqual(s.estimate, { months: 0, before2012: 0, fallback: false, lowConfidence: false, afterFit: false, bigFire: false });
  assert.deepEqual(s.nrt, { provisional: false, outageFilled: false });
  assert.deepEqual(s.sparse, { noMedian: false, zeroMedian: false });
  const old = areaSignals({ cells: [cell(2005, 1, { source: { id: 'modis' } }), cell(2015, 1)], harmonized: { R: { level: 'tiles', usable: false } } });
  assert.deepEqual(old.estimate, { months: 1, before2012: 1, fallback: true, lowConfidence: true, afterFit: false, bigFire: false });
  assert.equal(areaSignals({ cells: [cell(2005, 1, { source: { id: 'modis' } })], harmonized: { R, bigFire: true } }).estimate.bigFire, true);
  assert.equal(areaSignals({ cells: [cell(2026, 8, { source: { id: 'modis' } })], harmonized: { R } }).estimate.afterFit, true);
  assert.equal(areaSignals({ cells: [cell(2022, 7, { source: { id: 'noaa20' }, flags: ['estimated', 'viirs-outage-filled'] })], harmonized: { R } }).estimate.months, 0, 'K fill is not R');
});

test('area signals: NRT and outage fill on shown months, sparse baseline on the latest month or a shown flag', () => {
  const R = { level: 'aoi', usable: true };
  assert.equal(areaSignals({ cells: [cell(2026, 9, { provisional: true })], harmonized: { R } }).nrt.provisional, true);
  assert.equal(areaSignals({ cells: [cell(2022, 7, { flags: ['viirs-outage-filled'] })], harmonized: { R } }).nrt.outageFilled, true);
  assert.equal(areaSignals({ cells: [cell(2015, 1, { median: 0 })], harmonized: { R } }).sparse.zeroMedian, true);
  assert.equal(areaSignals({ cells: [cell(2015, 1, { median: null })], harmonized: { R } }).sparse.noMedian, true);
  assert.equal(areaSignals({ cells: [cell(2015, 1, { value: null, median: null })], harmonized: { R } }).sparse.noMedian, false, 'no value, nothing to compare');
  const an = { start: '2015-01', labels: [['sparse-baseline'], []] };
  assert.equal(areaSignals({ cells: [cell(2015, 1), cell(2015, 2)], harmonized: { R }, anomaly: an }).sparse.zeroMedian, true);
  assert.equal(areaSignals({ cells: [cell(2015, 2)], harmonized: { R }, anomaly: an }).sparse.zeroMedian, false, 'flag outside the shown months');
});

test('the result carries the strip selection: fixed, triggered and the rest for the drawer', () => {
  const r = result({ staticRemoved: REMOVED });
  assert.deepEqual(r.caveatView.fixed.map((c) => c.id), ['unit-fire-cell-days', 'detection-limits']);
  assert.equal(r.caveatView.triggered[0].id, 'sources');
  assert.ok(r.caveatView.triggered.length <= 2);
  assert.ok(!r.caveatView.rest.some((c) => c.id === 'unit-fire-cell-days'));
});

test('in Brazil: known from a region\'s country or a Brazil build; the coarse box only for the Amazon example', () => {
  assert.equal(isInBrazil({ country: 'Brazil' }), true);
  assert.equal(isInBrazil({ country: 'Bolivia' }), false);
  assert.equal(isInBrazil({ manifest: { domain: { id: 'ne10m-brazil' } } }), true);
  assert.equal(isInBrazil({ manifest: { domain: { id: 'fixture-box' } } }), false);
  assert.equal(isInBrazil({ manifest: {} }), false, 'a drawn area in a global build is not known');
  assert.equal(nearBrazil({ manifest: {}, bbox: [-58, -16, -52, -10] }), true, 'Mato Grosso drawn');
  assert.equal(nearBrazil({ manifest: {}, bbox: [-58, -26, -56, -24] }), true, 'Paraguay too: coarse');
  assert.equal(nearBrazil({ country: 'Paraguay', manifest: {}, bbox: [-58, -26, -56, -24] }), false);
  assert.equal(nearBrazil({ manifest: {}, bbox: [129, 61, 131, 63] }), false, 'Yakutia');
});

test('countryAt: the country of the region whose box holds the point, settled by the masks when boxes of two countries overlap', async () => {
  const regions = [
    { id: 'BR-MS', country: 'Brazil', bbox: [-58, -24, -50, -17] },
    { id: 'PY-1', country: 'Paraguay', bbox: [-62, -23, -57, -19] },
    { id: 'BR-SP', country: 'Brazil', bbox: [-53, -25, -44, -19] },
  ];
  // Row and column of a 0.1 degree cell from the -180, -90 corner.
  const cell = (lon, lat) => [Math.floor((lon + 180) * 10), Math.floor((lat + 90) * 10)];
  const maskWith = (lon, lat) => { const [x, y] = cell(lon, lat); return { res: 0.1, rows: { [y]: [[x, x]] } }; };
  const asked = [];
  const masks = { 'BR-MS': maskWith(-57.55, -20.55), 'PY-1': maskWith(-57.45, -20.45) };
  const maskOf = async (id) => { asked.push(id); return masks[id]; };
  assert.equal(await countryAt(regions, [-51, -21], maskOf), 'Brazil', 'one country among the boxes');
  assert.deepEqual(asked, [], 'no mask needed when the boxes agree');
  assert.equal(await countryAt(regions, [-57.45, -20.45], maskOf), 'Paraguay', 'overlapping boxes: the mask decides');
  assert.equal(await countryAt(regions, [-57.55, -20.55], maskOf), 'Brazil');
  assert.equal(await countryAt(regions, [-57.95, -20.95], maskOf), null, 'in both boxes, in neither mask');
  assert.equal(await countryAt(regions, [10, 10], maskOf), null, 'no box holds it');
  assert.equal(await countryAt(null, [10, 10], maskOf), null);
  assert.equal(await countryAt(regions, [-57.45, -20.45], async () => { throw new Error('404'); }), null, 'a mask that fails to load counts as not holding it');
});
