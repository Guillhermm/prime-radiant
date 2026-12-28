import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseModel, runOutlook, shipRule, buildSamples, loadCells, liveMonths, ENSO_GRID } from '../../pipeline/outlook.js';
import { addMonths } from '../../core/months.js';
import { validateOutlookManifest } from '../../core/schema.js';
import { predictGbt } from '../../core/outlook-gbt.js';

// Synthetic 1 deg tile: seasonal fires with a persistent yearly level per cell, S-NPP 2012-01..2024-12,
// NOAA-20 2018-04..2024-12. Seeded, so the run is reproducible.
function makeBuild(dir) {
  let s = 12345;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const cell = [], month = [], modis = [], viirs = [], noaa20 = [];
  const level = Array.from({ length: 12 }, () => 0.5 + rnd() * 3);
  for (let c = 0; c < 12; c++) {
    let ar = 0;
    for (let m = 0; m < 156; m++) {
      const mo = m % 12;
      ar = 0.7 * ar + (rnd() - 0.5);
      const v = Math.round(level[c] * 10 * (1 + Math.sin((mo / 12) * 2 * Math.PI)) * Math.exp(ar) + 3);
      cell.push(c); month.push(m + 144); modis.push(0);
      viirs.push(v); noaa20.push(m >= 75 ? Math.round(v * 1.02) : null);
    }
  }
  // month index counted from month0 2000-01: 144 = 2012-01 .. 299 = 2024-12
  fs.mkdirSync(path.join(dir, 'tiles', '1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tiles', '1', 'x10y10.json'), JSON.stringify({ cell, month, modis, viirs, noaa20 }));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    month0: '2000-01', last_month: '2024-12', dataVersion: 'test', tiles: ['x10y10'],
    coverage: { modis: ['2000-11', '2024-12'], viirs: ['2012-01', '2024-12'], noaa20: ['2018-04', '2024-12'] },
    partial_months: { modis: [], viirs: ['2012-01'], noaa20: [] },
  }));
}

test('outlook run is deterministic and writes tiles, manifest and report', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-'));
  makeBuild(dir);
  const split = { trainTo: '2020-12', testFrom: '2022-01', testTo: '2024-12' };
  const out = path.join(dir, 'out');
  const a = runOutlook({ dataDir: dir, outDir: out, now: '2025-03-05T00:00:00Z', ...split });
  const b = runOutlook({ dataDir: dir, now: '2025-03-05T00:00:00Z', ...split });
  assert.deepEqual(a.model.weights, b.model.weights);
  assert.equal(a.manifest.target_month, '2025-01');
  assert.equal(a.manifest.status, 'experimental');
  const tile = JSON.parse(fs.readFileSync(path.join(out, 'tiles', 'x10y10.json'), 'utf8'));
  assert.equal(tile.cell.length, tile.p.length);
  assert.ok(tile.p.length > 0 && tile.p.every((p) => p >= 0 && p <= 1));
  const report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8'));
  assert.ok(report.counts.train > 0 && report.counts.test > 0);
  assert.equal(report.temporal.reliability.length, 10);
  assert.ok(Number.isFinite(report.temporal.bss_constant) && report.temporal.bss_persistence_ci.length === 2);
  assert.equal(tile.target_month, '2025-01');
  assert.equal(tile.issued_at, '2025-03-05T00:00:00.000Z');
  assert.equal(tile.based_on_data_to, '2024-12-31');
  assert.ok(report.temporal_all.n >= report.temporal.n && report.temporal_all.bss_constant_ci.length === 2);
  assert.equal(a.manifest.mode, 'hindcast');
  fs.rmSync(dir, { recursive: true });
});

