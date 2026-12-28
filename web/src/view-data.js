import { areaKm2, seriesForAoi, seriesForLevels, harmonize, fittedPoints, bigMonthsBelow, baseline, anomaly, yearRank, partialMonthsFor, toCalendar, kpis, cellCount, MAX_FINE_CELLS, maskedShare, maskedShareWarns, maskedInBbox, persistentInBbox, persistentShare, persistentWarns, persistentExclusion, exclusionSummary } from '../../core/index.js';
import { caveatsFor, selectCaveats, NRT_CITATION } from '../../core/caveats.js';
import { FIRMS_ACKNOWLEDGMENT, METHOD_URL, NATURAL_EARTH_CREDIT, SOFTWARE_DOI_URL, currentCitation } from '../../core/citation.js';

// The acknowledgment has its own header line, so the citation line does not repeat it.
const withoutAcknowledgment = (text) => (typeof text === 'string' ? text.replace(FIRMS_ACKNOWLEDGMENT, '').trim() : text);
import { createMask } from '../../core/domain.js';
import { locate } from '../../core/grid.js';
import { KNOWN_PARTIAL_MONTHS } from '../../core/baseline.js';
import { typicalYear } from './stats.js';
import { BRAZIL_BOX } from './outlook-copy.js';

/** The mock-data tool marks its manifest with a "synthetic-" dataVersion prefix. */
export const isSyntheticManifest = (manifest) => /^synthetic/i.test(manifest?.dataVersion ?? '');

const pad = (n) => String(n).padStart(2, '0');
const cellMonth = (c) => `${c.year}-${pad(c.month)}`;
const monthIdx = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
const monthAt = (start, i) => {
  const k = monthIdx(start) + i;
  return `${Math.floor(k / 12)}`.padStart(4, '0') + `-${pad((k % 12) + 1)}`;
};

// from/to are inclusive "YYYY-MM"; null leaves that side open.
export const sliceCells = (cells, from, to) => cells.filter((c) => (!from || cellMonth(c) >= from) && (!to || cellMonth(c) <= to));

export const sliceSeries = (series, from, to) => {
  const first = monthIdx(series.start);
  const lo = Math.max(0, from ? monthIdx(from) - first : 0);
  const hi = Math.min(series.values.length - 1, to ? monthIdx(to) - first : Infinity);
  return { ...series, start: monthAt(series.start, lo), values: series.values.slice(lo, Math.max(lo, hi + 1)) };
};

/** Every outage month in the manifest, any sensor: method.md section 3 keeps them all out of the baseline. */
export const partialMonthsOf = (manifest) => [...new Set(Object.values(manifest.partial_months ?? {}).flat())].sort();

const SENSOR_KEYS = ['modis', 'viirs', 'noaa20'];

/** Near-real-time months of the manifest per sensor key (`nrt_months`); a sensor it lacks has none. */
export const nrtOf = (manifest) => Object.fromEntries(SENSOR_KEYS.map((k) => [k, manifest?.nrt_months?.[k] ?? []]));

/** Which sensors' product for month `ym` is NRT: {modis, viirs, noaa20} booleans. */
export const provisionalAt = (manifest, ym) => Object.fromEntries(SENSOR_KEYS.map((k) => [k, (manifest?.nrt_months?.[k] ?? []).includes(ym)]));

/** True when the product that supplied a month (a `sourcesOf` id, null for none) is NRT in `ym`. */
export const isProvisional = (manifest, sourceId, ym) => Boolean(sourceId) && (manifest?.nrt_months?.[sourceId] ?? []).includes(ym);

/** The factor core applied in month `ym` (per-month when core used per-month ratios). */
export const factorFor = (ratio, ym) => (ratio?.perMonth ? ratio.perMonth[Number(ym.slice(5)) - 1].value : ratio?.value ?? null);

/**
 * Gate V12 D: what the shown months of an area carry, for core's selectCaveats. The sparse
 * baseline is read on the latest month, the one the verdict compares; `exclusion` is the rule-P
 * exclusion summary (gate V12 C3), {cells, fireCellDays}, once the build provides it.
 */
