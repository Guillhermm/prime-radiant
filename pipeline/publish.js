/**
 * Publish a build to Cloudflare R2 (decision H5), through R2's S3 API signed with AWS SigV4.
 *   node pipeline/publish.js --in raw/build [--dry-run]
 *   node pipeline/publish.js --rollback <dataVersion>
 *   node pipeline/publish.js --live --in raw/live
 *   node pipeline/publish.js --outlook --in data/outlook
 *   node pipeline/publish.js --pages --in raw/pages
 * Env: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET.
 *
 * Bucket layout: v/{dataVersion}/... holds one build, immutable; manifest.json at the root
 * names the live one. The root manifest is written last, after every versioned key is listed
 * back, so the switch is atomic for readers. Only the new and the previous archive version are kept
 * (KEEP_ARCHIVE_VERSIONS); versions.json at the root indexes them. live/v/ keeps the current and the previous version. Logs carry keys and counts, never credentials or request URLs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { coarseCellOf } from '../core/grid.js';
import { validateManifest, validateTile, validateDomain, validateMasked, validatePersistent, validateExcluded, validateDailyShare, validateOverview, validatePlaces, validateGlobalLevel, validateLiveManifest, validateLiveTile, validateVersions, validateHotspots } from '../core/schema.js';

export const IMMUTABLE = 'public, max-age=31536000, immutable';
export const ROOT_CACHE = 'public, max-age=300';
const TYPES = { '.json': 'application/json', '.geojson': 'application/geo+json' };
const PAGE_TYPES = { '.html': 'text/html; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.png': 'image/png', '.json': 'application/json' };
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;
const CONCURRENCY = 6;

export const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

// RFC 3986 unreserved characters stay, everything else is percent-encoded (SigV4 rule).
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export const signingKey = (secret, date, region, service) =>
  hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), service), 'aws4_request');

/**
 * SigV4 headers for one request. `headers` must not hold Authorization; host is taken from the
 * URL. With `payloadHeader` (S3 needs it) x-amz-content-sha256 is added and signed.
 * @returns {Record<string, string>} the headers to send, Authorization included
 */
export const sign = ({ method, url, headers = {}, body = '', accessKeyId, secretAccessKey, region = 'auto', service = 's3', now = new Date(), payloadHeader = true }) => {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const payload = sha256Hex(body);
  const all = { ...headers, host: u.host, 'x-amz-date': amzDate, ...(payloadHeader ? { 'x-amz-content-sha256': payload } : {}) };
  const names = Object.keys(all).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const canonicalUri = u.pathname.split('/').map((s) => enc(decodeURIComponent(s))).join('/') || '/';
  const query = [...u.searchParams].map(([k, v]) => [enc(k), enc(v)]).sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1));
  const canonical = [method, canonicalUri, query.map(([k, v]) => `${k}=${v}`).join('&'),
    names.map((n) => `${n}:${lower[n]}\n`).join(''), names.join(';'), payload].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(secretAccessKey, day, region, service)).update(toSign).digest('hex');
  const out = { ...headers, 'x-amz-date': amzDate, ...(payloadHeader ? { 'x-amz-content-sha256': payload } : {}) };
  out.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  return out;
};

const xmlAll = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((m) => m[1]
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'));

/** Reads and checks the four R2 variables; the error names a missing one, never a value. */
export const r2Config = (env) => {
  const cfg = { accountId: env.R2_ACCOUNT_ID, accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, bucket: env.R2_BUCKET };
  const names = { accountId: 'R2_ACCOUNT_ID', accessKeyId: 'R2_ACCESS_KEY_ID', secretAccessKey: 'R2_SECRET_ACCESS_KEY', bucket: 'R2_BUCKET' };
  for (const [k, n] of Object.entries(names)) if (!cfg[k]) throw new Error(`publish: ${n} is not set`);
  if (!/^[a-f0-9]{32}$/.test(cfg.accountId)) throw new Error('publish: R2_ACCOUNT_ID is not a 32-character hex account id');
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(cfg.bucket)) throw new Error('publish: R2_BUCKET is not a valid bucket name');
  return cfg;
};

