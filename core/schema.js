/**
 * Validators for the data contract (docs/roadmap.md section 2).
 * Each returns an array of {code, path, message}; empty means valid.
 * Hard rule: null = sensor not operating, 0 = none detected. Counts are integers >= 0 or null.
 */
import { cellsPerSide, parseTileId } from './grid.js';

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const SENSORS = ['modis', 'viirs', 'noaa20'];
const SERIES_IDS = ['modis', 'viirs', 'harmonized', 'baseline', 'anomaly', 'live'];
const STATUSES = ['observed', 'harmonized', 'no-data', 'partial'];

/** Column order of hotspots/x{tx}y{ty}.json rows (pipeline/hotspots.js). */
export const HOTSPOT_FIELDS = ['latitude', 'longitude', 'acq_date', 'acq_time', 'sensor', 'satellite', 'confidence', 'frp', 'daynight', 'type', 'product'];
const HOTSPOT_SATELLITES = ['Terra', 'Aqua', 'SNPP', 'NOAA20'];

const err = (code, path, message) => ({ code, path, message });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;

/** Month index of "YYYY-MM" (months since year 0), or NaN when malformed. */
function monthNum(s) {
  const m = typeof s === 'string' ? MONTH_RE.exec(s) : null;
  return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : NaN;
}

/** True when s is a canonical, in-range tile id. */
function isTileId(s) {
  try { return typeof s === 'string' && parseTileId(s) !== null; } catch { return false; }
}

/** Number of months in the manifest span, or NaN when the manifest cannot give one. */
function spanLength(manifest) {
  if (!isObj(manifest)) return NaN;
  const n = monthNum(manifest.last_month) - monthNum(manifest.month0) + 1;
  return n >= 1 ? n : NaN;
}

/** @param {unknown} m @returns {{code:string,path:string,message:string}[]} */
export function validateManifest(m) {
  const e = [];
  if (!isObj(m)) return [err('NOT_OBJECT', '', 'manifest must be an object')];
  if (m.schema !== 1) e.push(err('BAD_SCHEMA_VERSION', 'schema', 'schema must be 1'));
  for (const k of ['dataVersion', 'generated_at', 'base_url', 'citation']) {
    if (typeof m[k] !== 'string' || m[k] === '') e.push(err('BAD_STRING', k, `${k} must be a non-empty string`));
  }
  const g = m.grid;
  if (!isObj(g) || g.res !== 0.1 || g.tile_deg !== 10 || g.coarse_res !== 1) {
    e.push(err('BAD_GRID', 'grid', 'grid must be {res:0.1, tile_deg:10, coarse_res:1}'));
  }
  if (m.chunks !== undefined && (!isObj(m.chunks) || m.chunks.deg !== 1)) {
    e.push(err('BAD_CHUNKS', 'chunks', 'chunks must be {deg: 1}'));
  }
  for (const k of ['month0', 'last_month']) {
    if (Number.isNaN(monthNum(m[k]))) e.push(err('BAD_MONTH', k, `${k} must be YYYY-MM`));
  }
  if (!Number.isNaN(monthNum(m.month0)) && !Number.isNaN(monthNum(m.last_month)) &&
      monthNum(m.last_month) < monthNum(m.month0)) {
    e.push(err('BAD_SPAN', 'last_month', 'last_month is before month0'));
  }
  if (m.granularity !== 'month') e.push(err('BAD_GRANULARITY', 'granularity', 'granularity must be "month"'));
  if (!isObj(m.coverage)) {
    e.push(err('BAD_COVERAGE', 'coverage', 'coverage must be an object'));
  } else {
    for (const s of SENSORS) {
      const c = m.coverage[s];
      if (c === null) continue; // sensor had no records in the build: null coverage, every value null
      if (!Array.isArray(c) || c.length !== 2 || Number.isNaN(monthNum(c[0])) || Number.isNaN(monthNum(c[1])) ||
          monthNum(c[1]) < monthNum(c[0])) {
        e.push(err('BAD_COVERAGE', `coverage.${s}`, `coverage.${s} must be null or [from, to] as YYYY-MM, from <= to`));
      }
    }
  }
  if (!isObj(m.satellites)) e.push(err('BAD_SATELLITES', 'satellites', 'satellites must be an object'));
  if (!isObj(m.partial_months)) {
    e.push(err('BAD_PARTIAL_MONTHS', 'partial_months', 'partial_months must be {modis:[], viirs:[], noaa20:[]} of YYYY-MM'));
  } else {
    for (const s of SENSORS) {
      const p = m.partial_months[s];
      if (!Array.isArray(p) || p.some((x) => Number.isNaN(monthNum(x)))) {
        e.push(err('BAD_PARTIAL_MONTHS', `partial_months.${s}`, `partial_months.${s} must be an array of YYYY-MM`));
      }
    }
  }
  if (!Array.isArray(m.tiles) || m.tiles.some((t) => !isTileId(t))) {
    e.push(err('BAD_TILES', 'tiles', 'tiles must be an array of x{tx}y{ty} ids'));
  } else if (new Set(m.tiles).size !== m.tiles.length) {
    e.push(err('DUPLICATE_TILE', 'tiles', 'tiles has duplicate ids'));
  }
  if (m.domain !== undefined) {
    const d = m.domain;
    if (!isObj(d) || typeof d.id !== 'string' || d.id === '' || typeof d.version !== 'string' || d.version === '' ||
        typeof d.file !== 'string' || d.file === '' || d.res !== 0.1) {
      e.push(err('BAD_DOMAIN', 'domain', 'domain must be {id, version, file, res:0.1} with non-empty strings'));
    }
  }
  if (m.masked !== undefined) {
    const k = m.masked;
    if (!isObj(k) || k.file !== 'masked.json' || k.sensor !== 'viirs' || !(monthNum(k.from) <= monthNum(k.to))) {
      e.push(err('BAD_MASKED', 'masked', 'masked must be {file: "masked.json", sensor: "viirs", from, to} with YYYY-MM months'));
    }
  }
  if (m.persistent !== undefined) {
    const k = m.persistent;
    if (!isObj(k) || k.file !== 'persistent.json' || typeof k.rule !== 'string' || !k.rule || !(monthNum(k.from) <= monthNum(k.to))) {
      e.push(err('BAD_PERSISTENT', 'persistent', 'persistent must be {file: "persistent.json", from, to, rule} with YYYY-MM months'));
    }
  }
  if (m.excluded !== undefined && !(isObj(m.excluded) && m.excluded.file === 'excluded.json')) {
    e.push(err('BAD_EXCLUDED', 'excluded', 'excluded must be {file: "excluded.json"}'));
  }
  if (m.daily_share !== undefined) {
    const k = m.daily_share;
    if (!isObj(k) || k.file !== 'daily-share.json' || !Number.isInteger(k.min_years) || k.min_years < 2 || !Array.isArray(k.error_days) || k.expected !== 'median') {
      e.push(err('BAD_DAILY_SHARE', 'daily_share', 'daily_share must be {file: "daily-share.json", min_years >= 2, error_days, expected: "median"}'));
    }
  }
  if (m.hotspots !== undefined) {
    const k = m.hotspots;
    if (!isObj(k) || Number.isNaN(monthNum(k.month)) || !Array.isArray(k.tiles) || k.tiles.some((t) => !isTileId(t)) || new Set(k.tiles).size !== k.tiles.length ||
        JSON.stringify(k.fields) !== JSON.stringify(HOTSPOT_FIELDS) || !isCount(k.count)) {
      e.push(err('BAD_HOTSPOTS', 'hotspots', 'hotspots must be {month: YYYY-MM, tiles: [ids], fields: the hotspot columns, count: integer >= 0}'));
    }
  }
  if (!Array.isArray(m.caveats) || m.caveats.some((c) => typeof c !== 'string')) {
    e.push(err('BAD_CAVEATS', 'caveats', 'caveats must be an array of ids'));
  }
  if (m.nrt_months !== undefined) {
    const n = m.nrt_months;
    for (const s of SENSORS) {
      if (!isObj(n) || !Array.isArray(n[s]) || n[s].some((x) => Number.isNaN(monthNum(x)))) {
        e.push(err('BAD_NRT_MONTHS', `nrt_months.${s}`, `nrt_months.${s} must be an array of YYYY-MM`));
      }
    }
  }
  return e;
}

