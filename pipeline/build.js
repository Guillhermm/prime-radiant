/**
 * Build CLI: FIRMS archive files -> tiles + manifest.
 *   node pipeline/build.js --in raw/country --in raw/firms-2026 --out data/ [--bbox w,s,e,n]
 *     [--domain pipeline/domain/brazil.geojson] [--admin1 pipeline/domain/brazil-admin1.geojson]
 *     [--products raw/area-2026/products.json]  (writes nrt_months to the manifest)
 *     [--persistent-prev file.json|none]  (previous persistent.json for the sticky set; default: the live site, --site URL)
 *     [--hotspots-month YYYY-MM]  (spill only that month's hotspot rows; nothing is exported when the input ends before its last day)
 * With --domain, records outside the polygon are dropped (clipped_by_domain) after the bbox
 * prefilter and domain.json is written next to the manifest. Coverage still counts them.
 * Archive files only: NRT records (no `type` field) are skipped and counted. One year at a
 * time: files are grouped by the year in their name (or their folder), and the dedupe set of
 * a year is dropped once its files are binned. Files with no year in either come last.
 * A first pass over the same files builds the static-source mask (pipeline/static-mask.js); type-0
 * records in a masked cell are dropped and counted as static_masked. `staticMask: false` skips it.
 * The S-NPP fire-cell-days of the same pass also feed daily-share.json (pipeline/tile-share.js; `dailyShare: false` skips it).
 * The same pass keeps the individual records (any type, no mask) of the last complete month for
 * the hotspot export (pipeline/hotspots.js): hotspots/x{tx}y{ty}.json and manifest.hotspots.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { checkBbox } from '../core/tiles.js';
import { polygonsOf, bboxOfPolygons, createClipper } from '../core/domain.js';
import { readFirms, newStats } from './read.js';
import { binRecords, createBinResult } from './bin.js';
import { createCoverage, buildManifest, coverageIndexes, nrtMonthsOf } from './manifest.js';
import { compareTileIds, writeTileSet } from './write-tiles.js';
import { compactInto, countsOf, createStore, tileIdsOf, totalsOf } from './compact.js';
import { regionOf, writeOverview } from './overview.js';
import { createPlaces } from './places.js';
import { writePlaces } from './gazetteer.js';
import { writeGlobalLevel } from './levels.js';
import { buildPersistent, persistentInfo, fetchPersistentPrev, checkPrev, SITE } from './persistent.js';
import { buildExcluded, excludedInfo } from './excluded.js';
import { createHotspots, productOf } from './hotspots.js';
import { createMaskedTally, MASKED_WINDOW } from './masked.js';
import { buildDailyShare, createTileShare, dailyShareInfo } from './tile-share.js';
import { locate } from '../core/grid.js';
import { createMaskBuilder, maskKey, serializeMask, STATIC_MASK } from './static-mask.js';

const EXT = /\.(csv|csv\.gz|zip|dbf)$/i;

function listFiles(p) {
  const st = fs.statSync(p);
  if (st.isFile()) return EXT.test(p) ? [p] : [];
  return fs.readdirSync(p).sort().flatMap((n) => listFiles(path.join(p, n)));
}

/** Year of a file from its name, else from its folder name; null when neither has one. */
export function yearOf(file) {
  const re = /(?:^|[^0-9])((?:19|20)\d\d)(?:[^0-9]|$)/;
  return re.exec(path.basename(file))?.[1] ?? re.exec(path.basename(path.dirname(file)))?.[1] ?? null;
}

export function inBbox([w, s, e, n], lon, lat) {
  const lonOk = w <= e ? lon >= w && lon <= e : lon >= w || lon <= e;
  return lonOk && lat >= s && lat <= n;
}

