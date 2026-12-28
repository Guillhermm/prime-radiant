/**
 * Static, indexable pages per country and per state or province, built from the published data.
 *   node pipeline/pages.js --base https://data.primeradiantdata.com --admin1 raw/ne/admin1.geojson --out raw/pages [--only BR,BR-MT]
 * --admin1 is the Natural Earth file publish-data.yml builds the regions from (same URL and sha256).
 * Writes <out>/index.html (/fires/), <out>/<country>/index.html, <out>/<country>/<region>/index.html
 * <out>/sitemap.xml and <out>/countries.json (countriesJson, read by the app's search);
 * `pipeline/publish.js --pages` uploads them (docs/deploy.md, "Fire pages"). An --only run also writes
 * <out>/PARTIAL, which publish.js refuses.
 *
 * Numbers: none is computed here. Each page is loaded with the app's data source and summed by the
 * app's buildResult; year totals, the latest month's comparison and the peak months are the app's
 * verdictModel, yearTotals and peakMonths. A state page is the same load as `#aoi=region:<id>`. A
 * country page is the union of the 0.1 deg masks of all its regions, computed by core's
 * regionMasks as the build does, and loaded like a drawn shape. overview.json and regions/<id>.json
 * hold only the regions with fire in the overview year: every published mask must equal the
 * computed one, and the other regions are loaded from the computed mask. Cells in no admin-1
 * polygon (coast, borders) are in no region and in no country. A country also takes in the polygons
 * without an ISO 3166-2 id, which regionMasks skips and no state page shows (gate V13).
 * Which sentences a page may print is gate V13 (docs/gates/V13.md): see "Gate V13" below.
 * The only other difference from the app: the manifest is read without `chunks`, so whole 10 deg
 * tiles are fetched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { validateOverview } from '../core/schema.js';
import { createDomain } from '../core/domain.js';
import { regionMasks } from '../core/regions.js';
import { REGION_ID } from '../core/schema.js';
import { FIRMS_ACKNOWLEDGMENT, NATURAL_EARTH_CREDIT, SOFTWARE_DOI_URL, currentCitation } from '../core/citation.js';
import { createDataSource, regionUrl } from '../web/src/data-source.js';
import { annualTotals } from '../core/series.js';
import { buildResult, sliceSeries } from '../web/src/view-data.js';
import { binClass } from '../web/src/bins.js';
import { MIN_DENSITY_CELLS } from '../web/src/regions.js';
import { peakMonths, typicalYear, yearTotals } from '../web/src/stats.js';
import { verdictModel } from '../web/src/components/verdict-row.js';
import { spanFromManifest } from '../web/src/components/date-range.js';
import { validateBbox } from '../web/src/state.js';
import { renderShareImages } from './page-image.js';
import { renderIndex, renderPage } from './page-template.js';

export const SITE = 'https://primeradiant.zenus.systems';
export const CONCURRENCY = 8;
/** Parsed responses kept in memory, counted as the bytes of their JSON text. */
export const CACHE_BYTES = 200e6;
/** A data source, with the tiles it has validated, is dropped after this much new JSON. */
export const SOURCE_BYTES = 100e6;

// --- slugs ---

const LETTERS = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', ħ: 'h', ı: 'i', ł: 'l', þ: 'th', ə: 'e' };

