import { abbreviateCount, formatCount, MONTH_ABBR, MONTH_NAMES } from '../format.js';
import { sensorPoints, sensorsSummary, monthAt, BAND_LABEL, SOURCE_LABEL } from '../sensors-model.js';
import { icon } from './icons.js';
import * as scatter from './sensors-scatter.js';
import { provisionalCell, PROVISIONAL_CAPTION } from './calendar-grid.js';
import { mount as mountTable, tableModel } from './data-table.js';
import { h } from './h.js';
import { svgEl } from './icons.js';
import { spreadLabels } from './live-view.js';
import { segmented } from './segmented.js';
import { satelliteSpans } from '../satellites.js';
import { LEVEL_TEXT, UNRELIABLE } from './cell-detail.js';

/**
 * Sensors view: an answer card with core's R and K, a card on how a harmonized month is built,
 * and a chart of MODIS, S-NPP, NOAA-20 and the harmonized series by year or by month, with the
 * satellites under it. Input: the per-sensor Series of the range (core seriesForAoi, sliced),
 * where null means the sensor was not operating and 0 means nothing was detected, and core's
 * harmonize result with its series cut to the same range, which is what the harmonized line plots.
 */

export const SERIES = [
  { id: 'modis', label: 'MODIS' },
  { id: 'viirs', label: 'S-NPP' },
  { id: 'noaa20', label: 'NOAA-20' },
  { id: 'harmonized', label: 'Harmonized' },
];
export const COMPACT_BELOW = 640;
const MAX_WIDTH = 1400;
// The viewBox follows the box's pixel width so the axis text is never scaled.
export const sensorsWidth = (px) => (px > 0 ? Math.min(MAX_WIDTH, Math.max(280, Math.round(px))) : 960);

const idxOf = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
const keyIdx = (key) => (key.length === 4 ? Number(key) * 12 : idxOf(key));
const num = (v) => typeof v === 'number';
const count = (v) => (num(v) ? formatCount(Math.round(v)) : '');
export const formatRatio = (r) => r.toFixed(2);
export const monthName = (ym) => `${MONTH_ABBR[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const keyLabel = (key) => (key.length === 4 ? key : monthName(key));
const monthOf = (ym) => MONTH_NAMES[Number(ym.slice(5, 7)) - 1];
const ownRatio = (r, ym) => (r?.perMonth && ym ? r.perMonth[Number(ym.slice(5, 7)) - 1] : null);

/**
 * "95% interval 2.46–2.58, all months · 10 years · September uses its own R, 1.81 · fit on this
 * area", plus the low-confidence chip. With per-month ratios core applies each month's own value,
 * so the note names the one the steps card uses (`month`, "YYYY-MM").
 */
export const ratioNote = (r, { month = null, name = 'R' } = {}) => {
  if (!r || !num(r.value)) return null;
  const parts = [];
  if (r.ci) parts.push(`95% interval ${formatRatio(r.ci[0])}–${formatRatio(r.ci[1])}${r.perMonth ? ', all months' : ''}`);
  parts.push(`${r.nYears} ${r.nYears === 1 ? 'year' : 'years'}`);
  const own = ownRatio(r, month);
  if (own && num(own.value)) parts.push(`${monthOf(month)} uses its own ${name}, ${formatRatio(own.value)}${own.ci ? ` (${formatRatio(own.ci[0])}–${formatRatio(own.ci[1])})` : ''}`);
  else parts.push(r.perMonth ? 'one value per calendar month' : 'one value for the year');
  parts.push(`fit on ${LEVEL_TEXT[r.level] ?? r.level}`);
  return { text: parts.join(' · '), lowConfidence: r.usable === false, borrowed: r.level !== 'aoi' };
};

/**
 * The answer card: core's R (MODIS to VIIRS-equivalent) and K (NOAA-20 to S-NPP). The eyebrow
 * names the months R was fitted on (summary.fit), not core's nominal window, which starts with
 * Aqua years before S-NPP flew.
 */
export const answerModel = (summary) => {
  const { R, K, fit } = summary;
  const eyebrow = fit ? `R fitted on ${fit.from} to ${fit.to}` : 'Where MODIS and S-NPP both flew';
  // Core fills S-NPP gaps with the yearly K, so a range with only gaps names no month's own K.
  const kUsed = summary.gapExample && !summary.kExample && K ? { ...K, perMonth: undefined } : K;
  const k = K && num(K.value) ? { text: `K = ${formatRatio(K.value)}: S-NPP ÷ NOAA-20, used where S-NPP has gaps, and after it ends.`, note: ratioNote(kUsed, { month: summary.kExample?.month, name: 'K' }) } : null;
  if (summary.state === 'no-r') {
    return { eyebrow, big: null, lead: 'MODIS saw no fire here in the months both sensors flew, at any fallback level, so R cannot be computed.', note: null, k };
  }
  if (R.level !== 'aoi') {
    return {
      eyebrow, big: null, borrowed: `${formatRatio(R.value)}× VIIRS ÷ MODIS`,
      lead: `This area's own ratio is not reliable: ${UNRELIABLE}. This one comes from ${LEVEL_TEXT[R.level] ?? R.level}.`,
      note: ratioNote(R, { month: null }), k,
    };
  }
  return {
    eyebrow, big: `${formatRatio(R.value)}×`, unit: R.perMonth ? 'VIIRS ÷ MODIS, all months' : 'VIIRS ÷ MODIS',
    lead: `VIIRS counts ${R.value.toFixed(1)} fire-cell-days for every one MODIS counts here, so MODIS × R is VIIRS-equivalent.`,
    note: ratioNote(R, { month: summary.example?.month }),
    k,
  };
};

