import { addMonths } from './months.js';
import { LAST_EXCLUDED_ERA_MONTH, KNOWN_PARTIAL_MONTHS } from './baseline.js';
import { caveat, DEFAULT_GATES } from './caveats.js';
import { cellCenter } from './grid.js';
import { checkBbox } from './tiles.js';
import { areaMonth, errorDayIndex, liveTiming, timingBand } from './tile-share.js';

const UNIT = 'fire-cell-days';
export const LIVE_METHOD = { id: 'live-vs-archive-band', version: 3 };
/** A live fetch older than this is stale: the view shows "Live unavailable" (roadmap M3-G1). */
export const LIVE_STALE_HOURS = 48;
/** Earlier complete years the band needs (same default as baseline()). */
export const LIVE_MIN_YEARS = 5;
/** Units the live Series must declare (gate V3 L3): NOAA-20 x K, S-NPP-equivalent. */
export const LIVE_UNITS = 'snpp-equivalent';
/** Band years start here: the first complete S-NPP month (gate V3 L4, the V2 VIIRS-era decision). */
export const VIIRS_ERA_START = '2012-02';
/**
 * An AOI with fewer in-domain 0.1 degree cells than this gets a low-confidence label. Chosen by
 * an internal choice, not validated: gate V3 measured the Pantanal (25-30% off either way) as too small
 * and Brazil-wide as fine; 2,000 cells is about 20,000 km2. Revisit after review.
 */
export const LIVE_MIN_CELLS = 2000;
/** Fewer days than this so far in the month make the month to date low confidence (gate V3 final check). */
export const LIVE_MIN_DAYS = 7;
/** More than this fraction of the days so far missing (null) makes the comparison low confidence. */
export const LIVE_MAX_MISSING = 1 / 3;
/** Days a month must count when its first days were not observed (gate V3 re-check). */
export const LIVE_MIN_COUNTED_DAYS = 7;

/** Caveat ids for live data, kind 'live' (kind 'caveat' is the drawer's fixed 9). */
export const LIVE_CAVEAT_IDS = ['live-nrt', 'live-approximate', 'live-not-harmonized', 'live-unfiltered', 'live-provisional',
  'live-sensor', 'live-archive-lag', 'live-timing', 'live-access'];

/**
 * The live caveats, in order, resolved against a gate map (preliminary until gate V3 passes).
 * @param {Record<string, string>} [gates]
 */
export function liveCaveats(gates = DEFAULT_GATES) {
  return LIVE_CAVEAT_IDS.map((id) => caveat(id, gates));
}

/**
 * True when there is no fetch time or it is older than `hours` (default 48) at `now`.
 * An unparsable time is stale.
 * @param {string|null|undefined} fetchedAt ISO 8601
 * @param {Date} [now]
 * @param {number} [hours]
 */
export function isStale(fetchedAt, now = new Date(), hours = LIVE_STALE_HOURS) {
  if (!fetchedAt) return true;
  const age = (now - new Date(fetchedAt)) / 3.6e6;
  return Number.isNaN(age) || age > hours;
}

const dayNum = (d) => Date.parse(`${d}T00:00:00Z`) / 864e5;
const dayStr = (n) => new Date(n * 864e5).toISOString().slice(0, 10);

/**
 * Live Series from the live tiles (gate V3 L3): NOAA-20 x K, so S-NPP units, for the whole live
 * period. NOAA-20 is the sensor live data has; MODIS is never used without x R, so it is not used.
 * Per day: null outside NOAA-20's coverage, on its manifest `partial_days`, and on the fetch day
 * (the UTC date of `fetched_at`, still open); else the sum of detections of the AOI's cells x K.
 * Never 0 for a day that was not observed.
 * @param {Record<string, {cell: number[], day: number[], noaa20: (number|null)[]}>} liveTiles by tile id
 * @param {object} liveManifest validated live manifest
 * @param {[number, number, number, number]} bbox [west, south, east, north]
 * `lowConfidence` on the result is true when `K.usable` is false (K failed the usability rule, method.md 4.2).
 * @param {{K: number|{value: number|null, usable?: boolean}, cells?: number|null}} opts K from harmonize(); `cells` = in-domain 0.1 degree
 *   cells of the AOI (seriesForAoi(...).domain.inside), kept on the Series for the small-AOI label
 * @returns {object} Series id 'live', unit 'fire-cell-days', units 'snpp-equivalent', step 'day', comparable false
 */
