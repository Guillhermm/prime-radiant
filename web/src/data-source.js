import { validateManifest, validateTile, validateDomain, validateRegionMask, validateOverview, validatePlaces, validateGlobalLevel, validateLiveManifest, validateLiveTile, validateMasked, validatePersistent, validateExcluded, validateDailyShare, validateHotspots } from '../../core/schema.js';
import { tilesForBbox, cellCount, fallbackLevels, MAX_FINE_CELLS } from '../../core/index.js';
import { createDomain } from '../../core/domain.js';
import { parseTileId } from '../../core/grid.js';
import { REGION_ID_RE } from './state.js';

// kind: 'network' | 'http' | 'parse' | 'invalid' | 'aborted' | 'bbox'; status is set on 'http'.
export class DataSourceError extends Error {
  constructor(kind, message, { cause, url, errors, status } = {}) {
    super(message, { cause });
    this.name = 'DataSourceError';
    this.kind = kind;
    this.url = url;
    this.errors = errors;
    this.status = status;
  }
}

// Paths are relative to the page, which sits one level under the site root in dev
// (the repo root is served, page at /web/) and at the root on Vercel, where ../ stays at the root.
// The fixtures have no overview.json, places.json or global.json, so fixture mode does not ask for them.
export const dataSourceConfig = ({ fixtures = false } = {}) => ({
  manifestUrl: fixtures ? '../fixtures/manifest.json' : '../data/manifest.json',
  root: '../',
  withOverview: !fixtures,
  withPlaces: !fixtures,
  withGlobal: !fixtures,
  liveManifestUrl: fixtures ? null : '../data/live/manifest.json',
});

const baseOf = (manifest, root) => {
  const b = /^(https?:)?\/\//.test(manifest.base_url) || manifest.base_url.startsWith('/') ? manifest.base_url : root + manifest.base_url;
  return b.endsWith('/') ? b : `${b}/`;
};

/** URL of a tile at `res` (0.1 or 1) under the manifest's base_url. */
export const tileUrl = (manifest, id, res = 0.1, root = '') => `${baseOf(manifest, root)}tiles/${res}/${id}.json`;

/** URL of the 0.1 deg chunk of 1 deg cell `k` (0..99) of a 10 deg tile, tiles/0.1/x{tx}y{ty}/{k}.json. */
export const chunkUrl = (manifest, id, k, root = '') => {
  parseTileId(id);
  if (!Number.isInteger(k) || k < 0 || k > 99) throw new DataSourceError('invalid', `chunk index ${k} is not 0..99`);
  return `${baseOf(manifest, root)}tiles/0.1/${id}/${k}.json`;
};

/**
 * Which 1 deg cells (index k inside the 10 deg tile) of a tile a bbox touches: a (id, k) predicate.
 * A cell is kept when its square meets the box, so it is a superset of the cells core reads.
 */
export const bboxChunkFilter = (bbox) => {
  const [w, s, e, n] = bbox;
  return (id, k) => {
    const { tx, ty } = parseTileId(id);
    const lon = -180 + tx * 10 + (k % 10);
    const lat = -90 + ty * 10 + Math.floor(k / 10);
    const inLon = w <= e ? lon + 1 >= w && lon <= e : lon + 1 >= w || lon <= e;
    return inLon && lat + 1 >= s && lat <= n;
  };
};

/** The same predicate for a mask (region file or drawn shape): the 1 deg cells that hold a mask cell. */
export const maskChunkFilter = (mask) => {
  const lookup = createDomain(mask);
  return (id, k) => {
    const { tx, ty } = parseTileId(id);
    const x = tx * 100 + (k % 10) * 10;
    const y = ty * 100 + Math.floor(k / 10) * 10;
    return lookup.count(x, x + 9, y, y + 9, 0.1) > 0;
  };
};

const COLUMNS = ['cell', 'month', 'modis', 'viirs', 'noaa20'];