/**
 * Archive version index (root versions.json): an array, newest first, of
 * {dataVersion, generated_at, last_month, nrt_months}; nrt_months is the manifest's per-sensor object or null.
 * @param {unknown} v @returns {{code:string,path:string,message:string}[]}
 */
export function validateVersions(v) {
  if (!Array.isArray(v)) return [err('NOT_ARRAY', '', 'versions must be an array')];
  const e = [];
  const seen = new Set();
  v.forEach((x, i) => {
    const at = `[${i}]`;
    if (!isObj(x)) { e.push(err('NOT_OBJECT', at, 'entry must be an object')); return; }
    if (typeof x.dataVersion !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(x.dataVersion)) e.push(err('BAD_DATA_VERSION', `${at}.dataVersion`, 'dataVersion must be a safe version id'));
    else if (seen.has(x.dataVersion)) e.push(err('DUPLICATE_VERSION', `${at}.dataVersion`, `${x.dataVersion} is listed twice`));
    else seen.add(x.dataVersion);
    if (typeof x.generated_at !== 'string' || Number.isNaN(Date.parse(x.generated_at))) e.push(err('BAD_GENERATED_AT', `${at}.generated_at`, 'generated_at must be an ISO timestamp'));
    if (Number.isNaN(monthNum(x.last_month))) e.push(err('BAD_LAST_MONTH', `${at}.last_month`, 'last_month must be YYYY-MM'));
    if (x.nrt_months !== null && (!isObj(x.nrt_months) || SENSORS.some((s) => !Array.isArray(x.nrt_months[s]) || x.nrt_months[s].some((m) => Number.isNaN(monthNum(m)))))) {
      e.push(err('BAD_NRT_MONTHS', `${at}.nrt_months`, 'nrt_months must be null or an object of YYYY-MM arrays per sensor'));
    }
  });
  return e;
}

const isMonthPair = (v) => Array.isArray(v) && v.length === 2 && !Number.isNaN(monthNum(v[0])) && !Number.isNaN(monthNum(v[1])) && monthNum(v[0]) <= monthNum(v[1]);

/**
 * Outlook manifest (data/outlook/manifest.json) and its hindcast/manifest.json: only the
 * caveat fields the app reads. `median_years` is [from, to] (years of the target month's usual
 * median); `nrt_months` is [first, last] near-real-time input month or null (outlook only).
 * @param {unknown} m @param {{hindcast?: boolean}} [opts]
 */
export function validateOutlookManifest(m, { hindcast = false } = {}) {
  const e = [];
  if (!isObj(m)) return [err('NOT_OBJECT', '', 'manifest must be an object')];
  const y = m.median_years;
  if (!Array.isArray(y) || y.length !== 2 || !y.every((v) => Number.isInteger(v) && v >= 1900 && v <= 2200) || y[0] > y[1]) {
    e.push(err('BAD_MEDIAN_YEARS', 'median_years', 'median_years must be [from, to] years, from <= to'));
  }
  if (!hindcast && m.nrt_months !== null && !isMonthPair(m.nrt_months)) {
    e.push(err('BAD_NRT_MONTHS', 'nrt_months', 'nrt_months must be null or [first, last] as YYYY-MM, first <= last'));
  }
  return e;
}

/**
 * @param {unknown} t tile {cell[], month[], modis[], viirs[], noaa20[]}
 * @param {{manifest?: object, res?: number}} [opts] res 0.1 (default) or 1
 */
export function validateTile(t, { manifest, res = 0.1 } = {}) {
  const e = [];
  if (!isObj(t)) return [err('NOT_OBJECT', '', 'tile must be an object')];
  const cols = ['cell', 'month', 'modis', 'viirs', 'noaa20'];
  let ok = true;
  for (const k of cols) {
    if (!Array.isArray(t[k])) { e.push(err('NOT_ARRAY', k, `${k} must be an array`)); ok = false; }
  }
  if (!ok) return e;
  if (new Set(cols.map((k) => t[k].length)).size > 1) {
    e.push(err('COLUMN_LENGTH_MISMATCH', '', 'cell, month, modis, viirs and noaa20 must have the same length'));
  }
  const per = cellsPerSide(res);
  const span = spanLength(manifest);
  const seen = new Set();
  t.cell.forEach((c, i) => {
    if (!Number.isInteger(c) || c < 0 || c >= per * per) {
      e.push(err('CELL_OUT_OF_RANGE', `cell[${i}]`, `cell must be an integer in 0..${per * per - 1}`));
    }
    const mo = t.month[i];
    if (!Number.isInteger(mo) || mo < 0) {
      e.push(err('BAD_MONTH_INDEX', `month[${i}]`, 'month must be an integer index >= 0'));
    } else if (!Number.isNaN(span) && mo >= span) {
      e.push(err('MONTH_OUT_OF_RANGE', `month[${i}]`, `month ${mo} is outside the manifest span 0..${span - 1}`));
    }
    const key = `${c}:${mo}`;
    if (seen.has(key)) e.push(err('DUPLICATE_ROW', `cell[${i}]`, `cell ${c} month ${mo} appears twice`));
    seen.add(key);
  });
  const m0 = Number.isNaN(span) ? NaN : monthNum(manifest.month0);
  for (const k of SENSORS) {
    const none = !Number.isNaN(m0) && isObj(manifest.coverage) && manifest.coverage[k] === null;
    const cov = none ? [1, 0] // null coverage: no month is inside, every value must be null
      : Number.isNaN(m0) || !isObj(manifest.coverage) || !Array.isArray(manifest.coverage[k]) ? null
        : manifest.coverage[k].map((c) => monthNum(c) - m0);
    t[k].forEach((v, i) => {
      if (v !== null && !isCount(v)) {
        e.push(err('BAD_COUNT', `${k}[${i}]`, `${k} must be an integer >= 0 or null, got ${v}`));
        return;
      }
      const mo = t.month[i];
      if (!cov || !Number.isInteger(mo) || mo < 0 || mo >= span || cov.some(Number.isNaN)) return;
      const inside = mo >= cov[0] && mo <= cov[1];
      if (inside && v === null) {
        e.push(err('NULL_INSIDE_COVERAGE', `${k}[${i}]`, `${k} is null in month ${mo} inside its coverage; use 0 for none detected`));
      } else if (!inside && v !== null) {
        e.push(err('COUNT_OUTSIDE_COVERAGE', `${k}[${i}]`, `${k} has a count in month ${mo} outside its coverage; must be null`));
      }
    });
  }
  return e;
}

