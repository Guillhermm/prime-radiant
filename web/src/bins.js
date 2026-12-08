// Density classes from docs/ux.md section 5.1 (gate V11). Fixed edges, not per-AOI quantiles.
export const BINS = [
  { id: 0, label: '0' },
  { id: 1, label: 'Under 0.03' },
  { id: 2, label: '0.03–0.13' },
  { id: 3, label: '0.13–0.5' },
  { id: 4, label: '0.5–2' },
  { id: 5, label: '2–8' },
  { id: 6, label: '8+' },
];

// Lower edge of classes 2 to 6, in fire-cell-days per 1,000 km2 (log base 4): the earlier per
// 1,000 grid cells edges divided by 128, about the 123.9 km2 of an equatorial 0.1 deg cell.
export const EDGES = [1 / 32, 1 / 8, 1 / 2, 2, 8];

export const NODATA = 'nodata';

/** Fire-cell-days per 1,000 km2 of the area; null when there is no count or no area. */
export const density = (count, km2) => (count === null || !(km2 > 0) ? null : (count * 1000) / km2);

/**
 * Class of a monthly count over an area of `km2`: NODATA for null, 0 only for a raw count of 0,
 * then 1 to 6. A positive density below the first edge still lands in class 1.
 */
export const binClass = (count, km2) => {
  if (count === null || count === undefined) return NODATA;
  if (count === 0) return 0;
  const d = density(count, km2);
  if (d === null) throw new RangeError(`cannot bin a positive count without an area (km2=${km2})`);
  return 1 + EDGES.filter((edge) => d >= edge).length;
};