/**
 * Three steps on real months of the range: the busiest month MODIS supplied, core's value for
 * it (MODIS × R), and the busiest month NOAA-20 supplied (NOAA-20 × K): after S-NPP ends, else
 * where S-NPP missed days, when any. A ratio borrowed from a wider area gets no worked example.
 */
export const stepsModel = (summary, { viirsFrom, viirsTo }) => {
  const own = (r) => r?.level === 'aoi';
  const ex = own(summary.R) ? summary.example : null;
  const kx = own(summary.K) ? summary.kExample : null;
  const gap = own(summary.K) && !summary.kExample ? summary.gapExample : null;
  const f = (x) => (x?.factor && num(x.factor.value) ? formatRatio(x.factor.value) : null);
  // With per-month ratios the factor is that month's own R, not the headline one.
  const rFor = summary.R?.perMonth && ex ? ` for ${monthOf(ex.month)}` : '';
  const kFor = summary.K?.perMonth && kx ? ` for ${monthOf(kx.month)}` : '';
  return [
    { id: 'modis', title: `Before ${viirsFrom.slice(0, 4)}`, text: ex ? `Only MODIS flew. ${monthName(ex.month)}, MODIS:` : summary.example ? 'Only MODIS flew.' : 'No month in this range was scaled from MODIS.', value: ex ? count(ex.count) : null },
    {
      id: 'scale', title: f(ex) ? `× R${rFor} = ${f(ex)}` : '× R', text: ex ? `VIIRS-equivalent, marked estimated, as the Calendar shows it:` : 'MODIS × R fills the months before VIIRS, marked estimated.',
      value: ex ? count(ex.core) : null,
    },
    kx ? {
      id: 'noaa20', title: viirsTo ? `After ${monthName(viirsTo)}` : 'After S-NPP',
      text: `NOAA-20 × K${kFor} = ${f(kx)} continues S-NPP. ${monthName(kx.month)}:`, value: count(kx.core),
    } : {
      id: 'noaa20', title: 'When S-NPP has gaps',
      text: gap ? `NOAA-20 × K = ${f(gap)} fills months when S-NPP missed days. ${monthName(gap.month)}:`
        : `NOAA-20 × K fills months when S-NPP missed days, and months after it ends.${summary.months.some((m) => m.source === SOURCE_LABEL.noaa20) ? '' : ' No month in this range needs it.'}`,
      value: gap ? count(gap.core) : null,
    },
  ];
};

/** A round tick step (1, 2 or 5 times a power of ten) giving three to five gridlines, and the top it reaches. */
export const axisScale = (v) => {
  if (!(v > 0)) return { max: 1, step: 1 };
  const raw = v / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((k) => k * p).find((s) => s >= raw);
  return { max: Math.ceil(v / step) * step, step };
};

/**
 * Chart key in words; the dotted center line is named only when core marks a month estimated,
 * the hollow points only when a year in `points` is partial.
 */
export const sensorsFoot = (summary, points = []) => {
  const partial = points.filter((p) => p.partial.length).map(partialEntry);
  const scaled = [SOURCE_LABEL.modis, SOURCE_LABEL.noaa20].filter((src) => summary.months.some((m) => m.estimated && m.source === src));
  const parts = [
    summary.overlap.from ? null : 'No month in this range where MODIS and S-NPP both flew.',
    summary.fit ? 'Shaded: months used for R.' : null,
    points.some((p) => p.band) ? `Band: ${BAND_LABEL}, on estimated months.` : null,
    scaled.length ? `Thick dotted: estimated (${scaled.join(' or ')}).` : null,
    'Dashed: S-NPP. Thin dotted: NOAA-20.',
    partial.length ? `Hollow: partial years (${partial.join('; ')}).` : null,
  ];
  return parts.filter(Boolean).join(' ');
};

const MONTH_SPAN = (ms) => (ms.length === 1 ? MONTH_ABBR[ms[0] - 1] : `${MONTH_ABBR[Math.min(...ms) - 1]}–${MONTH_ABBR[Math.max(...ms) - 1]}`);

