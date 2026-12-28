/**
 * Caveat catalog (docs/method.md section 6, items 1-9, plus flag explanations).
 * `preliminary` is driven by a gate status map: an item is preliminary until its gate entry is
 * 'passed'. Default: every item preliminary until gate V1 (roadmap M1-K11 flips entries).
 */

import { MASKED_SHARE_WARN, MASKED_MIN_COUNT } from './masked-share.js';

/** @typedef {{id: string, kind: 'caveat'|'anomaly'|'flag'|'live', short: string, long: string, preliminary: boolean}} Caveat */

/** Shown wherever a month comes from a near-real-time (NRT) product (gate V8, C1). */
export const PROVISIONAL_NRT = 'Provisional (NRT): will be replaced by standard processing; counts may change';

/**
 * Gate V9 rule W, for an area where the static-source mask removed a large share of past S-NPP
 * detections. `share` is 0..1; whole percent, never rounded up to 100 while some were kept.
 */
export const staticSourcesWarning = (share) => {
  const pct = Math.min(Math.round(share * 100), share < 1 ? 99 : 100);
  return `Persistent industrial heat sources are common here (${pct}% of past detections were removed). Sources that appeared after 2025 may be counted as fire, in standard as well as near-real-time months.`;
};

// DOIs as in pipeline/live.js LIVE_CITATION (verified in NASA CMR, gate V3); core cannot import pipeline.
export const NRT_CITATION =
  'Near-real-time products (provisional months): MODIS MCD14DL NRT (doi:10.5067/FIRMS/MODIS/MCD14DL.NRT.0061); ' +
  'VIIRS S-NPP VNP14IMGT NRT (doi:10.5067/FIRMS/VIIRS/VNP14IMGT_NRT.002); ' +
  'VIIRS NOAA-20 VJ114IMGT NRT (doi:10.5067/FIRMS/VIIRS/VJ114IMGT_NRT.002).';

