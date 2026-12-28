// Probes every data object of the live version through the public site, the way a browser reads it:
// plain GETs with no cache-busting, so a cached empty or broken body shows up.
//   node tools/check-data.mjs [--site https://primeradiant.zenus.systems] [--concurrency 4]
// Exits 1 when any object answers non-200 or holds a body that does not parse as JSON.
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { tileUrl, chunkUrl, domainUrl, maskedUrl, persistentUrl, overviewUrl, placesUrl, globalUrl } from '../web/src/data-source.js';

export const DEFAULT_SITE = 'https://primeradiant.zenus.systems';

/** The files that sit next to the tiles, as listed by the version manifest. `root` is the site URL with a trailing slash. */
export const staticUrls = (manifest, root) => [
  domainUrl(manifest, root), maskedUrl(manifest, root), persistentUrl(manifest, root),
  overviewUrl(manifest, root), placesUrl(manifest, root), globalUrl(manifest, root),
].filter(Boolean);

/** One 1 deg tile per listed 10 deg tile. */
export const coarseUrls = (manifest, root) => manifest.tiles.map((id) => tileUrl(manifest, id, 1, root));

/** The chunk URLs a 1 deg tile lists: one per distinct cell index, as the app reads them. */
export const chunkUrlsOf = (manifest, id, tile, root) => [...new Set(tile.cell)].sort((a, b) => a - b).map((k) => chunkUrl(manifest, id, k, root));

/** The outlook manifests, the report, and every tile each manifest lists, with its bundle when it names one. */
export const outlookUrls = (heads, root) => {
  const out = [];
  for (const [path, m] of Object.entries(heads)) {
    const dir = `${root}${path.slice(0, path.lastIndexOf('/') + 1)}`;
    out.push(`${root}${path}`, ...(m?.bundle ? [`${dir}${m.bundle}`] : []), ...(m?.tiles ?? []).map((id) => `${dir}tiles/${id}.json`));
  }
  return out;
};

/** A problem description for one answer, or null when the object is fine. */
export const problemOf = (status, text) => {
  if (status !== 200) return `HTTP ${status}`;
  if (text.length === 0) return 'empty body';
  try {
    JSON.parse(text);
    return null;
  } catch {
    return 'body is not valid JSON';
  }
};

/** Runs `fn` over `items`, at most `limit` at a time. */
export const pool = async (items, limit, fn) => {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
};

/**
 * @returns {Promise<{checked: number, problems: {url: string, problem: string}[]}>}
 * A network failure is a problem of that URL, not a crash.
 */
export const probe = async ({ site = DEFAULT_SITE, concurrency = 4, fetchFn = (url) => fetch(url, { signal: AbortSignal.timeout(30000) }), log = () => {} } = {}) => {
  const root = `${site.replace(/\/+$/, '')}/`;
  const problems = [];
  let checked = 0;
  const get = async (url) => {
    let status = 0;
    let text = '';
    let problem;
    try {
      const res = await fetchFn(url);
      status = res.status;
      text = await res.text();
      problem = problemOf(status, text);
    } catch (err) {
      problem = `no answer (${err.message})`;
    }
    checked += 1;
    if (problem) {
      problems.push({ url, problem });
      log(`PROBLEM ${url}: ${problem}`);
    }
    return problem ? null : text;
  };
  const getJson = async (url) => {
    const text = await get(url);
    return text === null ? null : JSON.parse(text);
  };

  const live = await getJson(`${root}data/manifest.json`);
  const manifest = live && await getJson(`${root}${live.base_url}manifest.json`);
  if (manifest) {
    await pool(staticUrls(manifest, root), concurrency, get);
    const tiles = new Map();
    await pool(manifest.tiles, concurrency, async (id) => {
      const t = await getJson(tileUrl(manifest, id, 1, root));
      if (t && Array.isArray(t.cell)) tiles.set(id, t);
    });
    const chunks = manifest.chunks ? [...tiles].flatMap(([id, t]) => chunkUrlsOf(manifest, id, t, root)) : [];
    log(`${tiles.size} coarse tiles, ${chunks.length} chunks`);
    await pool(chunks, concurrency, get);
  }
  const heads = {};
  for (const path of ['data/outlook/manifest.json', 'data/outlook/hindcast/manifest.json']) heads[path] = await getJson(`${root}${path}`);
  await get(`${root}data/outlook/report.json`);
  const tileJobs = outlookUrls(heads, root).filter((u) => u.includes('/tiles/'));
  await pool(tileJobs, concurrency, get);
  return { checked, problems };
};

const main = async () => {
  const { values } = parseArgs({ options: { site: { type: 'string', default: DEFAULT_SITE }, concurrency: { type: 'string', default: '4' } } });
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('--concurrency must be a positive integer');
  const { checked, problems } = await probe({ site: values.site, concurrency, log: (l) => console.error(l) });
  console.log(`${checked} objects checked, ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  for (const p of problems) console.log(`${p.problem}\t${p.url}`);
  process.exitCode = problems.length ? 1 : 0;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
