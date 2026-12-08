/**
 * masked.json: how many S-NPP type-0 fire-cell-days the archive static-source mask removed per cell
 * (gate V9 rule W). Unit and window match the tiles: a fire-cell-day is one (0.1 deg cell, UTC day)
 * and counts as removed only when no unmasked record kept it in the tiles. The 1 deg level is the
 * sum of the 0.1 deg cells, as the coarse tiles are.
 */
import { locate, tileId } from '../core/grid.js';
import { familyOf } from './bin.js';

export const MASKED_WINDOW = { from: '2012-01', to: '2025-12' };
const COLS = 3600;
const DAYS = 366;

const doyOf = (utcDay) => {
  const y = +utcDay.slice(0, 4);
  return (Date.UTC(y, +utcDay.slice(5, 7) - 1, +utcDay.slice(8, 10)) - Date.UTC(y, 0, 1)) / 864e5;
};
const dayOfKey = (year, doy) => new Date(Date.UTC(+year, 0, 1 + doy)).toISOString().slice(0, 10);

/**
 * @param {ReturnType<typeof import('./dedupe.js').createDedupe>} dedupe the build's dedupe (read at closeYear)
 */
export const createMaskedTally = (dedupe) => {
  const pending = new Map(); // year -> Set of (gy * COLS + gx) * DAYS + doy
  const removed = new Map(); // gy * COLS + gx -> fire-cell-days
  const inWindow = (utcDay) => utcDay.slice(0, 7) >= MASKED_WINDOW.from && utcDay.slice(0, 7) <= MASKED_WINDOW.to;
  return {
    /** A type-0 record the mask dropped. Only S-NPP inside the window counts. */
    add(rec) {
      if (familyOf(rec) !== 'viirs' || !inWindow(rec.utcDay)) return;
      let loc;
      try { loc = locate(rec.lon, rec.lat); } catch { return; }
      const gx = loc.tx * 100 + loc.col;
      const gy = loc.ty * 100 + loc.row;
      const year = rec.utcDay.slice(0, 4);
      let set = pending.get(year);
      if (!set) pending.set(year, (set = new Set()));
      set.add((gy * COLS + gx) * DAYS + doyOf(rec.utcDay));
    },
    /** Call once every file of the year is binned and before dedupe.dropYear. */
    closeYear(year) {
      const set = pending.get(String(year));
      if (!set) return;
      for (const key of set) {
        const doy = key % DAYS;
        const cellKey = (key - doy) / DAYS;
        const gx = cellKey % COLS;
        const gy = (cellKey - gx) / COLS;
        const tile = tileId(Math.floor(gx / 100), Math.floor(gy / 100));
        const cell = (gy % 100) * 100 + (gx % 100);
        if (dedupe.has('viirs', tile, cell, dayOfKey(year, doy))) continue;
        removed.set(cellKey, (removed.get(cellKey) ?? 0) + 1);
      }
      pending.delete(String(year));
    },
    /** @returns {object} the masked.json document, cells sorted */
    result(dataVersion) {
      const coarse = new Map();
      const fine = [...removed].sort((a, b) => a[0] - b[0]).map(([k, n]) => {
        const gx = k % COLS;
        const gy = (k - gx) / COLS;
        const ck = Math.floor(gy / 10) * 360 + Math.floor(gx / 10);
        coarse.set(ck, (coarse.get(ck) ?? 0) + n);
        return [gx, gy, n];
      });
      const coarseCells = [...coarse].sort((a, b) => a[0] - b[0]).map(([k, n]) => [k % 360, Math.floor(k / 360), n]);
      return {
        schema: 1, dataVersion, sensor: 'viirs', unit: 'fire-cell-days', from: MASKED_WINDOW.from, to: MASKED_WINDOW.to,
        fine: { res: 0.1, cells: fine }, coarse: { res: 1, cells: coarseCells },
      };
    },
    total: () => [...removed.values()].reduce((a, n) => a + n, 0),
  };
};
