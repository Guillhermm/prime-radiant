/**
 * excluded.json (gate V12 claim C): what the excluded 0.1 deg cells (the 3x3 blocks around the cells of
 * persistent.json) add to the 1 deg tiles, so a 1 deg read can take them off. Per 1 deg cell that holds
 * block cells: `[cx, cy, n, {sensor: [[month, fire-cell-days]]}]` with n the block cells in it and the
 * month an index from `month0`; `world` is the same summed over the whole world, per sensor and month,
 * for the global fallback level.
 */
import { parseTileId } from '../core/grid.js';
import { monthIndex } from '../core/months.js';
import { persistentExclusion } from '../core/persistent.js';

const SENSORS = ['modis', 'viirs', 'noaa20'];
export const excludedInfo = () => ({ file: 'excluded.json' });

/**
 * @param {object} manifest the build's manifest (month0, last_month, dataVersion)
 * @param {{cells: number[][]}} persistent the build's persistent.json
 * @param {Iterable<[string, Object]>} tiles [tile id, counts shape {family: {tile: {cell: Map month -> n}}}]
 */
export const buildExcluded = (manifest, persistent, tiles) => {
  const span = monthIndex(manifest.last_month) - monthIndex(manifest.month0) + 1;
  const set = persistentExclusion(persistent);
  const byCell = new Map(); // cy * 360 + cx -> {cx, cy, n, sensors: {sensor: Map month -> v}}
  const entry = (x, y) => {
    const cx = Math.floor(x / 10);
    const cy = Math.floor(y / 10);
    const key = cy * 360 + cx;
    return byCell.get(key) ?? byCell.set(key, { cx, cy, n: 0, sensors: {} }).get(key);
  };
  for (const k of set) entry(k % 3600, Math.floor(k / 3600)).n++;
  const world = Object.fromEntries(SENSORS.map((s) => [s, Array(span).fill(0)]));
  for (const [id, counts] of tiles) {
    const { tx, ty } = parseTileId(id);
    for (const s of SENSORS) {
      for (const [cell, months] of Object.entries(counts[s]?.[id] ?? {})) {
        const x = tx * 100 + (cell % 100);
        const y = ty * 100 + Math.floor(cell / 100);
        if (!set.has(y * 3600 + x)) continue;
        const per = ((entry(x, y).sensors[s]) ??= new Map());
        for (const [m, n] of months) {
          if (m >= span) continue;
          per.set(m, (per.get(m) ?? 0) + n);
          world[s][m] += n;
        }
      }
    }
  }
  const cells = [...byCell.values()].sort((a, b) => a.cy - b.cy || a.cx - b.cx).map((c) => [c.cx, c.cy, c.n,
    Object.fromEntries(Object.entries(c.sensors).map(([s, m]) => [s, [...m].filter(([, v]) => v > 0).sort((a, b) => a[0] - b[0])]))]);
  return { schema: 1, dataVersion: manifest.dataVersion, unit: 'fire-cell-days', month0: manifest.month0, months: span, cells, world };
};
