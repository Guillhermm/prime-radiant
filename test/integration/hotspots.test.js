import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from '../../pipeline/build.js';
import { validateHotspots, validateManifest } from '../../core/schema.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pr-hotspots-'));
const MODIS = 'latitude,longitude,brightness,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_t31,frp,daynight,type';
const VIIRS = 'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight,type';
const modis = (lat, lon, day, time, sat, conf, frp, dn, type) => `${lat},${lon},330.5,1.1,1.0,${day},${time},${sat},MODIS,${conf},6.1,295.2,${frp},${dn},${type}`;
const viirs = (lat, lon, day, time, sat, conf, frp, dn, type) => `${lat},${lon},335.1,0.4,0.4,${day},${time},${sat},VIIRS,${conf},2.0,290.0,${frp},${dn},${type}`;
const everyDay = (ym, days, row) => Array.from({ length: days }, (_, i) => row(`${ym}-${String(i + 1).padStart(2, '0')}`));

// Inputs: yearly archive CSVs (SP), an area-API NRT folder (type 0 added by tools/fetch-area.mjs) and a
// raw NRT text file with no type. April holds only the first days, so March is the last complete month.
const makeInputs = () => {
  const dir = tmp();
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  put('modis_2026_Box.csv', [MODIS,
    ...everyDay('2026-02', 28, (d) => modis(40.05, -9.95, d, '1015', 'Terra', 80, 12.44, 'D', 0)),
    ...everyDay('2026-03', 31, (d) => modis(40.05, -9.95, d, '1015', 'Terra', 80, 12.44, 'D', 0)),
    modis(41.26, -5.51, '2026-03-12', '1330', 'Aqua', 55, 7.25, 'D', 2),
    modis(41.26, -5.51, '2026-04-02', '1330', 'Aqua', 55, 7.25, 'D', 0)].join('\n') + '\n');
  put('viirs_2026_Box.csv', [VIIRS,
    ...everyDay('2026-03', 31, (d) => viirs(40.05, -9.95, d, '0212', 'N', 'n', 3.11, 'N', 0)),
    viirs(-12.3456, 130.5, '2026-03-20', '0300', 'N20', 'h', 41.96, 'N', 0),
    viirs(-12.3456, 130.5, '2026-04-03', '0300', 'N20', 'h', 41.96, 'N', 0)].join('\n') + '\n');
  put('area/VIIRS_SNPP_NRT/viirs_snpp_nrt_2026-04-01_2026-04-05.csv', 'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight,type\n' +
    `40.05,-9.95,335.1,0.4,0.4,2026-04-01,0212,N,n,2.0,290.0,3.1,N,0\n`);
  put('nrt-modis.csv', 'latitude,longitude,brightness,scan,track,acq_date,acq_time,satellite,confidence,version,bright_t31,frp,daynight\n' +
    '40.05,-9.95,320.1,1.1,1.0,2026-03-31,0212,T,80,6.1NRT,290.0,10.5,D\n');
  return dir;
};
const opts = (dir, out) => ({ inputs: [dir], outDir: out, month0: '2026-01', dataVersion: 'hot-1', generatedAt: '2026-04-06T00:00:00Z', staticMask: false });

test('a build exports the last complete month: both sensors, every type, NRT without type, nothing outside the month', async () => {
  const out = tmp();
  const { manifest, stats } = await build(opts(makeInputs(), out));
  assert.equal(manifest.last_month, '2026-04');
  assert.deepEqual(validateManifest(manifest), []);
  assert.deepEqual(manifest.hotspots.tiles, ['x17y13', 'x31y7']);
  assert.equal(manifest.hotspots.month, '2026-03');
  assert.equal(manifest.hotspots.count, 31 + 1 + 31 + 1 + 1);
  assert.deepEqual(stats.hotspots, { month: '2026-03', tiles: 2, rows: manifest.hotspots.count });

  const rows = manifest.hotspots.tiles.flatMap((id) => {
    const h = JSON.parse(fs.readFileSync(path.join(out, 'hotspots', `${id}.json`), 'utf8'));
    assert.deepEqual(validateHotspots(h, { tile: id, manifest }), []);
    return h.rows;
  });
  assert.equal(rows.length, manifest.hotspots.count);
  assert.ok(rows.every((r) => r[2].startsWith('2026-03-')));
  assert.deepEqual(rows.find((r) => r[9] === 2), [41.26, -5.51, '2026-03-12', '1330', 'modis', 'Aqua', 55, 7.3, 'D', 2, 'SP'], 'type 2 is exported and rounded');
  assert.deepEqual(rows.find((r) => r[5] === 'NOAA20'), [-12.3456, 130.5, '2026-03-20', '0300', 'noaa20', 'NOAA20', 'h', 42, 'N', 0, 'SP']);
  assert.deepEqual(rows.find((r) => r[10] === 'NRT'),
    [40.05, -9.95, '2026-03-31', '0212', 'modis', 'Terra', 80, 10.5, 'D', null, 'NRT'], 'NRT text file: type null');
  assert.equal(rows.filter((r) => r[4] === 'viirs').length, 31);
});

test('the tiles are unchanged by the export: type 2 stays out of the counts and is still counted as excluded', async () => {
  const a = await build(opts(makeInputs(), tmp()));
  assert.equal(a.stats.rejected.type_excluded, 1);
  assert.equal(a.stats.skipped.no_type, 1);
  assert.equal(a.stats.fire_cell_days.modis, 28 + 31 + 1, 'Feb and Mar days of one cell, plus the 2 April cell-day');
});

test('a domain clips the export like the tiles; the static mask does not', async () => {
  const dir = tmp();
  const box = path.join(dir, 'box.geojson');
  fs.writeFileSync(box, JSON.stringify({ type: 'Polygon', coordinates: [[[-10, 40], [-9, 40], [-9, 41], [-10, 41], [-10, 40]]] }));
  const out = tmp();
  const { manifest } = await build({ ...opts(makeInputs(), out), domainFile: box, staticMask: true });
  assert.deepEqual(manifest.hotspots.tiles, ['x17y13']);
  const h = JSON.parse(fs.readFileSync(path.join(out, 'hotspots', 'x17y13.json'), 'utf8'));
  assert.ok(h.rows.every((r) => r[0] === 40.05 && r[1] === -9.95));
  assert.equal(h.rows.length, 31 + 31 + 1, 'every row of the cell, masked or not');
});

test('a month the build holds no rows for writes no hotspots block and no folder', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a_2026.csv'), `${MODIS}\n${modis(40.05, -9.95, '2026-03-01', '1015', 'Terra', 80, 1, 'D', 0)}\n`);
  const out = tmp();
  const { manifest, stats } = await build({ ...opts(dir, out), month0: '2026-03' });
  assert.equal(manifest.last_month, '2026-03', 'one day of March: partial, so the export looks at February');
  assert.equal(manifest.hotspots, undefined);
  assert.equal(stats.hotspots, null);
  assert.equal(fs.existsSync(path.join(out, 'hotspots')), false);
});
