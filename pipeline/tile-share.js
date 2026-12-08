/**
 * daily-share.json (gate V12 claim B): per 10 deg tile and calendar month, the mean cumulative share
 * of the month's S-NPP fire-cell-days by day 1..31, the expected monthly fire-cell-days and the
 * leave-one-year-out (LOYO) month-end projection error at day 10, 15 and 20. The accumulator keeps
 * one Int32Array(31) per tile and month (a few MB for the world), fed one unique fire-cell-day at a time.
 */
import { monthIndex, monthString } from '../core/months.js';

export const SHARE_MIN_YEARS = 5;
export const ERROR_DAYS = [10, 15, 20];

export const createTileShare = () => {
  const tiles = new Map(); // tile id -> Map "YYYY-MM" -> Int32Array(31)
  return {
    /** One unique S-NPP fire-cell-day of `tile` on `utcDay` (YYYY-MM-DD). */
    add(tile, utcDay) {
      let months = tiles.get(tile);
      if (!months) tiles.set(tile, (months = new Map()));
      const ym = utcDay.slice(0, 7);
      let days = months.get(ym);
      if (!days) months.set(ym, (days = new Int32Array(31)));
      days[+utcDay.slice(8, 10) - 1]++;
    },
    tiles: () => tiles,
  };
};

const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
const r3 = (x) => Math.round(x * 1000) / 1000;

/**
 * One tile and calendar month: `years` = [{total, cum: number[31]}] over the usable years (total > 0).
 * Returns null under `minYears` years.
 * @returns {{n: number, s: number[], e: (number|null)[]}|null} s = mean cumulative share by day;
 *   e = median |error| of the projection cum_j(d) / mean-of-the-other-years(d) - 1 at ERROR_DAYS.
 */
export const monthShare = (years, minYears = SHARE_MIN_YEARS) => {
  const n = years.length;
  if (n < minYears) return null;
  const sum = new Array(31).fill(0);
  for (const y of years) for (let d = 0; d < 31; d++) sum[d] += y.cum[d];
  const e = ERROR_DAYS.map((day) => {
    const errs = [];
    for (const y of years) {
      const other = (sum[day - 1] - y.cum[day - 1]) / (n - 1);
      if (other > 0) errs.push(Math.abs(y.cum[day - 1] / other - 1));
    }
    const m = median(errs);
    return m === null ? null : r3(m);
  });
  return { n, s: sum.map((v) => r3(v / n)), e };
};

/** Calendar-month ("MM") list of the complete months of `coverage` [from, to], minus the partial and NRT ones. */
const completeMonths = (coverage, skip) => {
  const out = [];
  for (let i = monthIndex(coverage[0]); i <= monthIndex(coverage[1]); i++) {
    const ym = monthString(i);
    if (!skip.has(ym)) out.push(ym);
  }
  return out;
};

/**
 * The daily-share.json document. `manifest` gives the S-NPP coverage, its partial months (and NRT
 * months) which are left out, and the data version. A tile-month needs minYears usable years.
 */
export const buildDailyShare = (acc, manifest, minYears = SHARE_MIN_YEARS) => {
  const cov = manifest.coverage?.viirs;
  const skip = new Set([...(manifest.partial_months?.viirs ?? []), ...(manifest.nrt_months?.viirs ?? [])]);
  const complete = cov ? completeMonths(cov, skip) : [];
  const tiles = {};
  for (const id of [...acc.tiles().keys()].sort()) {
    const months = acc.tiles().get(id);
    const rows = Array.from({ length: 12 }, (_, m) => {
      const mm = String(m + 1).padStart(2, '0');
      const yms = complete.filter((ym) => ym.slice(5) === mm);
      const totals = yms.map((ym) => months.get(ym)?.reduce((a, b) => a + b, 0) ?? 0);
      const years = [];
      yms.forEach((ym, i) => {
        if (!totals[i]) return;
        let c = 0;
        years.push({ total: totals[i], cum: Array.from(months.get(ym), (v) => (c += v) / totals[i]) });
      });
      const t = monthShare(years, minYears);
      return t && { n: t.n, exp: median(totals), s: t.s, e: t.e };
    });
    if (rows.some(Boolean)) tiles[id] = rows;
  }
  return {
    schema: 1,
    dataVersion: manifest.dataVersion,
    unit: 'fire-cell-days',
    sensor: 'viirs',
    min_years: minYears,
    error_days: ERROR_DAYS,
    expected: 'median',
    tiles,
  };
};

export const dailyShareInfo = (minYears = SHARE_MIN_YEARS) => ({ file: 'daily-share.json', min_years: minYears, error_days: ERROR_DAYS, expected: 'median' });
