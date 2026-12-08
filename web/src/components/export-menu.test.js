import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toCsv } from '../../../core/index.js';
import { areaSlug, csvExport, exportFilename, withRegionLines } from './export-menu.js';
import { regionCsvLines } from '../regions.js';
import { buildResult, csvMeta, sliceSeries } from '../view-data.js';

const fx = (p) => JSON.parse(readFileSync(new URL(`../../../fixtures/${p}`, import.meta.url), 'utf8'));
const manifest = fx('manifest.json');
const tiles = { fine: { x17y13: fx('tiles/0.1/x17y13.json') }, coarse: { x17y13: fx('tiles/1/x17y13.json') } };
const r = buildResult({ bbox: [-10, 40, 0, 50], from: null, to: null, manifest, tiles, domain: fx('domain.json') });
const meta = csvMeta(r, { generated: '2026-11-15' });

test('filename carries the first and last month of the series', () => {
  assert.equal(exportFilename({ start: '2012-08', values: [1, 2, 3] }), 'prime-radiant-2012-08-2012-10.csv');
  assert.equal(exportFilename({ start: '2001-01', values: new Array(310).fill(0) }), 'prime-radiant-2001-01-2026-10.csv');
  assert.equal(exportFilename({ start: '2012-12', values: [1, 2] }, { prefix: 'x', ext: 'txt' }), 'x-2012-12-2013-01.txt');
});

