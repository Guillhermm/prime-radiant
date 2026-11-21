import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_MEDIAN, ZERO_NOTE, verdictModel } from './verdict-row.js';


const oct = (year, value, o = {}) => ({ year, month: 10, value, status: 'harmonized', estimated: true, ...o });

test('latest month against its core median, with rank and the years behind the median', () => {
  const cells = [oct(2023, 1000), oct(2024, 5000), oct(2025, 2000), oct(2026, 3117, { median: 2959, medianYears: [2023, 2024, 2025] })];
  const m = verdictModel({ cells, kpis: { total: 11117 } });
  assert.equal(m.latest.eyebrow, 'October 2026 · latest month');
  assert.equal(m.latest.value, '3,117');
  assert.deepEqual(m.latest.compare, { kind: 'pct', text: '5% above the median', pill: '5% above', dir: 'above' });
  assert.equal(m.latest.versus, 'October median 2,959');
  assert.equal(m.latest.sentence, '2nd busiest of 3 earlier Octobers, 2023–2025 · median of the same years');
});

test('regression: a latest month with years of history but no median says so and shows no delta', () => {
  const m = verdictModel({ cells: [oct(2025, 7), oct(2026, 9)], kpis: { total: 16 } });
  assert.equal(m.latest.value, '9');
  assert.equal(m.latest.compare, null);
  assert.equal(m.latest.sentence, NO_MEDIAN);
});

test('no-data latest month is not zero; partial month is named', () => {
  const m = verdictModel({ cells: [oct(2026, null, { status: 'no-data', estimated: false })], kpis: { total: 0 } });
  assert.equal(m.latest.value, 'No data');
  assert.equal(m.facts.find((f) => f.id === 'total').v, 'No data');
  assert.match(verdictModel({ cells: [oct(2026, 1, { status: 'partial' })], kpis: { total: 1 } }).latest.eyebrow, /partial$/);
});

test('all zero: 0 fire-cell-days and the sensors-operating sentence', () => {
  const m = verdictModel({ cells: [oct(2025, 0), oct(2026, 0, { median: 0 })], kpis: { total: 0 } });
  assert.equal(m.latest.value, '0');
  assert.equal(m.latest.sentence, ZERO_NOTE);
  assert.equal(m.facts.find((f) => f.id === 'total').v, '0');
});

test('a month far under its median reads as a percentage below and ranks lowest against the named pool', () => {
  const cells = [oct(2024, 1000), oct(2025, 2000), oct(2026, 35, { median: 1080, medianYears: [2024, 2025] })];
  const m = verdictModel({ cells, kpis: { total: 3035 } });
  assert.equal(m.latest.compare.text, '97% below the median');
  assert.equal(m.latest.sentence, 'Lowest of 2 earlier Octobers, 2024–2025 · median of the same years');
  const near = verdictModel({ cells: [oct(2025, 0), oct(2026, 3, { median: 0, medianYears: [2025] })], kpis: { total: 3 } });
  assert.equal(near.latest.compare.text, '3 fire-cell-days; most years had none this month');
});

test('rank uses allCells for the pool when the range is shorter than the median years', () => {
  const all = [oct(2020, 10), oct(2021, 20), oct(2022, 30), oct(2026, 5, { median: 20, medianYears: [2020, 2021, 2022] })];
  const m = verdictModel({ cells: [all[3]], allCells: all, kpis: { total: 5 } });
  assert.match(m.latest.sentence, /^Lowest of 3 earlier Octobers, 2020–2022/);
});

test('peak month says no recurring season when every median is 0, and keeps "not enough history" for nulls', () => {
  const zero = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, median: 0, from: 2003, to: 2025 }));
  assert.equal(verdictModel({ cells: [oct(2026, 0)], kpis: { total: 0 }, typical: zero }).facts[0].v, 'No recurring fire season');
  const none = zero.map((t) => ({ ...t, median: null }));
  assert.equal(verdictModel({ cells: [oct(2026, 0)], kpis: { total: 0 }, typical: none }).facts[0].v, 'Not enough history');
});

test('busiest year lists every tied complete year and ignores partial years', () => {
  const year = (y, v) => Array.from({ length: 12 }, (_, i) => ({ year: y, month: i + 1, value: v, status: 'harmonized', estimated: true }));
  const cells = [...year(2023, 5), ...year(2024, 5), ...year(2025, 1), { year: 2026, month: 1, value: 999, status: 'harmonized', estimated: true }];
  const busiest = verdictModel({ cells, kpis: { total: 0 } }).facts[1];
  assert.deepEqual([busiest.v, busiest.s], ['2024, 2023', '60 each, tied']);
  assert.equal(verdictModel({ cells: [oct(2025, 30)], kpis: { total: 30 } }).facts[1].v, 'No complete year');
});

test('facts: peak month from the typical year (preview), busiest year and total are plain sums', () => {
  const typical = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, median: i === 8 ? 4545 : 10, from: 2001, to: 2025 }));
  const cells = [oct(2024, 30), oct(2025, 20), { year: 2025, month: 11, value: 15, status: 'harmonized', estimated: true }];
  const [peak, busiest, total] = verdictModel({ cells, kpis: { total: 65 }, typical }).facts;
  assert.deepEqual([peak.v, peak.s, peak.preview], ['September', 'median 4,545, all years 2001–2025', true]);
  assert.equal(busiest.v, 'No complete year');
  assert.deepEqual([total.v, total.s], ['65', '3 months']);
});

test('empty range has no latest card', () => {
  assert.equal(verdictModel({ cells: [], kpis: { total: 0 } }).latest, null);
});

test('a provisional latest month: tag flag, the rank carries the label, facts count the provisional months (gate V8)', () => {
  const cells = [oct(2024, 1000), oct(2025, 2000), oct(2026, 35, { median: 1080, medianYears: [2024, 2025], provisional: true })];
  const m = verdictModel({ cells, kpis: { total: 3035 } });
  assert.equal(m.latest.provisional, true);
  assert.equal(m.latest.compare.pill, '97% below');
  assert.match(m.latest.sentence, / · provisional$/);
  assert.equal(m.facts.find((f) => f.id === 'total').s, '3 months · 1 provisional');
  const plain = verdictModel({ cells: cells.map((c) => ({ ...c, provisional: false })), kpis: { total: 3035 } });
  assert.equal(plain.latest.provisional, false);
  assert.doesNotMatch(plain.latest.sentence, /provisional/);
});
