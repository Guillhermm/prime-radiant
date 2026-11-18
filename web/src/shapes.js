import { createClipper } from '../../core/domain.js';
import { formatCount } from './format.js';

// A drawn area that is not a box: {kind: 'circle', lon, lat, km} or {kind: 'poly', ring}, ring an
// open list of [lon, lat] (first vertex not repeated). A 0.1 deg cell belongs to the shape when its
// center is inside it, the rule the state masks use (core/regions.js, gate V6).

export const EARTH_KM = 6371.0088;
export const POLY_MIN = 3;
export const POLY_MAX = 100;
export const RADIUS_MIN = 1;
export const RADIUS_MAX = 1000;

const NCOL = 3600;
const NROW = 1800;
const RAD = Math.PI / 180;

const round2 = (x) => Math.round(x * 100) / 100 || 0;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Great-circle distance in km between two [lon, lat] points (haversine). */
export const haversineKm = ([lon1, lat1], [lon2, lat2]) => {
  const a = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
};

/**
 * The shape as it travels in the link: coordinates at 2 decimals (about 1.1 km), clamped to the
 * world, the radius in whole km. Consecutive repeated vertices and a repeated first vertex go.
 */
export const roundShape = (shape) => {
  if (shape.kind === 'circle') return { kind: 'circle', lon: round2(clamp(shape.lon, -180, 180)), lat: round2(clamp(shape.lat, -90, 90)), km: Math.round(shape.km) };
  const ring = [];
  for (const [lon, lat] of shape.ring) {
    const p = [round2(clamp(lon, -180, 180)), round2(clamp(lat, -90, 90))];
    const last = ring.at(-1);
    if (!last || last[0] !== p[0] || last[1] !== p[1]) ring.push(p);
  }
  while (ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]) ring.pop();
  return { kind: 'poly', ring };
};

const orient = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
const onSeg = (a, b, p) => Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);

/** True when segments ab and cd share any point, touching included. */
export const segmentsMeet = (a, b, c, d) => {
  const [o1, o2, o3, o4] = [orient(a, b, c), orient(a, b, d), orient(c, d, a), orient(c, d, b)];
  if (o1 !== o2 && o3 !== o4) return true;
  return (o1 === 0 && onSeg(a, b, c)) || (o2 === 0 && onSeg(a, b, d)) || (o3 === 0 && onSeg(c, d, a)) || (o4 === 0 && onSeg(c, d, b));
};

// Two edges that share their joint vertex cross only when they fold back over each other.
const foldsBack = (a, joint, c) => orient(a, joint, c) === 0 && (onSeg(a, joint, c) || onSeg(joint, c, a));

/** Whether the open path pts (no closing edge) crosses or touches itself anywhere but at its joints. */
export const pathCrosses = (pts) => {
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let k = i + 1; k + 1 < pts.length; k++) {
      if (k === i + 1 ? foldsBack(pts[i], pts[k], pts[k + 1]) : segmentsMeet(pts[i], pts[i + 1], pts[k], pts[k + 1])) return true;
    }
  }
  return false;
};

/** Whether adding p to the open path would make it cross itself. */
export const wouldCross = (pts, p) => {
  const n = pts.length;
  if (n < 2) return false;
  if (foldsBack(pts[n - 2], pts[n - 1], p)) return true;
  for (let k = 0; k + 2 < n; k++) if (segmentsMeet(pts[k], pts[k + 1], pts[n - 1], p)) return true;
  return false;
};

/** Whether the closed ring crosses or touches itself (bow tie: true; a convex ring: false). */
export const selfIntersects = (ring) => {
  const n = ring.length;
  if (n < 3) return false;
  const e = (i) => [ring[i % n], ring[(i + 1) % n]];
  for (let i = 0; i < n; i++) {
    for (let k = i + 1; k < n; k++) {
      const adjacent = k === i + 1 || (i === 0 && k === n - 1);
      if (adjacent) {
        const [a, j, c] = k === i + 1 ? [ring[i], ring[k], ring[(k + 1) % n]] : [ring[k], ring[0], ring[1]];
        if (foldsBack(a, j, c)) return true;
      } else if (segmentsMeet(...e(i), ...e(k))) return true;
    }
  }
  return false;
};

const perpDist = ([x, y], [x1, y1], [x2, y2]) => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  return len === 0 ? Math.hypot(x - x1, y - y1) : Math.abs(dy * x - dx * y + x2 * y1 - y2 * x1) / len;
};

