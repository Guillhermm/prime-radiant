import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDataSource, tilesNeeded, chunkUrl, bboxChunkFilter, maskChunkFilter, joinChunks, tileUrl, domainUrl, maskedUrl, persistentUrl, dailyShareUrl, excludedUrl, hotspotUrl, overviewUrl, placesUrl, globalUrl, regionUrl, dataSourceConfig, DataSourceError } from './data-source.js';
import { buildGlobalLevel } from '../../pipeline/levels.js';

const bare = (u) => u.split('?')[0];
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('fixtures/manifest.json'));
const domain = JSON.parse(read('fixtures/domain.json'));

// Serves the fixture files by URL; `hook(url, signal)` can delay, fail or record.
const fakeFetch = (hook = async () => {}) => {
  const calls = [];
  const fn = async (url, { signal } = {}) => {
    calls.push(url);
    await hook(url, signal);
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const path = bare(url).replace(/^\.\.\//, '');
    try {
      return { ok: true, status: 200, json: async () => JSON.parse(read(path)) };
    } catch {
      return { ok: false, status: 404, json: async () => ({}) };
    }
  };
  fn.calls = calls;
  return fn;
};
const src = (fetchFn, extra = {}) => createDataSource({ manifestUrl: '../fixtures/manifest.json', root: '../', fetchFn, ...extra });
const BOX = [-10, 40, 0, 50];
const ANTI = [-180, 60, -175, 65];

test('tilesNeeded: the area\'s fine tiles, and every coarse tile that holds part of the domain', () => {
  assert.deepEqual(tilesNeeded(BOX, manifest, domain), { fine: ['x17y13'], coarse: ['x17y13'] });
  assert.deepEqual(tilesNeeded(ANTI, manifest, domain), { fine: ['x0y15'], coarse: ['x17y13'] }, 'x0y15 lies outside the fixture domain');
  assert.deepEqual(tilesNeeded(ANTI, manifest, null).coarse, ['x0y15', 'x17y13'], 'without a domain every tile');
  assert.deepEqual(tilesNeeded([10, 10, 11, 11], manifest, domain).fine, []);
});

test('tilesNeeded: an area core reads at the coarse level needs no fine tile; a bad bbox is a typed error', () => {
  assert.deepEqual(tilesNeeded([-20, 30, 0, 50], manifest, domain).fine, [], '40,000 fine cells, above MAX_FINE_CELLS');
  assert.throws(() => tilesNeeded([1, 5, 2, 0], manifest), (e) => e instanceof DataSourceError && e.kind === 'bbox');
});

test('tileUrl and domainUrl join base_url under the root, or keep an absolute one', () => {
  assert.equal(tileUrl(manifest, 'x17y13', 0.1, '../'), '../fixtures/tiles/0.1/x17y13.json');
  assert.equal(tileUrl(manifest, 'x17y13', 1, '../'), '../fixtures/tiles/1/x17y13.json');
  assert.equal(tileUrl({ ...manifest, base_url: 'https://cdn.example/data' }, 'x1y1', 0.1, '../'), 'https://cdn.example/data/tiles/0.1/x1y1.json');
  assert.equal(domainUrl(manifest, '../'), '../fixtures/domain.json');
  assert.equal(domainUrl({ ...manifest, domain: undefined }), null);
  assert.throws(() => domainUrl({ ...manifest, domain: { ...manifest.domain, file: '../secret.json' } }), (e) => e.kind === 'invalid');
});

test('fixture mode points at /fixtures/', () => {
  assert.equal(dataSourceConfig({ fixtures: true }).manifestUrl, '../fixtures/manifest.json');
  assert.equal(dataSourceConfig().manifestUrl, '../data/manifest.json');
});

test('load returns the validated domain, fine and coarse tiles, and caches them', async () => {
  const f = fakeFetch();
  const ds = src(f);
  const r = await ds.load(BOX);
  assert.deepEqual(Object.keys(r.tiles.fine), ['x17y13']);
  assert.deepEqual(Object.keys(r.tiles.coarse), ['x17y13']);
  assert.deepEqual(r.domain, domain);
  assert.equal(r.manifest.dataVersion, 'fixture-1');
  await ds.load(BOX);
  assert.equal(f.calls.filter((u) => u.includes('x17y13')).length, 2, 'one fine and one coarse fetch');
  assert.equal(f.calls.filter((u) => u.endsWith('manifest.json')).length, 1);
  assert.equal(f.calls.filter((u) => u.endsWith('domain.json')).length, 1);
});

test('a manifest without a domain loads no domain file', async () => {
  const m = { ...manifest, tiles: ['x17y13'], domain: undefined };
  const f = fakeFetch();
  const g = async (url, init) => (bare(url).endsWith('manifest.json') ? { ok: true, json: async () => m } : f(url, init));
  const r = await src(g).load(BOX);
  assert.equal(r.domain, null);
  assert.equal(f.calls.some((u) => u.endsWith('domain.json')), false);
});

test('concurrency is limited', async () => {
  const m = { ...manifest, tiles: Array.from({ length: 6 }, (_, i) => `x${i}y7`), domain: undefined };
  let active = 0;
  let peak = 0;
  const f = async (url) => {
    if (bare(url).endsWith('manifest.json')) return { ok: true, json: async () => m };
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return { ok: true, json: async () => ({ cell: [], month: [], modis: [], viirs: [], noaa20: [] }) };
  };
  const r = await src(f, { concurrency: 2 }).load([-179, -19, -125, -11]);
  assert.deepEqual([r.ids.fine.length, r.ids.coarse.length], [0, 6], 'a 54 degree wide area is read at the coarse level only');
  assert.equal(peak, 2);
});

test('a new load aborts the previous one', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const f = fakeFetch(async (url, signal) => {
    if (url.includes('0.1/x17y13')) await Promise.race([gate, new Promise((r) => signal.addEventListener('abort', r))]);
  });
  const ds = src(f);
  const first = ds.load(BOX);
  await new Promise((r) => setTimeout(r, 5));
  const second = ds.load(ANTI);
  await assert.rejects(first, (e) => e.kind === 'aborted');
  assert.deepEqual((await second).ids.fine, ['x0y15']);
  release();
});

