import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DISPLAY_NAMES, appLinkOf, assertSameMask, busiestYearShown, countriesFrom, countriesJson, everyMonthlyMedianZero, latestComparable, peakStable, regionsFrom, createBaseFetch, generate, notesOf, planPages, publishable, usableBox, sitemapXml, slugify, unionMask, withSlugs } from './pages.js';
import { inSentence } from './page-template.js';

test('slugs are ASCII, lowercase, hyphenated, with accents folded', () => {
  assert.equal(slugify('São Paulo'), 'sao-paulo');
  assert.equal(slugify('Sør-Trøndelag'), 'sor-trondelag');
  assert.equal(slugify('Łódź / Straße'), 'lodz-strasse');
  assert.equal(slugify("Côte d'Ivoire"), 'cote-divoire');
  assert.equal(slugify('  New South Wales / Lord Howe Island '), 'new-south-wales-lord-howe-island');
});

test('a collision appends the id to every item that collides, in any order; a name with no Latin letter takes its id', () => {
  const items = [{ id: 'AA-1', name: 'Río' }, { id: 'AA-2', name: 'Rio' }, { id: 'AA-3', name: 'Other' }, { id: 'AA-4', name: '東京' }];
  assert.deepEqual(withSlugs(items).map((x) => x.slug), ['rio-aa-1', 'rio-aa-2', 'other', 'aa-4']);
  assert.deepEqual(withSlugs([...items].reverse()).map((x) => x.slug).reverse(), ['rio-aa-1', 'rio-aa-2', 'other', 'aa-4']);
});

const region = (id, country, cells = 500, name = id) => ({ id, name, country, cells, bbox: [0, 0, 10, 10] });

test('countries: the id is the common prefix; a shared prefix goes to the larger country; small regions get no page', () => {
  const list = countriesFrom([region('US-TX', 'United States'), region('US-CA', 'United States'), region('US-PR1', 'Puerto Rico'), region('US-SM', 'United States', 99)]);
  assert.deepEqual(list.map((c) => [c.id, c.name, c.path]), [['puerto-rico', 'Puerto Rico', '/fires/puerto-rico/'], ['US', 'United States', '/fires/united-states/']]);
  assert.deepEqual(list[1].regions.map((r) => [r.id, r.page, r.path]), [['US-CA', true, '/fires/united-states/us-ca/'], ['US-SM', false, '/fires/united-states/us-sm/'], ['US-TX', true, '/fires/united-states/us-tx/']]);
  const jobs = planPages(list, ['US']);
  assert.deepEqual(jobs[0].meta.children.map((c) => c.name), ['US-CA', 'US-TX']);
  assert.deepEqual(jobs[0].meta.small.map((r) => r.id), ['US-SM']);
  assert.equal(planPages(list).length, 5);
  assert.throws(() => planPages(list, ['US-SM']), /no page for US-SM/);
});

test('the union of masks holds each cell once', () => {
  const a = { bbox: [0, 0, 1, 1], rows: { 900: [[0, 4], [10, 12]] } };
  const b = { bbox: [-2, 0, 0.5, 2], rows: { 900: [[3, 9], [20, 20]], 901: [[1, 1]] } };
  assert.deepEqual(unionMask([a, b]), { res: 0.1, bbox: [-2, 0, 1, 2], rows: { 900: [[0, 12], [20, 20]], 901: [[1, 1]] } });
});

test('a box across 180 deg is not usable: the overview box stands in if it is, else the app home', () => {
  assert.equal(usableBox([-180, 50, 180, 70]), null);
  assert.equal(usableBox([170, 0, -170, 10]), null);
  assert.deepEqual(usableBox([-60, -30, -30, 0]), [-60, -30, -30, 0]);
  const wide = [{ ...region('FJ-N', 'Fiji'), bbox: [-180, -18, -178, -16] }, { ...region('FJ-W', 'Fiji'), bbox: [177, -19, 180, -17] }];
  const list = countriesFrom(wide);
  const of = (boxes) => appLinkOf(planPages(list, ['FJ'], { boxes })[0].meta);
  assert.deepEqual(of(new Map([['Fiji', [170, -20, 180, -10]]])), { href: '/#aoi=bbox:170,-20,180,-10&name=Fiji&view=calendar', approximate: true, home: false });
  assert.deepEqual(of(new Map([['Fiji', [-180, -20, 180, -10]]])), { href: '/', approximate: false, home: true });
});

