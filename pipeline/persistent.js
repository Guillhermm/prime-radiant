/**
 * persistent.json (gate V10 rule P): 0.1 deg cells that showed heat on a large share of days over
 * the last 12 months of the build. Per cell, its fire-cell-days over the window in one series: S-NPP
 * in the months it has 20+ acquisition days, NOAA-20 in the others (`series`), so the app can sum the
 * same series over an area for the denominator.
 */
import { parseTileId } from '../core/grid.js';
import { PERSISTENT_RULE, acquisitionDays, persistentCell, persistentSeries, persistentWindow, windowOffsets } from '../core/persistent.js';

const SENSORS = ['viirs', 'noaa20'];
export const persistentInfo = (manifest) => {
  const { from, to } = persistentWindow(manifest.last_month);
  return { file: 'persistent.json', from, to, rule: PERSISTENT_RULE };
};

/**
 * @param {object} manifest the build's manifest (last_month, month0, acquisition_days)
 * @param {Iterable<[string, Object]>} tiles [tile id, counts shape {family: {tile: {cell: Map month -> n}}}]
 */
export const buildPersistent = (manifest, tiles) => {
  const win = persistentWindow(manifest.last_month);
  const offsets = windowOffsets(win.months, manifest.month0);
  const series = persistentSeries(manifest, win.months);
  const acq = Object.fromEntries(SENSORS.map((s) => [s, win.months.map((ym) => acquisitionDays(manifest, s, ym))]));
  const cells = [];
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
      if (!persistentCell({ months: win.months, counts: c, acq }).flagged) continue;
      const fcd = series.reduce((a, s, i) => a + (s ? c[s][i] : 0), 0);
      cells.push([tx * 100 + (cell % 100), ty * 100 + Math.floor(cell / 100), fcd]);
    }
  }
  cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  return { schema: 1, dataVersion: manifest.dataVersion, unit: 'fire-cell-days', from: win.from, to: win.to, rule: PERSISTENT_RULE, series, cells };
};
