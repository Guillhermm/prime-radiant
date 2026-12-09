import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPersistent, persistentInfo, fetchPersistentPrev, checkPrev } from './persistent.js';
import { validatePersistent } from '../core/schema.js';
import { PERSISTENT_RULE } from '../core/persistent.js';

// window 2026-01 .. 2026-12 with month0 2026-01: month index = month - 1
const acq = (sat, n) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`2026-${String(i + 1).padStart(2, '0')}`, n]));
const manifest = { month0: '2026-01', last_month: '2026-12', dataVersion: 'v1', acquisition_days: { SNPP: acq('SNPP', 30), NOAA20: acq('NOAA20', 30) } };
const months = (n) => new Map(Array.from({ length: 12 }, (_, i) => [i, n]));

test('only cells with both sensors at 25% or more in 10+ months are written, sorted, with the S-NPP series sum', () => {
  const counts = {
    viirs: { x17y13: { 5: months(30), 6: months(30), 7: months(1) } },
    noaa20: { x17y13: { 5: months(30), 6: new Map([[0, 30]]), 7: months(30) } },
  };
  const doc = buildPersistent(manifest, [['x17y13', counts]]);
  assert.deepEqual(doc.cells, [[1705, 1300, 360, '2026-12']]);
  assert.equal(doc.carried, 0);
  assert.deepEqual(doc.series, Array(12).fill('viirs'));
  assert.equal(doc.from, '2026-01');
  assert.deepEqual(validatePersistent(doc), []);
  assert.deepEqual(persistentInfo(manifest), { file: 'persistent.json', from: '2026-01', to: '2026-12', rule: PERSISTENT_RULE });
});

test('months outside the window are ignored', () => {
  const m = { ...manifest, month0: '2025-01', last_month: '2026-12', acquisition_days: manifest.acquisition_days };
  const counts = { viirs: { x0y0: { 0: new Map(Array.from({ length: 12 }, (_, i) => [i, 30])) } }, noaa20: { x0y0: { 0: new Map(Array.from({ length: 12 }, (_, i) => [i, 30])) } } };
  assert.deepEqual(buildPersistent(m, [['x0y0', counts]]).cells, []); // months 0-11 are 2025, before the window
});

test('validators reject a bad document and a bad manifest block', () => {
  const ok = { schema: 1, dataVersion: 'v1', unit: 'fire-cell-days', from: '2026-01', to: '2026-12', rule: 'r', series: Array(12).fill('viirs'), cells: [[1, 2, 3]] };
  const codes = (o) => validatePersistent(o).map((e) => e.code);
  assert.deepEqual(codes(ok), []);
  assert.ok(codes({ ...ok, to: '2026-11' }).includes('BAD_FIELD'));
  assert.ok(codes({ ...ok, series: ['viirs'] }).includes('BAD_FIELD'));
  assert.ok(codes({ ...ok, cells: [[3600, 0, 1]] }).includes('BAD_CELL'));
  assert.ok(codes({ ...ok, cells: [[1, 2, 1], [1, 2, 2]] }).includes('DUPLICATE_CELL'));
  assert.deepEqual(codes(null), ['NOT_OBJECT']);
});

