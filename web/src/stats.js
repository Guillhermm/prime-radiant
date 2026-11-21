import { baseline } from '../../core/index.js';
import { MONTH_ABBR, MONTH_NAMES, formatCount } from './format.js';

// Plain view arithmetic over CalendarCell lists: sums, orderings and labels. The only median here
// comes from core.baseline; nothing in this file is a new statistic. Comparisons with the median
// and ranks are shown with the "Preview" tag: gate V1 validated the baseline, not these (docs/ux.md 5.6).

const ORD = ['th', 'st', 'nd', 'rd'];
export const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ORD[n % 10] ?? 'th'}`;

/** Sum of the values per year, newest first; `partial` when the range does not cover the whole year. */
export const yearTotals = (cells) => {
  const by = new Map();
  for (const c of cells) {
    if (!by.has(c.year)) by.set(c.year, { year: c.year, total: 0, months: [], withData: 0, terra: 0 });
    const y = by.get(c.year);
    // A Terra-only month (core flag) is not part of the harmonized year: the year is partial.
    if (c.value === null && c.flags?.includes('terra-only')) { y.terra += 1; continue; }
    y.months.push(c.month);
    if (c.value !== null) { y.total += c.value; y.withData += 1; }
  }
  const list = [...by.values()].sort((a, b) => b.year - a.year);
  const max = Math.max(0, ...list.map((y) => y.total));
  // Only complete years compete for busiest, and every tied year carries the flag.
  const complete = (y) => y.months.length === 12 && y.terra === 0 && y.withData === 12;
  const maxComplete = Math.max(0, ...list.filter(complete).map((y) => y.total));
  return list.map((y) => ({
    year: y.year,
    total: y.withData ? y.total : null,
    share: max > 0 ? y.total / max : 0,
    busiest: maxComplete > 0 && complete(y) && y.total === maxComplete,
    partial: y.months.length < 12,
    terraOnly: y.terra > 0,
    first: y.months.length ? Math.min(...y.months) : null,
    last: y.months.length ? Math.max(...y.months) : null,
  }));
};

/** Footnote for a year the range cuts: "2026 through October", "2000 from November". */
export const partialNote = (y) => {
  if (y.terraOnly) return `${y.year} from ${MONTH_NAMES[y.first - 1]}, Terra only before`;
  if (y.first === 1) return `${y.year} through ${MONTH_NAMES[y.last - 1]}`;
  if (y.last === 12) return `${y.year} from ${MONTH_NAMES[y.first - 1]}`;
  return `${y.year}, ${MONTH_NAMES[y.first - 1]} to ${MONTH_NAMES[y.last - 1]}`;
};

/**
 * Same calendar month in every year of `cells`, oldest first (`list`, `order` for the strip), and the
 * rank of `cell` (1 = busiest; ties share the better rank). The rank counts against the pool of
 * its median: the years core.baseline used (`cell.medianYears`), read from `allCells`, so the
 * rank and the median describe the same years. Without `medianYears` it falls back to the other
 * years of `cells`. `count` is the pool plus the cell. Months without data are never ranked.
 */
export const sameMonth = (cells, cell, allCells = cells) => {
  const list = cells.filter((c) => c.month === cell.month).sort((a, b) => a.year - b.year);
  const ranked = list.filter((c) => c.value !== null);
  const years = Array.isArray(cell.medianYears) ? cell.medianYears : null;
  const pool = years
    ? allCells.filter((c) => c.month === cell.month && c.value !== null && years.includes(c.year))
    : ranked.filter((c) => c.year !== cell.year);
  const rank = cell.value === null ? null : pool.filter((c) => c.value > cell.value).length + 1;
  const order = [...ranked].sort((a, b) => b.value - a.value || a.year - b.year);
  const span = years ? yearsSpan(years) : null;
  return { list, count: cell.value === null ? ranked.length : pool.length + 1, rank, order, earlier: Boolean(years), span };
};

const spanText = (w) => (w.from === w.to ? String(w.from) : `${w.from}–${w.to}`);

/**
 * "Lowest of 24 earlier Octobers, 2002–2025", "Busiest of 24 earlier Octobers, 2002–2025",
 * "13th busiest of 24 earlier Octobers, 2002–2025"; without the median's pool, "13th busiest of
 * 26 Octobers". Null without a rank.
 */
export const rankSentence = ({ rank, count, earlier, span }, month) => {
  if (rank === null || count < 2) return null;
  const name = `${MONTH_NAMES[month - 1]}s`;
  if (!earlier) return rank === 1 ? `Busiest of ${count} ${name}` : `${ordinal(rank)} busiest of ${count} ${name}`;
  const pool = `${count - 1} earlier ${name}${span ? `, ${spanText(span)}` : ''}`;
  if (rank === 1) return `Busiest of ${pool}`;
  if (rank === count) return `Lowest of ${pool}`;
  return `${ordinal(rank)} busiest of ${pool}`;
};

/**
 * Value against its median. A ratio ("2.7×") from 2x up, a percentage above the median below 2x
 * ("5% above the median") and a percentage below it under the median ("97% below the median"),
 * never a ratio under 1. With a median of 0 a positive value reads "3 fire-cell-days; most years
 * had none this month" (0 means none detected, not that the sensors were off). Null without a median.
 */
export const compareToMedian = (value, median) => {
  if (typeof median !== 'number' || value === null || value === undefined) return null;
  if (median === 0) {
    return value === 0
      ? { kind: 'equal', text: 'equal to the median', dir: 'equal' }
      : { kind: 'zero-median', text: `${formatCount(value)} fire-cell-days; most years had none this month`, dir: 'above' };
  }
  const r = value / median;
  const dir = value > median ? 'above' : value < median ? 'below' : 'equal';
  if (r >= 2) return { kind: 'ratio', text: `${r.toFixed(1)}×`, dir };
  if (dir === 'equal') return { kind: 'pct', text: 'equal to the median', dir };
  const p = Math.round(Math.abs(r - 1) * 100);
  // A value that rounds to 0% is not equal, and one above 0 is never 100% below (gate V8, C2).
  if (p === 0) return { kind: 'pct', text: 'within 1% of the median', dir };
  return { kind: 'pct', text: `${value > 0 && p >= 100 ? 99 : p}% ${dir} the median`, dir };
};

/** {count, from, to} of the years core.baseline used for a median; null when it used none. */
export const yearsSpan = (years) => (years?.length ? { count: years.length, from: Math.min(...years), to: Math.max(...years) } : null);

const pad = (n) => String(n).padStart(2, '0');

/**
 * Typical year: for each calendar month, core.baseline's median over every complete calendar
 * year of `series` (the series cut at its last December, then one empty year appended so the
 * baseline of that year covers all earlier ones). Core's rules apply: partial months and the
 * Terra-only era are left out, and a month needs 5 years. Returns 12 entries
 * {month, median, from, to}, median null where core gives none.
 */
export const typicalYear = (series, { partialMonths = [] } = {}) => {
  const [, m0] = series.start.split('-').map(Number);
  const lastIdx = series.values.length - 1;
  const lastMonth = ((m0 - 1 + lastIdx) % 12) + 1;
  const cut = lastIdx - (lastMonth % 12);
  if (cut < 0) return Array.from({ length: 12 }, (_, i) => ({ month: i + 1, median: null, from: null, to: null }));
  const values = [...series.values.slice(0, cut + 1), ...Array(12).fill(null)];
  const base = baseline({ ...series, values }, { partialMonths });
  const years = base.yearsUsed.slice(-12);
  return base.series.values.slice(-12).map((median, i) => {
    const span = median === null ? null : yearsSpan(years[i]);
    return { month: i + 1, median, from: span?.from ?? null, to: span?.to ?? null };
  });
};

/** Months of the typical year that share the largest median; empty when no median is above 0 (no recurring season). */
export const peakMonths = (typical) => {
  const top = Math.max(0, ...typical.map((t) => t.median ?? 0));
  return top > 0 ? typical.filter((t) => t.median === top) : [];
};

export const monthYear = (year, month) => `${MONTH_ABBR[month - 1]} ${year}`;
export const ymOf = (year, month) => `${year}-${pad(month)}`;