export function liveSeriesFromTiles(liveTiles, liveManifest, bbox, { K, cells = null } = {}) {
  checkBbox(bbox);
  const k = typeof K === 'number' ? K : K?.value;
  if (!Number.isFinite(k) || k <= 0) throw new RangeError('liveSeriesFromTiles: K must be a positive number (NOAA-20 to S-NPP ratio)');
  const d0 = dayNum(liveManifest.day0);
  const span = dayNum(liveManifest.last_day) - d0 + 1;
  const cov = liveManifest.coverage?.noaa20;
  const fetchDay = String(liveManifest.fetched_at ?? '').slice(0, 10);
  const partial = new Set(liveManifest.partial_days?.noaa20 ?? []);
  const sums = Array(span).fill(0);
  const [w, s, e, n] = bbox;
  const inLon = (lon) => (w <= e ? lon >= w && lon <= e : lon >= w || lon <= e);
  for (const [id, t] of Object.entries(liveTiles)) {
    const inc = new Map();
    t.cell.forEach((c, i) => {
      if (!inc.has(c)) { const { lon, lat } = cellCenter(id, c); inc.set(c, inLon(lon) && lat >= s && lat <= n); }
      const v = t.noaa20[i];
      if (inc.get(c) && v !== null && t.day[i] < span) sums[t.day[i]] += v;
    });
  }
  const values = sums.map((sum, i) => {
    const day = dayStr(d0 + i);
    const inside = Array.isArray(cov) && day >= cov[0] && day <= cov[1];
    return !inside || partial.has(day) || (fetchDay && day >= fetchDay) ? null : sum * k;
  });
  return { id: 'live', unit: UNIT, units: LIVE_UNITS, step: 'day', start: liveManifest.day0, values, comparable: false,
    method: { id: 'noaa20-x-K', version: 1 }, cells, lowConfidence: typeof K === 'object' && K?.usable === false };
}

/**
 * Per calendar month ratio type-0 / all types of the archive (gate V3 L5), VIIRS era, months
 * both series have, known partial months out. Index 0 = January; null when the month has no
 * all-types detections. The archive builds type 0 only today, so an all-types monthly Series
 * has to come from a separate build; without it pass nothing to liveComparison.
 * @param {{start: string, values: (number|null)[]}} allTypes
 * @param {{start: string, values: (number|null)[]}} type0 same start and length
 * @returns {(number|null)[]} 12 ratios
 */
export function type0Share(allTypes, type0) {
  const all = Array(12).fill(0), t0 = Array(12).fill(0);
  allTypes.values.forEach((a, i) => {
    const ym = addMonths(allTypes.start, i);
    const b = type0.values[i];
    if (a === null || b === null || b === undefined || ym < VIIRS_ERA_START || KNOWN_PARTIAL_MONTHS.includes(ym)) return;
    all[Number(ym.slice(5)) - 1] += a;
    t0[Number(ym.slice(5)) - 1] += b;
  });
  return all.map((a, m) => (a > 0 ? t0[m] / a : null));
}

/**
 * Statement of the no-type-filter bias for a calendar month (1-12), from gate V3 (docs/gates/V3.md):
 * the unfiltered NRT adds 0.4-1.5% in Aug-Nov and up to 3-10% in Feb-May; other months not measured.
 */
export function typeBiasStatement(month) {
  if (month >= 8 && month <= 11) return 'Not filtered by type: adds about 0.4% to 1.5% in this month (Aug-Nov 2026 check).';
  if (month >= 2 && month <= 5) return 'Not filtered by type: adds up to 3% to 10% in this month (static sources weigh more in the wet season).';
  return 'Not filtered by type: the bias in this month was not measured.';
}

/** Quantile of an ascending array by linear interpolation (type 7, as preview-stubs.js). */
function quantile(sorted, q) {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  return sorted[lo] + (sorted[Math.ceil(pos)] - sorted[lo]) * (pos - lo);
}