/** ASCII, lowercase, hyphens, accents folded; empty when the name has no Latin letter or digit. */
export const slugify = (name) => String(name).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
  .replace(/[ßæœøđðħıłþə]/g, (c) => LETTERS[c]).replace(/['’`ʻ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** `items` ({id, name}) with a `slug`; every item of a colliding slug gets its id appended. */
export const withSlugs = (items) => {
  const base = items.map((x) => slugify(x.name) || slugify(x.id));
  const count = new Map();
  for (const s of base) count.set(s, (count.get(s) ?? 0) + 1);
  return items.map((x, i) => ({ ...x, slug: count.get(base[i]) > 1 ? `${base[i]}-${slugify(x.id)}` : base[i] }));
};

/** Natural Earth names that are abbreviated or out of date -> the name pages and slugs carry (slugs are permanent). */
export const DISPLAY_NAMES = {
  Swaziland: 'Eswatini', Macedonia: 'North Macedonia', 'S. Sudan': 'South Sudan', 'Republic of Serbia': 'Serbia',
  'United Republic of Tanzania': 'Tanzania', 'The Bahamas': 'Bahamas', 'Guinea Bissau': 'Guinea-Bissau',
  'Federated States of Micronesia': 'Micronesia', 'Macau S.A.R': 'Macau',
};

/**
 * The countries of `regions` ({id, name, country, cells, bbox}), by name: {id, name, slug, path, regions}, named as in DISPLAY_NAMES
 * (`source` is the Natural Earth name, the one overview.json uses). `id` is the most
 * common ISO 3166-1 prefix of its region ids (Natural Earth puts Crimea's UA- ids under Russia);
 * when two countries share it (Puerto Rico's ids are US-), the one with fewer regions takes its slug.
 */
export const countriesFrom = (regions) => {
  const by = new Map();
  for (const r of regions) if (r.country) (by.get(r.country) ?? by.set(r.country, []).get(r.country)).push(r);
  const list = [...by].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, own]) => {
    const codes = new Map();
    for (const r of own) { const c = r.id.split('-')[0]; codes.set(c, (codes.get(c) ?? 0) + 1); }
    return { id: [...codes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0], name, own };
  });
  const owner = new Map();
  for (const c of [...list].sort((a, b) => b.own.length - a.own.length)) if (!owner.has(c.id)) owner.set(c.id, c.name);
  return withSlugs(list.map((c) => ({ ...c, source: c.name, name: DISPLAY_NAMES[c.name] ?? c.name }))).map(({ own, ...c }) => {
    if (owner.get(c.id) !== c.source) c.id = c.slug;
    const at = `/fires/${c.slug}/`;
    return { ...c, path: at, regions: withSlugs([...own].sort((a, b) => (a.id < b.id ? -1 : 1))).map((r) => ({ ...r, path: `${at}${r.slug}/`, page: r.cells >= MIN_DENSITY_CELLS })) };
  });
};

// --- masks ---

/** The union of region masks as one mask: each cell once, the bbox of the union. */
export const unionMask = (masks) => {
  const byRow = new Map();
  for (const m of masks) for (const [j, runs] of Object.entries(m.rows)) (byRow.get(j) ?? byRow.set(j, []).get(j)).push(...runs);
  const rows = {};
  for (const [j, runs] of [...byRow].sort((a, b) => a[0] - b[0])) {
    const out = [];
    for (const [a, b] of runs.sort((p, q) => p[0] - q[0])) {
      const last = out.at(-1);
      if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
      else out.push([a, b]);
    }
    rows[j] = out;
  }
  const b = masks.map((m) => m.bbox);
  return { res: 0.1, bbox: [Math.min(...b.map((x) => x[0])), Math.min(...b.map((x) => x[1])), Math.max(...b.map((x) => x[2])), Math.max(...b.map((x) => x[3]))], rows };
};

/**
 * The region masks of the admin-1 file, each with `cells` (its in-domain cells, counted as
 * overview.js does), and `extras`: country name -> the mask of its polygons without an ISO 3166-2
 * id, for the country union only. Those are given placeholder ids and put after every other
 * feature, so no published mask changes and no cell is counted twice.
 */
export const regionsFrom = (admin1, domain = null) => {
  const lookup = domain ? createDomain(domain) : null;
  const coded = (f) => REGION_ID.test(f.properties?.iso_3166_2 ?? '');
  const countryOf = (f) => String(f.properties?.country ?? f.properties?.admin ?? '');
  const ids = new Map();
  const rest = admin1.features.filter((f) => !coded(f) && countryOf(f)).map((f) => {
    const country = countryOf(f);
    const id = ids.get(country) ?? ids.set(country, `ZZ-${ids.size.toString(36).toUpperCase()}`).get(country);
    return { ...f, properties: { ...f.properties, iso_3166_2: id } };
  });
  const placeholder = new Set(ids.values());
  const masks = regionMasks({ ...admin1, features: [...admin1.features.filter(coded), ...rest] });
  return {
    regions: masks.filter((m) => !placeholder.has(m.id)).map((m) => ({
      ...m,
      cells: Object.entries(m.rows).reduce((a, [j, runs]) => a + runs.reduce((b, [x0, x1]) => b + (lookup ? lookup.count(x0, x1, Number(j), Number(j)) : x1 - x0 + 1), 0), 0),
    })),
    extras: new Map(masks.filter((m) => placeholder.has(m.id)).map((m) => [m.country, m])),
  };
};

/** Throws unless a published regions/<id>.json holds exactly the computed mask. */
export const assertSameMask = (published, computed) => {
  const text = (m) => JSON.stringify([m.res, m.bbox, Object.entries(m.rows)]);
  if (!computed) throw new Error(`pages: published region ${published.id} is not in the admin-1 file`);
  if (text(published) !== text(computed)) throw new Error(`pages: published mask of ${computed.id} differs from the one computed from the admin-1 file`);
};

