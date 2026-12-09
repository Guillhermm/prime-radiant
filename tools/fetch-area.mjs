// Fills the archive gap after the yearly country files with the FIRMS area API (needs MAP_KEY in the
// environment or in .env; the key is never logged, written or left in an error message).
//   node tools/fetch-area.mjs --from 2026-01-01 --to 2026-10-31 [--out raw/area] [--delay 1500]
//       [--world | --brazil | --bbox w,s,e,n]   (default: the whole world; --brazil is the Brazil domain box)
// Pacing: before each request the key's transaction count is read from /mapserver/mapkey_status; when the
// request (estimated at TX_PER_DAY_WORLD per day and product for the whole world, 1 per day otherwise)
// would push the 10-minute window over its limit, the run polls until it fits.
// Per sensor family and day the standard-processing (SP) product is used where FIRMS has it (asked of
// the data availability endpoint each run), else near-real-time (NRT). Windows are at most 5 days,
// never cross the SP/NRT boundary or a month end, and are written to
// <out>/<source>/<source>_<start>_<end>.csv (the modis_ prefix keeps MODIS out of the static-mask pass).
// A window already on disk is kept, so an interrupted run resumes; a file the plan no longer names
// (NRT that SP now covers, a window cut short by an earlier --to) is deleted. NRT rows carry no `type` column:
// the file gets `type` = 0 so the build reads them (an assumption, see docs/data.md).
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { polygonsOf, bboxOfPolygons } from '../core/domain.js';

const BASE = 'https://firms.modaps.eosdis.nasa.gov/api/area/csv';
const STATUS = 'https://firms.modaps.eosdis.nasa.gov/mapserver/mapkey_status/';
/** Measured on 2026-12-07: one world day of one product costs 36 transactions. */
export const TX_PER_DAY_WORLD = 36;
export const WORLD_BBOX = [-180, -90, 180, 90];
const AVAILABILITY = 'https://firms.modaps.eosdis.nasa.gov/api/data_availability/csv';
/** Last day each SP product covered on 2026-11-17; a run replaces spTo with what the availability endpoint says. */
export const FAMILIES = [
  { family: 'modis', sp: 'MODIS_SP', nrt: 'MODIS_NRT', spTo: '2026-08-31' },
  { family: 'viirs-snpp', sp: 'VIIRS_SNPP_SP', nrt: 'VIIRS_SNPP_NRT', spTo: '2026-07-31' },
  { family: 'viirs-noaa20', sp: 'VIIRS_NOAA20_SP', nrt: 'VIIRS_NOAA20_NRT', spTo: '2026-07-31' },
];
const DAY = 864e5;
/** The API answered "Invalid day range. Expects [1..5]" on 2026-11-17, despite the documented 1 to 10. */
const WINDOW = 5;
const dayNum = (d) => Date.parse(`${d}T00:00:00Z`) / DAY;
const dayStr = (n) => new Date(n * DAY).toISOString().slice(0, 10);

const monthEnd = (n) => { const d = new Date(n * DAY); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0) / DAY; };

/** Windows of at most 5 days from `from` to `to` inclusive, split where SP gives way to NRT and at month ends,
 * so a finished month always maps to the same files. */
export const plan = (from, to, families = FAMILIES) => families.flatMap(({ family, sp, nrt, spTo }) => {
  const out = [];
  const segments = [[dayNum(from), Math.min(dayNum(to), dayNum(spTo)), sp, 'SP'], [Math.max(dayNum(from), dayNum(spTo) + 1), dayNum(to), nrt, 'NRT']];
  for (const [a, b, source, product] of segments) {
    for (let m = a; m <= b; m = monthEnd(m) + 1) {
      const z = Math.min(b, monthEnd(m));
      for (let s = m; s <= z; s += WINDOW) {
        const days = Math.min(WINDOW, z - s + 1);
        out.push({ family, source, product, start: dayStr(s), end: dayStr(s + days - 1), days });
      }
    }
  }
  return out;
});

export const fileOf = (w) => join(w.source, `${w.source.toLowerCase()}_${w.start}_${w.end}.csv`);

/** FAMILIES with spTo taken from the availability CSV (data_id,min_date,max_date). */
export const withCoverage = (csv, families = FAMILIES) => {
  const max = new Map(csv.trim().split('\n').slice(1).map((l) => l.trim().split(',')).map(([id, , to]) => [id, to]));
  return families.map((f) => {
    if (!validDate(max.get(f.sp))) throw new Error(`fetch-area: the availability answer has no end date for ${f.sp}`);
    return { ...f, spTo: max.get(f.sp) };
  });
};