const DEFS = [
  ['unit-fire-cell-days', 'caveat', 'Counts are fire-cell-days, not burned area.',
    'Counts are fire-cell-days (a 0.1 degree cell with at least one detection on a day), not fires, fire size or burned area.'],
  ['estimated-before-viirs', 'caveat', 'Values before VIIRS are estimates.',
    'Values before the VIIRS era (and after S-NPP ends) are estimates scaled to VIIRS-equivalent: MODIS × R or NOAA-20 × K, not observations.'],
  ['no-confidence-filter', 'caveat', 'No confidence filter applied.',
    'Detections of every confidence level are counted, so some may be false alarms. Only presumed vegetation fires (FIRMS type 0) are kept.'],
  ['detection-limits', 'caveat', 'Zero means none detected, not none burning.',
    'Clouds, smoke and overpass timing hide fires. Zero means none detected, not none burning.'],
  ['archive-lag', 'caveat', 'The latest month may lag.',
    'The latest archived month may lag the calendar month, and a partial month is not comparable to a full one.'],
  ['regional-ratio', 'caveat', 'Regional ratio, low confidence.',
    'This area\'s own ratio is not reliable: too little fire, or a ratio that varies too much from year to year. A regional or global ratio was used instead. Treat harmonized values as low confidence.'],
  ['nrt-unfiltered', 'caveat', 'Near-real-time data cannot be filtered by type.',
    'Near-real-time data cannot be filtered by detection type (planned, M3).'],
  ['not-validated', 'caveat', 'Method not yet validated (preliminary).',
    'The harmonization method has not passed its scientific review yet. Numbers are preliminary.'],
  ['domain-only', 'caveat', 'Data cover the domain outline only.',
    'Data cover only the domain the build was clipped to (a Natural Earth 10m outline, v5.1.2; the About drawer names it). Areas outside read as no data; border cells hold only detections inside the outline, so they undercount.'],
  ['global-extent', 'caveat', 'The ratio is fit per area.',
    'The VIIRS-to-MODIS ratio is fit per area. It was tested in Brazil and in eight regions elsewhere: single-year errors had medians of 1-6%, up to 16%.'],
  // anomaly caveats (gate V2 A6), added when anomaly results are present
  ['anomaly-rule', 'anomaly', 'Anomaly: rank against earlier years.',
    'The anomaly is the percentile rank of a month against the same calendar month in earlier years (50% = typical). A month is flagged when it ranks in the top tenth of earlier years (ties count against it) and the same holds on MODIS alone or VIIRS alone.'],
  ['anomaly-small-n', 'anomaly', 'Few years: a flag is a record.',
    'With 9 or 10 earlier years a flag means a record or near-record for that month, not a statistical outlier. Months with fewer than 9 earlier years get no rank.'],
  ['anomaly-scaled-years', 'anomaly', 'Year ranks scale partial months.',
    'A year with a partial month (satellite outage, before 2012 the S-NPP start) is ranked twice: as observed and with partial months scaled by days observed. When the two disagree the year shows a rank range.'],
  ['anomaly-sparse', 'anomaly', 'Sparse areas flag easily.',
    'Where most earlier years had no detections, a single fire-cell-day can flag a month. Flags marked sparse baseline need the most caution.'],
  ['anomaly-archive', 'anomaly', 'Rank is relative to this archive.',
    'The rank is relative to this archive and its years, not a standard climatology; another baseline period would rank months differently. MODIS × R months after 2021 (orbit drift) are estimates.'],
  // live data caveats (M3-K3, gate V3 L6), kind 'live' so the drawer's count of 9 caveats stays
  ['live-nrt', 'live', 'Near-real-time data.',
    'Live detections are near-real-time (FIRMS NRT, within about 3 hours of the overpass). They can differ from the archive product, which uses the same algorithm but follows after a 2-3 month lag (FIRMS FAQ).'],
  ['live-approximate', 'live', 'Live comparison is approximate.',
    'The comparison is approximate. Past whole months are compared with the median and middle half of the same month in earlier VIIRS-era years (2012 on). The month in progress is compared with the total expected by that day: the area\'s median for the month, spread over the days as fires usually are in its 10° tiles, with a band of 2.5 times the usual timing error on day 10 and 2 times from day 15, wider for small areas. In worldwide tests 87% of year-months fell inside the band (73-92% by area size and region, weakest in India). The band reflects only the timing within the month, not year-to-year variation in the monthly total. Areas that usually have under 300 fire-cell-days in the month get no expectation and are marked low confidence.'],
  ['live-not-harmonized', 'live', 'Live is not harmonized.',
    'Live detections are NOAA-20 scaled to S-NPP units (x K), not the MODIS-and-VIIRS harmonized series, and are never added to the harmonized totals or baseline.'],
  ['live-unfiltered', 'live', 'Live is filtered by a static-source mask, not by type.',
    'Near-real-time detections carry no detection type, so the archive\'s type filter cannot be applied. Cells the archive build flagged as static sources (gas flares, volcanoes and industrial heat sources, by FIRMS source type and multi-year persistence) are removed instead; a static source the mask does not flag stays in the live count.'],
  ['live-provisional', 'live', 'Current period is provisional.',
    'The current month is still open: the line ends at the last complete day of the live data (a UTC day), the day of the fetch is never counted, and a partial day is skipped, never counted as 0. Days are marked incomplete only when a satellite feed fails worldwide; a regional data gap can show as a low day rather than a missing one.'],
  ['live-sensor', 'live', 'Live uses NOAA-20 scaled to S-NPP.',
    'S-NPP near-real-time files ended on 2026-11-02, so live values are NOAA-20 detections multiplied by K to S-NPP equivalent units, the unit of the archive band.'],
  ['live-archive-lag', 'live', 'The archive follows later.',
    'The archive product replaces near-real-time data after a 2-3 month lag (FIRMS FAQ); live values for a month are provisional until then.'],
  ['live-timing', 'live', 'The month in progress needs a usual timing.',
    'The expectation for the month in progress uses the usual timing of fires within the month in each 10° tile, from S-NPP 2012-2025. It is shown from day 10, south of 50° N, where the area expects at least 300 fire-cell-days this month, outside the month a fire season starts, and where the timing error is at most 20%; elsewhere the running total is shown alone. Projection assumes the usual timing within the month; an early or late start, one large fire or few detections can move the final total well away from it.'],
  ['live-access', 'live', 'Live source may require a login.',
    'FIRMS documentation says an Earthdata Login is required for its files; they are served without one today. If that is enforced, live data becomes unavailable and the view says so.'],
  // flag explanations
  ['viirs-era-record', 'anomaly', 'Record since 2012',
    'Highest or near-highest for this month in the VIIRS era (2012 on); not a record against 2002-2011, which are scaled MODIS estimates.'],
  ['unconfirmed', 'flag', 'Not checked against a single sensor',
    'The month ranks high against the harmonized history, but the raw MODIS and VIIRS series were not supplied, so the flag could not be confirmed. Rank shown, no flag.'],
  ['cross-era', 'flag', 'Cross-era, not flagged.',
    'The month ranks high against the harmonized history, but neither the MODIS record nor the VIIRS record alone confirms it, so the rank may come from mixing the two eras. Rank shown, no flag.'],
  ['sparse-baseline', 'flag', 'Sparse baseline.',
    'The median of the earlier years for this month is 0: most had no detections, so the flag rests on few fire-cell-days.'],
  ['estimated', 'flag', 'Estimated, not observed.',
    'The value was estimated (MODIS × R or NOAA-20 × K) rather than observed by VIIRS S-NPP.'],
  ['nrt-provisional', 'flag', PROVISIONAL_NRT,
    'Some months come from near-real-time (NRT) files. Standard processing replaces them after a lag of a few months, and the counts may change. Ranks and flags on those months carry the same label.'],
  ['viirs-outage-filled', 'flag', 'S-NPP outage filled.',
    'S-NPP had an outage this month, so its undercounted value was replaced by NOAA-20 × K (an estimate, also flagged estimated).'],
  ['viirs-not-archived', 'flag', 'VIIRS not yet archived.',
    'S-NPP still operated but its archive had not reached this month; the value is estimated, not observed.'],
  ['terra-only', 'flag', 'Terra only, no value.',
    'Before 2002-07 only MODIS Terra operated; the value is empty and is not scaled.'],
  ['low-confidence', 'flag', 'Low confidence ratio.',
    'The ratio applied to this series failed the usability rule (method.md 4.2) at every fallback level.'],
  ['partial-domain', 'flag', 'Partly inside the domain.',
    'Part of the area lies outside the data domain; the count covers only the part inside.'],
  ['outside-domain', 'flag', 'Outside the domain.',
    'The area lies outside the data domain; there is no data.'],
  ['static-sources', 'flag', 'Persistent industrial heat sources are common here.',
    `The static-source mask removed ${MASKED_SHARE_WARN * 100}% or more of this area's past S-NPP detections (at least ${MASKED_MIN_COUNT} fire-cell-days), so gas flares, volcanic vents or industrial heat are common here. Near-real-time months carry no source type, and the mask is frozen on 2000-2025: a source that appeared later can be counted as fire.`],
];