/** Joins the chunks of one 10 deg tile into a partial tile in the tile format; core reads it as it reads a whole one. */
export const joinChunks = (chunks) => Object.fromEntries(COLUMNS.map((c) => [c, chunks.flatMap((t) => t[c])]));

/** URL of the manifest's domain file, next to the tiles. Null without a domain. */
export const domainUrl = (manifest, root = '') => {
  const file = manifest.domain?.file;
  if (!file) return null;
  if (!/^[\w-][\w.-]*$/.test(file)) throw new DataSourceError('invalid', `manifest: domain file "${file}" is not a plain file name`);
  return `${baseOf(manifest, root)}${file}`;
};

/** URL of masked.json (gate V9 rule W), next to the tiles; validateManifest pins its name. Null when the build has none. */
export const maskedUrl = (manifest, root = '') => (manifest.masked ? `${baseOf(manifest, root)}${manifest.masked.file}` : null);

/** URL of daily-share.json (gate V12 B), next to the tiles. Null when the build has none. */
export const dailyShareUrl = (manifest, root = '') => (manifest.daily_share ? `${baseOf(manifest, root)}${manifest.daily_share.file}` : null);

/** URL of persistent.json (gate V10 rule P), next to the tiles. Null when the build has none. */
export const persistentUrl = (manifest, root = '') => (manifest.persistent ? `${baseOf(manifest, root)}persistent.json` : null);

/** URL of excluded.json (gate V12 claim C: what the excluded cells added to the 1 deg tiles). Null when the build has none. */
export const excludedUrl = (manifest, root = '') => (manifest.excluded ? `${baseOf(manifest, root)}${manifest.excluded.file}` : null);

/** URL of one 10 degree tile of the month's raw hotspot rows, hotspots/x{tx}y{ty}.json under the base. */
export const hotspotUrl = (manifest, id, root = '') => {
  parseTileId(id);
  return `${baseOf(manifest, root)}hotspots/${id}.json`;
};

/** URL of overview.json, next to the tiles under the manifest's base_url. */
export const overviewUrl = (manifest, root = '') => `${baseOf(manifest, root)}overview.json`;

/** URL of places.json, the name suggestions, next to overview.json. */
export const placesUrl = (manifest, root = '') => `${baseOf(manifest, root)}places.json`;

/** URL of global.json, the whole-world fallback level the build precomputes. */
export const globalUrl = (manifest, root = '') => `${baseOf(manifest, root)}global.json`;

/** URL of a region's mask, data/regions/<id>.json under the manifest's base_url. Throws on a malformed id. */
export const regionUrl = (manifest, id, root = '') => {
  if (typeof id !== 'string' || !REGION_ID_RE.test(id)) throw new DataSourceError('invalid', `region id "${id}" is not like BR-MT`);
  return `${baseOf(manifest, root)}regions/${id}.json`;
};

/** The 0.1 deg tiles a region needs: those of its bbox that hold at least one mask cell (masks are always 0.1 deg). */
export const regionTiles = (region, manifest) => {
  const lookup = createDomain(region);
  return tilesForBbox(region.bbox, manifest).filter((id) => {
    const { tx, ty } = parseTileId(id);
    return lookup.count(tx * 100, tx * 100 + 99, ty * 100, ty * 100 + 99, 0.1) > 0;
  });
};

/**
 * The tiles a query needs. harmonize falls back from the area to its 10 degree tiles, then the
 * ring around them, then everything (docs/method.md 4.3), so every query needs the whole record
 * at the coarse level; the fine level only for the area's own tiles, and not even those when
 * the area is large enough that core reads it at the coarse level. With a domain, tiles that
 * hold none of it are skipped: they have no records. With `ringOnly` (the build's global.json
 * stands in for the widest level) the coarse tiles are only those of the ring around the area.
 */