/** "2002 Jul–Dec", "2026 Jan–Oct, Aug–Oct provisional": a partial year in the caption list. */
export const partialEntry = (p) => `${p.key} ${p.span}${p.provisionalMonths?.length ? `, ${MONTH_SPAN(p.provisionalMonths)} provisional` : ''}`;

const isProv = (p) => Boolean(p.harmonizedProvisional || p.provisional?.modis || p.provisional?.viirs || p.provisional?.noaa20);

/**
 * The chart's points with the middle-half band and the provisional months of each year. A month
 * takes the band sensors-model gave it; a year sums its months' bounds (the bounds are the month
 * value times fixed factors, so the sum is the same scaling), and only when every harmonized
 * month of the year has a band and the year is whole. Nothing here is a new statistic.
 */
export const withBands = (points, months, start, step) => {
  const byKey = new Map(months.map((m, i) => [monthAt(start, i), m]));
  if (step === 'month') return points.map((p) => ({ ...p, band: byKey.get(p.key)?.band ?? null }));
  return points.map((p) => {
    const own = [...byKey].filter(([k]) => k.startsWith(`${p.key}-`)).map(([k, m]) => ({ k, m }));
    const harm = own.filter(({ m }) => num(m.value));
    const banded = harm.every(({ m }) => m.band) && harm.length > 0 && !p.partial.includes('harmonized');
    const band = banded ? { low: harm.reduce((t, { m }) => t + m.band.low, 0), high: harm.reduce((t, { m }) => t + m.band.high, 0) } : null;
    const provisionalMonths = own.filter(({ m }) => m.provisional || Object.values(m.provisionalSensors ?? {}).some(Boolean)).map(({ k }) => Number(k.slice(5, 7)));
    return { ...p, band, provisionalMonths };
  });
};

// Direct labels sit at least this far apart (SVG units are CSS pixels here, see sensorsWidth).
export const LABEL_GAP = 16;

/** Chart geometry in SVG user units: series paths, overlap shading, satellites, ticks, labels. */
// Rough width of the bold 0.8125rem label face per character, for the right gutter.
const LABEL_CHAR = 7.6;
// A label pushed more than 0.5rem from its line end gets a leader line.
export const LEADER_AFTER = 8;