/**
 * A raw series flagged `outside-domain` is all null whatever the coverage (domain rule).
 * @param {unknown} s Series {id, unit, start, values, method, comparable, flags?}
 * @param {{manifest?: object}} [opts]
 */
export function validateSeries(s, { manifest } = {}) {
  const e = [];
  if (!isObj(s)) return [err('NOT_OBJECT', '', 'series must be an object')];
  if (!SERIES_IDS.includes(s.id)) e.push(err('BAD_SERIES_ID', 'id', `id must be one of ${SERIES_IDS.join(', ')}`));
  if (s.unit !== 'fire-cell-days') e.push(err('BAD_UNIT', 'unit', 'unit must be "fire-cell-days"'));
  const start = monthNum(s.start);
  if (Number.isNaN(start)) e.push(err('BAD_MONTH', 'start', 'start must be YYYY-MM'));
  if (!isObj(s.method) || typeof s.method.id !== 'string' || typeof s.method.version === 'undefined') {
    e.push(err('BAD_METHOD', 'method', 'method must be {id, version}'));
  }
  if (typeof s.comparable !== 'boolean') e.push(err('BAD_COMPARABLE', 'comparable', 'comparable must be a boolean'));
  if (s.flags !== undefined && !Array.isArray(s.flags)) e.push(err('BAD_FLAGS', 'flags', 'flags must be an array'));
  if (s.id === 'anomaly' && Array.isArray(s.flags) && Array.isArray(s.values)
    && (s.flags.length !== s.values.length || s.flags.some((f) => typeof f !== 'boolean'))) {
    e.push(err('BAD_FLAGS', 'flags', 'anomaly flags must be booleans, one per value'));
  }
  if (s.id === 'anomaly' && s.confirmedBy !== undefined && Array.isArray(s.values)
    && (!Array.isArray(s.confirmedBy) || s.confirmedBy.length !== s.values.length
      || s.confirmedBy.some((c) => c !== null && c !== 'modis' && c !== 'viirs'))) {
    e.push(err('BAD_CONFIRMED_BY', 'confirmedBy', "anomaly confirmedBy must be 'modis', 'viirs' or null per value"));
  }
  if (s.id === 'anomaly' && s.labels !== undefined && Array.isArray(s.values)
    && (!Array.isArray(s.labels) || s.labels.length !== s.values.length
      || s.labels.some((l) => !Array.isArray(l) || l.some((t) => typeof t !== 'string')))) {
    e.push(err('BAD_LABELS', 'labels', 'anomaly labels must be a string array per value'));
  }
  if (!Array.isArray(s.values)) {
    e.push(err('NOT_ARRAY', 'values', 'values must be an array'));
    return e;
  }
  const rawCount = s.id === 'modis' || s.id === 'viirs';
  s.values.forEach((v, i) => {
    if (v === null) return;
    if (rawCount ? !isCount(v) : typeof v !== 'number' || !Number.isFinite(v)) {
      e.push(err('BAD_VALUE', `values[${i}]`, rawCount
        ? `${s.id} values must be integers >= 0 or null, got ${v}`
        : `values must be finite numbers or null, got ${v}`));
    }
  });
  if (Array.isArray(s.flags) && s.flags.some((f) => f?.flag === 'outside-domain')) {
    s.values.forEach((v, i) => {
      if (v !== null) e.push(err('VALUE_OUTSIDE_DOMAIN', `values[${i}]`, `a series flagged outside-domain must be all null, got ${v}`));
    });
  }
  const span = spanLength(manifest);
  if (!Number.isNaN(span) && !Number.isNaN(start) && s.id !== 'live') {
    const first = start - monthNum(manifest.month0);
    if (first < 0 || first + s.values.length > span) {
      e.push(err('MONTH_OUT_OF_RANGE', 'start', `series months ${first}..${first + s.values.length - 1} fall outside the manifest span 0..${span - 1}`));
    }
    const outside = Array.isArray(s.flags) && s.flags.some((f) => f?.flag === 'outside-domain'); // all null by the domain rule
    const cov = outside ? null : rawCount && isObj(manifest.coverage) && manifest.coverage[s.id] === null ? [1, 0]
      : rawCount && isObj(manifest.coverage) && Array.isArray(manifest.coverage[s.id])
        ? manifest.coverage[s.id].map((c) => monthNum(c) - monthNum(manifest.month0)) : null;
    if (cov && !cov.some(Number.isNaN)) {
      s.values.forEach((v, i) => {
        const mo = first + i;
        if (mo < 0 || mo >= span || (v !== null && !isCount(v))) return;
        const inside = mo >= cov[0] && mo <= cov[1];
        if (inside && v === null) {
          e.push(err('NULL_INSIDE_COVERAGE', `values[${i}]`, `${s.id} is null in month ${mo} inside its coverage; use 0 for none detected`));
        } else if (!inside && v !== null) {
          e.push(err('COUNT_OUTSIDE_COVERAGE', `values[${i}]`, `${s.id} has a count in month ${mo} outside its coverage; must be null`));
        }
      });
    }
  }
  return e;
}

/**
 * @param {unknown} c CalendarCell {year, month, value, status, estimated, flags?, median?, rank?}
 * @param {{manifest?: object}} [opts]
 */
export function validateCalendarCell(c, { manifest } = {}) {
  const e = [];
  if (!isObj(c)) return [err('NOT_OBJECT', '', 'calendar cell must be an object')];
  if (!Number.isInteger(c.year)) e.push(err('BAD_YEAR', 'year', 'year must be an integer'));
  if (!Number.isInteger(c.month) || c.month < 1 || c.month > 12) e.push(err('BAD_MONTH', 'month', 'month must be an integer 1..12'));
  if (c.value !== null && (typeof c.value !== 'number' || !Number.isFinite(c.value) || c.value < 0)) {
    e.push(err('BAD_VALUE', 'value', 'value must be a number >= 0 or null'));
  }
  if (!STATUSES.includes(c.status)) {
    e.push(err('BAD_STATUS', 'status', `status must be one of ${STATUSES.join(', ')}`));
  } else if (c.status === 'no-data' && c.value !== null) {
    e.push(err('STATUS_VALUE_MISMATCH', 'value', 'no-data cells must have value null'));
  } else if ((c.status === 'observed' || c.status === 'harmonized') && c.value === null) {
    e.push(err('STATUS_VALUE_MISMATCH', 'value', `${c.status} cells must have a value (0 means none detected)`));
  }
  if (typeof c.estimated !== 'boolean') e.push(err('BAD_ESTIMATED', 'estimated', 'estimated must be a boolean'));
  if (c.flags !== undefined && (!Array.isArray(c.flags) || c.flags.some((f) => typeof f !== 'string'))) {
    e.push(err('BAD_FLAGS', 'flags', 'flags must be an array of flag ids'));
  }
  for (const k of ['median', 'rank']) {
    if (c[k] !== undefined && c[k] !== null && (typeof c[k] !== 'number' || !Number.isFinite(c[k]))) {
      e.push(err('BAD_VALUE', k, `${k} must be a finite number or null`));
    }
  }
  const span = spanLength(manifest);
  if (!Number.isNaN(span) && Number.isInteger(c.year) && Number.isInteger(c.month)) {
    const idx = c.year * 12 + c.month - 1 - monthNum(manifest.month0);
    if (idx < 0 || idx >= span) {
      e.push(err('MONTH_OUT_OF_RANGE', 'month', `${c.year}-${String(c.month).padStart(2, '0')} is outside the manifest span`));
    }
  }
  return e;
}

