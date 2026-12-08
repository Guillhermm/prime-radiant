import { tilesForBbox } from '../../core/tiles.js';
import { createMask } from '../../core/domain.js';
import { monthLabel as yearMonthLabel } from './format.js';

/** FIRMS archive download page (checked 2026-12-08: "Archive Download - NASA | LANCE | FIRMS"). */
export const FIRMS_ARCHIVE_URL = 'https://firms.modaps.eosdis.nasa.gov/download/';
export const FIRMS_ARCHIVE_LABEL = 'Full hotspot archive at NASA FIRMS';

export const HOTSPOT_FIELDS = ['latitude', 'longitude', 'acq_date', 'acq_time', 'sensor', 'satellite', 'confidence', 'frp', 'daynight', 'type', 'product'];

/** "2026-11" to "November 2026". */
export const monthLabel = (ym) => yearMonthLabel(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)));

/** The menu label, or null when the build ships no hotspot rows (the item is hidden then). */
export const hotspotLabel = (info) => (info?.month ? `Hotspots, ${monthLabel(info.month)} (CSV)` : null);

/** The hotspot tiles an area touches: those of its bbox (a mask's own bbox) that the manifest lists. */
export const hotspotTileIds = (info, { bbox, mask = null }) => tilesForBbox(mask?.bbox ?? bbox, { tiles: info.tiles });

/** Problems with a hotspot tile, [] when it is usable: the month and fields must be the manifest's. */
export const hotspotTileErrors = (doc, info) => {
  if (!doc || typeof doc !== 'object') return ['not an object'];
  const e = [];
  if (doc.schema !== 1) e.push('schema must be 1');
  if (doc.month !== info.month) e.push(`month ${doc.month} is not the manifest's ${info.month}`);
  if (!Array.isArray(doc.fields) || doc.fields.join() !== info.fields?.join()) e.push('fields differ from the manifest');
  else if (!['latitude', 'longitude'].every((f) => doc.fields.includes(f))) e.push('fields lack latitude or longitude');
  if (!Array.isArray(doc.rows) || doc.rows.some((r) => !Array.isArray(r) || r.length !== doc.fields.length)) e.push('rows must be arrays as long as fields');
  return e;
};

const STEP = 1e5; // microdegrees per 0.1 deg cell, as core/grid.js
const fineCell = (lon, lat) => {
  let lx = Math.round(lon * 1e6);
  if (lx === 180e6) lx = -180e6;
  return [Math.floor((lx + 180e6) / STEP), Math.min(Math.floor((Math.round(lat * 1e6) + 90e6) / STEP), 1799)];
};

/**
 * Whether a detection at (lon, lat) is in the area the app counts: its 0.1 deg cell is in the
 * region or shape mask, or, for a bbox, the cell's center is inside it (core's rule for areas).
 */
export const areaTest = ({ bbox, mask = null }) => {
  if (mask) {
    const m = createMask(mask);
    return (lon, lat) => {
      const [x, y] = fineCell(lon, lat);
      return mask.res === 1 ? m.has(Math.floor(x / 10), Math.floor(y / 10)) : m.has(x, y);
    };
  }
  const [w, s, e, n] = bbox;
  const inLon = w <= e ? (c) => c >= w && c <= e : (c) => c >= w || c <= e;
  return (lon, lat) => {
    const [x, y] = fineCell(lon, lat);
    const clon = x * 0.1 - 180 + 0.05;
    const clat = y * 0.1 - 90 + 0.05;
    return inLon(clon) && clat >= s && clat <= n;
  };
};

const valid = (lon, lat) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90;

// The formula guard and quoting of core/csv.js, which does not export them.
const guard = (t) => (/^[=+\-@\t\r]/.test(t) ? `'${t}` : t);
const quote = (t) => (/[",\r\n]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t);
const field = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  return quote(guard(String(v)));
};

/** `# key: value`, escaped like core/csv.js header lines (commas to `;`, quotes to `'`). */
export const metaLine = (key, value) => `# ${key}: ${String(value ?? '').replace(/[\r\n]+/g, ' ').replaceAll(',', ';').replaceAll('"', "'")}`;

/** The lines the hotspot CSV adds to the shared provenance header. */
export const hotspotNotes = (month, rows) => [
  ['rows', `raw FIRMS hotspot rows for ${monthLabel(month)}, one per detection; ${rows} rows`],
  ['static sources', 'the static-source mask is not applied; type is kept where FIRMS gives it'],
  ['provisional', 'rows with product NRT come from near-real-time products and are provisional'],
].map(([k, v]) => metaLine(k, v));

/**
 * The provenance header of the other exports (core.toCsv of `meta`, `header` its # lines) minus
 * the lines about the harmonized series, which a raw row file does not have.
 */
const SERIES_KEYS = /^# (unit|sensors|method|R|K|caveats|provisional):/;
export const provenanceLines = (header) => header.filter((l) => l.startsWith('#') && !SERIES_KEYS.test(l));

export const yieldToMain = () => (globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise((r) => setTimeout(r, 0)));

/**
 * The area's rows of the hotspot tiles as CSV parts (for a Blob), built `chunk` rows at a time with
 * a yield between chunks so a large area does not freeze the page. Rows outside the area, or with
 * no usable position, are left out. `header(nrt)` gives the provenance lines once the rows are known
 * (NRT rows add their products to the citation); the notes with the row count follow.
 * @returns {Promise<{parts: string[], rows: number, nrt: boolean}>}
 */
export const hotspotCsv = async (docs, area, { header = () => [], month, chunk = 5000, yieldFn = yieldToMain } = {}) => {
  const inside = areaTest(area);
  const body = [];
  let rows = 0;
  let nrt = false;
  let fields = HOTSPOT_FIELDS;
  for (const doc of docs) {
    fields = doc.fields;
    const lat = fields.indexOf('latitude');
    const lon = fields.indexOf('longitude');
    const prod = fields.indexOf('product');
    for (let i = 0; i < doc.rows.length; i += chunk) {
      const lines = [];
      for (const r of doc.rows.slice(i, i + chunk)) {
        if (!valid(r[lon], r[lat]) || !inside(r[lon], r[lat])) continue;
        lines.push(r.map(field).join(','));
        nrt ||= r[prod] === 'NRT';
      }
      rows += lines.length;
      if (lines.length) body.push(`${lines.join('\r\n')}\r\n`);
      await yieldFn();
    }
  }
  const head = [...header(nrt), ...hotspotNotes(month, rows), fields.map(field).join(',')];
  return { parts: [`${head.join('\r\n')}\r\n`, ...body], rows, nrt };
};
