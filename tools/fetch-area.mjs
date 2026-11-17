// Fills the archive gap after the yearly country files with the FIRMS area API (needs MAP_KEY in the
// environment or in .env; the key is never logged, written or left in an error message).
//   node tools/fetch-area.mjs --from 2026-01-01 --to 2026-10-31 [--out raw/area-2026] [--delay 1500]
// Per sensor family and day the standard-processing (SP) product is used where FIRMS has it, else
// near-real-time (NRT). Windows are at most 5 days, never cross the SP/NRT boundary, and are written
// to <out>/<source>/<source>_<start>.csv (the modis_ prefix keeps MODIS out of the static-mask pass).
// A window already on disk is kept, so an interrupted run resumes. NRT rows carry no `type` column:
// the file gets `type` = 0 so the build reads them (an assumption, see docs/data.md).
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { polygonsOf, bboxOfPolygons } from '../core/domain.js';

const BASE = 'https://firms.modaps.eosdis.nasa.gov/api/area/csv';
/** Last day each SP product covers (checked against the data availability endpoint on 2026-11-17). */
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

/** Windows of at most 5 days from `from` to `to` inclusive, split where SP gives way to NRT. */
export const plan = (from, to, families = FAMILIES) => families.flatMap(({ family, sp, nrt, spTo }) => {
  const out = [];
  const segments = [[dayNum(from), Math.min(dayNum(to), dayNum(spTo)), sp, 'SP'], [Math.max(dayNum(from), dayNum(spTo) + 1), dayNum(to), nrt, 'NRT']];
  for (const [a, b, source, product] of segments) {
    for (let s = a; s <= b; s += WINDOW) out.push({ family, source, product, start: dayStr(s), days: Math.min(WINDOW, b - s + 1) });
  }
  return out;
});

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

export const fetchArea = async ({ from, to, out, bbox, key, fetchFn = fetch, delay = 1500, sleep = sleepFor, retries = 2, log = console.log }) => {
  if (!key) throw new Error('fetch-area: MAP_KEY is not set (environment or .env)');
  // The key becomes a URL path segment, so anything but letters and digits could reroute the request.
  if (!/^[A-Za-z0-9]+$/.test(key)) throw new Error('fetch-area: MAP_KEY must be letters and digits only');
  const windows = plan(from, to);
  let fetched = 0;
  for (const w of windows) {
    const dest = join(out, w.source, `${w.source.toLowerCase()}_${w.start}.csv`);
    if (await present(dest)) continue;
    await mkdir(join(out, w.source), { recursive: true });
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
  return { windows: windows.length, fetched, products };
};

/** Domain bbox rounded outward to 0.01 degree. */
export const domainBbox = async (file = 'pipeline/domain/brazil.geojson') => {
  const [w, s, e, n] = bboxOfPolygons(polygonsOf(JSON.parse(await readFile(file, 'utf8'))));
  const r = (x, f) => Math[f](x * 100) / 100;
  return [r(w, 'floor'), r(s, 'floor'), r(e, 'ceil'), r(n, 'ceil')];
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { from: { type: 'string' }, to: { type: 'string' }, out: { type: 'string', default: 'raw/area-2026' }, delay: { type: 'string', default: '1500' } } });
  const delay = Number(values.delay);
  if (!validDate(values.from) || !validDate(values.to) || values.from > values.to || !(delay >= 0)) {
    console.error('fetch-area: --from and --to are required, as real YYYY-MM-DD dates, from <= to; --delay is milliseconds >= 0');
    process.exit(2);
  }
  const key = await loadKey();
  fetchArea({ from: values.from, to: values.to, out: values.out, bbox: await domainBbox(), key, delay })
    .then((r) => console.log(`fetch-area: ${r.windows} windows, ${r.fetched} fetched`))
    .catch((e) => { console.error(redact(e.message, key)); process.exit(1); });
}
