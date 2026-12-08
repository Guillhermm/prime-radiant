/**
 * Region masks (docs/method.md 2c): an admin-1 polygon file becomes, per region, the 0.1 deg
 * cells whose center the region contains, in the row-run encoding of domain.json
 * (`{rows: {latIdx: [[c0, c1], ...]}}`). Each fine cell center belongs to the first region
 * (file order) that contains it, so no cell is counted for two regions. Cells in no polygon
 * (coast, borders) belong to no region.
 */
import { createClipper, bboxOfPolygons, polygonsOf } from './domain.js';
import { REGION_ID } from './schema.js';

const NCOL = 3600;
const NROW = 1800;

const toRuns = (cols) => {
  const runs = [];
  for (const c of [...cols].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last && c === last[1] + 1) last[1] = c;
    else runs.push([c, c]);
  }
  return runs;
};

const maskOf = (info, rowsOfCols, res) => {
  const rows = {};
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [j, cols] of rowsOfCols) {
    if (!cols.size) continue;
    rows[j] = toRuns(cols);
    s = Math.min(s, j); n = Math.max(n, j);
    w = Math.min(w, rows[j][0][0]); e = Math.max(e, rows[j].at(-1)[1]);
  }
  if (!Object.keys(rows).length) return null;
  const deg = (v, o) => Math.round((v / 10 + o) * 10) / 10;
  return { id: info.id, name: info.name, country: info.country, res, bbox: [deg(w, -180), deg(s, -90), deg(e + 1, -180), deg(n + 1, -90)], rows };
};

const nameOf = (names) => (names.length <= 2 ? names.join(' / ') : `${names[0]}, ${names[1]} and ${names.length - 2} more`);

/**
 * One mask per `iso_3166_2` id (features without one are skipped), in order of the id's first
 * feature. Features that share an id (Natural Earth splits some ISO subdivisions into several
 * polygons, such as the cantons of BA-BIH) form one region, named by their distinct names.
 * A region with no cell of its own is left out.
 * @param {object} geojson FeatureCollection, properties {name, country, iso_3166_2}
 * @returns {{id: string, name: string, country: string, res: 0.1, bbox: number[], rows: object}[]}
 */
export function regionMasks(geojson) {
  const byId = new Map();
  for (const f of geojson.features) {
    const id = f.properties?.iso_3166_2 ?? '';
    if (!REGION_ID.test(id)) continue;
    const r = byId.get(id) ?? byId.set(id, { id, names: [], country: String(f.properties.country ?? f.properties.admin ?? ''), polys: [] }).get(id);
    const name = String(f.properties.name ?? id);
    if (!r.names.includes(name)) r.names.push(name);
    r.polys.push(...polygonsOf(f));
  }
  const regions = [...byId.values()].map((r) => ({ id: r.id, name: nameOf(r.names), country: r.country, polys: r.polys, b: bboxOfPolygons(r.polys) }));
  const owner = new Uint16Array(NCOL * NROW); // region index + 1
  const own = regions.map(() => new Map()); // region -> row -> Set of columns
  regions.forEach((r, k) => {
    const { contains } = createClipper(r.polys);
    const [x0, x1] = [Math.max(0, Math.floor((r.b[0] + 180) * 10)), Math.min(NCOL - 1, Math.floor((r.b[2] + 180) * 10))];
    const [y0, y1] = [Math.max(0, Math.floor((r.b[1] + 90) * 10)), Math.min(NROW - 1, Math.floor((r.b[3] + 90) * 10))];
    for (let j = y0; j <= y1; j++) {
      for (let i = x0; i <= x1; i++) {
        if (owner[j * NCOL + i] || !contains((i + 0.5) / 10 - 180, (j + 0.5) / 10 - 90)) continue;
        owner[j * NCOL + i] = k + 1;
        const set = own[k].get(j) ?? own[k].set(j, new Set()).get(j);
        set.add(i);
      }
    }
  });
  const out = [];
  regions.forEach((r, k) => {
    const m = maskOf(r, own[k], 0.1);
    if (m) out.push(m);
  });
  return out;
}
