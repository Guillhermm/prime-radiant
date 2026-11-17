import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BANNED, COPY, MONTH_FACTS, dayAfter, dayName, monthName } from './outlook-copy.js';

const dec = { target: '2025-12', checked: true, basedOn: '2025-11-30', trainedTo: '2020-12', archiveEnd: '2025-12', baseRate: 0.4512, summary: { brier: 0.2192, shareAbove: 0.3474, half: 202, halfAbove: 110 } };
const jan = { target: '2026-01', checked: false, basedOn: '2025-12-31', trainedTo: '2020-12', archiveEnd: '2025-12', baseRate: null, summary: null };
const track = { bss: 0.0604, ci: [0.0454, 0.0772], from: '2022', to: '2025', trainedTo: '2020' };

/** Every string COPY can produce for the two months, with the sample arguments the view passes. */
const allCopy = () => {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    else if (typeof v === 'function') {
      for (const args of [[dec], [jan], [dec, 'happened'], [jan, 'hindcast'], [70, true], [30, false], [50, true], ['12', '9'], [true, '9'], [false, '9'], [track],
        [{ withLean: 2, called: 3, close: 1, noLean: 1 }], [{ above: 1, skill: 4 }], ['9.5°S 47.5°W', 'Tocantins'], [true], [false]]) {
        try { walk(v(...args)); } catch { /* a function that does not take these arguments */ }
      }
    }
  };
  walk(COPY);
  walk(MONTH_FACTS);
  return out.filter(Boolean);
};

test('no string of the view uses a banned phrase (gate V5)', () => {
  const strings = allCopy();
  assert.ok(strings.length > 60, `walked ${strings.length} strings`);
  for (const s of strings) for (const word of BANNED) assert.ok(!s.toLowerCase().includes(word), `"${word}" in: ${s}`);
});

test('the banned list holds the gate V5 words', () => {
  for (const w of ['fire risk', 'fire forecast', 'forecast', 'next month', 'prediction', 'equal chances', 'untouched']) assert.ok(BANNED.includes(w), w);
});

test('dates and months read as the gate wrote them', () => {
  assert.equal(monthName('2025-12'), 'December 2025');
  assert.equal(dayName('2025-11-30'), '30 Nov 2025');
  assert.equal(dayAfter('2025-11-30'), '2025-12-01');
  assert.equal(dayAfter('2025-12-31'), '2026-01-01');
  assert.equal(COPY.issued(dec), '1 Dec 2025, using hotspots to 30 Nov 2025');
  assert.equal(COPY.issued(jan), '1 Jan 2026, using hotspots to 31 Dec 2025');
});

test('titles name the target month, never a relative one', () => {
  assert.equal(COPY.title(dec), 'Hindcast for December 2025, checked against what happened');
  assert.equal(COPY.title(jan), 'Hindcast for January 2026, not checked: our archive ends December 2025.');
  assert.match(COPY.caveat(jan), /^Chance that January 2026 hotspot activity/);
});

test('gate V5 sentences built from the data files', () => {
  assert.equal(COPY.brier(dec), 'December 2025: Brier 0.22 (0 is perfect). The past-rate rule (based on whether last month was above usual) also scored 0.22; a flat 45% scored 0.24. One month says little.');
  assert.equal(COPY.aggregate(dec), 'Squares at 50% or more ended above usual 110 of 202 times (54%), against 35% of all squares.');
  assert.equal(COPY.baseRate(dec), 'In a typical month about 45% of squares end above usual; in December 2025, 35% did.');
  assert.equal(COPY.track(track), 'Over 2022-2025 its Brier score was 6% better (95% CI 4.5-7.7%) than the past-rate rule, in squares with usual activity above 1. Trained on years to 2020; the model was chosen using 2022-2025 scores.');
  assert.equal(COPY.legendUsual(dec), "Usual is the median of this square's earlier Decembers, 2012-2024.");
  assert.equal(COPY.legendUsual(jan), "Usual is the median of this square's earlier Januaries, 2013-2025.");
});

test('a month the gate gave no figures for leaves those sentences out', () => {
  const nov = { ...dec, target: '2025-11' };
  assert.equal(COPY.brier(nov), 'November 2025: Brier 0.22 (0 is perfect).');
  assert.equal(COPY.legendUsual(nov), null);
  assert.equal(COPY.baseRate({ ...dec, baseRate: null }), null);
});

test('the lean words follow the 45 and 55% edges, past tense when checked', () => {
  assert.equal(COPY.lean(55, true), 'leaned above usual');
  assert.equal(COPY.lean(45, true), 'leaned at or below usual');
  assert.equal(COPY.lean(46, false), 'no lean, near an even chance');
  assert.equal(COPY.lean(54, true), 'no lean, near an even chance');
  assert.equal(COPY.lean(70, false), 'leans above usual');
});

test('the definition, the short month labels and the map subtitle follow the month and layer', () => {
  assert.equal(COPY.definition(dec), 'A hindcast runs the model on past data as if it were issued then, so it can be checked against what happened.');
  assert.equal(COPY.definition(jan), 'A hindcast runs the model on past data as if it were issued then, so it can be checked once the outcome is in.');
  assert.equal(COPY.monthOptionShort(dec), 'Dec 2025 · checked');
  assert.equal(COPY.monthOptionShort(jan), 'Jan 2026 · not checked');
  assert.equal(COPY.mapSub(dec, 'happened'), 'Brazil only · 1° squares · outcome, December 2025');
  assert.equal(COPY.mapSub(dec, 'hindcast'), 'Brazil only · 1° squares · model trained on years to 2020');
});