test('validateManifest checks the persistent block', async () => {
  const { validateManifest } = await import('../core/schema.js');
  const fs = await import('node:fs');
  const m = JSON.parse(fs.readFileSync(new URL('../fixtures/golden/manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateManifest(m), []);
  assert.deepEqual(validateManifest({ ...m, persistent: { ...m.persistent, file: 'x.json' } }).map((e) => e.code), ['BAD_PERSISTENT']);
  assert.deepEqual(validateManifest({ ...m, persistent: { ...m.persistent, from: '2024-01', to: '2023-01' } }).map((e) => e.code), ['BAD_PERSISTENT']);
});

// Gate V12 claim C: the set is sticky.
const hot = { viirs: { x17y13: { 5: months(30) } }, noaa20: { x17y13: { 5: months(30) } } };
const prevDoc = (cells, o = {}) => ({ schema: 1, dataVersion: 'v0', unit: 'fire-cell-days', from: '2025-12', to: '2026-11', rule: PERSISTENT_RULE, series: Array(12).fill('viirs'), cells, ...o });

test('sticky set: a previously flagged cell stays, with this window\'s counts (0 when silent) and its first month', () => {
  const quiet = { viirs: { x17y13: { 5: months(1) } }, noaa20: { x17y13: { 5: months(1) } } };
  // cell 5 = x1705 y1300 is quiet now; 1706,1300 was never counted in the window; 1707,1300 is new and hot
  const counts = { viirs: { ...quiet.viirs, x17y13: { ...quiet.viirs.x17y13, 7: months(30) } }, noaa20: { x17y13: { ...quiet.noaa20.x17y13, 7: months(30) } } };
  const prev = prevDoc([[1705, 1300, 400, '2025-11'], [1706, 1300, 9, '2025-11'], [1707, 1300, 1]]);
  const doc = buildPersistent(manifest, [['x17y13', counts]], { prev });
  assert.deepEqual(doc.cells, [[1705, 1300, 12, '2025-11'], [1706, 1300, 0, '2025-11'], [1707, 1300, 360, '2026-11']]);
  assert.equal(doc.carried, 2, 'two cells are kept only because they were flagged before');
  assert.deepEqual(validatePersistent(doc), []);
  assert.deepEqual(buildPersistent(manifest, [['x17y13', counts]]).cells, [[1707, 1300, 360, '2026-12']], 'without a previous set only the rule counts');
});

test('sticky set: a newly flagged cell gets the window end as since, a still flagged one keeps the earlier month', () => {
  const doc = buildPersistent(manifest, [['x17y13', hot]], { prev: prevDoc([[1705, 1300, 5, '2024-08']]) });
  assert.deepEqual(doc.cells, [[1705, 1300, 360, '2024-08']]);
  assert.equal(doc.carried, 0);
  assert.deepEqual(buildPersistent(manifest, [['x17y13', hot]]).cells, [[1705, 1300, 360, '2026-12']]);
});

test('sticky set: a cell the old file lists without since gets that file\'s last month; the set never shrinks', () => {
  const doc = buildPersistent(manifest, [], { prev: prevDoc([[1, 2, 3]], { to: '2026-05' }) });
  assert.deepEqual(doc.cells, [[1, 2, 0, '2026-05']]);
  const bigger = buildPersistent(manifest, [['x17y13', hot]], { prev: prevDoc([[1, 2, 3], [3, 4, 5]]) });
  assert.equal(bigger.cells.length, 3);
});

test('validatePersistent takes the optional since and carried and rejects bad ones', () => {
  const ok = prevDoc([[1, 2, 3, '2026-01']], { carried: 1 });
  assert.deepEqual(validatePersistent(ok), []);
  assert.ok(validatePersistent({ ...ok, cells: [[1, 2, 3, 'x']] }).some((e) => e.code === 'BAD_CELL'));
  assert.ok(validatePersistent({ ...ok, cells: [[1, 2, 3, '2026-01', 9]] }).some((e) => e.code === 'BAD_CELL'));
  assert.ok(validatePersistent({ ...ok, carried: -1 }).some((e) => e.code === 'BAD_FIELD'));
});

const reply = (map) => async (url) => {
  const v = map[url];
  if (v instanceof Error) throw v;
  return v === undefined ? { ok: false, status: 404 } : { ok: true, status: 200, json: async () => v };
};
const SITE = 'https://example.test';
const liveManifest = { base_url: 'data/v/20261201/', persistent: { file: 'persistent.json' } };

test('previous set from the live site: root manifest, then the file its base_url names; nothing is fetched twice', async () => {
  const seen = [];
  const doc = prevDoc([[1, 2, 3]]);
  const map = { [`${SITE}/data/manifest.json`]: liveManifest, [`${SITE}/data/v/20261201/persistent.json`]: doc };
  const fetchFn = async (u) => { seen.push(u); return reply(map)(u); };
  assert.deepEqual(await fetchPersistentPrev({ site: SITE, fetchFn }), doc);
  assert.equal(seen.length, 2);
});

test('previous set: a live manifest without persistent means none; every other failure throws', async () => {
  const m = `${SITE}/data/manifest.json`;
  assert.equal(await fetchPersistentPrev({ site: SITE, fetchFn: reply({ [m]: { base_url: 'data/v/1/' } }) }), null);
  await assert.rejects(fetchPersistentPrev({ site: SITE, fetchFn: reply({}) }), /answered 404/);
  await assert.rejects(fetchPersistentPrev({ site: SITE, fetchFn: reply({ [m]: new Error('offline') }) }), /cannot reach/);
  await assert.rejects(fetchPersistentPrev({ site: SITE, fetchFn: reply({ [m]: liveManifest }) }), /answered 404/);
  await assert.rejects(fetchPersistentPrev({ site: SITE, fetchFn: reply({ [m]: liveManifest, [`${SITE}/data/v/20261201/persistent.json`]: { schema: 2 } }) }), /invalid/);
  assert.throws(() => checkPrev(null, 'file'), /invalid/);
});