test('calendar export is core.toCsv of the cells on screen, byte for byte', () => {
  const out = csvExport('calendar', { series: r.series, cells: r.cells, meta });
  assert.equal(out.text, toCsv('calendar', r.cells, meta));
  assert.equal(out.filename, 'prime-radiant-2023-01-2023-06.csv');
  assert.match(out.mime, /^text\/csv/);
  assert.match(out.text, /^# unit: fire-cell-days\r\n/);
  assert.match(out.text, /# domain: fixture-box 1\r\n/);
  assert.match(out.text, /\r\n2023,6,\d+(\.\d)?,partial,/, 'the partial last month is labeled');
});

test('sensors export is one long core table with noaa20, under its own filename', () => {
  const s = sliceSeries(r.series, '2023-05', '2023-06');
  const sensors = Object.fromEntries(['modis', 'viirs', 'noaa20'].map((id) => [id, sliceSeries(r.sensors[id], '2023-05', '2023-06')]));
  const out = csvExport('sensors', { series: s, sensors, meta });
  assert.equal(out.filename, 'prime-radiant-sensors-2023-05-2023-06.csv');
  assert.match(out.text, /\r\nyear,month,sensor,value,product\r\n/);
  assert.match(out.text, /\r\n2023,5,noaa20,6,SP\r\n/);
});

test('a formula-looking header value stays inside a # comment line', () => {
  const out = csvExport('calendar', { series: r.series, cells: r.cells, meta: { ...meta, aoi: '=1+1' } });
  assert.match(out.text, /# aoi: =1\+1/, 'a # comment line cannot start a formula');
  assert.ok(!/\r\n=/.test(out.text));
});

test('synthetic data puts its warning on the first line of the CSV, real data is untouched', async () => {
  const { SYNTHETIC_LINE, withSyntheticNote, savedMessage } = await import('./export-menu.js');
  assert.equal(withSyntheticNote('a,b', false), 'a,b');
  assert.equal(withSyntheticNote('a,b', true).split('\r\n')[0], SYNTHETIC_LINE);
  assert.match(SYNTHETIC_LINE, /^# /);
  assert.equal(savedMessage('prime-radiant-2001-01-2026-10.csv'), 'CSV saved: prime-radiant-2001-01-2026-10.csv');
  assert.equal(savedMessage('prime-radiant-2001-01-2026-10.png'), 'Image saved: prime-radiant-2001-01-2026-10.png');
});

test('areaSlug: lowercase, accents stripped, one dash per run of other characters, trimmed, at most 60', () => {
  assert.equal(areaSlug('Kasaï-Oriental, Democratic Republic of the Congo'), 'kasai-oriental-democratic-republic-of-the-congo');
  assert.equal(areaSlug('  São Paulo — (Brazil)!  '), 'sao-paulo-brazil');
  assert.equal(areaSlug('19°S–12°S · 59°W–52°W'), '19-s-12-s-59-w-52-w');
  assert.equal(areaSlug('Côte d’Ivoire'), 'cote-d-ivoire');
  assert.equal(areaSlug('a'.repeat(59) + ' bcd'), 'a'.repeat(59), 'cut at 60, no trailing dash');
  assert.ok(areaSlug('x'.repeat(100)).length === 60);
  for (const x of ['', '—', null, undefined, '東京']) assert.equal(areaSlug(x), '');
});

test('exportFilename puts the area slug before the months, and leaves it out when empty', () => {
  const series = { start: '2012-08', values: [1, 2, 3] };
  assert.equal(exportFilename(series, { area: 'Kasaï-Oriental, Democratic Republic of the Congo', ext: 'png' }), 'prime-radiant-kasai-oriental-democratic-republic-of-the-congo-2012-08-2012-10.png');
  assert.equal(exportFilename(series, { area: '東京' }), 'prime-radiant-2012-08-2012-10.csv');
  assert.equal(csvExport('sensors', { series, sensors: { modis: series, viirs: series, noaa20: series }, meta: { aoi: 'Pará, Brazil', bbox: [0, 0, 1, 1] } }).filename.startsWith('prime-radiant-sensors-para-brazil-2012-08'), true);
});

test('a region adds its area and boundary lines after the bbox line, commas escaped like the rest of the header', () => {
  const text = toCsv('calendar', [], { aoi: 'Mato Grosso, Brazil', bbox: [-61.6, -18, -50.2, -7.4] });
  const out = withRegionLines(text, regionCsvLines({ id: 'BR-MT', name: 'Mato Grosso', country: 'Brazil', cells: 9031, res: 0.1 })).split('\r\n');
  const at = out.findIndex((l) => l.startsWith('# aoi bbox'));
  assert.equal(out[at + 1], '# area: region BR-MT; Mato Grosso; Brazil');
  assert.equal(out[at + 2], '# boundary: 0.1 degree squares; 9031 cells; each square assigned to the region holding its center');
  assert.ok(out.slice(0, at + 3).every((l) => l.startsWith('#')));
});

const HS_FIELDS = ['latitude', 'longitude', 'acq_date', 'acq_time', 'sensor', 'satellite', 'confidence', 'frp', 'daynight', 'type', 'product'];
const HS_INFO = { month: '2026-11', tiles: ['x17y13'], fields: HS_FIELDS, count: 3 };
const hsRow = (lat, lon, product = 'SP') => [lat, lon, '2026-11-03', '0412', 'VIIRS', 'N', 'n', 3.1, 'N', null, product];
const hsDoc = (rows) => ({ schema: 1, month: '2026-11', fields: HS_FIELDS, rows });

test('hotspot export: the area tiles only, the shared provenance header, area lines, the NRT citation only with NRT rows', async () => {
  const { hotspotExport, hotspotFilename, hotspotSavedMessage, noHotspotsMessage } = await import('./export-menu.js');
  const { NRT_CITATION } = await import('../../../core/caveats.js');
  const asked = [];
  const fetchDocs = async (ids) => { asked.push(...ids); return [hsDoc([hsRow(45, -5), hsRow(10, 10)])]; };
  const what = { info: HS_INFO, bbox: [-10, 40, 0, 50], meta: { ...meta, aoi: 'Pará, Brazil' }, areaLines: [['area', 'region BR-PA, Pará']] };
  const out = await hotspotExport(what, { fetchDocs, yieldFn: async () => {} });
  assert.deepEqual(asked, ['x17y13']);
  assert.equal(out.rows, 1);
  assert.equal(out.filename, 'prime-radiant-hotspots-para-brazil-2026-11.csv');
  assert.equal(out.filename, hotspotFilename('2026-11', 'Pará, Brazil'));
  const lines = (await out.blob.text()).split('\r\n');
  const at = lines.findIndex((l) => l.startsWith('# aoi bbox'));
  assert.equal(lines[at + 1], '# area: region BR-PA; Pará');
  for (const k of ['data version', 'generated', 'citation', 'acknowledgment', 'credits', 'rows', 'static sources', 'provisional']) assert.ok(lines.some((l) => l.startsWith(`# ${k}:`)), k);
  for (const k of ['unit', 'method', 'R', 'K', 'caveats']) assert.ok(!lines.some((l) => l.startsWith(`# ${k}:`)), `no ${k} line`);
  assert.ok(!lines.find((l) => l.startsWith('# citation:')).includes('MCD14DL'), 'no NRT products without NRT rows');
  assert.equal(lines[lines.indexOf(HS_FIELDS.join(',')) + 1], '45,-5,2026-11-03,0412,VIIRS,N,n,3.1,N,,SP');

  const nrt = await hotspotExport({ ...what, synthetic: true }, { fetchDocs: async () => [hsDoc([hsRow(45, -5, 'NRT')])], yieldFn: async () => {} });
  const text = await nrt.blob.text();
  assert.match(text.split('\r\n')[0], /^# /, 'synthetic note first');
  assert.ok(text.split('\r\n').find((l) => l.startsWith('# citation:')).includes(NRT_CITATION.replaceAll(',', ';').slice(0, 40)));

  assert.deepEqual(await hotspotExport(what, { fetchDocs: async () => [hsDoc([hsRow(10, 10)])], yieldFn: async () => {} }), { rows: 0 });
  assert.equal(hotspotSavedMessage('f.csv', 12345), 'CSV saved: f.csv, 12,345 rows');
  assert.equal(hotspotSavedMessage('f.csv', 1), 'CSV saved: f.csv, 1 row');
  assert.equal(noHotspotsMessage('2026-11'), 'No hotspots in this area in November 2026.');
});