/**
 * Validate domain.json: `{rows: {latIdx: [[c0, c1], ...]}}`, latIdx 0..1799 (0 = lat -90),
 * runs of 0.1 deg columns 0..3599 (0 = lon -180), inclusive, sorted, non-overlapping and not
 * touching (canonical), no empty rows.
 * @param {unknown} d
 */
export function validateDomain(d) {
  if (!isObj(d) || !isObj(d.rows)) return [err('NOT_OBJECT', '', 'domain must be {rows: {latIdx: runs}}')];
  const e = [];
  for (const [k, runs] of Object.entries(d.rows)) {
    const j = Number(k);
    if (!/^(0|[1-9]\d*)$/.test(k) || j > 1799) e.push(err('BAD_ROW', `rows.${k}`, 'row key must be an integer 0..1799'));
    if (!Array.isArray(runs) || runs.length === 0) {
      e.push(err('BAD_RUNS', `rows.${k}`, 'a row must be a non-empty array of [c0, c1]'));
      continue;
    }
    let prev = -2;
    runs.forEach((r, i) => {
      const ok = Array.isArray(r) && r.length === 2 && r.every((c) => Number.isInteger(c) && c >= 0 && c <= 3599) && r[0] <= r[1];
      if (!ok) e.push(err('BAD_RUNS', `rows.${k}[${i}]`, 'a run must be [c0, c1] with 0 <= c0 <= c1 <= 3599'));
      else if (r[0] <= prev + 1) e.push(err('RUNS_NOT_CANONICAL', `rows.${k}[${i}]`, 'runs must be sorted, non-overlapping and not touching'));
      if (ok) prev = r[1];
    });
  }
  return e;
}

/** Region id: ISO 3166-2 code, also the file name under regions/ (core/regions.js). */
export const REGION_ID = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;

/**
 * regions/<id>.json (core/regions.js): a region's mask, `{id, res, bbox, rows}`. Rows are the
 * domain.json encoding at 0.1 deg indexes.
 * @returns {{code: string, path: string, message: string}[]}
 */
export function validateRegionMask(m) {
  if (!isObj(m)) return [err('NOT_OBJECT', '', 'region mask must be an object')];
  const e = [];
  if (typeof m.id !== 'string' || !REGION_ID.test(m.id)) e.push(err('BAD_FIELD', 'id', 'id must be an ISO 3166-2 code such as BR-MT'));
  if (m.res !== 0.1) e.push(err('BAD_FIELD', 'res', 'res must be 0.1'));
  const b = m.bbox;
  if (!Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite) || b[0] < -180 || b[2] > 180 || b[1] < -90 || b[3] > 90 || b[2] <= b[0] || b[3] <= b[1]) {
    e.push(err('BAD_FIELD', 'bbox', 'bbox must be [west, south, east, north] with west < east and south < north'));
  }
  e.push(...validateDomain(m));
  return e;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Days since 1970-01-01 of a real "YYYY-MM-DD", or NaN. */
function dayNum(s) {
  if (typeof s !== 'string' || !DAY_RE.test(s)) return NaN;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s ? t / 864e5 : NaN;
}

/** Number of days in a live manifest span, or NaN. */
function liveSpan(m) {
  if (!isObj(m)) return NaN;
  const n = dayNum(m.last_day) - dayNum(m.day0) + 1;
  return n >= 1 ? n : NaN;
}

/**
 * Live manifest (data/live/manifest.json, docs/roadmap.md M3-K1): daily, per-sensor day coverage,
 * fetch time and source files.
 * @param {unknown} m @returns {{code:string,path:string,message:string}[]}
 */
export function validateLiveManifest(m) {
  const e = [];
  if (!isObj(m)) return [err('NOT_OBJECT', '', 'live manifest must be an object')];
  if (m.schema !== 1) e.push(err('BAD_SCHEMA_VERSION', 'schema', 'schema must be 1'));
  if (m.kind !== 'live') e.push(err('BAD_KIND', 'kind', 'kind must be "live"'));
  if (m.granularity !== 'day') e.push(err('BAD_GRANULARITY', 'granularity', 'granularity must be "day"'));
  for (const k of ['base_url', 'citation']) {
    if (typeof m[k] !== 'string' || m[k] === '') e.push(err('BAD_STRING', k, `${k} must be a non-empty string`));
  }
  if (typeof m.fetched_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(m.fetched_at) || Number.isNaN(Date.parse(m.fetched_at))) {
    e.push(err('BAD_FETCHED_AT', 'fetched_at', 'fetched_at must be an ISO 8601 UTC time ending in Z'));
  }
  if (!isObj(m.grid) || m.grid.res !== 0.1 || m.grid.tile_deg !== 10) e.push(err('BAD_GRID', 'grid', 'grid must be {res: 0.1, tile_deg: 10}'));
  const [d0, d1] = [dayNum(m.day0), dayNum(m.last_day)];
  if (Number.isNaN(d0)) e.push(err('BAD_DAY', 'day0', 'day0 must be a real YYYY-MM-DD'));
  if (Number.isNaN(d1)) e.push(err('BAD_DAY', 'last_day', 'last_day must be a real YYYY-MM-DD'));
  if (!Number.isNaN(d0) && !Number.isNaN(d1) && d1 < d0) e.push(err('DAY_ORDER', 'last_day', 'last_day must not precede day0'));
  const inSpan = (d) => !Number.isNaN(d0) && !Number.isNaN(d1) && d >= d0 && d <= d1;
  if (!isObj(m.coverage)) e.push(err('NOT_OBJECT', 'coverage', 'coverage must be an object'));
  else {
    for (const s of SENSORS) {
      const c = m.coverage[s];
      if (c === null) continue;
      const [a, b] = Array.isArray(c) ? c.map(dayNum) : [NaN, NaN];
      if (!Array.isArray(c) || c.length !== 2 || Number.isNaN(a) || Number.isNaN(b) || a > b) {
        e.push(err('BAD_COVERAGE', `coverage.${s}`, 'coverage must be null or [first, last] days'));
      } else if (!inSpan(a) || !inSpan(b)) e.push(err('COVERAGE_OUT_OF_SPAN', `coverage.${s}`, 'coverage must lie within day0..last_day'));
    }
  }
  if (!isObj(m.partial_days)) e.push(err('NOT_OBJECT', 'partial_days', 'partial_days must be an object'));
  else {
    for (const s of SENSORS) {
      const p = m.partial_days[s];
      if (!Array.isArray(p) || p.some((d) => !inSpan(dayNum(d)))) e.push(err('BAD_PARTIAL_DAYS', `partial_days.${s}`, 'partial_days must list days within day0..last_day'));
    }
  }
  if (!Array.isArray(m.sources) || m.sources.length === 0 || m.sources.some((s) => !isObj(s) || typeof s.file !== 'string' || s.file === '')) {
    e.push(err('BAD_SOURCES', 'sources', 'sources must be a non-empty list of {file, ...}'));
  }
  if (!Array.isArray(m.tiles) || m.tiles.some((t) => !isTileId(t))) e.push(err('BAD_TILES', 'tiles', 'tiles must be a list of tile ids'));
  return e;
}