const daysIn = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0)).getUTCDate();

/**
 * Values of calendar month `ym` in earlier years of the archive series: non-null, VIIRS era only
 * (2012-02 on, gate V3 L4), not a partial month (KNOWN_PARTIAL_MONTHS plus `partial`). Ascending.
 */
function pastYears(series, ym, partial) {
  const year = Number(ym.slice(0, 4));
  const out = [];
  series.values.forEach((v, i) => {
    const m = addMonths(series.start, i);
    if (v === null || m.slice(5) !== ym.slice(5) || Number(m.slice(0, 4)) >= year) return;
    if (m < VIIRS_ERA_START || m <= LAST_EXCLUDED_ERA_MONTH || partial.has(m)) return;
    out.push(v);
  });
  return out.sort((a, b) => a - b);
}

/** Month-to-date band entry: p25, median, p75 of earlier years scaled by `fraction` (0..1), or nulls. */
function bandAt(pool, fraction, minYears) {
  if (pool.length < minYears) return { p25: null, median: null, p75: null };
  return { p25: quantile(pool, 0.25) * fraction, median: quantile(pool, 0.5) * fraction, p75: quantile(pool, 0.75) * fraction };
}

const toBand = (entries) => ({ p25: entries.map((e) => e.p25), median: entries.map((e) => e.median), p75: entries.map((e) => e.p75) });

/** "YYYY-MM-DD" days of a daily series with their values. */
const dayList = (live) => live.values.map((value, i) => ({ day: dayStr(dayNum(live.start) + i), value }));

/** Cumulative share by day of month `ym`: the area's tile row, else an even split over the month's days. */
const shareRow = (row, ym) => row ?? Array.from({ length: 31 }, (_, d) => Math.min(1, (d + 1) / daysIn(ym)));

/** Increment of a cumulative share row for day d (1-based): row[d] - row[d-1], row[0] = 0. */
const inc = (row, d) => row[d - 1] - (d > 1 ? row[d - 2] : 0);

/**
 * Current season of near-real-time detections against the archive (roadmap M3-K3, gates V3 and V12 B).
 *
 * Input `live` is a daily Series (id 'live', start "YYYY-MM-DD", values per day, null = day not
 * observed or not complete, 0 = none detected) that MUST declare `units: 'snpp-equivalent'`
 * (liveSeriesFromTiles builds it: NOAA-20 x K); anything else throws RangeError. `harmonized`
 * is the archive's harmonized monthly Series. Live fire-cell-days never enter it (comparable: false).
 *
 * Within-month timing (gate V12 B): `tileShare` is the published daily-share.json and `tiles` the
 * 10 deg tiles the area touches. The area's cumulative share by day is the exp-weighted mean of its
 * tiles' tables (whole tiles; `areaMonth`); a month without any table is split evenly over its days.
 * The share of the month that the counted days normally hold is the sum of the increments
 * row[d] - row[d-1] of exactly the days counted (with no missing day, row[last day]).
 *
 * `month`: current month to date, step 'day', from the 1st to the last day with data. The value is
 * the sum of the complete (non-null) days; a null day is skipped, never counted as 0, and later
 * complete days still count. values[d-1] is the running sum through day d, null on a missing day.
 * The expectation is shown only when `liveTiming` allows it (`timing.usable`; else `timing.reason`
 * and `month.band` null): expected so far = the area's median of the same calendar month in earlier
 * VIIRS-era years (2012-02 on, baseline exclusions, at least `minYears`) x the share of the days
 * counted; the band is expected x (1 ∓ 2 e_area), floored at 0, e_area = √(e² + 10 / area median) with e the
 * exp-weighted tile error at the latest error day not after d (null before the first error day). `band.kind` is 'timing'.
 * When live data starts after the 1st, the days before it are not observed (`daysNotObserved`):
 * skipped like a missing day, the result is low confidence, and with fewer than LIVE_MIN_COUNTED_DAYS
 * days counted the month is null with a `reason` (gate V3 re-check, 2026-11-15). More than a third of
 * the days so far missing, or fewer than 7 days so far, make the result low confidence.
 * `season`: step 'month', one value per month from the first month fully covered by live data
 * to the current one; a month's value sums its complete days and its band (`kind` 'percentiles') is
 * the median and quartiles of earlier years scaled by the share of those days (a month with no
 * complete day is null); `daysCounted` and `daysMissing` are parallel arrays (missing is a count).
 * Both match the live-view.js contract: `{live, band: {p25, median, p75}, provisional}`.
 *
 * Type filter (gate V3 L5): with `type0Share` (12 monthly ratios from `type0Share()`), live values are
 * multiplied by the ratio of their calendar month and `typeAdjusted` is true. Without it values are
 * kept and `typeBias` carries the per-month bias statement.
 *
 * `lowConfidence` is true when `live.cells` (in-domain 0.1 degree cells) is under LIVE_MIN_CELLS,
 * `live.lowConfidence` is set (K not usable), or more than a third of the days so far are
 * missing; else false, or null when nothing is known about `cells`.
 *
 * @param {{live: object, harmonized: import('./index.js').Series, tileShare: object|null, tiles: string[],
 *   fetchedAt?: string|null, now?: Date, partialMonths?: string[], minYears?: number, type0Share?: (number|null)[]|null}} input
 * @returns {{fetched_at: string|null, stale: boolean, month: object|null, season: object|null, lastCompleteDay: string|null,
 *   daysCounted: number, daysMissing: string[], lowConfidence: boolean|null, lowConfidenceReasons: string[],
 *   typeAdjusted: boolean, typeBias: string|null, timing: {usable: boolean, reason: string|null, e: number|null}|null, reason?: string}}
 */