export const chartModel = (points, { width = 960, step = 'year', visible = SERIES.map((s) => s.id), fit = null, satellites = [], synthetic = false } = {}) => {
  const compact = width < COMPACT_BELOW;
  const height = 300;
  const left = compact ? 44 : 60;
  const top = 24;
  const plotH = height - top - 28;
  const sats = satellites.map((s) => ({ ...s, sensor: s.family }));
  const rowH = 15;
  const timelineTop = top + plotH + 32;
  const t0 = keyIdx(points[0].key);
  const t1 = keyIdx(points.at(-1).key);
  const x = (t) => left + (t1 === t0 ? innerW / 2 : ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0)) * innerW);
  const bandOn = visible.includes('harmonized');
  const { max, step: tickStep } = axisScale(Math.max(0, ...points.flatMap((p) => visible.map((id) => (num(p[id]) ? p[id] : 0))), ...(bandOn ? points.map((p) => p.band?.high ?? 0) : [])));
  const y = (v) => top + plotH - (v / max) * plotH;
  // A partial year's sum is not comparable with a full one: it stays off the line, drawn hollow.
  const whole = (id) => (i) => !points[i].partial?.includes(id);
  // Each label sits at its line's end, the last whole point, the harmonized one first. Series that
  // end on the same value share one label ("Harmonized = S-NPP"), unless a later partial point
  // (drawn hollow beside the labels) has them apart: then each keeps its own.
  const ends = [];
  const apart = (a, b, after) => points.some((p, k) => k > after && num(p[a]) && num(p[b]) && p[a] !== p[b]);
  for (const s of [...SERIES].sort((a, b) => (b.id === 'harmonized') - (a.id === 'harmonized')).filter((x) => visible.includes(x.id))) {
    const i = points.findLastIndex((p, k) => num(p[s.id]) && whole(s.id)(k));
    if (i < 0) continue;
    const v = points[i][s.id];
    const same = ends.find((e) => e.value === v && e.ids.every((id) => !apart(id, s.id, i)));
    if (same) { same.text += ` = ${s.label}`; same.ids.push(s.id); } else ends.push({ id: s.id, ids: [s.id], text: s.label, value: v, y: y(v) + 4 });
  }
  // The right gutter is as wide as the longest label plus 0.5rem, after a 0.625rem lead.
  const right = compact ? 12 : Math.ceil(10 + Math.max(0, ...ends.map((e) => e.text.length)) * LABEL_CHAR + 8);
  const innerW = width - left - right;
  const xs = points.map((p) => x(keyIdx(p.key)));
  const path = (id, keep = () => true) => {
    let d = '';
    let pen = false;
    points.forEach((p, i) => {
      if (!num(p[id]) || !keep(i)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${xs[i].toFixed(1)} ${y(p[id]).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  };
  const lines = Object.fromEntries(SERIES.map((s) => [s.id, visible.includes(s.id) ? path(s.id, whole(s.id)) : '']));
  // The harmonized line is solid where observed; the estimated stretch is the dotted line alone.
  if (lines.harmonized) lines.harmonized = path('harmonized', (i) => whole('harmonized')(i) && !points[i].estimated);
  const hollow = SERIES.filter((s) => visible.includes(s.id)).flatMap((s) => points
    .map((p, i) => (p.partial?.includes(s.id) && num(p[s.id]) ? { id: s.id, i, x: xs[i], y: y(p[s.id]) } : null)).filter(Boolean));
  // The middle-half band: one filled shape per run of consecutive banded points.
  const bands = [];
  if (bandOn) {
    let run = [];
    const flush = () => {
      if (run.length) {
        const up = run.map((i) => `${xs[i].toFixed(1)} ${y(points[i].band.high).toFixed(1)}`);
        const down = [...run].reverse().map((i) => `${xs[i].toFixed(1)} ${y(points[i].band.low).toFixed(1)}`);
        bands.push(`M${[...up, ...down].join(' L')} Z`);
      }
      run = [];
    };
    points.forEach((p, i) => { if (p.band && whole('harmonized')(i)) run.push(i); else flush(); });
    flush();
  }
  // Its words go inside the band at its tallest point, when the band is at least 1.25rem tall there.
  // "Tall" means the whole width of the words: a one-month spike is not a stretch.
  let bandLabel = null;
  if (bands.length) {
    const half = (BAND_LABEL.length * 6.4) / 2 + 4;
    const heightAt = (j) => (points[j].band && whole('harmonized')(j) ? y(points[j].band.low) - y(points[j].band.high) : 0);
    let best = null;
    points.forEach((p, i) => {
      if (!heightAt(i) || xs[i] - half < left || xs[i] + half > left + innerW) return;
      const near = xs.map((xv, j) => j).filter((j) => Math.abs(xs[j] - xs[i]) <= half);
      const lo = Math.max(...near.map((j) => (points[j].band ? y(points[j].band.high) : Infinity)));
      const hi = Math.min(...near.map((j) => (points[j].band ? y(points[j].band.low) : -Infinity)));
      const room = Math.min(...near.map(heightAt), hi - lo);
      if (room >= 20 && (!best || room > best.room)) best = { i, room, y: (lo + hi) / 2 };
    });
    if (best) bandLabel = { text: BAND_LABEL, x: xs[best.i], y: best.y };
  }
  // The dotted line marks estimated stretches; each run reaches one point further so it meets the observed line.
  const estimated = visible.includes('harmonized') ? path('harmonized', (i) => whole('harmonized')(i) && (points[i].estimated || Boolean(points[i - 1]?.estimated))) : '';
  const ticks = Array.from({ length: Math.round(max / tickStep) + 1 }, (_, k) => ({ y: y(k * tickStep), text: k ? abbreviateCount(k * tickStep) : '0' }));
  // Provisional (NRT) months: a bracket in the top gutter over their union, by month only.
  const prov = points.map((p, i) => (isProv(p) ? i : -1)).filter((i) => i >= 0);
  const halfStep = points.length > 1 ? (xs[1] - xs[0]) / 2 : 0;
  const bracket = step === 'month' && prov.length ? {
    x1: Math.max(left, xs[prov[0]] - halfStep), x2: Math.min(left + innerW, xs[prov.at(-1)] + halfStep), y: top - 10, tick: 5, text: 'Provisional',
  } : null;
  const y0 = Math.ceil(t0 / 12);
  const y1 = Math.floor(t1 / 12);
  const yearStep = Math.max(1, Math.ceil((y1 - y0) / (compact ? 3 : 6)));
  const xticks = [];
  for (let yr = y0; yr < y1; yr += yearStep) if ((y1 - yr) * 2 >= yearStep) xticks.push({ x: x(yr * 12), text: String(yr) });
  // A first tick at the plot's left edge starts there, so it never stacks on the y axis "0".
  if (xticks[0] && xticks[0].x - left < 24) xticks[0].anchor = 'start';
  // The last year ends the axis under the direct labels: right-aligned, it never runs into them.
  if (y1 * 12 >= t0) xticks.push({ x: x(y1 * 12), text: String(y1), anchor: 'end' });
  const f0 = fit ? idxOf(fit.from) : null;
  const f1 = fit ? idxOf(fit.to) : null;
  const overlap = fit && f0 <= t1 && f1 >= t0 ? { x: x(f0), w: x(f1) - x(f0), label: 'Months used for R' } : null;
  const timeline = sats.filter((s) => idxOf(s.from) <= t1).map((s, k) => ({
    name: compact ? s.name.replace('S-NPP', 'SNPP').replace('NOAA-20', 'N20') : s.name, sensor: s.sensor,
    y: timelineTop + k * rowH, x1: x(idxOf(s.from)), x2: x(Math.min(t1, idxOf(s.to))),
  }));
  const last = points.length - 1;
  let spread = spreadLabels(ends, LABEL_GAP);
  // Keep the lowest label above the x axis text: shift the stack up, never closer together.
  const floor = top + plotH;
  const over = spread.length ? spread.at(-1).y - floor : 0;
  if (over > 0) spread = spread.map((l) => ({ ...l, y: l.y - over }));
  const labels = compact ? [] : spread.map(({ value, ids, ...l }) => {
    const lineY = y(value);
    const moved = Math.abs(l.y - 4 - lineY) > LEADER_AFTER;
    return { ...l, x: width - right + 10, leader: moved ? { x1: left + innerW + 1, y1: lineY, x2: width - right + 7, y2: l.y - 4 } : null };
  });
  return {
    width, height: timelineTop + timeline.length * rowH, left, right, top, innerW, bottom: top + plotH, compact, xs, ticks, xticks, lines, estimated, hollow, bands, bandLabel, bracket, overlap, timeline, labels,
    stamp: synthetic ? { text: 'SYNTHETIC DATA', x: compact ? left + 8 : width - right - 8, anchor: compact ? 'start' : 'end', y: top + 14 } : null,
    aria: `${synthetic ? 'Synthetic data. ' : ''}Fire-cell-days per ${step} by sensor, ${points[0].key.slice(0, 4)} to ${points[last].key.slice(0, 4)}. Arrow keys read each ${step}.`,
  };
};

/** Tooltip lines for one point: the period, the harmonized value, then the two sensors. */
export const pointLines = (p) => [
  `${keyLabel(p.key)}${isProv(p) ? ', provisional' : ''}`,
  num(p.harmonized) ? `Harmonized ${count(p.harmonized)}${p.estimated ? ', estimated' : ''}${p.band ? `; ${BAND_LABEL} ${count(p.band.low)}–${count(p.band.high)}` : ''}` : 'Harmonized: no value',
  [num(p.viirs) ? `S-NPP ${count(p.viirs)}` : 'S-NPP not operating', num(p.noaa20) ? `NOAA-20 ${count(p.noaa20)}` : 'NOAA-20 not operating', num(p.modis) ? `MODIS ${count(p.modis)}` : 'MODIS not operating'].join(' · '),
];

const sourceText = (p) => {
  if (!num(p.harmonized)) return 'No value';
  return `${p.sources.join(' and ')}${p.estimated ? ', estimated' : ''}${isProv(p) ? ', NRT' : ''}`;
};

const sup = (text, on) => (on ? provisionalCell(text) : text);

export const sensorsTable = (points, { step, r, synthetic }) => tableModel({
  caption: `Fire-cell-days per ${step}, by sensor.${num(r) ? ` R = ${formatRatio(r)}.` : ''}${points.some(isProv) ? ` ${PROVISIONAL_CAPTION}` : ''}${synthetic ? ' Synthetic data, not real fire detections.' : ''}`,
  corner: step === 'year' ? 'Year' : 'Month',
  columns: ['MODIS', 'S-NPP', 'NOAA-20', 'Harmonized', 'Middle half', 'Source'],
  rows: [...points].reverse().map((p) => ({
    header: keyLabel(p.key),
    cells: [
      ...['modis', 'viirs', 'noaa20'].map((id) => (num(p[id]) ? sup(count(p[id]), p.provisional?.[id]) : 'Not operating')),
      num(p.harmonized) ? sup(count(p.harmonized), p.harmonizedProvisional) : 'No value',
      p.band ? `${count(p.band.low)}–${count(p.band.high)}` : '',
      sourceText(p),
    ],
  })),
  notes: ['Not operating: the sensor has no record then. 0 means it flew and detected nothing.', ...(points.some((p) => p.band) ? [`Middle half: the ${BAND_LABEL}, on estimated months only.`] : [])],
});

const tag = (text, cls = '') => h('span', { class: `tag ${cls}`.trim(), text });
const svgText = (t, attrs) => { const el = svgEl('text', attrs); el.textContent = t; return el; };

const noteEl = (n) => n && h('p', { class: 'hint' }, n.text, n.lowConfidence ? ' ' : null, n.lowConfidence ? tag('Low confidence') : null);

const answerCard = (a, { synthetic }) => h('section', { class: 'card answer-card sensors-answer', 'aria-label': 'Sensor ratios' },
  h('p', { class: 'eyebrow answer-eyebrow' }, h('span', { text: a.eyebrow }), synthetic ? tag('Synthetic', 'tag-synth') : null),
  a.big ? h('p', { class: 'answer-big' }, h('span', { class: 'answer-num', text: a.big }), h('span', { class: 'answer-unit', text: a.unit })) : null,
  h('p', { class: 'answer-lead', text: a.lead }),
  a.borrowed ? h('p', { class: 'answer-borrowed', text: a.borrowed }) : null,
  noteEl(a.note),
  a.k ? h('p', { class: 'answer-ratio', text: a.k.text }) : null,
  a.k ? noteEl(a.k.note) : null);

/** One state for a range where no sensor detected anything: no ratio, no chart of zeros. */
export const emptyText = ({ from, to }) => `No fire detected here by any sensor, ${monthName(from)}–${monthName(to)}.`;
const emptyCard = (range) => h('section', { class: 'card sensors-none', 'aria-label': 'Sensor counts' },
  h('p', { class: 'answer-lead', text: emptyText(range) }),
  h('p', { class: 'hint', text: 'Clouds, smoke and overpass timing hide fires. Zero means none detected, not none burning.' }));

const stepsCard = (steps) => h('section', { class: 'card sensors-steps', 'aria-labelledby': 'sensors-steps-title' },
  h('h2', { id: 'sensors-steps-title', class: 'eyebrow', text: 'How a harmonized month is built' }),
  h('ol', { class: 'build-steps' }, steps.map((s) => h('li', { class: `build-step step-${s.id}` },
    h('strong', {}, s.id === 'scale' ? null : h('span', { class: `dot dot-${s.id}`, 'aria-hidden': 'true' }), s.title),
    h('span', { text: s.text }),
    s.value ? h('span', { class: 'step-val', text: s.value }) : null))));

export const WHY_REASON = 'VIIRS finds more small fires. Large fires span many pixels, so both sensors tend to see them and the counts get closer.';
export const WHY_SOURCES = [
  { text: 'Schroeder et al. 2014', href: 'https://doi.org/10.1016/j.rse.2013.12.008' },
  { text: 'Fu et al. 2020', href: 'https://doi.org/10.3390/rs12182870' },
  { text: 'FIRMS FAQ', href: 'https://www.earthdata.nasa.gov/data/tools/firms/faq' },
];

/** "Why the counts differ": overpass times and pixel sizes, then the reason and its sources. */
export const whyCard = (overpass) => h('section', { class: 'card why-card', 'aria-labelledby': 'why-title' },
  h('h2', { id: 'why-title', text: 'Why the counts differ' }),
  h('p', { class: 'why-text', text: overpass }),
  h('p', { class: 'why-reason', text: WHY_REASON }),
  h('p', { class: 'why-sources' }, 'Sources: ', ...WHY_SOURCES.flatMap((s, i) => [i ? ', ' : null, h('a', { href: s.href, rel: 'noopener noreferrer', target: '_blank', text: s.text })]).filter(Boolean), '.'));

/**
 * mount(container, {sensors, harmonized, manifest, synthetic}); update(next)
 * merges new deps and repaints. Returns {update, destroy}.
 */
export const mount = (container, deps) => {
  let d = deps;
  let step = 'year';
  let tableOn = false;
  let visible = SERIES.map((s) => s.id);
  let at = null;
  let width = sensorsWidth(container.clientWidth);

  const top = h('div', { class: 'sensors-top' });
  const title = h('h2', { id: 'sensors-chart-title' });
  const chartHost = h('div', { class: 'sensors-plot' });
  const tableHost = h('div', { class: 'sensors-table' });
  const tip = h('div', { class: 'sensors-tip', hidden: true, 'aria-hidden': 'true' });
  const live = h('p', { class: 'sr-only', id: 'sensors-readout', 'aria-live': 'polite' });
  let paint = () => {};
  const stepSeg = segmented('Period', [{ id: 'year', label: 'By year', on: true }, { id: 'month', label: 'By month', on: false }], (id) => { step = id; at = null; paint(); });
  const viewSeg = segmented('Display', [{ id: 'chart', label: 'Chart', on: true }, { id: 'table', label: 'Table', on: false }], (id) => { tableOn = id === 'table'; paint(); });
  const chips = SERIES.map((s) => h('button', { type: 'button', class: `series-chip chip-${s.id}`, 'aria-pressed': 'true', 'data-id': s.id },
    h('span', { class: `dot dot-${s.id}`, 'aria-hidden': 'true' }), s.label));
  chips.forEach((c) => c.addEventListener('click', () => {
    const on = c.getAttribute('aria-pressed') !== 'true';
    // At least one series stays on, or the chart would be empty.
    if (!on && visible.length === 1) return;
    c.setAttribute('aria-pressed', String(on));
    visible = SERIES.map((s) => s.id).filter((id) => (id === c.dataset.id ? on : visible.includes(id)));
    paint();
  }));
  const chipRow = h('div', { class: 'series-chips', role: 'group', 'aria-label': 'Series' }, chips);
  const foot = h('p', { class: 'hint sensors-foot' });
  // Shown when the scatter's caption says the big months sit below the R line.
  const seeBig = h('button', { type: 'button', class: 'link-btn sensors-see-big', hidden: true, text: 'See how the ratio changes in big-fire months', onclick: () => seeMonths() });
  const chartCard = h('section', { class: 'card sensors-card', 'aria-labelledby': 'sensors-chart-title' },
    h('div', { class: 'sensors-head' }, title, stepSeg.el, chipRow, viewSeg.el),
    h('div', { class: 'sensors-chart-box' }, chartHost, tip), tableHost, live, foot, seeBig);
  const pair = h('div', { class: 'sensors-pair' });
  const scatterHost = h('div', { class: 'scatter-host' });
  const whyHost = h('div', { class: 'why-host' });
  container.replaceChildren(h('div', { class: 'sensors-view' }, top, chartCard, pair));
  pair.append(scatterHost, whyHost);
  let scatterCtl = null;
  const seeMonths = () => {
    const card = scatterCtl?.el();
    if (!card) return;
    card.scrollIntoView({ block: 'start', behavior: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    card.focus({ preventScroll: true });
  };

  let model = null;
  let points = [];
  const hide = () => { tip.hidden = true; chartHost.querySelector('.sensors-guide')?.setAttribute('visibility', 'hidden'); };
  const show = (k) => {
    if (!model || !points.length) return;
    at = Math.max(0, Math.min(points.length - 1, k));
    const lines = pointLines(points[at]);
    tip.replaceChildren(...lines.map((t, i) => h('span', { class: `tip-line tip-${i}`, text: t })));
    tip.hidden = false;
    const boxW = chartHost.clientWidth || model.width;
    const px = (model.xs[at] / model.width) * boxW;
    tip.style.setProperty('--tip-x', `${Math.round(px)}px`);
    tip.dataset.side = px > boxW / 2 ? 'left' : 'right';
    const guide = chartHost.querySelector('.sensors-guide');
    guide?.setAttribute('x1', model.xs[at]);
    guide?.setAttribute('x2', model.xs[at]);
    guide?.setAttribute('visibility', 'visible');
    live.textContent = lines.join('. ');
  };

  paint = () => {
    const summary = sensorsSummary(d.sensors, d.harmonized, d.manifest);
    chartCard.hidden = Boolean(summary.empty);
    pair.hidden = Boolean(summary.empty);
    top.classList.toggle('is-empty', Boolean(summary.empty));
    if (summary.empty) { model = null; points = []; hide(); top.replaceChildren(emptyCard(summary.empty)); return; }
    const cov = d.manifest?.coverage?.viirs;
    top.replaceChildren(answerCard(answerModel(summary), d), stepsCard(stepsModel(summary, { viirsFrom: cov?.[0] ?? '2012-01', viirsTo: cov?.[1] ?? null })));
    points = withBands(sensorPoints(d.sensors, summary.months, step), summary.months, d.sensors.modis.start, step);
    if (scatterCtl) scatterCtl.update({ summary, sensors: d.sensors });
    else scatterCtl = scatter.mount(scatterHost, { summary, sensors: d.sensors });
    seeBig.hidden = !scatterCtl.saysBig();
    if (!whyHost.firstChild) whyHost.replaceChildren(whyCard(summary.overpass));
    // On phone the month view is a table: 300 points do not fit 300 units.
    const asTable = tableOn || (width < COMPACT_BELOW && step === 'month');
    viewSeg.set(asTable ? 'table' : 'chart');
    title.textContent = `Fire-cell-days per ${step}, by sensor`;
    chipRow.hidden = asTable;
    foot.textContent = sensorsFoot(summary, points);
    mountTable(tableHost, { model: sensorsTable(points, { step, r: summary.R?.value, synthetic: d.synthetic }) });
    tableHost.hidden = !asTable;
    chartHost.hidden = asTable;
    if (asTable || !points.length) { hide(); model = null; chartHost.replaceChildren(); return; }
    model = chartModel(points, { width, step, visible, fit: summary.fit, satellites: satelliteSpans(d.manifest), synthetic: d.synthetic });
    const m = model;
    const svg = svgEl('svg', { class: 'sensors-chart', viewBox: `0 0 ${m.width} ${m.height}`, tabindex: '0', role: 'img', 'aria-label': m.aria, 'aria-describedby': 'sensors-readout' });
    if (m.overlap) svg.append(svgEl('rect', { class: 'sensors-overlap', x: m.overlap.x, y: m.top, width: m.overlap.w, height: m.bottom - m.top }), svgText(m.overlap.label, { class: 'sensors-overlap-label', x: m.overlap.x + 6, y: m.top + 14 }));
    m.ticks.forEach((t) => svg.append(svgEl('line', { class: 'sensors-grid', x1: m.left, x2: m.left + m.innerW, y1: t.y, y2: t.y }), svgText(t.text, { class: 'sensors-tick', x: m.left - 8, y: t.y, 'text-anchor': 'end', 'dominant-baseline': 'central' })));
    if (m.bracket) {
      const b = m.bracket;
      const half = b.text.length * 3.4 + 4;
      const mid = (b.x1 + b.x2) / 2;
      svg.append(svgEl('path', { class: 'sensors-prov', d: `M${b.x1.toFixed(1)} ${b.y + b.tick}V${b.y}H${b.x2.toFixed(1)}V${b.y + b.tick}` }));
      // A run narrower than its word keeps the whole bracket and puts the word above its right end.
      if (b.x2 - b.x1 >= 2 * half + 12) {
        svg.append(svgEl('rect', { class: 'sensors-prov-gap', x: (mid - half).toFixed(1), y: b.y - 6, width: (2 * half).toFixed(1), height: 12 }),
          svgText(b.text, { class: 'sensors-prov-label', x: mid.toFixed(1), y: b.y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }));
      } else {
        svg.append(svgText(b.text, { class: 'sensors-prov-label', x: b.x2.toFixed(1), y: b.y - 7, 'text-anchor': 'end', 'dominant-baseline': 'central' }));
      }
    }
    m.xticks.forEach((t) => svg.append(svgText(t.text, { class: 'sensors-tick', x: t.x, y: m.bottom + 16, 'text-anchor': t.anchor ?? 'middle' })));
    m.bands.forEach((b) => svg.append(svgEl('path', { class: 'sensors-band', d: b })));
    if (m.bandLabel) svg.append(svgText(m.bandLabel.text, { class: 'sensors-band-label', x: m.bandLabel.x, y: m.bandLabel.y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }));
    if (m.lines.harmonized) svg.append(svgEl('path', { class: 'sensors-line line-harmonized', d: m.lines.harmonized }));
    if (m.estimated) svg.append(svgEl('path', { class: 'sensors-line line-estimated', d: m.estimated }));
    if (m.lines.modis) svg.append(svgEl('path', { class: 'sensors-line line-modis', d: m.lines.modis }));
    if (m.lines.viirs) svg.append(svgEl('path', { class: 'sensors-line line-viirs', d: m.lines.viirs }));
    if (m.lines.noaa20) svg.append(svgEl('path', { class: 'sensors-line line-noaa20', d: m.lines.noaa20 }));
    m.hollow.forEach((p) => svg.append(svgEl('circle', { class: `sensors-hollow hollow-${p.id}`, cx: p.x, cy: p.y, r: 3.5 })));
    m.labels.forEach((l) => {
      if (l.leader) svg.append(svgEl('line', { class: 'sensors-leader', ...l.leader }));
      svg.append(svgText(l.text, { class: `sensors-label label-${l.id}`, x: l.x, y: l.y }));
    });
    if (m.stamp) svg.append(svgText(m.stamp.text, { class: 'sensors-stamp', x: m.stamp.x, y: m.stamp.y, 'text-anchor': m.stamp.anchor }));
    m.timeline.forEach((s) => svg.append(
      svgText(s.name, { class: 'sensors-sat', x: m.left - 6, y: s.y + 4, 'text-anchor': 'end' }),
      svgEl('line', { class: `sensors-sat-bar bar-${s.sensor}`, x1: s.x1, x2: s.x2, y1: s.y, y2: s.y })));
    svg.append(svgEl('line', { class: 'sensors-guide', x1: 0, x2: 0, y1: m.top, y2: m.bottom, visibility: 'hidden' }));
    const nearest = (clientX) => {
      const r = svg.getBoundingClientRect();
      const ux = ((clientX - r.left) / r.width) * m.width;
      let best = 0;
      m.xs.forEach((xv, i) => { if (Math.abs(xv - ux) < Math.abs(m.xs[best] - ux)) best = i; });
      return best;
    };
    svg.addEventListener('pointermove', (e) => show(nearest(e.clientX)));
    svg.addEventListener('pointerleave', () => { if (document.activeElement !== svg) hide(); });
    svg.addEventListener('focus', () => show(at ?? points.length - 1));
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (e) => {
      const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (k) { e.preventDefault(); show((at ?? points.length - 1) + k); return; }
      if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); show(e.key === 'Home' ? 0 : points.length - 1); }
      if (e.key === 'Escape') hide();
    });
    chartHost.replaceChildren(svg);
  };
  paint();
  const watcher = globalThis.ResizeObserver ? new ResizeObserver(() => {
    const next = sensorsWidth(chartHost.clientWidth || container.clientWidth);
    if (next === width || !container.clientWidth) return;
    width = next;
    paint();
  }) : null;
  watcher?.observe(container);
  return {
    update: (next) => { d = { ...d, ...next }; at = null; paint(); },
    destroy: () => { watcher?.disconnect(); container.replaceChildren(); },
  };
};