export const tilesNeeded = (bbox, manifest, domain = null, { ringOnly = false } = {}) => {
  let ids;
  try {
    ids = tilesForBbox(bbox, manifest);
  } catch (cause) {
    throw new DataSourceError('bbox', `invalid bbox: ${bbox}`, { cause });
  }
  const lookup = domain && createDomain(domain);
  const ring = ringOnly ? new Set(tilesForBbox(fallbackLevels(bbox, manifest).find((l) => l.level === 'ring').bbox, manifest)) : null;
  const coarse = manifest.tiles.filter((id) => {
    if (ring && !ring.has(id)) return false;
    if (!lookup) return true;
    const { tx, ty } = parseTileId(id);
    return lookup.count(tx * 10, tx * 10 + 9, ty * 10, ty * 10 + 9, 1) > 0;
  });
  return { fine: cellCount(bbox, 0.1) > MAX_FINE_CELLS ? [] : ids, coarse };
};

/**
 * @param {{manifestUrl: string, root?: string, fetchFn?: typeof fetch, concurrency?: number}} cfg
 * `overview()` resolves to the validated overview.json or null, never rejects; `places()` the same
 * for places.json, fetched once and cached for the session, the failure included. `domain()` resolves
 * to the validated domain file (null without one) and rejects like load() does.
 * `load(bbox)` aborts the previous load, fetches the needed tiles (at most `concurrency` at a
 * time), validates each with core's schema and returns `{manifest, domain, tiles: {fine, coarse}, ids, staticRemoved, persistent}`
 * (masked.json and persistent.json, each null when the build has none or it fails).
 * The manifest, the domain and validated tiles are cached for the session; a failed or aborted
 * fetch is not.
 */