test('live months extend the series: forecast of the month after the latest complete month, else hindcast', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-live-'));
  makeBuild(dir);
  const live = path.join(dir, 'live');
  fs.mkdirSync(path.join(live, 'tiles', '0.1'), { recursive: true });
  const cell = [], day = [], noaa20 = [];
  for (let c = 0; c < 12; c++) for (let d = 0; d < 59; d++) { cell.push(Math.floor(c / 10) * 1000 + (c % 10) * 10); day.push(d); noaa20.push(30 + (c % 3)); }
  fs.writeFileSync(path.join(live, 'tiles', '0.1', 'x10y10.json'), JSON.stringify({ cell, day, modis: noaa20.map(() => null), viirs: noaa20.map(() => null), noaa20 }));
  fs.writeFileSync(path.join(live, 'manifest.json'), JSON.stringify({
    fetched_at: '2025-03-05T10:00:00Z', day0: '2025-01-01', last_day: '2025-03-04', tiles: ['x10y10'], static_mask: { data_version: 'v1', cells: 1 },
    coverage: { noaa20: ['2025-01-01', '2025-03-04'] }, partial_days: { noaa20: ['2025-01-10'] },
  }));
  const split = { trainTo: '2020-12', testFrom: '2022-01', testTo: '2024-12' };
  const a = runOutlook({ dataDir: dir, liveDir: live, ...split });
  assert.equal(a.manifest.mode, 'forecast');
  assert.equal(a.manifest.last_observed_month, '2025-02');
  assert.equal(a.manifest.target_month, '2025-03');
  assert.deepEqual(a.report.live_months.map((m) => [m.month, m.usable]), [['2025-01', true], ['2025-02', true], ['2025-03', false]]);
  assert.deepEqual(a.manifest.nrt_months, ['2025-01', '2025-02']);
  assert.deepEqual(a.manifest.median_years, [2012, 2024]);
  const t = a.tiles.get('x10y10');
  assert.equal(t.target_month, '2025-03');
  assert.equal(t.no_skill.length, t.p.length);
  const h = runOutlook({ dataDir: dir, now: '2025-03-05T10:00:00Z', ...split });
  assert.equal(h.manifest.mode, 'hindcast');
  assert.equal(h.manifest.last_observed_month, '2024-12');
  assert.equal(h.manifest.target_month, '2025-01');
  fs.rmSync(dir, { recursive: true });
});

test('no-skill: a cell with median 0 is forecast but labeled, the others are not (V4 O2)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-'));
  makeBuild(dir);
  const f = path.join(dir, 'tiles', '1', 'x10y10.json');
  const t = JSON.parse(fs.readFileSync(f, 'utf8'));
  t.cell.forEach((c, i) => { if (c === 0) { t.viirs[i] = 0; if (t.noaa20[i] !== null) t.noaa20[i] = 0; } });
  fs.writeFileSync(f, JSON.stringify(t));
  const out = path.join(dir, 'out');
  runOutlook({ dataDir: dir, outDir: out, now: '2025-03-05T00:00:00Z', trainTo: '2020-12', testFrom: '2022-01', testTo: '2024-12', tileGate: false });
  const tile = JSON.parse(fs.readFileSync(path.join(out, 'tiles', 'x10y10.json'), 'utf8'));
  assert.equal(tile.no_skill.length, tile.cell.length);
  assert.ok(tile.cell.includes(0));
  tile.cell.forEach((c, i) => assert.equal(tile.no_skill[i], c === 0 ? 1 : 0, `cell ${c}`));
  fs.rmSync(dir, { recursive: true });
});

test('tile skill gate: a tile that is not scored gets no_skill on every cell; report and manifest carry the per-tile skill', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-'));
  makeBuild(dir);
  const out = path.join(dir, 'out');
  const r = runOutlook({ dataDir: dir, outDir: out, now: '2025-03-05T00:00:00Z', trainTo: '2020-12', testFrom: '2022-01', testTo: '2024-12' });
  const tile = JSON.parse(fs.readFileSync(path.join(out, 'tiles', 'x10y10.json'), 'utf8'));
  assert.ok(tile.no_skill.length > 0 && tile.no_skill.every((f) => f === 1));
  const rep = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')).tile_skill;
  assert.equal(rep.tiles.x10y10.scored, false);
  assert.equal(rep.tiles.x10y10.reason, 'few_cells');
  assert.equal(r.manifest.tile_skill.tiles_shown, 0);
  assert.equal(r.manifest.tile_skill.tiles_tested, 1);
  assert.equal(r.manifest.no_skill_cells, r.manifest.cells);
  fs.rmSync(dir, { recursive: true });
});