/** Minimal S3 client for R2: put, get, list (paginated), delete. Errors carry the key and status only. */
// A global version is about 18,000 PUTs: one transient 5xx, 429 or dropped connection must not throw away the build.
export const createR2 = ({ accountId, accessKeyId, secretAccessKey, bucket, fetchFn = fetch, attempts = 4, backoff = (i) => 1000 * 2 ** i, timeoutMs = 60_000 }) => {
  const base = `https://${accountId}.r2.cloudflarestorage.com/${bucket}`;
  const keyUrl = (key) => `${base}/${key.split('/').map(enc).join('/')}`;
  const call = async (method, url, { headers = {}, body = '' } = {}) => {
    for (let i = 0; ; i++) {
      const signed = sign({ method, url, headers, body, accessKeyId, secretAccessKey });
      const last = i === attempts - 1;
      try {
        const res = await fetchFn(url, { method, headers: signed, body: method === 'PUT' ? body : undefined, signal: AbortSignal.timeout(timeoutMs) });
        if (last || (res.status !== 429 && res.status < 500)) return res;
      } catch (err) {
        if (last) throw err;
      }
      await sleep(backoff(i));
    }
  };
  const fail = async (what, res) => {
    const code = xmlAll(await res.text().catch(() => ''), 'Code')[0];
    throw new Error(`publish: ${what} failed with HTTP ${res.status}${code ? ` (${code})` : ''}`);
  };
  return {
    put: async (key, body, { contentType, cacheControl }) => {
      const res = await call('PUT', keyUrl(key), { headers: { 'content-type': contentType, 'cache-control': cacheControl }, body });
      if (!res.ok) await fail(`PUT ${key}`, res);
    },
    get: async (key) => {
      const res = await call('GET', keyUrl(key));
      if (res.status === 404) return null;
      if (!res.ok) await fail(`GET ${key}`, res);
      return res.text();
    },
    list: async (prefix, { delimiter } = {}) => {
      const keys = [];
      const prefixes = [];
      let token = null;
      do {
        const q = new URLSearchParams({ 'list-type': '2', prefix, ...(delimiter ? { delimiter } : {}), ...(token ? { 'continuation-token': token } : {}) });
        const res = await call('GET', `${base}?${q}`);
        if (!res.ok) await fail(`LIST ${prefix}`, res);
        const xml = await res.text();
        keys.push(...xmlAll(xml, 'Key'));
        for (const block of xml.match(/<CommonPrefixes>[\s\S]*?<\/CommonPrefixes>/g) ?? []) prefixes.push(...xmlAll(block, 'Prefix'));
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlAll(xml, 'NextContinuationToken')[0] : null;
      } while (token);
      return { keys, prefixes };
    },
    del: async (key) => {
      const res = await call('DELETE', keyUrl(key));
      if (!res.ok && res.status !== 404) await fail(`DELETE ${key}`, res);
    },
  };
};

const walk = (dir, rel = '') => fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
  .flatMap((e) => (e.isDirectory() ? walk(dir, path.posix.join(rel, e.name)) : [path.posix.join(rel, e.name)]));

/**
 * Reads a build directory and validates it with core's schema: the manifest, both tile levels of
 * every manifest tile, the hotspot tiles when the manifest lists them, the domain when the manifest names one, and overview.json and places.json when present. Throws on the first file that
 * fails, with every error of that file.
 * @returns {{manifest: object, files: string[]}} files relative to `dir`, POSIX separators
 */
