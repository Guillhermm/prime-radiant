// Gate V12 claim B: daily-share.json from a synthetic S-NPP archive with known answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from '../../pipeline/build.js';
import { loadBuild } from '../../pipeline/publish.js';
import { validateDailyShare, validateManifest } from '../../core/schema.js';
import { areaMonth, liveTiming } from '../../core/tile-share.js';

const HEAD = 'latitude,longitude,acq_date,acq_time,satellite,type';
const pad = (n) => String(n).padStart(2, '0');
const row = (i, d, { lat = 40.05, sat = 'N', type = 0 } = {}) => `${lat},${(-9.95 + i * 0.1).toFixed(2)},${d},0212,${sat},${type}`;
const dayRows = (ym, byDay, o) => Object.entries(byDay).flatMap(([d, n]) => Array.from({ length: n }, (_, i) => row(i, `${ym}-${pad(d)}`, o)));
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// Tile x17y13, March 2013-2016: 10 cells on day 5, 12 and 25; March 2017: 20 on day 5, 10 on day 15; none in 2018.
// January 2013 is partial (the archive starts on the 5th) so January has 5 years only when it counts: 2013-2017 less 2013 = 4.
// Tile x17y14 has four Marches (lat 50.05, 3 cells on day 5). A type 2 row each day (lat 0.05) keeps every month's acquisition days complete.
const archive = () => {
  const rows = { 2013: [], 2014: [], 2015: [], 2016: [], 2017: [], 2018: [] };
  for (const y of Object.keys(rows)) {
    for (let m = 1; m <= 12; m++) for (let d = y === '2013' && m === 1 ? 5 : 1; d <= lastDay(+y, m); d++) rows[y].push(row(0, `${y}-${pad(m)}-${pad(d)}`, { lat: 0.05, type: 2 }));
    if (y <= 2016) rows[y].push(...dayRows(`${y}-03`, { 5: 10, 12: 10, 25: 10 }), ...dayRows(`${y}-03`, { 5: 3 }, { lat: 50.05 }));
    if (y <= 2017) rows[y].push(...dayRows(`${y}-01`, { 3: 2 }, {}));
  }
  rows[2018].push(row(0, '2018-12-31', { lat: -30.05 })); // coverage runs to the last day of 2018 (only type 0 rows set it)
  rows[2017].push(...dayRows('2017-03', { 5: 20, 15: 10 }));
  rows[2013].push(...dayRows('2013-03', { 5: 10 }), row(0, '2013-03-05', { sat: 'N20' }), row(0, '2013-03-12', { type: 2 })); // duplicates, NOAA-20 and type 2: not counted
  return rows;
};

const run = async (opts = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-dshare-'));
  for (const [y, r] of Object.entries(archive())) fs.writeFileSync(path.join(dir, `p_${y}.csv`), `${HEAD}\n${r.join('\n')}\n`);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-dshare-out-'));
  const { manifest } = await build({ inputs: [dir], outDir: out, month0: '2013-01', dataVersion: 'v1', generatedAt: '2019-01-05T00:00:00Z', staticMask: false, ...opts });
  return { out, manifest };
};

test('the build writes daily-share.json with the hand-computed March curve and leave-one-year-out error', async () => {
  const { out, manifest } = await run();
  const doc = JSON.parse(fs.readFileSync(path.join(out, 'daily-share.json'), 'utf8'));
  assert.deepEqual(validateDailyShare(doc), []);
  assert.deepEqual(validateManifest(manifest), []);
  assert.deepEqual(manifest.daily_share, { file: 'daily-share.json', min_years: 5, error_days: [10, 15, 20], expected: 'median' });
  assert.deepEqual(Object.keys(doc.tiles), ['x17y13']); // x17y14 has four Marches
  const mar = doc.tiles.x17y13[2];
  assert.equal(mar.n, 5);
  assert.equal(mar.exp, 30); // 2018 counts as 0 in the median
  assert.deepEqual([mar.s[0], mar.s[4], mar.s[9], mar.s[14], mar.s[24], mar.s[30]], [0, 0.4, 0.4, 0.733, 1, 1]);
  assert.deepEqual(mar.e, [0.2, 0.111, 0.111]);
  assert.equal(doc.tiles.x17y13[0], null); // January: 2013 is partial, four usable years
  assert.deepEqual(loadBuild(out).files.includes('daily-share.json'), true);
});

test('the timing rule reads the built table', async () => {
  const { out } = await run();
  const table = JSON.parse(fs.readFileSync(path.join(out, 'daily-share.json'), 'utf8'));
  const m = areaMonth(table, ['x17y13'], 3);
  assert.deepEqual([m.complete, m.exp, m.s[14], m.e[1]], [true, 30, 0.733, 0.111]);
  assert.equal(liveTiming(table, { tiles: ['x17y13'], month: 3, day: 15 }).reason, 'few', 'a median of 30 fire-cell-days');
  assert.equal(liveTiming(table, { tiles: ['x17y13', 'x17y14'], month: 3, day: 15 }).reason, 'boreal');
  assert.equal(areaMonth(table, ['x17y13'], 1).complete, false, 'January has 4 complete years');
});

test('dailyShare: false writes no file and no manifest field; publish rejects a field with no file', async () => {
  const { out, manifest } = await run({ dailyShare: false });
  assert.equal(fs.existsSync(path.join(out, 'daily-share.json')), false);
  assert.equal(manifest.daily_share, undefined);
  const m = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ ...m, daily_share: { file: 'daily-share.json', min_years: 5, error_days: [10, 15, 20], expected: 'median' } }));
  assert.throws(() => loadBuild(out), /daily-share.json is named in the manifest but missing/);
});