test('model flag: default is logistic unless GBT clearly wins; gbt is deterministic and keeps the output shape', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-'));
  makeBuild(dir);
  const split = { trainTo: '2020-12', testFrom: '2022-01', testTo: '2024-12', now: '2025-03-05T00:00:00Z' };
  const g1 = runOutlook({ dataDir: dir, model: 'gbt', ...split });
  const g2 = runOutlook({ dataDir: dir, model: 'gbt', ...split });
  assert.equal(g1.model.model, 'gbt');
  assert.deepEqual(g1.model.trees, g2.model.trees);
  assert.equal(g1.manifest.model, 'gbt');
  const t = [...g1.tiles.values()][0];
  assert.ok(t.p.length > 0 && t.p.every((p) => p >= 0 && p <= 1) && t.target_month === '2025-01');
  assert.ok(g1.model.compared.logistic.temporal && g1.model.compared.gbt.temporal);
  assert.equal(runOutlook({ dataDir: dir, model: 'logistic', ...split }).model.model, 'logistic');
  // The saved model must score exactly like the in-memory one: thresholds are data values, rounding flips splits.
  const saved = JSON.parse(JSON.stringify(g1.model));
  const { manifest, cells } = loadCells(dir);
  const { forecast } = buildSamples(cells, manifest.month0, null);
  for (const f of forecast) {
    const tile = g1.tiles.get(f.tile);
    assert.equal(+predictGbt(saved, f.xg).toFixed(3), tile.p[tile.cell.indexOf(f.cell)]);
  }
  fs.rmSync(dir, { recursive: true });
});

test('chooseModel: non-overlapping CI or clearly better wins, overlap keeps logistic, forced choice wins', () => {
  const mk = (b, ci, sb = b) => ({ temporal: { bss_persistence: b, bss_persistence_ci: ci }, spatial: { bss_persistence: sb } });
  const lg = mk(0.05, [0.03, 0.07]);
  assert.equal(chooseModel(lg, mk(0.09, [0.08, 0.10])).model, 'gbt'); // non-overlapping
  assert.equal(chooseModel(lg, mk(0.07, [0.055, 0.09])).model, 'gbt'); // clearly: +0.02, lower above logistic point
  assert.equal(chooseModel(lg, mk(0.06, [0.04, 0.08])).model, 'logistic'); // overlap, lower below point
  assert.equal(chooseModel(lg, mk(0.09, [0.08, 0.10], 0.0)).model, 'logistic'); // tile-blocked worse
  assert.equal(chooseModel(lg, mk(0.0, [-0.1, 0.1]), 'gbt').model, 'gbt');
});

test('shipRule: needs all-samples CI below 0 and no worse median > 1 or tile-blocked', () => {
  const d = (diff, lo, hi) => ({ diff, ci: [lo, hi] });
  const good = { all: d(-0.003, -0.006, -0.001), head: d(-0.002, -0.005, 0.001), spatial: d(-0.002, -0.006, 0.001), spatial_all: d(-0.003, -0.006, 0) };
  assert.equal(shipRule(good).passes, true);
  assert.equal(shipRule({ ...good, all: d(-0.003, -0.006, 0.001) }).passes, false); // upper bound above 0
  assert.equal(shipRule({ ...good, head: d(0.001, -0.002, 0.004) }).passes, false);
  assert.equal(shipRule({ ...good, spatial_all: d(0.0005, -0.002, 0.003) }).passes, false);
});

