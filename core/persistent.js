import { addMonths, monthIndex } from './months.js';

/** Gate V10 rule P. The thresholds are the project's own choice (docs/gates/V10.md), not a published value. */
export const PERSISTENT = Object.freeze({ windowMonths: 12, minAcqDays: 20, minShare: 0.25, minMonths: 10 });
export const PERSISTENT_RULE = 'min-sensor-share>=0.25 in >=10 of 12 months, all 4 seasons';

const SATELLITE = { viirs: 'SNPP', noaa20: 'NOAA20' };
const SENSORS = ['viirs', 'noaa20'];
const isCount = (n) => Number.isFinite(n) && n >= 0;

/** Dec-Feb 0, Mar-May 1, Jun-Aug 2, Sep-Nov 3. */
export const seasonOf = (ym) => Math.floor((Number(ym.slice(5, 7)) % 12) / 3);

/** The last 12 months of a build: {from, to, months} with `to` = the manifest's last_month. */
export const persistentWindow = (lastMonth) => {
  const from = addMonths(lastMonth, 1 - PERSISTENT.windowMonths);
  return { from, to: lastMonth, months: Array.from({ length: PERSISTENT.windowMonths }, (_, i) => addMonths(from, i)) };
};

/** Acquisition days of a sensor in a month; 0 when the manifest has none (outside its archive span). */
export const acquisitionDays = (manifest, sensor, ym) => manifest?.acquisition_days?.[SATELLITE[sensor]]?.[ym] ?? 0;

/**
 * The one series the app sums for the area total, month by month: S-NPP where it has at least
 * 20 acquisition days, else NOAA-20 where it does, else null (no month to count).
 * @returns {('viirs'|'noaa20'|null)[]} one entry per window month
 */
export const persistentSeries = (manifest, months) => months.map((ym) =>
  SENSORS.find((s) => acquisitionDays(manifest, s, ym) >= PERSISTENT.minAcqDays) ?? null);

/**
 * Rule P for one cell. `counts[sensor][i]` are the fire-cell-days in window month i (missing = 0),
 * `acq[sensor][i]` the acquisition days. A month counts when every sensor with at least 20
 * acquisition days has a share (counts / acquisition days) of at least 0.25, so the minimum over
 * sensors is tested. A cell is flagged with at least 10 counting months that cover all four seasons.
 * @param {{months: string[], counts: Record<string, number[]>, acq: Record<string, number[]>}} o
 * @returns {{flagged: boolean, counting: number, seasons: number}}
 */
export function persistentCell({ months, counts, acq }) {
  const seasons = new Set();
  let counting = 0;
  months.forEach((ym, i) => {
    const shares = SENSORS.filter((s) => (acq[s]?.[i] ?? 0) >= PERSISTENT.minAcqDays)
      .map((s) => (counts[s]?.[i] ?? 0) / acq[s][i]);
    if (!shares.length || Math.min(...shares) < PERSISTENT.minShare) return;
    counting++;
    seasons.add(seasonOf(ym));
  });
  return { flagged: counting >= PERSISTENT.minMonths && seasons.size === 4, counting, seasons: seasons.size };
}

/**
 * Sum of persistent.json cells whose center lies in a bbox [west, south, east, north]:
 * `cells` flagged and their `fcd`, in the document's series (same one the app sums for the area total).
 */
export const persistentInBbox = (doc, [w, s, e, n]) => {
  let cells = 0;
  let fcd = 0;
  for (const [x, y, v] of doc.cells) {
    const lon = x * 0.1 - 180 + 0.05;
    const lat = y * 0.1 - 90 + 0.05;
    if (lon >= w && lon <= e && lat >= s && lat <= n) {
      cells++;
      fcd += v;
    }
  }
  return { cells, fcd };
};

/**
 * Share of an area's fire-cell-days over the window that sit in flagged cells: flagged / total.
 * `total` is the area's sum of the document's series (`series`) over `from`..`to`, flagged cells included.
 * null when it cannot be told: either is null (not recorded) or the area had no detections (0 / 0 is not 0%).
 */
export function persistentShare(flagged, total) {
  if (flagged === null || total === null || flagged === undefined || total === undefined) return null;
  if (!isCount(flagged) || !isCount(total) || flagged > total) {
    throw new RangeError(`persistentShare: need 0 <= flagged <= total, got ${flagged}, ${total}`);
  }
  return total === 0 ? null : flagged / total;
}

/** True when the area holds at least one flagged cell (V10: shown then). */
export const persistentWarns = (cells) => cells >= 1;

/** Months of the window as index offsets from month0, for reading tiles. */
export const windowOffsets = (months, month0) => months.map((ym) => monthIndex(ym) - monthIndex(month0));