test('a region the build publishes no mask for opens its box, never #aoi=region', () => {
  const list = countriesFrom([region('AA-1', 'A'), region('AA-2', 'A', 5)]);
  const jobs = planPages(list, null, { published: new Set() });
  assert.equal(appLinkOf(jobs.find((j) => j.id === 'AA-1').meta).href, '/#aoi=bbox:0,0,10,10&name=AA-1&view=calendar');
  assert.equal(jobs.find((j) => j.kind === 'country').meta.small[0].published, false);
});

test('a published mask must equal the computed one', () => {
  const m = { id: 'AA-1', res: 0.1, bbox: [0, 0, 1, 1], rows: { 900: [[0, 4]] } };
  assertSameMask(m, { ...m, name: 'x' });
  assert.throws(() => assertSameMask(m, { ...m, rows: { 900: [[0, 5]] } }), /AA-1 differs/);
  assert.throws(() => assertSameMask(m, undefined), /not in the admin-1 file/);
});

// Harmonized monthly series from `from`, `years` years, `of(year, month)` fire-cell-days each month.
const seriesOf = (from, years, of) => ({ start: `${from}-01`, values: Array.from({ length: years * 12 }, (_, i) => of(from + Math.floor(i / 12), (i % 12) + 1)) });
const typicalOf = (...peaks) => Array.from({ length: 12 }, (_, i) => ({ month: i + 1, median: peaks.includes(i + 1) ? 100 : 1 }));

test('V13 peak: stable when 2012 on agrees within a month and most years top out near it, December next to January', () => {
  const at = (m) => seriesOf(2012, 14, (y, month) => (month === m ? 100 : 1));
  assert.equal(peakStable(at(9), typicalOf(9)), true);
  assert.equal(peakStable(at(10), typicalOf(9)), true);
  assert.equal(peakStable(at(11), typicalOf(9)), false);
  assert.equal(peakStable(at(12), typicalOf(1)), true);
  // The median peak of 2012 on stays in September, but only half of the years top out there.
  const half = seriesOf(2012, 14, (y, month) => (month === 9 ? 100 : month === (y % 2 ? 3 : 9) ? 200 : 1));
  assert.equal(peakStable(half, typicalOf(9)), false);
  assert.equal(peakStable(at(9), Array.from({ length: 12 }, (_, i) => ({ month: i + 1, median: 0 }))), false, 'no peak month, nothing to be stable');
});

test('V13: every monthly median 0 is only that', () => {
  assert.equal(everyMonthlyMedianZero(Array(12).fill({ median: 0 })), true);
  assert.equal(everyMonthlyMedianZero([...Array(11).fill({ median: 0 }), { median: 1 }]), false);
  assert.equal(everyMonthlyMedianZero(Array(12).fill({ median: null })), false);
});

test('V13 busiest year: since 2012, at least 30, 5% ahead of the second, under 20% masked', () => {
  const cells = (totals) => Object.entries(totals).flatMap(([year, t]) => Array.from({ length: 12 }, (_, i) => ({ year: Number(year), value: i ? 0 : t })));
  const shown = (totals, masked = 0) => busiestYearShown(cells(totals), masked);
  assert.deepEqual(shown({ 2004: 900, 2020: 100, 2021: 95 }), { show: true, years: [2020], total: 100 });
  assert.deepEqual(shown({ 2020: 30, 2021: 1 }).show, true);
  assert.deepEqual(shown({ 2020: 29, 2021: 1 }), { show: false, years: [], total: null });
  assert.equal(shown({ 2020: 100, 2021: 96 }).show, false, 'lead under 5%');
  assert.equal(shown({ 2020: 100, 2021: 50 }, 0.19).show, true);
  assert.equal(shown({ 2020: 100, 2021: 50 }, 0.2).show, false);
  assert.equal(shown({ 2020: 100 }).show, false, 'nothing to lead');
  assert.equal(shown({ 2020: 100, 2021: 50 }, null).show, false, 'unknown share with a mask file');
  assert.equal(busiestYearShown(cells({ 2020: 100, 2021: 50 }), null, false).show, true, 'the build has no mask file');
  assert.equal(busiestYearShown([...cells({ 2020: 100, 2021: 50 }), { year: 2022, value: 999 }], 0).years[0], 2020, 'an incomplete year does not compete');
});

