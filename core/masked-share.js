/** Gate V9 rule W: warn at 5% or more, with at least 10 fire-cell-days removed. */
export const MASKED_SHARE_WARN = 0.05;
export const MASKED_MIN_COUNT = 10;

const isCount = (n) => Number.isFinite(n) && n >= 0;

/**
 * Share of an area's S-NPP type-0 fire-cell-days that the archive static-source mask removed:
 * masked / (masked + kept). `masked` is the sum of masked.json over the area, `kept` the area's
 * S-NPP monthly counts over masked.json's window.
 * `null` when it cannot be told: masked or kept is null (not recorded) or nothing was detected at
 * all (0 + 0 has no share; it is not 0%).
 * @param {number|null} masked fire-cell-days dropped by the mask
 * @param {number|null} kept fire-cell-days left in the area
 * @returns {number|null} 0..1
 */
export function maskedShare(masked, kept) {
  if (masked === null || kept === null || masked === undefined || kept === undefined) return null;
  if (!isCount(masked) || !isCount(kept)) throw new RangeError(`maskedShare: counts must be non-negative numbers, got ${masked}, ${kept}`);
  const total = masked + kept;
  return total === 0 ? null : masked / total;
}

/** True when the share reaches MASKED_SHARE_WARN and at least MASKED_MIN_COUNT were removed; false when unknown. */
export const maskedShareWarns = (masked, kept) => {
  const share = maskedShare(masked, kept);
  return share !== null && share >= MASKED_SHARE_WARN && masked >= MASKED_MIN_COUNT;
};

/**
 * Sum of masked.json over a bbox [west, south, east, north]: fine cells whose center is inside, or
 * coarse cells when `coarse` (areas above the fine cap; coarse tiles are summed from fine rows, so the units agree).
 */
export const maskedInBbox = (masked, [w, s, e, n], { coarse = false } = {}) => {
  const lv = coarse ? masked.coarse : masked.fine;
  const half = lv.res / 2;
  let sum = 0;
  for (const [x, y, v] of lv.cells) {
    const lon = x * lv.res - 180 + half;
    const lat = y * lv.res - 90 + half;
    if (lon >= w && lon <= e && lat >= s && lat <= n) sum += v;
  }
  return sum;
};
