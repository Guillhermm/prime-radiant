// Gate V10 rule P: persistent.json flags cells with heat on a quarter of days or more in 10 of the last 12 months.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from '../../pipeline/build.js';
import { validatePersistent, validateManifest } from '../../core/schema.js';
import { persistentInBbox, persistentShare } from '../../core/persistent.js';

const HEAD = 'latitude,longitude,acq_date,acq_time,satellite,type';
const months = (from, to) => {
  const out = [];
  for (let y = +from.slice(0, 4), m = +from.slice(5); `${y}-${String(m).padStart(2, '0')}` <= to; m === 12 ? (y++, m = 1) : m++) out.push(`${y}-${String(m).padStart(2, '0')}`);
  return out;
};
const days = (ym, n) => Array.from({ length: n }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`);
const row = (lat, lon, d) => `${lat},${lon},${d},0212,N20,0`;

test('a cell hot on 25 of 30 days in 10 of the last 12 months is written to persistent.json, a 9-month cell is not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-persist-'));
  const win = months('2025-07', '2026-06');
  const rows = [];
  win.forEach((ym, i) => {
    for (const d of days(ym, 25)) {
      if (i >= 2) rows.push(row(40.05, -9.95, d)); // A: 10 months, the last 10 of the window
      if (i >= 3) rows.push(row(41.05, -9.95, d)); // B: 9 months
    }
    rows.push(row(42.05, -9.95, `${ym}-01`)); // C: one day a month
  });
  // the first three months have no A rows: D gives them 25 acquisition days
  for (const ym of win.slice(0, 3)) for (const d of days(ym, 25)) rows.push(row(43.05, -9.95, d));
  fs.writeFileSync(path.join(dir, 'p_2025.csv'), `${HEAD}\n${rows.filter((r) => r.includes(',2025-')).join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'p_2026.csv'), `${HEAD}\n${rows.filter((r) => r.includes(',2026-')).join('\n')}\n`);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-persist-out-'));
  const { manifest } = await build({ inputs: [dir], outDir: out, month0: '2025-01', dataVersion: 'v1', generatedAt: '2026-07-01T00:00:00Z', staticMask: false });
  const doc = JSON.parse(fs.readFileSync(path.join(out, 'persistent.json'), 'utf8'));
  assert.deepEqual(validatePersistent(doc), []);
  assert.deepEqual(validateManifest(manifest), []);
  assert.deepEqual(manifest.persistent, { file: 'persistent.json', from: '2025-07', to: '2026-06', rule: doc.rule });
  assert.equal(doc.series.every((s) => s === 'noaa20'), true);
  // 40.05N -9.95E: x = floor(170.05 * 10) = 1700, y = floor(130.05 * 10) = 1300
  assert.deepEqual(doc.cells, [[1700, 1300, 250, '2026-06']]);
  assert.deepEqual(persistentInBbox(doc, [-10, 40, -9.9, 40.1]), { cells: 1, fcd: 250 });
  // 10 flagged months x 25 + B 9 x 25 + C 12 + D 3 x 25 noaa20 fire-cell-days in the window
  assert.equal(persistentShare(250, 250 + 9 * 25 + 12 + 3 * 25), 250 / 562);
});

test('a build whose sensors never reach 20 acquisition days writes an empty list', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-persist-'));
  fs.writeFileSync(path.join(dir, 'q_2025.csv'), `${HEAD}\n${days('2025-03', 5).map((d) => row(40.05, -9.95, d)).join('\n')}\n`);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-persist-out-'));
  await build({ inputs: [dir], outDir: out, month0: '2025-01', dataVersion: 'v1', generatedAt: '2026-07-01T00:00:00Z', staticMask: false });
  const doc = JSON.parse(fs.readFileSync(path.join(out, 'persistent.json'), 'utf8'));
  assert.deepEqual(doc.cells, []);
  assert.deepEqual(doc.series, Array(12).fill(null));
  assert.deepEqual(validatePersistent(doc), []);
});

test('the previous set reaches the build: a flagged cell stays after the sources go quiet, and the CLI refuses an unreadable previous set', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-persist-'));
  fs.writeFileSync(path.join(dir, 'q_2025.csv'), `${HEAD}\n${days('2025-03', 5).map((d) => row(40.05, -9.95, d)).join('\n')}\n`);
  const prev = { schema: 1, dataVersion: 'v0', unit: 'fire-cell-days', from: '2025-06', to: '2026-05', rule: 'r', series: Array(12).fill('viirs'), cells: [[1700, 1300, 400, '2026-05']] };
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-persist-out-'));
  await build({ inputs: [dir], outDir: out, month0: '2025-01', dataVersion: 'v1', generatedAt: '2026-07-01T00:00:00Z', staticMask: false, persistentPrev: prev });
  const doc = JSON.parse(fs.readFileSync(path.join(out, 'persistent.json'), 'utf8'));
  assert.deepEqual(validatePersistent(doc), []);
  assert.equal(doc.carried, 1);
  assert.deepEqual(doc.cells.map((c) => [c[0], c[1], c[3]]), [[1700, 1300, '2026-05']]);
  const { spawnSync } = await import('node:child_process');
  const cli = (...a) => spawnSync(process.execPath, ['pipeline/build.js', '--in', dir, '--out', out, '--persistent-prev', ...a], { encoding: 'utf8' });
  const bad = cli(path.join(dir, 'missing.json'));
  assert.equal(bad.status, 1);
  const invalid = path.join(dir, 'bad.json');
  fs.writeFileSync(invalid, '{"schema":2}');
  assert.match(cli(invalid).stderr, /invalid/);
});