test('V13 latest month: compared only from a median of 30 and a difference of 25%', () => {
  assert.equal(latestComparable(75, 100), true);
  assert.equal(latestComparable(125, 100), true);
  assert.equal(latestComparable(76, 100), false);
  assert.equal(latestComparable(100, 30), true);
  assert.equal(latestComparable(100, 29), false);
  assert.equal(latestComparable(null, 100), false);
  assert.equal(latestComparable(100, null), false);
});

test('polygons without an ISO 3166-2 id join their country only: published masks unchanged, no cell twice', () => {
  const box = (w, e, iso, name = iso) => ({ type: 'Feature', properties: { name, country: 'A', iso_3166_2: iso }, geometry: { type: 'Polygon', coordinates: [[[w, 0], [e, 0], [e, 1], [w, 1], [w, 0]]] } });
  const coded = [box(0, 1, 'AA-1')];
  const alone = regionsFrom({ type: 'FeatureCollection', features: coded });
  const both = regionsFrom({ type: 'FeatureCollection', features: [box(0.5, 2, 'AA-X01~'), ...coded] });
  assert.deepEqual(both.regions, alone.regions);
  assert.equal(both.extras.get('A').bbox[0], 1);
  assert.equal(unionMask([...both.regions, both.extras.get('A')]).rows['900'][0].join(), '1800,1819');
  assert.equal(alone.extras.size, 0);
});

test('countries.json lists the country pages by name', () => {
  const models = [{ kind: 'country', name: 'Österreich', path: '/fires/osterreich/' }, { kind: 'region', name: 'B', path: '/fires/a/b/' }, { kind: 'country', name: 'Peru', path: '/fires/peru/' }];
  assert.deepEqual(JSON.parse(countriesJson(models)), { schema: 1, countries: [{ name: 'Österreich', path: '/fires/osterreich/' }, { name: 'Peru', path: '/fires/peru/' }] });
});

test('notes and sitemap', () => {
  assert.match(notesOf(null).zero, /A dash means no comparable data\. Before July 2002/);
  assert.doesNotMatch(notesOf(null).zero, /operating/);
  assert.equal(notesOf('2026-12-09T03:41:14Z').built, 'Built from data generated on 2026-12-09.');
  assert.equal(notesOf(null).built, null);
  assert.match(sitemapXml(['/fires/'], '2026-12-09'), /<loc>https:\/\/primeradiant\.zenus\.systems\/fires\/<\/loc><lastmod>2026-12-09<\/lastmod>/);
});

const reply = (status, body = '') => ({ ok: status < 300, status, text: async () => body });

test('base fetch: maps data/ onto the base, drops chunks, retries a 503, caches within its budget', async () => {
  const seen = [];
  let flaky = 1;
  const io = createBaseFetch({ base: 'https://d.example/', cacheBytes: 1000, backoff: () => 0, fetchFn: async (url) => {
    seen.push(url);
    if (url.endsWith('manifest.json')) return flaky-- > 0 ? reply(503) : reply(200, '{"chunks":{"deg":1},"a":1}');
    return reply(200, JSON.stringify({ pad: 'x'.repeat(600) }));
  } });
  assert.deepEqual(await (await io.fetchFn('data/manifest.json')).json(), { a: 1 });
  assert.deepEqual(seen, ['https://d.example/manifest.json', 'https://d.example/manifest.json']);
  await io.fetchFn('data/v/1/a.json');
  await io.fetchFn('data/v/1/a.json');
  assert.equal(seen.length, 3, 'served from the cache');
  await io.fetchFn('data/v/1/b.json');
  await io.fetchFn('data/v/1/a.json');
  assert.equal(seen.length, 5, 'a was evicted to make room for b');
  assert.equal(io.failure(), null);
});