/**
 * Live tile {cell[], day[], modis[], viirs[], noaa20[]}; `day` counts from the manifest day0.
 * Same null rule as the archive: null outside a sensor's day coverage, a count inside it.
 * @param {unknown} t @param {{manifest?: object}} [opts]
 */
export function validateLiveTile(t, { manifest } = {}) {
  const e = [];
  if (!isObj(t)) return [err('NOT_OBJECT', '', 'tile must be an object')];
  const cols = ['cell', 'day', ...SENSORS];
  for (const k of cols) if (!Array.isArray(t[k])) e.push(err('NOT_ARRAY', k, `${k} must be an array`));
  if (e.length) return e;
  if (new Set(cols.map((k) => t[k].length)).size > 1) e.push(err('COLUMN_LENGTH_MISMATCH', '', 'cell, day, modis, viirs and noaa20 must have the same length'));
  const per = cellsPerSide(0.1);
  const span = liveSpan(manifest);
  const seen = new Set();
  t.cell.forEach((c, i) => {
    if (!Number.isInteger(c) || c < 0 || c >= per * per) e.push(err('CELL_OUT_OF_RANGE', `cell[${i}]`, `cell must be an integer in 0..${per * per - 1}`));
    const d = t.day[i];
    if (!Number.isInteger(d) || d < 0) e.push(err('BAD_DAY_INDEX', `day[${i}]`, 'day must be an integer index >= 0'));
    else if (!Number.isNaN(span) && d >= span) e.push(err('DAY_OUT_OF_RANGE', `day[${i}]`, `day ${d} is outside the manifest span 0..${span - 1}`));
    if (seen.has(`${c}:${d}`)) e.push(err('DUPLICATE_ROW', `cell[${i}]`, `cell ${c} day ${d} appears twice`));
    seen.add(`${c}:${d}`);
  });
  const d0 = Number.isNaN(span) ? NaN : dayNum(manifest.day0);
  const partial = new Set();
  if (!Number.isNaN(d0) && isObj(manifest.partial_days)) {
    for (const k of SENSORS) for (const x of manifest.partial_days[k] ?? []) partial.add(`${k}:${dayNum(x) - d0}`);
  }
  for (const k of SENSORS) {
    const c = Number.isNaN(d0) || !isObj(manifest.coverage) ? undefined : manifest.coverage[k];
    const cov = c === null ? [1, 0] : Array.isArray(c) ? c.map((x) => dayNum(x) - d0) : null;
    t[k].forEach((v, i) => {
      if (v !== null && !isCount(v)) { e.push(err('BAD_COUNT', `${k}[${i}]`, `${k} must be an integer >= 0 or null, got ${v}`)); return; }
      const d = t.day[i];
      if (!cov || !Number.isInteger(d) || d < 0 || d >= span || cov.some(Number.isNaN)) return;
      const inside = d >= cov[0] && d <= cov[1];
      const part = partial.has(`${k}:${d}`);
      if (part && v !== null) e.push(err('COUNT_ON_PARTIAL_DAY', `${k}[${i}]`, `${k} has a count on partial day ${d}; must be null`));
      else if (part) return;
      else if (inside && v === null) e.push(err('NULL_INSIDE_COVERAGE', `${k}[${i}]`, `${k} is null on day ${d} inside its coverage; use 0 for none detected`));
      else if (!inside && v !== null) e.push(err('COUNT_OUTSIDE_COVERAGE', `${k}[${i}]`, `${k} has a count on day ${d} outside its coverage; must be null`));
    });
  }
  return e;
}

/**
 * masked.json (pipeline/masked.js): S-NPP fire-cell-days the archive static-source mask removed, per
 * cell, at 0.1 deg and 1 deg. Cells are [x, y, count] with x = floor((lon + 180) / res), y = floor((lat + 90) / res).
 * @param {unknown} o
 */
export function validateMasked(o) {
  if (!isObj(o)) return [err('NOT_OBJECT', '', 'masked must be an object')];
  const e = [];
  if (o.schema !== 1) e.push(err('BAD_SCHEMA', 'schema', 'schema must be 1'));
  if (typeof o.dataVersion !== 'string' || !o.dataVersion) e.push(err('BAD_FIELD', 'dataVersion', 'dataVersion must be a non-empty string'));
  if (o.sensor !== 'viirs') e.push(err('BAD_FIELD', 'sensor', 'sensor must be viirs'));
  if (o.unit !== 'fire-cell-days') e.push(err('BAD_FIELD', 'unit', 'unit must be fire-cell-days'));
  if (!(monthNum(o.from) <= monthNum(o.to))) e.push(err('BAD_FIELD', 'from', 'from and to must be YYYY-MM, from <= to'));
  const sums = {};
  for (const [k, res] of [['fine', 0.1], ['coarse', 1]]) {
    const lv = o[k];
    if (!isObj(lv) || lv.res !== res || !Array.isArray(lv.cells)) {
      e.push(err('BAD_LEVEL', k, `${k} must be {res: ${res}, cells: [...]}`));
      continue;
    }
    const nx = 360 / res;
    const ny = 180 / res;
    const seen = new Set();
    let sum = 0;
    lv.cells.forEach((c, i) => {
      const ok = Array.isArray(c) && c.length === 3 && Number.isInteger(c[0]) && c[0] >= 0 && c[0] < nx && Number.isInteger(c[1]) && c[1] >= 0 && c[1] < ny && isCount(c[2]) && c[2] > 0;
      if (!ok) e.push(err('BAD_CELL', `${k}.cells[${i}]`, 'a cell must be [x, y, count] inside the grid with count > 0'));
      else if (seen.has(c[1] * nx + c[0])) e.push(err('DUPLICATE_CELL', `${k}.cells[${i}]`, 'each cell appears once'));
      else {
        seen.add(c[1] * nx + c[0]);
        sum += c[2];
      }
    });
    sums[k] = sum;
  }
  if (sums.fine !== undefined && sums.coarse !== undefined && sums.fine !== sums.coarse) {
    e.push(err('LEVEL_MISMATCH', 'coarse', 'the coarse level must sum the fine level'));
  }
  return e;
}

/**
 * persistent.json (pipeline/persistent.js, gate V10 rule P): flagged 0.1 deg cells with their
 * fire-cell-days over the 12-month window, in the per-month `series` ('viirs', 'noaa20' or null).
 * Cells are [x, y, count] as in masked.json, optionally [x, y, count, since] (gate V12 claim C: the last month of
 * the window of the build that first flagged the cell; the set is sticky). `carried` counts cells kept only
 * because an earlier build flagged them.
 * @param {unknown} o
 */
