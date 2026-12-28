import { abbreviateCount, formatCount, MONTH_ABBR, MONTH_NAMES } from '../format.js';
import { BIG_MONTHS, bigMonthsBelow } from '../../../core/harmonize.js';
import { BIG_FIRE_CAVEAT } from '../sensors-model.js';
import { mount as mountTable, tableModel } from './data-table.js';
import { h } from './h.js';
import { svgEl } from './icons.js';
import { segmented } from './segmented.js';

// The log-log scatter of monthly MODIS against S-NPP with the R line (gate V8, C3). The points,
// the zeros and the line come from sensors-model's scatterModel; this file only draws them.

export const MIN_POINTS = 3;
export const MAX_SIZE = 416;
export const COMPACT_BELOW = 360;
// A tap picks the nearest point within 1.5rem.
export const TAP_RADIUS = 24;

const monthText = (ym) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const shortMonth = (ym) => `${MONTH_ABBR[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const ratio = (p) => (p.viirs / p.modis).toFixed(2);

/** "August 2020: MODIS 3,100, S-NPP 4,620, ratio 1.49". */
export const pointText = (p) => `${monthText(p.month)}: MODIS ${formatCount(p.modis)}, S-NPP ${formatCount(p.viirs)}, ratio ${ratio(p)}`;

/**
 * The dots of the card: the months R was fitted on when there is a fit window, otherwise every
 * month both sensors counted above 0. Ordered by MODIS count (the keyboard order), ties by month.
 */
export const scatterPoints = (scatter, fit) => (fit ? scatter.points.filter((p) => p.fitted) : scatter.points)
  .slice().sort((a, b) => a.modis - b.modis || a.month.localeCompare(b.month));

/** True when two scatterPoints lists hold the same months and counts, so a keyboard position stays valid. */
export const samePoints = (a, b) => a.length === b.length && a.every((p, i) => p.month === b[i].month && p.modis === b[i].modis && p.viirs === b[i].viirs);

/**
 * "Each dot is one month used for R, Jan 2012–Dec 2025. Log scales. 7 months with a zero not shown."
 * With no plot (`empty`) only the zeros sentence is left, '' without zeros.
 */
export const scatterSubtitle = (fit, zeros, { empty = false } = {}) => (empty
  ? (zeros ? `${zeros} ${zeros === 1 ? 'month' : 'months'} with a zero not shown.` : '')
  : [
  fit ? `Each dot is one month used for R, ${shortMonth(fit.from)}–${shortMonth(fit.to)}.` : 'Each dot is one month both sensors counted.',
  'Log scales.',
  zeros ? `${zeros} ${zeros === 1 ? 'month' : 'months'} with a zero not shown.` : null,
].filter(Boolean).join(' '));

/** The caption, only when the plotted dots show it (core's bigMonthsBelow). */
export const scatterCaption = (points, R) => (bigMonthsBelow(points, R)
  ? `${BIG_FIRE_CAVEAT}: most of the ${BIG_MONTHS} busiest months plotted fall below the R line.` : '');

export const tickText = (v) => (v >= 1000 ? abbreviateCount(v) : String(v));

/** The decades covering `vals`: from the one at or below the smallest to the one at or above the largest. */
export const decades = (vals) => {
  const lo = Math.floor(Math.log10(Math.min(...vals)));
  return [lo, Math.max(Math.ceil(Math.log10(Math.max(...vals))), lo + 1)];
};

// Dots are drawn this far inside the axis ends, so a value on a decade edge is never cut by it.
export const INSET = 6;

/**
 * Plot geometry in SVG units (CSS pixels): one square plot, each axis log10 from the decade at or
 * below its smallest value to the decade at or above its largest. Ticks at every decade.
 */
export const scatterChart = (points, { size = MAX_SIZE, slope = null, perMonth = false } = {}) => {
  const compact = size < COMPACT_BELOW;
  const m = compact ? { left: 36, right: 10, top: 26, bottom: 36 } : { left: 56, right: 12, top: 14, bottom: 42 };
  const plot = size - Math.max(m.left + m.right, m.top + m.bottom);
  const [x0d, x1d] = decades(points.map((p) => p.modis));
  const [y0d, y1d] = decades(points.map((p) => p.viirs));
  const inner = plot - 2 * INSET;
  const x = (v) => m.left + INSET + ((Math.log10(v) - x0d) / (x1d - x0d)) * inner;
  const y = (v) => m.top + INSET + inner - ((Math.log10(v) - y0d) / (y1d - y0d)) * inner;
  const r2 = (n) => Number(n.toFixed(1));
  const xticks = [];
  for (let d = x0d; d <= x1d; d += 1) xticks.push({ v: 10 ** d, text: tickText(10 ** d), x: r2(x(10 ** d)) });
  const yticks = [];
  for (let d = y0d; d <= y1d; d += 1) yticks.push({ v: 10 ** d, text: tickText(10 ** d), y: r2(y(10 ** d)) });
  const dots = points.map((p) => ({ ...p, cx: r2(x(p.modis)), cy: r2(y(p.viirs)) }));
  const right = m.left + plot;
  const top = m.top;
  const bottom = m.top + plot;
  // A line S-NPP = k x MODIS, clipped to both axis ranges; null when it misses the plot.
  const clipLine = (k) => {
    const a = Math.max(10 ** x0d, 10 ** y0d / k);
    const b = Math.min(10 ** x1d, 10 ** y1d / k);
    return a < b ? { x1: r2(x(a)), y1: r2(y(a * k)), x2: r2(x(b)), y2: r2(y(b * k)), a, b } : null;
  };
  let rLine = null;
  if (typeof slope === 'number' && slope > 0) {
    const l = clipLine(slope);
    if (l) rLine = { ...l, label: { text: `R = ${slope.toFixed(2)}${perMonth ? ', all months' : ''}`, x: l.x2 - 8, y: l.y2 + 4 } };
  }
  // The 1:1 label sits under its line, 70% of the way up, clear of the R label at the top.
  const o = clipLine(1);
  const one = o && (() => {
    const v = 10 ** (Math.log10(o.a) + (Math.log10(o.b) - Math.log10(o.a)) * 0.7);
    return { ...o, label: { text: '1:1', x: r2(x(v) + 6), y: r2(y(v) + 14) } };
  })();
  return { size, compact, left: m.left, top, plot, right, bottom, xticks, yticks, dots, rLine, one };
};

export const scatterLabel = (n) => `Scatter of ${n} months, MODIS against S-NPP on log scales, with the R line.`;

export const scatterTable = (points) => tableModel({
  caption: 'Months used for R: MODIS and S-NPP fire-cell-days and their ratio.',
  corner: 'Month',
  columns: ['MODIS', 'S-NPP', 'Ratio'],
  rows: [...points].sort((a, b) => b.month.localeCompare(a.month)).map((p) => ({ header: shortMonth(p.month), cells: [formatCount(p.modis), formatCount(p.viirs), ratio(p)] })),
});

const text = (t, attrs) => { const el = svgEl('text', attrs); el.textContent = t; return el; };

/**
 * mount(container, {summary, sensors}). Renders nothing when R cannot be computed. One tab stop:
 * arrows step through the points by MODIS count, Home and End jump to the ends. Returns
 * {update(next), destroy(), el, saysBig} where `el` is the card (null without R) and `saysBig()` tells
 * whether the caption is there.
 */
export const mount = (container, deps) => {
  let d = deps;
  let tableOn = false;
  let at = null;
  const readout = h('p', { class: 'scatter-readout', 'aria-live': 'polite' });
  const plotHost = h('div', { class: 'scatter-plot' });
  const tableHost = h('div', { class: 'scatter-table', hidden: true });
  const sub = h('p', { class: 'sub' });
  const view = segmented('Display', [{ id: 'chart', label: 'Chart', on: true }, { id: 'table', label: 'Table', on: false }], (id) => { tableOn = id === 'table'; paint(); });
  const caption = h('p', { class: 'hint scatter-caption' });
  const card = h('section', { class: 'card scatter-card', id: 'sensors-scatter', tabindex: '-1', 'aria-labelledby': 'scatter-title' },
    h('div', { class: 'scatter-head' }, h('h2', { id: 'scatter-title', text: 'MODIS against VIIRS, month by month' }), view.el),
    sub, plotHost, tableHost, readout,
    caption);

  let chart = null;
  let points = [];
  let svg = null;
  const focusRing = svgEl('circle', { class: 'scatter-focus', r: 6, visibility: 'hidden' });
  const show = (i) => {
    if (!chart || !points.length) return;
    at = Math.max(0, Math.min(points.length - 1, i));
    const p = chart.dots[at];
    focusRing.setAttribute('cx', p.cx);
    focusRing.setAttribute('cy', p.cy);
    focusRing.setAttribute('visibility', 'visible');
    readout.textContent = pointText(p);
  };
  const hide = () => { focusRing.setAttribute('visibility', 'hidden'); };

  const paint = () => {
    // A repaint swaps the svg; a keyboard user on the old one keeps focus on the new one.
    const hadFocus = Boolean(svg) && document.activeElement === svg;
    const { summary, sensors } = d;
    if (typeof summary.R?.value !== 'number') { container.replaceChildren(); return; }
    if (!card.isConnected) container.replaceChildren(card);
    const prev = points;
    points = scatterPoints(summary.scatter, summary.fit);
    // The parent repaints on resize and toggles with the same months: keep the keyboard's month then.
    if (!samePoints(prev, points)) at = null;
    const few = points.length < MIN_POINTS;
    sub.textContent = scatterSubtitle(summary.fit, summary.fit ? summary.scatter.fittedZeros : summary.scatter.zeros, { empty: few });
    sub.hidden = !sub.textContent;
    caption.textContent = few ? '' : scatterCaption(points, summary.R);
    caption.hidden = !caption.textContent;
    readout.textContent = '';
    view.el.hidden = few;
    tableHost.hidden = few || !tableOn;
    plotHost.hidden = !few && tableOn;
    if (few) { chart = null; plotHost.replaceChildren(h('p', { class: 'scatter-empty', text: 'Too few overlap months to plot.' })); return; }
    mountTable(tableHost, { model: scatterTable(points) });
    if (tableOn) return;
    const size = Math.min(MAX_SIZE, Math.max(240, Math.round(plotHost.clientWidth || card.clientWidth || MAX_SIZE)));
    chart = scatterChart(points, { size, slope: summary.R.value, perMonth: Boolean(summary.R.perMonth) });
    const c = chart;
    svg = svgEl('svg', { class: 'scatter', viewBox: `0 0 ${c.size} ${c.size}`, role: 'img', tabindex: '0', 'aria-label': scatterLabel(points.length) });
    for (const t of c.yticks) {
      svg.append(svgEl('line', { class: 'scatter-grid', x1: c.left, x2: c.right, y1: t.y, y2: t.y }));
      svg.append(text(t.text, { class: 'scatter-tick', x: c.left - 8, y: t.y, 'text-anchor': 'end', 'dominant-baseline': 'central' }));
    }
    for (const t of c.xticks) {
      svg.append(svgEl('line', { class: 'scatter-grid', x1: t.x, x2: t.x, y1: c.top, y2: c.bottom }));
      svg.append(text(t.text, { class: 'scatter-tick', x: t.x, y: c.bottom + 16, 'text-anchor': t === c.xticks[0] ? 'start' : t === c.xticks.at(-1) ? 'end' : 'middle' }));
    }
    svg.append(text('MODIS fire-cell-days', { class: 'scatter-axis', x: c.left + c.plot / 2, y: c.size - 6, 'text-anchor': 'middle' }));
    svg.append(c.compact
      ? text('S-NPP fire-cell-days', { class: 'scatter-axis', x: c.left - 8, y: 12, 'text-anchor': 'start' })
      : text('S-NPP fire-cell-days', { class: 'scatter-axis', x: 0, y: 0, 'text-anchor': 'middle', transform: `translate(14 ${c.top + c.plot / 2}) rotate(-90)` }));
    if (c.one) svg.append(svgEl('line', { class: 'scatter-one', x1: c.one.x1, y1: c.one.y1, x2: c.one.x2, y2: c.one.y2 }), text(c.one.label.text, { class: 'scatter-one-label', x: c.one.label.x, y: c.one.label.y }));
    if (c.rLine) svg.append(svgEl('line', { class: 'scatter-r', x1: c.rLine.x1, y1: c.rLine.y1, x2: c.rLine.x2, y2: c.rLine.y2 }), text(c.rLine.label.text, { class: 'scatter-r-label', x: c.rLine.label.x, y: c.rLine.label.y, 'text-anchor': 'end' }));
    const dots = svgEl('g', { class: 'scatter-dots' });
    c.dots.forEach((p) => dots.append(svgEl('circle', { cx: p.cx, cy: p.cy, r: 3 })));
    svg.append(dots, focusRing);
    hide();
    const nearest = (ev) => {
      const r = svg.getBoundingClientRect();
      const k = c.size / r.width;
      const ux = (ev.clientX - r.left) * k;
      const uy = (ev.clientY - r.top) * k;
      let best = -1;
      let bestD = (TAP_RADIUS * k) ** 2;
      c.dots.forEach((p, i) => { const dd = (p.cx - ux) ** 2 + (p.cy - uy) ** 2; if (dd <= bestD) { best = i; bestD = dd; } });
      return best;
    };
    svg.addEventListener('pointerdown', (ev) => { const i = nearest(ev); if (i >= 0) show(i); });
    svg.addEventListener('pointermove', (ev) => { if (ev.pointerType !== 'mouse') return; const i = nearest(ev); if (i >= 0) show(i); });
    svg.addEventListener('focus', () => { if (svg.matches(':focus-visible')) show(at ?? 0); });
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (ev) => {
      const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[ev.key];
      if (step) { ev.preventDefault(); show((at ?? (step > 0 ? -1 : points.length)) + step); return; }
      if (ev.key === 'Home' || ev.key === 'End') { ev.preventDefault(); show(ev.key === 'Home' ? 0 : points.length - 1); }
      if (ev.key === 'Escape') hide();
    });
    plotHost.replaceChildren(svg);
    if (hadFocus) { svg.focus(); if (at !== null) show(at); }
  };
  paint();
  return {
    el: () => (card.isConnected ? card : null),
    saysBig: () => card.isConnected && !caption.hidden,
    update: (next) => { d = { ...d, ...next }; paint(); },
    destroy: () => container.replaceChildren(),
  };
};
