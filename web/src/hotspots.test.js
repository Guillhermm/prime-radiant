import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIRMS_ARCHIVE_URL, HOTSPOT_FIELDS, areaTest, hotspotCsv, hotspotLabel, hotspotNotes, hotspotTileErrors, hotspotTileIds, metaLine, monthLabel, provenanceLines } from './hotspots.js';

const INFO = { month: '2026-11', tiles: ['x17y13', 'x18y13', 'x0y15', 'x35y15'], fields: HOTSPOT_FIELDS, count: 5 };
const row = (lat, lon, extra = {}) => {
  const r = { latitude: lat, longitude: lon, acq_date: '2026-11-03', acq_time: '0412', sensor: 'VIIRS', satellite: 'N20', confidence: 'n', frp: 3.1, daynight: 'N', type: null, product: 'SP', ...extra };
  return HOTSPOT_FIELDS.map((f) => r[f]);
};
const doc = (rows) => ({ schema: 1, month: '2026-11', fields: HOTSPOT_FIELDS, rows });
const csvText = (out) => out.parts.join('');

test('labels: the month in words, null without hotspot rows; the archive link is the FIRMS download page', () => {
  assert.equal(monthLabel('2026-11'), 'November 2026');
  assert.equal(hotspotLabel(INFO), 'Hotspots, November 2026 (CSV)');
  assert.equal(hotspotLabel(null), null);
  assert.equal(hotspotLabel({}), null);
  assert.equal(FIRMS_ARCHIVE_URL, 'https://firms.modaps.eosdis.nasa.gov/download/');
});

test('hotspotTileIds: only the listed tiles the area touches, a mask by its own bbox, across the antimeridian', () => {
  assert.deepEqual(hotspotTileIds(INFO, { bbox: [-10, 40, 0, 50] }), ['x17y13']);
  assert.deepEqual(hotspotTileIds(INFO, { bbox: [-5, 40, 5, 45] }), ['x17y13', 'x18y13']);
  assert.deepEqual(hotspotTileIds(INFO, { bbox: [60, 0, 61, 1] }), [], 'no listed tile');
  assert.deepEqual(hotspotTileIds(INFO, { bbox: [-90, 0, -89, 1], mask: { bbox: [-9, 41, -8, 42] } }), ['x17y13']);
  assert.deepEqual(hotspotTileIds(INFO, { bbox: [179, 60, -179, 61] }).sort(), ['x0y15', 'x35y15']);
});

test('hotspotTileErrors: schema, month and fields must match the manifest, rows as long as fields', () => {
  assert.deepEqual(hotspotTileErrors(doc([row(45, -5)]), INFO), []);
  assert.match(hotspotTileErrors({ ...doc([]), month: '2026-10' }, INFO)[0], /month/);
  assert.match(hotspotTileErrors({ ...doc([]), fields: ['a'] }, INFO)[0], /fields/);
  assert.match(hotspotTileErrors(doc([[1, 2]]), INFO)[0], /rows/);
  assert.match(hotspotTileErrors({ ...doc([]), schema: 2 }, INFO)[0], /schema/);
  assert.deepEqual(hotspotTileErrors(null, INFO), ['not an object']);
});

test('areaTest: a bbox takes the detections whose 0.1 degree cell center is inside, like core; a mask its cells', () => {
  const box = areaTest({ bbox: [-10, 40, 0, 50] });
  assert.equal(box(-5, 45), true);
  assert.equal(box(-10.04, 45), false, 'its cell -10.1..-10.0 has the center -10.05, outside');
  assert.equal(box(-9.96, 45), true);
  assert.equal(box(-0.04, 45), true);
  assert.equal(box(0.04, 45), false, 'its cell center 0.05 is east of the box');
  const anti = areaTest({ bbox: [179, 60, -179, 61] });
  assert.equal(anti(179.5, 60.5), true);
  assert.equal(anti(-179.5, 60.5), true);
  assert.equal(anti(0, 60.5), false);
  const fine = areaTest({ bbox: [0, 0, 1, 1], mask: { res: 0.1, bbox: [-4.5, 45.5, -4.4, 45.6], rows: { 1355: [[1755, 1755]] } } });
  assert.equal(fine(-4.45, 45.55), true);
  assert.equal(fine(-4.35, 45.55), false);
  const coarse = areaTest({ bbox: [0, 0, 1, 1], mask: { res: 1, bbox: [-5, 45, -4, 46], rows: { 1350: [[1750, 1759]] } } });
  assert.equal(coarse(-4.05, 45.95), true, 'any point of the 1 degree cell');
  assert.equal(coarse(-3.95, 45.5), false);
});