test('gbt-enso: deterministic, search on training years only, features at t (no later Nino), keeps the current default unless shipped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-'));
  makeBuild(dir);
  const split = { trainTo: '2020-12', testFrom: '2022-01', testTo: '2024-12', now: '2025-03-05T00:00:00Z' };
  const a = runOutlook({ dataDir: dir, model: 'gbt-enso', ...split });
  const b = runOutlook({ dataDir: dir, model: 'gbt-enso', ...split });
  assert.deepEqual(a.model.trees, b.model.trees);
  assert.deepEqual(a.model.tuning, b.model.tuning);
  assert.equal(a.model.model, 'gbt-enso');
  assert.equal(a.model.features.length, 10);
  assert.equal(a.model.tuning.grid.length, ENSO_GRID.depth.length * ENSO_GRID.lr.length);
  assert.deepEqual([a.model.nino34.month, a.model.nino34.fallback], ['2024-12', false]); // forecast issued after 2024-12
  assert.ok(a.model.decision.ship_rule.paired_brier_diff.vs_gbt.all.ci.length === 2);
  const d = runOutlook({ dataDir: dir, ...split });
  assert.equal(d.model.model, d.model.decision.ship_rule.passes ? 'gbt-enso' : 'gbt');
  fs.rmSync(dir, { recursive: true });
});

test('Nino features of a sample come from month t and t-3 only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-'));
  makeBuild(dir);
  const table = (bump) => {
    const values = {};
    for (let i = 0; i < 400; i++) values[addMonths('2000-01', i)] = i / 100;
    return { values: { ...values, ...bump } };
  };
  // the tables differ only after month t = 2020-06 (index 245): samples with target 246 must be identical
  const { cells } = loadCells(dir);
  const s1 = buildSamples(cells, '2000-01', table({})).samples.find((s) => s.T === 246 && s.xe);
  const s2 = buildSamples(cells, '2000-01', table({ '2020-07': 99, '2020-08': -99 })).samples.find((s) => s.T === 246 && s.xe);
  assert.deepEqual(s1.xe.slice(7, 9), [2.45, 2.42]); // t = 2020-06, t-3 = 2020-03
  assert.deepEqual(s1.xe, s2.xe);
  fs.rmSync(dir, { recursive: true });
});

test('hindcast: latest test month, predictions next to the observed outcome, out of sample; forecast tiles carry the median', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-'));
  makeBuild(dir);
  const out = path.join(dir, 'out');
  const r = runOutlook({ dataDir: dir, outDir: out, now: '2025-03-05T00:00:00Z', model: 'gbt', trainTo: '2020-12', testFrom: '2022-01', testTo: '2024-12' });
  const m = JSON.parse(fs.readFileSync(path.join(out, 'hindcast', 'manifest.json'), 'utf8'));
  const t = JSON.parse(fs.readFileSync(path.join(out, 'hindcast', 'tiles', 'x10y10.json'), 'utf8'));
  assert.equal(m.target_month, '2024-12');
  assert.equal(m.based_on_data_to, '2024-11-30');
  assert.equal(m.trained_to, '2020-12');
  assert.equal(t.target_month, '2024-12');
  const n = t.cell.length;
  for (const k of ['p', 'no_skill', 'observed', 'median', 'value']) assert.equal(t[k].length, n, k);
  t.cell.forEach((_, i) => assert.equal(t.observed[i], t.value[i] > t.median[i] ? 1 : 0));
  assert.equal(m.cells, n);
  assert.equal(m.cells_above_median, t.observed.reduce((a, b) => a + b, 0));
  assert.ok(m.brier >= 0 && m.brier <= 1);
  const hi = t.p.map((p, i) => (p >= 0.5 ? t.observed[i] : null)).filter((x) => x !== null);
  assert.equal(m.p_ge_half_cells, hi.length);
  assert.equal(m.p_ge_half_above_median, hi.reduce((a, b) => a + b, 0));
  assert.deepEqual(r.hindcast.manifest, m);
  for (const dir of [out, path.join(out, 'hindcast')]) {
    const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const manifest = read('manifest.json');
    assert.equal(manifest.bundle, 'tiles.json');
    assert.deepEqual(read(manifest.bundle), Object.fromEntries(manifest.tiles.map((id) => [id, read(`tiles/${id}.json`)])));
  }
  const f = JSON.parse(fs.readFileSync(path.join(out, 'tiles', 'x10y10.json'), 'utf8'));
  assert.equal(f.median.length, f.cell.length);
  fs.rmSync(dir, { recursive: true });
});