export const createDataSource = ({ manifestUrl, root = '', withOverview = true, withPlaces = true, withGlobal = true, liveManifestUrl = null, fetchFn = (...a) => fetch(...a), concurrency = 6 }) => {
  const tileCache = new Map();
  let manifestPromise = null;
  let domainPromise = null;
  let current = null;

  const invalid = (what, url, errors) => (errors.length ? new DataSourceError('invalid', `${what}: ${errors[0].message}`, { url, errors }) : null);

  const fetchOnce = async (url, init) => {
    const signal = init.signal;
    let res;
    try {
      res = await fetchFn(url, init);
    } catch (cause) {
      if (signal?.aborted || cause?.name === 'AbortError') throw new DataSourceError('aborted', 'request aborted', { cause, url });
      throw new DataSourceError('network', `could not reach ${url}`, { cause, url });
    }
    if (!res.ok) throw new DataSourceError('http', `${url} answered ${res.status}`, { url, status: res.status });
    try {
      return await res.json();
    } catch (cause) {
      if (signal?.aborted) throw new DataSourceError('aborted', 'request aborted', { cause, url });
      throw new DataSourceError('parse', `${url} is not valid JSON`, { cause, url });
    }
  };

  // `check(doc)` returns a DataSourceError for a document that fails validation, else null. An empty body,
  // bad JSON or a failed check is refetched once, past the browser and edge caches (an empty body once got
  // cached for a year); the second failure is the error. Network, HTTP and abort errors are not retried.
  const getJson = async (url, signal, check = null) => {
    const attempt = async (u, init) => {
      const doc = await fetchOnce(u, init);
      const bad = check?.(doc);
      if (bad) throw bad;
      return doc;
    };
    try {
      return await attempt(url, { signal });
    } catch (err) {
      if (err.kind !== 'parse' && err.kind !== 'invalid') throw err;
      const retryUrl = `${url}${url.includes('?') ? '&' : '?'}r=${Date.now()}`;
      try {
        return await attempt(retryUrl, { signal, cache: 'no-store' });
      } catch (second) {
        if (second.url === retryUrl) second.url = url;
        if (second.message.includes(retryUrl)) second.message = second.message.replace(retryUrl, url);
        throw second;
      }
    }
  };

  const manifest = () => {
    manifestPromise ??= getJson(manifestUrl, undefined, (m) => invalid('manifest', manifestUrl, validateManifest(m))).catch((err) => { manifestPromise = null; throw err; });
    return manifestPromise;
  };

  // No domain in the manifest means no clipping (roadmap section 2): null, not an empty domain.
  const domain = (m) => {
    domainPromise ??= (async () => {
      const url = domainUrl(m, root);
      if (!url) return null;
      return await getJson(url, undefined, (d) => invalid('domain', url, validateDomain(d)));
    })().catch((err) => { domainPromise = null; throw err; });
    return domainPromise;
  };

  // The place picker's map is optional: anything wrong with it (missing, invalid, offline) is null,
  // and the app falls back to drawing or typing an area.
  const overview = async () => {
    if (!withOverview) return null;
    try {
      const m = await manifest();
      const o = await getJson(overviewUrl(m, root));
      return validateOverview(o).length ? null : o;
    } catch {
      return null;
    }
  };

  // Name suggestions are a convenience: anything wrong with the file means no suggestions.
  let placesPromise = null;
  const places = () => {
    placesPromise ??= (async () => {
      if (!withPlaces) return null;
      try {
        const p = await getJson(placesUrl(await manifest(), root));
        return validatePlaces(p).length ? null : p;
      } catch {
        return null;
      }
    })();
    return placesPromise;
  };

  // Optional too: without it (an older build) every coarse tile is loaded and core sums the world itself.
  let globalPromise = null;
  const globalLevel = (m) => {
    globalPromise ??= (async () => {
      if (!withGlobal) return null;
      try {
        const g = await getJson(globalUrl(m, root));
        return validateGlobalLevel(g, { manifest: m }).length ? null : g;
      } catch {
        return null;
      }
    })();
    return globalPromise;
  };

  // masked.json only feeds a warning: a build without it asks for nothing, and a failed or invalid file is null.
  let staticPromise = null;
  const staticRemoved = (m) => {
    staticPromise ??= (async () => {
      try {
        const url = maskedUrl(m, root);
        if (!url) return null;
        const f = await getJson(url);
        return validateMasked(f).length || f.from !== m.masked.from || f.to !== m.masked.to ? null : f;
      } catch {
        return null;
      }
    })();
    return staticPromise;
  };

  // persistent.json the same way (gate V10): a warning only, so any failure is null.
  let persistentPromise = null;
  const persistent = (m) => {
    persistentPromise ??= (async () => {
      try {
        const url = persistentUrl(m, root);
        if (!url) return null;
        const f = await getJson(url);
        return validatePersistent(f).length || f.from !== m.persistent.from || f.to !== m.persistent.to ? null : f;
      } catch {
        return null;
      }
    })();
    return persistentPromise;
  };

  // daily-share.json for the Live month in progress (gate V12 B): without it the month is not compared, so a
  // failure is null and is not cached, so the next area tries again.
  let dailySharePromise = null;
  const dailyShare = () => (dailySharePromise ??= (async () => {
    const m = await manifest();
    const url = dailyShareUrl(m, root);
    return url ? getJson(url, undefined, (f) => invalid('daily-share', url, validateDailyShare(f))) : null;
  })().catch(() => { dailySharePromise = null; return null; }));

  // excluded.json only for an area core reads at 1 deg (it is large, and 0.1 deg reads drop the cells themselves).
  // Without it the ranks of that area are not excluded and view-data's caveat says so; a failure is null and
  // is not cached, so the next load tries again.
  let excludedPromise = null;
  const excludedFile = (m, coarseRead) => {
    if (!coarseRead || !m.excluded) return Promise.resolve(null);
    const url = excludedUrl(m, root);
    excludedPromise ??= getJson(url, undefined, (f) => invalid('excluded', url, validateExcluded(f, { manifest: m })))
      .catch(() => { excludedPromise = null; return null; });
    return excludedPromise;
  };

  // The month's raw hotspot rows for the export: only the tiles asked for, never cached by the app nor
  // by the service worker, which bypasses hotspots/ (a tile can hold many thousand rows and is read once). Rejects with a DataSourceError like a tile.
  const hotspots = async (ids) => {
    const m = await manifest();
    const info = m.hotspots;
    if (!info) throw new DataSourceError('invalid', 'this build has no hotspot rows');
    const listed = new Set(info.tiles);
    return Promise.all(ids.filter((t) => listed.has(t)).map(async (id) => {
      const url = hotspotUrl(m, id, root);
      return getJson(url, undefined, (doc) => invalid(`hotspots ${id}`, url, validateHotspots(doc, { tile: id, manifest: m })));
    }));
  };

  // With `k` the tile is one 1 deg chunk of the fine level, cached on its own.
  const fetchTile = async (m, res, id, signal, k) => {
    const key = k === undefined ? `${res}/${id}` : `${res}/${id}/${k}`;
    if (tileCache.has(key)) return tileCache.get(key);
    const url = k === undefined ? tileUrl(m, id, res, root) : chunkUrl(m, id, k, root);
    const tile = await getJson(url, signal, (t) => invalid(`tile ${key}`, url, validateTile(t, { manifest: m, res })));
    tileCache.set(key, tile);
    return tile;
  };

  // Fetches [level, res, id, k?] jobs into tiles[level], at most `concurrency` at a time; a chunk lands under "id/k".
  const fetchJobs = async (m, jobs, tiles, signal) => {
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const [level, res, id, k] = jobs[next++];
        tiles[level][k === undefined ? id : `${id}/${k}`] = await fetchTile(m, res, id, signal, k);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    return tiles;
  };

  // The fetch plan of a query: the coarse tiles, then the fine level for `fineIds`. Without `chunks` in the
  // manifest the fine level is whole 10 deg tiles. With it, the 1 deg tiles say which chunks exist (a chunk exists
  // exactly when its 1 deg tile has a row for it), `pick(id, k)` keeps those the area touches, and a missing chunk is
  // an error from fetchTile, never zeros. Only the fine level is chunked: the `tiles` and `ring` levels read tiles.coarse.
  const fetchPlan = async (m, need, fineIds, pick, signal) => {
    const tiles = { fine: {}, coarse: {} };
    if (!m.chunks) return fetchJobs(m, [...fineIds.map((id) => ['fine', 0.1, id]), ...need.coarse.map((id) => ['coarse', 1, id])], tiles, signal);
    const have = new Set(need.coarse);
    const ones = { one: {} };
    await fetchJobs(m, [...need.coarse.map((id) => ['coarse', 1, id]), ...fineIds.filter((id) => !have.has(id)).map((id) => ['one', 1, id])], { ...tiles, ...ones }, signal);
    const wanted = (id) => [...new Set((tiles.coarse[id] ?? ones.one[id]).cell)].filter((k) => pick(id, k)).sort((a, b) => a - b);
    const parts = { chunk: {} };
    await fetchJobs(m, fineIds.flatMap((id) => wanted(id).map((k) => ['chunk', 0.1, id, k])), parts, signal);
    for (const id of fineIds) tiles.fine[id] = joinChunks(wanted(id).map((k) => parts.chunk[`${id}/${k}`]));
    return tiles;
  };

  const regionCache = new Map();
  const regionFile = async (m, id, signal) => {
    if (regionCache.has(id)) return regionCache.get(id);
    const url = regionUrl(m, id, root);
    const r = await getJson(url, signal, (f) => invalid(`region ${id}`, url, f?.id === id ? validateRegionMask(f) : [{ message: `file does not hold region ${id}` }]));
    regionCache.set(id, r);
    return r;
  };

  // A mask (a region's file, or a drawn shape's cells) loads like a region: its own 0.1 deg tiles
  // plus what load(mask.bbox) fetches for the fallback levels.
  const loadMasked = async (getMask) => {
    current?.abort();
    const ctrl = new AbortController();
    current = ctrl;
    const { signal } = ctrl;
    try {
      const m = await manifest();
      const removed = staticRemoved(m);
      const flagged = persistent(m);
      const [d, global, region] = await Promise.all([domain(m), globalLevel(m), getMask(m, signal)]);
      if (signal.aborted) throw new DataSourceError('aborted', 'superseded by a newer query');
      const need = tilesNeeded(region.bbox, m, d, { ringOnly: global !== null });
      const own = new Set(need.fine);
      const excluded = excludedFile(m, region.res === 1);
      const extra = regionTiles(region, m).filter((tid) => !own.has(tid));
      const tiles = await fetchPlan(m, need, [...need.fine, ...extra], m.chunks ? maskChunkFilter(region) : null, signal);
      return { manifest: m, domain: d, global, tiles, ids: need, region, mask: region, res: 0.1, bbox: region.bbox, staticRemoved: await removed, persistent: await flagged, excluded: await excluded };
    } catch (err) {
      ctrl.abort();
      throw err;
    }
  };

  /**
   * Loads one region: its mask (domain format), the tiles at the mask's level that hold it, and
   * what load(region.bbox) would fetch for the fallback levels. Resolves to load()'s result plus
   * `{region, mask, res, bbox}`; pass `{domain, global, mask}` to buildResult with `bbox`.
   * A missing or invalid region file rejects with a DataSourceError (a 404 has status 404).
   */
  const loadRegion = (id) => loadMasked((m, signal) => regionFile(m, id, signal));

  /** Loads a drawn shape's mask (shapes.shapeMask) the way loadRegion loads a region's. */
  const loadShape = (mask) => loadMasked(async () => mask);

  /** A region's validated mask, cached for the session; rejects like loadRegion. Does not abort a load. */
  const regionMask = async (id) => regionFile(await manifest(), id);

  const load = async (bbox) => {
    current?.abort();
    const ctrl = new AbortController();
    current = ctrl;
    const { signal } = ctrl;
    try {
      const m = await manifest();
      const removed = staticRemoved(m);
      const flagged = persistent(m);
      const [d, global] = await Promise.all([domain(m), globalLevel(m)]);
      if (signal.aborted) throw new DataSourceError('aborted', 'superseded by a newer query');
      const need = tilesNeeded(bbox, m, d, { ringOnly: global !== null });
      const excluded = excludedFile(m, need.fine.length === 0);
      const tiles = await fetchPlan(m, need, need.fine, m.chunks ? bboxChunkFilter(bbox) : null, signal);
      return { manifest: m, domain: d, global, tiles, ids: need, staticRemoved: await removed, persistent: await flagged, excluded: await excluded };
    } catch (err) {
      ctrl.abort(); // stops the sibling workers
      throw err;
    }
  };

  // Live data is optional too: missing, invalid or offline means null and the view says so.
  let liveManifestPromise = null;
  const liveTileCache = new Map();
  const live = async (bbox) => {
    if (!liveManifestUrl) return null;
    try {
      liveManifestPromise ??= (async () => {
        const m = await getJson(liveManifestUrl);
        if (validateLiveManifest(m).length) return null;
        const url = domainUrl(m, root);
        const d = url ? await getJson(url) : null;
        return { manifest: m, domain: d && !validateDomain(d).length ? d : null };
      })().catch((err) => { liveManifestPromise = null; throw err; });
      const lm = await liveManifestPromise;
      if (!lm) return null;
      const ids = new Set(tilesForBbox(bbox, lm.manifest));
      const tiles = {};
      for (const id of lm.manifest.tiles.filter((t) => ids.has(t))) {
        if (!liveTileCache.has(id)) {
          const t = await getJson(tileUrl(lm.manifest, id, 0.1, root));
          if (validateLiveTile(t, { manifest: lm.manifest }).length) return null;
          liveTileCache.set(id, t);
        }
        tiles[id] = liveTileCache.get(id);
      }
      return { manifest: lm.manifest, domain: lm.domain, tiles };
    } catch {
      return null;
    }
  };

  return { manifest, overview, places, live, dailyShare, hotspots, domain: async () => domain(await manifest()), load, loadRegion, loadShape, regionMask, cancel: () => current?.abort() };
};
