import { liveSeriesFromTiles, liveComparison, seriesForAoi, tilesForBbox } from '../../core/index.js';

/** The season without its last month, the current one, still open; null when no month is left. */
const wholeMonths = (season) => {
  const n = (season?.live.values.length ?? 0) - 1;
  if (n <= 0) return null;
  const cut = (a) => a.slice(0, n);
  return { ...season, live: { ...season.live, values: cut(season.live.values) }, band: Object.fromEntries(Object.entries(season.band).map(([k, v]) => [k, Array.isArray(v) ? cut(v) : v])),
    daysCounted: cut(season.daysCounted), daysMissing: cut(season.daysMissing) };
};

/** Live view's sentence for a reason core or the loader gives for showing no comparison. */
export const LIVE_REASONS = {
  unavailable: 'Live data unavailable.',
  outside: 'The live data does not cover this area, so there is no live comparison.',
  noK: 'No NOAA-20 to S-NPP ratio for this area, so live values cannot be put in archive units.',
  noDays: 'No complete live day for this area yet.',
};

/** Why the month in progress has no expectation (core's liveTiming reasons, gate V12 B): a short line and one sentence. */
export const TIMING_COPY = {
  missing: { short: 'Usual timing unavailable.', text: 'It could not be loaded, so the month in progress is not compared.', tone: 'caution', retry: true },
  boreal: { short: 'Boreal region.', text: 'North of 50° N fire seasons start with the snowmelt, so the timing within a month varies too much to project.' },
  few: { short: 'Too few fires expected here.', text: 'A few detections move the total too much to project.' },
  onset: { short: 'Fire season starting.', text: 'Last month usually has far fewer fires than this one here, and the start of a season shifts from year to year.' },
  early: { short: 'Too early in the month.', text: 'The expected total is shown from day 10, once enough of the month is in.' },
  irregular: { short: 'Timing too irregular here.', text: 'In past years the timing of fires within this month varied too much to project.' },
};
// Withholding the expectation is by design, so those reasons are a neutral note; only a failed load is a caution.
for (const c of Object.values(TIMING_COPY)) c.tone ??= 'note';

/** The caveat over a month to date with an expectation (gate V12 B). */
export const TIMING_CAVEAT = { short: 'Expected so far is approximate.', text: 'Projection assumes the usual timing within the month; an early or late start, one large fire or few detections can move the final total well away from it.', tone: 'caution' };

const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * The subtitle's sentence for timing reason `few`, the one place the 300 cutoff is named: a month whose running
 * total `soFar` already reached 300 says so, since "too few" would read as wrong there.
 */