/** Known to be in Brazil: a region whose country is Brazil, or a Brazil-clipped build. */
export const isInBrazil = ({ country = null, manifest = null }) => (country ? country === 'Brazil' : /brazil/i.test(manifest?.domain?.id ?? ''));

/**
 * Country of the region holding a point: the overview regions whose box holds it, settled by their 0.1° masks
 * (`maskOf(id)`, as data-source's regionMask) when those boxes belong to more than one country. Null when no box holds it.
 */
export const countryAt = async (regions, [lon, lat], maskOf) => {
  const near = (regions ?? []).filter((r) => r.country && r.bbox && lon >= r.bbox[0] && lon <= r.bbox[2] && lat >= r.bbox[1] && lat <= r.bbox[3]);
  if (new Set(near.map((r) => r.country)).size <= 1) return near[0]?.country ?? null;
  const p = locate(lon, lat);
  const [x, y] = [p.tx * 100 + p.col, p.ty * 100 + p.row];
  for (const r of near) {
    const m = await Promise.resolve().then(() => maskOf(r.id)).catch(() => null);
    if (m && createMask(m).has(x, y)) return r.country;
  }
  return null;
};

/**
 * Probably in Brazil, for the Amazon example only: known, or with no country to go by, the box
 * center inside Brazil's bounding box (coarse: it takes in all of Paraguay and Uruguay, most of
 * Bolivia and border strips of the other neighbors).
 */
export const nearBrazil = ({ country = null, manifest = null, bbox }) => {
  if (country || manifest?.domain) return isInBrazil({ country, manifest });
  const x = (bbox[0] + bbox[2]) / 2;
  const y = (bbox[1] + bbox[3]) / 2;
  return x >= BRAZIL_BOX[0] && x < BRAZIL_BOX[2] && y >= BRAZIL_BOX[1] && y < BRAZIL_BOX[3];
};

export const areaSignals = ({ cells, harmonized, anomaly: an = null, staticSources: statics = null, persistentSources: persistent = null, exclusion = null, amazonExample = false }) => {
  const modis = cells.filter((c) => c.source?.id === 'modis');
  const months = new Set(cells.map(cellMonth));
  const last = cells[cells.length - 1] ?? null;
  const zeroFlagged = (an?.labels ?? []).some((l, i) => l.includes('sparse-baseline') && months.has(monthAt(an.start, i)));
  const R = harmonized?.R ?? null;
  return {
    staticSources: statics,
    persistent,
    exclusion,
    amazonExample,
    estimate: { months: modis.length, before2012: modis.filter((c) => c.year < 2012).length, fallback: Boolean(R && R.level !== 'aoi'), lowConfidence: Boolean(R && !R.usable), afterFit: modis.some((c) => c.year > 2021), bigFire: Boolean(harmonized?.bigFire) },
    nrt: { provisional: cells.some((c) => c.provisional), outageFilled: cells.some((c) => c.flags?.includes('viirs-outage-filled')) },
    sparse: {
      noMedian: Boolean(last && last.value !== null && last.median === null),
      zeroMedian: zeroFlagged || Boolean(last && last.value !== null && last.median === 0),
    },
  };
};

/**
 * What supplied each month of core's harmonized series: 'viirs' (S-NPP, observed), 'noaa20'
 * (NOAA-20 x K, after S-NPP ends or in an S-NPP outage month flagged viirs-outage-filled) or
 * 'modis' (MODIS x R), null without a value. Mirrors core/harmonize.js, which flags estimated
 * months but does not name their source.
 */
export const sourcesOf = (h, sensors, manifest) => {
  const estimated = new Set((h.series.flags ?? []).filter((f) => f.flag === 'estimated').map((f) => f.month));
  const filled = new Set((h.series.flags ?? []).filter((f) => f.flag === 'viirs-outage-filled').map((f) => f.month));
  const sEnd = manifest.coverage?.viirs?.[1] ?? null;
  return h.series.values.map((v, i) => {
    if (v === null) return null;
    const ym = monthAt(h.series.start, i);
    if (!estimated.has(ym)) return { id: 'viirs', factor: null };
    const n = sensors.noaa20?.values[i] ?? null;
    // core fills an outage month with the yearly K, not the calendar month's (gate V8 C4).
    if (filled.has(ym) && (h.K?.value ?? null) !== null) return { id: 'noaa20', factor: { name: 'K', value: h.K.value } };
    if (sEnd !== null && ym > sEnd && n !== null && h.K && factorFor(h.K, ym) !== null) return { id: 'noaa20', factor: { name: 'K', value: factorFor(h.K, ym) } };
    return { id: 'modis', factor: { name: 'R', value: factorFor(h.R, ym) } };
  });
};

