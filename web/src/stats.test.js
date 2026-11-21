import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareToMedian, yearsSpan, ordinal, partialNote, peakMonths, rankSentence, sameMonth, typicalYear, yearTotals } from './stats.js';

const cell = (year, month, value, o = {}) => ({ year, month, value, status: 'harmonized', estimated: true, ...o });

test('ordinal suffixes, teens included', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th']);
});

test('year totals: newest first, share of the busiest, partial years and null for all-null years', () => {
  const cells = [cell(2024, 11, 5), cell(2024, 12, 5), ...Array.from({ length: 12 }, (_, i) => cell(2025, i + 1, i === 8 ? 40 : 0)), cell(2026, 1, null)];
  const t = yearTotals(cells);
  assert.deepEqual(t.map((y) => y.year), [2026, 2025, 2024]);
  assert.equal(t[0].total, null);
  assert.equal(t[1].total, 40);
  assert.equal(t[1].busiest, true);
  assert.equal(t[1].partial, false);
  assert.equal(t[2].share, 0.25);
  assert.equal(t[2].partial, true);
  assert.equal(partialNote(t[2]), '2024 from November');
  assert.equal(partialNote({ year: 2026, first: 1, last: 10 }), '2026 through October');
  assert.equal(partialNote({ year: 2026, first: 3, last: 10 }), '2026, March to October');
});

test('same month: rank among years with data, ties share the better rank, null never ranked', () => {
  const cells = [cell(2001, 9, 10), cell(2002, 9, 30), cell(2003, 9, 30), cell(2004, 9, null), cell(2005, 9, 5), cell(2005, 10, 99)];
  const r = sameMonth(cells, cells[2]);
  assert.equal(r.list.length, 5);
  assert.equal(r.count, 4);
  assert.equal(r.rank, 1);
  assert.equal(sameMonth(cells, cells[0]).rank, 3);
  assert.equal(sameMonth(cells, cells[3]).rank, null);
  assert.equal(rankSentence(sameMonth(cells, cells[0]), 9), '3rd busiest of 4 Septembers');
  assert.equal(rankSentence(r, 9), 'Busiest of 4 Septembers');
  assert.equal(rankSentence({ rank: 1, count: 1 }, 9), null);
});

test('rank counts against the median pool and names it', () => {
  const all = [cell(2020, 10, 10), cell(2021, 10, 20), cell(2022, 10, 30), cell(2023, 10, 40, { medianYears: [2020, 2021, 2022] }),
    cell(2024, 10, 25, { medianYears: [2020, 2021, 2022, 2023] }), cell(2026, 10, 5, { medianYears: [2020, 2021, 2022] }), cell(2019, 10, 99)];
  const low = sameMonth(all, all[5]);
  assert.deepEqual([low.rank, low.count], [4, 4]);
  assert.equal(rankSentence(low, 10), 'Lowest of 3 earlier Octobers, 2020–2022');
  assert.equal(rankSentence(sameMonth(all, all[3]), 10), 'Busiest of 3 earlier Octobers, 2020–2022');
  assert.equal(rankSentence(sameMonth(all, all[4]), 10), '3rd busiest of 4 earlier Octobers, 2020–2023');
  // The pool comes from allCells when the range is shorter.
  assert.equal(rankSentence(sameMonth([all[5]], all[5], all), 10), 'Lowest of 3 earlier Octobers, 2020–2022');
});

test('year totals: only complete years are busiest, every tied year is flagged', () => {
  const year = (y, v) => Array.from({ length: 12 }, (_, i) => cell(y, i + 1, v));
  const t = yearTotals([...year(2022, 2), ...year(2023, 2), ...year(2024, 1), cell(2025, 1, 500)]);
  assert.deepEqual(t.filter((y) => y.busiest).map((y) => y.year), [2023, 2022]);
  assert.equal(t[0].busiest, false);
});

test('peak month is null when every median is 0', () => {
  assert.deepEqual(peakMonths(Array.from({ length: 12 }, (_, i) => ({ month: i + 1, median: 0 }))), []);
});

