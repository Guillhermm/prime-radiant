import { cellAreaKm2, cellCenter, parseTileId } from './grid.js';
import { monthIndex } from './months.js';
import { createDomain, createMask } from './domain.js';
import { coverageLookup, checkBbox } from './tiles.js';
import { cellKey } from './persistent.js';

/** Above this many fine (0.1 deg) cells in the AOI, seriesForAoi switches to the coarse level. */
export const MAX_FINE_CELLS = 20000;

const MICRO = 1e6;

const inLonOf = (w, e, lon) => (w <= e ? lon >= w && lon <= e : lon >= w || lon <= e);

// Count grid cells of step `step` (deg) whose centers lie in [lo, hi] (edges inclusive),
// on an axis whose grid starts at `origin`. Integer microdegrees avoid float noise.
function centerRange(lo, hi, origin, step) {
  const st = Math.round(step * MICRO);
  return [Math.ceil((Math.round((lo - origin) * MICRO) - st / 2) / st), Math.floor((Math.round((hi - origin) * MICRO) - st / 2) / st)];
}
const centersIn = (lo, hi, origin, step) => { const [a, b] = centerRange(lo, hi, origin, step); return Math.max(0, b - a + 1); };

/**
 * Number of cells of resolution `res` whose centers fall in the bbox (antimeridian-safe).
 * @param {[number, number, number, number]} bbox [west, south, east, north] degrees
 * @param {number} [res] 0.1 (default) or 1
 * @returns {number}
 */
export function cellCount(bbox, res = 0.1) {
  const [w, s, e, n] = bbox;
  const lons = w <= e ? centersIn(w, e, -180, res) : centersIn(w, 180, -180, res) + centersIn(-180, e, -180, res);
  return lons * centersIn(s, n, -90, res);
}

/**
 * Ground area in km2 of the cells seriesForAoi counts as the AOI's in-domain cells (`domain.inside`):
 * 0.1 deg cells whose centers fall in the bbox, or the mask's cells at `mask.res`, kept only where
 * the domain has them when one is given. Each cell weighs cellAreaKm2 (gate V11).
 * @param {[number, number, number, number]} bbox [west, south, east, north] degrees
 * @param {{domain?: {rows: object}, mask?: {res: number, rows: object}}} [opts]
 * @returns {number}
 */
export function areaKm2(bbox, { domain, mask } = {}) {
  checkBbox(bbox);
  const res = mask ? mask.res : 0.1;
  const [w, s, e, n] = bbox;
  const xr = w <= e ? [centerRange(w, e, -180, res)] : [centerRange(w, 180, -180, res), centerRange(-180, e, -180, res)];
  const [y0, y1] = centerRange(s, n, -90, res);
  const lookup = domain ? createDomain(domain) : null;
  const count = (j, a, b) => (b < a ? 0 : lookup ? lookup.count(a, b, j, j, res) : b - a + 1);
  let area = 0;
  if (mask) {
    const masked = createMask(mask);
    for (const [x0, x1] of xr) for (const [j, a, b] of masked.runs(x0, x1, y0, y1)) area += count(j, a, b) * cellAreaKm2(j, res);
  } else {
    for (let j = y0; j <= y1; j++) for (const [x0, x1] of xr) area += count(j, x0, x1) * cellAreaKm2(j, res);
  }
  return area;
}