test('base fetch: never more requests at once than its cap; a missing file is a failure, not retried', async () => {
  let active = 0;
  let max = 0;
  let calls = 0;
  const io = createBaseFetch({ base: 'https://d.example', concurrency: 3, fetchFn: async (url) => {
    calls++;
    max = Math.max(max, ++active);
    await new Promise((r) => setImmediate(r));
    active--;
    return url.endsWith('nope.json') ? reply(404) : reply(200, '{}');
  } });
  await Promise.all(Array.from({ length: 10 }, (_, i) => io.fetchFn(`data/${i}.json`)));
  assert.equal(max, 3);
  assert.equal((await io.fetchFn('data/nope.json')).status, 404);
  assert.equal(calls, 11);
  assert.match(io.failure().message, /nope\.json answered 404/);
});

test('generate refuses to replace a folder that is not a pages folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-notpages-'));
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'x');
  await assert.rejects(generate({ base: 'https://d.example', out: dir, fetchFn: async () => reply(404), log: () => {} }), /not a pages folder/);
  assert.ok(fs.existsSync(path.join(dir, 'keep.txt')));
  fs.rmSync(dir, { recursive: true });
});

test('outdated or abbreviated country names get the current one in name and slug, the old one as an alias', () => {
  const region = (id, country) => ({ id, name: id, country, cells: 500, bbox: [0, 0, 1, 1] });
  const [a, b, c] = countriesFrom([region('SZ-HH', 'Swaziland'), region('MK-01', 'Macedonia'), region('SS-EC', 'S. Sudan')]).sort((x, y) => (x.id < y.id ? -1 : 1));
  assert.deepEqual([a, b, c].map((x) => [x.name, x.path, x.source]), [
    ['North Macedonia', '/fires/north-macedonia/', 'Macedonia'],
    ['South Sudan', '/fires/south-sudan/', 'S. Sudan'],
    ['Eswatini', '/fires/eswatini/', 'Swaziland'],
  ]);
  const jobs = planPages([c], null, { boxes: new Map() });
  assert.equal(jobs.find((j) => j.kind === 'region').meta.country.name, 'Eswatini');
  const models = jobs.filter((j) => j.kind === 'country').map((j) => j.meta);
  assert.deepEqual(JSON.parse(countriesJson(models)).countries, [{ name: 'Eswatini', path: '/fires/eswatini/', aliases: ['Swaziland'] }]);
});

test('the article follows the display names', () => {
  const said = (data) => inSentence(DISPLAY_NAMES[data] ?? data);
  assert.equal(said('The Bahamas'), 'the Bahamas');
  for (const data of ['Republic of Serbia', 'United Republic of Tanzania', 'Federated States of Micronesia', 'Macau S.A.R', 'Guinea Bissau']) assert.equal(said(data), DISPLAY_NAMES[data]);
});

test('the root manifest is read once, however small the cache and whatever asks again', async () => {
  let version = 0;
  const io = createBaseFetch({ base: 'https://data.test', cacheBytes: 1, fetchFn: async (url) => ({ ok: true, status: 200, text: async () => JSON.stringify(url.endsWith('manifest.json') ? { version: ++version } : {}) }) });
  const manifest = async (init) => (await io.fetchFn('data/manifest.json', init)).json();
  await manifest();
  await io.fetchFn('data/a.json');
  await io.fetchFn('data/b.json');
  assert.deepEqual([await manifest(), await manifest({ cache: 'no-store' })], [{ version: 1 }, { version: 1 }]);
});