test('caveat fields: median_years in both manifests, nrt_months from the build products and live months', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-nrt-'));
  makeBuild(dir);
  const mf = path.join(dir, 'manifest.json');
  const split = { trainTo: '2020-12', testFrom: '2022-01', testTo: '2024-12' };
  const plain = runOutlook({ dataDir: dir, now: '2025-03-05T00:00:00Z', ...split });
  assert.deepEqual(plain.manifest.median_years, [2013, 2024]); // 2012-01 is a known partial month
  assert.deepEqual(plain.hindcast.manifest.median_years, [2012, 2023]);
  assert.equal(plain.manifest.nrt_months, null);
  assert.deepEqual(validateOutlookManifest(plain.manifest), []);
  assert.deepEqual(validateOutlookManifest(plain.hindcast.manifest, { hindcast: true }), []);
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  // 2024-10 and 2024-11 from S-NPP (NRT); 2024-12 flagged only for MODIS, which the model does not use.
  fs.writeFileSync(mf, JSON.stringify({ ...m, nrt_months: { modis: ['2024-12'], viirs: ['2024-10', '2024-11'], noaa20: [] } }));
  const r = runOutlook({ dataDir: dir, now: '2025-03-05T00:00:00Z', ...split });
  assert.deepEqual(r.manifest.nrt_months, ['2024-10', '2024-11']);
  assert.deepEqual(validateOutlookManifest(r.manifest), []);
  fs.rmSync(dir, { recursive: true });
});

// One live tile, one cell, 5 detections a day from 2025-01-01 to 2025-02-28; `skip` days are left out of the NOAA-20 coverage by partial_days.
const liveFixture = ({ skip = [], mask = true } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-lm-'));
  fs.mkdirSync(path.join(dir, 'tiles', '0.1'), { recursive: true });
  const day = Array.from({ length: 59 }, (_, d) => d);
  fs.writeFileSync(path.join(dir, 'tiles', '0.1', 'x10y10.json'), JSON.stringify({ cell: day.map(() => 0), day, modis: day.map(() => null), viirs: day.map(() => null), noaa20: day.map(() => 5) }));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    fetched_at: '2025-03-05T10:00:00Z', day0: '2025-01-01', last_day: '2025-03-04', tiles: ['x10y10'], ...(mask ? { static_mask: { data_version: 'v1', cells: 1 } } : {}),
    coverage: { noaa20: ['2025-01-01', '2025-03-04'] }, partial_days: { noaa20: skip },
  }));
  return dir;
};
const jan = (n) => `2025-01-${String(n).padStart(2, '0')}`;
// A tile whose January table is strongly front-loaded: 60% of the month by day 10, exp 1000, small errors.
const front = (usable = true) => {
  const s = Array.from({ length: 31 }, (_, d) => (d < 10 ? 0.06 * (d + 1) : 0.6 + 0.4 * (d - 9) / 21));
  const row = { n: 10, exp: usable ? 1000 : 100, s, e: [0.1, 0.05, 0.02] };
  const flat = { n: 10, exp: 1000, s: Array.from({ length: 31 }, (_, d) => (d + 1) / 31), e: [0.1, 0.05, 0.02] };
  return { error_days: [10, 15, 20], tiles: { x10y10: [row, ...Array(11).fill(flat)] } };
};