/**
 * Sum the fire-cell-days of every cell whose center lies inside a bounding box (edges
 * inclusive) and return one raw Series per sensor (modis, viirs, noaa20), aligned to the manifest span.
 * Months outside a sensor's coverage are null (not operating); months inside it with no
 * rows are 0 (none detected). A bbox with west > east crosses the antimeridian.
 * Throws RangeError on a bad bbox (see checkBbox).
 *
 * Domain: with `opts.domain`, `domain` in the result is `{cells, inside, partial}`: the AOI
 * cells at the level used and how many are in the domain. When inside is 0 every value is
 * null (outside the domain, never 0); when 0 < inside < cells the sums cover the in-domain
 * part (tiles only hold in-domain records) and partial is true. The series then carry
 * flags `{month: null, flag}` with flag "outside-domain" or "partial-domain". Without a
 * domain, inside = cells and there is no flag.
 *
 * Mask: with `opts.mask` (a region mask, core/regions.js) the level is `mask.res` whatever `opts.res`
 * says, `tiles` is the flat map of that level, a cell counts only when its center is in the
 * bbox and in the mask, `domain.cells` is the mask's cell count inside the bbox and `inside` its
 * overlap with the domain. The bbox is normally `mask.bbox`.
 *
 * Level: with `opts.res` set, that level is used and `tiles` is one flat map of tile id
 * to tile. Without it, `tiles` may be `{fine, coarse}` (each a map of tile id to tile):
 * the coarse level is used when the AOI holds more than MAX_FINE_CELLS fine cells and
 * `coarse` is given, else fine. A flat map without `opts.res` is read as fine.
 *
 * Exclusion (gate V12 claim C): with `opts.exclude`, a Set of `cellKey`s (core/persistent.js
 * `persistentExclusion`), the 0.1 deg cells in it add nothing, in every month alike. Only the fine
 * level drops them from the tiles. A read at 1 deg subtracts `opts.removed` instead, the build's excluded.json
 * (per 1 deg cell and month, what the excluded 0.1 deg cells added to the tiles); without it the read is not
 * excluded and `excluded.applied` is false (its `cells` still counts the set in the AOI, so the caller can say so). The result's `excluded` is `{cells, applied, all}`: the AOI's cells in
 * the set (at 1 deg, the 0.1 deg block cells listed in the 1 deg cells whose centers are inside), whether it was
 * applied, and `all` when none is left (0.1 deg reads only), in which case every value is null (no cell to count is not 0).
 *
 * @param {[number, number, number, number]} bbox [west, south, east, north] degrees
 * @param {Record<string, object> | {fine?: Record<string, object>, coarse?: Record<string, object>}} tiles tile objects keyed by tile id
 * @param {object} manifest validated manifest
 * @param {{res?: number, domain?: {rows: object}, mask?: {res: number, rows: object}, domainRes?: number, exclude?: Set<number>, removed?: object}} [opts] force a tile resolution, 0.1 or 1; a decoded domain.json to apply; a region mask; the resolution the domain cells are counted at (default: the tile level); cells to leave out; the validated excluded.json for 1 deg reads
 * @returns {{modis: import('./index.js').Series, viirs: import('./index.js').Series, noaa20: import('./index.js').Series, res: number, domain: {cells: number, inside: number, partial: boolean}, excluded: {cells: number, applied: boolean, all: boolean}}} raw series (method {id:"raw", version:1}, comparable false), the resolution used, the domain count and the exclusion
 */