/** A box the app can open and that is not most of the globe: a country across 180 deg spans nearly 360. */
export const usableBox = (bbox) => (bbox && bbox[2] - bbox[0] <= 180 && validateBbox(bbox) === null ? bbox : null);

// --- fetching ---

/**
 * A fetch for createDataSource over `base`: maps the app's data/... URLs onto it, keeps at most
 * `concurrency` requests in flight, retries transient failures, drops `chunks` from the manifest
 * and keeps the newest responses up to `cacheBytes`. The first request that fails for good is
 * remembered in `failure()`: the data source turns some failures into null, and a page must not
 * be written from them.
 */
export const createBaseFetch = ({ base, fetchFn = fetch, concurrency = CONCURRENCY, cacheBytes = CACHE_BYTES, attempts = 4, backoff = (i) => 500 * 2 ** i }) => {
  const root = base.replace(/\/+$/, '');
  const cache = new Map();
  let bytes = 0;
  let failed = null;
  let pinned = null; // the root manifest: read once, so a publish during the run cannot mix two builds
  let active = 0;
  // Where the time goes: requests, JSON characters, wall time with a request in flight, parsing.
  const stats = { requests: 0, bytes: 0, busyMs: 0, parseMs: 0 };
  let since = 0;
  const queue = [];
  const slot = async (fn) => {
    if (active >= concurrency) await new Promise((r) => queue.push(r));
    else active++;
    if (active === 1 && !since) since = Date.now();
    try {
      return await fn();
    } finally {
      const next = queue.shift();
      if (next) next(); else active--;
      if (!active) { stats.busyMs += Date.now() - since; since = 0; }
    }
  };
  const drop = (key) => { bytes -= cache.get(key)?.size ?? 0; cache.delete(key); };
  const keep = (key, doc, size) => {
    drop(key);
    cache.set(key, { doc, size });
    bytes += size;
    for (const k of cache.keys()) { if (bytes <= cacheBytes || cache.size === 1) break; drop(k); }
  };
  const ok = (doc) => ({ ok: true, status: 200, json: async () => doc });
  const download = async (url, signal) => {
    for (let i = 0; ; i++) {
      const last = i === attempts - 1;
      try {
        const res = await fetchFn(url, { signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]) });
        if (res.ok) return { status: 200, text: await res.text() };
        if (last || (res.status !== 408 && res.status !== 429 && res.status < 500)) return { status: res.status };
      } catch (err) {
        if (signal?.aborted || last) throw err;
      }
      await sleep(backoff(i));
    }
  };
  const get = async (url, init = {}) => {
    const rel = url.replace(/^data\//, '').split('?')[0];
    if (rel === 'manifest.json' && pinned) return ok(pinned);
    if (init.cache === 'no-store') drop(rel);
    const hit = cache.get(rel);
    if (hit) { cache.delete(rel); cache.set(rel, hit); return ok(hit.doc); }
    return slot(async () => {
      let got;
      try {
        got = await download(`${root}/${url.replace(/^data\//, '')}`, init.signal);
      } catch (err) {
        if (!init.signal?.aborted) failed ??= new Error(`pages: could not fetch ${root}/${rel}: ${err.cause?.message ?? err.message}`);
        throw err;
      }
      if (got.status !== 200) {
        failed ??= new Error(`pages: ${root}/${rel} answered ${got.status}`);
        return { ok: false, status: got.status };
      }
      let doc;
      const t = Date.now();
      stats.requests++;
      stats.bytes += got.text.length;
      try {
        doc = JSON.parse(got.text);
      } catch (err) {
        return { ok: true, status: 200, json: async () => { throw err; } };
      }
      stats.parseMs += Date.now() - t;
      if (rel === 'manifest.json') { const { chunks, ...rest } = doc; doc = pinned = rest; }
      else keep(rel, doc, got.text.length);
      return ok(doc);
    });
  };
  return { fetchFn: get, failure: () => failed, stats: () => ({ ...stats }) };
};

/** What the data source loads for a region (`{id}`, the loadRegion path) or a mask (`{mask}`, the loadShape path). */
export const loadData = async (source, { id = null, mask = null }) => (mask ? source.loadShape(mask) : source.loadRegion(id));

/** buildResult over loaded data, from and to the manifest's span as main.js sets them. */
export const modelResult = (data, country) => {
  const { bbox, manifest, tiles, domain, global, mask, staticRemoved, persistent, excluded } = data;
  const span = spanFromManifest(manifest);
  return buildResult({ bbox, from: span?.from ?? null, to: span?.to ?? null, manifest, tiles, domain, global, mask, staticRemoved, persistent, excluded, country });
};

