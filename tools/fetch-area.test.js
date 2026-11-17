import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { plan, productsByMonth, withType, redact, loadKey, fetchArea, domainBbox, validDate, withCoverage, prune, fileOf, FAMILIES } from './fetch-area.mjs';

const dirs = [];
const tmp = async () => { const d = await mkdtemp(join(tmpdir(), 'pr-area-')); dirs.push(d); return d; };
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

test('plan: 5-day windows, split where SP gives way to NRT and at month ends, never overlapping', () => {
  const w = plan('2026-01-01', '2026-10-31');
  const modis = w.filter((x) => x.family === 'modis');
  assert.deepEqual(modis[0], { family: 'modis', source: 'MODIS_SP', product: 'SP', start: '2026-01-01', end: '2026-01-05', days: 5 });
  assert.deepEqual(modis.find((x) => x.start === '2026-01-31'), { family: 'modis', source: 'MODIS_SP', product: 'SP', start: '2026-01-31', end: '2026-01-31', days: 1 });
  assert.equal(modis.find((x) => x.start === '2026-02-26').days, 3, 'February ends the window');
  for (const x of w) assert.equal(x.start.slice(0, 7), x.end.slice(0, 7));
  const lastSp = modis.filter((x) => x.product === 'SP').at(-1);
  assert.equal(new Date(Date.parse(lastSp.start) + (lastSp.days - 1) * 864e5).toISOString().slice(0, 10), '2026-08-31');
  assert.deepEqual(modis.find((x) => x.product === 'NRT'), { family: 'modis', source: 'MODIS_NRT', product: 'NRT', start: '2026-09-01', end: '2026-09-05', days: 5 });
  for (const f of ['modis', 'viirs-snpp', 'viirs-noaa20']) assert.equal(w.filter((x) => x.family === f).reduce((n, x) => n + x.days, 0), 304);
});

test('productsByMonth: SP months, NRT months and a mixed month', () => {
  const p = productsByMonth(plan('2026-07-15', '2026-09-10'));
  assert.equal(p.modis['2026-07'], 'SP');
  assert.equal(p.modis['2026-09'], 'NRT');
  assert.equal(p['viirs-snpp']['2026-07'], 'SP');
  assert.equal(p['viirs-snpp']['2026-08'], 'NRT');
  assert.equal(productsByMonth(plan('2026-08-25', '2026-09-05')).modis['2026-08'], 'SP');
  assert.equal(productsByMonth(plan('2026-08-25', '2026-09-05')).modis['2026-09'], 'NRT');
  assert.equal(productsByMonth([{ family: 'x', product: 'SP', start: '2026-08-30', days: 1 }, { family: 'x', product: 'NRT', start: '2026-08-31', days: 1 }]).x['2026-08'], 'SP+NRT');
});

test('withType appends a type column of 0', () => {
  assert.equal(withType('a,b\n1,2\n3,4\n'), 'a,b,type\n1,2,0\n3,4,0\n');
});

test('redact and loadKey', async () => {
  assert.equal(redact('GET /abc123/x failed', 'abc123'), 'GET /MAP_KEY/x failed');
  assert.equal(await loadKey({ MAP_KEY: ' k1 ' }), 'k1');
  const d = await tmp();
  await writeFile(join(d, '.env'), 'OTHER=1\nMAP_KEY="k2"\n');
  assert.equal(await loadKey({}, join(d, '.env')), 'k2');
  assert.equal(await loadKey({}, join(d, 'missing')), null);
});

test('domainBbox covers the Brazil outline', async () => {
  const [w, s, e, n] = await domainBbox();
  assert.ok(w < -73.9 && s < -33.7 && e > -28.9 && n > 5.2);
});

const AVAIL = 'data_id,min_date,max_date\nMODIS_NRT,2026-09-01,2026-11-17\nMODIS_SP,2000-11-01,2026-08-31\nVIIRS_NOAA20_SP,2018-04-01,2026-07-31\nVIIRS_SNPP_SP,2012-01-20,2026-07-31\n';
const stub = (log, avail = AVAIL) => async (url) => {
  log.push(url);
  if (url.includes('/data_availability/')) return { ok: true, status: 200, text: async () => avail };
  return { ok: true, status: 200, text: async () => `latitude,longitude,acq_date\n-1,-2,2026-01-01\n` };
};

test('withCoverage takes each SP end date from the availability answer and refuses a missing one', () => {
  const f = withCoverage(AVAIL.replace('VIIRS_SNPP_SP,2012-01-20,2026-07-31', 'VIIRS_SNPP_SP,2012-01-20,2026-09-30'));
  assert.deepEqual(f.map((x) => x.spTo), ['2026-08-31', '2026-09-30', '2026-07-31']);
  assert.throws(() => withCoverage('data_id,min_date,max_date\nMODIS_SP,2000-11-01,2026-08-31\n'), /VIIRS_SNPP_SP/);
});