/** Catalog ids in order. */
export const CAVEAT_IDS = DEFS.map((d) => d[0]);

/** Gate status values: 'preliminary' | 'passed'. Nothing passed: the state before any gate. */
export const NO_GATES = Object.freeze(Object.fromEntries(CAVEAT_IDS.map((id) => [id, 'preliminary'])));

/**
 * Status after gate V1 (docs/gates/V1.md, passed with caveats on 2026-11-14): every item
 * passed; V2 and V3 passed on their re-checks (docs/gates/V2.md, V3.md).
 */
// Gate V3 passed on its re-check (docs/gates/V3.md), so the live items are no longer preliminary.
// The global extent failed one point of its check (type 0 keeps gas flares), so it stays preliminary.
const PRELIMINARY = new Set(['nrt-unfiltered']);
export const DEFAULT_GATES = Object.freeze(Object.fromEntries(
  CAVEAT_IDS.map((id) => [id, PRELIMINARY.has(id) ? 'preliminary' : 'passed'])));

/**
 * One catalog item with `preliminary` resolved against a gate map (missing entry = preliminary).
 * @param {string} id
 * @param {Record<string, string>} [gates]
 * @returns {Caveat}
 */
export function caveat(id, gates = DEFAULT_GATES) {
  const d = DEFS.find((x) => x[0] === id);
  if (!d) throw new RangeError(`unknown caveat id: ${id}`);
  return { id, kind: d[1], short: d[2], long: d[3], preliminary: gates[id] !== 'passed' };
}