export function validatePersistent(o) {
  if (!isObj(o)) return [err('NOT_OBJECT', '', 'persistent must be an object')];
  const e = [];
  if (o.schema !== 1) e.push(err('BAD_SCHEMA', 'schema', 'schema must be 1'));
  if (typeof o.dataVersion !== 'string' || !o.dataVersion) e.push(err('BAD_FIELD', 'dataVersion', 'dataVersion must be a non-empty string'));
  if (o.unit !== 'fire-cell-days') e.push(err('BAD_FIELD', 'unit', 'unit must be fire-cell-days'));
  if (typeof o.rule !== 'string' || !o.rule) e.push(err('BAD_FIELD', 'rule', 'rule must be a non-empty string'));
  const span = monthNum(o.to) - monthNum(o.from);
  if (!(span === 11)) e.push(err('BAD_FIELD', 'from', 'from and to must be YYYY-MM, 12 months apart inclusive'));
  if (!Array.isArray(o.series) || o.series.length !== 12 || o.series.some((s) => s !== null && s !== 'viirs' && s !== 'noaa20')) {
    e.push(err('BAD_FIELD', 'series', 'series must hold 12 entries of viirs, noaa20 or null'));
  }
  if (o.carried !== undefined && !isCount(o.carried)) e.push(err('BAD_FIELD', 'carried', 'carried must be a non-negative integer'));
  if (!Array.isArray(o.cells)) return [...e, err('BAD_FIELD', 'cells', 'cells must be an array')];
  const seen = new Set();
  o.cells.forEach((c, i) => {
    const ok = Array.isArray(c) && (c.length === 3 || (c.length === 4 && !Number.isNaN(monthNum(c[3])))) && Number.isInteger(c[0]) && c[0] >= 0 && c[0] < 3600 && Number.isInteger(c[1]) && c[1] >= 0 && c[1] < 1800 && isCount(c[2]);
    if (!ok) e.push(err('BAD_CELL', `cells[${i}]`, 'a cell must be [x, y, count] or [x, y, count, since] inside the grid with a non-negative integer count and a YYYY-MM since'));
    else if (seen.has(c[1] * 3600 + c[0])) e.push(err('DUPLICATE_CELL', `cells[${i}]`, 'each cell appears once'));
    else seen.add(c[1] * 3600 + c[0]);
  });
  return e;
}

/**
 * excluded.json (pipeline/excluded.js, gate V12 claim C): per 1 deg cell `[cx, cy, n, {sensor: [[month, count]]}]`
 * with n >= 1 block cells in it, months as indexes from `month0` inside `months`, and `world`, one count per month for
 * each sensor. With `manifest` it also checks the version and the span.
 * @param {unknown} o @param {{manifest?: object}} [ctx]
 */
export function validateExcluded(o, { manifest } = {}) {
  if (!isObj(o)) return [err('NOT_OBJECT', '', 'excluded must be an object')];
  const e = [];
  if (o.schema !== 1) e.push(err('BAD_SCHEMA', 'schema', 'schema must be 1'));
  if (typeof o.dataVersion !== 'string' || !o.dataVersion) e.push(err('BAD_FIELD', 'dataVersion', 'dataVersion must be a non-empty string'));
  else if (manifest && o.dataVersion !== manifest.dataVersion) e.push(err('VERSION_MISMATCH', 'dataVersion', 'dataVersion must match the manifest'));
  if (o.unit !== 'fire-cell-days') e.push(err('BAD_FIELD', 'unit', 'unit must be fire-cell-days'));
  if (Number.isNaN(monthNum(o.month0))) e.push(err('BAD_MONTH', 'month0', 'month0 must be YYYY-MM'));
  if (!Number.isInteger(o.months) || o.months < 1) return [...e, err('BAD_FIELD', 'months', 'months must be a positive integer')];
  if (manifest && (o.month0 !== manifest.month0 || o.months !== monthNum(manifest.last_month) - monthNum(manifest.month0) + 1)) {
    e.push(err('BAD_FIELD', 'months', 'month0 and months must match the manifest span'));
  }
  const sensors = ['modis', 'viirs', 'noaa20'];
  if (!isObj(o.world) || sensors.some((s) => !Array.isArray(o.world[s]) || o.world[s].length !== o.months || !o.world[s].every(isCount))) {
    e.push(err('BAD_FIELD', 'world', 'world must hold one count per month for modis, viirs and noaa20'));
  }
  if (!Array.isArray(o.cells)) return [...e, err('BAD_FIELD', 'cells', 'cells must be an array')];
  const seen = new Set();
  o.cells.forEach((c, i) => {
    const ok = Array.isArray(c) && c.length === 4 && Number.isInteger(c[0]) && c[0] >= 0 && c[0] < 360 && Number.isInteger(c[1]) && c[1] >= 0 && c[1] < 180
      && Number.isInteger(c[2]) && c[2] >= 1 && c[2] <= 100 && isObj(c[3]) && Object.entries(c[3]).every(([s, rows]) => sensors.includes(s) && Array.isArray(rows)
        && rows.every((r) => Array.isArray(r) && r.length === 2 && Number.isInteger(r[0]) && r[0] >= 0 && r[0] < o.months && isCount(r[1])));
    if (!ok) e.push(err('BAD_CELL', `cells[${i}]`, 'a cell must be [cx, cy, n, {sensor: [[month, count]]}] inside the 1 deg grid'));
    else if (seen.has(c[1] * 360 + c[0])) e.push(err('DUPLICATE_CELL', `cells[${i}]`, 'each cell appears once'));
    else seen.add(c[1] * 360 + c[0]);
  });
  return e;
}

/**
 * daily-share.json (pipeline/tile-share.js, gate V12 claim B): per tile id, 12 calendar months (January first),
 * each null or {n years >= min_years, exp expected fire-cell-days, s: 31 cumulative shares in 0..1 that never
 * fall, e: one median |error| (>= 0, or null) per error_days entry}.
 * @param {unknown} o
 */
export function validateDailyShare(o) {
  if (!isObj(o)) return [err('NOT_OBJECT', '', 'daily share must be an object')];
  const e = [];
  if (o.schema !== 1) e.push(err('BAD_SCHEMA', 'schema', 'schema must be 1'));
  if (typeof o.dataVersion !== 'string' || !o.dataVersion) e.push(err('BAD_FIELD', 'dataVersion', 'dataVersion must be a non-empty string'));
  if (o.unit !== 'fire-cell-days') e.push(err('BAD_FIELD', 'unit', 'unit must be fire-cell-days'));
  if (o.sensor !== 'viirs') e.push(err('BAD_FIELD', 'sensor', 'sensor must be viirs'));
  if (o.expected !== 'median') e.push(err('BAD_FIELD', 'expected', 'expected must be median'));
  if (!Number.isInteger(o.min_years) || o.min_years < 2) e.push(err('BAD_FIELD', 'min_years', 'min_years must be an integer >= 2'));
  const days = o.error_days;
  if (!Array.isArray(days) || !days.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 31)) {
    return [...e, err('BAD_FIELD', 'error_days', 'error_days must be a non-empty array of days of the month')];
  }
  if (!isObj(o.tiles)) return [...e, err('BAD_FIELD', 'tiles', 'tiles must be an object')];
  const frac = (v) => typeof v === 'number' && v >= 0 && v <= 1;
  for (const [id, rows] of Object.entries(o.tiles)) {
    if (!isTileId(id) || !Array.isArray(rows) || rows.length !== 12) { e.push(err('BAD_TILE', `tiles.${id}`, 'a tile is a tile id with 12 months')); continue; }
    rows.forEach((r, m) => {
      if (r === null) return;
      const at = `tiles.${id}[${m}]`;
      const ok = isObj(r) && Number.isInteger(r.n) && r.n >= o.min_years && typeof r.exp === 'number' && r.exp >= 0 &&
        Array.isArray(r.s) && r.s.length === 31 && r.s.every((v, i) => frac(v) && (i === 0 || v >= r.s[i - 1])) && r.s[30] === 1 &&
        Array.isArray(r.e) && r.e.length === days.length && r.e.every((v) => v === null || (typeof v === 'number' && v >= 0));
      if (!ok) e.push(err('BAD_MONTH', at, 'a month is null or {n >= min_years, exp, s: 31 rising shares ending at 1, e: one error per error_days}'));
    });
  }
  return e;
}