/** The app's result for a whole record of a region or a mask. */
export const loadResult = async (source, { country, ...spec }) => modelResult(await loadData(source, spec), country);

// --- model ---


/** What the page's numbers rest on, from the result: nothing here decides a sentence (Gate V13 does). */
export const signalsOf = (result) => {
  const R = result.harmonized.R;
  return {
    ratioLevel: R?.level ?? null,
    borrowed: Boolean(R && R.level !== 'aoi'),
    R: R ? { value: R.value, ci: R.ci, usable: R.usable, perMonth: R.perMonth?.map((m) => m.value) ?? null } : null,
    maskedShare: result.staticSources?.share ?? null,
    persistent: Boolean(result.persistentSources?.cells),
  };
};

// --- Gate V13 (docs/gates/V13.md): when a page may say a sentence. The cuts are our assumption. ---

/** VIIRS S-NPP starts in 2012: earlier years of the harmonized series are MODIS x R. */
export const VIIRS_FROM = 2012;
/** V13 item 2: the year's top month falls in or next to the peak month in more than this share of years (assumption). */
export const PEAK_YEAR_SHARE = 0.5;
/** V13 item 3: a busiest year needs this many fire-cell-days (assumption), */
export const BUSIEST_MIN_TOTAL = 30;
/** this lead over the second year, as a share of its own total (assumption), */
export const BUSIEST_MIN_LEAD = 0.05;
/** and a static-source mask that removed less than this share of the detections (assumption). */
export const BUSIEST_MASKED_BELOW = 0.2;
/** V13 item 4: the latest month is compared only with a median of at least this (assumption) */
export const LATEST_MIN_MEDIAN = 30;
/** and a difference of at least this share of the median (assumption). */
export const LATEST_MIN_DIFF = 0.25;

/**
 * Whether "usually peak around {Month}" holds (V13 item 2): a peak month of the record (`typical`)
 * is within one month (December and January are neighbors) of a peak month of 2012 on, and in more
 * than PEAK_YEAR_SHARE of the complete years from 2012 with fire the top month is a record peak
 * month or a neighbor. `series` is the harmonized series; ties count for every tied month.
 */
export const peakStable = (series, typical, partialMonths = []) => {
  const record = peakMonths(typical).map((t) => t.month);
  if (!record.length) return false;
  const near = new Set(record.flatMap((m) => [((m + 10) % 12) + 1, m, (m % 12) + 1]));
  const since = sliceSeries(series, `${VIIRS_FROM}-01`, null);
  if (!peakMonths(typicalYear(since, { partialMonths })).some((t) => near.has(t.month))) return false;
  const [y0, m0] = since.start.split('-').map(Number);
  const years = new Map();
  since.values.forEach((value, i) => {
    const at = m0 - 1 + i;
    const year = y0 + Math.floor(at / 12);
    if (value !== null) (years.get(year) ?? years.set(year, []).get(year)).push({ month: (at % 12) + 1, value });
  });
  const tops = [...years.values()].filter((y) => y.length === 12).map((y) => ({ y, max: Math.max(...y.map((c) => c.value)) })).filter((t) => t.max > 0);
  const hits = tops.filter((t) => t.y.some((c) => c.value === t.max && near.has(c.month))).length;
  return tops.length > 0 && hits / tops.length > PEAK_YEAR_SHARE;
};

/** All 12 monthly medians are 0. It does not mean most years have no fire (V13, "No peak month"). */
export const everyMonthlyMedianZero = (typical) => typical.every((t) => t.median === 0);

/**
 * The busiest complete year since 2012 on the harmonized calendar cells (V13 item 3), shown only
 * with enough fire-cell-days, a clear lead over the second year and a low static-source share:
 * {show, years: [year] or [], total or null}.
 */
export const busiestYearShown = (cells, maskedShare, maskFile = true) => {
  const years = new Map();
  for (const c of cells) if (c.year >= VIIRS_FROM && c.value !== null) (years.get(c.year) ?? years.set(c.year, []).get(c.year)).push(c.value);
  const [top, second] = [...years].filter(([, v]) => v.length === 12).map(([year, v]) => ({ year, total: v.reduce((a, b) => a + b, 0) })).sort((a, b) => b.total - a.total);
  const show = Boolean(second) && top.total >= BUSIEST_MIN_TOTAL && (top.total - second.total) / top.total >= BUSIEST_MIN_LEAD && (maskedShare === null ? !maskFile : maskedShare < BUSIEST_MASKED_BELOW);
  return { show, years: show ? [top.year] : [], total: show ? top.total : null };
};

