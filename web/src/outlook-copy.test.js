import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BANNED, COPY, dayAfter, dayName, monthName, monthSpan } from './outlook-copy.js';

const dec = { target: '2025-12', checked: true, medianYears: [2012, 2024], basedOn: '2025-11-30', trainedTo: '2020-12', archiveEnd: '2025-12', baseRate: 0.4512, summary: { brier: 0.2192, shareAbove: 0.3474, half: 202, halfAbove: 110 } };
const jan = { target: '2026-01', checked: false, medianYears: [2013, 2025], basedOn: '2025-12-31', trainedTo: '2020-12', archiveEnd: '2025-12', baseRate: null, summary: null };
const nov = { target: '2026-11', checked: false, live: true, medianYears: [2012, 2025], nrtMonths: ['2026-08', '2026-10'], basedOn: '2026-10-31', builtOn: '2026-11-17', trainedTo: '2020-12', archiveEnd: '2026-10', baseRate: null, summary: null };
const track = { bss: 0.0604, ci: [0.0454, 0.0772], from: '2022', to: '2025', trainedTo: '2020' };

/** Every string COPY can produce for the two months, with the sample arguments the view passes. */
const allCopy = () => {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    else if (typeof v === 'function') {
      for (const args of [[dec], [jan], [nov], [nov, dec], [nov, 'hindcast'], [dec, 'happened'], [jan, 'hindcast'], [70, true], [30, false], [50, true], ['12', '9'], [true, '9'], [false, '9'], [track],
        [{ withLean: 2, called: 3, close: 1, noLean: 1 }], [{ above: 1, skill: 4 }], ['9.5°S 47.5°W', 'Tocantins'], [true], [false], [['2022', '2025'], true], [['2022', '2025'], false], [null, null]]) {
        try { walk(v(...args)); } catch { /* a function that does not take these arguments */ }
      }
    }
  };
  walk(COPY);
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
  assert.equal(COPY.title(dec), 'December 2025 hindcast');
  assert.equal(COPY.sub(dec), 'Run as if issued on 1 December 2025, then checked against what happened.');
  assert.equal(COPY.title(jan), 'January 2026 hindcast');
  assert.equal(COPY.sub(jan), 'Run as if issued on 1 January 2026. Not checked: our archive ends December 2025.');
  assert.match(COPY.meaning(jan), /^Chance that January 2026 hotspot activity.*Not a fire-danger rating or a count of fires\.$/);
});

test('gate V5 sentences built from the data files', () => {
  assert.equal(COPY.brier(dec), 'December 2025: Brier 0.22 (0 is perfect). One month says little.', 'no reference score: the report has none for a single month');
  assert.equal(COPY.aggregate(dec), 'Squares at 50% or more ended above usual 110 of 202 times (54%), against 35% of all squares.');
  assert.equal(COPY.baseRate(dec), 'In a typical month about 45% of squares end above usual; in December 2025, 35% did.');
  assert.equal(COPY.track(track), 'Over 2022-2025 its Brier score was 6% better (95% CI 4.5–7.7%) than the past-rate rule, in squares with usual activity above 1. Trained on years to 2020; the model was chosen using 2022-2025 scores.');
  assert.equal(COPY.legendUsual(dec), "Usual is the median of this square's earlier Decembers, 2012-2024.");
  assert.equal(COPY.legendUsual(jan), "Usual is the median of this square's earlier Januaries, 2013-2025.");
});

test('sentences whose numbers the files do not carry are left out', () => {
  const nov = { ...dec, target: '2025-11', medianYears: null };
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
  assert.equal(COPY.mapSub(dec, 'happened'), '1° squares · outcome, December 2025');
  assert.equal(COPY.mapSub(dec, 'hindcast'), '1° squares · model trained on years to 2020');
});

test('the live outlook uses the gate V7 wording', () => {
  assert.equal(COPY.title(nov), 'November 2026 outlook');
  assert.equal(COPY.sub(nov), 'Uses data to 31 October. Fires in November are not in it.');
  assert.equal(COPY.definition(nov, dec), 'An outlook runs the model on the latest complete month. The December 2025 hindcast shows how the same model did on a month we can check.');
  assert.deepEqual(COPY.provisional(nov), ['Aug-Oct 2026 use near-real-time data; they will be replaced by final data.', 'Near-real-time months may include about 1% non-fire heat sources.']);
  assert.deepEqual(COPY.provisional(dec), []);
  assert.deepEqual(COPY.provisional({ ...nov, nrtMonths: null }), [], 'no near-real-time months, no provisional lines');
  assert.equal(COPY.legendUsual(nov), "Usual is the median of this square's earlier Novembers, 2012-2025.");
  assert.match(COPY.track({ bss: 0.0632, ci: [0.047, 0.0814], from: '2022', to: '2025', trainedTo: '2020' }), /was 6% better \(95% CI 4\.7–8\.1%\)/);
  assert.equal(COPY.monthOption(nov), 'November 2026 · outlook');
  assert.equal(COPY.monthOptionShort(nov), 'Nov 2026 · outlook');
  assert.equal(COPY.noOutcome(nov), 'Not checked yet: November 2026 is still under way.');
  assert.equal(COPY.mapSub(nov, 'hindcast'), '1° squares · data through 31 Oct 2026');
  assert.equal(COPY.tab, 'Outlook');
  assert.equal(COPY.trackNote, 'Validated on standard-processing data (2022-2025); near-real-time months are provisional. August and September 2023 are missing from the test set (partial July 2023).');
});

test('no chance: a tile that failed its test, one never tested, and one the files do not tell apart read differently', () => {
  const y = ['2022', '2025'];
  assert.equal(COPY.noOutlook(y, true), 'In 2022-2025 the model did not reliably beat a simple rule based on last month in this 10° area.');
  assert.equal(COPY.noOutlook(null, true), 'The model did not reliably beat a simple rule based on last month in this 10° area.');
  assert.equal(COPY.noOutlook(y, false), 'Too few squares or past months with fire in this 10° area to test the model.');
  assert.equal(COPY.noOutlook(y, null), 'No test shows that the model beats a simple rule based on last month in this 10° area.');
  assert.equal(COPY.lowActivity(dec), 'Usually little or no fire here in December, so no hindcast is shown.');
});

test('season shift and low-count copy', () => {
  assert.equal(COPY.seasonShift('onset', '2026-11'), 'The fire season usually starts in November here, so last month says less about this one.');
  assert.equal(COPY.seasonShift('retreat', '2026-03'), 'The fire season usually ends in March here, so last month says less about this one.');
  assert.match(COPY.lowCount, /10 fire-cell-days or fewer.*assumption/);
});

test('near-real-time spans read as one month, a range in one year, or across years', () => {
  assert.equal(monthSpan(['2026-10', '2026-10']), 'Oct 2026');
  assert.equal(monthSpan(['2026-08', '2026-10']), 'Aug-Oct 2026');
  assert.equal(monthSpan(['2025-11', '2026-02']), 'Nov 2025-Feb 2026');
});

test('fire-danger links: GWIS everywhere, INPE Risco de Fogo added only for an area in Brazil', () => {
  assert.deepEqual(COPY.dangerLinks(false).map((l) => l.text), ['GWIS']);
  assert.deepEqual(COPY.dangerLinks(true).map((l) => l.text), ['INPE Risco de Fogo', 'GWIS']);
});