/**
 * hotspots/x{tx}y{ty}.json (pipeline/hotspots.js): the individual FIRMS detections of one month inside
 * one 10 deg tile, as `rows` of the `fields` columns. Raw rows: the static-source mask is not applied.
 * With `tile` and `manifest` it also checks each row lies in the tile and the month matches the manifest block.
 * @param {unknown} h @param {{tile?: string, manifest?: object}} [ctx]
 */
export function validateHotspots(h, { tile, manifest } = {}) {
  if (!isObj(h)) return [err('NOT_OBJECT', '', 'hotspots must be an object')];
  const e = [];
  if (h.schema !== 1) e.push(err('BAD_SCHEMA', 'schema', 'schema must be 1'));
  if (Number.isNaN(monthNum(h.month))) e.push(err('BAD_MONTH', 'month', 'month must be YYYY-MM'));
  else if (manifest?.hotspots && manifest.hotspots.month !== h.month) e.push(err('MONTH_MISMATCH', 'month', 'month must equal manifest.hotspots.month'));
  if (JSON.stringify(h.fields) !== JSON.stringify(HOTSPOT_FIELDS)) {
    return [...e, err('BAD_FIELDS', 'fields', `fields must be ${HOTSPOT_FIELDS.join(',')}`)];
  }
  if (!Array.isArray(h.rows)) return [...e, err('BAD_ROWS', 'rows', 'rows must be an array')];
  const box = tile ? (() => { const { tx, ty } = parseTileId(tile); return [tx * 10 - 180, ty * 10 - 90]; })() : null;
  for (let i = 0; i < h.rows.length && e.length < 20; i++) {
    const r = h.rows[i];
    const at = `rows[${i}]`;
    if (!Array.isArray(r) || r.length !== HOTSPOT_FIELDS.length) { e.push(err('BAD_ROW', at, `a row must have ${HOTSPOT_FIELDS.length} values`)); continue; }
    const [lat, lon, date, time, sensor, sat, conf, frp, dn, type, product] = r;
    if (!(typeof lat === 'number' && lat >= -90 && lat <= 90)) e.push(err('BAD_LAT', at, 'latitude must be a number in -90..90'));
    else if (!(typeof lon === 'number' && lon >= -180 && lon <= 180)) e.push(err('BAD_LON', at, 'longitude must be a number in -180..180'));
    else if (box && !((lon >= box[0] && lon <= box[0] + 10 || (lon === 180 && box[0] === -180)) && lat >= box[1] && lat <= box[1] + 10)) e.push(err('OUTSIDE_TILE', at, 'the row lies outside its tile'));
    if (typeof date !== 'string' || !date.startsWith(`${h.month}-`) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) e.push(err('BAD_DATE', at, 'acq_date must be a YYYY-MM-DD day of the month'));
    if (typeof time !== 'string' || !/^([01]\d|2[0-3])[0-5]\d$/.test(time)) e.push(err('BAD_TIME', at, 'acq_time must be HHMM'));
    if (!SENSORS.includes(sensor)) e.push(err('BAD_SENSOR', at, 'sensor must be modis, viirs or noaa20'));
    if (!HOTSPOT_SATELLITES.includes(sat)) e.push(err('BAD_SATELLITE', at, 'satellite must be Terra, Aqua, SNPP or NOAA20'));
    if (conf !== null && typeof conf !== 'string' && !(typeof conf === 'number' && Number.isFinite(conf))) e.push(err('BAD_CONFIDENCE', at, 'confidence must be a number, a string or null'));
    if (frp !== null && !(typeof frp === 'number' && frp >= 0)) e.push(err('BAD_FRP', at, 'frp must be a number >= 0 or null'));
    if (dn !== null && dn !== 'D' && dn !== 'N') e.push(err('BAD_DAYNIGHT', at, 'daynight must be D, N or null'));
    if (type !== null && !isCount(type)) e.push(err('BAD_TYPE', at, 'type must be an integer >= 0 or null'));
    if (product !== 'SP' && product !== 'NRT') e.push(err('BAD_PRODUCT', at, 'product must be SP or NRT'));
  }
  return e;
}

/**
 * overview.json (pipeline/overview.js): one VIIRS sensor's fire-cell-days per 1 deg cell over one
 * full year, and ranked hotspots. cells are [west, south, value] with integer degrees.
 * @param {unknown} o
 */