/** The whole catalog. @param {Record<string, string>} [gates] @returns {Caveat[]} */
export function catalog(gates = DEFAULT_GATES) {
  return CAVEAT_IDS.map((id) => caveat(id, gates));
}

/**
 * Caveats that apply to a harmonize() result, in catalog order. Always: 1, 3, 4, 5, 9; 8
 * (not validated) while its gate entry is not 'passed'.
 * 2 when any month is estimated; 6 when R or K came from a wider level (low confidence at the
 * AOI itself is the `low-confidence` flag item);
 * 7 only when opts.live; the five anomaly caveats when `result.anomaly` (an anomaly Series) is
 * present, plus `cross-era` / `unconfirmed` / `viirs-era-record` / `sparse-baseline` when its labels carry them. Flag items appear for each flag on the series, plus opts.flags.
 * `result.bigFire` (core's bigMonthsBelow on the area) adds the big-fire sentence to item 2.
 * @param {{bigFire?: boolean, series: {flags?: {flag: string}[]}, anomaly?: {labels?: string[][]}, R?: {level?: string}|null, K?: {level?: string}|null}} result
 * @param {{gates?: Record<string, string>, live?: boolean, flags?: string[], domain?: object|null, global?: boolean, provisional?: boolean, staticSources?: boolean}} [opts] `global`: the data has no domain clip; `provisional`: some month shown is NRT; `staticSources`: the area meets gate V9 rule W
 * @returns {Caveat[]}
 */
export function caveatsFor(result, { gates = DEFAULT_GATES, live = false, flags = [], domain = null, global = false, provisional = false, staticSources = false } = {}) {
  const have = new Set([...(result?.series?.flags ?? []).map((f) => f.flag), ...flags]);
  const wide = [result?.R, result?.K].some((r) => r && r.level && r.level !== 'aoi');
  const on = new Set(['unit-fire-cell-days', 'no-confidence-filter', 'detection-limits', 'archive-lag']);
  if (domain) on.add('domain-only');
  // The global build (no domain clip): validated in Brazil and, by gate V12, in eight more regions.
  if (global) on.add('global-extent');
  if (gates['not-validated'] !== 'passed') on.add('not-validated');
  if (provisional) on.add('nrt-provisional');
  if (staticSources) on.add('static-sources');
  if (have.has('estimated')) on.add('estimated-before-viirs');
  if (wide) on.add('regional-ratio');
  // With live data on, the live-* items (liveCaveats) explain the missing type filter; nrt-unfiltered is the pre-M3 placeholder.
  if (result?.anomaly) {
    for (const id of ['anomaly-rule', 'anomaly-small-n', 'anomaly-scaled-years', 'anomaly-sparse', 'anomaly-archive']) on.add(id);
    for (const l of result.anomaly.labels ?? []) for (const t of l) on.add(t);
  }
  for (const f of have) on.add(f);
  return CAVEAT_IDS.filter((id) => on.has(id)).map((id) => {
    const c = caveat(id, gates);
    return id === 'estimated-before-viirs' && result?.bigFire ? { ...c, long: `${c.long} ${bigFireYears()}` } : c;
  });
}

/** "21", "less than 1" when a nonzero share rounds to 0, and never 100 below a whole. */
const pctText = (share) => {
  const pct = Math.min(Math.round(share * 100), share < 1 ? 99 : 100);
  return pct === 0 && share > 0 ? 'less than 1' : String(pct);
};

/** Gate V10 rule P, reworded for the sticky set of gate V12 C (a carried cell can hold no detection this year). */
export const persistentWarning = (cells, share) => `${cells} grid ${cells === 1 ? 'cell' : 'cells'} here ${cells === 1 ? 'was' : 'were'} flagged for heat on at least a quarter of days in 10 of 12 months, in every season, in this or an earlier year. That fits an industrial source (gas flare, mine, plant) or a long-smoldering peat fire.${share === null ? '' : ` ${cells === 1 ? 'It holds' : 'They hold'} ${pctText(share)}% of this area's detections over the last 12 months.`} The calendar counts ${cells === 1 ? 'it' : 'them'}; anomalies and records leave ${cells === 1 ? 'it' : 'them'} out.`;