test('liveMonths: a month with 3 missing days is usable and scaled by the tile\'s own share, 4 missing is not; no static mask, no months', () => {
  const manifest = { month0: '2000-01' };
  const three = liveMonths(liveFixture({ skip: [jan(1), jan(2), jan(3)] }), manifest, 2, null);
  assert.deepEqual(three.list.find((m) => m.month === '2025-01'), { month: '2025-01', counted: 28, days: 31, usable: true });
  // Even share: 28 of 31 days; 28 x 5 x K 2 / (28 / 31).
  const jIdx = 25 * 12;
  assert.ok(Math.abs([...three.months.get(jIdx).values()][0] - (28 * 5 * 2) / (28 / 31)) < 1e-9);
  const four = liveMonths(liveFixture({ skip: [jan(1), jan(2), jan(3), jan(4)] }), manifest, 2, null);
  assert.equal(four.list.find((m) => m.month === '2025-01').usable, false);
  assert.equal(four.months.has(jIdx), false);
  assert.equal(liveMonths(liveFixture({ mask: false }), manifest, 2, null).months.size, 0, 'a live build without the static mask is not used');
});

test('liveMonths: the share comes from the tile\'s table when the tile-month passes the timing rule, else even; no type scaling', () => {
  const manifest = { month0: '2000-01' };
  const dir = liveFixture({ skip: [jan(20), jan(21), jan(22)] });
  const own = liveMonths(dir, manifest, 1, front(true));
  // counted: days 1-19 and 23-31; share = 1 - (s[22] - s[19]) with s[d-1] cumulative: days 20-22 hold s[21] - s[18].
  const s = front(true).tiles.x10y10[0].s;
  const frac = 1 - (s[21] - s[18]);
  assert.ok(Math.abs([...own.months.get(25 * 12).values()][0] - (28 * 5) / frac) < 1e-9);
  const failing = liveMonths(dir, manifest, 1, front(false));
  assert.ok(Math.abs([...failing.months.get(25 * 12).values()][0] - (28 * 5) / (28 / 31)) < 1e-9, 'exp under 300: an even share');
  const noTable = liveMonths(dir, manifest, 1, { error_days: [10, 15, 20], tiles: {} });
  assert.ok(Math.abs([...noTable.months.get(25 * 12).values()][0] - (28 * 5) / (28 / 31)) < 1e-9, 'no table for the tile: an even share');
});

test('liveMonths: each 1 deg cell is scaled by its own 10 deg tile, edge cells included; an old national daily-share.json means even shares', () => {
  const manifest = { month0: '2000-01' };
  const dir = liveFixture({ skip: [jan(20), jan(21), jan(22)] });
  // A second tile whose only cell is the last 0.1 deg cell (top row, east column), the corner of 1 deg cell 99.
  const day = Array.from({ length: 59 }, (_, d) => d);
  fs.writeFileSync(path.join(dir, 'tiles', '0.1', 'x11y10.json'), JSON.stringify({ cell: day.map(() => 9999), day, modis: day.map(() => null), viirs: day.map(() => null), noaa20: day.map(() => 5) }));
  const lm = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...lm, tiles: ['x10y10', 'x11y10'] }));
  const doc = { error_days: [10, 15, 20], tiles: { x11y10: front(true).tiles.x10y10 } };
  const jan25 = liveMonths(dir, manifest, 1, doc).months.get(25 * 12);
  const s = doc.tiles.x11y10[0].s;
  assert.deepEqual([...jan25.keys()].sort(), ['x10y10:0', 'x11y10:99']);
  assert.ok(Math.abs(jan25.get('x11y10:99') - (28 * 5) / (1 - (s[21] - s[18]))) < 1e-9, 'its own tile\'s table');
  assert.ok(Math.abs(jan25.get('x10y10:0') - (28 * 5) / (28 / 31)) < 1e-9, 'the neighbor tile has no table: even');
  const old = liveMonths(dir, manifest, 1, { share: Array.from({ length: 12 }, () => Array.from({ length: 31 }, (_, d) => (d + 1) / 31)) }).months.get(25 * 12);
  for (const v of old.values()) assert.ok(Math.abs(v - (28 * 5) / (28 / 31)) < 1e-9, 'the retired national table is not read');
});
