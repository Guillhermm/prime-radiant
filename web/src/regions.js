import { createMask } from '../../core/domain.js';
import { formatCount } from './format.js';

/**
 * Regions with fewer 0.1 deg squares than this print their density but are not ranked by it
 * (gate V6, R4: about 11,000 km2; below it the density is too uncertain to rank).
 */
export const MIN_DENSITY_CELLS = 100;

/**
 * Fire-cell-days per 1,000 km2 of the region's in-domain area (gate V6, R3: `area_km2` from the
 * build). Null when the build has no area, so the region is not ranked by density.
 */
export const densityOf = (r) => (r.area_km2 > 0 ? (r.value / r.area_km2) * 1000 : null);

/** 45.6, 76, 1,204, 0: one decimal under 10, an integer from 10; a dash for no density. */
export const formatDensity = (d) => {
  if (d == null) return '–';
  if (d === 0) return '0';
  if (d >= 10) return formatCount(Math.round(d));
  return d.toFixed(1);
};

/** The regions of a scope (a country name, or '' for every country) in overview order. */
export const regionsIn = (overview, country = '') => {
  const all = Array.isArray(overview?.regions) ? overview.regions : [];
  return country ? all.filter((r) => r.country === country) : all;
};

export const hasRegions = (overview) => regionsIn(overview).length > 0;

/**
 * Rows in the order of `sort` ('total' or 'density'), each `{region, rank, density, small}`.
 * Ties keep the overview order. Sorted by density, a region under `minCells` is `small`: it goes
 * after every ranked region, in overview order, with no rank.
 */
export const rankRegions = (regions, sort = 'total', { minCells = MIN_DENSITY_CELLS } = {}) => {
  const rows = regions.map((region, i) => {
    const density = densityOf(region);
    return { region, i, density, small: sort === 'density' && (density == null || (minCells != null && region.cells < minCells)) };
  });
  const key = sort === 'density' ? (x) => x.density : (x) => x.region.value;
  rows.sort((a, b) => (a.small - b.small) || (a.small ? 0 : key(b) - key(a)) || a.i - b.i);
  let rank = 0;
  return rows.map(({ region, density, small }) => ({ region, density, small, rank: small ? null : ++rank }));
};

/** "Mato Grosso, Brazil"; the name alone when the country is the scope already. */
export const regionTitle = (r, { withCountry = true } = {}) => (withCountry && r.country ? `${r.name}, ${r.country}` : r.name);


/** Accessible name of a region row: the rank rides in it because the sort changes it. */
export const regionRowLabel = ({ region: r, rank, density }, year) => [
  `Region ${rank ?? 'not ranked'}`, r.name, ...(r.country ? [r.country] : []), `${formatCount(r.value)} fire-cell-days in ${year}`,
  ...(density == null ? [] : [`${formatDensity(density)} fire-cell-days per 1,000 km²`]), `${formatCount(r.cells)} squares`,
].join(', ');

export const REGION_COPY = {
  unit: (source) => `Fire-cell-days of 0.1° cells, summed per region · ${source}`,
  heading: 'Most fire activity in',
  headingYear: (year, sensor = 'VIIRS S-NPP') => `, ${year} (${sensor})`,
  sub: (year) => `States and provinces. Total fire-cell-days in ${year}; density in fire-cell-days per 1,000 km², our own measure`,
  // The low-year clause is gate V6's statement about the real 2025 data in Brazil, so synthetic data and other scopes never get it.
  notes: (year, { synthetic = false, scope = '' } = {}) => [
    `One year only. Rankings change from year to year with weather${year === 2025 && !synthetic && scope === 'Brazil' ? '; 2025 was a low fire year in the Amazon' : ''}.`,
    'Counts days with fire in each 11 km square, not area burned or fire intensity.',
  ],
  none: (scope) => `No states or provinces in the data for ${scope}.`,
  allZero: (scope, year) => `No fire detected in ${scope} in ${year}.`,
  sorted: (sort) => (sort === 'density' ? 'Regions sorted by fire-cell-days per 1,000 km²' : 'Regions sorted by fire-cell-days'),
  footnote: (n) => `* Fewer than ${formatCount(n)} squares: density too uncertain to rank.`,
  loading: 'Loading boundary…',
  failed: "Couldn't load this region's boundary.",
  methodLink: 'How regions are counted',
  notFoundTitle: 'Region not found',
  notFound: (id) => `"${id}" isn't in this data. It may come from another build.`,
};