// Gate V12 A caveats, in the gate's numbers.
export const R_YEAR_ERROR = 'In a single year the estimate can be off by up to 16% in boreal regions, California and northern Australia.';
export const R_DRIFT = 'After the 2012-2021 fit window the ratio drifts: tested on 2022-2025, estimates were off by up to 15% (California, Canada).';

/** Gate V12 D: always shown, in this order. */
export const FIXED_IDS = Object.freeze(['unit-fire-cell-days', 'detection-limits']);
/** Gate V12 D: at most this many triggered caveats sit next to the fixed ones. */
export const MAX_TRIGGERED = 2;

/**
 * @typedef {{
 *   staticSources?: {share: number, warn: boolean}|null,
 *   persistent?: {cells: number, share: number|null, warn: boolean}|null,
 *   exclusion?: {cells: number, fireCellDays: number|null, applied?: boolean}|null,
 *   estimate?: {months: number, before2012?: number, fallback?: boolean, lowConfidence?: boolean, afterFit?: boolean, bigFire?: boolean}|null,
 *   nrt?: {provisional?: boolean, outageFilled?: boolean}|null,
 *   sparse?: {noMedian?: boolean, zeroMedian?: boolean}|null,
 *   amazonExample?: boolean,
 * }} AreaSignals What the shown months of one area carry. `estimate.months` counts the shown
 * MODIS × R months, `before2012` those before 2012; `afterFit` is true when one is after 2021.
 * `estimate.bigFire` is core's bigMonthsBelow on the area: only then do the texts say very large fire
 * years are likely overestimated (gate V14). `amazonExample` may rest on a coarse box.
 * @typedef {{id: string, label: string, short: string, sentence: string, detail: string[], covers: string[]}} Triggered
 * The strip shows `short` and `sentence`; `detail` goes to the About drawer; `label` names it in the phone summary.
 */

const AMAZON = ' (such as the Amazon in 2002-2007)';
const bigFireYears = (example = '') => `R is fit on 2012-2021 and is lower in big-fire years, so very large fire years before 2012${example} are likely overestimated.`;
const PEAT = 'If one is a real peat fire, its anomaly is hidden here.';
const num = (n) => Math.round(n).toLocaleString('en-US');

/**
 * Every triggered caveat for an area, ranked by how much it can change the number shown
 * (gate V12 D): static or persistent sources, then MODIS × R estimates, then provisional
 * months and outage fill, then a sparse baseline. `covers` names the catalog items each stands for.
 * @param {AreaSignals} s
 * @returns {Triggered[]}
 */