test('prune deletes only the source-folder CSVs the plan does not name', async () => {
  const out = await tmp();
  const windows = plan('2026-09-01', '2026-09-10');
  for (const rel of [fileOf(windows[0]), 'MODIS_NRT/modis_nrt_2026-09-01.csv', 'VIIRS_SNPP_NRT/x.csv.part', 'VIIRS_SNPP_NRT/notes.txt']) {
    await mkdir(join(out, rel, '..'), { recursive: true });
    await writeFile(join(out, rel), 'x');
  }
  await writeFile(join(out, 'products.json'), '{}');
  assert.deepEqual((await prune(out, windows)).sort(), ['MODIS_NRT/modis_nrt_2026-09-01.csv', 'VIIRS_SNPP_NRT/x.csv.part']);
  assert.ok(existsSync(join(out, fileOf(windows[0]))) && existsSync(join(out, 'products.json')) && existsSync(join(out, 'VIIRS_SNPP_NRT/notes.txt')));
});

test('fetchArea writes one file per window, adds type to NRT, resumes, and the key never lands on disk or in logs', async () => {
  const out = await tmp();
  const urls = [];
  const lines = [];
  const opts = { from: '2026-08-25', to: '2026-09-05', out, bbox: [-74, -34, -28, 6], key: 'SECRETKEY', fetchFn: stub(urls), sleep: async () => {}, log: (l) => lines.push(l) };
  const r = await fetchArea(opts);
  assert.equal(r.windows, 9);
  assert.equal(urls.length, 10, 'availability, then one request per window');
  assert.equal(urls[0], 'https://firms.modaps.eosdis.nasa.gov/api/data_availability/csv/SECRETKEY/ALL');
  assert.ok(urls[1].startsWith('https://firms.modaps.eosdis.nasa.gov/api/area/csv/SECRETKEY/MODIS_SP/-74,-34,-28,6/5/2026-08-25'));
  assert.equal(await readFile(join(out, 'MODIS_SP', 'modis_sp_2026-08-25_2026-08-29.csv'), 'utf8'), 'latitude,longitude,acq_date\n-1,-2,2026-01-01\n');
  assert.equal(await readFile(join(out, 'MODIS_NRT', 'modis_nrt_2026-09-01_2026-09-05.csv'), 'utf8'), 'latitude,longitude,acq_date,type\n-1,-2,2026-01-01,0\n');
  const all = lines.join('\n') + await readFile(join(out, 'products.json'), 'utf8');
  assert.ok(!all.includes('SECRETKEY'));
  urls.length = 0;
  assert.equal((await fetchArea(opts)).fetched, 0);
  assert.equal(urls.length, 1, 'only the availability check');
});

test('fetchArea: when SP catches up, the NRT files for those days are replaced by SP', async () => {
  const out = await tmp();
  const base = { from: '2026-08-01', to: '2026-08-31', out, bbox: [0, 0, 1, 1], key: 'K', sleep: async () => {}, log: () => {} };
  await fetchArea({ ...base, fetchFn: stub([]) });
  assert.ok(existsSync(join(out, 'VIIRS_SNPP_NRT', 'viirs_snpp_nrt_2026-08-01_2026-08-05.csv')));
  const later = AVAIL.replace(/(VIIRS_\w+_SP,[\d-]+),2026-07-31/g, '$1,2026-08-31');
  const r = await fetchArea({ ...base, fetchFn: stub([], later) });
  assert.equal(r.removed, 14, '7 August windows for each VIIRS satellite');
  assert.ok(!existsSync(join(out, 'VIIRS_SNPP_NRT', 'viirs_snpp_nrt_2026-08-01_2026-08-05.csv')));
  assert.ok(existsSync(join(out, 'VIIRS_SNPP_SP', 'viirs_snpp_sp_2026-08-01_2026-08-05.csv')));
  assert.equal(r.products['viirs-snpp']['2026-08'], 'SP');
});

test('fetchArea: an HTTP or non-CSV answer is an error with the key redacted; no key is an error', async () => {
  const out = await tmp();
  const bad = async () => ({ ok: false, status: 403, text: async () => 'Invalid MAP_KEY SECRETKEY' });
  await assert.rejects(fetchArea({ from: '2026-01-01', to: '2026-01-02', out, bbox: [0, 0, 1, 1], key: 'SECRETKEY', fetchFn: bad, sleep: async () => {}, retries: 1 }), (e) => e.message.includes('HTTP 403') && !e.message.includes('SECRETKEY'));
  await assert.rejects(fetchArea({ from: '2026-01-01', to: '2026-01-02', out, bbox: [0, 0, 1, 1], key: null }), /MAP_KEY is not set/);
  const html = async () => ({ ok: true, status: 200, text: async () => 'Exceeding allowed transaction limit' });
  await assert.rejects(fetchArea({ from: '2026-01-01', to: '2026-01-02', out, bbox: [0, 0, 1, 1], key: 'K', fetchFn: html, sleep: async () => {}, retries: 0 }), /answered HTTP 200/);
});

test('validDate accepts only real calendar dates', () => {
  assert.equal(validDate('2026-02-28'), true);
  assert.equal(validDate('2026-02-31'), false);
  assert.equal(validDate('2026-1-01'), false);
  assert.equal(validDate(undefined), false);
});

test('fetchArea refuses a key that is not letters and digits, before any request', async () => {
  const urls = [];
  await assert.rejects(fetchArea({ from: '2026-01-01', to: '2026-01-02', out: await tmp(), bbox: [0, 0, 1, 1], key: '../x', fetchFn: stub(urls) }), /letters and digits/);
  assert.equal(urls.length, 0);
});