/**
 * First and last month R was fitted on: inside core's window (R.window, which starts with Aqua
 * in 2002-08), with MODIS and S-NPP both counted and neither partial, the months core's
 * harmonize lets into the ratio. null when no month qualifies.
 */
export const fitWindow = (sensors, R, manifest) => {
  if (!R?.window) return null;
  const pm = manifest.partial_months ?? {};
  const out = new Set([...KNOWN_PARTIAL_MONTHS, ...(pm.modis ?? []), ...(pm.viirs ?? [])]);
  let from = null;
  let to = null;
  sensors.modis.values.forEach((m, i) => {
    const ym = monthAt(sensors.modis.start, i);
    if (m === null || sensors.viirs.values[i] === null || ym < R.window.from || ym > R.window.to || out.has(ym)) return;
    from ??= ym;
    to = ym;
  });
  return from ? { from, to } : null;
};

/**
 * Gate V9 rule W over an area: what the static-source mask removed (masked.json, `removedFile`)
 * against what the tiles kept, the area's S-NPP months over the file's window. The area is a
 * region or shape mask when given (its own cells, at its level), else the bbox at the level core
 * reads it at. Resolves to {share, warn, removed, kept}, or null without the file or a share.
 */
export const staticSources = (removedFile, { bbox, mask = null, viirs }) => {
  if (!removedFile || !viirs) return null;
  let removed = 0;
  if (mask) {
    const m = createMask(mask);
    for (const [x, y, v] of (mask.res === 1 ? removedFile.coarse : removedFile.fine).cells) if (m.has(x, y)) removed += v;
  } else {
    const coarse = cellCount(bbox, 0.1) > MAX_FINE_CELLS;
    const [w, s, e, n] = bbox;
    const parts = w <= e ? [bbox] : [[w, s, 180, n], [-180, s, e, n]];
    for (const p of parts) removed += maskedInBbox(removedFile, p, { coarse });
  }
  let kept = null;
  viirs.values.forEach((v, i) => {
    const ym = monthAt(viirs.start, i);
    if (v !== null && ym >= removedFile.from && ym <= removedFile.to) kept = (kept ?? 0) + v;
  });
  const share = maskedShare(removed, kept);
  return share === null ? null : { share, warn: maskedShareWarns(removed, kept), removed, kept };
};

/**
 * Gate V10 rule P over an area: the flagged cells of persistent.json (`doc`) in it and their share
 * of the area's fire-cell-days over the file's 12 months, summed in the file's own per-month series
 * (`doc.series`: viirs, noaa20 or null) from the area's raw sensor series. The area is the region or
 * shape mask when given (its own cells), else the cells whose center is in the bbox. Resolves to
 * {cells, fcd, total, share, warn} (`warn` once a flagged cell is in the area; `share` is null
 * without a total or when it disagrees), or null without the file.
 */
export const persistentSources = (doc, { bbox, mask = null, sensors }) => {
  if (!doc) return null;
  let cells = 0;
  let fcd = 0;
  if (mask) {
    const m = createMask(mask);
    for (const [x, y, v] of doc.cells) {
      if (mask.res === 1 ? m.has(Math.floor(x / 10), Math.floor(y / 10)) : m.has(x, y)) { cells++; fcd += v; }
    }
  } else {
    const [w, s, e, n] = bbox;
    for (const p of w <= e ? [bbox] : [[w, s, 180, n], [-180, s, e, n]]) {
      const got = persistentInBbox(doc, p);
      cells += got.cells;
      fcd += got.fcd;
    }
  }
  let total = null;
  doc.series.forEach((id, i) => {
    const series = id && sensors[id];
    if (!series) return;
    const v = series.values[monthIdx(monthAt(doc.from, i)) - monthIdx(series.start)];
    if (v !== null && v !== undefined) total = (total ?? 0) + v;
  });
  let share = null;
  try {
    share = persistentShare(fcd, total);
  } catch {
    // The flagged cells hold more than the area total only when the two sums disagree on the
    // area's edge: the line is still shown, without the share sentence, rather than a wrong share.
  }
  return { cells, fcd, total, share, warn: persistentWarns(cells) };
};