export function validateOverview(o) {
  if (!isObj(o)) return [err('NOT_OBJECT', '', 'overview must be an object')];
  const e = [];
  if (o.schema !== 1) e.push(err('BAD_SCHEMA', 'schema', 'schema must be 1'));
  if (typeof o.dataVersion !== 'string' || !o.dataVersion) e.push(err('BAD_FIELD', 'dataVersion', 'dataVersion must be a non-empty string'));
  const r = o.region;
  if (r !== null && !(isObj(r) && typeof r.id === 'string' && r.id && typeof r.name === 'string' && r.name)) {
    e.push(err('BAD_FIELD', 'region', 'region must be null or {id, name} non-empty strings'));
  }
  if (!['viirs', 'noaa20'].includes(o.sensor)) e.push(err('BAD_FIELD', 'sensor', 'sensor must be viirs or noaa20'));
  if (!Number.isInteger(o.year) || o.year < 2000) e.push(err('BAD_FIELD', 'year', 'year must be an integer from 2000'));
  if (o.res !== 1) e.push(err('BAD_FIELD', 'res', 'res must be 1'));
  if (o.unit !== 'fire-cell-days') e.push(err('BAD_FIELD', 'unit', 'unit must be fire-cell-days'));
  if (!Array.isArray(o.partial_months) || !o.partial_months.every((m) => !Number.isNaN(monthNum(m)) && m.startsWith(`${o.year}-`))) {
    e.push(err('BAD_FIELD', 'partial_months', 'partial_months must be YYYY-MM strings of the overview year'));
  }
  const isW = (v) => Number.isInteger(v) && v >= -180 && v <= 179;
  const isS = (v) => Number.isInteger(v) && v >= -90 && v <= 89;
  if (!Array.isArray(o.cells)) e.push(err('BAD_FIELD', 'cells', 'cells must be an array'));
  else {
    const seen = new Set();
    o.cells.forEach((c, i) => {
      if (!Array.isArray(c) || c.length !== 3 || !isW(c[0]) || !isS(c[1]) || !isCount(c[2])) {
        e.push(err('BAD_CELL', `cells[${i}]`, 'a cell must be [west, south, count] with integer degrees and a count >= 0'));
      } else if (seen.has(`${c[0]},${c[1]}`)) e.push(err('DUPLICATE_CELL', `cells[${i}]`, 'each cell appears once'));
      else seen.add(`${c[0]},${c[1]}`);
    });
  }
  if (o.countries !== undefined) {
    if (!Array.isArray(o.countries)) e.push(err('BAD_FIELD', 'countries', 'countries must be an array'));
    else {
      let prev = Infinity;
      o.countries.forEach((c, i) => {
        const b = c?.bbox;
        const ok = isObj(c) && typeof c.country === 'string' && c.country !== '' && isCount(c.value) && c.value > 0 && c.value <= prev
          && Array.isArray(b) && b.length === 4 && isW(b[0]) && isS(b[1]) && b[2] > b[0] && b[3] > b[1] && b[2] <= 180 && b[3] <= 90
          && Array.isArray(c.top) && c.top.every((h) => isObj(h) && Array.isArray(h.bbox) && h.bbox.length === 4 && isCount(h.value) && h.value > 0);
        if (!ok) e.push(err('BAD_COUNTRY', `countries[${i}]`, 'a country must be {country, value > 0, bbox, top}, ranked by value'));
        else prev = c.value;
      });
    }
  }
  if (o.regions !== undefined) {
    if (!Array.isArray(o.regions)) e.push(err('BAD_FIELD', 'regions', 'regions must be an array'));
    else {
      let prev = Infinity;
      const ids = new Set();
      o.regions.forEach((r, i) => {
        const b = r?.bbox;
        const ok = isObj(r) && REGION_ID.test(r.id) && typeof r.name === 'string' && r.name !== '' && typeof r.country === 'string'
          && isCount(r.value) && r.value > 0 && isCount(r.cells) && r.cells > 0 && r.res === 0.1 && Number.isFinite(r.area_km2) && r.area_km2 > 0
          && Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[0] >= -180 && b[2] <= 180 && b[1] >= -90 && b[3] <= 90 && b[2] > b[0] && b[3] > b[1];
        if (!ok) e.push(err('BAD_REGION', `regions[${i}]`, 'a region must be {id (ISO 3166-2), name, country, value > 0, cells > 0, area_km2 > 0, res 0.1, bbox}'));
        else if (ids.has(r.id)) e.push(err('DUPLICATE_REGION', `regions[${i}]`, 'each region appears once'));
        else if (r.value > prev) e.push(err('REGIONS_NOT_RANKED', `regions[${i}]`, 'regions must be sorted by value, highest first'));
        if (ok) { prev = r.value; ids.add(r.id); }
      });
    }
  }
  if (!Array.isArray(o.hotspots)) e.push(err('BAD_FIELD', 'hotspots', 'hotspots must be an array'));
  else {
    let prev = Infinity;
    o.hotspots.forEach((h, i) => {
      const b = h?.bbox;
      const ok = isObj(h) && Array.isArray(b) && b.length === 4 && isW(b[0]) && isS(b[1]) && b[2] === b[0] + 1 && b[3] === b[1] + 1 && isCount(h.value) && h.value > 0;
      const p = h?.place;
      const placeOk = p === undefined || (isObj(p) && typeof p.country === 'string' && p.country !== '' && (p.state === null || (typeof p.state === 'string' && p.state !== '')));
      if (!ok) e.push(err('BAD_HOTSPOT', `hotspots[${i}]`, 'a hotspot must be {bbox: one 1 deg cell, value > 0}'));
      else if (!placeOk) e.push(err('BAD_PLACE', `hotspots[${i}].place`, 'place must be {country, state} with state a name or null'));
      else if (h.value > prev) e.push(err('HOTSPOTS_NOT_RANKED', `hotspots[${i}]`, 'hotspots must be sorted by value, highest first'));
      if (ok) prev = h.value;
    });
  }
  return e;
}

/**
 * places.json (pipeline/gazetteer.js): names the area field suggests, each with the bbox it opens.
 * bbox may cross the antimeridian (west > east).
 * @param {unknown} p
 */
export function validatePlaces(p) {
  if (!isObj(p)) return [err('NOT_OBJECT', '', 'places must be an object')];
  const e = [];
  if (p.schema !== 1) e.push(err('BAD_SCHEMA', 'schema', 'schema must be 1'));
  if (!isObj(p.source) || typeof p.source.id !== 'string' || typeof p.source.version !== 'string') e.push(err('BAD_FIELD', 'source', 'source must be {id, version}'));
  if (!Array.isArray(p.entries)) return [...e, err('BAD_FIELD', 'entries', 'entries must be an array')];
  const str = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 120;
  p.entries.forEach((x, i) => {
    const b = x?.bbox;
    const ok = isObj(x) && str(x.name) && Array.isArray(x.alt) && x.alt.every(str) && ['country', 'state', 'region'].includes(x.kind) &&
      (x.country === null || str(x.country)) && Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) &&
      Math.abs(b[0]) <= 180 && Math.abs(b[2]) <= 180 && Math.abs(b[1]) <= 90 && Math.abs(b[3]) <= 90 && b[1] < b[3] && b[0] !== b[2];
    if (!ok) e.push(err('BAD_PLACE', `entries[${i}]`, 'an entry must be {name, alt[], kind, country|null, bbox [w, s, e, n]}'));
  });
  return e;
}

/**
 * global.json (pipeline/levels.js): the raw series of the whole world, the widest fallback level
 * of method.md 4.3, precomputed by the build so a query loads only the tiles around its area.
 * @param {unknown} g @param {{manifest?: object}} [opts]
 */
export function validateGlobalLevel(g, { manifest } = {}) {
  if (!isObj(g)) return [err('NOT_OBJECT', '', 'global level must be an object')];
  const e = [];
  if (g.schema !== 1) e.push(err('BAD_SCHEMA', 'schema', 'schema must be 1'));
  if (typeof g.dataVersion !== 'string' || !g.dataVersion) e.push(err('BAD_FIELD', 'dataVersion', 'dataVersion must be a non-empty string'));
  else if (manifest && g.dataVersion !== manifest.dataVersion) e.push(err('VERSION_MISMATCH', 'dataVersion', 'dataVersion must match the manifest'));
  const span = manifest ? monthNum(manifest.last_month) - monthNum(manifest.month0) + 1 : NaN;
  for (const s of ['modis', 'viirs', 'noaa20']) {
    const x = g[s];
    const ok = isObj(x) && x.id === s && x.unit === 'fire-cell-days' && !Number.isNaN(monthNum(x.start)) && isObj(x.method)
      && Array.isArray(x.values) && x.values.every((v) => v === null || isCount(v)) && (x.flags === undefined || Array.isArray(x.flags))
      && (!manifest || (x.start === manifest.month0 && x.values.length === span));
    if (!ok) e.push(err('BAD_SERIES', s, `${s} must be a raw series {id, unit, start, method, values} over the manifest span`));
  }
  return e;
}