export const loadBuild = (dir) => {
  const read = (rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
  const check = (rel, errors) => {
    if (errors.length) throw new Error(`publish: ${rel} fails validation: ${errors.map((e) => `${e.code} ${e.path}`).join('; ')}`);
  };
  const manifest = read('manifest.json');
  check('manifest.json', validateManifest(manifest));
  if (!VERSION.test(manifest.dataVersion)) throw new Error('publish: dataVersion must be letters, digits, dot, dash or underscore');
  const files = walk(dir);
  // Chunks exist exactly for the 1 deg rows of their tile, and hold only that cell's fine rows.
  const checkChunks = (id) => {
    const wanted = new Set(read(`tiles/1/${id}.json`).cell);
    const prefix = `tiles/0.1/${id}/`;
    const found = new Set(files.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length)));
    for (const k of wanted) if (!found.delete(`${k}.json`)) throw new Error(`publish: ${prefix}${k}.json is missing, the 1 deg tile has a row for cell ${k}`);
    if (found.size) throw new Error(`publish: ${prefix}${[...found][0]} has no row in the 1 deg tile`);
    for (const k of wanted) {
      const rel = `${prefix}${k}.json`;
      const chunk = read(rel);
      check(rel, validateTile(chunk, { manifest, res: 0.1 }));
      if (chunk.cell.some((c) => coarseCellOf(c) !== k)) throw new Error(`publish: ${rel} holds cells outside 1 deg cell ${k}`);
    }
  };
  for (const id of manifest.tiles) {
    for (const res of [0.1, 1]) {
      const rel = `tiles/${res}/${id}.json`;
      if (!files.includes(rel)) throw new Error(`publish: ${rel} is listed in the manifest but missing`);
      check(rel, validateTile(read(rel), { manifest, res }));
    }
    if (manifest.chunks) checkChunks(id);
  }
  if (manifest.hotspots) {
    let rows = 0;
    for (const id of manifest.hotspots.tiles) {
      const rel = `hotspots/${id}.json`;
      if (!files.includes(rel)) throw new Error(`publish: ${rel} is listed in the manifest but missing`);
      const h = read(rel);
      check(rel, validateHotspots(h, { tile: id, manifest }));
      rows += h.rows.length;
    }
    if (rows !== manifest.hotspots.count) throw new Error(`publish: hotspots hold ${rows} rows but the manifest says ${manifest.hotspots.count}`);
  }
  if (manifest.domain) {
    if (!files.includes(manifest.domain.file)) throw new Error(`publish: ${manifest.domain.file} is named in the manifest but missing`);
    check(manifest.domain.file, validateDomain(read(manifest.domain.file)));
  }
  if (files.includes('overview.json')) check('overview.json', validateOverview(read('overview.json')));
  if (files.includes('masked.json')) check('masked.json', validateMasked(read('masked.json')));
  if (files.includes('persistent.json')) check('persistent.json', validatePersistent(read('persistent.json')));
  if (manifest.excluded && !files.includes(manifest.excluded.file)) throw new Error(`publish: ${manifest.excluded.file} is named in the manifest but missing`);
  if (files.includes('excluded.json')) check('excluded.json', validateExcluded(read('excluded.json'), { manifest }));
  if (manifest.daily_share && !files.includes(manifest.daily_share.file)) throw new Error(`publish: ${manifest.daily_share.file} is named in the manifest but missing`);
  if (files.includes('daily-share.json')) check('daily-share.json', validateDailyShare(read('daily-share.json')));
  if (files.includes('places.json')) check('places.json', validatePlaces(read('places.json')));
  if (files.includes('global.json')) check('global.json', validateGlobalLevel(read('global.json'), { manifest }));
  return { manifest, files };
};

/** The manifest as published: base_url points at its version, relative to the site root as data-source resolves it. */
export const publishedManifest = (manifest) => ({ ...manifest, base_url: `data/v/${manifest.dataVersion}/` });

const pool = async (items, n, fn) => {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
};

const versionEntry = (m) => ({ dataVersion: m.dataVersion, generated_at: m.generated_at, last_month: m.last_month, nrt_months: m.nrt_months ?? null });

/**
 * The new versions.json: the previous one (or, when it is missing or invalid, one rebuilt from the
 * v/ manifests in the bucket) plus this build, deduplicated, newest first, limited to the versions in `keep` when given.
 */
