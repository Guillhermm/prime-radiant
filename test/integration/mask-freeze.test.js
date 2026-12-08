// Gate V9 C1: the static-source mask is seeded from records before 2026-01 only and stays frozen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from '../../pipeline/build.js';

const root = new URL('../../fixtures/', import.meta.url).pathname;
const opts = { domainFile: path.join(root, 'domain', 'box.geojson'), month0: '2022-01', dataVersion: 'fixture-1',
  generatedAt: '2026-12-07T00:00:00Z', baseUrl: 'fixtures/' };
const HEAD = 'latitude,longitude,acq_date,acq_time,satellite,type';
const JAN_2026 = 48; // months from month0 2022-01

const dir = (files) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-freeze-'));
  for (const [name, rows] of Object.entries(files)) fs.writeFileSync(path.join(d, name), `${HEAD}\n${rows.join('\n')}\n`);
  return d;
};
const out = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pr-freeze-out-'));

const OLD = [
  '40.05,-9.95,2023-03-01,1200,N,0', '40.05,-9.95,2024-05-02,1200,N,0',
  '41.23,-5.51,2023-03-01,1200,N,2', '41.23,-5.51,2023-04-01,1200,N,0', // masked: type 2, same cell
  '49.95,-0.05,2025-06-01,1200,N,0',
];
const NEW = [
  '40.05,-9.95,2026-02-01,1200,N,2', // typed 2026 row: must not mask the 2023-2024 counts of its cell
  '41.23,-5.51,2026-02-03,1200,N,0', // masked cell: still dropped
  '49.95,-0.05,2026-02-04,1200,N,0',
];

const read = (o, rel) => JSON.parse(fs.readFileSync(path.join(o, rel), 'utf8'));
/** Rows of a tile before 2026-01, per column, as parsed JSON. */
const before2026 = (t) => {
  const keep = t.month.map((m) => m < JAN_2026);
  return Object.fromEntries(Object.entries(t).map(([k, col]) => [k, col.filter((_, i) => keep[i])]));
};

test('adding 2026 changes neither the 2000-2025 tiles nor static-mask.json', async () => {
  const [a, b] = [out(), out()];
  await build({ ...opts, inputs: [dir({ 'viirs-snpp_2023_Box.csv': OLD.filter((r) => r.includes('2023')), 'viirs-snpp_2024_Box.csv': OLD.filter((r) => r.includes(',2024-')), 'viirs-snpp_2025_Box.csv': OLD.filter((r) => r.includes(',2025-')) })], outDir: a });
  const rb = await build({ ...opts, inputs: [dir({ 'viirs-snpp_2023_Box.csv': OLD.filter((r) => r.includes('2023')), 'viirs-snpp_2024_Box.csv': OLD.filter((r) => r.includes(',2024-')), 'viirs-snpp_2025_Box.csv': OLD.filter((r) => r.includes(',2025-')), 'viirs-snpp_2026_Box.csv': NEW })], outDir: b });
  assert.equal(fs.readFileSync(path.join(a, 'static-mask.json'), 'utf8'), fs.readFileSync(path.join(b, 'static-mask.json'), 'utf8'));
  const tiles = fs.readdirSync(path.join(a, 'tiles', '0.1')).filter((f) => f.endsWith('.json'));
  assert.ok(tiles.length > 0);
  for (const t of tiles) assert.deepEqual(before2026(read(b, `tiles/0.1/${t}`)), before2026(read(a, `tiles/0.1/${t}`)), t);
  assert.ok(rb.stats.static_masked > 0);
});

test('a 2026 type-2 row does not mask older counts, and a 2026 row in a masked cell is dropped', async () => {
  const o = out();
  const r = await build({ ...opts, inputs: [dir({ 'viirs-snpp_2023_Box.csv': OLD.filter((x) => x.includes('2023')), 'viirs-snpp_2024_Box.csv': OLD.filter((x) => x.includes(',2024-')), 'viirs-snpp_2026_Box.csv': NEW })], outDir: o });
  const t = read(o, 'tiles/0.1/' + fs.readdirSync(path.join(o, 'tiles', '0.1')).filter((f) => f.endsWith('.json'))[0]);
  const at = (m) => t.month.flatMap((x, i) => (x === m ? [t.viirs[i]] : []));
  assert.equal(at(28).length, 1, '2024-05 count in the 2026-typed cell survives');
  assert.equal(at(28)[0], 1);
  assert.equal(at(49).length, 1, 'only the unmasked 2026-02 cell is counted');
  assert.equal(r.stats.static_masked, 2); // the 2023-04 and 2026-02-03 type-0 rows of the masked cell
});
