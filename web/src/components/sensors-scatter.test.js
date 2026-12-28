import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decades, INSET, MIN_POINTS, pointText, samePoints, scatterCaption, scatterChart, scatterLabel, scatterPoints, scatterSubtitle, scatterTable, tickText } from './sensors-scatter.js';

const pt = (month, modis, viirs, fitted = true) => ({ month, modis, viirs, fitted });
const scatter = { points: [pt('2020-08', 3100, 4620), pt('2020-09', 12, 30), pt('2011-08', 500, 900, false), pt('2021-01', 12, 20)], zeros: 2, line: null };

test('points: the months R was fitted on, ordered by MODIS count then month', () => {
  assert.deepEqual(scatterPoints(scatter, { from: '2012-01', to: '2025-12' }).map((p) => p.month), ['2020-09', '2021-01', '2020-08']);
  assert.equal(scatterPoints(scatter, null).length, 4, 'without a fit window every month both sensors counted');
  assert.equal(MIN_POINTS, 3);
});

test('words: readout, subtitle with the zeros of the window, label, table', () => {
  assert.equal(pointText(pt('2020-08', 3100, 4620)), 'August 2020: MODIS 3,100, S-NPP 4,620, ratio 1.49');
  assert.equal(scatterSubtitle({ from: '2012-01', to: '2025-12' }, 7), 'Each dot is one month used for R, Jan 2012–Dec 2025. Log scales. 7 months with a zero not shown.');
  assert.equal(scatterSubtitle(null, 1), 'Each dot is one month both sensors counted. Log scales. 1 month with a zero not shown.');
  assert.equal(scatterSubtitle({ from: '2012-01', to: '2012-12' }, 0), 'Each dot is one month used for R, Jan 2012–Dec 2012. Log scales.');
  assert.equal(scatterLabel(3), 'Scatter of 3 months, MODIS against S-NPP on log scales, with the R line.');
  const t = scatterTable(scatterPoints(scatter, { from: '2012-01', to: '2025-12' }));
  assert.deepEqual(t.columns, ['MODIS', 'S-NPP', 'Ratio']);
  assert.deepEqual(t.rows[0], { header: 'Jan 2021', cells: ['12', '20', '1.67'] });
  assert.equal(tickText(10000), '10k');
  assert.equal(tickText(100), '100');
});

test('chart: square, each axis from the decade at or below its smallest value, every dot inside the plot', () => {
  const pts = scatterPoints(scatter, { from: '2012-01', to: '2025-12' });
  const c = scatterChart(pts, { size: 400, slope: 1.84, perMonth: true });
  assert.deepEqual(c.xticks.map((t) => t.text), ['10', '100', '1k', '10k'], 'MODIS 12..3,100');
  assert.deepEqual(c.yticks.map((t) => t.text), ['10', '100', '1k', '10k'], 'S-NPP 20..4,620');
  assert.equal(c.bottom - c.top, c.plot);
  assert.equal(c.right - c.left, c.plot, 'square plot');
  // A month sitting exactly on a decade edge (MODIS 10) stays inside, as do values below 10.
  const edge = scatterChart([pt('2012-01', 10, 33), pt('2012-02', 9, 4), pt('2012-03', 1200, 2000)], { size: 320, slope: 2 });
  assert.deepEqual([edge.xticks[0].text, edge.yticks[0].text], ['1', '1']);
  for (const d of [...c.dots, ...edge.dots]) {
    const box = d === edge.dots.find((e) => e === d) ? edge : c;
    assert.ok(d.cx >= box.left + INSET - 0.1 && d.cx <= box.right - INSET + 0.1 && d.cy >= box.top + INSET - 0.1 && d.cy <= box.bottom - INSET + 0.1, `${d.month} inside`);
  }
  assert.deepEqual(decades([10, 999]), [1, 3]);
  assert.deepEqual(decades([10, 10]), [1, 2], 'at least one decade');
  assert.equal(c.rLine.label.text, 'R = 1.84, all months');
  for (const l of [c.rLine, c.one]) assert.ok(Math.min(l.x1, l.x2) >= c.left && Math.max(l.x1, l.x2) <= c.right && Math.min(l.y1, l.y2) >= c.top && Math.max(l.y1, l.y2) <= c.bottom, 'lines stay in the square');
  const big = c.dots.find((d) => d.month === '2020-08');
  // log10(3100) is 3.49 of the 10..10k domain (3 decades): 83% of the inset width.
  assert.ok(Math.abs((big.cx - c.left - INSET) / (c.plot - 2 * INSET) - (Math.log10(3100) - 1) / 3) < 0.01);
  assert.equal(scatterChart(pts, { size: 300, slope: 2 }).rLine.label.text, 'R = 2.00');
  assert.equal(scatterChart(pts, { size: 300 }).rLine, null);
  assert.equal(scatterChart(pts, { size: 300 }).compact, true);
});

test('the big-fire caption is there only when the busiest dots fall below the R line', () => {
  const dots = (below) => Array.from({ length: 20 }, (_, i) => pt(`2013-${i}`, 10 * (i + 1), 10 * (i + 1) * (i >= 20 - below ? 1.5 : 2.5)));
  const R = { value: 2, level: 'aoi' };
  assert.equal(scatterCaption(dots(7), R), 'Upper estimate in big-fire months: most of the 12 busiest months plotted fall below the R line.');
  assert.equal(scatterCaption(dots(6), R), '', 'half is not most');
  assert.equal(scatterCaption(dots(1), R), '');
  assert.equal(scatterCaption(dots(12), { ...R, perMonth: Array(12).fill({ value: 2 }) }), '', 'with per-month ratios the line is not the factor applied');
  assert.equal(scatterCaption(dots(7), { ...R, level: 'tiles' }), '', 'an R from elsewhere says nothing about these dots');
  assert.equal(scatterCaption(dots(12).slice(8), R), '', 'twelve dots are not the busiest of anything');
});

test('empty state: the subtitle keeps only the zeros', () => {
  assert.equal(scatterSubtitle({ from: '2012-01', to: '2025-12' }, 7, { empty: true }), '7 months with a zero not shown.');
  assert.equal(scatterSubtitle(null, 0, { empty: true }), '');
});

test('samePoints: a repaint with the same months keeps the keyboard position, new data does not', () => {
  const a = [{ month: '2020-01', modis: 1, viirs: 2 }, { month: '2020-02', modis: 3, viirs: 4 }];
  assert.equal(samePoints(a, a.map((p) => ({ ...p }))), true);
  assert.equal(samePoints(a, a.slice(0, 1)), false);
  assert.equal(samePoints(a, [a[0], { ...a[1], viirs: 5 }]), false);
  assert.equal(samePoints([], []), true);
});
