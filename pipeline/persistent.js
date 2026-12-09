/**
 * persistent.json (gate V10 rule P): 0.1 deg cells that showed heat on a large share of days over
 * the last 12 months of the build. Per cell, its fire-cell-days over the window in one series: S-NPP
 * in the months it has 20+ acquisition days, NOAA-20 in the others (`series`), so the app can sum the
 * same series over an area for the denominator.
 */
import { parseTileId } from '../core/grid.js';
import { PERSISTENT_RULE, acquisitionDays, persistentCell, persistentSeries, persistentWindow, windowOffsets } from '../core/persistent.js';
import { validatePersistent } from '../core/schema.js';

export const SITE = 'https://primeradiant.zenus.systems';

const SENSORS = ['viirs', 'noaa20'];
export const persistentInfo = (manifest) => {
  const { from, to } = persistentWindow(manifest.last_month);
  return { file: 'persistent.json', from, to, rule: PERSISTENT_RULE };
};

/**
 * @param {object} manifest the build's manifest (last_month, month0, acquisition_days)
 * @param {Iterable<[string, Object]>} tiles [tile id, counts shape {family: {tile: {cell: Map month -> n}}}]
 * @param {{prev?: object|null}} [opts] the previously published persistent.json (gate V12 claim C, sticky set):
 *   its cells stay in the list whether or not the rule still holds, with this window's fire-cell-days
 *   (0 when the cell had none). Each cell carries `since`, the last month of the window of the build that first
 *   flagged it (`prev.since` kept; a cell of a file without `since` gets that file's `to`); `carried` counts the
 *   cells kept only because they were flagged before.
 */
export const buildPersistent = (manifest, tiles, { prev = null } = {}) => {
  const win = persistentWindow(manifest.last_month);
  const offsets = windowOffsets(win.months, manifest.month0);
  const series = persistentSeries(manifest, win.months);
  const acq = Object.fromEntries(SENSORS.map((s) => [s, win.months.map((ym) => acquisitionDays(manifest, s, ym))]));
  const before = new Map((prev?.cells ?? []).map((c) => [c[1] * 3600 + c[0], c[3] ?? prev.to]));
  const cells = [];
  const seen = new Set();
  let carried = 0;
  const fcdOf = (c) => series.reduce((a, s, i) => a + (s ? c[s][i] : 0), 0);
  for (const [id, counts] of tiles) {
    const { tx, ty } = parseTileId(id);
    const byCell = new Map(); // cell -> {viirs: number[12], noaa20: number[12]}
    for (const s of SENSORS) {
      for (const [cell, months] of Object.entries(counts[s]?.[id] ?? {})) {
        for (const [m, n] of months) {
          const i = offsets.indexOf(m);
          if (i < 0) continue;
          const c = byCell.get(cell) ?? byCell.set(cell, { viirs: Array(12).fill(0), noaa20: Array(12).fill(0) }).get(cell);
          c[s][i] += n;
        }
      }
    }
    for (const [cell, c] of byCell) {
      const x = tx * 100 + (cell % 100);
      const y = ty * 100 + Math.floor(cell / 100);
      const key = y * 3600 + x;
      const now = persistentCell({ months: win.months, counts: c, acq }).flagged;
      if (!now && !before.has(key)) continue;
      if (!now) carried++;
      seen.add(key);
      cells.push([x, y, fcdOf(c), before.get(key) ?? win.to]);
    }
  }
  // Flagged before and silent in the whole window: no tile row, so 0 fire-cell-days.
  for (const [key, since] of before) {
    if (seen.has(key)) continue;
    carried++;
    cells.push([key % 3600, Math.floor(key / 3600), 0, since]);
  }
  cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  return { schema: 1, dataVersion: manifest.dataVersion, unit: 'fire-cell-days', from: win.from, to: win.to, rule: PERSISTENT_RULE, series, carried, cells };
};

/**
 * The previous published set, from the live site: its root manifest, then the persistent.json that
 * manifest points to. Null when the live manifest lists none (a build before rule P). Anything else that
 * goes wrong throws: a set that silently shrinks would un-exclude cells and move past anomalies.
 * @param {{site?: string, fetchFn?: typeof fetch}} [o]
 * @returns {Promise<object|null>}
 */
export async function fetchPersistentPrev({ site = SITE, fetchFn = fetch } = {}) {
  const get = async (url) => {
    let res;
    try { res = await fetchFn(url); } catch (e) { throw new Error(`previous persistent set: cannot reach ${url} (${e.message}); pass --persistent-prev <file> or none`); }
    if (!res.ok) throw new Error(`previous persistent set: ${url} answered ${res.status}; pass --persistent-prev <file> or none`);
    return res.json();
  };
  const manifest = await get(`${site}/data/manifest.json`);
  if (!manifest.persistent) return null;
  return checkPrev(await get(new URL(`${manifest.base_url}${manifest.persistent.file}`, `${site}/`).href), 'live site');
}

/** Throws when `doc` is not a valid persistent.json: a broken previous set must stop the build. */
export function checkPrev(doc, where) {
  const errors = validatePersistent(doc);
  if (errors.length) throw new Error(`previous persistent set (${where}) is invalid: ${errors[0].message}`);
  return doc;
}
