import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHotspots, hotspotMonth, hotspotRow, productOf } from './hotspots.js';
import { HOTSPOT_FIELDS, validateHotspots } from '../core/schema.js';

const rec = (o = {}) => ({ sensor: 'viirs', satellite: 'SNPP', lat: 40.123456, lon: -9.987654, utcDay: '2026-03-10', hasType: true, type: 0, time: '0212', confidence: 'n', frp: '3.14159', daynight: 'D', ...o });

test('productOf: NRT by file or folder name, else SP', () => {
  assert.equal(productOf('raw/area-2026/VIIRS_SNPP_NRT/viirs_snpp_nrt_2026-11-01_2026-11-05.csv'), 'NRT');
  assert.equal(productOf('fixtures/nrt-modis.csv'), 'NRT');
  assert.equal(productOf('raw/area-2026/MODIS_SP/modis_sp_2026-01-01_2026-01-05.csv'), 'SP');
  assert.equal(productOf('raw/country/modis_2023_Brazil.csv'), 'SP');
  assert.equal(productOf('raw/internet/data.csv'), 'SP');
});

test('hotspotMonth: the last month when the input reaches its last day, else the month before', () => {
  const m = (last) => ({ last_month: last });
  assert.equal(hotspotMonth(m('2026-11'), '2026-11-30'), '2026-11', 'complete: exported even though S-NPP is partial in it');
  assert.equal(hotspotMonth(m('2026-04'), '2026-04-15'), '2026-03', 'mid-April exports March');
  assert.equal(hotspotMonth(m('2026-01'), '2026-01-05'), '2025-12', 'year boundary');
  assert.equal(hotspotMonth(m('2024-02'), '2024-02-29'), '2024-02', 'leap February');
});

test('hotspotRow: field order, rounding, MODIS numeric and VIIRS letter confidence, null where absent', () => {
  assert.deepEqual(hotspotRow(rec(), 'SP'), [40.1235, -9.9877, '2026-03-10', '0212', 'viirs', 'SNPP', 'n', 3.1, 'D', 0, 'SP']);
  assert.equal(HOTSPOT_FIELDS.length, 11);
  const m = hotspotRow(rec({ sensor: 'modis', satellite: 'Aqua', confidence: '80', type: 2 }), 'SP');
  assert.deepEqual([m[4], m[5], m[6], m[9]], ['modis', 'Aqua', 80, 2]);
  const bare = hotspotRow(rec({ hasType: false, type: undefined, confidence: undefined, frp: undefined, daynight: undefined }), 'NRT');
  assert.deepEqual([bare[6], bare[7], bare[8], bare[9], bare[10]], [null, null, null, null, 'NRT']);
  assert.equal(hotspotRow(rec({ type: 0 }), 'NRT')[9], null, 'the placeholder type of area NRT files is not exported');
});

const outDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pr-hot-'));
const read = (dir, id) => JSON.parse(fs.readFileSync(path.join(dir, 'hotspots', `${id}.json`), 'utf8'));
const march = { last_month: '2026-03', coverage: { modis: ['2026-03', '2026-03'], viirs: null, noaa20: null }, partial_months: { modis: [], viirs: [], noaa20: [] } };

test('collector keeps only the newest months, drops NOAA-21, dedupes preferring SP, and splits by tile', () => {
  const h = createHotspots();
  for (const mo of ['2025-12', '2026-01', '2026-02', '2026-03']) h.add(rec({ utcDay: `${mo}-05` }), 'SP');
  h.add(rec({ utcDay: '2025-01-05' }), 'SP'); // older than the three newest: dropped at once
  h.add(rec({ satellite: 'NOAA21' }), 'SP');
  h.add(rec({ utcDay: '2026-03-10' }), 'NRT'); // same detection from an NRT file
  h.add(rec({ utcDay: '2026-03-10' }), 'SP');
  h.add(rec({ utcDay: '2026-03-31', lon: 100.5 }), 'SP'); // the input reaches the end of March
  const dir = outDir();
  const block = h.finish(march, dir);
  assert.deepEqual(block, { month: '2026-03', tiles: ['x17y13', 'x28y13'], fields: HOTSPOT_FIELDS, count: 3 });
  const file = read(dir, 'x17y13');
  assert.deepEqual(file.rows.map((r) => [r[2], r[10]]), [['2026-03-05', 'SP'], ['2026-03-10', 'SP']]);
  assert.deepEqual(validateHotspots(file, { tile: 'x17y13', manifest: { hotspots: block } }), []);
  fs.rmSync(dir, { recursive: true });
});

test('collector: a month with no rows exports nothing, and the temporary folder is gone', (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-hot-tmp-'));
  const old = process.env.TMPDIR;
  process.env.TMPDIR = scratch;
  // An unset TMPDIR must stay unset: assigning undefined stores the string 'undefined'.
  t.after(() => { if (old === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = old; fs.rmSync(scratch, { recursive: true }); });
  const h = createHotspots();
  h.add(rec(), 'SP');
  assert.equal(fs.readdirSync(scratch).length, 1);
  const dir = outDir();
  assert.equal(h.finish({ ...march, last_month: '2025-01' }, dir), null);
  assert.equal(fs.existsSync(path.join(dir, 'hotspots')), false);
  assert.deepEqual(fs.readdirSync(scratch), [path.basename(dir)]);
  fs.rmSync(dir, { recursive: true });
});

test('collector with a month hint spills only that month and exports it once the input reaches its last day', () => {
  const h = createHotspots({ month: '2026-02' });
  for (const day of ['2025-12-31', '2026-01-10', '2026-02-05', '2026-02-28', '2026-03-02']) h.add(rec({ utcDay: day }), 'SP');
  const dir = outDir();
  const block = h.finish(march, dir);
  assert.equal(block.month, '2026-02');
  assert.equal(block.count, 2);
  fs.rmSync(dir, { recursive: true });
});

test('collector with a month hint exports nothing, and says why, when the input ends before its last day', () => {
  const lines = [];
  const h = createHotspots({ month: '2026-02', log: (m) => lines.push(m) });
  h.add(rec({ utcDay: '2026-02-27' }), 'SP');
  const dir = outDir();
  assert.equal(h.finish(march, dir), null);
  assert.equal(fs.existsSync(path.join(dir, 'hotspots')), false);
  assert.match(lines[0], /2026-02-27.*2026-02/);
  fs.rmSync(dir, { recursive: true });
});