/**
 * @param {{inputs: string[], outDir: string, bbox?: number[], month0?: string, dataVersion?: string,
 *   generatedAt?: string, baseUrl?: string, domainFile?: string, admin1File?: string, staticMask?: boolean, productsFile?: string, hotspotsMonth?: string, dailyShare?: boolean, persistentPrev?: object|null}} o
 * `persistentPrev` is the previously published persistent.json (sticky set, gate V12 claim C); null or omitted: none.
 */
export async function build({ inputs, outDir, bbox, month0 = '2000-01', dataVersion, generatedAt = new Date().toISOString(), baseUrl = 'data/', domainFile, admin1File, staticMask = true, productsFile, hotspotsMonth, dailyShare = true, persistentPrev = null }) {
  const t0 = performance.now();
  if (bbox) checkBbox(bbox);
  let clipper, domainBox, domainInfo, region = null;
  if (domainFile) {
    const gj = JSON.parse(fs.readFileSync(domainFile, 'utf8'));
    const polys = polygonsOf(gj);
    clipper = createClipper(polys);
    region = regionOf(gj);
    domainBox = bboxOfPolygons(polys);
    domainInfo = { id: gj.domain?.id ?? path.basename(domainFile, '.geojson'), version: String(gj.domain?.version ?? 'unknown'), file: 'domain.json', res: 0.1 };
  }
  const files = inputs.flatMap(listFiles);
  if (!files.length) throw new Error('no .csv, .csv.gz, .zip or .dbf files found in the inputs');
  const groups = new Map();
  for (const f of files) {
    const y = yearOf(f);
    (groups.get(y) ?? groups.set(y, []).get(y)).push(f);
  }
  const order = [...groups.keys()].sort((a, b) => (a === null) - (b === null) || String(a).localeCompare(String(b)));

  const inArea = (rec) => (!bbox || inBbox(bbox, rec.lon, rec.lat))
    && (!clipper || (inBbox(domainBox, rec.lon, rec.lat) && clipper.contains(rec.lon, rec.lat)));
  let mask = null;
  let maskStats = null;
  if (staticMask) {
    const mb = createMaskBuilder();
    for (const y of order) {
      // MODIS seeds nothing (pipeline/static-mask.js); its files are named modis_* by FIRMS.
      for (const f of groups.get(y).filter((g) => !/^modis/i.test(path.basename(g)))) {
        const rs = newStats();
        rs.allTypes = true;
        mb.startFile();
        // Typed sources outside the area still mask their neighbors inside it.
        for await (const rec of readFirms(f, rs)) if (rec.hasType && (rec.type !== 0 || inArea(rec))) mb.add(rec);
        mb.endFile();
      }
    }
    ({ mask, stats: maskStats } = mb.finish());
  }
  let staticMasked = 0;

  const into = createBinResult();
  const maskedTally = createMaskedTally(into.dedupe);
  const store = createStore();
  const share = dailyShare ? createTileShare() : null;
  const coverage = createCoverage();
  const hotspots = createHotspots({ month: hotspotsMonth });
  const reader = { read: 0, accepted: 0, rejected: {} };
  let clipped = 0;
  let clippedByDomain = 0;
  for (const y of order) {
    for (const f of groups.get(y)) {
      const rs = newStats();
      const product = productOf(f);
      rs.allTypes = true; // every type is read for the hotspot rows; the tiles still take type 0 only
      rs.detail = true;
      rs.seen = (sat, day, hasType) => { if (hasType && day.slice(0, 7) >= month0) coverage.addDay(sat, day); };
      const tap = async function* () {
        for await (const rec of readFirms(f, rs)) {
          if (rec.hasType && rec.type !== 0) {
            rs.accepted--;
            rs.rejected.type_excluded = (rs.rejected.type_excluded ?? 0) + 1;
            if (inArea(rec)) hotspots.add(rec, product);
            continue;
          }
          if (rec.hasType && rec.utcDay.slice(0, 7) >= month0) coverage.add(rec);
          if (bbox && !inBbox(bbox, rec.lon, rec.lat)) { clipped++; continue; }
          if (clipper && !(inBbox(domainBox, rec.lon, rec.lat) && clipper.contains(rec.lon, rec.lat))) { clippedByDomain++; continue; }
          hotspots.add(rec, product);
          if (mask && rec.hasType && mask.has(maskKey(rec.lat, rec.lon))) { staticMasked++; maskedTally.add(rec); continue; }
          if (share && rec.hasType && rec.satellite === 'SNPP') {
            // The fire-cell-day is unique when the dedupe has not seen it yet: binRecords adds it right after this yield.
            try {
              const l = locate(rec.lon, rec.lat);
              if (!into.dedupe.has('viirs', l.tile, l.cell, rec.utcDay)) share.add(l.tile, rec.utcDay);
            } catch { /* a bad coordinate is rejected by binRecords and counted there */ }
          }
          yield rec;
        }
      };
      await binRecords(tap(), { month0, into });
      reader.read += rs.read;
      reader.accepted += rs.accepted;
      for (const [k, v] of Object.entries(rs.rejected)) reader.rejected[k] = (reader.rejected[k] ?? 0) + v;
    }
    if (y !== null) {
      maskedTally.closeYear(y);
      into.dedupe.dropYear(y);
      compactInto(store, into.counts);
    }
  }

  // Files with no year in their name stay in into.counts and are merged per tile.
  const loose = into.counts;
  const countsFor = (id) => {
    const c = countsOf(store, id);
    for (const [fam, tiles] of Object.entries(loose)) {
      if (!tiles[id]) continue;
      const cells = ((c[fam] ??= {})[id] ??= {});
      for (const [cell, months] of Object.entries(tiles[id])) {
        const to = (cells[cell] ??= new Map());
        for (const [m, n] of months) to.set(m, (to.get(m) ?? 0) + n);
      }
    }
    return c;
  };
  const tileIds = [...new Set([...tileIdsOf(store), ...Object.values(loose).flatMap((f) => Object.keys(f))])].sort(compareTileIds);
  const manifest = buildManifest({
    month0, days: coverage.days(), acquisition: coverage.acquisition(), tiles: tileIds, generatedAt, baseUrl, domain: domainInfo,
    nrtMonths: productsFile ? nrtMonthsOf(JSON.parse(fs.readFileSync(productsFile, 'utf8'))) : undefined,
    dataVersion: dataVersion ?? generatedAt.slice(0, 10).replaceAll('-', ''),
    masked: mask ? { file: 'masked.json', sensor: 'viirs', from: MASKED_WINDOW.from, to: MASKED_WINDOW.to } : undefined,
  });
  manifest.persistent = persistentInfo(manifest);
  manifest.excluded = excludedInfo();
  if (share) manifest.daily_share = dailyShareInfo();
  const written = writeTileSet(tileIds, countsFor, coverageIndexes(manifest), outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const exported = hotspots.finish(manifest, outDir);
  if (exported) manifest.hotspots = exported;
  if (clipper) fs.writeFileSync(path.join(outDir, 'domain.json'), `${JSON.stringify(clipper.domain)}\n`);
  // The live job applies the same mask to near-real-time records, which carry no type.
  if (mask) {
    fs.writeFileSync(path.join(outDir, 'static-mask.json'), serializeMask(mask));
    fs.writeFileSync(path.join(outDir, 'masked.json'), `${JSON.stringify(maskedTally.result(manifest.dataVersion))}\n`);
  }
  const persistentDoc = buildPersistent(manifest, tileIds.map((id) => [id, countsFor(id)]), { prev: persistentPrev });
  fs.writeFileSync(path.join(outDir, 'persistent.json'), `${JSON.stringify(persistentDoc)}\n`);
  fs.writeFileSync(path.join(outDir, 'excluded.json'), `${JSON.stringify(buildExcluded(manifest, persistentDoc, tileIds.map((id) => [id, countsFor(id)])))}\n`);
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  if (share) fs.writeFileSync(path.join(outDir, 'daily-share.json'), `${JSON.stringify(buildDailyShare(share, manifest))}\n`);
  const admin1 = admin1File ? JSON.parse(fs.readFileSync(admin1File, 'utf8')) : null;
  const places = admin1 ? createPlaces(admin1) : null;
  writeGlobalLevel(outDir);
  const overview = writeOverview(outDir, region, places, admin1);
  const placeNames = writePlaces(outDir, clipper?.domain ?? null);

  const fcd = totalsOf(store);
  for (const [fam, tiles] of Object.entries(loose)) {
    fcd[fam] = (fcd[fam] ?? 0) + Object.values(tiles).reduce((a, cells) => a + Object.values(cells).reduce((b, ms) => b + [...ms.values()].reduce((c, n) => c + n, 0), 0), 0);
  }
  return {
    manifest,
    stats: {
      detections_in: reader.read, accepted: reader.accepted, rejected: reader.rejected, clipped_by_bbox: clipped, clipped_by_domain: clippedByDomain,
      hotspots: exported && { month: exported.month, tiles: exported.tiles.length, rows: exported.count },
      static_masked: staticMasked, masked_cell_days: maskedTally.total(), static_mask: maskStats && { ...STATIC_MASK, ...maskStats },
      skipped: into.stats.skipped, bin_rejected: into.stats.rejected, duplicates: into.stats.duplicates,
      fire_cell_days: fcd, tiles: written.stats,
      place_names: placeNames.entries.length,
      overview: overview && { sensor: overview.sensor, year: overview.year, cells: overview.cells.length, hotspots: overview.hotspots.length },
      wall_seconds: +((performance.now() - t0) / 1000).toFixed(1),
      peak_rss_mb: Math.round(process.resourceUsage().maxRSS / 1024),
    },
  };
}

/** `--bbox -60,-15,-50,-5` -> `--bbox=-60,...` (parseArgs rejects a value that starts with a dash). */
function joinBbox(argv) {
  return argv.flatMap((a, i) => (a === '--bbox' ? [] : argv[i - 1] === '--bbox' ? [`--bbox=${a}`] : [a]));
}

async function main() {
  const { values } = parseArgs({ args: joinBbox(process.argv.slice(2)), options: {
    in: { type: 'string', multiple: true }, out: { type: 'string' }, bbox: { type: 'string' },
    domain: { type: 'string' }, admin1: { type: 'string' }, 'no-static-mask': { type: 'boolean', default: false }, month0: { type: 'string' }, 'data-version': { type: 'string' }, 'base-url': { type: 'string' }, products: { type: 'string' }, 'hotspots-month': { type: 'string' }, 'no-daily-share': { type: 'boolean', default: false }, 'persistent-prev': { type: 'string' }, site: { type: 'string' },
  } });
  if (!values.in?.length || !values.out) {
    console.error('usage: node pipeline/build.js --in <dir|file> [--in ...] --out <dir> [--bbox w,s,e,n] [--domain file.geojson] [--month0 YYYY-MM]');
    process.exit(2);
  }
  const bbox = values.bbox ? values.bbox.split(',').map(Number) : undefined;
  // The previous set: a file (tests, local builds), "none" for the first publish, else the live site. Never silently empty.
  const prevArg = values['persistent-prev'];
  const persistentPrev = prevArg === 'none' ? null
    : prevArg ? checkPrev(JSON.parse(fs.readFileSync(prevArg, 'utf8')), prevArg)
      : await fetchPersistentPrev({ site: values.site ?? SITE });
  const { stats } = await build({
    inputs: values.in, outDir: values.out, bbox, month0: values.month0,
    domainFile: values.domain, admin1File: values.admin1, staticMask: !values['no-static-mask'], dataVersion: values['data-version'], baseUrl: values['base-url'], productsFile: values.products, hotspotsMonth: values['hotspots-month'], dailyShare: !values['no-daily-share'], persistentPrev,
  });
  console.log(JSON.stringify(stats, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