const dp = (pts, tol) => {
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = -1;
    let dmax = tol;
    for (let i = a + 1; i < b; i++) {
      const d = perpDist(pts[i], pts[a], pts[b]);
      if (d > dmax) { dmax = d; far = i; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return pts.filter((_, i) => keep[i]);
};

/**
 * A freehand ring with at most `max` vertices: Douglas-Peucker at `tol` degrees, the tolerance
 * doubled until it fits. The ring is closed at its first point for the pass and returned open.
 */
export const simplifyRing = (ring, { tol = 0.02, max = POLY_MAX } = {}) => {
  if (ring.length <= 3) return ring.slice();
  let out;
  for (let t = tol; ; t *= 2) {
    out = dp([...ring, ring[0]], t).slice(0, -1);
    if (out.length <= max || t > 360) break;
  }
  return out;
};

/** [west, south, east, north] of the shape at 2 decimals, rounded outward; never across the antimeridian. */
export const shapeBbox = (shape) => {
  const down = (x) => Math.floor(x * 100 + 1e-9) / 100;
  const up = (x) => Math.ceil(x * 100 - 1e-9) / 100;
  if (shape.kind === 'poly') {
    const lons = shape.ring.map((p) => p[0]);
    const lats = shape.ring.map((p) => p[1]);
    return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
  }
  const { lon, lat, km } = shape;
  const dLat = (km / EARTH_KM) / RAD;
  const s = lat - dLat;
  const n = lat + dLat;
  const polar = s <= -90 || n >= 90;
  const dLon = polar ? 360 : Math.asin(Math.min(1, Math.sin(km / EARTH_KM) / Math.cos(lat * RAD))) / RAD;
  return [down(clamp(lon - dLon, -180, 180)), down(clamp(s, -90, 90)), up(clamp(lon + dLon, -180, 180)), up(clamp(n, -90, 90))];
};

const toRuns = (cols) => {
  const runs = [];
  for (const c of cols) {
    const last = runs.at(-1);
    if (last && c === last[1] + 1) last[1] = c;
    else runs.push([c, c]);
  }
  return runs;
};

const cellRange = ([w, s, e, n]) => [
  Math.max(0, Math.floor((w + 180) * 10)), Math.min(NCOL - 1, Math.floor((e + 180) * 10)),
  Math.max(0, Math.floor((s + 90) * 10)), Math.min(NROW - 1, Math.floor((n + 90) * 10)),
];

const masks = new Map();

/**
 * The 0.1 deg cells whose center is inside the shape, in the region mask format
 * `{res: 0.1, bbox, rows: {j: [[c0, c1], ...]}, cells}`, bbox snapped to the cells (as core/regions.js
 * does). Null when no cell center is inside. Pass a rounded shape: the link rebuilds the same cells.
 */
export const shapeMask = (shape) => {
  const key = shapeParam(shape);
  if (masks.has(key)) return masks.get(key);
  let inside;
  if (shape.kind === 'circle') {
    const c = [shape.lon, shape.lat];
    inside = (lon, lat) => haversineKm(c, [lon, lat]) <= shape.km;
  } else {
    inside = createClipper([[shape.ring]]).contains;
  }
  const [x0, x1, y0, y1] = cellRange(shapeBbox(shape));
  const rows = {};
  let cells = 0;
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let j = y0; j <= y1; j++) {
    const cols = [];
    for (let i = x0; i <= x1; i++) if (inside((i + 0.5) / 10 - 180, (j + 0.5) / 10 - 90)) cols.push(i);
    if (!cols.length) continue;
    rows[j] = toRuns(cols);
    cells += cols.length;
    s = Math.min(s, j); n = Math.max(n, j);
    w = Math.min(w, cols[0]); e = Math.max(e, cols.at(-1));
  }
  const deg = (v, o) => Math.round((v / 10 + o) * 10) / 10;
  const mask = cells ? { res: 0.1, bbox: [deg(w, -180), deg(s, -90), deg(e + 1, -180), deg(n + 1, -90)], rows, cells } : null;
  if (masks.size > 32) masks.delete(masks.keys().next().value);
  masks.set(key, mask);
  return mask;
};

const fix2 = (x) => x.toFixed(2);

/** "circle:-46.12,-8.40,50" or "poly:lon,lat;lon,lat;...", the aoi value of the link. */
export const shapeParam = (shape) => (shape.kind === 'circle'
  ? `circle:${fix2(shape.lon)},${fix2(shape.lat)},${shape.km}`
  : `poly:${shape.ring.map(([lon, lat]) => `${fix2(lon)},${fix2(lat)}`).join(';')}`);

export const sameShape = (a, b) => (a && b ? shapeParam(a) === shapeParam(b) : a === b);

export const SHAPE_ERRORS = {
  crosses: 'The outline crosses itself. Draw it again without crossing lines.',
  tooSmall: 'Too small: no 0.1° square has its center inside. Draw a larger shape.',
  radius: `Radius must be between ${RADIUS_MIN} and ${formatCount(RADIUS_MAX)} km.`,
  vertices: `A shape needs ${POLY_MIN} to ${POLY_MAX} points.`,
};

/** The first rule a rounded shape breaks, as a key of SHAPE_ERRORS, or null when it is a valid area. */
export const shapeError = (shape) => {
  if (shape.kind === 'circle') {
    if (!(shape.km >= RADIUS_MIN && shape.km <= RADIUS_MAX)) return 'radius';
  } else {
    if (shape.ring.length < POLY_MIN || shape.ring.length > POLY_MAX) return 'vertices';
    if (selfIntersects(shape.ring)) return 'crosses';
  }
  return shapeMask(shape) ? null : 'tooSmall';
};

const NUM = /^-?\d+(\.\d+)?$/;
const pair = (s) => {
  const p = s.split(',');
  return p.length === 2 && p.every((v) => NUM.test(v)) ? p.map(Number) : null;
};

/**
 * Reads an aoi value that starts with circle: or poly:. Returns {shape} (rounded) or {reason}.
 * Values out of the world are refused rather than clamped: a link that says 200°E is broken.
 */
export const parseShapeParam = (value) => {
  const c = /^circle:(.*)$/.exec(value);
  if (c) {
    const p = c[1].split(',');
    if (p.length !== 3 || !p.every((v) => NUM.test(v))) return { reason: 'aoi must be circle:lon,lat,km' };
    const [lon, lat, km] = p.map(Number);
    if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return { reason: 'circle center out of range' };
    const shape = roundShape({ kind: 'circle', lon, lat, km });
    const err = shapeError(shape);
    return err ? { reason: SHAPE_ERRORS[err] } : { shape };
  }
  const m = /^poly:(.*)$/.exec(value);
  if (!m) return { reason: 'not a shape' };
  const pts = m[1].split(';').map(pair);
  if (pts.some((p) => !p)) return { reason: 'aoi must be poly:lon,lat;lon,lat;...' };
  if (pts.some(([lon, lat]) => Math.abs(lon) > 180 || Math.abs(lat) > 90)) return { reason: 'polygon vertex out of range' };
  const shape = roundShape({ kind: 'poly', ring: pts });
  const err = shapeError(shape);
  return err ? { reason: SHAPE_ERRORS[err] } : { shape };
};

const deg2 = (v, pos, neg) => `${Math.abs(v).toFixed(2)}°${v < 0 ? neg : pos}`;
const deg1 = (v, pos, neg) => `${Math.abs(v).toFixed(1)}°${v < 0 ? neg : pos}`;
const squares = (n) => `${formatCount(n)} ${n === 1 ? 'square' : 'squares'} of 0.1°`;

/** The status line once a shape is set. */
export const shapeSetText = (shape, mask) => {
  if (shape.kind === 'circle') return `Area set: circle of ${formatCount(shape.km)} km around ${deg2(shape.lat, 'N', 'S')}, ${deg2(shape.lon, 'E', 'W')}, ${squares(mask.cells)}.`;
  const [w, s, e, n] = shapeBbox(shape);
  return `Area set: shape of ${squares(mask.cells)}, within ${deg1(n, 'N', 'S')} to ${deg1(s, 'N', 'S')}, ${deg1(e, 'E', 'W')} to ${deg1(w, 'E', 'W')}.`;
};

/** The note under the Area fields while they hold a drawn polygon's bounding box. */
export const SHAPE_FORM_NOTE = 'Drawn shape: 0.1° squares inside it. These numbers are its bounding box.';

/** Lines for the CSV header, in the `# key: value` form of core/csv.js. */
export const shapeCsvLines = (shape, mask) => [
  ['area', shape.kind === 'circle' ? `circle of ${shape.km} km around ${shape.lon}, ${shape.lat}` : `polygon ${shape.ring.map((p) => p.join(' ')).join('; ')}`],
  ['boundary', `0.1 degree squares, ${mask.cells} cells, each square whose center is inside the shape`],
];

/** The area chip's text for a shape: "Circle 150 km · 8.40°S 46.12°W" or "Drawn shape · 852 squares". */
export const shapeChipText = (shape) => (shape.kind === 'circle'
  ? `Circle ${formatCount(shape.km)} km · ${deg2(shape.lat, 'N', 'S')} ${deg2(shape.lon, 'E', 'W')}`
  : `Drawn shape · ${formatCount(shapeMask(shape)?.cells ?? 0)} squares`);

/** The area chip's accessible name for a shape. */
export const shapeChipLabel = (shape) => (shape.kind === 'circle'
  ? `Area: circle of ${formatCount(shape.km)} km around ${deg2(shape.lat, 'N', 'S')}, ${deg2(shape.lon, 'E', 'W')}. Change area`
  : `Area: drawn shape of ${squares(shapeMask(shape)?.cells ?? 0)}. Change area`);