/** Product used per family and month, for the science gate: {family: {'2026-01': 'SP', '2026-09': 'NRT'}} (mixed months read 'SP+NRT'). */
export const productsByMonth = (windows) => {
  const out = {};
  for (const w of windows) {
    for (let i = 0; i < w.days; i++) {
      const m = dayStr(dayNum(w.start) + i).slice(0, 7);
      const cur = ((out[w.family] ??= {})[m] ??= new Set());
      cur.add(w.product);
    }
  }
  return Object.fromEntries(Object.entries(out).map(([f, ms]) => [f, Object.fromEntries(Object.entries(ms).map(([m, s]) => [m, [...s].sort().reverse().join('+')]))]));
};

export const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && Number.isFinite(dayNum(d)) && dayStr(dayNum(d)) === d;

export const redact = (text, key) => (key ? String(text).split(key).join('MAP_KEY') : String(text));

/** MAP_KEY from the environment, else from a `MAP_KEY=` line of `envFile`; null when absent. */
export const loadKey = async (env = process.env, envFile = '.env') => {
  if (env.MAP_KEY) return env.MAP_KEY.trim();
  const text = await readFile(envFile, 'utf8').catch(() => '');
  const m = /^\s*(?:export\s+)?MAP_KEY\s*=\s*['"]?([^'"\s]+)/m.exec(text);
  return m ? m[1] : null;
};

const present = async (p) => (await stat(p).catch(() => null))?.size > 0;
const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms));

/** {limit, used} of the key's current window; null when the endpoint does not answer as expected. */
export const keyStatus = async ({ key, fetchFn }) => {
  try {
    const res = await fetchFn(`${STATUS}?MAP_KEY=${key}`);
    if (!res.ok) return null;
    const j = JSON.parse(await res.text());
    const limit = Number(j.transaction_limit), used = Number(j.current_transactions);
    return Number.isFinite(limit) && Number.isFinite(used) ? { limit, used } : null;
  } catch { return null; }
};

/**
 * Resolves when `cost` more transactions fit in the window; polls every `poll` ms. Without a status
 * answer it waits the time `cost` takes at the default rate, so a silent status endpoint never lets
 * the requests burst past the cap.
 */
// FIRMS: 5,000 transactions per 10 minutes per key (/mapserver/mapkey_status, checked 2026-12-07).
export const DEFAULT_TX_LIMIT = 5000;
export const TX_WINDOW_MS = 600000;

export const waitForBudget = async ({ cost, key, fetchFn, sleep, poll = 60000, log = () => {} }) => {
  for (;;) {
    const st = await keyStatus({ key, fetchFn });
    if (!st) { await sleep(Math.ceil((cost / DEFAULT_TX_LIMIT) * TX_WINDOW_MS)); return; }
    if (st.used + cost <= st.limit) return;
    log(`fetch-area: ${st.used}/${st.limit} transactions used, waiting for the window`);
    await sleep(poll);
  }
};

const getWindow = async ({ w, bbox, key, fetchFn, sleep, retries }) => {
  const url = `${BASE}/${key}/${w.source}/${bbox.join(',')}/${w.days}/${w.start}`;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetchFn(url);
      const body = await res.text();
      if (res.ok && body.startsWith('latitude,')) return body;
      const err = new Error(`${w.source} ${w.start} answered HTTP ${res.status}: ${body.slice(0, 120).replace(/\s+/g, ' ')}`);
      err.fatal = res.status >= 400 && res.status < 500 && res.status !== 429;
      throw err;
    } catch (e) {
      if (e.fatal || attempt >= retries) throw new Error(`fetch-area: ${redact(e.message, key)}`);
      await sleep(30000 * (attempt + 1));
    }
  }
};

/** NRT rows have no `type`; the file gets one set to 0 so the build reads them. */
export const withType = (csv) => {
  const lines = csv.trimEnd().split('\n');
  return `${lines.map((l, i) => `${l.replace(/\r$/, '')},${i === 0 ? 'type' : '0'}`).join('\n')}\n`;
};

const coverage = async ({ key, fetchFn }) => {
  const res = await fetchFn(`${AVAILABILITY}/${key}/ALL`);
  const body = await res.text();
  if (!res.ok || !body.startsWith('data_id,')) throw new Error(redact(`fetch-area: availability answered HTTP ${res.status}: ${body.slice(0, 120).replace(/\s+/g, ' ')}`, key));
  return withCoverage(body);
};