/** The two-sentence approximation note. */
export const boundaryNote = () => 'Boundary drawn with 0.1° squares (about 11 km). A square counts for the region that holds its center.';

/** Its first sentence, for the pill on the calendar views. */
export const boundaryShort = () => 'Boundary drawn with 0.1° squares.';

/** The note under the form's Area fields while they hold a region's box. */
export const regionFormNote = (name) => `${name}: boundary from 0.1° squares. These numbers are its bounding box.`;

/** "41,230 fire-cell-days in 2025 · 0.1° squares", the selection bar's second line. */
export const regionValueLine = (r, year) => `${formatCount(r.value)} fire-cell-days in ${year} · 0.1° squares`;

/** The area chip's accessible name. */
export const regionChipLabel = (r) => `Area: ${regionTitle(r)}, region drawn with 0.1° squares. Change area`;

/** Lines for the CSV header, in the `# key: value` form of core/csv.js. */
export const regionCsvLines = (r) => [
  ['area', `region ${r.id}, ${regionTitle(r)}`],
  ['boundary', `0.1 degree squares, ${r.cells} cells, each square assigned to the region holding its center`],
];

/**
 * The boundary of the union of mask cells, as closed rings of [lon, lat] corners (outer rings
 * one way round, holes the other, so a nonzero fill is right). Collinear corners are dropped.
 */
export const outlineRings = (mask) => {
  const m = createMask(mask);
  const cells = new Set();
  for (const [j, a, b] of m.runs(0, 3599, 0, 1799)) for (let x = a; x <= b; x++) cells.add(`${x},${j}`);
  const inside = (x, y) => cells.has(`${x},${y}`);
  // Directed edges with the region on the left (y up), keyed by their start corner.
  const out = new Map();
  const edge = (x0, y0, x1, y1) => { const k = `${x0},${y0}`; (out.get(k) ?? out.set(k, []).get(k)).push([x1, y1]); };
  for (const c of cells) {
    const [x, y] = c.split(',').map(Number);
    if (!inside(x, y - 1)) edge(x, y, x + 1, y);
    if (!inside(x + 1, y)) edge(x + 1, y, x + 1, y + 1);
    if (!inside(x, y + 1)) edge(x + 1, y + 1, x, y + 1);
    if (!inside(x - 1, y)) edge(x, y + 1, x, y);
  }
  const rings = [];
  for (const [start, ends] of out) {
    while (ends.length) {
      const pts = [start.split(',').map(Number)];
      let [x, y] = ends.pop();
      while (`${x},${y}` !== start) {
        pts.push([x, y]);
        [x, y] = out.get(`${x},${y}`).pop();
      }
      const ring = pts.filter((p, i) => {
        const a = pts[(i - 1 + pts.length) % pts.length];
        const b = pts[(i + 1) % pts.length];
        return !((a[0] === p[0] && p[0] === b[0]) || (a[1] === p[1] && p[1] === b[1]));
      });
      const deg = (v, o) => Math.round((v * 0.1 + o) * 10) / 10;
      rings.push(ring.map(([gx, gy]) => [deg(gx, -180), deg(gy, -90)]));
    }
  }
  return rings;
};

/** SVG path data for rings, with `toXY([lon, lat])` mapping a corner to SVG units. */
export const ringsPath = (rings, toXY) => rings.map((ring) => `M${ring.map((p) => toXY(p).map((v) => Math.round(v * 100) / 100).join(' ')).join('L')}Z`).join('');
