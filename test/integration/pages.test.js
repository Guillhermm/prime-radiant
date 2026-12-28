// The fire pages end to end over a small published build: the numbers are those the app's own path
// gives for the same area, and a missing or repeated input fails the run.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeOverview } from '../../pipeline/overview.js';
import { writeGlobalLevel } from '../../pipeline/levels.js';
import { countriesFrom, generate, loadResult, pageModel, planPages, unionMask } from '../../pipeline/pages.js';
import { createDataSource } from '../../web/src/data-source.js';
import { buildResult } from '../../web/src/view-data.js';
import { binClass } from '../../web/src/bins.js';

const fixtures = new URL('../../fixtures/', import.meta.url).pathname;
const split = JSON.parse(fs.readFileSync(path.join(fixtures, 'regions', 'split.geojson'), 'utf8'));
const BASE = 'https://data.example';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-pages-int-'));
const build = path.join(tmp, 'build');
const put = (rel, v) => { fs.mkdirSync(path.dirname(path.join(build, rel)), { recursive: true }); fs.writeFileSync(path.join(build, rel), JSON.stringify(v)); };
// The published layout: <base>/manifest.json, everything else under <base>/v/<dataVersion>/.
const fetchFn = async (url) => {
  const rel = String(url).replace(/^(https:\/\/data\.example\/|data\/)/, '').replace(/^v\/reg-1\//, '').split('?')[0];
  const file = path.join(build, rel);
  const found = fs.existsSync(file);
  const text = found ? fs.readFileSync(file, 'utf8') : '';
  return { ok: found, status: found ? 200 : 404, text: async () => text, json: async () => JSON.parse(text) };
};

let overview;
before(() => {
  // Tile x17y13 (lon -10..0, lat 40..50): [row, col, month index, viirs]; cols 0..49 are the west half.
  const records = [[5, 3, 0, 4], [5, 3, 11, 6], [7, 49, 5, 2], [20, 50, 3, 9], [99, 99, 11, 1], [5, 3, 23, 12], [20, 50, 15, 3]];
  const nulls = records.map(() => null);
  const fine = { cell: records.map((r) => r[0] * 100 + r[1]), month: records.map((r) => r[2]), viirs: records.map((r) => r[3]), noaa20: nulls, modis: records.map(() => 1) };
  const coarse = { cell: records.map((r) => Math.floor(r[0] / 10) * 10 + Math.floor(r[1] / 10)), month: fine.month, viirs: fine.viirs, noaa20: nulls, modis: fine.modis };
  const { citation, satellites, caveats, acquisition_days } = JSON.parse(fs.readFileSync(path.join(fixtures, 'manifest.json'), 'utf8'));
  put('manifest.json', {
    citation, satellites, caveats, acquisition_days, schema: 1, dataVersion: 'reg-1', generated_at: '2026-01-05T00:00:00Z', base_url: 'data/v/reg-1/', month0: '2024-01', last_month: '2025-12', granularity: 'month',
    grid: { res: 0.1, tile_deg: 10, coarse_res: 1 },
    coverage: { modis: ['2024-01', '2025-12'], viirs: ['2024-01', '2025-12'], noaa20: null }, partial_months: { modis: [], viirs: [], noaa20: [] }, tiles: ['x17y13'],
  });
  put('tiles/0.1/x17y13.json', fine);
  put('tiles/1/x17y13.json', coarse);
  writeGlobalLevel(build);
  overview = writeOverview(build, null, null, split);
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const appSource = () => createDataSource({ manifestUrl: 'data/manifest.json', withPlaces: false, fetchFn });
// The image renderer needs Chrome (pipeline/page-image.test.js covers it): a stand-in writes the files.
const shareImages = async (models, fileOf) => new Set(models.map((m) => { fs.mkdirSync(path.dirname(fileOf(m)), { recursive: true }); fs.writeFileSync(fileOf(m), 'png'); return m.path; }));
const run = (out, more = {}) => generate({ base: BASE, out, admin1: split, fetchFn, log: () => {}, shareImages, ...more });

test('writes the index, the country, its regions and the sitemap', async () => {
  const out = path.join(tmp, 'pages');
  const r = await run(out);
  assert.deepEqual(r.pages.map((p) => p.path).sort(), ['/fires/fixtureland/', '/fires/fixtureland/east-half/', '/fires/fixtureland/west-half/']);
  for (const f of ['index.html', 'sitemap.xml', 'fixtureland/index.html', 'fixtureland/west-half/index.html', 'fixtureland/share.png', 'fixtureland/west-half/share.png']) assert.ok(fs.existsSync(path.join(out, f)), f);
  assert.equal(fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8').match(/<loc>/g).length, 4);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'countries.json'), 'utf8')), { schema: 1, countries: [{ name: 'Fixtureland', path: '/fires/fixtureland/' }] });
  assert.ok(!fs.existsSync(path.join(out, 'PARTIAL')));
  assert.match(fs.readFileSync(path.join(out, 'fixtureland/west-half/index.html'), 'utf8'), /aoi=region:FX-W&amp;view=calendar/);
  assert.match(fs.readFileSync(path.join(out, 'fixtureland/west-half/index.html'), 'utf8'), /og:image" content="https:\/\/primeradiant\.zenus\.systems\/fires\/fixtureland\/west-half\/share\.png"/);
  await run(out);
  assert.ok(!fs.existsSync(`${out}.tmp`), 'a second run replaces the folder');
});

test('a region page carries the numbers the app shows for #aoi=region:<id>', async () => {
  const d = await appSource().loadRegion('FX-W');
  const app = buildResult({ ...d, from: '2024-01', to: '2025-12', country: 'Fixtureland' });
  const jobs = planPages(countriesFrom(overview.regions));
  const job = jobs.find((j) => j.id === 'FX-W');
  const m = pageModel(await loadResult(appSource(), { id: 'FX-W', country: 'Fixtureland' }), job.meta);
  assert.deepEqual(m.months.map((c) => [c.year, c.month, c.value]), app.cells.map((c) => [c.year, c.month, c.value]));
  assert.deepEqual(m.typical, app.typical);
  assert.equal(m.aoiKm2, app.aoiKm2);
  assert.deepEqual(m.months.map((c) => c.bin), app.cells.map((c) => binClass(c.value, app.aoiKm2)));
  assert.equal(m.latest.median, app.cells.at(-1).median ?? null);
  assert.equal(m.latest.comparable, false);
  assert.equal(m.latest.compare, null);
  assert.ok(!('sentence' in m.latest), 'no rank');
  assert.equal(m.months.reduce((a, c) => a + (c.value ?? 0), 0), app.kpis.total);
  assert.deepEqual(m.record, { from: '2024-01', to: '2025-12' });
  assert.deepEqual(JSON.parse(JSON.stringify(m)), m, 'plain JSON');
});

test('a country page is the union of its regions, each cell once', async () => {
  const source = appSource();
  const mask = unionMask(await Promise.all(['FX-E', 'FX-W'].map((id) => source.regionMask(id))));
  const whole = await loadResult(source, { mask, country: 'Fixtureland' });
  const parts = await Promise.all(['FX-E', 'FX-W'].map((id) => loadResult(appSource(), { id, country: 'Fixtureland' })));
  assert.equal(whole.kpis.total, parts.reduce((a, p) => a + p.kpis.total, 0));
});

test('a region with no fire in the overview year is not published, yet it has a page and counts in its country', async () => {
  const north = { type: 'Feature', properties: { name: 'North', country: 'Fixtureland', iso_3166_2: 'FX-N' }, geometry: { type: 'Polygon', coordinates: [[[-10, 50], [0, 50], [0, 52], [-10, 52], [-10, 50]]] } };
  const admin1 = { ...split, features: [...split.features, north] };
  assert.ok(!fs.existsSync(path.join(build, 'regions', 'FX-N.json')));
  const out = path.join(tmp, 'north');
  const r = await run(out, { admin1 });
  assert.ok(r.pages.some((p) => p.id === 'FX-N'));
  const html = fs.readFileSync(path.join(out, 'fixtureland/north/index.html'), 'utf8');
  assert.doesNotMatch(html, /aoi=region:FX-N/);
  assert.match(fs.readFileSync(path.join(out, 'fixtureland/index.html'), 'utf8'), /href="\/fires\/fixtureland\/north\/"/);
});

test('a published mask that differs from the admin-1 file fails the run', async () => {
  const admin1 = structuredClone(split);
  admin1.features[0].geometry.coordinates[0] = [[-10, 40], [-6, 40], [-6, 50], [-10, 50], [-10, 40]];
  await assert.rejects(run(path.join(tmp, 'other'), { admin1 }), /differs from the one computed/);
});

test('--only writes the listed pages', async () => {
  const out = path.join(tmp, 'only');
  assert.deepEqual((await run(out, { only: ['FX-E'] })).pages.map((p) => p.id), ['FX-E']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'countries.json'), 'utf8')).countries, [], 'only the pages generated');
  assert.ok(fs.existsSync(path.join(out, 'PARTIAL')));
});

test('a missing file or a region listed twice fails the run and leaves no output', async () => {
  const out = path.join(tmp, 'failed');
  for (const rel of ['global.json', 'regions/FX-W.json', 'tiles/0.1/x17y13.json']) {
    const file = path.join(build, rel);
    fs.renameSync(file, `${file}.gone`);
    await assert.rejects(run(out), /answered 404/, rel);
    fs.renameSync(`${file}.gone`, file);
    assert.ok(!fs.existsSync(out), rel);
  }
  const text = fs.readFileSync(path.join(build, 'overview.json'), 'utf8');
  put('overview.json', { ...overview, regions: [...overview.regions, overview.regions[0]] });
  await assert.rejects(run(out), /twice|overview/);
  fs.writeFileSync(path.join(build, 'overview.json'), text);
});

test('a failed page names the place, the URL and the reason', async () => {
  const broken = async (url) => (url.includes('/tiles/') ? { ok: false, status: 404 } : fetchFn(url));
  await assert.rejects(run(path.join(tmp, 'broken'), { fetchFn: broken }),
    /^Error: pages: \S+ \(\/fires\/\S+\): http\S+\/tiles\/\S+ answered 404$/);
});

test('required share images that are not rendered fail the run and leave no output', async () => {
  const out = path.join(tmp, 'no-images');
  await assert.rejects(run(out, { requireImages: true, shareImages: async () => new Set() }), /share images were not rendered/);
  assert.ok(!fs.existsSync(out));
});

test('a mask file that does not validate fails the run', async () => {
  const fetchBad = async (url) => (url.endsWith('/masked.json') || url.endsWith('/persistent.json') ? { ok: true, status: 200, text: async () => '{}' } : fetchFn(url));
  const manifest = JSON.parse(fs.readFileSync(path.join(build, 'manifest.json'), 'utf8'));
  if (!manifest.masked && !manifest.persistent) put('manifest.json', { ...manifest, masked: { file: 'masked.json', sensor: 'viirs', from: '2012-02', to: '2021-12' } });
  await assert.rejects(run(path.join(tmp, 'bad-mask'), { fetchFn: fetchBad }), /(masked|persistent)\.json missing or invalid/);
  put('manifest.json', manifest);
});
