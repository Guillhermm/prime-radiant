import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMPACT, PLACEHOLDER_CLASS, RADIANT, monthAngles, placeholderCells, stepSlice, radiantLabel, radiantModel, ringRadii, sectorPath, selectionShape } from './radiant.js';
import { PROV_ARC, provisionalArcs, provisionalWords } from './radiant.js';

const cells = [];
for (let y = 2001; y <= 2003; y++) for (let m = 1; m <= 12; m++) cells.push({ year: y, month: m, value: m === 2 && y === 2002 ? null : m * 10 });

test('January starts at 12 o clock and the twelve slices tile the circle clockwise', () => {
  const [a0] = monthAngles(1, 0);
  assert.equal(a0, -Math.PI / 2);
  const [, a1] = monthAngles(12, 0);
  assert.ok(Math.abs(a1 - (Math.PI * 3) / 2) < 1e-9);
  const [g0, g1] = monthAngles(4);
  assert.ok(Math.abs(g1 - g0 - (Math.PI / 6 - RADIANT.gap)) < 1e-9, 'each side gives up half the gap');
  const [, end3] = monthAngles(3);
  assert.ok(Math.abs(g0 - end3 - RADIANT.gap) < 1e-9, 'one gap per month boundary, not two');
});

test('rings split the band from inner to outer radius evenly, oldest inside', () => {
  const [ri0, ro0] = ringRadii(0, 3);
  const [ri2, ro2] = ringRadii(2, 3);
  assert.equal(ri0, RADIANT.inner + RADIANT.hairline);
  assert.equal(ro2, RADIANT.outer - RADIANT.hairline);
  assert.ok(Math.abs((ro0 - ri0) - (ro2 - ri2)) < 1e-9);
});

test('a sector path is a closed shape with two arcs', () => {
  const d = sectorPath(10, 20, 0, Math.PI / 2);
  assert.match(d, /^M20 0A20 20 0 0 1 0 20L0 10A10 10 0 0 0 10 0Z$/);
});

test('model: one slice per month with data, null months draw nothing, classes from the density bins', () => {
  const m = radiantModel(cells, { aoiCells: 1000 });
  assert.deepEqual(m.years, [2001, 2002, 2003]);
  assert.equal(m.slices.length, 35);
  assert.ok(!m.slices.some((s) => s.year === 2002 && s.month === 2));
  const jan01 = m.slices.find((s) => s.year === 2001 && s.month === 1);
  assert.equal(jan01.ring, 0);
  assert.equal(jan01.bin, 2, '10 fire-cell-days in 1,000 cells is a density of 10: class 4-15');
  assert.equal(m.labels.length, 12);
  assert.equal(m.labels[0].text, 'J');
  assert.ok(m.labels[0].x > 0 && m.labels[0].y < 0, 'January label sits just right of 12 o clock');
  assert.equal(radiantModel(cells, { aoiCells: 1000, labels: false }).labels.length, 0);
});

test('selection outlines the cell and its month spoke; a year outside the rings gives null', () => {
  const s = selectionShape([2001, 2002, 2003], { year: 2002, month: 9 });
  assert.match(s.cell, /^M.*Z$/);
  assert.match(s.spoke, /^M.*Z$/);
  assert.equal(selectionShape([2001], { year: 1999, month: 1 }), null);
});

test('accessible label names the first and last ring', () => {
  assert.match(radiantLabel([2001, 2026]), /from 2001 inside to 2026 on the rim/);
  assert.match(radiantLabel([]), /no data/);
});

test('compact Radiant drops ring hairlines and narrows the spoke gap', () => {
  const pathOf = (o) => radiantModel(cells, { aoiCells: 1000, ...o }).slices.find((x) => x.year === 2001 && x.month === 1).d;
  const [ri, ro] = ringRadii(0, 3, { ...RADIANT, hairline: COMPACT.hairline });
  const [a0, a1] = monthAngles(1, COMPACT.gap);
  assert.equal(pathOf({ compact: true }), sectorPath(ri, ro, a0, a1));
  assert.notEqual(pathOf({ compact: true }), pathOf({}));
  assert.equal(ri, RADIANT.inner, 'no hairline at the inner edge');
});

test('zero is drawn as the empty class, null is not drawn at all', () => {
  const m = radiantModel([{ year: 2001, month: 1, value: 0 }, { year: 2001, month: 2, value: null }], { aoiCells: 1000 });
  assert.equal(m.slices.length, 1);
  assert.equal(m.slices[0].month, 1);
  assert.equal(m.slices[0].bin, 0);
});

