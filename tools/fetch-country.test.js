import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countryFiles, fetchAll, latestYear } from './fetch-country.mjs';

const dirs = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

test('brazil scope: the file list matches docs/data.md: MODIS from 2000, S-NPP from 2012, NOAA-20 from 2018', () => {
  const files = countryFiles(2025, 'brazil');
  assert.equal(files.length, 26 + 14 + 8);
  assert.deepEqual(files[0], { url: 'https://firms.modaps.eosdis.nasa.gov/data/country/modis/2000/modis_2000_Brazil.csv', name: 'modis_2000_Brazil.csv' });
  assert.ok(files.some((f) => f.url.endsWith('/viirs-jpss1/2018/viirs-jpss1_2018_Brazil.csv')));
  assert.ok(!files.some((f) => f.name === 'viirs-snpp_2011_Brazil.csv'));
});

test('global scope, the default: the 48 yearly all-countries zips, same years per sensor', () => {
  const files = countryFiles(2025);
  assert.equal(files.length, 48);
  assert.deepEqual(files[0], { url: 'https://firms.modaps.eosdis.nasa.gov/data/country/zips/modis_2000_all_countries.zip', name: 'modis_2000_all_countries.zip' });
  assert.ok(files.some((f) => f.name === 'viirs-jpss1_2025_all_countries.zip'));
});

test('downloads what is missing, keeps what is there, and fails on an HTTP error', async () => {
  const out = await mkdtemp(join(tmpdir(), 'pr-country-'));
  dirs.push(out);
  await writeFile(join(out, 'modis_2000_Brazil.csv'), 'kept');
  const asked = [];
  const ok = async (url) => { asked.push(url); return { ok: true, status: 200, body: new Response('latitude,longitude\n').body }; };
  await fetchAll({ out, to: 2018, scope: 'brazil', fetchFn: ok, log: () => {} });
  assert.equal(asked.length, countryFiles(2018, 'brazil').length - 1, 'the existing file is not fetched again');
  assert.equal(await readFile(join(out, 'modis_2000_Brazil.csv'), 'utf8'), 'kept');
  assert.ok(!(await readdir(out)).some((f) => f.endsWith('.part')));
  const out2 = await mkdtemp(join(tmpdir(), 'pr-country-'));
  dirs.push(out2);
  await assert.rejects(fetchAll({ out: out2, to: 2018, scope: 'brazil', fetchFn: async () => ({ ok: false, status: 404 }), log: () => {} }), /HTTP 404/);
});

const published = (upTo) => async (url, opts) => {
  assert.equal(opts.method, 'HEAD');
  const year = Number(url.match(/_(\d{4})_/)[1]);
  return { ok: year <= upTo, status: year <= upTo ? 200 : 404 };
};

test('latestYear walks down from the current year to the newest published one', async () => {
  const now = new Date('2028-02-10T00:00:00Z');
  assert.equal(await latestYear({ scope: 'global', now, fetchFn: published(2026) }), 2026, 'zip late by a year');
  assert.equal(await latestYear({ scope: 'global', now, fetchFn: published(2028) }), 2028);
  assert.equal(await latestYear({ scope: 'brazil', now: new Date('2027-01-05T00:00:00Z'), fetchFn: published(2025) }), 2025, 'brazil scope')
  assert.equal(await latestYear({ now: new Date('2027-01-05T00:00:00Z'), fetchFn: published(2025) }), 2025, 'default scope');
});

test('latestYear needs every sensor: a year with one file missing is not published', async () => {
  const fetchFn = async (url) => ({ ok: !url.includes('viirs-jpss1_2026'), status: url.includes('viirs-jpss1_2026') ? 404 : 200 });
  assert.equal(await latestYear({ scope: 'global', now: new Date('2026-12-08T00:00:00Z'), fetchFn }), 2025);
});

test('latestYear fails loudly on anything but 200 or 404, and when nothing is published', async () => {
  const now = new Date('2026-12-08T00:00:00Z');
  await assert.rejects(latestYear({ now, fetchFn: async () => ({ ok: false, status: 503 }) }), /HTTP 503/);
  await assert.rejects(latestYear({ now, fetchFn: published(2000) }), /no year/);
});