test('typed errors: http, network, parse, invalid tile, invalid domain, invalid manifest', async () => {
  const miss = { ...manifest, tiles: ['x5y5'], domain: undefined };
  const http = (m) => async (url) => (bare(url).endsWith('manifest.json') ? { ok: true, json: async () => m } : { ok: false, status: 404 });
  await assert.rejects(src(http(miss)).load([-130, -40, -120, -30]), (e) => e.kind === 'http' && /404/.test(e.message));

  await assert.rejects(src(async () => { throw new TypeError('offline'); }).load(BOX), (e) => e.kind === 'network');

  await assert.rejects(src(async () => ({ ok: true, json: async () => { throw new SyntaxError('x'); } })).load(BOX), (e) => e.kind === 'parse');

  const serve = (over) => async (url) => ({ ok: true, json: async () => over(url) ?? JSON.parse(read(url.replace(/^\.\.\//, ''))) });
  await assert.rejects(src(serve((u) => (u.includes('tiles/0.1') ? { cell: [1], month: [], modis: [], viirs: [], noaa20: [] } : null))).load(BOX),
    (e) => e.kind === 'invalid' && /0\.1\/x17y13/.test(e.message) && e.errors.length > 0);
  await assert.rejects(src(serve((u) => (bare(u).endsWith('domain.json') ? { rows: { 5000: [] } } : null))).load(BOX), (e) => e.kind === 'invalid' && /domain/.test(e.message));

  await assert.rejects(src(async () => ({ ok: true, json: async () => ({ schema: 2 }) })).load(BOX), (e) => e.kind === 'invalid' && /manifest/.test(e.message));
});

test('a failed tile is not cached', async () => {
  let fail = true;
  const f = fakeFetch(async (url) => { if (fail && url.includes('tiles/')) throw new TypeError('offline'); });
  const ds = src(f);
  await assert.rejects(ds.load(BOX), (e) => e.kind === 'network');
  fail = false;
  assert.deepEqual((await ds.load(BOX)).ids.fine, ['x17y13']);
});

const OVERVIEW = { schema: 1, dataVersion: 'v1', region: null, sensor: 'viirs', year: 2023, res: 1, unit: 'fire-cell-days', partial_months: [], cells: [[-10, 40, 5]], hotspots: [{ bbox: [-10, 40, -9, 41], value: 5 }] };
const withOverview = (body) => {
  const inner = fakeFetch();
  const fn = async (url, opts) => (bare(url).endsWith('overview.json')
    ? (fn.calls.push(url), body === undefined ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => body })
    : inner(url, opts));
  fn.calls = [];
  return fn;
};

test('overview: next to the tiles under base_url, validated, and null on any failure', async () => {
  assert.equal(overviewUrl(manifest, '../'), '../fixtures/overview.json');
  const ok = withOverview(OVERVIEW);
  assert.deepEqual(await src(ok).overview(), OVERVIEW);
  assert.deepEqual(ok.calls, ['../fixtures/overview.json']);
  assert.equal(await src(withOverview(undefined)).overview(), null, 'missing');
  assert.equal(await src(withOverview({ ...OVERVIEW, year: 'last' })).overview(), null, 'invalid');
  assert.equal(await src(async () => { throw new TypeError('offline'); }).overview(), null, 'offline, manifest unreachable');
});

test('fixture mode does not ask for an overview', async () => {
  assert.equal(dataSourceConfig({ fixtures: true }).withOverview, false);
  assert.equal(dataSourceConfig().withOverview, true);
  const f = withOverview(OVERVIEW);
  assert.equal(await src(f, { withOverview: false }).overview(), null);
  assert.deepEqual(f.calls, []);
});

const PLACES = { schema: 1, source: { id: 'test', version: '1' }, entries: [{ name: 'Pantanal', alt: [], kind: 'region', country: null, bbox: [-60.6, -21.4, -54.9, -15.6] }] };
const withPlaces = (body) => {
  const inner = fakeFetch();
  const fn = async (url, opts) => (bare(url).endsWith('places.json')
    ? (fn.calls.push(url), body === undefined ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => body })
    : inner(url, opts));
  fn.calls = [];
  return fn;
};

test('places: next to the tiles, validated, fetched once, and null on any failure', async () => {
  assert.equal(placesUrl(manifest, '../'), '../fixtures/places.json');
  const ok = withPlaces(PLACES);
  const ds = src(ok);
  assert.deepEqual(await ds.places(), PLACES);
  assert.deepEqual(await ds.places(), PLACES);
  assert.deepEqual(ok.calls, ['../fixtures/places.json'], 'cached');
  const missing = withPlaces(undefined);
  const dsMissing = src(missing);
  assert.equal(await dsMissing.places(), null, 'missing');
  assert.equal(await dsMissing.places(), null);
  assert.equal(missing.calls.length, 1, 'a missing file is not asked for again');
  assert.equal(await src(withPlaces({ ...PLACES, schema: 2 })).places(), null, 'invalid');
  assert.equal(await src(async () => { throw new TypeError('offline'); }).places(), null, 'offline');
});

test('fixture mode does not ask for places', async () => {
  assert.equal(dataSourceConfig({ fixtures: true }).withPlaces, false);
  const f = withPlaces(PLACES);
  assert.equal(await src(f, { withPlaces: false }).places(), null);
  assert.deepEqual(f.calls, []);
});

test('domain() hands out the validated domain file, null without one', async () => {
  assert.deepEqual(await src(fakeFetch()).domain(), domain);
  const noDomain = async (url) => (bare(url).endsWith('manifest.json')
    ? { ok: true, status: 200, json: async () => ({ ...manifest, domain: undefined }) }
    : { ok: false, status: 404, json: async () => ({}) });
  assert.equal(await src(noDomain).domain(), null);
});

test('tilesNeeded ringOnly: only the coarse tiles of the ring around the area', () => {
  const m = { ...manifest, tiles: ['x0y15', 'x17y13', 'x35y15', 'x30y5'] };
  assert.deepEqual(tilesNeeded(ANTI, m, null, { ringOnly: true }).coarse, ['x0y15', 'x35y15'], 'the ring wraps across the antimeridian');
  assert.deepEqual(tilesNeeded(ANTI, m, null).coarse, m.tiles);
});

test('global.json next to the tiles: the load carries it and skips the coarse tiles outside the ring', async () => {
  const g = buildGlobalLevel(manifest, { x17y13: JSON.parse(read('fixtures/tiles/1/x17y13.json')) }, domain);
  const m = { ...manifest, tiles: ['x0y15', 'x17y13'] };
  const f = fakeFetch();
  const serve = async (url, init) => {
    if (bare(url).endsWith('manifest.json')) return { ok: true, json: async () => m };
    if (bare(url).endsWith('global.json')) return { ok: true, json: async () => g };
    return f(url, init);
  };
  const r = await src(serve).load(BOX);
  assert.deepEqual(r.global, g);
  assert.deepEqual(Object.keys(r.tiles.coarse), ['x17y13']);
  assert.equal(globalUrl(manifest, '../'), '../fixtures/global.json');
  const without = await src(fakeFetch()).load(BOX);
  assert.equal(without.global, null, 'missing or invalid: null, and every coarse tile');
  const fx = fakeFetch();
  await createDataSource({ ...dataSourceConfig({ fixtures: true }), fetchFn: fx }).load(BOX);
  assert.equal(fx.calls.some((u) => u.endsWith('global.json')), false, 'fixture mode does not ask for it');
});

const MASK = { id: 'BR-MT', res: 0.1, bbox: [-10, 40, -9, 41], rows: { 1300: [[1700, 1709]], 1301: [[1700, 1709]] } };
const withRegion = (file) => {
  const f = fakeFetch();
  const inner = async (url, o) => (bare(url).endsWith('/regions/BR-MT.json') && file !== undefined
    ? (f.calls.push(url), file === 404 ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => file })
    : f(url, o));
  inner.calls = f.calls;
  return inner;
};

test('regionUrl sits under base_url and rejects a malformed id', () => {
  assert.equal(regionUrl(manifest, 'BR-MT', '../'), '../fixtures/regions/BR-MT.json');
  assert.throws(() => regionUrl(manifest, '../x'), (e) => e.kind === 'invalid');
});

test('loadRegion fetches the mask, the tiles at its level that hold it, and the fallback levels\' tiles', async () => {
  const f = withRegion(MASK);
  const r = await src(f).loadRegion('BR-MT');
  assert.equal(r.res, 0.1);
  assert.deepEqual(r.region, MASK);
  assert.equal(r.mask, r.region);
  assert.deepEqual(r.bbox, MASK.bbox);
  assert.deepEqual(Object.keys(r.tiles.fine), ['x17y13']);
  assert.deepEqual(Object.keys(r.tiles.coarse), ['x17y13'], 'the coarse level the fallbacks read');
  assert.equal(r.global, null, 'no global.json in the fixtures');
  assert.ok(f.calls.includes('../fixtures/regions/BR-MT.json'));
  assert.ok(f.calls.includes('../fixtures/tiles/0.1/x17y13.json'));
});

test('loadShape loads a drawn mask through the region path: same tiles, no region file', async () => {
  const f = withRegion(MASK);
  const { id, ...drawn } = MASK;
  const r = await src(f).loadShape(drawn);
  assert.equal(r.mask, drawn);
  assert.deepEqual(r.bbox, MASK.bbox);
  assert.deepEqual([Object.keys(r.tiles.fine), Object.keys(r.tiles.coarse)], [['x17y13'], ['x17y13']]);
  assert.equal(f.calls.some((u) => u.includes('/regions/')), false);
});

test('regionMask returns the cached, validated mask without loading tiles', async () => {
  const f = withRegion(MASK);
  const s = src(f);
  assert.deepEqual(await s.regionMask('BR-MT'), MASK);
  await s.loadRegion('BR-MT');
  assert.equal(f.calls.filter((u) => u.endsWith('/regions/BR-MT.json')).length, 1);
  assert.ok(!f.calls.slice(0, 2).some((u) => u.includes('/tiles/')));
});

test('loadRegion: a missing, malformed or mismatched region file is a typed error', async () => {
  await assert.rejects(src(withRegion(404)).loadRegion('BR-MT'), (e) => e instanceof DataSourceError && e.kind === 'http' && e.status === 404);
  await assert.rejects(src(withRegion({ ...MASK, id: 'BR-SP' })).loadRegion('BR-MT'), (e) => e.kind === 'invalid');
  await assert.rejects(src(withRegion({ ...MASK, res: 0.5 })).loadRegion('BR-MT'), (e) => e.kind === 'invalid');
  await assert.rejects(src(withRegion({ ...MASK, bbox: [1, 2] })).loadRegion('BR-MT'), (e) => e.kind === 'invalid');
  await assert.rejects(src(withRegion({ ...MASK, rows: { 5: [[3, 1]] } })).loadRegion('BR-MT'), (e) => e.kind === 'invalid');
  await assert.rejects(src(fakeFetch()).loadRegion('nope'), (e) => e.kind === 'invalid');
});

const MASKED = { schema: 1, dataVersion: 'fixture-1', sensor: 'viirs', unit: 'fire-cell-days', from: '2012-01', to: '2025-12',
  fine: { res: 0.1, cells: [[1700, 1300, 12]] }, coarse: { res: 1, cells: [[170, 130, 12]] } };
const withMasked = (body) => {
  const masked = { file: 'masked.json', sensor: 'viirs', from: '2012-01', to: '2025-12' };
  const f = fakeFetch();
  const g = async (url, init) => {
    if (bare(url).endsWith('manifest.json')) return { ok: true, json: async () => ({ ...manifest, masked }) };
    if (bare(url).endsWith('masked.json')) { f.calls.push(url); return body === 404 ? { ok: false, status: 404 } : { ok: true, json: async () => body }; }
    return f(url, init);
  };
  g.calls = f.calls;
  return g;
};

test('masked.json (gate V9 rule W): never asked for without a manifest entry; fetched once with one; anything wrong is null', async () => {
  const plain = fakeFetch();
  const r0 = await src(plain).load(BOX);
  assert.equal(r0.staticRemoved, null);
  assert.ok(!plain.calls.some((u) => u.includes('masked')), 'today\'s production manifest has no masked block: no request, so no 404');
  assert.equal(maskedUrl(manifest), null);

  const ok = withMasked(MASKED);
  const ds = src(ok);
  assert.deepEqual((await ds.load(BOX)).staticRemoved, MASKED);
  assert.deepEqual((await ds.load(ANTI)).staticRemoved, MASKED);
  assert.equal(ok.calls.filter((u) => u.endsWith('masked.json')).length, 1, 'cached for the session');
  assert.equal(ok.calls.find((u) => u.endsWith('masked.json')), '../fixtures/masked.json');

  assert.equal((await src(withMasked(404)).load(BOX)).staticRemoved, null);
  assert.equal((await src(withMasked({ ...MASKED, sensor: 'modis' })).load(BOX)).staticRemoved, null, 'invalid file');
  assert.equal((await src(withMasked({ ...MASKED, to: '2024-12' })).load(BOX)).staticRemoved, null, 'window differs from the manifest');
});

const PERSIST = { schema: 1, dataVersion: 'fixture-1', unit: 'fire-cell-days', from: '2022-07', to: '2023-06', rule: 'r',
  series: Array(12).fill('viirs'), cells: [[1755, 1355, 6]] };
const HS_FIELDS = ['latitude', 'longitude', 'acq_date', 'acq_time', 'sensor', 'satellite', 'confidence', 'frp', 'daynight', 'type', 'product'];
const HS = { month: '2026-11', tiles: ['x17y13', 'x0y15'], fields: HS_FIELDS, count: 1 };
const withExtra = (extra, files) => {
  const f = fakeFetch();
  const g = async (url, init) => {
    if (bare(url).endsWith('manifest.json')) return { ok: true, json: async () => ({ ...manifest, ...extra }) };
    const key = Object.keys(files).find((k) => bare(url).endsWith(k));
    if (key) { f.calls.push(url); const body = files[key]; return body === 404 ? { ok: false, status: 404 } : { ok: true, json: async () => body }; }
    return f(url, init);
  };
  g.calls = f.calls;
  return g;
};

test('persistent.json (gate V10 rule P): only with a manifest entry, fetched once, anything wrong is null', async () => {
  const plain = fakeFetch();
  assert.equal((await src(plain).load(BOX)).persistent, null);
  assert.ok(!plain.calls.some((u) => u.includes('persistent')));
  assert.equal(persistentUrl(manifest), null);
  const entry = { persistent: { file: 'persistent.json', from: '2022-07', to: '2023-06', rule: 'r' } };
  const ok = withExtra(entry, { 'persistent.json': PERSIST });
  const ds = src(ok);
  assert.deepEqual((await ds.load(BOX)).persistent, PERSIST);
  assert.deepEqual((await ds.loadShape({ res: 0.1, bbox: [-5, 45, -4, 46], cells: 1, rows: { 1355: [[1755, 1755]] } })).persistent, PERSIST);
  assert.deepEqual(ok.calls.filter((u) => u.endsWith('persistent.json')), ['../fixtures/persistent.json']);
  assert.equal((await src(withExtra(entry, { 'persistent.json': 404 })).load(BOX)).persistent, null);
  assert.equal((await src(withExtra(entry, { 'persistent.json': { ...PERSIST, unit: 'x' } })).load(BOX)).persistent, null, 'invalid');
  assert.equal((await src(withExtra(entry, { 'persistent.json': { ...PERSIST, from: '2022-08', to: '2023-07' } })).load(BOX)).persistent, null, 'other window');
});

test('daily-share.json (gate V12 B): only with a manifest entry, validated, fetched once; a failure is null and tried again', async () => {
  const DS = { schema: 1, dataVersion: 'fixture-1', unit: 'fire-cell-days', sensor: 'viirs', min_years: 5, error_days: [10, 15, 20], expected: 'median', tiles: {} };
  const plain = fakeFetch();
  assert.equal(await src(plain).dailyShare(), null);
  assert.ok(!plain.calls.some((u) => u.includes('daily-share')));
  assert.equal(dailyShareUrl(manifest), null);
  const entry = { daily_share: { file: 'daily-share.json', min_years: 5, error_days: [10, 15, 20], expected: 'median' } };
  const ok = withExtra(entry, { 'daily-share.json': DS });
  const ds = src(ok);
  assert.deepEqual(await ds.dailyShare(), DS);
  assert.deepEqual(await ds.dailyShare(), DS);
  assert.deepEqual(ok.calls.filter((u) => u.endsWith('daily-share.json')), ['../fixtures/daily-share.json']);
  const bad = withExtra(entry, { 'daily-share.json': { ...DS, unit: 'x' } });
  const b = src(bad);
  assert.equal(await b.dailyShare(), null, 'invalid');
  assert.equal(await b.dailyShare(), null);
  assert.ok(bad.calls.filter((u) => u.includes('daily-share.json')).length >= 2, 'not cached after a failure');
  assert.equal(await src(withExtra(entry, { 'daily-share.json': 404 })).dailyShare(), null);
});

test('excluded.json (gate V12 claim C): fetched only for an area read at 1 deg, once, anything wrong is null', async () => {
  const EXC = { schema: 1, dataVersion: manifest.dataVersion, unit: 'fire-cell-days', month0: manifest.month0, months: 6, cells: [[170, 130, 4, { viirs: [[2, 1]] }]],
    world: { modis: Array(6).fill(0), viirs: Array(6).fill(0), noaa20: Array(6).fill(0) } };
  const entry = { excluded: { file: 'excluded.json' } };
  const BIGBOX = [-20, 30, 20, 60];
  assert.equal(excludedUrl(manifest), null);
  const small = withExtra(entry, { 'excluded.json': EXC });
  assert.equal((await src(small).load(BOX)).excluded, null, 'a 0.1 deg read drops the cells itself');
  assert.ok(!small.calls.some((u) => u.includes('excluded')));
  const ok = withExtra(entry, { 'excluded.json': EXC });
  const ds = src(ok);
  assert.deepEqual((await ds.load(BIGBOX)).excluded, EXC);
  await ds.load(BIGBOX);
  assert.deepEqual(ok.calls.filter((u) => u.endsWith('excluded.json')), ['../fixtures/excluded.json']);
  assert.equal((await src(fakeFetch()).load(BIGBOX)).excluded, null, 'no manifest entry');
  assert.equal((await src(withExtra(entry, { 'excluded.json': 404 })).load(BIGBOX)).excluded, null);
  const bad = withExtra(entry, { 'excluded.json': { ...EXC, unit: 'x' } });
  const badDs = src(bad);
  assert.equal((await badDs.load(BIGBOX)).excluded, null, 'invalid');
  assert.equal(bad.calls.filter((u) => u.includes('excluded.json')).length, 2, 'an invalid file is refetched once past the caches');
  await badDs.load(BIGBOX);
  assert.equal(bad.calls.filter((u) => u.includes('excluded.json')).length, 4, 'a failure is not cached: the next load tries again');
});

test('hotspots: the listed tiles asked for, validated against the manifest; a bad tile or no block rejects', async () => {
  assert.equal(hotspotUrl(manifest, 'x17y13', '../'), '../fixtures/hotspots/x17y13.json');
  assert.throws(() => hotspotUrl(manifest, '../x'));
  const tile = { schema: 1, month: '2026-11', fields: HS_FIELDS, rows: [[45, -5, '2026-11-03', '0412', 'viirs', 'SNPP', 'n', 3.1, 'N', null, 'SP']] };
  const f = withExtra({ hotspots: HS }, { 'hotspots/x17y13.json': tile, 'hotspots/x18y13.json': tile });
  assert.deepEqual(await src(f).hotspots(['x17y13', 'x18y13']), [tile], 'x18y13 is not listed: not asked for');
  assert.deepEqual(f.calls.filter((u) => u.includes('hotspots/')), ['../fixtures/hotspots/x17y13.json']);
  await assert.rejects(src(withExtra({ hotspots: HS }, { 'hotspots/x17y13.json': { ...tile, month: '2026-10' } })).hotspots(['x17y13']), (e) => e instanceof DataSourceError && e.kind === 'invalid');
  await assert.rejects(src(withExtra({ hotspots: HS }, { 'hotspots/x17y13.json': 404 })).hotspots(['x17y13']), (e) => e.kind === 'http');
  await assert.rejects(src(fakeFetch()).hotspots(['x17y13']), (e) => e.kind === 'invalid');
});

// 1 deg chunks (manifest.chunks, docs/data.md): the fixtures have four chunks in x17y13 (cells 0, 12, 54, 99 of the
// 1 deg tile); their manifest has no `chunks` (the publish tests start from it), so csrc() adds it.
const chunked = (f) => async (url, init) => (bare(url).endsWith('manifest.json') ? { ok: true, json: async () => ({ ...manifest, chunks: { deg: 1 } }) } : f(url, init));
const csrc = (f) => src(chunked(f));
const chunkUrls = (f) => f.calls.filter((u) => /\/tiles\/0\.1\//.test(u)).map((u) => u.replace(/^.*tiles\/0\.1\//, ''));
const tile = (id, res = 0.1, k) => JSON.parse(read(`fixtures/tiles/${res}/${id}${k === undefined ? '' : `/${k}`}.json`));

test('chunkUrl: tiles/0.1/{id}/{k}.json under the base, a bad index or id throws', () => {
  assert.equal(chunkUrl(manifest, 'x17y13', 54, '../'), '../fixtures/tiles/0.1/x17y13/54.json');
  assert.throws(() => chunkUrl(manifest, 'x17y13', 100), (e) => e.kind === 'invalid');
  assert.throws(() => chunkUrl(manifest, 'x17y13', 1.5), (e) => e.kind === 'invalid');
  assert.throws(() => chunkUrl(manifest, '../x', 1), RangeError);
});

test('bboxChunkFilter: the 1 deg cells a box touches, across tiles and over the antimeridian', () => {
  const keep = (bbox, id, ks) => ks.filter((k) => bboxChunkFilter(bbox)(id, k));
  // x17y13 starts at lon -10, lat 40: k = row * 10 + col.
  assert.deepEqual(keep([-10, 40, 0, 50], 'x17y13', [0, 12, 54, 99]), [0, 12, 54, 99]);
  assert.deepEqual(keep([-9.5, 40.5, -8.5, 41.5], 'x17y13', [0, 1, 10, 11, 12, 54]), [0, 1, 10, 11]);
  assert.deepEqual(keep([-8.5, 41.5, -8.2, 41.8], 'x17y13', [0, 1, 11, 12]), [11]);
  assert.deepEqual(keep([-180, 60, -175, 65], 'x0y15', [0, 4, 5, 9, 99]), [0, 4, 5], 'x0y15 is lon -180..-170, lat 60..70');
  assert.deepEqual(keep([175, 60, -178, 62], 'x0y15', [0, 1, 2, 3, 9]), [0, 1, 2], 'a box over the antimeridian');
});

test('maskChunkFilter: only the 1 deg cells that hold a mask cell', () => {
  const keep = maskChunkFilter({ ...MASK, rows: { 1355: [[1740, 1741]], 1300: [[1700, 1700]] } });
  assert.deepEqual([0, 1, 12, 54, 55, 99].filter((k) => keep('x17y13', k)), [0, 54]);
  assert.equal(keep('x0y15', 0), false);
});

test('joinChunks: columns concatenated in the tile format', () => {
  const j = joinChunks([tile('x17y13', 0.1, 0), tile('x17y13', 0.1, 12)]);
  assert.deepEqual(Object.keys(j), ['cell', 'month', 'modis', 'viirs', 'noaa20']);
  assert.deepEqual(j.cell, [...tile('x17y13', 0.1, 0).cell, ...tile('x17y13', 0.1, 12).cell]);
  assert.deepEqual(joinChunks([]), { cell: [], month: [], modis: [], viirs: [], noaa20: [] });
});

test('chunks: a box loads the 1 deg tiles first, then only the chunks it touches, joined into one fine tile', async () => {
  const f = fakeFetch();
  const r = await csrc(f).load([-9.5, 40.5, -8.5, 41.5]);
  assert.deepEqual(chunkUrls(f), ['x17y13/0.json'], 'the 1 deg tile of the area holds cells 0, 12, 54, 99; the box touches cell 0');
  assert.ok(f.calls.indexOf('../fixtures/tiles/1/x17y13.json') < f.calls.indexOf('../fixtures/tiles/0.1/x17y13/0.json'));
  assert.deepEqual(r.tiles.fine.x17y13, tile('x17y13', 0.1, 0));
  assert.deepEqual(r.tiles.coarse.x17y13, tile('x17y13', 1));
  const all = await csrc(fakeFetch()).load(BOX);
  assert.deepEqual(all.tiles.fine.x17y13.cell.slice().sort((a, b) => a - b), tile('x17y13').cell.slice().sort((a, b) => a - b), 'the whole box joins to the whole tile');
});

test('chunks: joined tiles read like the flat tile in core, for a box and for a mask', async () => {
  const { seriesForAoi } = await import('../../core/index.js');
  const flatSource = (f) => src(f);
  for (const bbox of [BOX, [-9.5, 40.5, -8.5, 41.5], [-10, 40, -9, 41]]) {
    const a = await csrc(fakeFetch()).load(bbox);
    const b = await flatSource(fakeFetch()).load(bbox);
    assert.deepEqual(seriesForAoi(bbox, a.tiles, manifest, { domain }), seriesForAoi(bbox, b.tiles, manifest, { domain }));
  }
  const a = await csrc(withRegion(MASK)).loadRegion('BR-MT');
  const b = await flatSource(withRegion(MASK)).loadRegion('BR-MT');
  assert.deepEqual(seriesForAoi(MASK.bbox, a.tiles, manifest, { domain, mask: MASK }), seriesForAoi(MASK.bbox, b.tiles, manifest, { domain, mask: MASK }));
});

test('chunks: a region or a drawn shape loads the chunks its mask touches, and the tiles and ring levels stay at 1 deg', async () => {
  const wide = { ...MASK, rows: { 1300: [[1700, 1700]], 1355: [[1740, 1740]] }, bbox: [-10, 40, 0, 46] };
  for (const run of [(s) => s.loadRegion('BR-MT'), (s) => s.loadShape({ ...wide, id: undefined })]) {
    const f = withRegion(wide);
    const r = await run(csrc(f));
    assert.deepEqual(chunkUrls(f).sort(), ['x17y13/0.json', 'x17y13/54.json']);
    assert.deepEqual(Object.keys(r.tiles.coarse), ['x17y13'], 'the 1 deg tile the tiles and ring levels read is loaded whole');
    assert.deepEqual(r.tiles.coarse.x17y13, tile('x17y13', 1));
  }
});

test('chunks: with global.json the ring still holds the area\'s own tile, so its 1 deg tile is loaded', () => {
  const need = tilesNeeded([-9.5, 40.5, -8.5, 41.5], manifest, domain, { ringOnly: true });
  assert.ok(need.coarse.includes('x17y13') && need.fine.includes('x17y13'));
});

test('chunks: an area at a tile with no 1 deg cell in reach loads no chunk and an empty tile, never a missing one', async () => {
  const f = fakeFetch();
  const r = await csrc(f).load([-3, 48, -2, 49]);
  assert.deepEqual(chunkUrls(f), []);
  assert.deepEqual(r.tiles.fine.x17y13, joinChunks([]));
});

test('chunks: a 404 on a chunk the 1 deg tile lists is an http error, never zeros, and is not cached', async () => {
  const f = fakeFetch();
  let broken = true;
  const g = async (url, init) => (broken && bare(url).endsWith('x17y13/12.json') ? (f.calls.push(url), { ok: false, status: 404, json: async () => ({}) }) : f(url, init));
  const s = csrc(g);
  await assert.rejects(s.load(BOX), (e) => e instanceof DataSourceError && e.kind === 'http' && e.status === 404 && e.url.endsWith('x17y13/12.json'));
  broken = false;
  const r = await s.load(BOX);
  assert.equal(r.tiles.fine.x17y13.cell.length, tile('x17y13').cell.length);
});

test('chunks: an invalid chunk is rejected by validateTile', async () => {
  const f = fakeFetch();
  const g = async (url, init) => (bare(url).endsWith('x17y13/12.json') ? { ok: true, status: 200, json: async () => ({ ...tile('x17y13', 0.1, 12), cell: [1e9, 1e9, 1e9, 1e9, 1e9] }) } : f(url, init));
  await assert.rejects(csrc(g).load(BOX), (e) => e.kind === 'invalid' && /x17y13\/12/.test(e.message));
});

test('without manifest.chunks the whole 10 deg fine tile loads, as before', async () => {
  const f = fakeFetch();
  const r = await src(f).load([-9.5, 40.5, -8.5, 41.5]);
  assert.deepEqual(chunkUrls(f), ['x17y13.json']);
  assert.deepEqual(r.tiles.fine.x17y13, tile('x17y13'));
});

test('chunks: at the antimeridian, for boxes and a mask across tiles, x0y15 read from its chunks equals the flat tile', async () => {
  const { seriesForAoi } = await import('../../core/index.js');
  const { coarsen, chunksOf } = await import('../../pipeline/write-tiles.js');
  // The fixtures have no 1 deg tile or chunks for x0y15 (cells 0, 99, 9999: chunks 0, 9, 99); build them with the pipeline's rule.
  const fine = tile('x0y15');
  const built = { 'tiles/1/x0y15.json': coarsen(fine, { modis: [0, 5], viirs: [2, 5], noaa20: [4, 5] }) };
  for (const [k, t] of chunksOf(fine)) built[`tiles/0.1/x0y15/${k}.json`] = t;
  const withX0 = (base) => {
    const g = async (url, init) => {
      const hit = Object.keys(built).find((p) => bare(url).endsWith(`fixtures/${p}`));
      if (!hit) return base(url, init);
      base.calls.push(url);
      return { ok: true, status: 200, json: async () => built[hit] };
    };
    g.calls = base.calls;
    return g;
  };
  for (const bbox of [ANTI, [175, 60, -170, 70], [179.5, 60, -179.95, 60.15]]) {
    const f = withX0(fakeFetch());
    const a = await csrc(f).load(bbox);
    const b = await src(fakeFetch()).load(bbox);
    assert.ok(chunkUrls(f).every((u) => u.startsWith('x0y15/')) && chunkUrls(f).length > 0, `${bbox}: chunks of x0y15 only`);
    // No domain: x0y15 lies outside the fixture domain, which would make every value null on both sides.
    const got = seriesForAoi(bbox, a.tiles, manifest);
    assert.deepEqual(got, seriesForAoi(bbox, b.tiles, manifest), `${bbox}`);
    assert.ok(got.modis.values.some((v) => v > 0), `${bbox}: not a trivial match`);
  }
  const f = withX0(fakeFetch());
  assert.deepEqual((await csrc(f).load([179.5, 60, -179.95, 60.15])) && chunkUrls(f), ['x0y15/0.json'], 'a sliver over the antimeridian reads chunk 0 only');
  // A region bbox cannot wrap, so this mask runs from the antimeridian's east side to x17y13, across tiles.
  const span = { id: 'BR-MT', res: 0.1, bbox: [-180, 40, 0, 70], rows: { 1500: [[0, 0], [99, 99]], 1599: [[99, 99]], 1300: [[1700, 1700]], 1355: [[1740, 1740]] } };
  const mf = withX0(withRegion(span));
  const ma = await csrc(mf).loadRegion('BR-MT');
  const mb = await src(withRegion(span)).loadRegion('BR-MT');
  assert.deepEqual(chunkUrls(mf).sort(), ['x0y15/0.json', 'x0y15/9.json', 'x0y15/99.json', 'x17y13/0.json', 'x17y13/54.json']);
  assert.deepEqual(seriesForAoi(span.bbox, ma.tiles, manifest, { mask: span }), seriesForAoi(span.bbox, mb.tiles, manifest, { mask: span }));
});

// A fetch that answers `bodies[i]` ({status, text}) for each call to the one URL under test, else the fixtures.
const flaky = (target, bodies) => {
  const base = fakeFetch();
  const seen = [];
  const fn = async (url, init = {}) => {
    if (!url.startsWith(target)) return base(url, init);
    const b = bodies[Math.min(seen.length, bodies.length - 1)];
    seen.push({ url, init });
    return { ok: b.status === 200, status: b.status, json: async () => JSON.parse(b.text) };
  };
  fn.seen = seen;
  return fn;
};
const probe = fakeFetch();
await src(probe).load(BOX);
const FIRST = probe.calls.find((u) => /tiles\/0\.1\//.test(u));
const good = { status: 200, text: read(FIRST.replace(/^\.\.\//, '')) };

test('an empty body is refetched once with a cache-busting query and no-store, then used', async () => {
  const fx = flaky(FIRST, [{ status: 200, text: '' }, good]);
  await src(fx).load(BOX);
  assert.equal(fx.seen.length, 2);
  assert.equal(fx.seen[0].url, FIRST);
  assert.match(fx.seen[1].url, /\?r=\d+$/);
  assert.equal(fx.seen[1].init.cache, 'no-store');
});

test('a file bad twice fails with its URL, never as zeros', async () => {
  const fx = flaky(FIRST, [{ status: 200, text: '' }]);
  await assert.rejects(src(fx).load(BOX), (e) => e.kind === 'parse' && e.url === FIRST && e.message.includes(FIRST) && !/\?r=/.test(e.message));
  assert.equal(fx.seen.length, 2);
});

test('a 404 is not retried', async () => {
  const fx = flaky(FIRST, [{ status: 404, text: '' }]);
  await assert.rejects(src(fx).load(BOX), (e) => e.kind === 'http' && e.status === 404);
  assert.equal(fx.seen.length, 1);
});

test('a body that fails validation is refetched once, then used', async () => {
  const fx = flaky(FIRST, [{ status: 200, text: '{"cell":[1]}' }, good]);
  await src(fx).load(BOX);
  assert.equal(fx.seen.length, 2);
  assert.equal(fx.seen[1].init.cache, 'no-store');
});

test('a network error is not retried', async () => {
  const base = fakeFetch();
  let tries = 0;
  const g = async (url, init) => (url.startsWith(FIRST) ? (tries++, Promise.reject(new TypeError('offline'))) : base(url, init));
  await assert.rejects(src(g).load(BOX), (e) => e.kind === 'network');
  assert.equal(tries, 1);
});
