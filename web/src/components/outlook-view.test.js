import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BANNED } from '../outlook-copy.js';
import { areaSquares, areaSummary, binOf, cardModel, chanceBin, outcomeOf, outlookMap, outlookTable, pctOf, squareLine } from './outlook-view.js';

const sq = (w, s, p, extra = {}) => ({ key: `${w},${s}`, w, s, p, noSkill: false, median: 10, ...extra });
const month = (target, checked, list) => ({
  target, checked, basedOn: checked ? '2025-11-30' : '2025-12-31', trainedTo: '2020-12', archiveEnd: '2025-12',
  baseRate: checked ? 0.4512 : null, summary: checked ? { brier: 0.2192, shareAbove: 0.3474, half: 202, halfAbove: 110 } : null,
  squares: new Map(list.map((q) => [q.key, q])),
});
const dec = month('2025-12', true, [
  sq(-48, -10, 0.62, { observed: true, value: 19, median: 14 }),
  sq(-47, -10, 0.3, { observed: true, value: 30, median: 14 }),
  sq(-48, -11, 0.5, { observed: false, value: 2, median: 14 }),
  sq(-47, -11, 0.7, { observed: true, value: 15, median: 14 }),
  sq(-60, -20, 0.2, { noSkill: true, observed: true, value: 2, median: 1 }),
]);
const jan = month('2026-01', false, [sq(-48, -10, 0.41), sq(-47, -10, 0.66), sq(-46, -10, 0.58), sq(-47, -11, 0.2, { noSkill: true, median: 0 })]);
const model = outlookMap([dec, jan]);
const track = { bss: 0.0604, ci: [0.0454, 0.0772], from: '2022', to: '2025', trainedTo: '2020' };
const tocantins = { bbox: [-48, -11, -46, -9], name: 'Tocantins' };

const strings = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);

test('bins use the whole percent; 46-54% is the even-chance band', () => {
  assert.equal(pctOf(0.549), 55);
  assert.deepEqual([34, 35, 45, 46, 54, 55, 64, 65].map(chanceBin), ['ol-b2', 'ol-b1', 'ol-b1', 'ol-0', 'ol-0', 'ol-a1', 'ol-a1', 'ol-a2']);
});

test('outcome: with or against the lean, no lean, too close to call, no skill, missing', () => {
  assert.equal(outcomeOf(sq(0, 0, 0.62, { observed: true, value: 19, median: 14 })), 'with');
  assert.equal(outcomeOf(sq(0, 0, 0.62, { observed: false, value: 9, median: 14 })), 'against');
  assert.equal(outcomeOf(sq(0, 0, 0.45, { observed: false, value: 9, median: 14 })), 'with');
  assert.equal(outcomeOf(sq(0, 0, 0.3, { observed: true, value: 30, median: 14 })), 'against');
  assert.equal(outcomeOf(sq(0, 0, 0.5, { observed: false, value: 2, median: 14 })), 'none');
  assert.equal(outcomeOf(sq(0, 0, 0.7, { observed: true, value: 15, median: 14 })), 'close');
  assert.equal(outcomeOf(sq(0, 0, 0.7, { noSkill: true, observed: true, value: 15, median: 1 })), 'noskill');
  assert.equal(outcomeOf(sq(0, 0, 0.7)), 'missing');
});

test('binOf: the chance ramp, the two outcome fills, hatch for no skill, none when absent', () => {
  assert.equal(binOf(dec, 'hindcast', '-48,-10'), 'ol-a1');
  assert.equal(binOf(dec, 'happened', '-48,-10'), 'ol-a2');
  assert.equal(binOf(dec, 'happened', '-48,-11'), 'ol-b2');
  assert.equal(binOf(dec, 'happened', '-60,-20'), 'ol-ns');
  assert.equal(binOf(jan, 'happened', '-48,-10'), 'ol-b1', 'an unchecked month has no outcome layer');
  assert.equal(binOf(jan, 'hindcast', '-60,-20'), 'none');
});

test('one map for both months: the union of squares, and an area lists its squares nearest the center first', () => {
  assert.equal(model.squares.length, 6);
  assert.deepEqual([model.west, model.east, model.south, model.north], [-60, -45, -20, -9]);
  assert.deepEqual(areaSquares(model, [-48, -10, -47, -9]).map((q) => q.key), ['-48,-10']);
  assert.equal(areaSquares(model, tocantins.bbox).length, 4, 'a square on the east edge is outside');
  assert.deepEqual(areaSquares(model, null), []);
});

test('area summary counts outcomes in a checked month and leans in an unchecked one', () => {
  const keys = areaSquares(model, tocantins.bbox).map((q) => q.key);
  assert.deepEqual(areaSummary(dec, keys), { withLean: 1, called: 2, close: 1, noLean: 1 });
  assert.deepEqual(areaSummary(jan, keys), { skill: 2, above: 1 });
});