test('compare to median: ratio at 2x, percent above or below under it, honest zero cases', () => {
  assert.deepEqual(compareToMedian(12122, 4545), { kind: 'ratio', text: '2.7×', dir: 'above' });
  assert.deepEqual(compareToMedian(3117, 2959), { kind: 'pct', text: '5% above the median', dir: 'above' });
  assert.deepEqual(compareToMedian(88, 100), { kind: 'pct', text: '12% below the median', dir: 'below' });
  assert.equal(compareToMedian(35, 1080).text, '97% below the median');
  assert.equal(compareToMedian(20, 100).text, '80% below the median');
  assert.equal(compareToMedian(190, 100).text, '90% above the median');
  assert.equal(compareToMedian(100, 100).text, 'equal to the median');
  assert.deepEqual(compareToMedian(1002, 1000), { kind: 'pct', text: 'within 1% of the median', dir: 'above' });
  assert.equal(compareToMedian(998, 1000).text, 'within 1% of the median');
  assert.equal(compareToMedian(1, 1000).text, '99% below the median', 'a value above 0 never reads 100% below');
  assert.equal(compareToMedian(0, 1000).text, '100% below the median');
  assert.equal(compareToMedian(0, 0).text, 'equal to the median');
  assert.equal(compareToMedian(3, 0).text, '3 fire-cell-days; most years had none this month');
  assert.equal(compareToMedian(5, undefined), null);
  assert.equal(compareToMedian(null, 5), null);
});

test('years span: count and range of the years core.baseline used', () => {
  assert.deepEqual(yearsSpan([2003, 2001, 2002]), { count: 3, from: 2001, to: 2003 });
  assert.equal(yearsSpan([]), null);
  assert.equal(yearsSpan(undefined), null);
});

test('typical year: core.baseline median per month over complete years, its 5-year and partial-month rules', () => {
  // Jan 2003 to Mar 2010: complete years 2003 to 2009; value = index.
  const values = Array.from({ length: 87 }, (_, i) => i);
  const series = { id: 'harmonized', unit: 'fire-cell-days', start: '2003-01', values };
  const t = typicalYear(series);
  assert.equal(t.length, 12);
  // January: indexes 0, 12, ..., 72 (2003 to 2009), median 36. March 2010 (index 86) is not used.
  assert.deepEqual(t[0], { month: 1, median: 36, from: 2003, to: 2009 });
  assert.equal(peakMonths(t)[0].month, 12);
  // An outage month leaves the median; with fewer than 5 Januaries left there is none.
  const outage = typicalYear(series, { partialMonths: ['2003-01', '2004-01', '2005-01'] });
  assert.equal(outage[0].median, null);
  assert.equal(outage[1].median, 37);
});

test('typical year without a complete year is all null', () => {
  const t = typicalYear({ id: 'h', unit: 'u', start: '2012-01', values: [1, 2, 3] });
  assert.ok(t.every((x) => x.median === null));
  assert.deepEqual(peakMonths(t), []);
});

test('year totals: Terra-only months make a year partial, and a year of them only reads Terra only', async () => {
  const cell = (year, month, value, flags = []) => ({ year, month, value, flags });
  const cells = [
    ...Array.from({ length: 12 }, (_, i) => cell(2001, i + 1, null, ['terra-only'])),
    ...Array.from({ length: 12 }, (_, i) => (i < 6 ? cell(2002, i + 1, null, ['terra-only']) : cell(2002, i + 1, 10))),
  ];
  const [y2002, y2001] = yearTotals(cells);
  assert.deepEqual([y2002.total, y2002.partial, y2002.terraOnly, y2002.first], [60, true, true, 7]);
  assert.equal(partialNote(y2002), '2002 from July, Terra only before');
  assert.deepEqual([y2001.total, y2001.terraOnly], [null, true]);
});

test('peakMonths lists every month tied for the largest median', () => {
  const t = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, median: [8, 9].includes(i + 1) ? 40 : 3 }));
  assert.deepEqual(peakMonths(t).map((m) => m.month), [8, 9]);
  assert.equal(peakMonths(t)[0].month, 8);
  assert.deepEqual(peakMonths(Array.from({ length: 12 }, (_, i) => ({ month: i + 1, median: i ? 0 : null }))), []);
});