export function liveComparison({ live, harmonized, tileShare = null, tiles = [], fetchedAt = null, now = new Date(), partialMonths = [], minYears = LIVE_MIN_YEARS, type0Share: t0 = null }) {
  if (live?.units !== LIVE_UNITS) throw new RangeError(`liveComparison: live Series must declare units "${LIVE_UNITS}" (NOAA-20 x K), got ${JSON.stringify(live?.units)}`);
  const stale = isStale(fetchedAt, now);
  const cells = live.cells ?? null;
  const reasons = [];
  if (cells !== null && cells < LIVE_MIN_CELLS) reasons.push(`small area: ${cells} cells, under ${LIVE_MIN_CELLS}`);
  if (live.lowConfidence) reasons.push('the NOAA-20 to S-NPP scaling is uncertain here');
  const out = { fetched_at: fetchedAt, stale, month: null, season: null, lastCompleteDay: null, daysCounted: 0, daysMissing: [], daysNotObserved: [],
    lowConfidence: null, lowConfidenceReasons: reasons, typeAdjusted: false, typeBias: null, timing: null };
  const verdict = () => { out.lowConfidence = reasons.length ? true : cells === null ? null : false; return out; };
  const days = live.values?.length ? dayList(live) : [];
  const lastData = [...days].reverse().find((d) => d.value !== null);
  if (!lastData) { verdict(); return { ...out, reason: 'no complete live day' }; }
  const cur = lastData.day.slice(0, 7);
  const curNo = Number(cur.slice(5));
  const partial = new Set([...KNOWN_PARTIAL_MONTHS, ...partialMonths]);
  const meta = { id: 'live', unit: UNIT, units: LIVE_UNITS, comparable: false, method: LIVE_METHOD };
  const ratio = (ym) => (Array.isArray(t0) && Number.isFinite(t0[Number(ym.slice(5)) - 1]) ? t0[Number(ym.slice(5)) - 1] : 1);
  out.typeAdjusted = Array.isArray(t0) && Number.isFinite(t0[curNo - 1]);
  out.typeBias = out.typeAdjusted ? null : typeBiasStatement(curNo);
  const dom = (d) => Number(d.day.slice(8));
  const first = days[0].day;

  // Current month: days 1..last day with data; complete days count, missing ones are skipped.
  // Days before the first live day were not observed: skipped the same way, and named apart.
  const notObserved = [];
  for (let d = `${cur}-01`; d < first; d = dayStr(dayNum(d) + 1)) notObserved.push({ day: d, value: null });
  const ds = [...notObserved, ...days.filter((d) => d.day.startsWith(cur) && d.day <= lastData.day)];
  const counted = ds.filter((d) => d.value !== null).length;
  if (notObserved.length && counted < LIVE_MIN_COUNTED_DAYS) {
    out.reason = `live data starts on ${first}: ${counted} complete day${counted === 1 ? '' : 's'} of ${cur} so far, under ${LIVE_MIN_COUNTED_DAYS}`;
  } else {
    const pool = pastYears(harmonized, cur, partial);
    const expected = pool.length >= minYears ? quantile(pool, 0.5) : null;
    const timing = liveTiming(tileShare, { tiles, month: curNo, day: dom(lastData), areaExpected: expected ?? 0 });
    const row = shareRow(timing.s, cur);
    let acc = 0, frac = 0;
    const values = [], fracs = [];
    for (const d of ds) {
      if (d.value === null) values.push(null);
      else { acc += d.value; frac += inc(row, dom(d)); values.push(acc * ratio(cur)); }
      fracs.push(frac);
    }
    const eAt = (day) => { const k = errorDayIndex(timing.errorDays, day); return k < 0 ? null : timing.e?.[k] ?? null; };
    out.timing = { usable: timing.usable, reason: timing.reason, e: timing.usable ? eAt(dom(lastData)) : null };
    const unseen = notObserved.map((d) => d.day);
    const missing = ds.filter((d) => d.value === null && d.day >= first).map((d) => d.day);
    out.daysCounted = counted;
    out.daysMissing = missing;
    out.daysNotObserved = unseen;
    if (ds.length < LIVE_MIN_DAYS) reasons.push(`early in the month (fewer than ${LIVE_MIN_DAYS} days)`);
    if (unseen.length) reasons.push(`${unseen[0]} to ${unseen.at(-1)} not observed (live data starts on ${first})`);
    else if (missing.length > ds.length * LIVE_MAX_MISSING) reasons.push(`${missing.length} of ${ds.length} days so far are missing`);
    // Before the first counted day nothing is expected: null, not 0. Before the first error day there is no band.
    const band = timing.usable ? { kind: 'timing', p25: [], median: [], p75: [] } : null;
    if (band) {
      fracs.forEach((f, i) => {
        const med = f > 0 ? expected * f : null;
        const e = med === null ? null : eAt(i + 1);
        const b = e === null ? null : timingBand(med, e, expected);
        band.median.push(med);
        band.p25.push(b ? b.lo : null);
        band.p75.push(b ? b.hi : null);
      });
    }
    out.lastCompleteDay = lastData.day;
    out.month = { live: { ...meta, step: 'day', start: `${cur}-01`, values }, band, provisional: true, month: cur,
      daysCounted: counted, daysMissing: missing, daysNotObserved: unseen, basis: { years: pool.length, share: frac, expected } };
  }

  // Season: months fully covered by live data; a month sums its complete days.
  const firstMonth = first.endsWith('-01') ? first.slice(0, 7) : addMonths(first.slice(0, 7), 1);
  if (firstMonth <= cur) {
    const months = [];
    for (let m = firstMonth; m <= cur; m = addMonths(m, 1)) months.push(m);
    const values = [], bands = [], counted = [], missingN = [];
    for (const m of months) {
      const mine = days.filter((d) => d.day.startsWith(m) && d.day <= lastData.day);
      const ok = mine.filter((d) => d.value !== null);
      const no = Number(m.slice(5));
      counted.push(ok.length);
      missingN.push(mine.length - ok.length);
      if (!ok.length) { values.push(null); bands.push({ p25: null, median: null, p75: null }); continue; }
      values.push(ok.reduce((a, d) => a + d.value, 0) * ratio(m));
      const row = shareRow(areaMonth(tileShare, tiles, no).s, m);
      bands.push(bandAt(pastYears(harmonized, m, partial), ok.reduce((f, d) => f + inc(row, dom(d)), 0), minYears));
    }
    out.season = { live: { ...meta, step: 'month', start: firstMonth, values }, band: { kind: 'percentiles', ...toBand(bands) }, provisional: true, daysCounted: counted, daysMissing: missingN };
  }
  return verdict();
}