test('December card: both rows, the outcome, the note, the month score and the track record', () => {
  const c = cardModel(dec, model, { area: { bbox: [-48, -10, -47, -9], name: 'Tocantins' }, track });
  assert.equal(c.eyebrow, 'Your area · 9.5°S 47.5°W · Tocantins');
  assert.deepEqual(c.rows.map((r) => [r.label, r.bin, r.value, r.note]), [
    ['Hindcast', 'ol-a1', '62%', 'leaned above usual'],
    ['What happened', 'ol-a2', '19 fire-cell-days', 'above usual (14)'],
  ]);
  assert.equal(c.verdict, 'Went with the lean.');
  assert.match(c.note, /^A 60% lean still goes the other way/);
  assert.equal(c.bar, 62);
  assert.match(c.caveat, /^December is late season/);
  assert.deepEqual(c.dl.map(([k]) => k), ['Run as if issued', 'Model'], 'one square: no Area line');
  assert.deepEqual(c.scored.map(([k]) => k), ['Month score', 'Track record'], 'the scores fold under How it scored');
});

test('an area of several squares gets the Area line; a pick outside it is named as a picked square', () => {
  const c = cardModel(dec, model, { area: tocantins, track });
  assert.deepEqual(c.dl[0], ['Area', '1 of 2 squares went with the lean, 1 too close to call, 1 no lean.']);
  const p = cardModel(dec, model, { area: tocantins, picked: '-60,-20' });
  assert.equal(p.eyebrow, 'Picked square · 19.5°S 59.5°W');
  assert.equal(p.verdict, 'No skill here. 2 fire-cell-days happened; usual is 1.');
  assert.equal(p.bar, null);
  assert.equal(p.rows[0].value, 'No skill');
});

test('January card: the hindcast row only, not checked, no score', () => {
  const c = cardModel(jan, model, { area: tocantins, track });
  assert.deepEqual(c.rows.map((r) => r.value), ['41%']);
  assert.equal(c.rows[0].note, 'leans at or below usual');
  assert.equal(c.verdict, null);
  assert.equal(c.notChecked, 'Not checked: our archive ends December 2025.');
  assert.deepEqual(c.dl[0], ['Area', '1 of 2 squares lean above usual.']);
  assert.deepEqual(c.scored.map(([k]) => k), ['Track record'], 'no month score without an outcome');
});

test('outside Brazil, an empty area and a square missing that month say so, with no numbers', () => {
  const out = cardModel(dec, model, { area: { bbox: [10, 40, 12, 42], name: 'Rome' } });
  assert.equal(out.message, 'The hindcast covers Brazil only.');
  assert.deepEqual(out.rows, []);
  assert.equal(cardModel(dec, model, { area: { bbox: [-55, -15, -54, -14] } }).message, 'No hindcast squares fall in this area.');
  assert.equal(cardModel(jan, model, { area: { bbox: [-60, -20, -59, -19] } }).message, 'No hindcast for this square in January 2026.');
});

test('a square reads the layer on screen first, then the other one', () => {
  const q = model.byKey.get('-48,-10');
  assert.equal(squareLine(dec, 'hindcast', q), '9.5°S 47.5°W: hindcast 62%, leaned above usual; happened: above usual, 19 fire-cell-days.');
  assert.equal(squareLine(dec, 'happened', q), '9.5°S 47.5°W: happened: above usual, 19 fire-cell-days; hindcast 62%, leaned above usual.');
  assert.equal(squareLine(jan, 'hindcast', q), '9.5°S 47.5°W: hindcast 41%, leans at or below usual.');
});

test('every square has its percent in its name, except no-skill squares, which say so', () => {
  for (const m of [dec, jan]) {
    for (const q of model.squares) {
      const s = m.squares.get(q.key);
      if (!s) continue;
      const line = squareLine(m, 'hindcast', q);
      assert.ok(s.noSkill ? line.includes('no skill') : line.includes(`${pctOf(s.p)}%`), line);
    }
  }
});

test('table: sorted by chance, no-skill rows last, five columns when checked and two when not', () => {
  const t = outlookTable(dec);
  assert.equal(t.columns.length, 5);
  assert.deepEqual(t.rows.map((r) => r.cells[0]), ['70%', '62%', '50%', '30%', 'No skill']);
  assert.deepEqual(t.rows[0].cells, ['70%', '14', '15', 'yes', 'too close to call']);
  assert.equal(outlookTable(jan).columns.length, 2);
});

test('no card, line or table of the view uses a banned phrase', () => {
  const texts = [];
  for (const m of [dec, jan]) {
    for (const q of model.squares) {
      texts.push(...strings(cardModel(m, model, { area: tocantins, picked: q.key, track })), squareLine(m, 'hindcast', q), squareLine(m, 'happened', q));
    }
    texts.push(...strings(outlookTable(m)));
  }
  for (const t of texts) for (const w of BANNED) assert.ok(!t.toLowerCase().includes(w), `"${w}" in: ${t}`);
});
