import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAVEAT_IDS, DEFAULT_GATES, NO_GATES, FIXED_IDS, MAX_TRIGGERED, R_DRIFT, caveat, catalog, caveatsFor, persistentWarning, selectCaveats, staticSourcesWarning, triggeredCaveats } from './caveats.js';

test('catalog: nine caveats plus anomaly caveats and flags, short and long text, unique ids', () => {
  const all = catalog();
  assert.equal(all.filter((c) => c.kind === 'caveat').length, 10);
  assert.ok(caveatsFor({ series: {} }, { global: true }).some((c) => c.id === 'global-extent' && !c.preliminary), 'the global build passed gates G1 and G2 with caveats');
  assert.ok(!caveatsFor({ series: {} }).some((c) => c.id === 'global-extent'));
  assert.deepEqual(all.filter((c) => c.kind === 'flag').map((c) => c.id),
    ['unconfirmed', 'cross-era', 'sparse-baseline', 'estimated', 'nrt-provisional', 'viirs-outage-filled', 'viirs-not-archived', 'terra-only',
      'low-confidence', 'partial-domain', 'outside-domain', 'static-sources']);
  assert.equal(all.filter((c) => c.kind === 'anomaly').length, 6);
  assert.equal(all.filter((c) => c.kind === 'live').length, 9);
  assert.equal(new Set(CAVEAT_IDS).size, CAVEAT_IDS.length);
  for (const c of all) assert.ok(c.short && c.long && c.long.length >= c.short.length, c.id);
});

test('preliminary: after V1, V2 and V3 only the pre-M3 nrt-unfiltered placeholder stays preliminary', () => {
  assert.deepEqual(catalog().filter((c) => c.preliminary).map((c) => c.id), ['nrt-unfiltered']);
  assert.equal(DEFAULT_GATES['not-validated'], 'passed');
});

test('preliminary: with no gate passed every item is preliminary; map flips only passed ids', () => {
  assert.ok(catalog(NO_GATES).every((c) => c.preliminary));
  const g = { ...NO_GATES, 'unit-fire-cell-days': 'passed' };
  assert.equal(caveat('unit-fire-cell-days', g).preliminary, false);
  assert.equal(caveat('domain-only', g).preliminary, true);
  assert.equal(caveat('domain-only', {}).preliminary, true);
  assert.throws(() => caveat('nope'), RangeError);
});

const ids = (r, o) => caveatsFor(r, o).map((c) => c.id);

test('caveatsFor: always-on set for a plain AOI result', () => {
  const r = { series: { flags: [] }, R: { level: 'aoi' }, K: null };
  assert.deepEqual(ids(r), ['unit-fire-cell-days', 'no-confidence-filter', 'detection-limits', 'archive-lag']);
  assert.deepEqual(ids(r, { gates: NO_GATES, domain: { id: 'd', version: '1', file: 'domain.json', res: 0.1 } }), ['unit-fire-cell-days', 'no-confidence-filter',
    'detection-limits', 'archive-lag', 'not-validated', 'domain-only'], 'domain-only only when the build has a domain');
});

test('caveatsFor: estimated, wide level, low confidence, flags, live', () => {
  const r = { series: { flags: [{ month: '2010-01', flag: 'estimated' }, { month: '2000-01', flag: 'terra-only' },
    { month: null, flag: 'low-confidence' }] }, R: { level: 'tiles' }, K: { level: 'aoi' } };
  const got = ids(r, { live: true, flags: ['partial-domain'] });
  for (const id of ['estimated-before-viirs', 'regional-ratio', 'estimated', 'terra-only',
    'low-confidence', 'partial-domain']) assert.ok(got.includes(id), id);
  assert.ok(!got.includes('nrt-unfiltered'), 'with live on, the live-* items explain the type bias');
  assert.ok(!got.includes('outside-domain') && !got.includes('viirs-not-archived'));
  assert.ok(ids({ series: {}, R: { level: 'global' } }).includes('regional-ratio'));
  assert.ok(!ids({ series: { flags: [{ month: null, flag: 'low-confidence' }] }, R: { level: 'aoi' } }).includes('regional-ratio'));
});