/**
 * Everything the result views need, from the loaded tiles and the committed query. Every
 * number is core's: harmonize over the fallback levels, baseline, toCalendar and kpis. Cells
 * are core's CalendarCells plus view fields: `source` (what supplied the value), `medianYears`
 * (the years core.baseline used for its median), `provisional` (the product that supplied the
 * value is NRT) and `provisionalSensors` ({modis, viirs, noaa20}: which raw products of the month
 * are NRT). The result has `nrt` ({modis, viirs, noaa20} month lists) and `provisional` (any shown
 * month with a value is NRT). `staticRemoved` is masked.json, when the build has one (`staticSources`),
 * and `persistent` persistent.json (`persistentSources`).
 *
 * Gate V12 claim C: when `persistent` holds flagged cells, the anomaly, year rank, KPI anomaly block and
 * the caveats' anomaly flags are computed on a second harmonized series that leaves out the 3x3 block of
 * 0.1 deg cells around each flagged cell, in the baseline and the month alike. Calendar cells, medians,
 * totals and every export keep all cells. `exclusion` is `{cells, fireCellDays, all, applied}` (`exclusionSummary`
 * plus `applied`, false when the area is read at 1 deg and `excluded`, the build's excluded.json, is missing; `excluded` also takes the cells off the 1 deg reads and the world level), null without a
 * flagged cell in the area. When `all` is true every cell of the area is excluded: ranks are null (no rank, never 0).
 */