test('classOf recolors slices (the anomaly ramp on the Anomalies tab); the default is the density class', () => {
  const two = [{ year: 2024, month: 1, value: 5, rank: 0.95 }, { year: 2024, month: 2, value: 0, rank: 0.1 }];
  assert.ok(radiantModel(two, { aoiCells: 100 }).slices.every((s) => s.cls.startsWith('rb rb-')));
  const m = radiantModel(two, { aoiCells: 100, classOf: (c) => `rd-${Math.floor(c.rank * 10)}` });
  assert.deepEqual(m.slices.map((s) => s.cls), ['rd-9', 'rd-1']);
});

test('placeholderCells covers every month of the record, across years', () => {
  const c = placeholderCells({ from: '2000-11', to: '2002-02' });
  assert.equal(c.length, 16);
  assert.deepEqual(c[0], { year: 2000, month: 11, value: 0 });
  assert.deepEqual(c.at(-1), { year: 2002, month: 2, value: 0 });
  assert.deepEqual(placeholderCells({ from: '2010-05', to: '2010-05' }), [{ year: 2010, month: 5, value: 0 }]);
});

test('the placeholder model has the final geometry: same years and slices as the data', () => {
  const span = placeholderCells({ from: '2000-11', to: '2002-02' });
  const ph = radiantModel(span, { aoiCells: 1, classOf: () => PLACEHOLDER_CLASS });
  const real = radiantModel(span.map((c) => ({ ...c, value: 5 })), { aoiCells: 10 });
  assert.deepEqual(ph.years, real.years);
  assert.deepEqual(ph.slices.map((s) => s.d), real.slices.map((s) => s.d));
  assert.ok(ph.slices.every((s) => s.cls === 'rb rb-ph'));
});

test('stepSlice moves through time, by month and by year, and skips missing slices', () => {
  // Nov 2000 to Feb 2002 with Jan 2001 missing.
  const slices = placeholderCells({ from: '2000-11', to: '2002-02' }).filter((c) => !(c.year === 2001 && c.month === 1));
  assert.deepEqual(stepSlice(slices, { year: 2000, month: 12 }, 'ArrowRight'), { year: 2001, month: 2 }, 'skips the gap, across the year');
  assert.deepEqual(stepSlice(slices, { year: 2001, month: 2 }, 'ArrowLeft'), { year: 2000, month: 12 });
  assert.deepEqual(stepSlice(slices, { year: 2001, month: 2 }, 'ArrowUp'), { year: 2002, month: 2 }, 'one ring out');
  assert.deepEqual(stepSlice(slices, { year: 2001, month: 11 }, 'ArrowDown'), { year: 2000, month: 11 }, 'one ring in');
  assert.deepEqual(stepSlice(slices, { year: 2001, month: 11 }, 'ArrowUp'), { year: 2001, month: 11 }, 'no Nov 2002: stays');
  assert.deepEqual(stepSlice(slices, { year: 2002, month: 2 }, 'ArrowRight'), { year: 2002, month: 2 }, 'at the edge');
  assert.deepEqual(stepSlice(slices, null, 'ArrowLeft'), { year: 2002, month: 2 }, 'starts at the latest month');
  assert.deepEqual(stepSlice(slices, { year: 2001, month: 5 }, 'Home'), { year: 2000, month: 11 });
  assert.deepEqual(stepSlice(slices, { year: 2001, month: 5 }, 'End'), { year: 2002, month: 2 });
  assert.equal(stepSlice(slices, { year: 2001, month: 5 }, 'Enter'), null);
  assert.equal(stepSlice([], null, 'ArrowLeft'), null);
});

test('provisional arc: one per run of NRT months with data, 2 units outside the rim, named in the label', () => {
  const nrt = (year, month, value = 5) => ({ year, month, value, provisional: true });
  const cs = [{ year: 2026, month: 7, value: 9 }, nrt(2026, 8), nrt(2026, 9), nrt(2026, 10)];
  const arcs = provisionalArcs(cs);
  assert.equal(arcs.length, 1);
  assert.deepEqual([arcs[0].from, arcs[0].to], ['2026-08', '2026-10']);
  assert.equal(PROV_ARC.r, RADIANT.outer + 2);
  assert.match(arcs[0].d, new RegExp(`A${PROV_ARC.r} ${PROV_ARC.r} 0 0 1 `), 'a quarter turn is a small arc');
  assert.equal(provisionalWords(cs), 'Aug–Oct 2026 provisional');
  assert.equal(provisionalWords([nrt(2025, 12), nrt(2026, 1)]), 'Dec 2025–Jan 2026 provisional');
  assert.equal(provisionalWords([{ ...nrt(2026, 10), value: null }]), '', 'a month without data draws no arc');
  assert.equal(provisionalArcs([nrt(2026, 2), nrt(2026, 4)]).length, 2, 'a gap splits the arc');
  assert.deepEqual(radiantModel(cs, { aoiCells: 10 }).arcs, arcs);
});