test('caveatsFor: anomaly results add the five anomaly caveats and the label flags they carry', () => {
  const base = { series: { flags: [] } };
  assert.ok(!ids(base).includes('anomaly-rule'));
  const plain = ids({ ...base, anomaly: { labels: [[], []] } });
  for (const id of ['anomaly-rule', 'anomaly-small-n', 'anomaly-scaled-years', 'anomaly-sparse', 'anomaly-archive']) assert.ok(plain.includes(id), id);
  assert.ok(!plain.includes('cross-era') && !plain.includes('sparse-baseline'));
  const both = ids({ ...base, anomaly: { labels: [['cross-era'], [], ['sparse-baseline']] } });
  assert.ok(both.includes('cross-era') && both.includes('sparse-baseline'));
});

test('caveatsFor: the viirs-outage-filled series flag adds its explanation', () => {
  assert.ok(ids({ series: { flags: [{ month: '2022-07', flag: 'viirs-outage-filled' }] } }).includes('viirs-outage-filled'));
});

test('static sources (gate V9 rule W): the item only when asked, the warning in whole percent', () => {
  assert.ok(!caveatsFor({ series: {} }).some((c) => c.id === 'static-sources'));
  assert.ok(caveatsFor({ series: {} }, { staticSources: true }).some((c) => c.id === 'static-sources' && !c.preliminary));
  assert.match(caveat('static-sources').long, /5% or more .*\(at least 10 fire-cell-days\)/);
  assert.equal(staticSourcesWarning(0.056),
    'Persistent industrial heat sources are common here (6% of past detections were removed). Sources that appeared after 2025 may be counted as fire, in standard as well as near-real-time months.');
  assert.match(staticSourcesWarning(0.998), /\(99% of past/);
  assert.match(staticSourcesWarning(1), /\(100% of past/);
});

test('persistence wording (gate V10 rule P, sticky set of V12 C): singular, no share, less than 1, never 100 below a whole', () => {
  assert.equal(persistentWarning(3, 0.214),
    '3 grid cells here were flagged for heat on at least a quarter of days in 10 of 12 months, in every season, in this or an earlier year. That fits an industrial source (gas flare, mine, plant) or a long-smoldering peat fire. They hold 21% of this area\'s detections over the last 12 months. The calendar counts them; anomalies and records leave them out.');
  assert.match(persistentWarning(2, null), /^2 grid cells here were flagged .+ peat fire\. The calendar counts them; anomalies and records leave them out\.$/);
  assert.match(persistentWarning(1, 0.5), /^1 grid cell here was flagged .+ It holds 50% of .+ The calendar counts it; anomalies and records leave it out\.$/);
  assert.match(persistentWarning(2, 0.001), /They hold less than 1% of/);
  assert.match(persistentWarning(2, 0.999), /They hold 99% of/);
  assert.match(persistentWarning(2, 1), /They hold 100% of/);
});

// Gate V12 D scenarios. `plain`: an area whose shown months are all observed S-NPP with medians.
const plain = { staticSources: null, persistent: null, exclusion: null, estimate: { months: 0 }, nrt: { provisional: false, outageFilled: false }, sparse: { noMedian: false, zeroMedian: false } };
const tids = (s) => selectCaveats(s).triggered.map((t) => t.id);

test('V12 D: a plain area shows only the two fixed caveats', () => {
  const v = selectCaveats(plain);
  assert.deepEqual(v.fixed.map((c) => c.id), ['unit-fire-cell-days', 'detection-limits']);
  assert.deepEqual(FIXED_IDS, ['unit-fire-cell-days', 'detection-limits']);
  assert.deepEqual(v.triggered, []);
  assert.deepEqual(selectCaveats({}).triggered, [], 'no signals, nothing triggered');
  assert.equal(v.fixed[0].short, 'Counts are fire-cell-days, not burned area.');
  assert.equal(v.fixed[1].short, 'Zero means none detected, not none burning.');
});

test('V12 D: Yakutia with flares and estimates: sources first, then the estimate; the detail goes to the drawer', () => {
  const s = { ...plain, staticSources: { share: 0.12, warn: true }, persistent: { cells: 4, share: 0.3, warn: true }, exclusion: { cells: 36, fireCellDays: 812.6, applied: true },
    estimate: { months: 120, before2012: 108, fallback: true, lowConfidence: true, afterFit: true, bigFire: false }, sparse: { noMedian: false, zeroMedian: true } };
  const v = selectCaveats(s);
  assert.deepEqual(v.triggered.map((t) => t.id), ['sources', 'estimate']);
  assert.equal(v.triggered.length, MAX_TRIGGERED);
  const [src, est] = v.triggered;
  assert.equal(src.short, 'Static heat sources: counted in the calendar, left out of anomalies and records.');
  assert.equal(src.sentence, '36 cells (flagged sources and their neighbors), about 813 fire-cell-days in the months shown, are left out.');
  assert.equal(est.short, 'Estimates before 2012.');
  assert.equal(est.sentence, 'Values before 2012 are MODIS × R; in tests, single years were off by up to 16%. Ratio borrowed from the region: low confidence.');
  const rest = Object.fromEntries(v.rest.map((c) => [c.id, c.long]));
  assert.deepEqual(Object.keys(rest), ['sources', 'estimate', 'sparse', 'global-extent'], 'shown detail first, then the caveat that did not fit, then the per-area ratio note');
  assert.equal(rest.sources, `${staticSourcesWarning(0.12)} ${persistentWarning(4, 0.3)} If one is a real peat fire, its anomaly is hidden here.`);
  assert.ok(rest.estimate.includes(caveat('regional-ratio').long) && rest.estimate.includes(caveat('low-confidence').long) && rest.estimate.endsWith(R_DRIFT));
  assert.match(rest.sparse, /^The median of the earlier years for this month is 0/);
});

test('V12 D: the sources caveat: exclusion alone, with no count, not applied, or warnings only', () => {
  const one = triggeredCaveats({ ...plain, exclusion: { cells: 1, fireCellDays: null, applied: true } })[0];
  assert.equal(one.sentence, '1 cell (flagged sources and their neighbors) is left out.');
  const off = triggeredCaveats({ ...plain, persistent: { cells: 2, share: 0.1, warn: true }, exclusion: { cells: 9, fireCellDays: null, applied: false } })[0];
  assert.equal(off.short, 'Static heat sources: their exclusion from anomalies could not be applied.');
  assert.equal(off.sentence, 'The file that removes them did not load, so anomalies and records here still count them. Try again later.');
  assert.deepEqual(off.detail, [persistentWarning(2, 0.1)]);
  const w = triggeredCaveats({ ...plain, staticSources: { share: 0.2, warn: true } })[0];
  assert.equal(w.short, 'Static heat sources may be counted in this area.');
  assert.equal(w.sentence, staticSourcesWarning(0.2));
  assert.deepEqual(triggeredCaveats({ ...plain, staticSources: { share: 0.2, warn: false } }), []);
});

test('V12 D: Cerrado before 2012: the estimate alone, the Amazon example only in Brazil', () => {
  const s = { ...plain, estimate: { months: 60, before2012: 60, fallback: false, lowConfidence: false, afterFit: false, bigFire: true } };
  const v = selectCaveats(s);
  assert.equal(v.triggered[0].sentence, 'Values before 2012 are MODIS × R; in tests, single years were off by up to 16%, and very large fire years are likely overestimated.');
  assert.match(v.rest.find((c) => c.id === 'estimate').long, /very large fire years before 2012 are likely overestimated\./);
  const no = selectCaveats({ ...s, amazonExample: true, estimate: { ...s.estimate, bigFire: false } });
  assert.equal(no.triggered[0].sentence, 'Values before 2012 are MODIS × R; in tests, single years were off by up to 16%.', 'gate V14 D: no big-fire claim where the big months do not show it');
  assert.doesNotMatch(no.rest.find((c) => c.id === 'estimate').long, /overestimated|Amazon/);
  assert.deepEqual(v.triggered.map((t) => t.id), ['estimate']);
  assert.doesNotMatch(v.triggered[0].sentence, /Amazon|borrowed/);
  assert.match(triggeredCaveats({ ...s, amazonExample: true })[0].sentence, /very large fire years \(such as the Amazon in 2002-2007\) are likely overestimated\.$/);
  assert.ok(!v.rest.find((c) => c.id === 'estimate').long.includes(R_DRIFT));
  assert.doesNotMatch(v.rest.find((c) => c.id === 'estimate').long, /Amazon/, 'the drawer text follows the same test');
  assert.match(selectCaveats({ ...s, amazonExample: true }).rest.find((c) => c.id === 'estimate').long, /\(such as the Amazon in 2002-2007\) are likely overestimated/);
  assert.doesNotMatch(v.triggered[0].sentence, / x /, 'the multiplication sign, never the letter x');
  const late = triggeredCaveats({ ...plain, estimate: { months: 1, before2012: 0, afterFit: true } })[0];
  assert.equal(late.short, 'Some recent months are estimates.');
  assert.match(late.sentence, /after 2021 the ratio drifts/);
  const inFit = triggeredCaveats({ ...plain, estimate: { months: 2, before2012: 0, afterFit: false } })[0];
  assert.equal(`${inFit.short} ${inFit.sentence}`, 'Some months are estimates. Months S-NPP did not fully observe are MODIS × R; a single year was off by up to 16% in tests.', 'no recent or drift inside 2012-2021');
});

test('V14 D and F: the catalog makes no big-fire claim, an area list adds it only with bigFire; a borrowed ratio names both reasons', () => {
  const long = (bigFire) => caveatsFor({ series: { flags: [{ month: '2010-01', flag: 'estimated' }] }, R: { level: 'aoi' }, bigFire }).find((c) => c.id === 'estimated-before-viirs').long;
  assert.equal(long(false), caveat('estimated-before-viirs').long);
  assert.doesNotMatch(long(false), /overestimated/);
  assert.match(long(true), /not observations\. R is fit on 2012-2021 .*very large fire years before 2012 are likely overestimated\.$/);
  assert.match(caveat('regional-ratio').long, /^This area's own ratio is not reliable: too little fire, or a ratio that varies too much from year to year\./);
});

test('V12 D: an NRT month shown, and outage-filled months, each its own caveat', () => {
  assert.deepEqual(tids({ ...plain, nrt: { provisional: true } }), ['nrt']);
  const [nrt, outage] = triggeredCaveats({ ...plain, nrt: { provisional: true, outageFilled: true } });
  assert.equal(`${nrt.short} ${nrt.sentence}`, 'Some months are provisional. Months under the Provisional bracket may change.');
  assert.equal(`${outage.short} ${outage.sentence}`, 'Outage months filled. S-NPP outage months are NOAA-20 × K estimates, marked Est.');
  assert.equal(outage.label, 'Outage fill');
});

test('V12 D: boreal sparse baseline: no median or a median of 0 on the latest month', () => {
  assert.deepEqual(tids({ ...plain, sparse: { noMedian: true } }), ['sparse']);
  assert.match(triggeredCaveats({ ...plain, sparse: { noMedian: true } })[0].sentence, /fewer than 5 complete earlier years/);
  assert.deepEqual(tids({ ...plain, sparse: { zeroMedian: true } }), ['sparse']);
});

test('V12 D: the drawer keeps the area caveats the strip does not show, less those its signals rule out', () => {
  const all = { ...plain, estimate: { months: 3, before2012: 3 }, nrt: { provisional: true }, sparse: { zeroMedian: true } };
  const catalogItems = caveatsFor({ series: { flags: [{ month: '2010-01', flag: 'estimated' }] }, R: { level: 'aoi' } }, { provisional: true, global: true });
  const v = selectCaveats(all, { all: catalogItems });
  assert.deepEqual(v.triggered.map((t) => t.id), ['estimate', 'nrt']);
  const rest = v.rest.map((c) => c.id);
  assert.deepEqual(rest.slice(0, 3), ['estimate', 'nrt', 'sparse']);
  assert.ok(!rest.includes('unit-fire-cell-days') && !rest.includes('detection-limits'), 'fixed ones are on the strip');
  assert.ok(!rest.includes('estimated-before-viirs'), 'covered by the estimate caveat');
  for (const id of ['no-confidence-filter', 'archive-lag', 'global-extent']) assert.ok(rest.includes(id), id);
  assert.ok(selectCaveats({ ...all, amazonExample: true }, { all: catalogItems }).rest.some((c) => c.id === 'global-extent'), 'no location test');
  assert.ok(selectCaveats(plain).rest.some((c) => c.id === 'global-extent'), 'listed even when caveatsFor left it out');
  assert.equal(selectCaveats(plain, { all: catalogItems }).rest.filter((c) => c.id === 'global-extent').length, 1, 'once');
  assert.equal(caveat('global-extent').long, 'The VIIRS-to-MODIS ratio is fit per area. It was tested in Brazil and in eight regions elsewhere: single-year errors had medians of 1-6%, up to 16%.');
  for (const c of catalog()) assert.doesNotMatch(`${c.short} ${c.long}`, /\bgates?\b/i, `no review labels in user text: ${c.id}`);
  const from2012 = selectCaveats(plain, { all: catalogItems }).rest.map((c) => c.id);
  assert.ok(!from2012.includes('estimated-before-viirs'), 'no pre-VIIRS note without a shown month before 2012');
  assert.ok(v.rest.every((c) => c.kind === 'caveat' && c.short && c.long));
});