export const updateVersions = async (r2, manifest, keep = null) => {
  const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
  const old = parse(await r2.get('versions.json'));
  let entries = old && !validateVersions(old).length ? old : null;
  if (!entries) {
    entries = [];
    for (const p of (await r2.list('v/', { delimiter: '/' })).prefixes) {
      const m = parse(await r2.get(`${p}manifest.json`));
      if (m && !validateManifest(m).length) entries.push(versionEntry(m));
    }
  }
  const byVersion = new Map(entries.map((x) => [x.dataVersion, x]));
  byVersion.set(manifest.dataVersion, versionEntry(manifest));
  const out = [...byVersion.values()].filter((x) => !keep || keep.has(x.dataVersion)).sort((a, b) => (a.generated_at === b.generated_at ? (a.dataVersion < b.dataVersion ? 1 : -1) : a.generated_at < b.generated_at ? 1 : -1));
  const errors = validateVersions(out);
  if (errors.length) throw new Error(`publish: versions.json fails validation: ${errors[0].code} ${errors[0].path}`);
  return out;
};

/** About 0.61 GB each (build 202612080210): only the live version and the one before it, for a rollback. */
export const KEEP_ARCHIVE_VERSIONS = 2;

/** Archive versions to keep: the newest `n` (names are UTC timestamps, so they sort by age), always with the new and the previous live one. */
export const archiveKeep = (current, previous, present, n = KEEP_ARCHIVE_VERSIONS) => new Set([
  ...[...new Set([...present, current])].sort().reverse().slice(0, n), current, ...(previous ? [previous] : []),
]);

/** Live versions to keep: the new one and the previous live one (or, re-publishing it, the newest other). */
export const keepVersions = (current, previous, present) => {
  const prev = previous && previous !== current ? previous : present.filter((v) => v !== current).sort().at(-1);
  return new Set([current, prev].filter(Boolean));
};

/**
 * Upload, verify, index, switch, prune archive versions past the newest KEEP_ARCHIVE_VERSIONS. Returns a summary; with `dryRun` nothing is sent.
 * @param {{dir: string, env: object, fetchFn?: typeof fetch, dryRun?: boolean, log?: (s: string) => void}} o
 */
export const publish = async ({ dir, env, fetchFn = fetch, dryRun = false, log = console.log }) => {
  const { manifest, files } = loadBuild(dir);
  const version = manifest.dataVersion;
  const prefix = `v/${version}/`;
  const root = JSON.stringify(publishedManifest(manifest));
  const uploads = files.filter((f) => f !== 'manifest.json');
  log(`publish: ${version} valid, ${uploads.length + 1} files to ${prefix}`);
  if (dryRun) return { version, keys: [...uploads.map((f) => prefix + f), `${prefix}manifest.json`, 'manifest.json'], sent: false };

  const r2 = createR2({ ...r2Config(env), fetchFn });
  // Versioned keys are served as immutable, so a complete version (its manifest is written after
  // every tile) is never rewritten; leftovers of a failed upload, which no reader saw, are.
  if ((await r2.get(`${prefix}manifest.json`)) !== null) throw new Error(`publish: ${prefix} is already published; build with a new --data-version`);
  const live = await r2.get('manifest.json');
  const previous = live ? (() => { try { return JSON.parse(live).dataVersion ?? null; } catch { return null; } })() : null;

  await pool(uploads, CONCURRENCY, (f) => r2.put(prefix + f, fs.readFileSync(path.join(dir, f)), { contentType: TYPES[path.extname(f)] ?? 'application/octet-stream', cacheControl: IMMUTABLE }));
  // The versioned copy is what a rollback points the root at.
  await r2.put(`${prefix}manifest.json`, root, { contentType: TYPES['.json'], cacheControl: IMMUTABLE });

  const expected = [...uploads.map((f) => prefix + f), `${prefix}manifest.json`];
  const listed = new Set((await r2.list(prefix)).keys);
  const missing = expected.filter((k) => !listed.has(k));
  if (missing.length) throw new Error(`publish: ${missing.length} keys missing after upload (first: ${missing[0]}); the live manifest was not changed`);
  log(`publish: ${expected.length} keys verified`);

  const present = (await r2.list('v/', { delimiter: '/' })).prefixes.map((p) => p.slice(2, -1));
  const keep = archiveKeep(version, previous, present);
  const index = await updateVersions(r2, manifest, keep);
  await r2.put('versions.json', JSON.stringify(index), { contentType: TYPES['.json'], cacheControl: ROOT_CACHE });
  log(`publish: versions.json lists ${index.length} versions`);

  await r2.put('manifest.json', root, { contentType: TYPES['.json'], cacheControl: ROOT_CACHE });
  log(`publish: manifest.json now points at ${prefix}`);

  const drop = present.filter((v) => !keep.has(v));
  for (const v of drop) {
    const { keys } = await r2.list(`v/${v}/`);
    await pool(keys, CONCURRENCY, (k) => r2.del(k));
    log(`publish: removed v/${v}/ (${keys.length} keys), past the newest ${KEEP_ARCHIVE_VERSIONS}`);
  }
  return { version, previous, versions: index.map((x) => x.dataVersion), removed: drop, sent: true };
};