test('hotspotCsv: header, notes with the row count, the fields, then the area rows; formula guard; yields between chunks', async () => {
  let yields = 0;
  const docs = [doc([row(45, -5), row(45.5, -4.5, { product: 'NRT' }), row(10, 10), row(Number.NaN, -5), row(46, -6, { satellite: '=cmd', type: 2 })]), doc([row(41, -9)])];
  const out = await hotspotCsv(docs, { bbox: [-10, 40, 0, 50] }, { header: (nrt) => [`# citation: x${nrt ? ' NRT' : ''}`], month: '2026-11', chunk: 2, yieldFn: async () => { yields++; } });
  assert.equal(out.rows, 4);
  assert.equal(out.nrt, true);
  assert.equal(yields, 4, 'three chunks of the first tile, one of the second');
  const lines = csvText(out).split('\r\n');
  assert.deepEqual(lines.slice(0, 5), ['# citation: x NRT', ...hotspotNotes('2026-11', 4), HOTSPOT_FIELDS.join(',')]);
  assert.equal(lines[5], '45,-5,2026-11-03,0412,VIIRS,N20,n,3.1,N,,SP');
  assert.equal(lines[7], "46,-6,2026-11-03,0412,VIIRS,'=cmd,n,3.1,N,2,SP", 'text guarded, type kept where given, null empty');
  assert.equal(lines.at(-1), '', 'ends with CRLF');
  assert.equal(lines.length, 10);
});

test('hotspotCsv: no row in the area is 0 rows, and the header still names the fields', async () => {
  const out = await hotspotCsv([doc([row(10, 10)])], { bbox: [-10, 40, 0, 50] }, { month: '2026-11', yieldFn: async () => {} });
  assert.equal(out.rows, 0);
  assert.equal(out.nrt, false);
  assert.equal(out.parts.length, 1);
});

test('hotspotCsv: 100k rows build in chunks, never one long task', async () => {
  const rows = Array.from({ length: 100000 }, (_, i) => row(40 + (i % 100) / 10, -10 + (i % 97) / 10));
  let yields = 0;
  const out = await hotspotCsv([doc(rows)], { bbox: [-10, 40, 0, 50] }, { month: '2026-11', yieldFn: async () => { yields++; } });
  assert.equal(yields, 20, '5000 rows per chunk');
  assert.ok(out.rows > 90000);
});

test('notes and provenance: the three file notes, commas escaped; series lines dropped from the shared header', () => {
  const notes = hotspotNotes('2026-11', 12345);
  assert.deepEqual(notes, [
    '# rows: raw FIRMS hotspot rows for November 2026; one per detection; 12345 rows',
    '# static sources: the static-source mask is not applied; type is kept where FIRMS gives it',
    '# provisional: rows with product NRT come from near-real-time products and are provisional',
  ]);
  assert.equal(metaLine('a', 'x, "y"\nz'), "# a: x; 'y' z");
  const header = ['# unit: fire-cell-days', '# aoi: Pará', '# sensors: modis', '# method: m 1', '# R: 1', '# K: 1', '# data version: v', '# caveats: a b', '# provisional: x', '# citation: c', 'year,month'];
  assert.deepEqual(provenanceLines(header), ['# aoi: Pará', '# data version: v', '# citation: c']);
});