/** Deletes the CSVs (and leftover .part files) under the source folders that `windows` does not name. */
export const prune = async (out, windows, families = FAMILIES) => {
  const keep = new Set(windows.map(fileOf));
  const removed = [];
  for (const source of families.flatMap((f) => [f.sp, f.nrt])) {
    for (const name of await readdir(join(out, source)).catch(() => [])) {
      const rel = join(source, name);
      if (/\.csv(\.part)?$/.test(name) && !keep.has(rel)) { await rm(join(out, rel)); removed.push(rel); }
    }
  }
  return removed;
};

export const fetchArea = async ({ from, to, out, bbox, key, families = null, fetchFn = fetch, delay = 1500, sleep = sleepFor, retries = 2, log = console.log, perDay = 1, poll = 60000, pace = false }) => {
  if (!key) throw new Error('fetch-area: MAP_KEY is not set (environment or .env)');
  // The key becomes a URL path segment, so anything but letters and digits could reroute the request.
  if (!/^[A-Za-z0-9]+$/.test(key)) throw new Error('fetch-area: MAP_KEY must be letters and digits only');
  const windows = plan(from, to, families ?? await coverage({ key, fetchFn }));
  const removed = await prune(out, windows);
  if (removed.length) log(`fetch-area: removed ${removed.length} files the plan no longer names`);
  let fetched = 0;
  for (const w of windows) {
    const dest = join(out, fileOf(w));
    if (await present(dest)) continue;
    await mkdir(join(out, w.source), { recursive: true });
    if (pace) await waitForBudget({ cost: perDay * w.days, key, fetchFn, sleep, poll, log });
    const body = await getWindow({ w, bbox, key, fetchFn, sleep, retries });
    await writeFile(`${dest}.part`, w.product === 'NRT' ? withType(body) : body);
    await rename(`${dest}.part`, dest);
    fetched++;
    log(`fetch-area: ${w.source} ${w.start} +${w.days}d`);
    await sleep(delay);
  }
  const products = productsByMonth(windows);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'products.json'), `${JSON.stringify({ from, to, bbox, products }, null, 2)}\n`);
  return { windows: windows.length, fetched, removed: removed.length, products };
};

/** Domain bbox rounded outward to 0.01 degree. */
export const domainBbox = async (file = 'pipeline/domain/brazil.geojson') => {
  const [w, s, e, n] = bboxOfPolygons(polygonsOf(JSON.parse(await readFile(file, 'utf8'))));
  const r = (x, f) => Math[f](x * 100) / 100;
  return [r(w, 'floor'), r(s, 'floor'), r(e, 'ceil'), r(n, 'ceil')];
};

/** The box to fetch from the CLI flags: the world unless --brazil or --bbox says otherwise. */
export const chooseBbox = async ({ world = false, brazil = false, bbox } = {}) => {
  const custom = bbox?.split(',').map(Number);
  if (Number(world) + Number(brazil) + Number(!!bbox) > 1 || (custom && !(custom.length === 4 && custom.every(Number.isFinite)))) {
    throw new Error('fetch-area: use at most one of --world, --brazil and --bbox w,s,e,n (four numbers)');
  }
  return brazil ? domainBbox() : custom ?? WORLD_BBOX;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { from: { type: 'string' }, to: { type: 'string' }, out: { type: 'string', default: 'raw/area' }, delay: { type: 'string', default: '1500' }, world: { type: 'boolean', default: false }, brazil: { type: 'boolean', default: false }, bbox: { type: 'string' } } });
  const delay = Number(values.delay);
  if (!validDate(values.from) || !validDate(values.to) || values.from > values.to || !(delay >= 0)) {
    console.error('fetch-area: --from and --to are required, as real YYYY-MM-DD dates, from <= to; --delay is milliseconds >= 0');
    process.exit(2);
  }
  let bbox;
  try { bbox = await chooseBbox(values); } catch (e) { console.error(e.message); process.exit(2); }
  const key = await loadKey();
  fetchArea({ from: values.from, to: values.to, out: values.out, bbox, key, delay, perDay: bbox === WORLD_BBOX ? TX_PER_DAY_WORLD : 1, pace: true, retries: 5 })
    .then((r) => console.log(`fetch-area: ${r.windows} windows, ${r.fetched} fetched`))
    .catch((e) => { console.error(redact(e.message, key)); process.exit(1); });
}
