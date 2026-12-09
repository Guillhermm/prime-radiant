/**
 * Within-month timing of an area from the per-tile tables of daily-share.json (gate V12 claim B,
 * accepted with caveats on 2026-12-09). The area's tiles are combined whole, each weighted by its
 * expected monthly fire-cell-days `exp`; the area's share of each tile is not known to the app.
 */
import { parseTileId } from './grid.js';

/**
 * Gate V12 B rule: from day 10, at least 300 expected fire-cell-days, every tile below 50 N
 * (tile row 13 or lower), not an onset month (last month's exp over a third of this month's), and
 * the tile error at the latest error day not after today at most 0.20. The band is ±k e_area with k
 * 2.5 when the latest error day used is 10 and 2 at days 15 and 20 (`bandK`), e_area = √(e² + areaNoise / area median):
 * an area smaller than a tile counts fewer fires, so its timing varies more than the tile's (`areaNoise` 10).
 * k and areaNoise were fitted on the worldwide leave-one-year-out test (S-NPP, every country, 2012-2025, 214 tiles,
 * 409,818 tests): 87% of the tested year-months fell inside the band, 88/84/85/91/88% for 1°/2°/5°/tile/multi-tile
 * boxes, 84-91% in most regions, 96% in Kazakhstan and 80% in India (76% for 1° boxes), science re-check 2026-12-09.
 */
export const TIMING = Object.freeze({ minExpected: 300, minDay: 10, maxError: 0.2, maxTileY: 13, onsetRatio: 3, bandK: Object.freeze({ 10: 2.5, 15: 2, 20: 2 }), areaNoise: 10 });

/** Why the timing is not used, in the order checked. */
export const TIMING_REASONS = ['missing', 'boreal', 'few', 'onset', 'early', 'irregular'];

const DEFAULT_DAYS = [10, 15, 20];

/**
 * The area's tiles for one calendar month (1..12), combined weighted by `exp`.
 * @param {{tiles?: object}} doc parsed daily-share.json
 * @param {string[]} tiles tile ids the area touches
 * @returns {{complete: boolean, exp: number, s: number[]|null, e: (number|null)[]|null}} complete = every
 *   tile has a table; exp = the sum over the tiles that have one; s and e null when that sum is 0
 *   (e[k] null when any weighted tile has no error at that day).
 */
export const areaMonth = (doc, tiles, month) => {
  const rows = tiles.map((id) => doc?.tiles?.[id]?.[month - 1] ?? null);
  const have = rows.filter(Boolean);
  const exp = have.reduce((a, r) => a + r.exp, 0);
  const out = { complete: tiles.length > 0 && have.length === tiles.length, exp, s: null, e: null };
  if (!(exp > 0)) return out;
  const weighted = have.filter((r) => r.exp > 0);
  out.s = Array.from({ length: 31 }, (_, d) => weighted.reduce((a, r) => a + r.exp * r.s[d], 0) / exp);
  out.e = weighted[0].e.map((_, k) => (weighted.some((r) => r.e[k] === null || r.e[k] === undefined) ? null : weighted.reduce((a, r) => a + r.exp * r.e[k], 0) / exp));
  return out;
};

/** Index of the latest error day not after `day`, or -1. */
export const errorDayIndex = (days, day) => days.reduce((best, d, i) => (d <= day ? i : best), -1);

/**
 * Whether the area gets an expectation for the month to date, and its timing.
 * @param {object|null} doc parsed daily-share.json, or null when it did not load
 * @param {{tiles: string[], month: number, day: number, areaExpected?: number|null}} o month 1..12, day = day of
 *   month of the last complete day; areaExpected = the area's own expected monthly total (its median), also held to 300
 * @returns {{usable: boolean, reason: string|null, s: number[]|null, e: (number|null)[]|null, errorDays: number[], exp: number}}
 */
export const liveTiming = (doc, { tiles, month, day, areaExpected = null }) => {
  if (!Number.isInteger(day) || day < 1 || day > 31 || !Number.isInteger(month) || month < 1 || month > 12) throw new RangeError('liveTiming: month 1..12 and day 1..31');
  const errorDays = doc?.error_days ?? DEFAULT_DAYS;
  const cur = doc ? areaMonth(doc, tiles, month) : { complete: false, exp: 0, s: null, e: null };
  const out = (reason) => ({ usable: reason === null, reason, s: cur.s, e: cur.e, errorDays, exp: cur.exp });
  if (!doc) return out('missing');
  if (tiles.some((id) => parseTileId(id).ty > TIMING.maxTileY)) return out('boreal');
  if (!cur.complete || Math.min(cur.exp, areaExpected ?? Infinity) < TIMING.minExpected) return out('few');
  const prev = areaMonth(doc, tiles, month === 1 ? 12 : month - 1);
  if (!(prev.exp > cur.exp / TIMING.onsetRatio)) return out('onset');
  if (day < TIMING.minDay) return out('early');
  const k = errorDayIndex(errorDays, day);
  const e = k < 0 ? null : cur.e?.[k];
  if (e === null || e === undefined) return out('few');
  if (e > TIMING.maxError) return out('irregular');
  return out(null);
};

/** The area's timing error from the exp-weighted tile error and the area's own median monthly total. */
export const areaError = (e, areaMedian) => Math.sqrt(e * e + TIMING.areaNoise / areaMedian);

/**
 * Lower and upper edge of the timing band around an expected value: expected × (1 ∓ k × e_area), floored at 0,
 * k from the latest error day used (`TIMING.bandK`; 2 for a day that is not listed).
 * @returns {{lo: number, hi: number}}
 */
export const timingBand = (expected, e, areaMedian, errorDay = 20) => {
  const w = (TIMING.bandK[errorDay] ?? 2) * areaError(e, areaMedian);
  return { lo: Math.max(0, expected * (1 - w)), hi: expected * (1 + w) };
};

/**
 * Season shift rule for the outlook (empirical, not a published definition): a tile-month is an onset when its
 * exp is at least twice the previous month's, a retreat when it is at most half of it, and neither when both
 * values are under 10% of the tile's peak exp (a month nobody burns in). Giglio et al. 2006 define the season as
 * the months at or above 10% of the annual mean; on VIIRS that test flagged only 4% of month pairs and missed
 * Punjab's May and October, so it is not used.
 */
export const SEASON_SHIFT = Object.freeze({ onsetRatio: 2, retreatRatio: 0.5, floorShare: 0.1 });

/**
 * @param {{tiles?: object}|null} doc parsed daily-share.json
 * @param {string} tile tile id the area lies in
 * @param {number} month calendar month 1..12 of the target
 * @returns {'onset'|'retreat'|null} null also when the tile has no table at all
 */
export const seasonShift = (doc, tile, month) => {
  const rows = doc?.tiles?.[tile];
  if (!rows) return null;
  // A month without a table has fewer than min_years years with fires, so its median is 0 (as the validation run read it).
  const exp = (m) => rows[m - 1]?.exp ?? 0;
  const now = exp(month);
  const prev = exp(month === 1 ? 12 : month - 1);
  if (!Number.isFinite(now) || !Number.isFinite(prev)) return null;
  const peak = Math.max(0, ...rows.map((r) => r?.exp ?? 0));
  if (!(peak > 0) || (now < SEASON_SHIFT.floorShare * peak && prev < SEASON_SHIFT.floorShare * peak)) return null;
  if (now >= SEASON_SHIFT.onsetRatio * prev) return 'onset';
  if (now <= SEASON_SHIFT.retreatRatio * prev) return 'retreat';
  return null;
};
