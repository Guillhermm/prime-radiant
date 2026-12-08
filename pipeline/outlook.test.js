import test from 'node:test';
import assert from 'node:assert/strict';
import { hindcastOf, maxOf, minOf, tileCalibrations, tileSkill, tileSkillSummary, yearsBetween, TILE_RULE } from './outlook.js';
import { bootstrapCellBss } from '../core/outlook.js';

const s = (cell, T, y, med, value) => ({ tile: 'x10y10', cell, T, y, med, value });

test('hindcastOf takes the latest target month only and counts hits and Brier from the rounded p', () => {
  const rows = [s(0, 5, 1, 4, 9), s(1, 5, 0, 5, 2), s(2, 5, 1, 0.5, 3), s(3, 4, 1, 4, 9)];
  const fitted = { kind: 'gbt', counts: { train_to: '2020-12' }, raw: { all: { s: rows, p: [0.8, 0.6, 0.2, 0.9] } } };
  const { manifest: m, tiles } = hindcastOf(fitted, '2000-01');
  assert.equal(m.target_month, '2000-06');
  assert.equal(m.based_on_data_to, '2000-05-31');
  assert.equal(m.cells, 3);
  assert.equal(m.no_skill_cells, 1);
  assert.equal(m.cells_above_median, 2);
  assert.equal(m.p_ge_half_cells, 2);
  assert.equal(m.p_ge_half_above_median, 1);
  assert.equal(m.p_ge_half_hit_share, 0.5);
  assert.equal(m.skill_cells, 2);
  assert.equal(m.brier, +((0.04 + 0.36 + 0.64) / 3).toFixed(4));
  assert.equal(m.brier_skill_cells, +((0.04 + 0.36) / 2).toFixed(4));
  assert.deepEqual(tiles.get('x10y10').no_skill, [0, 0, 1]);
  assert.deepEqual(tiles.get('x10y10').observed, [1, 0, 1]);
});

test('hindcastOf returns null with no test samples', () => {
  assert.equal(hindcastOf({ kind: 'gbt', counts: {}, raw: { all: { s: [], p: [] } } }, '2000-01'), null);
});

test('maxOf and minOf handle a global-size sample list that Math.max(...spread) cannot', () => {
  const items = Array.from({ length: 2_000_000 }, (_, i) => ({ T: (i * 7919) % 1_000_003 }));
  assert.throws(() => Math.max(...items.map((s) => s.T)), RangeError, 'the spread overflows at this size');
  assert.equal(maxOf(items, (s) => s.T), 1_000_002);
  assert.equal(minOf(items, (s) => s.T), 0);
  assert.equal(maxOf([], (s) => s), -Infinity);
});

const YEARS = ['2022', '2023', '2024', '2025'];
const refs = (n0 = 40, n1 = 40) => new Map([['x10y10', { n: [n0, n1], persistence: [0.5, 0.5] }]]);
// month0 2022-01: T = 0, 12, 24, 36 fall in 2022..2025. Persistence 0.5 everywhere, so its squared error is 0.25.
const fixture = ({ cells = 30, years = YEARS, p = (y, yr) => y }) => {
  const s = [], pr = [];
  for (let c = 0; c < cells; c++) for (const yr of years) {
    const y = c % 2;
    s.push({ tile: 'x10y10', cell: c, T: (+yr - 2022) * 12, y, above: (c >> 1) % 2 });
    pr.push(p(y, yr));
  }
  return { s, p: pr };
};

test('yearsBetween lists the calendar years of the test window', () => {
  assert.deepEqual(yearsBetween('2022-01', '2025-12'), YEARS);
});

test('tileCalibrations refits persistence on each tile alone and keeps the counts', () => {
  const train = [
    { tile: 'a', above: 0, y: 0 }, { tile: 'a', above: 0, y: 1 }, { tile: 'a', above: 1, y: 1 },
    { tile: 'b', above: 1, y: 0 },
  ];
  const m = tileCalibrations(train);
  assert.deepEqual(m.get('a'), { n: [2, 1], persistence: [0.5, 1] });
  assert.deepEqual(m.get('b'), { n: [0, 1], persistence: [null, 0] });
});