export function seriesForAoi(bbox, tiles, manifest, { res, domain, mask, domainRes, exclude, removed } = {}) {
  checkBbox(bbox);
  const leveled = tiles.fine !== undefined || tiles.coarse !== undefined;
  let use = mask ? mask.res : res;
  if (use === undefined) {
    use = leveled && tiles.coarse && cellCount(bbox, 0.1) > MAX_FINE_CELLS ? 1 : 0.1;
  }
  const set = leveled ? (use === 1 ? tiles.coarse : tiles.fine) ?? {} : tiles;
  const [w, s, e, n] = bbox;
  const m0 = monthIndex(manifest.month0);
  const span = monthIndex(manifest.last_month) - m0 + 1;
  const covered = coverageLookup(manifest);
  const masked = mask ? createMask(mask) : null;
  const xr = w <= e ? [centerRange(w, e, -180, use)] : [centerRange(w, 180, -180, use), centerRange(-180, e, -180, use)];
  // The domain is counted at domainRes (default: the tile level) so a box read at 1 deg keeps the 0.1 deg flag.
  const dres = mask ? use : domainRes ?? use;
  let cells = cellCount(bbox, dres);
  let inside = cells;
  if (masked) {
    const lookup = domain ? createDomain(domain) : null;
    const [y0, y1] = centerRange(s, n, -90, use);
    cells = 0;
    inside = 0;
    for (const [x0, x1] of xr) {
      for (const [j, a, b] of masked.runs(x0, x1, y0, y1)) {
        cells += b - a + 1;
        inside += lookup ? lookup.count(a, b, j, j, use) : b - a + 1;
      }
    }
  } else if (domain) {
    const lookup = createDomain(domain);
    const dxr = w <= e ? [centerRange(w, e, -180, dres)] : [centerRange(w, 180, -180, dres), centerRange(-180, e, -180, dres)];
    const ys = centerRange(s, n, -90, dres);
    inside = dxr.reduce((a, [x0, x1]) => a + lookup.count(x0, x1, ys[0], ys[1], dres), 0);
  }
  const flag = inside === 0 ? 'outside-domain' : inside < cells ? 'partial-domain' : null;
  const fineApplied = Boolean(exclude?.size) && use === 0.1;
  const coarseApplied = Boolean(removed) && Boolean(exclude?.size) && use === 1;
  const applied = fineApplied || coarseApplied;
  // Excluded cells of the AOI that the tiles could hold (in the mask and the domain), counted once.
  let dropped = 0;
  if (fineApplied && inside > 0) {
    const lookup = domain ? createDomain(domain) : null;
    const inMask = masked ? (x, y) => masked.has(x, y) : () => true;
    for (const k of exclude) {
      const x = k % 3600;
      const y = (k - x) / 3600;
      const lon = x * 0.1 - 180 + 0.05;
      const lat = y * 0.1 - 90 + 0.05;
      if (inLonOf(w, e, lon) && lat >= s && lat <= n && inMask(x, y) && (!lookup || lookup.count(x, x, y, y, use) === 1)) dropped++;
    }
  }
  if (exclude?.size && use === 1 && !removed && inside > 0) {
    // Not applied, but still counted: the caller has to say that these cells were not taken off.
    for (const k of exclude) {
      const cx = Math.floor((k % 3600) / 10);
      const cy = Math.floor(Math.floor(k / 3600) / 10);
      if (inLonOf(w, e, cx - 180 + 0.5) && cy - 90 + 0.5 >= s && cy - 90 + 0.5 <= n && (!masked || masked.has(cx, cy))) dropped++;
    }
  }
  const allExcluded = fineApplied && inside > 0 && dropped >= inside;
  const SENSORS = ['modis', 'viirs', 'noaa20'];
  const values = Object.fromEntries(SENSORS.map((sensor) =>
    [sensor, Array.from({ length: span }, (_, i) => (inside > 0 && !allExcluded && covered(sensor, i) ? 0 : null))]));
  const inLon = (lon) => inLonOf(w, e, lon);
  const per = use === 1 ? 10 : 100;
  for (const [id, t] of inside > 0 && !allExcluded ? Object.entries(set) : []) {
    // Skip tiles wholly outside the bbox, then test each cell center once (not once per row).
    const sw = cellCenter(id, 0, use);
    const ne = cellCenter(id, per * per - 1, use);
    if (ne.lat < s || sw.lat > n || (w <= e ? ne.lon < w || sw.lon > e : ne.lon < w && sw.lon > e)) continue;
    const inc = new Uint8Array(per * per);
    const { tx, ty } = masked || fineApplied ? parseTileId(id) : {};
    for (let c = 0; c < per * per; c++) {
      const { lon, lat } = cellCenter(id, c, use);
      const x = masked || fineApplied ? tx * per + (c % per) : 0;
      const y = masked || fineApplied ? ty * per + Math.floor(c / per) : 0;
      inc[c] = inLon(lon) && lat >= s && lat <= n && (!masked || masked.has(x, y)) && !(fineApplied && exclude.has(cellKey(x, y))) ? 1 : 0;
    }
    for (let i = 0; i < t.cell.length; i++) {
      const month = t.month[i];
      if (!inc[t.cell[i]] || month >= span) continue;
      for (const sensor of SENSORS) {
        const v = t[sensor][i];
        if (v !== null) values[sensor][month] += v;
      }
    }
  }
  if (coarseApplied && inside > 0) {
    // What the excluded 0.1 deg cells added to the 1 deg tiles, taken off the 1 deg cells whose centers are in the AOI.
    for (const [cx, cy, count, per1] of removed.cells) {
      const lon = cx - 180 + 0.5;
      const lat = cy - 90 + 0.5;
      if (!(inLon(lon) && lat >= s && lat <= n && (!masked || masked.has(cx, cy)))) continue;
      dropped += count;
      for (const sensor of SENSORS) {
        for (const [m, v] of per1[sensor] ?? []) if (m < span && values[sensor][m] !== null) values[sensor][m] = Math.max(0, values[sensor][m] - v);
      }
    }
  }
  const out = {};
  for (const sensor of SENSORS) {
    out[sensor] = {
      id: sensor, unit: 'fire-cell-days', start: manifest.month0, values: values[sensor],
      method: { id: 'raw', version: 1 }, comparable: false, ...(flag ? { flags: [{ month: null, flag }] } : {}),
    };
  }
  return { ...out, res: use, domain: { cells, inside, partial: inside > 0 && inside < cells }, excluded: { cells: dropped, applied, all: allExcluded } };
}

const wrapLon = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
export const WORLD = [-180, -90, 180, 90];

// Whole 10 deg tiles [a, b] (columns on the unwrapped axis) that cover the AOI, plus rows [r0, r1].
function tileSpan(bbox) {
  const [w, s, e, n] = bbox;
  const eu = w <= e ? e : e + 360;
  const a = Math.floor((w + 180) / 10);
  const b = Math.max(a, Math.ceil((eu + 180) / 10) - 1);
  const r0 = Math.min(17, Math.max(0, Math.floor((s + 90) / 10)));
  const r1 = Math.min(17, Math.max(r0, Math.ceil((n + 90) / 10) - 1));
  return { a, b, r0, r1 };
}

