/**
 * Within-month share of an area from the per-tile tables of daily-share.json (gate V12 claim B).
 * Not wired into the app: V12 requires the worldwide error to be measured by tile first.
 */

export const TILE_SHARE = Object.freeze({ minExpected: 300, minDay: 10 });

const DEFAULT_DAYS = [10, 15, 20];

/**
 * @param {{tiles: Object<string, (null|{s: number[], e: (number|null)[]})[]>, error_days?: number[]}} table the parsed daily-share.json
 * @param {{tiles: {tile: string, weight: number}[], month: number, day: number, unusable?: Iterable<string>}} o
 *   weight = the area's baseline fire-cell-days of that calendar month in the tile (month 1..12);
 *   unusable = tile ids, or "tile:month", flagged by the worldwide measurement.
 * @returns {{share: number|null, errorBand: number|null, usable: boolean, reason?: string}}
 *   share = weighted mean cumulative share by end of `day`; errorBand = weighted mean median |error|
 *   of the largest error day <= `day` (a day between two error days takes the earlier, larger error).
 *   Usable from day 10 when the area expects 300+ fire-cell-days and every tile with weight has
 *   a table and an error and is not flagged; otherwise {share: null, errorBand: null, usable: false, reason}.
 */
export const areaShare = (table, { tiles, month, day, unusable = [] }) => {
  const no = (reason) => ({ share: null, errorBand: null, usable: false, reason });
  const flagged = new Set(unusable);
  const weighted = tiles.filter((t) => t.weight > 0);
  const expected = weighted.reduce((a, t) => a + t.weight, 0);
  if (!Number.isInteger(day) || day < 1 || day > 31 || !Number.isInteger(month) || month < 1 || month > 12) throw new RangeError('areaShare: month 1..12 and day 1..31');
  if (expected < TILE_SHARE.minExpected) return no('low-expected');
  if (day < TILE_SHARE.minDay) return no('early-day');
  const days = table.error_days ?? DEFAULT_DAYS;
  const k = days.reduce((best, d, i) => (d <= day ? i : best), -1);
  if (k < 0) return no('early-day');
  let share = 0;
  let band = 0;
  for (const { tile, weight } of weighted) {
    if (flagged.has(tile) || flagged.has(`${tile}:${month}`)) return no('tile-unusable');
    const row = table.tiles?.[tile]?.[month - 1];
    if (!row || row.e[k] === null || row.e[k] === undefined) return no('no-table');
    share += weight * row.s[day - 1];
    band += weight * row.e[k];
  }
  return { share: share / expected, errorBand: band / expected, usable: true };
};