/**
 * Publish a live build (pipeline/live-merge.js output) under live/: live/v/{version}/... with the
 * version taken from fetched_at, then the root live/manifest.json, then prune live/v/ to the new
 * and the previous version. Same rules as the archive: validated first, verified after upload,
 * a published version never rewritten.
 */
export const publishLive = async ({ dir, env, fetchFn = fetch, dryRun = false, log = console.log }) => {
  const read = (rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
  const manifest = read('manifest.json');
  const errors = validateLiveManifest(manifest);
  if (errors.length) throw new Error(`publish: live manifest.json fails validation: ${errors.map((e) => `${e.code} ${e.path}`).join('; ')}`);
  const files = walk(dir);
  for (const id of manifest.tiles) {
    const rel = `tiles/0.1/${id}.json`;
    if (!files.includes(rel)) throw new Error(`publish: ${rel} is listed in the live manifest but missing`);
    const e = validateLiveTile(read(rel), { manifest });
    if (e.length) throw new Error(`publish: ${rel} fails validation: ${e[0].code} ${e[0].path}`);
  }
  for (const d of [manifest.domain]) {
    if (!d) continue;
    if (!files.includes(d.file)) throw new Error(`publish: ${d.file} is named in the live manifest but missing`);
    const e = validateDomain(read(d.file));
    if (e.length) throw new Error(`publish: live ${d.file} fails validation`);
  }
  const version = manifest.fetched_at.replace(/\D/g, '').slice(0, 14);
  const prefix = `live/v/${version}/`;
  const root = JSON.stringify({ ...manifest, base_url: `data/${prefix}` });
  const uploads = files.filter((f) => f !== 'manifest.json');
  log(`publish: live ${version} valid, ${uploads.length + 1} files to ${prefix}`);
  if (dryRun) return { version, keys: [...uploads.map((f) => prefix + f), `${prefix}manifest.json`, 'live/manifest.json'], sent: false };

  const r2 = createR2({ ...r2Config(env), fetchFn });
  if ((await r2.get(`${prefix}manifest.json`)) !== null) throw new Error(`publish: ${prefix} is already published`);
  const live = await r2.get('live/manifest.json');
  const previous = live ? (() => { try { return JSON.parse(live).base_url?.match(/live\/v\/([^/]+)\//)?.[1] ?? null; } catch { return null; } })() : null;
  await pool(uploads, CONCURRENCY, (f) => r2.put(prefix + f, fs.readFileSync(path.join(dir, f)), { contentType: TYPES[path.extname(f)] ?? 'application/octet-stream', cacheControl: IMMUTABLE }));
  await r2.put(`${prefix}manifest.json`, root, { contentType: TYPES['.json'], cacheControl: IMMUTABLE });
  const expected = [...uploads.map((f) => prefix + f), `${prefix}manifest.json`];
  const listed = new Set((await r2.list(prefix)).keys);
  const missing = expected.filter((k) => !listed.has(k));
  if (missing.length) throw new Error(`publish: ${missing.length} live keys missing after upload (first: ${missing[0]}); live/manifest.json was not changed`);
  await r2.put('live/manifest.json', root, { contentType: TYPES['.json'], cacheControl: ROOT_CACHE });
  log(`publish: live/manifest.json now points at ${prefix}`);
  const present = (await r2.list('live/v/', { delimiter: '/' })).prefixes.map((p) => p.slice('live/v/'.length, -1));
  const keep = keepVersions(version, previous, present);
  const drop = present.filter((v) => !keep.has(v));
  for (const v of drop) {
    const { keys } = await r2.list(`live/v/${v}/`);
    await pool(keys, CONCURRENCY, (k) => r2.del(k));
    log(`publish: removed live/v/${v}/ (${keys.length} keys)`);
  }
  return { version, previous, kept: [...keep], removed: drop, sent: true };
};

/**
 * Publish an outlook folder (pipeline/outlook.js output) under outlook/, laid out as the app reads
 * data/outlook: manifest.json, report.json, tiles/ and hindcast/. Only a forecast is published:
 * a hindcast manifest (mode other than "forecast") is refused. Files are mutable (ROOT_CACHE),
 * manifest.json is written last, and keys left over from the previous outlook are removed after it.
 */
export const publishOutlook = async ({ dir, env, fetchFn = fetch, dryRun = false, log = console.log }) => {
  const read = (rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
  const manifest = read('manifest.json');
  if (manifest.mode !== 'forecast') throw new Error(`publish: outlook mode is ${JSON.stringify(manifest.mode)}, only "forecast" is published`);
  if (manifest.schema !== 1 || !Array.isArray(manifest.tiles) || !manifest.tiles.length) throw new Error('publish: outlook manifest.json fails validation');
  const files = walk(dir);
  for (const id of manifest.tiles) if (!files.includes(`tiles/${id}.json`)) throw new Error(`publish: tiles/${id}.json is listed in the outlook manifest but missing`);
  if (!files.includes('report.json')) throw new Error('publish: outlook report.json is missing');
  for (const f of files) JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const uploads = files.filter((f) => f !== 'manifest.json');
  const keys = [...uploads.map((f) => `outlook/${f}`), 'outlook/manifest.json'];
  log(`publish: outlook ${manifest.target_month} valid, ${keys.length} files to outlook/`);
  if (dryRun) return { target: manifest.target_month, keys, sent: false };

  const r2 = createR2({ ...r2Config(env), fetchFn });
  const put = (f) => r2.put(`outlook/${f}`, fs.readFileSync(path.join(dir, f)), { contentType: TYPES[path.extname(f)] ?? 'application/octet-stream', cacheControl: ROOT_CACHE });
  await pool(uploads, CONCURRENCY, put);
  const listed = new Set((await r2.list('outlook/')).keys);
  const missing = keys.slice(0, -1).filter((k) => !listed.has(k));
  if (missing.length) throw new Error(`publish: ${missing.length} outlook keys missing after upload (first: ${missing[0]}); outlook/manifest.json was not changed`);
  await put('manifest.json');
  log('publish: outlook/manifest.json written');
  const stale = [...listed].filter((k) => !keys.includes(k));
  await pool(stale, CONCURRENCY, (k) => r2.del(k));
  if (stale.length) log(`publish: removed ${stale.length} stale outlook keys`);
  return { target: manifest.target_month, keys, removed: stale, sent: true };
};

/** A full set is about 1,500 pages: far fewer means a broken or partial generation. */
export const MIN_PAGES = 1000;
/** The share of the published pages one run may remove without --allow-removals. */
export const MAX_REMOVED_SHARE = 0.1;

const isPage = (key) => key === 'index.html' || key.endsWith('/index.html');

/**
 * Publish the fire pages (pipeline/pages.js output) under pages/: mutable files (ROOT_CACHE); the
 * sitemap, the index and countries.json written after the other pages, verified by listing, then the
 * keys no longer generated are removed. Refused before anything is changed: an --only run (PARTIAL),
 * a folder without those three files or with fewer than MIN_PAGES pages (first publish included),
 * and, without `allowRemovals` (--allow-removals), a set that would remove more than
 * MAX_REMOVED_SHARE of the published pages.
 */
export const publishPages = async ({ dir, env, fetchFn = fetch, dryRun = false, log = console.log, minPages = MIN_PAGES, allowRemovals = false }) => {
  const files = walk(dir);
  if (files.includes('PARTIAL')) throw new Error('publish: pages folder is a partial --only run; generate the full set');
  const last = ['sitemap.xml', 'index.html', 'countries.json'];
  for (const f of last) if (!files.includes(f)) throw new Error(`publish: pages ${f} is missing`);
  const other = files.find((f) => !PAGE_TYPES[path.extname(f)] || (f.endsWith('.json') && f !== 'countries.json'));
  if (other) throw new Error(`publish: pages folder holds ${other}; only html, xml, png and countries.json are published`);
  const pages = files.filter(isPage).length;
  if (pages < minPages) throw new Error(`publish: ${pages} pages is fewer than the minimum of ${minPages}; nothing was changed`);
  const keys = [...files.filter((f) => !last.includes(f)), ...last].map((f) => `pages/${f}`);
  log(`publish: ${pages} pages, ${keys.length} files to pages/`);
  if (dryRun) return { pages, keys, sent: false };

  const r2 = createR2({ ...r2Config(env), fetchFn });
  const published = (await r2.list('pages/')).keys;
  const current = published.filter((k) => isPage(k.slice('pages/'.length)));
  const kept = new Set(keys);
  const gone = current.filter((k) => !kept.has(k)).length;
  if (!allowRemovals && gone > current.length * MAX_REMOVED_SHARE) throw new Error(`publish: ${gone} of the ${current.length} published pages would be removed; nothing was changed (--allow-removals if intended)`);
  const put = (key) => r2.put(key, fs.readFileSync(path.join(dir, key.slice('pages/'.length))), { contentType: PAGE_TYPES[path.extname(key)], cacheControl: ROOT_CACHE });
  await pool(keys.slice(0, -last.length), CONCURRENCY, put);
  for (const key of keys.slice(-last.length)) await put(key);
  const listed = new Set((await r2.list('pages/')).keys);
  const missing = keys.filter((k) => !listed.has(k));
  if (missing.length) throw new Error(`publish: ${missing.length} pages keys missing after upload (first: ${missing[0]}); nothing was removed`);
  log(`publish: ${keys.length} pages keys verified`);
  const wanted = new Set(keys);
  const stale = [...listed].filter((k) => !wanted.has(k));
  await pool(stale, CONCURRENCY, (k) => r2.del(k));
  if (stale.length) log(`publish: removed ${stale.length} stale pages keys`);
  return { pages, keys, removed: stale, sent: true };
};

/** Point the root manifest back at an earlier version still in the bucket. */
export const rollback = async ({ version, env, fetchFn = fetch, log = console.log }) => {
  if (!VERSION.test(version ?? '')) throw new Error('publish: --rollback needs a dataVersion');
  const r2 = createR2({ ...r2Config(env), fetchFn });
  const text = await r2.get(`v/${version}/manifest.json`);
  if (text === null) throw new Error(`publish: v/${version}/manifest.json is not in the bucket`);
  const errors = validateManifest(JSON.parse(text));
  if (errors.length) throw new Error(`publish: v/${version}/manifest.json fails validation`);
  await r2.put('manifest.json', text, { contentType: TYPES['.json'], cacheControl: ROOT_CACHE });
  log(`publish: manifest.json now points at v/${version}/`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { in: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, rollback: { type: 'string' }, live: { type: 'boolean', default: false }, outlook: { type: 'boolean', default: false }, pages: { type: 'boolean', default: false }, 'allow-removals': { type: 'boolean', default: false } } });
  if (!values.rollback && !values.in) {
    console.error('usage: node pipeline/publish.js --in <build dir> [--live|--outlook|--pages [--allow-removals]] [--dry-run] | --rollback <dataVersion>');
    process.exit(2);
  }
  const run = values.rollback
    ? rollback({ version: values.rollback, env: process.env })
    : (values.pages ? publishPages : values.outlook ? publishOutlook : values.live ? publishLive : publish)({ dir: values.in, env: process.env, dryRun: values['dry-run'], allowRemovals: values['allow-removals'] });
  run.catch((e) => { console.error(e.message); process.exit(1); });
}