export const triggeredCaveats = (s = {}) => {
  const out = [];
  const w = s.staticSources?.warn ? staticSourcesWarning(s.staticSources.share) : null;
  const p = s.persistent?.warn ? persistentWarning(s.persistent.cells, s.persistent.share) : null;
  const x = s.exclusion?.cells ? s.exclusion : null;
  if (x && x.applied === false) {
    out.push({ id: 'sources', label: 'Static heat sources', short: 'Static heat sources: their exclusion from anomalies could not be applied.',
      sentence: 'The file that removes them did not load, so anomalies and records here still count them. Try again later.',
      detail: [w, p].filter(Boolean), covers: ['static-sources'] });
  } else if (x) {
    out.push({ id: 'sources', label: 'Static heat sources', short: 'Static heat sources: counted in the calendar, left out of anomalies and records.',
      sentence: `${num(x.cells)} ${x.cells === 1 ? 'cell' : 'cells'} (flagged sources and their neighbors)${x.fireCellDays === null ? '' : `, about ${num(x.fireCellDays)} fire-cell-days in the months shown,`} ${x.cells === 1 ? 'is' : 'are'} left out.`,
      detail: [w, p, PEAT].filter(Boolean), covers: ['static-sources'] });
  } else if (w || p) {
    const [first, ...more] = [w, p].filter(Boolean);
    out.push({ id: 'sources', label: 'Static heat sources', short: 'Static heat sources may be counted in this area.', sentence: first, detail: more, covers: ['static-sources'] });
  }
  const e = s.estimate;
  if (e?.months > 0) {
    const example = s.amazonExample ? AMAZON : '';
    const detail = [caveat('estimated-before-viirs').long, e.bigFire ? bigFireYears(example) : null, R_YEAR_ERROR].filter(Boolean);
    const covers = ['estimated-before-viirs', 'estimated'];
    if (e.fallback) { detail.push(caveat('regional-ratio').long); covers.push('regional-ratio'); }
    if (e.lowConfidence) { detail.push(caveat('low-confidence').long); covers.push('low-confidence'); }
    if (e.afterFit) detail.push(R_DRIFT);
    const borrowed = e.fallback ? ' Ratio borrowed from the region: low confidence.' : '';
    const early = (e.before2012 ?? e.months) > 0;
    const other = e.afterFit
      ? { short: 'Some recent months are estimates.', sentence: `Months the S-NPP archive does not hold are MODIS × R; after 2021 the ratio drifts, by up to 15% in tests.${borrowed}` }
      : { short: 'Some months are estimates.', sentence: `Months S-NPP did not fully observe are MODIS × R; a single year was off by up to 16% in tests.${borrowed}` };
    out.push(early
      ? { id: 'estimate', label: 'Estimates', short: 'Estimates before 2012.',
        sentence: `Values before 2012 are MODIS × R; in tests, single years were off by up to 16%${e.bigFire ? `, and very large fire years${example} are likely overestimated` : ''}.${borrowed}`, detail, covers }
      : { id: 'estimate', label: 'Estimates', ...other, detail, covers });
  }
  if (s.nrt?.provisional) {
    out.push({ id: 'nrt', label: 'Provisional months', short: 'Some months are provisional.', sentence: 'Months under the Provisional bracket may change.',
      detail: [caveat('nrt-provisional').long], covers: ['nrt-provisional'] });
  }
  if (s.nrt?.outageFilled) {
    out.push({ id: 'outage', label: 'Outage fill', short: 'Outage months filled.', sentence: 'S-NPP outage months are NOAA-20 × K estimates, marked Est.',
      detail: [], covers: ['viirs-outage-filled'] });
  }
  if (s.sparse?.noMedian || s.sparse?.zeroMedian) {
    const zero = s.sparse.zeroMedian;
    out.push({ id: 'sparse', label: 'Sparse baseline', short: 'Sparse baseline.',
      sentence: zero ? caveat('sparse-baseline').long : 'The latest month has fewer than 5 complete earlier years, so it has no median to compare with.',
      detail: zero && s.sparse.noMedian ? ['The latest month has fewer than 5 complete earlier years, so it has no median to compare with.'] : [], covers: ['sparse-baseline'] });
  }
  return out;
};

/**
 * Gate V12 D: the caveat strip shows the two fixed caveats and the first MAX_TRIGGERED
 * triggered ones. `rest` is everything else for the About drawer: the shown ones' detail, the
 * triggered ones that did not fit, then the area's other `caveat` items from caveatsFor (`all`),
 * less the pre-VIIRS note without a shown month before 2012; the per-area ratio note always.
 * @param {AreaSignals} signals
 * @param {{all?: Caveat[], gates?: Record<string, string>}} [opts]
 * @returns {{fixed: Caveat[], triggered: Triggered[], rest: Caveat[]}}
 */
export const selectCaveats = (signals = {}, { all = [], gates = DEFAULT_GATES } = {}) => {
  const ranked = triggeredCaveats(signals);
  const shown = ranked.slice(0, MAX_TRIGGERED);
  const covered = new Set([...FIXED_IDS, ...ranked.flatMap((t) => t.covers)]);
  if (!(signals.estimate?.before2012 > 0)) covered.add('estimated-before-viirs');
  const item = (id, short, texts) => ({ id, kind: 'caveat', short, long: texts.join(' '), preliminary: false });
  return {
    fixed: FIXED_IDS.map((id) => caveat(id, gates)),
    triggered: shown,
    rest: [
      ...shown.filter((t) => t.detail.length).map((t) => item(t.id, t.short, t.detail)),
      ...ranked.slice(MAX_TRIGGERED).map((t) => item(t.id, t.short, [t.sentence, ...t.detail])),
      ...all.filter((c) => c.kind === 'caveat' && !covered.has(c.id) && c.id !== 'global-extent'),
      // The per-area ratio note holds everywhere, so every area's drawer lists it.
      caveat('global-extent', gates),
    ],
  };
};