export const buildResult = ({ bbox, from, to, manifest, tiles, domain = null, global = null, mask = null, staticRemoved = null, persistent = null, excluded = null, country = null }) => {
  // A region's mask narrows the area level to its cells; the fallback levels keep their boxes (core).
  const opts = { ...(domain ? { domain } : {}), ...(mask ? { mask } : {}) };
  const aoi = seriesForAoi(bbox, tiles, manifest, opts);
  const sensors = { modis: aoi.modis, viirs: aoi.viirs, noaa20: aoi.noaa20 };
  const core = harmonize(seriesForLevels(bbox, tiles, manifest, { ...opts, global }), manifest);
  const harmonized = { ...core, fit: fitWindow(sensors, core.R, manifest), bigFire: bigMonthsBelow(fittedPoints(sensors, core.R, manifest), core.R) };
  const partialMonths = partialMonthsFor(harmonized, manifest); // partial for the sensor that supplies each month
  // The baseline runs on the whole record so a month's median does not depend on the range shown.
  const base = baseline(harmonized.series, { partialMonths });
  // Rank on the series without the persistent-source blocks (gate V12 C); the calendar keeps the full one.
  const exclude = persistent?.cells?.length ? persistentExclusion(persistent) : null;
  const ex = exclude ? seriesForAoi(bbox, tiles, manifest, { ...opts, exclude, removed: excluded }) : null;
  const rankSide = ex?.excluded.applied && ex.excluded.cells
    ? { sensors: { modis: ex.modis, viirs: ex.viirs, noaa20: ex.noaa20 }, harmonized: harmonize(seriesForLevels(bbox, tiles, manifest, { ...opts, global, exclude, removed: excluded }), manifest) }
    : { sensors, harmonized };
  const anomalySeries = anomaly(rankSide.harmonized, manifest, { sensors: rankSide.sensors });
  const sources = sourcesOf(harmonized, sensors, manifest);
  const allCells = toCalendar(harmonized, base, manifest).map((c, i) => ({
    ...c, source: sources[i], medianYears: base.yearsUsed[i],
    provisional: c.value !== null && isProvisional(manifest, sources[i]?.id, cellMonth(c)),
    provisionalSensors: provisionalAt(manifest, cellMonth(c)),
  }));
  const cells = sliceCells(allCells, from, to);
  const provisional = cells.some((c) => c.provisional);
  const statics = staticSources(staticRemoved, { bbox, mask, viirs: aoi.viirs });
  const persistentAt = persistentSources(persistent, { bbox, mask, sensors });
  const caveats = caveatsFor({ ...harmonized, anomaly: anomalySeries }, { domain: manifest.domain ?? null, global: !manifest.domain, provisional, staticSources: Boolean(statics?.warn) });
  // Not applied (a 1 deg read without excluded.json): the ranks keep the cells and the caveat says so; nothing was removed to count.
  const exclusion = !ex?.excluded.cells ? null : ex.excluded.applied
    ? { ...exclusionSummary({ cells: ex.excluded.cells, all: ex.excluded.all, full: harmonized.series, kept: rankSide.harmonized.series, from, to }), applied: true }
    : { cells: ex.excluded.cells, fireCellDays: null, all: false, applied: false };
  // Density is per km2 of the 0.1 deg cells holding data (gate V11): inside the domain only, whatever
  // level core summed; a region counts its mask's cells.
  const aoiKm2 = areaKm2(bbox, { ...(domain ? { domain } : {}), ...(mask ? { mask } : {}) });
  return {
    bbox, from, to, manifest, sensors, region: mask?.id ? { id: mask.id } : null, masked: Boolean(mask), harmonized, partialMonths,
    domain: { ...aoi.domain, outside: aoi.domain.inside === 0, info: manifest.domain ?? null },
    series: sliceSeries(harmonized.series, from, to),
    cells,
    nrt: nrtOf(manifest),
    provisional,
    allCells,
    // Core's anomaly Series over the whole history (not sliced): withAnomaly matches it to cells by month.
    anomaly: anomalySeries,
    yearRank: yearRank(rankSide.harmonized, manifest),
    typical: typicalYear(harmonized.series, { partialMonths }),
    kpis: rankSide.harmonized === harmonized ? kpis(harmonized, base, manifest, { from, to, sensors })
      : { ...kpis(harmonized, base, manifest, { from, to, sensors }), anomaly: kpis(rankSide.harmonized, baseline(rankSide.harmonized.series, { partialMonths: partialMonthsFor(rankSide.harmonized, manifest) }), manifest, { from, to, sensors: rankSide.sensors }).anomaly },
    exclusion,
    staticSources: statics,
    persistentSources: persistentAt,
    caveats,
    // Gate V12 D: the strip's fixed and triggered caveats, the rest for the About drawer.
    caveatView: selectCaveats(areaSignals({ cells, harmonized, anomaly: anomalySeries, staticSources: statics, persistentSources: persistentAt,
      exclusion, amazonExample: nearBrazil({ country, manifest, bbox }) }), { all: caveats }),
    aoiKm2,
  };
};

/** Header for core.toCsv. `generated` is the export day, passed in so the file stays deterministic. */
export const csvMeta = (r, { generated = new Date().toISOString().slice(0, 10), aoi = '', url = '' } = {}) => ({
  aoi,
  bbox: r.bbox,
  method: r.harmonized.series.method,
  R: r.harmonized.R ? { ...r.harmonized.R, fit: r.harmonized.fit } : r.harmonized.R,
  K: r.harmonized.K,
  dataVersion: r.manifest.dataVersion,
  // A build without a domain clip covers the whole world.
  domain: r.manifest.domain ? `${r.manifest.domain.id} ${r.manifest.domain.version}` : 'global',
  generated,
  citation: withoutAcknowledgment(r.allCells.some((c) => c.provisional) ? `${currentCitation(r.manifest.citation) ?? ''} ${NRT_CITATION}`.trim() : currentCitation(r.manifest.citation)),
  // The CSV header turns commas into `;`; %2C keeps the share link working (URLSearchParams decodes it).
  url: url.replaceAll(',', '%2C'),
  methodUrl: METHOD_URL,
  // The header turns commas into `;`, so the app is cited by its DOI link, not the full reference.
  softwareDoi: SOFTWARE_DOI_URL,
  acknowledgment: FIRMS_ACKNOWLEDGMENT,
  credits: NATURAL_EARTH_CREDIT,
  nrt: { ...nrtOf(r.manifest), harmonized: r.allCells.filter((c) => c.provisional).map(cellMonth) },
  caveats: r.caveats.map((c) => c.id),
  flags: r.harmonized.series.flags ?? [],
});