function spanBbox({ a, b, r0, r1 }, grow) {
  if ((b - a + 1 + 2 * grow) * 10 >= 360) return [-180, Math.max(0, r0 - grow) * 10 - 90, 180, Math.min(18, r1 + 1 + grow) * 10 - 90];
  const east = wrapLon((b + 1 + grow) * 10 - 180);
  return [wrapLon((a - grow) * 10 - 180), Math.max(0, r0 - grow) * 10 - 90, east === -180 ? 180 : east, Math.min(18, r1 + 1 + grow) * 10 - 90];
}

/**
 * Fallback levels for a sparse AOI (docs/method.md 4.3), narrowest first: the AOI itself, the
 * union of the 10 deg tiles it touches, that union plus the surrounding ring of tiles, and
 * the whole world. Latitudes are clamped to [-90, 90]; a box that reaches around the globe
 * becomes [-180, ., 180, .]; a box across the antimeridian keeps west > east. `manifest` is
 * accepted for a future domain bbox and is not read yet.
 * @param {[number, number, number, number]} bbox [west, south, east, north] degrees
 * @param {object} [manifest] validated manifest
 * @returns {{level: import('./index.js').FallbackLevel, bbox: [number, number, number, number]}[]}
 */
export function fallbackLevels(bbox, manifest) { // eslint-disable-line no-unused-vars
  checkBbox(bbox);
  const span = tileSpan(bbox);
  return [
    { level: 'aoi', bbox: [...bbox] },
    { level: 'tiles', bbox: spanBbox(span, 0) },
    { level: 'ring', bbox: spanBbox(span, 1) },
    { level: 'global', bbox: [...WORLD] },
  ];
}

// The precomputed world level less everything the excluded cells added to it (excluded.json `world`).
const withoutWorld = (global, world) => Object.fromEntries(['modis', 'viirs', 'noaa20'].map((sensor) =>
  [sensor, { ...global[sensor], values: global[sensor].values.map((v, i) => (v === null ? null : Math.max(0, v - (world[sensor][i] ?? 0)))) }]));

/**
 * Raw series for every fallback level, ready for harmonize. `tiles` must already hold the
 * tiles of the widest level wanted (the caller loads them); each level reuses seriesForAoi. The `tiles` and
 * `ring` levels read the coarse (1 deg) tiles when `tiles.coarse` is given and `opts.res` is not forced;
 * their domain flag is still counted at 0.1 deg, so values and flags equal the 0.1 deg read.
 * @param {[number, number, number, number]} bbox the AOI
 * @param {Record<string, object> | {fine?: object, coarse?: object}} tiles as for seriesForAoi
 * @param {object} manifest validated manifest
 * @param {{res?: number, domain?: {rows: object}, mask?: {res: number, rows: object}, global?: {modis: object, viirs: object, noaa20: object}|null}} [opts] passed to
 *   seriesForAoi (with `exclude` and `removed`, the global level has the world's excluded counts taken off); `global` is the whole-world level precomputed by the build (global.json), so `tiles` then only
 *   needs the ring around the AOI; `mask` (a region mask) applies to the `aoi` level only, the fallbacks keep their bboxes
 * @returns {{level: import('./index.js').FallbackLevel, modis: import('./index.js').Series, viirs: import('./index.js').Series, noaa20: import('./index.js').Series}[]}
 */
export function seriesForLevels(bbox, tiles, manifest, { global = null, ...opts } = {}) {
  const { mask, ...unmasked } = opts;
  return fallbackLevels(bbox, manifest).map(({ level, bbox: b }) => {
    if (level === 'global' && global) return { level, ...(opts.removed && opts.exclude?.size ? withoutWorld(global, opts.removed.world) : { modis: global.modis, viirs: global.viirs, noaa20: global.noaa20 }) };
    // The 10 deg boxes sit on the 1 deg grid: read the coarse tiles, keep the domain counted at 0.1 deg.
    const boxed = level === 'tiles' || level === 'ring';
    const lvl = level === 'aoi' ? opts : boxed && unmasked.res === undefined && tiles.coarse ? { ...unmasked, res: 1, domainRes: 0.1 } : unmasked;
    const { modis, viirs, noaa20 } = seriesForAoi(b, tiles, manifest, lvl);
    return { level, modis, viirs, noaa20 };
  });
}
