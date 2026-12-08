/**
 * Tile writer (docs/roadmap.md section 2). Turns binRecords counts into columnar tiles:
 * `{cell[], month[], modis[], viirs[], noaa20[]}`, rows sorted by cell then month, sparse
 * (a row exists when any sensor has a count). Inside a sensor's coverage a missing count is
 * 0; outside it the value is null (never 0). `modis_terra_only` counts go into the `modis`
 * column (the eras do not overlap). The 1 deg coarse level is summed from the 0.1 deg rows,
 * so it counts fine fire-cell-days, not distinct (coarse cell, day) pairs.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { coarseCellOf, parseTileId } from '../core/grid.js';

export const SENSORS = ['modis', 'viirs', 'noaa20'];
const FAMILIES = { modis: ['modis', 'modis_terra_only'], viirs: ['viirs'], noaa20: ['noaa20'] };

/** Tile id order: west to east, then south to north (x then y, numeric). */
export function compareTileIds(a, b) {
  const [pa, pb] = [parseTileId(a), parseTileId(b)];
  return pa.tx - pb.tx || pa.ty - pb.ty;
}

/**
 * @param {Object} counts binRecords counts[family][tile][cell] = Map monthIdx -> count
 * @param {Object<string, [number, number]>} cov coverage per sensor as month indexes [from, to]
 * @returns {Map<string, {fine: object, coarse: object}>} tile id -> columnar tiles
 */
export function buildTiles(counts, cov) {
  const out = new Map();
  for (const id of tileIdsOfCounts(counts)) out.set(id, buildTile(counts, id, cov));
  return out;
}

const tileIdsOfCounts = (counts) => {
  const ids = new Set();
  for (const fam of Object.values(counts)) for (const t of Object.keys(fam)) ids.add(t);
  return [...ids].sort(compareTileIds);
};

/** One tile's fine and coarse columns from counts that hold it. */
export function buildTile(counts, id, cov) {
  const rows = new Map(); // "cell:month" -> {cell, month, modis, viirs, noaa20}
  for (const sensor of SENSORS) {
    for (const fam of FAMILIES[sensor]) {
      const cells = counts[fam]?.[id] ?? {};
      for (const [cell, months] of Object.entries(cells)) {
        for (const [m, n] of months) {
          const key = `${cell}:${m}`;
          const row = rows.get(key) ?? rows.set(key, { cell: +cell, month: +m }).get(key);
          row[sensor] = (row[sensor] ?? 0) + n;
        }
      }
    }
  }
  const fine = columns([...rows.values()], cov);
  return { fine, coarse: coarsen(fine, cov) };
}

function columns(rows, cov) {
  rows.sort((a, b) => a.cell - b.cell || a.month - b.month);
  const t = { cell: [], month: [], modis: [], viirs: [], noaa20: [] };
  for (const r of rows) {
    t.cell.push(r.cell);
    t.month.push(r.month);
    for (const s of SENSORS) {
      const inside = cov[s] && r.month >= cov[s][0] && r.month <= cov[s][1];
      t[s].push(inside ? (r[s] ?? 0) : null);
    }
  }
  return t;
}

/** Sum a fine tile into 1 deg cells (coarse cell = floor(row/10)*10 + floor(col/10)); nulls stay null. */
export function coarsen(fine, cov) {
  const rows = new Map();
  fine.cell.forEach((c, i) => {
    const cc = coarseCellOf(c);
    const key = `${cc}:${fine.month[i]}`;
    const row = rows.get(key) ?? rows.set(key, { cell: cc, month: fine.month[i] }).get(key);
    for (const s of SENSORS) if (fine[s][i] !== null) row[s] = (row[s] ?? 0) + fine[s][i];
  });
  return columns([...rows.values()], cov);
}

/** The fine tile split by 1 deg cell: Map k (the cell's index in `coarsen`) -> columns with the fine rows of k, cell ids unchanged. */
export function chunksOf(fine) {
  const out = new Map();
  fine.cell.forEach((c, i) => {
    const k = coarseCellOf(c);
    const t = out.get(k) ?? out.set(k, { cell: [], month: [], modis: [], viirs: [], noaa20: [] }).get(k);
    for (const col of Object.keys(t)) t[col].push(fine[col][i]);
  });
  return out;
}

/** Stable text form: one array per line, so files diff and compress well. */
export function serializeTile(t) {
  const body = ['cell', 'month', ...SENSORS].map((k) => `  "${k}": ${JSON.stringify(t[k])}`).join(',\n');
  return `{\n${body}\n}\n`;
}

/**
 * Write tiles under `<outDir>/tiles/{0.1,1}/x{tx}y{ty}.json`, and the 0.1 deg level again in 1 deg chunks at
 * `tiles/0.1/x{tx}y{ty}/{k}.json` (stats key `chunks`: files, not tiles).
 * @returns {{tiles: string[], stats: Object<string, {tiles: number, bytes: number, brotli: number}>}}
 */
export function writeTiles(counts, cov, outDir) {
  return writeTileSet(tileIdsOfCounts(counts), () => counts, cov, outDir);
}

/**
 * Like writeTiles, one tile at a time: `countsFor(id)` returns counts holding tile `id`, so a
 * large build never holds every tile's columns at once.
 */
export function writeTileSet(ids, countsFor, cov, outDir) {
  const zero = () => ({ tiles: 0, bytes: 0, brotli: 0 });
  const stats = { 0.1: zero(), 1: zero(), chunks: zero() };
  for (const res of ['0.1', '1']) fs.mkdirSync(path.join(outDir, 'tiles', res), { recursive: true });
  const sorted = [...ids].sort(compareTileIds);
  for (const id of sorted) {
    const { fine, coarse } = buildTile(countsFor(id), id, cov);
    const put = (file, t, s) => {
      const text = serializeTile(t);
      fs.writeFileSync(path.join(outDir, 'tiles', file), text);
      s.tiles++;
      s.bytes += Buffer.byteLength(text);
      s.brotli += zlib.brotliCompressSync(text).length;
    };
    put(`0.1/${id}.json`, fine, stats[0.1]);
    put(`1/${id}.json`, coarse, stats[1]);
    fs.mkdirSync(path.join(outDir, 'tiles', '0.1', id), { recursive: true });
    for (const [k, t] of chunksOf(fine)) put(`0.1/${id}/${k}.json`, t, stats.chunks);
  }
  return { tiles: sorted, stats };
}
