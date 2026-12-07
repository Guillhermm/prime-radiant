// Gate V9 rule W: masked.json counts the S-NPP fire-cell-days the static-source mask removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from '../../pipeline/build.js';
import { validateMasked, validateManifest } from '../../core/schema.js';
import { maskedInBbox, maskedShare, maskedShareWarns } from '../../core/masked-share.js';

const root = new URL('../../fixtures/', import.meta.url).pathname;
const opts = { domainFile: path.join(root, 'domain', 'box.geojson'), month0: '2022-01', dataVersion: 'fixture-1',
  generatedAt: '2026-12-07T00:00:00Z', baseUrl: 'fixtures/' };
const HEAD = 'latitude,longitude,acq_date,acq_time,satellite,type';
const ROWS = [
  '41.23,-5.51,2023-03-01,1200,N,2', // the flare seed: types its 0.01 cell and neighbors
  '41.23,-5.51,2023-04-01,1200,N,0', '41.28,-5.51,2023-04-01,1200,N,0', // masked and kept on one cell-day: not removed
  '41.23,-5.51,2023-05-01,1200,N,0', '41.23,-5.51,2023-05-01,1300,N,0', // one cell-day masked twice: counts once
  '41.23,-5.51,2023-06-01,1200,N,0', // removed
  '41.23,-5.51,2026-02-03,1200,N,0', // after the window: dropped, not counted
  '49.95,-0.05,2025-06-01,1200,N,0', // ordinary fire
];

test('masked.json holds cell-days the mask removed, apples to apples with the tiles', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-masked-'));
  fs.writeFileSync(path.join(d, 'viirs_2023.csv'), `${HEAD}\n${ROWS.join('\n')}\n`);
  const o = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-masked-out-'));
  const { manifest, stats } = await build({ inputs: [d], outDir: o, ...opts });
  const m = JSON.parse(fs.readFileSync(path.join(o, 'masked.json'), 'utf8'));
  assert.deepEqual(validateMasked(m), []);
  assert.deepEqual(validateManifest(manifest), []);
  assert.deepEqual(manifest.masked, { file: 'masked.json', sensor: 'viirs', from: '2012-01', to: '2025-12' });
  assert.deepEqual(m.fine.cells, [[1744, 1312, 2]]);
  assert.deepEqual(m.coarse.cells, [[174, 131, 2]]);
  assert.equal(stats.masked_cell_days, 2);
  assert.equal(stats.static_masked, 5); // records, not cell-days: 4 in the window plus the 2026 row

  // The kept cell-day of 2023-04-01 is in the tile, so removed + kept is the cell-days before the mask.
  const tile = JSON.parse(fs.readFileSync(path.join(o, 'tiles', '0.1', 'x17y13.json'), 'utf8'));
  const total = tile.viirs.flat().filter((v) => v !== null).reduce((a, n) => a + n, 0);
  assert.equal(total, 2); // the kept 2023-04-01 cell-day and the ordinary fire at 49.95,-0.05
  const kept = 1; // the flare cell's own kept cell-day
  assert.equal(maskedInBbox(m, [-5.6, 41.2, -5.4, 41.3]), 2);
  assert.equal(maskedShare(2, kept), 2 / 3);
  assert.equal(maskedShareWarns(2, kept), false); // under the 10 floor
});