/** Whether the latest month may be called above or below its median, or by how much (V13 item 4). */
export const latestComparable = (value, median) => value !== null && median !== null && median >= LATEST_MIN_MEDIAN && Math.abs(value - median) >= LATEST_MIN_DIFF * median;

/** The plain lines every page carries. */
export const notesOf = (generated) => ({
  notFires: 'A fire-cell-day is one 0.1\u00b0 square (about 11 km) with fire detected on one day. It is not a count of fires or an area burned.',
  zero: '0 means no fire was detected. A dash means no comparable data. Before July 2002 only one of the two MODIS satellites flew.',
  estimated: 'Values before 2012 are estimated from MODIS.',
  provisional: 'Provisional months (*) use near-real-time data and may change.',
  staticSources: 'Known static heat sources, such as gas flares and volcanoes, are removed; some may remain.',
  built: generated ? `Built from data generated on ${generated.slice(0, 10)}.` : null,
});

/**
 * A published region opens as itself. A country, or a region the build publishes no mask for, opens
 * `box`, which is not its outline; with no usable box the link is the app's home.
 */
export const appLinkOf = ({ kind, id, name, published = true, box = null }) => {
  if (kind === 'region' && published) return { href: `/#aoi=region:${id}&view=calendar`, approximate: false, home: false };
  if (!box) return { href: '/', approximate: false, home: true };
  return { href: `/#aoi=bbox:${box.join(',')}&name=${encodeURIComponent(name)}&view=calendar`, approximate: true, home: false };
};

const caveatOf = (c) => ({ id: c.id, short: c.short, text: c.sentence ?? c.long, detail: c.detail ?? [] });

/**
 * The page's data, JSON-serializable. Every number comes from `result` (buildResult) or from the
 * app's view functions over it; `meta` carries names and links only.
 *
 * meta: {kind: 'country'|'region', id, name, country: {name, slug, path}|null (null on a country
 *   page), slug, path, siblings: [{name, path}], children: [{name, path}], small: [region meta for
 *   appLinkOf], published, box (appLinkOf), basis: {regions, unassignedCellsLeftOut}|null}
 *
 * returns {
 *   kind, id, name, slug, path, country,
 *   appLink: {href, approximate, home},    // approximate: the app opens a box, not the outline;
 *                                          // home: no usable box (180 deg crossing), the link is '/'
 *   unit: 'fire-cell-days', dataVersion, generated (ISO time of the data build),
 *   record: {from, to},                    // "YYYY-MM", the app's full span
 *   aoiKm2,                                // the area the app bins densities by
 *   months: [{year, month, value, bin, median, status, provisional, flags}],
 *       // value null: no comparable data; 0: none detected. A month not listed is outside the record.
 *       // bin: the app's density class (web/src/bins.js binClass): 0..6 or 'nodata'. median null: not enough history.
 *       // status 'no-data'|'partial'|'harmonized'|'observed'
 *   typical: [{month, median, from, to}],  // 12 entries, unvalidated: show as Preview
 *   peakMonths: [1..12],                   // Preview; empty without a recurring season
 *   peak: {stable},                        // peakStable: else no month stands out from year to year
 *   everyMonthlyMedianZero,                // never "satellites detect no fire in most years"
 *   years: [{year, total, partial, terraOnly, first, last}],  // newest first; total null: no data
 *   busiestYear: {show, years, total},     // busiestYearShown, since 2012: print only this
 *   latest: {year, month, value, median, partial, provisional, eyebrow,
 *            comparable, compare: {kind, text, dir, pill}|null}|null,  // no rank; compare only when comparable
 *   signals: {ratioLevel, borrowed, R, maskedShare, persistent},  // signalsOf, information only
 *   notes: {notFires, zero, estimated, provisional, staticSources, built},  // notesOf
 *   caveats: {fixed, triggered, more},     // each {id, short, text, detail}
 *   siblings, children, small: [{id, name, appLink, approximate, home}],
 *   basis: {regions, unassignedCellsLeftOut, statesDoNotSum}|null,  // country pages: states summed; coast
 *                                          // and border cells in no polygon are left out; one R per page
 *   credits: {acknowledgment, citation, boundaries, software}
 * }
 */