export const fewLine = (ym, soFar) => (soFar >= 300
  ? `This area usually has under 300 fire-cell-days in ${MONTH[Number(ym.slice(5, 7)) - 1]}; this month is already above that, so it cannot be projected.`
  : 'This area has under 300 fire-cell-days in a usual month.');

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMon = (d) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}`;

/**
 * The note under an uncompared running total (gate V5 addendum, 2026-11-16): from the first day
 * counted, naming the days of the month not observed.
 */
export const runningTotalDisclaimer = (month) => {
  const firstDay = month.live.values.findIndex((v) => v !== null);
  const since = `${month.month}-${String(firstDay + 1).padStart(2, '0')}`;
  const unseen = month.daysNotObserved ?? [];
  const gap = unseen.length ? ` (${Number(unseen[0].slice(8))}${unseen.length > 1 ? ` to ${dayMon(unseen.at(-1))}` : ` ${MON[Number(unseen[0].slice(5, 7)) - 1]}`} not observed)` : '';
  return `NOAA-20 near-real-time, scaled to S-NPP, approximate. Running total since ${dayMon(since)} only${gap}. Not a monthly total, no comparison to past years. Static heat sources are masked from the archive; newer flares or eruptions can leak in.`;
};

/**
 * live-view input from the archive result and the live data (gates V3, V12 B): NOAA-20 x K over the
 * area, clipped to the live domain. The month to date against the expected total when core's timing
 * rule allows it; otherwise whole past months against past years, or the running total alone, with
 * the reason as the caveat. Returns {reason, fetched_at} when there is nothing to show.
 * @param {{result: object, live: {manifest: object, domain: object|null, tiles: object}|null,
 *   tileShare: object|null, now?: Date}} o tileShare = the build's daily-share.json
 */
export const liveInput = ({ result, live, tileShare = null, now = new Date() }) => {
  if (!live) return { reason: LIVE_REASONS.unavailable, fetched_at: null };
  const { manifest: lm, domain, tiles } = live;
  // Live builds before the static-source mask were scaled by a Brazil-only type table; they are not shown.
  if (!lm.static_mask) return { reason: LIVE_REASONS.unavailable, fetched_at: lm.fetched_at };
  const fetchedAt = lm.fetched_at;
  const cells = domain ? seriesForAoi(result.bbox, {}, result.manifest, { res: 0.1, domain }).domain.inside : null;
  if (cells === 0) return { reason: LIVE_REASONS.outside, fetched_at: fetchedAt };
  const K = result.harmonized.K;
  if (!K || !Number.isFinite(K.value) || K.value <= 0) return { reason: LIVE_REASONS.noK, fetched_at: fetchedAt };
  const series = liveSeriesFromTiles(tiles, lm, result.bbox, { K, cells });
  const cmp = liveComparison({ live: series, harmonized: result.harmonized.series, tileShare, tiles: tilesForBbox(result.bbox, result.manifest), fetchedAt, now,
    partialMonths: result.partialMonths ?? [] });
  // Without a usable timing the month's running total is still shown, alone or as a note under the whole past months.
  let total = null;
  if (cmp.month && !cmp.timing?.usable) {
    total = cmp.month;
    cmp.month = null;
    cmp.season = wholeMonths(cmp.season);
  }
  const why = TIMING_COPY[cmp.timing?.reason] ?? null;
  if (total && !cmp.season) return runningTotal({ total, cmp, fetchedAt, why });
  const view = cmp.month ?? cmp.season;
  if (!view) return { reason: cmp.reason ? `${LIVE_REASONS.noDays} (${cmp.reason}.)` : LIVE_REASONS.noDays, fetched_at: fetchedAt };
  const notes = [];
  if (cmp.daysNotObserved?.length) notes.push(`${cmp.daysNotObserved[0]} to ${cmp.daysNotObserved.at(-1)} not observed: the live record starts on ${lm.coverage.noaa20?.[0] ?? lm.day0}, so only the days since are compared.`);
  if (cmp.month) notes.push(`${cmp.daysCounted} complete day${cmp.daysCounted === 1 ? '' : 's'} counted through ${cmp.lastCompleteDay}${cmp.daysMissing.length ? `, ${cmp.daysMissing.length} missing (skipped, the expected total uses only the days counted)` : ''}.`);
  if (cells !== null && result.domain?.partial) notes.push('Only the part of the area the live data covers is counted.');
  const last = total?.live.values.findLast((v) => v !== null);
  const few = total && cmp.timing?.reason === 'few' ? ` ${fewLine(total.month, last ?? 0)}` : '';
  if (typeof last === 'number') notes.push(`This month so far: ${Math.round(last).toLocaleString('en-US')} fire-cell-days through ${dayMon(cmp.lastCompleteDay)}, not compared yet.`);
  return {
    fetched_at: fetchedAt, live: view.live, band: view.band, provisional: true, preview: false,
    title: cmp.month ? 'This month so far against the usual pace' : 'This season against past years',
    sub: cmp.month
      ? 'Running total of NOAA-20 detections in S-NPP units. The dashed line is the total expected by each day: this area\'s median month in earlier VIIRS-era years, spread over the days as fires usually are in its 10° tiles. The band, from day 10, allows for the usual timing error.'
      : `Live months so far. The band is the middle half of the same months in earlier VIIRS-era years.${few}`,
    disclaimer: cmp.month ? TIMING_CAVEAT : why,
    lowConfidence: cmp.lowConfidence === true, lowConfidenceReasons: cmp.lowConfidenceReasons, notes,
  };
};

const runningTotal = ({ total, cmp, fetchedAt, why }) => {
  const last = total.live.values.findLast((v) => v !== null) ?? 0;
  const few = cmp.timing?.reason === 'few' ? ` ${fewLine(total.month, last)}` : '';
  const notes = [runningTotalDisclaimer(total), `${total.daysCounted} complete day${total.daysCounted === 1 ? '' : 's'} counted through ${cmp.lastCompleteDay}${total.daysMissing.length ? `, ${total.daysMissing.length} missing (skipped)` : ''}.`];
  return {
    fetched_at: fetchedAt, live: total.live, band: null, provisional: true, preview: false,
    title: 'This month so far',
    sub: `Running total of NOAA-20 detections in S-NPP units, not compared with past years.${few}`,
    disclaimer: why,
    lowConfidence: cmp.lowConfidence === true, lowConfidenceReasons: cmp.lowConfidenceReasons, notes,
  };
};
