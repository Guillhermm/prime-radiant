import { MONTH_ABBR } from './format.js';
import { sourcesOf, provisionalAt, isProvisional } from './view-data.js';
import { KNOWN_PARTIAL_MONTHS } from '../../core/baseline.js';

// Sensors view numbers: every value and ratio is core's (seriesForAoi, harmonize). This file
// only lines them up by month or year and picks the example months the steps card explains.

const pad = (n) => String(n).padStart(2, '0');
const idxOf = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
export const monthAt = (start, i) => {
  const k = idxOf(start) + i;
  return `${Math.floor(k / 12)}-${pad((k % 12) + 1)}`;
};
const num = (v) => typeof v === 'number';

/** Copy for the Sensors view (gate V8, C3). */
export const BIG_FIRE_CAVEAT = 'Upper estimate in big-fire months';
export const BAND_LABEL = 'middle half of yearly ratios';
export const OVERPASS_TEXT = 'Nominal local overpass times at the equator, for most of the record: Terra about 10:30 and 22:30, Aqua and S-NPP about 13:30 and 01:30, NOAA-20 about 50 minutes ahead of S-NPP. Terra and Aqua have since drifted away from theirs. MODIS pixels are 1 km at nadir and larger toward the swath edge; VIIRS pixels are about 375 m.';

export const SOURCE_LABEL = { viirs: 'S-NPP', modis: 'MODIS × R', noaa20: 'NOAA-20 × K' };

/**
 * Per-month view of core's harmonized series, aligned with the sensors: the value, whether core
 * marked it estimated, and which sensor supplied it.
 * @param {{modis: object, viirs: object, noaa20?: object}} sensors raw Series of one range
 * @param {{series: object, R: object, K: object|null}} h core harmonize result, series cut to the same range
 */
export const fromCore = (sensors, h, manifest) => {
  const { modis } = sensors;
  if (h.series.start !== modis.start || h.series.values.length !== modis.values.length) {
    throw new Error(`fromCore: harmonized ${h.series.start}+${h.series.values.length} does not align with sensors ${modis.start}+${modis.values.length}`);
  }
  return sourcesOf(h, sensors, manifest).map((src, i) => ({
    provisional: isProvisional(manifest, src?.id, monthAt(modis.start, i)),
    provisionalSensors: provisionalAt(manifest, monthAt(modis.start, i)),
    value: num(h.series.values[i]) ? h.series.values[i] : null,
    estimated: src !== null && src.id !== 'viirs',
    source: src && SOURCE_LABEL[src.id],
    factor: src?.factor ?? null,
  }));
};

// The busiest month of `key` whose harmonized value core took from `source`, after `after` when set.
const busiest = (sensors, months, key, source, after = null) => {
  let best = null;
  months.forEach((m, i) => {
    const v = sensors[key]?.values[i];
    if (m.source !== source || !num(v) || (after && monthAt(sensors.modis.start, i) <= after)) return;
    if (!best || v > best.count) best = { month: monthAt(sensors.modis.start, i), count: v, core: m.value, factor: m.factor };
  });
  return best;
};

/**
 * Points for the chart and the table, by year or by month. A year sums its months and is
 * estimated when any of its harmonized months is. `partial` lists the series whose year sum
 * misses months: every series when the range cuts the year (2000 starts in November), and the
 * harmonized one alone when a month a sensor counted has no harmonized value (Terra only).
 */