export const pageModel = (result, meta) => {
  const { kind, id, name, country = null, slug, path: at, siblings = [], children = [], small = [], basis = null } = meta;
  const { cells, typical, manifest, caveatView } = result;
  const verdict = verdictModel(result);
  const years = yearTotals(cells);
  const last = cells.at(-1) ?? null;
  const signals = signalsOf(result);
  const comparable = Boolean(last) && latestComparable(last.value, last.median ?? null);
  return {
    kind, id, name, slug, path: at, country,
    appLink: appLinkOf(meta),
    unit: 'fire-cell-days',
    dataVersion: manifest.dataVersion,
    generated: manifest.generated_at ?? null,
    record: { from: result.from, to: result.to },
    aoiKm2: result.aoiKm2,
    months: cells.map((c) => ({ year: c.year, month: c.month, value: c.value, bin: binClass(c.value, result.aoiKm2), median: c.median ?? null, status: c.status, provisional: c.provisional, flags: c.flags })),
    typical,
    peakMonths: peakMonths(typical).map((t) => t.month),
    peak: { stable: peakStable(result.harmonized.series, typical, result.partialMonths) },
    everyMonthlyMedianZero: everyMonthlyMedianZero(typical),
    years: years.map(({ share, busiest, ...y }) => y),
    busiestYear: busiestYearShown(result.allCells, signals.maskedShare, Boolean(manifest.masked)),
    signals,
    notes: notesOf(manifest.generated_at ?? null),
    latest: last && {
      year: last.year, month: last.month, value: last.value, median: last.median ?? null, partial: last.status === 'partial',
      provisional: verdict.latest.provisional, eyebrow: verdict.latest.eyebrow,
      comparable, compare: comparable ? verdict.latest.compare : null,
    },
    caveats: { fixed: caveatView.fixed.map(caveatOf), triggered: caveatView.triggered.map(caveatOf), more: caveatView.rest.map(caveatOf) },
    siblings, children,
    small: small.map((r) => { const { href, ...flags } = appLinkOf({ kind: 'region', ...r }); return { id: r.id, name: r.name, appLink: href, ...flags }; }),
    basis,
    credits: { acknowledgment: FIRMS_ACKNOWLEDGMENT, citation: currentCitation(manifest.citation) ?? null, boundaries: NATURAL_EARTH_CREDIT, software: SOFTWARE_DOI_URL },
  };
};

// --- generation ---

/** A place with no comparable value in any month has no record to show, so no page. */
export const hasRecord = (model) => model.months.some((m) => m.value !== null);

/** The models that get a page, their links to the ones that do not removed. */
export const publishable = (models) => {
  const gone = new Set(models.filter((m) => !hasRecord(m)).map((m) => m.path));
  const kept = (links) => links.filter((l) => !gone.has(l.path));
  return models.filter((m) => !gone.has(m.path)).map((m) => ({ ...m, siblings: kept(m.siblings), children: kept(m.children) }));
};