test('tileSkill passes a tile whose model beats its persistence every year', () => {
  const r = tileSkill(fixture({}), refs(), YEARS, '2022-01').get('x10y10');
  assert.equal(r.scored, true);
  assert.equal(r.pass, true);
  assert.equal(r.n, 120);
  assert.equal(r.cells, 30);
  assert.equal(r.bss, 1);
  assert.deepEqual(r.ci, [1, 1]);
  assert.equal(r.years_positive, 4);
});

test('tileSkill fails a tile that only matches its persistence (BSS 0, lower bound not above 0)', () => {
  const r = tileSkill(fixture({ p: () => 0.5 }), refs(), YEARS, '2022-01').get('x10y10');
  assert.equal(r.scored, true);
  assert.equal(r.bss, 0);
  assert.equal(r.pass, false);
});

test('tileSkill does not score a tile with 29 cells, a missing test year or thin training', () => {
  const run = (f, ref = refs()) => tileSkill(f, ref, YEARS, '2022-01').get('x10y10');
  assert.deepEqual([run(fixture({ cells: 29 })).scored, run(fixture({ cells: 29 })).reason], [false, 'few_cells']);
  assert.equal(run(fixture({ years: YEARS.slice(0, 3) })).reason, 'missing_test_year');
  assert.equal(run(fixture({}), refs(29, 40)).reason, 'few_training_samples');
  assert.equal(run(fixture({}), refs(40, 29)).pass, false);
  assert.equal(run(fixture({}), new Map()).reason, 'few_training_samples');
});

test('tileSkill needs BSS above 0 in at least 3 years: a year equal to persistence still passes, 4 would not', () => {
  const f = fixture({ p: (y, yr) => (yr === '2025' ? 0.5 : y) });
  const r = tileSkill(f, refs(), YEARS, '2022-01').get('x10y10');
  assert.equal(r.years_positive, 3);
  assert.equal(r.bss_by_year['2025'], 0);
  assert.equal(r.pass, true);
  assert.equal(tileSkill(f, refs(), YEARS, '2022-01', { ...TILE_RULE, min_years_positive: 4 }).get('x10y10').pass, false);
});

test('tileSkill is deterministic', () => {
  const f = fixture({ p: (y, yr) => (yr === '2025' ? 0.6 : y * 0.9 + 0.05) });
  assert.deepEqual(tileSkill(f, refs(), YEARS, '2022-01'), tileSkill(f, refs(), YEARS, '2022-01'));
});

test('bootstrapCellBss resamples cells and years and returns null with no usable draw', () => {
  const blocks = [];
  for (let c = 0; c < 10; c++) for (const year of ['a', 'b']) blocks.push({ cell: c, year, sm: 0.1, sp: 0.2 });
  const [lo, hi] = bootstrapCellBss(blocks, { draws: 50 });
  assert.ok(Math.abs(lo - 0.5) < 1e-12 && Math.abs(hi - 0.5) < 1e-12);
  assert.equal(bootstrapCellBss([{ cell: 1, year: 'a', sm: 0, sp: 0 }], { draws: 5 }), null);
});

test('tileSkillSummary counts scored and shown tiles and the expected chance passes', () => {
  const skills = new Map([['x1y1', { scored: true, pass: true }], ['x2y2', { scored: true, pass: false }], ['x3y3', { scored: false, pass: false, reason: 'few_cells' }]]);
  const { summary, tiles } = tileSkillSummary(skills, ['x1y1', 'x2y2', 'x9y9']);
  assert.equal(summary.tiles_tested, 3);
  assert.equal(summary.tiles_scored, 2);
  assert.equal(summary.tiles_shown, 1);
  assert.equal(summary.expected_chance_passes, 0.075, 'V9 rule S: tiles tested x 0.025');
  assert.equal(summary.forecast_tiles_hidden, 2);
  assert.deepEqual(summary.shown, ['x1y1']);
  assert.equal(tiles.x3y3.reason, 'few_cells');
});

test('hindcastOf flags every cell of a tile that failed the skill rule as no_skill', () => {
  const rows = [s(0, 5, 1, 4, 9), s(1, 5, 0, 5, 2)];
  const fitted = { kind: 'gbt', counts: { train_to: '2020-12' }, raw: { all: { s: rows, p: [0.8, 0.6] } } };
  assert.deepEqual(hindcastOf(fitted, '2000-01', { tileOk: () => false }).tiles.get('x10y10').no_skill, [1, 1]);
  assert.deepEqual(hindcastOf(fitted, '2000-01', { tileOk: () => true }).tiles.get('x10y10').no_skill, [0, 0]);
});