export const sensorPoints = (sensors, months, step = 'year') => {
  const at = (id, i) => sensors[id]?.values[i] ?? null;
  const list = sensors.modis.values.map((_, i) => ({
    key: monthAt(sensors.modis.start, i), modis: at('modis', i), viirs: at('viirs', i), noaa20: at('noaa20', i),
    harmonized: months[i].value, estimated: months[i].estimated, sources: months[i].source ? [months[i].source] : [],
    provisional: months[i].provisionalSensors, harmonizedProvisional: months[i].provisional,
  }));
  const any = (p) => num(p.modis) || num(p.viirs) || num(p.noaa20);
  if (step === 'month') return list.filter(any).map((p) => ({ ...p, partial: [] }));
  const years = new Map();
  for (const p of list) {
    const key = p.key.slice(0, 4);
    const y = years.get(key) ?? { key, modis: null, viirs: null, noaa20: null, harmonized: null, estimated: false, sources: [], months: 0, unharmonized: 0, inRange: [], withHarm: [], provisional: { modis: false, viirs: false, noaa20: false }, harmonizedProvisional: false };
    const mo = Number(p.key.slice(5, 7));
    y.inRange.push(mo);
    if (num(p.harmonized)) y.withHarm.push(mo);
    for (const src of p.sources) if (!y.sources.includes(src)) y.sources.push(src);
    for (const id of ['modis', 'viirs', 'noaa20', 'harmonized']) if (num(p[id])) y[id] = (y[id] ?? 0) + p[id];
    y.estimated ||= p.estimated;
    for (const k of ['modis', 'viirs', 'noaa20']) y.provisional[k] ||= p.provisional[k];
    y.harmonizedProvisional ||= p.harmonizedProvisional;
    y.months += 1;
    if (any(p) && !num(p.harmonized)) y.unharmonized += 1;
    years.set(key, y);
  }
  // `span` names the months a partial year's sum covers ("Jul–Dec"), for the label by its hollow point.
  const spanOf = (ms) => `${MONTH_ABBR[Math.min(...ms) - 1]}–${MONTH_ABBR[Math.max(...ms) - 1]}`;
  return [...years.values()].filter(any).map(({ months: n, unharmonized, inRange, withHarm, ...y }) => {
    if (n < 12) return { ...y, partial: ['modis', 'viirs', 'noaa20', 'harmonized'], span: spanOf(inRange) };
    if (unharmonized && num(y.harmonized)) return { ...y, partial: ['harmonized'], span: spanOf(withHarm) };
    return { ...y, partial: [] };
  });
};