export const sitemapXml = (paths, lastmod) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((p) => `  <url><loc>${SITE}${p}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`;

const link = (x) => ({ name: x.name, path: x.path });

const aliasesOf = (name) => Object.keys(DISPLAY_NAMES).filter((k) => DISPLAY_NAMES[k] === name);
const listed = (model) => {
  const aliases = aliasesOf(model.name);
  return aliases.length ? { ...link(model), aliases } : link(model);
};

/** /fires/countries.json: the country pages among `models`, by name, for the app's search. */
export const countriesJson = (models) => `${JSON.stringify({ schema: 1, countries: models.filter((m) => m.kind === 'country').map(listed).sort((a, b) => a.name.localeCompare(b.name, 'en')) })}\n`;

/**
 * The pages to write, ordered by the 10 deg tile at their center so shared tiles stay cached.
 * `published` holds the region ids with a mask in the build; `boxes` the overview.countries boxes
 * by name, the fallback for a country whose own box is not usable.
 */
export const planPages = (countries, only = null, { published = null, boxes = new Map() } = {}) => {
  const jobs = [];
  const byName = (a, b) => (a.name < b.name ? -1 : 1);
  const boxOf = (masks) => unionMask(masks.map((r) => ({ rows: {}, bbox: r.bbox }))).bbox;
  const linkMeta = (r) => ({ id: r.id, name: r.name, published: !published || published.has(r.id), box: usableBox(r.bbox) });
  for (const c of countries) {
    const paged = c.regions.filter((r) => r.page).sort(byName);
    const all = boxOf([...c.regions, ...(c.extra ? [c.extra] : [])]);
    jobs.push({ kind: 'country', id: c.id, regions: c.regions, extra: c.extra ?? null, bbox: all, meta: {
      kind: 'country', id: c.id, name: c.name, country: null, slug: c.slug, path: c.path,
      box: usableBox(all) ?? usableBox(boxes.get(c.source ?? c.name)),
      children: paged.map(link), small: c.regions.filter((r) => !r.page).sort(byName).map(linkMeta),
      basis: { regions: c.regions.length, unassignedCellsLeftOut: true, statesDoNotSum: true },
    } });
    for (const r of paged) {
      jobs.push({ kind: 'region', id: r.id, regions: [r], bbox: r.bbox, meta: {
        ...linkMeta(r), kind: 'region', country: { name: c.name, slug: c.slug, path: c.path }, slug: r.slug, path: r.path,
        siblings: paged.filter((x) => x.id !== r.id).map(link),
      } });
    }
  }
  const unknown = (only ?? []).filter((id) => !jobs.some((j) => j.id === id));
  if (unknown.length) throw new Error(`pages: no page for ${unknown.join(', ')}`);
  const tile = ({ bbox: [w, s, e, n] }) => Math.floor(((s + n) / 2 + 90) / 10) * 36 + Math.floor(((w + e) / 2 + 180) / 10);
  return jobs.filter((j) => !only || only.includes(j.id)).sort((a, b) => tile(a) - tile(b));
};

/**
 * Generates the pages into `out`. They are written next to it and moved into place at the end, so a
 * failed run leaves the previous output; an existing `out` that holds no index.html is refused.
 */
export const generate = async ({ base, out, admin1, only = null, fetchFn = fetch, log = console.log, shareImages = renderShareImages, requireImages = false, ...fetchOptions }) => {
  if (fs.existsSync(out) && fs.readdirSync(out).length && !fs.existsSync(path.join(out, 'index.html'))) throw new Error(`pages: ${out} is not a pages folder, not replacing it`);
  const io = createBaseFetch({ base, fetchFn, ...fetchOptions });
  // A data source keeps every tile it validated, so consecutive pages (ordered by tile) share one and it
  // is replaced before it holds much more than the bounded cache in `io`.
  const newSource = () => createDataSource({ manifestUrl: 'data/manifest.json', withPlaces: false, fetchFn: io.fetchFn, concurrency: CONCURRENCY });
  const fail = (err) => { throw io.failure() ?? err; };
  // Every failure of one place says which one; the fetch layer's message carries the URL.
  const failAt = (what, err) => {
    const reason = (io.failure() ?? err).message.replace(/^pages: /, '');
    throw new Error(`pages: ${what}: ${reason}`, { cause: err });
  };

  const manifest = await newSource().manifest().catch(fail);
  const overview = await io.fetchFn(`${manifest.base_url}overview.json`).then((r) => (r.ok ? r.json() : null)).catch(fail);
  if (io.failure()) throw io.failure();
  if (validateOverview(overview).length || !overview.regions?.length) throw new Error('pages: overview.json is invalid or lists no region');
  const seen = new Set();
  for (const { id } of overview.regions) {
    if (seen.has(id)) throw new Error(`pages: overview.json lists region ${id} twice`);
    seen.add(id);
  }
  const times = { masks: 0, published: 0, load: 0, model: 0, images: 0, render: 0 };
  let mark = Date.now();
  const lap = (key) => { const now = Date.now(); times[key] += now - mark; mark = now; };
  const domain = await newSource().domain().catch(fail);
  const { regions, extras } = regionsFrom(admin1, domain);
  const computed = new Map(regions.map((r) => [r.id, r]));
  lap('masks');
  // Every published mask, not only the pages': a different admin-1 file would sum other cells.
  const queue = [...seen];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      try {
        const res = await io.fetchFn(regionUrl(manifest, id));
        if (!res.ok) throw new Error(`regions/${id}.json is missing`);
        assertSameMask(await res.json(), computed.get(id));
      } catch (err) {
        failAt(`region ${id}`, err);
      }
    }
  }));
  lap('published');
  const countries = countriesFrom(regions).map((c) => ({ ...c, extra: extras.get(c.source) ?? null }));
  const jobs = planPages(countries, only, { published: seen, boxes: new Map((overview.countries ?? []).map((c) => [c.country, c.bbox])) });
  const planned = jobs.length;
  log(`pages: ${manifest.dataVersion}, ${planned} pages of ${countries.length} countries, ${regions.length} regions`);
  // A mask the build does not publish is loaded from the computed one, as a drawn shape.
  const maskOf = (source, r) => (seen.has(r.id) ? source.regionMask(r.id) : computed.get(r.id));

  const tmp = `${path.resolve(out)}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  const write = (urlPath, text) => {
    const file = path.join(tmp, urlPath.replace(/^\/fires\//, ''), urlPath.endsWith('/') ? 'index.html' : '');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };

  const loaded = [];
  let done = 0;
  let source = null;
  let since = 0;
  for (const job of jobs) {
    const started = Date.now();
    if (!source || io.stats().bytes - since > SOURCE_BYTES) {
      source = newSource();
      since = io.stats().bytes;
    }
    let result;
    try {
      const country = job.meta.country?.name ?? job.meta.name;
      const spec = job.kind === 'country'
        ? { mask: unionMask([...await Promise.all(job.regions.map((r) => maskOf(source, r))), ...(job.extra ? [job.extra] : [])]), country }
        : seen.has(job.id) ? { id: job.id, country } : { mask: unionMask([computed.get(job.id)]), country };
      mark = Date.now();
      const data = await loadData(source, spec);
      lap('load');
      result = modelResult(data, country);
      // The app only warns or falls back when one of these is missing or invalid; a page fails instead.
      const lost = [[manifest.masked, data.staticRemoved, 'masked.json'], [manifest.persistent, data.persistent, 'persistent.json']].filter(([listed, got]) => listed && got === null && !result.domain.outside);
      if (lost.length && result.sensors.viirs.values.some((v) => v > 0)) throw new Error(`${lost.map(([, , f]) => f).join(', ')} missing or invalid`);
      if (io.failure()) throw io.failure();
      loaded.push({ ...pageModel(result, job.meta), ms: Date.now() - started });
    } catch (err) {
      failAt(`${job.id} (${job.meta.path})`, err);
    }
    lap('model');
    if (++done % 100 === 0) log(`pages: ${done} of ${jobs.length}`);
  }

  const written = publishable(loaded);
  mark = Date.now();
  // share.png beside each index.html; a page left without one (no Chrome, or it failed) says so to the template.
  const imageOf = (model) => path.join(tmp, model.path.replace(/^\/fires\//, ''), 'share.png');
  const rendered = await shareImages(written, imageOf, { log });
  // Publishing a set without them would delete the published share.png files as stale.
  if (requireImages && rendered.size < written.length) throw new Error(`pages: ${written.length - rendered.size} of ${written.length} share images were not rendered`);
  lap('images');
  for (const model of written) {
    try {
      write(model.path, renderPage({ ...model, shareImage: rendered.has(model.path) }));
    } catch (err) {
      failAt(`${model.id} (${model.path}), rendering`, err);
    }
  }
  lap('render');
  if (written.length < loaded.length) log(`pages: ${loaded.length - written.length} places without comparable data, no page`);
  const paths = new Set(written.map((w) => w.path));
  write('/fires/', renderIndex({ path: '/fires/', dataVersion: manifest.dataVersion, countries: countries.filter((c) => paths.has(c.path)).map(link) }));
  write('/fires/sitemap.xml', sitemapXml(['/fires/', ...[...paths].sort()], manifest.generated_at?.slice(0, 10)));
  write('/fires/countries.json', countriesJson(written));
  if (only) write('/fires/PARTIAL', `--only ${only.join(',')}\n`);
  fs.rmSync(out, { recursive: true, force: true });
  fs.renameSync(tmp, out);
  return { dataVersion: manifest.dataVersion, times, fetched: io.stats(), pages: written.map(({ id, path: at, ms }) => ({ id, path: at, ms })) };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { base: { type: 'string' }, admin1: { type: 'string' }, out: { type: 'string' }, only: { type: 'string' } } });
  if (!values.base || !values.out || !values.admin1) {
    console.error('usage: node pipeline/pages.js --base <data url> --admin1 <geojson> --out <dir> [--only BR,BR-MT]');
    process.exit(2);
  }
  const started = Date.now();
  generate({ base: values.base, out: values.out, admin1: JSON.parse(fs.readFileSync(values.admin1, 'utf8')), requireImages: Boolean(process.env.REQUIRE_CHROME), only: values.only?.split(',').map((s) => s.trim()).filter(Boolean) ?? null })
    .then(({ pages, times, fetched }) => {
      const sec = (ms) => `${(ms / 1000).toFixed(1)} s`;
      console.log(`pages: admin-1 masks ${sec(times.masks)}, published masks ${sec(times.published)}, loading ${sec(times.load)}, computing ${sec(times.model)}, share images ${sec(times.images)}, rendering ${sec(times.render)}`);
      console.log(`pages: ${fetched.requests} requests, ${Math.round(fetched.bytes / 1e6)} MB of JSON, ${sec(fetched.busyMs)} with a request in flight, ${sec(fetched.parseMs)} parsing`);
      for (const p of values.only ? pages : []) console.log(`pages: ${p.id} ${(p.ms / 1000).toFixed(1)} s`);
      console.log(`pages: ${pages.length} pages in ${((Date.now() - started) / 1000).toFixed(1)} s, peak memory ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
    })
    .catch((e) => { console.error(e.message); console.error((e.cause ?? e).stack); process.exitCode = 1; });
}