const quantile = (sorted, p) => {
  const pos = p * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

/** Months R never fits on: the known partial months and every MODIS or S-NPP outage month. */
const outOfFit = (manifest) => {
  const pm = manifest?.partial_months ?? {};
  return new Set([...KNOWN_PARTIAL_MONTHS, ...(pm.modis ?? []), ...(pm.viirs ?? [])]);
};

// The same five-year floor as R's usability rule (gate V8, C3).
const MIN_RATIO_YEARS = 5;

/**
 * The yearly ratios behind R: S-NPP over MODIS summed per calendar year, on the months R was
 * fitted on (core's R window, both sensors counted, neither partial). The middle half is their
 * first and third quartile (linear interpolation). It describes how the ratio moved from year
 * to year, not an uncertainty. null with fewer than 5 years. Computed on the area's own
 * sensors, so `level` says whether R came from the area ('aoi') or a wider level.
 */
export const ratioBand = (sensors, R, manifest) => {
  if (!R?.window) return null;
  const out = outOfFit(manifest);
  const sums = new Map();
  sensors.modis.values.forEach((m, i) => {
    const v = sensors.viirs.values[i];
    const ym = monthAt(sensors.modis.start, i);
    if (!num(m) || !num(v) || ym < R.window.from || ym > R.window.to || out.has(ym)) return;
    const y = sums.get(ym.slice(0, 4)) ?? { m: 0, v: 0 };
    y.m += m; y.v += v;
    sums.set(ym.slice(0, 4), y);
  });
  const yearly = [...sums].filter(([, y]) => y.m > 0).map(([year, y]) => ({ year: Number(year), ratio: y.v / y.m })).sort((a, b) => a.year - b.year);
  if (yearly.length < MIN_RATIO_YEARS) return null;
  const sorted = yearly.map((y) => y.ratio).sort((a, b) => a - b);
  return { q1: quantile(sorted, 0.25), median: quantile(sorted, 0.5), q3: quantile(sorted, 0.75), yearly, years: yearly.length, level: R.level ?? null, label: BAND_LABEL };
};

/**
 * Monthly MODIS against S-NPP over the months both counted, for a log-log scatter with the R
 * line (S-NPP = R x MODIS). Months where either count is 0 cannot sit on a log axis: they are
 * counted in `zeros` (`fittedZeros` for those R was fitted on) and left out of `points`.
 * `fitted` marks the months R was fitted on: inside `fit` and partial for neither sensor.
 * `line` is null when R has no value; its x range is that of the points.
 */
export const scatterModel = (sensors, R, fit, manifest) => {
  const out = outOfFit(manifest);
  const points = [];
  let zeros = 0;
  let fittedZeros = 0;
  sensors.modis.values.forEach((m, i) => {
    const v = sensors.viirs.values[i];
    if (!num(m) || !num(v)) return;
    const month = monthAt(sensors.modis.start, i);
    const fitted = Boolean(fit) && month >= fit.from && month <= fit.to && !out.has(month);
    if (m === 0 || v === 0) { zeros += 1; if (fitted) fittedZeros += 1; return; }
    points.push({ month, modis: m, viirs: v, fitted });
  });
  const xs = points.map((p) => p.modis);
  const x = xs.length ? [Math.min(...xs), Math.max(...xs)] : null;
  const line = x && num(R?.value) ? { slope: R.value, from: { modis: x[0], viirs: x[0] * R.value }, to: { modis: x[1], viirs: x[1] * R.value } } : null;
  return { points, zeros, fittedZeros, line };
};

/**
 * The busiest month core filled from NOAA-20 because S-NPP missed days: one core flags
 * viirs-outage-filled, and whose value is NOAA-20 x K (core keeps the partial S-NPP count when
 * that is higher). Core fills these with the yearly K, never a calendar month's own.
 */
const gapExample = (sensors, h) => {
  let best = null;
  for (const { month, flag } of h.series.flags ?? []) {
    if (flag !== 'viirs-outage-filled') continue;
    const i = idxOf(month) - idxOf(sensors.modis.start);
    const core = h.series.values[i];
    const v = sensors.noaa20?.values[i];
    if (!num(core) || !num(v) || !(core > sensors.viirs.values[i]) || (best && v <= best.count)) continue;
    best = { month, count: v, core, factor: { name: 'K', value: h.K.value } };
  }
  return best;
};

/** The first and last month any sensor has a value for, when every value of the range is 0; else null. */
export const emptyRange = (sensors) => {
  const has = [];
  for (const s of [sensors.modis, sensors.viirs, sensors.noaa20]) {
    for (const [i, v] of (s?.values ?? []).entries()) {
      if (!num(v)) continue;
      if (v !== 0) return null;
      has.push(i);
    }
  }
  if (!has.length) return null;
  const { start } = sensors.modis;
  return { from: monthAt(start, has.reduce((a, b) => Math.min(a, b))), to: monthAt(start, has.reduce((a, b) => Math.max(a, b))) };
};

/**
 * Everything the Sensors view shows for one range: core's R and K, the months, the examples
 * for the steps card (the busiest month scaled from MODIS and from NOAA-20) and the first and
 * last month where MODIS and S-NPP both have a value (the shaded overlap).
 */
export const sensorsSummary = (sensors, h, manifest) => {
  const months = fromCore(sensors, h, manifest);
  let from = null;
  let to = null;
  sensors.modis.values.forEach((m, i) => {
    if (!num(m) || !num(sensors.viirs.values[i])) return;
    from ??= monthAt(sensors.modis.start, i);
    to = monthAt(sensors.modis.start, i);
  });
  const band = ratioBand(sensors, h.R, manifest);
  // R is applied per calendar month, so the band is the month's estimate scaled by the quartiles
  // relative to their median; a band from the bare quartiles could miss its own line (gate V8, C3).
  const banded = months.map((m) => (
    band && band.median > 0 && m.source === SOURCE_LABEL.modis && num(m.value)
      ? { ...m, band: { low: m.value * (band.q1 / band.median), high: m.value * (band.q3 / band.median) } }
      : m
  ));
  return {
    R: h.R, K: h.K, months: banded, band, scatter: scatterModel(sensors, h.R, h.fit ?? null, manifest), caveat: BIG_FIRE_CAVEAT, overpass: OVERPASS_TEXT, overlap: { from, to }, fit: h.fit ?? null,
    state: num(h.R?.value) ? 'ok' : 'no-r',
    example: busiest(sensors, months, 'modis', SOURCE_LABEL.modis),
    // The step reads "After {S-NPP end}", so an S-NPP outage month filled by NOAA-20 is not its example.
    gapExample: gapExample(sensors, h),
    empty: emptyRange(sensors),
    kExample: busiest(sensors, months, 'noaa20', SOURCE_LABEL.noaa20, manifest.coverage?.viirs?.[1] ?? null),
  };
};
