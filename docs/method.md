# Method note

Where each method is validated and where it works: [docs/validation.md](validation.md).

Version: v1, passed gate V1 with caveats (`docs/gates/V1.md`); started as v0 draft (M0-K5), with the first answers of the independent review
(2026-11-14). Nothing here has passed the V1 gate. Every statement carries a status:
**verified** (checked against a primary source), **supported** (consistent with sources,
not checked end to end), **assumption** (a choice the team made) or **unverified**.

## 1. Unit: fire-cell-days

- One fire-cell-day = one 0.1 x 0.1 degree grid cell with at least one hotspot on one
  UTC day, for one sensor family. Monthly values are sums of fire-cell-days.
- **Assumption, unverified**: 0.1 degree reduces the effect of the MODIS (~1 km) and
  VIIRS (375 m) pixel-size difference compared with raw detection counts. No source
  found yet.
- Only FIRMS `type = 0` (presumed vegetation fire) counts. **Verified** codes: 0 =
  presumed vegetation fire, 1 = active volcano, 2 = other static land source, 3 =
  offshore (FIRMS product pages for MCD14DL and VJ114IMGTDL). `type` exists only in the
  standard (archive) product, not in near-real-time data.
- **Unverified lead**: VIIRS monthly archive files before version 3 (reprocessed in
  May 2025) labeled some static sources as type 0. Check that downloads are version 3.
- **Verified** (physical check, MODIS C6/C6.1 Fire User Guide 1.0, Giglio et al. 2021, sec.
  2.1 and 5.5): FIRMS MODIS `version` 6.2 / 6.03 / 61.03 are standard MCD14ML
  Collection 6 and 6.1 files; C6.1 made no change to active fire detection, so
  2000-2026 is one series for counts and R. VIIRS `version` 2 is Collection 2 standard.
- **Caveat, verified on Brazil data**: MCD14ML v03 (2018 onward) improved hotspot
  typing. Type 2 (static sources) rises from about 0.2-0.9% of MODIS rows (2008-2017)
  to 1.2-2.7% (2018-2025), so the `type = 0` filter puts a small labeling step in the
  MODIS series at 2018 that is not a change in burning. Default kept: `type = 0`, step
  stated. Option for V1: a static-source cell mask built from 2018+ type 2 and applied
  to every year.
- **Static-source mask (gate G2, docs/gates/G2.md, accepted with caveats; thresholds are an
  assumption)**: type 0 still holds gas flares (gate G1). Every build drops type-0 records in
  0.01 degree cells that hold or neighbor a VIIRS type 1 or 2 detection, or where VIIRS type 0
  falls on at least 10 days of a year in at least 2 years (`pipeline/static-mask.js`). MODIS
  does not seed the mask; the mask applies to every sensor and year. The seed is frozen at
  records before 2026-01 (`MASK_SEED_BEFORE`, gate V9 C1): 2026 rows are masked but never seed it,
  so published 2000-2025 counts do not change when 2026 is added.
- No confidence filter. **Supported**: FIRMS gives no fixed cutoff, and the MODIS 0-100
  score and VIIRS l/n/h classes come from different tests (FIRMS FAQ). R absorbs a
  steady false-alarm excess over the overlap. Optional sensitivity check at V1:
  recompute R with MODIS confidence >= 30.

## 2. Binning and dedupe

- Cell assignment uses `core/grid.js`: a point on a cell edge belongs to the cell to its
  east/north; longitude 180 is the same as -180.
- Day is the UTC acquisition date (`acq_date`).
- MODIS family = Terra + Aqua merged: one fire-cell-day per (cell, UTC day).
- VIIRS family = S-NPP only. NOAA-20 is binned as its own family, used only for K
  and after S-NPP (section 4.4).

## 2b. Spatial domain

- The default build is worldwide: nothing is clipped and no domain is written. The optional
  Brazil build (`--scope brazil`, `docs/data.md`) clips every input, history and 2026 alike,
  by point-in-polygon to one Brazil outline (Natural Earth admin-0 10m, v5.1.2, public domain;
  `pipeline/domain/`). A 0.1 degree cell is in the domain when it intersects the outline;
  outside, every value is null (no data), never 0. **Assumption**: the FIRMS country files
  use a border close to Natural Earth's; detections between the two lines are dropped and counted.

## 2c. Regions (M4-G1, gate V6)

- A region is one admin-1 polygon (the worldwide build reads the Natural Earth 10m v5.1.2
  admin-1 file, the Brazil build `pipeline/domain/brazil-admin1.geojson`; id `iso_3166_2`). Its mask is a set of grid cells (`core/regions.js`).
  Polygons that share an `iso_3166_2` id form one region (the global file has 50 such ids, such as
  the nine cantons coded BA-BIH), named by their distinct names ("Southern Darfur / Eastern Darfur").
- Every region is built at 0.1 degrees, Amazonas included: it owns the 0.1 degree cells whose
  **center** it contains. A cell goes to the first region (file order) that contains its center,
  so no cell is counted for two regions and the regions never overlap. (A 1 degree majority
  variant for large regions was dropped: it double-counted 1,773 fire-cell-days.)
- Some coastal and border cells belong to no state, so the states do not add up to the country total
  (the cells outside every admin-1 polygon; see `docs/data.md`). Never add regions up to a country.
- Ranking value: the one sensor and year of the overview (section above), summed over the mask by
  `seriesForAoi(..., {mask})`, so the number in the list is the number the region shows when
  opened. Observed counts, no harmonization factor.
- Density is per km2, not per cell: `area_km2` is the sum over the region's in-domain 0.1 degree
  cells of (0.1 x 111.32 km)^2 x cos(center latitude), and the app shows fire-cell-days per
  1,000 km2. It is our own measure (national agencies usually publish totals only). Since gate V11 the calendar's color
  density uses the same unit over the area's counted cells (`areaKm2` in `core/aggregate.js`,
  `web/src/bins.js`); see section 2d.
- Gate V6 (2026-11-17, accepted with caveats): membership and the per-km2 divisor are the changes above;
  a minimum size for ranking (100 cells) and the one-year, one-sensor basis are app-side caveats.

## 2d. Calendar density (gate V11)

- D = 1000 F / A: F is the area's fire-cell-days for the month, A the summed area of the area's
  counted 0.1 degree cells (in-domain when the build has a domain; a region's mask cells), each
  (0.1 x 111.32 km)^2 x cos(center latitude), the same cell area as `area_km2` (section 2c).
  `areaKm2` in `core/aggregate.js`, `cellAreaKm2` in `core/grid.js`.
- Six log (base 4) classes above zero, lower edges 1/32, 1/8, 1/2, 2 and 8 fire-cell-days per
  1,000 km2: the earlier per 1,000 grid cells edges divided by 128, about an equatorial cell's
  123.9 km2, so tropical colors are unchanged. Mid and high latitudes read up to about one class
  warmer (measured: +0.02 class below 20 degrees, +0.59 at 55-65, +0.76 above 65).
- Caveats, in the About drawer: satellites pass more often near the poles, so short fires there are
  more likely to be seen; lakes and sea inside an area count toward its km2, so coastal areas read lower.
- Gate V11 (2026-12-08, accepted with caveats): `docs/gates/V11.md`.

## 3. Eras

**Verified** against the FIRMS FAQ and the NASA outage alert of 2026-11-02.

| Era | Span | Use |
|---|---|---|
| MODIS Terra only | 2000-11-01 to 2002-07-03 | Shown in Sensors as Terra-only; excluded from R, from MODIS x R and from the baseline |
| MODIS Terra + Aqua | 2002-07-04 onward | MODIS series and R overlap |
| VIIRS S-NPP | 2012-01-20 to 2026-11-02 15:40 UTC | VIIRS series and R overlap |
| VIIRS NOAA-20 | 2018-04-01 onward | K overlap, and VIIRS continuation after S-NPP (section 4.4) |

Partial months (2002-07, 2012-01, 2026-11, any outage month: a satellite with fewer
acquisition days than days in the month) are excluded from R and K when partial for
either sensor of the ratio. For the baseline and anomalies, a month is partial when it is
partial for the sensor that supplies it: S-NPP for observed months, MODIS for MODIS x R
months, NOAA-20 for NOAA-20 x K months (`core/partial.js`).

## 4. Harmonization

### 4.1 Ratio R

- R = sum(VIIRS) / sum(MODIS) over full overlap months (both sensors complete) for the
  area of interest (AOI), zero-MODIS months included: a ratio of sums.
- Harmonized series = VIIRS where VIIRS operates; MODIS x R from 2002-07 to 2012-01,
  flagged `estimated`. The Terra-only era is not scaled.
- Per-calendar-month R where each month passes the usability rule; otherwise annual R.
- Confidence interval by resampling whole overlap years (seeded). A draw whose MODIS sum
  is 0 has no R and is counted as a failed draw.
- **Supported, indirect precedent** (literature, V1): Chen et al. 2026 (ESSD 18,
  7535-7555, doi:10.5194/essd-18-7535-2026) calibrate VIIRS counts against MODIS-based
  burned area (GFED5) over the 2012-2022 overlap, with regional coefficients at 0.25 deg
  and type = 0. They do not scale VIIRS to MODIS counts. **Assumption**: our exact
  method (fire-cell-days, 0.1 deg, ratio of sums) is not published.
- R window (decided after V1, 2026-11-14): R uses full overlap months
  from 2012-02 to 2021-12 only, before the MODIS Terra and Aqua orbit drift seen in the
  data from 2022 (physical check, V1; NASA Terra drift notices). For Brazil this moves R
  from 2.44 to about 2.52. K is not affected (both VIIRS satellites keep their orbits).

### 4.2 Usability rule (replaces the 129 threshold)

- **Assumption** (independent recomputation): R is usable when the 95% CI half-width is at most 25%
  of R and at least 5 overlap years have MODIS above 0. The earlier 129 fire-cell-days
  had no source.

### 4.3 Fallback for sparse areas

- **Assumption** (independent recomputation): when the AOI R is not usable, use in order (1) the
  union of the 10 x 10 degree tiles the AOI touches, (2) that union plus the
  surrounding ring of tiles, (3) global. Each level must pass 4.2; the result reports
  the level used and the UI shows a low-confidence chip. "Global" is everything the build
  holds (Brazil for a Brazil build, the world for a global one); the build precomputes it as
  `global.json` with the same function, so the app does not load every tile.
- The "tiles" and "ring" levels are boxes of whole 10 degree tiles, so they sit on the 1 degree grid
  and `seriesForLevels` reads them from the 1 degree tiles (which sum the 0.1 degree ones, check
  `LEVEL_MISMATCH`) when those are loaded: the values are identical to the 0.1 degree read. The
  domain is still counted in 0.1 degree cells for these levels, so the `partial-domain` and
  `outside-domain` flags are identical too (a 1 degree cell counts as in the domain when any of its
  0.1 degree cells is, which would otherwise hide a partial box). The AOI level keeps its own
  resolution rule (0.1 degree up to 20,000 cells, 1 degree above).
- In a build with no domain, an R taken from the global level (the whole world, about 2.4)
  is applied but never usable: it mixes biomes and is wrong for boreal forests (Yakutia
  1.31, gate G1), so the series is flagged low confidence. K is not affected (same
  instrument on both satellites).

### 4.4 After S-NPP

- Decided (2026-11-14, roadmap H11), **supported** (physical check): months
  after 2026-11-02 continue VIIRS with NOAA-20 x K, marked estimated, where
  K = sum(S-NPP) / sum(NOAA-20) over full months 2018-04 to 2026-10 per AOI. Same
  instrument and orbit; MODIS is ending. K is computed, never assumed to be 1; it
  passes the same usability rule (4.2) and fallback (4.3) as R.
- What the first build actually does (V1, physical check): the S-NPP and NOAA-20 archives
  both end at 2026-07, so 2026-08 (the last archived MODIS month) is MODIS x R,
  flagged `estimated` and `viirs-not-archived`; 2026-09 and 2026-10 are not in the
  series until the archive catches up. NOAA-20 x K applies to months NOAA-20's
  archive covers after S-NPP stops.

### 4.5 Implementation choices (core/harmonize.js)

- The 95% CI is the 2.5th and 97.5th percentiles (linear interpolation) of the successful
  draws, from resampling whole overlap years, as many years per draw as the overlap has.
- A level is usable when all twelve per-calendar-month ratios pass 4.2 (then per-month R
  is applied) or, failing that, the annual ratio passes. Per-month usability counts years
  with MODIS above 0 in that calendar month.
- R and K come from the first usable level; the harmonized series always takes its counts
  from the AOI level. MODIS x R also fills months after S-NPP ends when NOAA-20 is null.
- 2002-07 (partial MODIS) is scaled in the harmonized series but excluded from R.
- Flags on the harmonized series: `estimated` (MODIS x R or NOAA-20 x K);
  `viirs-not-archived` (months after the S-NPP archive ends but before S-NPP stopped,
  2026-08 to 2026-10 in the first build: estimated, not observed); `terra-only`
  (before 2002-07: MODIS operated but the value is null, not scaled); `low-confidence`
  (an applied R or K failed 4.2 at every level); `viirs-outage-filled` (see below).
- S-NPP outage months (gate V2 A1): a month partial for S-NPP (`partial_months.viirs`) that
  falls inside NOAA-20 coverage and is not partial for NOAA-20 is max(partial S-NPP count,
  NOAA-20 x annual K), flagged `estimated` and `viirs-outage-filled` (gate V8 C4: the
  partial count is a lower bound, so a fill below it is impossible; the monthly K was no
  better than the annual one in leave-one-year-out tests). Planned: fill only the missing
  days, which needs a rebuild with NOAA-20 counts for those days. R and K fits keep excluding these months. If K is not
  usable or NOAA-20 is missing, the month stays observed (and partial). The supplier of such
  a month is NOAA-20, so the baseline treats it as complete.
- Validated values (gate V1, Brazil build of 2026-11-14 with outage months excluded,
  R window 2012-02..2021-12): Brazil R = 2.516 (95% CI 2.46-2.58, per-month), K = 0.984
  (0.978-0.991); Pantanal box R = 1.89; Amazon arc box R = 2.22 (annual); a small Sao
  Paulo box R = 4.07 (annual).

## 5. Baseline

- Median of the same calendar month over earlier years in which that month is complete.
  A year never enters its own baseline; Terra-only years and partial months are
  excluded; an even count averages the two middle values (**verified**, independent recomputation).
- At least 5 years are required, else no median is shown.
- With an all-zero history the median is 0: compare by difference or percentile rank,
  never by ratio.
- How the app states it (gate V8 C2): below the median, a percentage ("97% below the
  median"); a ratio only from 2x up. The rank is taken against the median's own pool and
  names it ("Lowest of 24 earlier Octobers, 2002-2025"). The verdict card uses the cell's
  baseline (years before the cell's year); the grid Median row is the typical year (every
  complete year, so it equals the card for the latest month and differs for older cells).
  Both state their years. With every median 0 there is no peak month ("No recurring fire
  season"); the busiest year ranks complete years only and lists every tie.

## 5b. Anomalies (M2-K1, gate V2 fixes A2-A6 applied, re-check passed 2026-11-15)

- **Rank (displayed)**: the percentile rank of a month against the same calendar month in
  earlier years only, with the baseline's exclusions (partial months for the supplying
  sensor, Terra-only months, null): rank = (below + equal / 2) / n, so ties split evenly
  and 0.5 (50%) is typical. No rank when n < 9 earlier years. The rank is relative to this
  archive and its years, not a standard climatology.
- **Flag rule (A2)**: p = (count of earlier values >= v, plus 1) / (n + 1); a month is a
  candidate when p <= 0.1 and n >= 9. Ties count against, so the false-flag rate is at
  most 10% for every n. At n = 9 only a strict record passes; at 9-10 years a flag means a
  record or near-record.
- **Single-sensor confirmation (A3)**: a candidate is flagged only when the same p rule
  also holds on the raw MODIS series alone (2002-08 on, months partial for MODIS excluded)
  or on the raw VIIRS series alone (months partial for S-NPP excluded, n >= 9). Otherwise
  the month is labeled `cross-era`: rank kept, flag false. Without the raw series
  (`opts.sensors`) nothing can be confirmed, so every candidate is labeled `unconfirmed`.
- **VIIRS-era record**: a month that is not flagged but passes the same p rule on the VIIRS
  series alone (n >= 9; S-NPP partial months excluded, except outage months filled from
  NOAA-20 x K, `viirs-outage-filled`, which count with their filled value) carries the non-flag label
  `viirs-era-record` ("Record since 2012"): a record or near-record of the VIIRS era, not
  against 2002-2011, which are scaled MODIS estimates.
- **Sparse baseline (A5)**: a flag whose earlier pool has median 0 carries the label
  `sparse-baseline` (one fire-cell-day after nine zero years flags).
- All-zero history: 0 gives rank 0.5 (not flagged); any value above 0 gives rank 1.
- **Year rank (A4)**: complete years ranked on two totals, as observed and with each
  partial month multiplied by days in month / days observed (`manifest.acquisition_days`;
  the supplying sensor's satellites, the minimum over them, a satellite month missing
  inside its span counts 0 days). A year is ranked when both totals give the same rank
  (1 = most; ties share the better rank), else it shows `rankRange` [best, worst] with its
  reason. A year is excluded only for a null month, a Terra-only month, or a partial month
  with no acquisition days.
- `confirmedBy: ('modis'|'viirs'|null)[]` names the single sensor that confirmed each flag
  (MODIS checked first). The same filled months count in the VIIRS pool of the A3 check.
- Labels travel in `labels: string[][]` parallel to `values` on the anomaly Series;
  `values` and `flags` keep the contract of the web layer. Caveats: `anomaly-*` items and
  the labels `cross-era`, `unconfirmed`, `viirs-era-record`, `sparse-baseline` in `core/caveats.js`.
- Implementation: `core/anomaly.js` (`anomaly`, `yearRank`, `flagRule`); KPIs in
  `kpis().anomaly` (`flagged`, `crossEra`, `yearRank` with `rankRange`, `reason`).

## 6. Caveats (shown on screen)

Gate V12 D: the caveat line shows items 1 and 4 always, then at most two caveats triggered by the area's shown months, ranked by how much they can change the number shown (static or persistent sources, MODIS × R estimates, provisional months and outage fill, a sparse baseline; `selectCaveats` in `core/caveats.js`), each as a short line and one sentence. Their detail and everything else is listed in the About drawer. The ranking is an assumption; the gate's tentative cut (an effect over 10% of the number shown) is not applied as a threshold.

1. Counts are fire-cell-days, not fires or burned area.
2. Values before VIIRS are estimates scaled to VIIRS-equivalent (MODIS x R). R is
   fit on 2012-2021, when fires were fewer than in 2002-2007; applying it to those
   larger fire years is an extrapolation that likely overestimates them (in the overlap
   R falls as burning rises, from 2.75 in 2013 to 2.01 in 2024 (Brazil)).
   The app says so for an area only where its own months show it (`bigMonthsBelow` in
   `core/harmonize.js`, gate V14): of the 12 fitted months with the largest MODIS x S-NPP
   product, more than half have S-NPP below R x MODIS. It never says so with a borrowed R or
   with per-month ratios, whose all-months line is not the factor applied. The 12 months, the
   majority and the per-month exclusion are assumptions of this project, not a published rule.
3. No confidence filter is applied.
4. Clouds, smoke and overpass timing hide fires; zero means none detected, not none
   burning.
5. The latest archived month may lag the calendar month.
6. Areas without a reliable ratio of their own use a regional one (low confidence).
7. Near-real-time data cannot be filtered by type (no `type` field in NRT files). The live view
   states the bias: about 0.4-1.5% extra in Aug-Nov, up to 3-10% in Feb-May (gate V3), unless the
   archive's type-0 share is supplied, in which case live values are scaled by it. The live
   comparison is approximate; see section 6b. The 2026 archive gap fill (`tools/fetch-area.mjs`,
   docs/data.md "Area API gap fill") uses NRT where no SP exists yet (MODIS 2026-09 and 10, VIIRS
   2026-08 to 10). **Assumption (team choice, gate V7)**: those NRT rows default to `type = 0`, which is
   not a FIRMS value; the static-source mask still applies, and about 1% non-fire heat sources may
   remain. Those months are provisional and will be replaced by final data; `products.json` records
   the product per sensor and month.
8. Method not yet validated (preliminary) until gate V1.
9. With a domain (the Brazil build), data cover only that outline (Natural Earth 10m, v5.1.2).
   Areas outside read as no data; border cells hold only detections inside the outline, so they
   undercount. A global build has no domain and does not show this caveat.
10. A global build (no domain) shows `global-extent` (gates G1 and G2, accepted with caveats): flares are
   removed by the static-source mask but some may remain; the ratio is fit per area; checked in eight regions outside Brazil (gate V12), single-year errors had medians of 1-6%, up to 16%; cells shrink toward the poles, days are UTC. Checked on the first masked publish
   (`202611152226`): the 2025 S-NPP fire-cell-days of the 10 degree tile holding Hassi Messaoud fell 55%,
   Rumaila's 40%, the Niger Delta's 1.8%, Angola's 0.1%, the Brazilian arc of deforestation's 1.0%.

### 6a. Static sources that start after the mask window (gate V10, rule P)

The static-source mask is seeded on 2000-2025 and frozen (gate V9 C1), so sources that started in 2024 or later, such as new gas flares, mines or long-smoldering peat fires, pass it, and NRT rows carry no `type`. They stay in the calendar and exports and are left out of anomalies and records (see below). Instead the build flags 0.1 deg cells that showed heat on a large share of days all year (`persistent.json`, `core/persistent.js`, `docs/data.md`): monthly share = fire-cell-days / acquisition days, minimum over S-NPP and NOAA-20, a sensor counting only in months with at least 20 acquisition days; a month counts at 0.25 or more; flagged at 10 of the last 12 months, covering all four seasons. Day-level data is not kept, so the share is monthly. The thresholds are this project's choice, tuned on production data (no published day-share threshold on a 0.1 deg grid; persistence as the separator follows Elvidge et al. 2016, doi:10.3390/en9010014), and are assumptions: 6 false-positive cell-years in 231,176 on the null set, all Zambian floodplain peat fires. The warning comes about 10 months after a source starts, misses cloudy regions, and flagged sites were matched to oil and gas fields by location only. The app line is separate from rule W and shows when the area holds a flagged cell; wording in `docs/gates/V10.md`.

**Exclusion from anomalies and records (gate V12 claim C).** Cells flagged by rule P are most likely not vegetation fires, so the anomaly layer, the year rank, the "Lowest/Highest {month} since {year}" headlines and the KPI anomaly block leave out the 3x3 block of 0.1 deg cells around each flagged cell (the 8 neighbors hold another 48% of the counts), in the baseline pool and in the month ranked alike (`persistentExclusion`, `seriesForAoi` option `exclude`, `buildResult` in `web/src/view-data.js`; same logic as the G2 mask; precedent Giglio 2006 s2.1.7). The calendar, its medians and totals, the CSV and the hotspot export keep every cell, so their totals differ from the anomaly totals. The set is sticky: the build unions the newly flagged cells with the previously published `persistent.json` (the live site's, or `--persistent-prev`), so a cell once flagged stays excluded and past anomalies do not change from build to build; each cell records `since`, the last month of the window of the build that first flagged it. The summary shown to the user is `exclusionSummary`: cells excluded in the area and the fire-cell-days they held in the shown window (`{cells, fireCellDays, all}`, plus `applied` in the built result), in the harmonized units of the calendar. An area whose every cell is excluded has no anomaly or record (null, never a rank among zeros or "0 fires"). An area read at 1 deg (more than 20,000 fine cells, where flares in a large state or region sit) cannot drop 0.1 deg cells from the tiles, so the build writes `excluded.json` (`pipeline/excluded.js`, `docs/data.md`): per 1 deg cell, what the block cells added to the 1 deg tiles, per sensor and month, and the world totals. A 1 deg read subtracts it in the baseline and the month alike; the global fallback level subtracts the world totals; the app fetches the file only for such an area, so for an area read at 0.1 deg the wider fallback levels (10 deg tiles, ring, world, which only supply R when the area is sparse) keep the cells. Limits: without the file (it failed to load, or a build before it) a 1 deg area is not excluded, and the caveat says so (`exclusion.applied` false, the block cells still counted, no fire-cell-days) instead of silently showing unexcluded ranks; at 1 deg the cell count is the block cells listed in the 1 deg cells whose centers are in the area, and an area is never all-excluded (it would need more than 20,000 block cells); a 1 deg cell is in or out of the area by its own center, as for every 1 deg read, so the subtraction is exact for areas aligned to whole degrees and approximate at the edges otherwise. Rule-P false positives are real drought-year peat fires (Kafue Flats 2024, Barotse/Okavango 2019): their anomaly disappears in a small area drawn on them.

### 6c. Hotspot export: provenance (rows, not counts)

The `hotspots/` files (docs/data.md) are the FIRMS detections themselves for the last complete month, not a Prime Radiant measurement: coordinates, time, satellite, confidence and FRP are the product's own values, rounded to 4 decimals (latitude, longitude) and 1 decimal (FRP). Nothing is harmonized, deduplicated across sensors, converted or masked. The `product` column says whether a row comes from the standard-processing archive (`SP`) or from near-real-time (`NRT`, provisional: it can be reprocessed later and carries no `type`). Rows of `type` 1 to 3 and rows the static-source mask would drop are present and can be told apart by `type`; the counts in the tiles follow the rules of sections 1 to 2, so a count cannot be rebuilt from the rows without those rules. Confidence is not comparable between MODIS (percent) and VIIRS (class).


### 6d. Sentences on the fire pages (gate V13)

The static pages per country and per state or province (`pipeline/pages.js`, built, not yet published) show the app's numbers (gate V13: 0 mismatches in 67 regions and 10 countries, [gates/V13.md](gates/V13.md)). A sentence needs a condition; each cut below is our assumption.

- "Usually peak around {Month}" (`peakStable`): a peak month of the record is within one month of a peak month over 2012 on (December and January are neighbors), and in more than half of the complete years from 2012 the top month is a record peak month or a neighbor. Otherwise: no single month stands out from year to year.
- Every monthly median 0 is stated as that. "Satellites detect no fire in most years" is never said.
- Busiest year (`busiestYearShown`): the busiest complete year from 2012 on the harmonized series, only with at least 30 fire-cell-days, a lead over the second year of at least 5% of the top year's total, and a static-source share under 20%. No rank before 2012.
- Latest month (`latestComparable`): value, median and provisional status always; a percentage, ratio, "above" or "below" only when the median is at least 30 and the difference at least 25%. No rank sentence.
- A country is the union of its regions, with one R for the page, so states do not add up to it. It includes the polygons without an ISO 3166-2 id; cells in no polygon (coasts, borders) are left out.

## 6b. Live comparison (M3-K3, gate V3 accepted with caveats on 2026-11-15; month in progress worldwide, gate V12 B accepted with caveats on 2026-12-09)

- **Series**: NOAA-20 x K for the whole live period (S-NPP units; S-NPP NRT ended 2026-11-02, MODIS is
  never used without x R). `liveSeriesFromTiles` builds it from the live tiles for an AOI and
  declares `units: 'snpp-equivalent'`; `liveComparison` refuses any other unit. Days outside NOAA-20
  coverage, listed in `partial_days`, and the fetch day are null, never 0.
- **Month to date**: from the 1st to the last day with data, the sum of the complete (non-null) days.
  A partial or missing day is skipped, never counted as 0, and later complete days still count;
  `daysCounted` and `daysMissing` are returned, and when more than a third of the days so far are
  missing the result is low confidence. Season: monthly sums of complete days, the same rule for past
  months (a month with partial days gets its increment band, not null), the current month provisional.
  The last complete day is the last complete day in the area. Series id `live`, `comparable: false`,
  never added to harmonized totals.
- **Past whole months (season)**: median and quartiles (type 7) of the same calendar month in earlier years of the VIIRS era
  (2012-02 on, baseline exclusions; at least 5 years, else null) multiplied by the sum of the increments
  (row[d] - row[d-1], row[0] = 0) of exactly the days counted, from the area's cumulative share row for that month
  (below; an even split over the month's days when no tile of the area has a table). A whole month with no
  missing day has share 1.
- **Month in progress (gate V12 B)**: the area's cumulative share by day is the mean of the tables of the 10 deg
  tiles it touches (archive `manifest.tiles` in its bbox), weighted by each tile's `exp`. Tiles are taken whole: the
  app does not know the area's share of a tile (the earlier Brazil method used one national table, no tile weights).
  Expected so far = the area's median of the same calendar month in earlier VIIRS-era years (the season's pool)
  x the sum of the share increments of the days counted. For whole tiles that median is close to Σ exp (ratio:
  median 1.006, 0.977 to 1.067 from p10 to p90). The band is expected x (1 ∓ k e_area), floored at 0, with
  k = 2.5 when the latest error day used is 10 and 2 at days 15 and 20, e_area = √(e² + 10 / area median) and e the
  exp-weighted mean of the tiles' `e` at the latest error day not after the day (none before day 10). The second
  term widens the band for areas smaller than a tile, which count fewer fires. Refit worldwide on 2026-12-09 (S-NPP, every
  country, 2012-2025, 214 tiles, 409,818 leave-one-year-out tests): the constant 10 stays, and the band covers 87% of the
  tested year-months overall; by box size (1° / 2° / 5° / tile / several tiles) 88 / 84 / 85 / 91 / 88%; by region 84-91% in most, Kazakhstan 96%, India weakest at 80% (76% for 1° boxes). Not checked in that test: the static-source mask, NOAA-20 x K, the
  overlapping nested boxes (the tests are not independent), and the S-NPP median stands in for the app's harmonized
  area median. The earlier Brazil-only fit (83-88%) is superseded. The gate still uses the tile e (at most 0.20). The band
  reflects only the timing within the month, not year-to-year variation in the monthly total. `liveTiming` (`core/tile-share.js`) shows the expectation only when
  every condition holds, on the day of the last complete day:
  - every tile has a table for this month (n >= 5);
  - every tile is below 50 N (tile row y <= 13);
  - not an onset month: the previous month's exp, summed over the tiles, is over a third of this month's;
  - this month's summed exp is at least 300 fire-cell-days, and so is the area's own median;
  - the day of month is at least 10;
  - e at the latest error day not after today is at most 0.20.
  Otherwise the running total is shown alone (or as a note under the past whole months), and the caveat line says
  why: "Too early in the month", "Fire season starting", "Boreal region", "Too few fires expected here" (no table,
  under 300, or no error measured; an area touching any tile without a table for the month gets this too, which is
  conservative), "Timing too irregular here" (e over 0.20), or "Usual timing unavailable" (the
  file did not load: shown as a caution with a Try again button; the other reasons are a neutral note). With `few` the subtitle adds "This area has under 300 fire-cell-days in a usual month.", or, once the running total has reached 300, "This area usually has under 300 fire-cell-days in {Month}; this month is already above that, so it cannot be projected."; the cutoff is named nowhere else. With the expectation the caveat reads "Expected so far is approximate. Projection assumes
  the usual timing within the month; an early or late start, one large fire or few detections can move the final
  total well away from it." Before gate V12 B the month to date used one national Brazil table and only areas mostly inside Brazil got it.
- **Low confidence**: K not usable (method 4.2), more than a third of the days so far missing, fewer than 7 days so far in the month (about 8% error at p90 with one of 7 days missing), or no expectation because the area usually has under 300 fire-cell-days in the month (timing reason `few`). The earlier cell-count cutoff (2,000 in-domain cells) is retired.
- **Type filter**: the live job needs the static-source mask (gate G2) published next to the archive tiles and
  drops NRT records in masked cells instead (manifest `static_mask`); no type scaling is applied. When the
  published data version has no mask, the job keeps the live data as it was, and the app does not show a live
  build whose manifest lacks `static_mask`.
  Measured on 2024 VIIRS archive cell-days outside the mask, all types over type 0 only: Algeria 1.0035,
  Iraq 1.0009, Nigeria 1.0003, Angola 1.0000, India 1.0007, Brazil 1.0015 (gate V5).
- **Live starting mid-month**: days of the current month before the first live day are not observed
  (`daysNotObserved`), skipped like a missing day, and the band uses only the days counted. Under 7
  counted days (`LIVE_MIN_COUNTED_DAYS`) the month is null with a reason; otherwise it is low confidence.
- **Extent**: with the mask, the whole world (gate V5), with the month in progress subject to the rule above. The
  running total (NOAA-20 x K, S-NPP units) does not use the shares, so without an expectation it is still shown,
  without a band and without a percent, with the note "NOAA-20 near-real-time, scaled to S-NPP, approximate. Running
  total since {first day counted} only ({days} not observed). Not a monthly total, no comparison to past years.
  Static heat sources are masked from the archive; newer flares or eruptions can leak in." (gate V5 addendum,
  2026-11-16). Once a whole live month exists it is compared against past years and the running total becomes a
  note. Partial days are found on
  global record counts, before any clip.
- **Wording**: approximate; NOAA-20 scaled to S-NPP; near-real-time; unfiltered by type; last complete
  day; S-NPP NRT ended 2026-11-02; FIRMS documentation says an Earthdata Login is required; the
  archive follows after a 2-3 month lag (FIRMS FAQ). Caveat items `live-*` in `core/caveats.js`.
- **Per-tile shares (gate V12 claim B)**: the Brazil table does not hold elsewhere (fire seasons ramp by regime), so
  the build writes `daily-share.json` (`pipeline/tile-share.js`, format in `docs/data.md`): per 10 deg tile and
  calendar month, the mean cumulative share by day over at least 5 complete S-NPP years, the expected monthly
  fire-cell-days (median over complete years, empty ones as 0) and the leave-one-year-out error: for each usable
  year j, the month-end projection is cum_j(d) / s_-j(d), with s_-j the mean share of the other years, and the error
  is projection / total_j - 1; the table keeps the median |error| at day 10, 15 and 20. The app fetches it next to
  the tiles (`web/src/data-source.js` `dailyShare`). Worldwide measurement (2,807 tile-months with exp >= 300): median
  e 0.218 / 0.155 / 0.106 at days 10 / 15 / 20, 90th percentiles 0.44 / 0.32 / 0.22; with the filters (below 50 N,
  no onset month) the day-15 median is 0.146. The rule covers 16 / 24 / 30% of tile-months and 68 / 77 / 82% of
  expected fire-cell-days at days 10 / 15 / 20. Check on the Brazil S-NPP files (17 tiles, 41 KB): pooled over
  tile-months, the day-15 median |error| is 10.8% for tile-months expecting 3000+ fire-cell-days, 19.6% for 300-3000,
  27.7% for 30-300 and 55% under 30 (V12, from an independent computation: 11%, 20%, 28%, 46%).
- Implementation: `core/live.js`, `core/tile-share.js`, `web/src/live-data.js`.

## 7. Fire outlook (experimental)

M4-K2, gate V4 passed with caveats after fixes O1-O5 (`docs/gates/V4.md`). The web app's Outlook tab shows the current outlook (gate V7) and the December 2025 hindcast (gate V5), copy in `web/src/outlook-copy.js` (the medians' years come from the manifests' `median_years` and the near-real-time lines from the outlook manifest's `nrt_months`; the report has no reference score for a single month, so the app gives none next to a month's Brier score; the season notes come from each tile's own daily-share.json, below). The outlook covers wherever the published outlook has tiles, with no Brazil clip in the app. Wherever the card or the chance map shows a chance (the map in its legend) the app adds the physical-plausibility condition from gate V9 C3: "Predicts season timing, not extreme years; lightning and weather are not modeled." A square whose tile passed adds "This 10° area beat persistence in 2022-2025." (years from `report.json` `test`); the app never shows a tile's BSS or calls it accuracy, because choosing tiles on 2022-2025 inflates their score (math re-check of V9 C3). The map draws a small dot for squares with no chance; its key reads "no outlook here: little activity, too little data to test the model, or the model did not pass its test" once the skill gate hides a tile, else "no outlook here" ("hindcast" in a hindcast month). The tab appears only when data/outlook loads, and data/outlook is not published yet, so production has no Outlook tab. Code: `core/outlook.js` (features, logistic regression, scores, bootstrap), `core/outlook-gbt.js` (boosted trees), `pipeline/outlook.js` (CLI; `--model-out <file>` writes the fitted model and its metrics, field `model` says which; nothing in the app reads that file, so none is committed).

- **What it predicts**: per 1 deg cell, the probability that the target month's fire-cell-days are above the cell's baseline median (section 5) for that calendar month. Not ignitions, not fire danger. It uses no rainfall, weather or drought data, so the default model cannot see rain onset, ENSO or policy changes and misses turning points. For fire danger see INPE Risco de Fogo or GWIS.
- **Required UI wording (V4)**: "Experimental. Chance that next month's hotspot activity in this 1 deg cell is above its usual (median) level, learned only from past satellite hotspot counts. No rainfall, weather or drought data. Not a fire-danger rating or a count of fires. For fire danger, see GWIS." (the app adds INPE Risco de Fogo only for an area known to be in Brazil: a region of Brazil, a Brazil build, or a drawn box whose center lies in a Brazilian region, by the overview regions' boxes and, where boxes of two countries overlap, their 0.1° masks). Add to it, per square, the season shift note below and the low-count note, and "Issued <issued_at date>, based on data to <based_on_data_to>." In `hindcast` mode name the target month ("the chance that <target_month>'s ...") instead of "next month's". Never "fire risk" or "fire forecast".
- **Where it is weaker**: persistence is strong in the dry season and weak at the transitions (damped persistence by target month: Jul 0.35, Aug 0.38, Sep 0.39, Nov 0.25, Feb 0.13, Mar 0.17; gate V4 recomputation), so the model is less reliable where the season starts or ends.
- **Season shift note (per 10° tile, `seasonShift` in `core/tile-share.js`)**: read from the published `daily-share.json` `exp` (the tile's expected fire-cell-days per calendar month, S-NPP 2012-2025), for the tile that holds the square, so no area combining is needed. A month is an onset when its exp is at least twice the previous month's and a retreat when it is at most half; a month where both values are under 10% of the tile's peak exp is ignored. The note reads "The fire season usually starts in {Month} here" or "usually ends in {Month} here" (the month named is the target month, where activity at least doubles or halves), followed by ", so last month says less about this one." This is an empirical definition, not a published one. Giglio et al. 2006 (doi:10.1029/2005JG000142) define the season as the months at or above 10% of the annual mean; on VIIRS that test flagged only 4% of month pairs and missed Punjab's May and October, which that paper itself confirms, so it was not used. Pooled lag-1 correlation of the monthly series is .32 [.29, .35] in flagged months against .37 [.35, .39] in the others. Accepted with caveats. A month without a table (fewer than 5 years with fires) counts as exp 0, as in the validation run, so a season that starts after months without fire still gets its onset; a tile without any table shows no note. It applies to hindcast months too.
- **Low-count note**: a square whose median for the target month is 10 fire-cell-days or fewer gets "Low counts: ...". Both notes share one neutral note under the chance (info icon, muted text); the tinted caution box is kept for failures. The cutoff of 10 is an assumption, not a measured threshold.
- **Series**: VIIRS era only, no MODIS x R. S-NPP as observed; NOAA-20 x K where S-NPP is partial or ended (K = 0.984, one scalar); months partial for the supplying sensor are null. Medians come from `baseline()` (5-year minimum), so the first usable target is 2018-02: **3 training years** (2018-02 to 2020-12).
- **Latest months (O3)**: after the archive ends, `--live` adds monthly values from the live tiles: NOAA-20 detections of the counted days, summed per 1 deg cell, x K, divided by the share of the cell's 10 deg tile month that the counted days normally hold (the `s` curve of the build's `daily-share.json`, used only where the tile-month passes the timing rule of section 6b, else an even share over the days), so a month with skipped partial days is scaled to a whole month. No type scaling is applied: live builds carry the static-source mask, and a live build without it is not used. A month with more than 3 days missing, or not ended before the fetch day, is not usable (a tighter cap than the app's one third, because the share is applied per tile). The target is the month after the latest complete month. If the newest usable month is older than that, the output is labeled `hindcast` and says which months it covers. Live months are never mixed into the training or test data (all before 2026).
- **Every output** (manifest, report, each tile) carries `target_month`, `last_observed_month`, `issued_at` (passed in by the CLI, no clock in pure code) and `based_on_data_to` (last day of `last_observed_month`); the manifest also carries `mode` (`forecast` or `hindcast`).
- **Features** (own data only, standardized): this month's anomaly `log1p(v) - log1p(median)`; mean anomaly of the last 3 months; sin and cos of the target month; `log1p` of the target month's median; the target calendar month's anomaly one year earlier. Missing any input drops the sample.
- **Model**: logistic regression, full-batch gradient descent, L2 = 1e-3, 400 iterations, lr 0.5, zero start: deterministic, no random seed needed. Trained on cells with median above 0.
- **Boosted trees (candidate, `--model gbt`)**: gradient-boosted decision trees for binary log loss (`core/outlook-gbt.js`): depth 3, learning rate 0.1, 32 quantile split candidates per feature, Newton leaves (lambda 1, at least 20 samples per leaf), no randomness. The number of rounds is chosen on the last training year (2020) after fitting on the earlier training years, then refit on all training data (38 rounds on the 2026-11 run). Seven features: the six above plus the **neighbour anomaly**, the mean `log1p` anomaly this month of the up to 8 surrounding 1 deg cells present in the data (0 when none; month t only, so no leakage). Same split, references and crossed bootstrap as the logistic model.
- **Default model (decided 2026-11-15)**: boosted trees. A more sophisticated model was requested, and a paired comparison on the same test samples (crossed tile and year bootstrap, 2000 draws; recomputation) shows GBT consistently better: Brier difference GBT minus logistic -0.0026 (95% CI -0.0062 to +0.0004) on median above 1, -0.0037 (-0.0080 to -0.0005) on all samples, -0.016 (-0.031 to -0.004) on median 1 or less; GBT better in all 4 test years and 11 of 16 tiles. The gain is about 1 BSS point and, on the headline set, its interval touches zero. Overlapping marginal intervals are not the right test for two models scored on the same samples, so the earlier `auto` rule is kept only as an option. `--model logistic|auto` selects the alternatives.
- **ENSO candidate (`--model gbt-enso`, not the default; tried 2026-11-15)**: the seven GBT features plus the NOAA CPC detrended Nino 3.4 anomaly at month t and at t-3 (`core/data/nino34.json`, `docs/data.md`) and the cell's center latitude, so trees could learn a regional ENSO sign. Timing: both Nino values are known when the forecast for t+1 is issued after month t ends; nothing after t is read, and no centered mean such as ONI is used. If month t is missing at forecast time the latest available month is used and the output says so (`nino34.fallback`, `month`; the 2026-11 run used 2026-10, no fallback). Tuning on the training period only (validation year 2020): depth {2, 3, 4} x learning rate {0.05, 0.1}, rounds by early stopping on 2020 log loss, lowest validation loss wins (depth 2, lr 0.1, 20 rounds; the grid is in `report.json`). Calibration: Platt scaling (`p = sigmoid(a z + b)` on the log-odds, Newton, deterministic) fit on the 2020 predictions of the model trained on 2018-2019, kept only if it lowers the validation Brier (0.2373 to 0.2272, a = 1.45, b = 0.50: kept), then the model is refit on all training data and the calibrator applied. **Result: worse than the current GBT, so it is not shipped.** Paired Brier difference new minus current GBT (crossed tile x year bootstrap, 2000 draws, same test samples): +0.0095 (95% CI -0.0006 to +0.0213) on all samples, +0.0084 (-0.0042 to +0.0199) on median above 1, +0.0079 and +0.0091 tile-blocked, +0.0216 (+0.0095 to +0.0358) on median 1 or less. Against the logistic model: +0.0058 (-0.0061 to +0.0180) on all samples. Rule: the new model becomes default only if the all-samples difference is negative with its 95% upper bound below 0 and it is not worse on median above 1 and tile-blocked; none holds, so the current GBT stays. Skill of the ENSO candidate, BSS vs calibrated persistence (95% CI), median above 1: 0.023 (-0.028 to 0.076) time split, 0.026 tile-blocked; all samples 0.015 (-0.034 to 0.067); AUC 0.724. A one-off diagnostic on the headline set (Brier 0.2122 for the current GBT) adding only the two Nino features gave 0.2147 and only latitude 0.2150; depth 2 with Platt 0.2206, the same without Platt 0.2182: each piece hurts. **Caveat**: ENSO is one global index and its teleconnection to fire differs by region and season (not tested here by region or season); with only 3 training years the trees have few distinct ENSO states to learn from and can use Nino and latitude to tell years apart, which would not transfer to the test years (a reading of the result, not separately verified). More years of training data, or region and season interactions with data to support them, are the way to retry.
- **No-skill cells (O2)**: cells whose target median is 0 or at most 1 are still given a probability but carry `no_skill = 1` in the tiles; they are not ranked and not counted in the skill below (measured skill there is about zero). On the 2026-11 run 17% of cells are no-skill; in the 2022-2025 test window 26% of cell-months are.
- **Skill per tile (gate V9 rule S, `tileSkill` in `pipeline/outlook.js`)**: the pooled score hides regions where the model does not beat persistence, so each 10 deg tile is scored alone on the headline test samples (median above 1, 2022-2025, the shipped model trained once on all tiles). Reference: persistence refit on the tile's own training samples (P(above next) given above now and given not above now); with fewer than 30 training samples in either state the tile is not scored. Also not scored: fewer than 30 distinct 1 deg cells with test samples, or a test year missing. A scored tile shows the outlook only when the lower 95% bound of its BSS vs its persistence is above 0 and the BSS is above 0 in at least 3 of the 4 test years. The interval is a percentile bootstrap (1000 draws, seed 20261207) that resamples 1 deg cells and test years independently, a (cell, year) block weighing the product of its draw counts (`bootstrapCellBss`); it ignores correlation between neighboring cells, so it understates the width, which the year rule partly offsets. The 30-cell floor is an assumption (the usual floor for a percentile bootstrap). Cells in a tile that is not scored or does not pass get `no_skill = 1` (forecast and hindcast tiles), so the app shows its existing no-skill reading there; the outlook tiles keep every cell and `manifest.tiles` still lists them. `report.json` has `tile_skill` (rule, counts, `expected_chance_passes` = tiles scored x 0.025, and per tile: n, cells, BSS with interval, BSS by year, years positive, pass or the reason it was not scored); the manifest has the summary `tile_skill` without the per-tile list. With dozens of tiles tested, a few passes are expected by chance. The app tells three reasons apart per square, the hindcast month included. A no-skill square whose tile is not in the manifest's `tile_skill.shown` (or the report's) reads "In 2022-2025 the model did not reliably beat a simple rule based on last month in this 10° area." (years from `report.json` `test`) when the report's `tile_skill.tiles` has the tile as scored, "There is not enough fire data in this 10° area to test the model." when it is not scored or has no entry, and wording true of both when the report lists no tiles. "Reliably", because a tile can have a BSS above 0 and still not pass (43 of the 53 on data version 202612090341). One in a shown tile reads "Usually little or no fire here in December, so no outlook is shown." An outlook without `tile_skill` (built before the gate) has only the low-activity wording.
- **Validation** (no leakage): train on targets up to 2020-12, test on 2022-01..2025-12 (2021 is the gap). Spatial check: 5 folds of whole 10 deg tiles held out. References, both fit on training only: a constant base rate (0.451) and a calibrated persistence, P(above next | above now) = 0.578 and P(above next | not above now) = 0.346 (hard 0/1 persistence is not used). Skill = Brier skill score, BSS = 1 - BS / BS_ref; 95% intervals from a seeded **crossed bootstrap** (1000 draws): the 10 deg tiles and the test years are resampled independently with replacement, and a (tile, year) block enters with the product of its two draw counts. This is wider than resampling tile x year blocks, because neighbors and a bad year are shared. The shrunk climatology of the first version is dropped.
- **Result, Brazil** (Brier of the constant 0.2492 and of persistence 0.2258 on the first row):

| Samples (2022-2025 test) | n | BSS vs constant (95% CI) | BSS vs calibrated persistence (95% CI) | AUC |
|---|---|---|---|---|
| Median above 1 (headline), time split | 25,458 | 0.139 (0.107-0.172) | 0.049 (0.032-0.066) | 0.721 (persistence 0.659) |
| Median above 1, tile-blocked | 25,458 | 0.136 (0.105-0.169) | 0.046 (0.028-0.066) | 0.717 |
| All samples (median above 0), time split | 27,832 | 0.124 (0.094-0.156) | 0.040 (0.021-0.059) | 0.707 |
| All samples, tile-blocked | 27,832 | 0.120 (0.091-0.154) | 0.036 (0.011-0.056) | 0.703 |
| Median 1 or less alone, time split | 2,374 | -0.031 (-0.085-0.031) | -0.049 (-0.102--0.006) | 0.596 |

  Side by side with the boosted trees, same samples (BSS vs calibrated persistence, 95% CI; AUC):

| Samples (2022-2025 test) | Logistic (`--model logistic`) | Boosted trees (shipped) |
|---|---|---|
| Median above 1, time split | 0.049 (0.032-0.066); AUC 0.721 | 0.060 (0.045-0.077); AUC 0.724 |
| Median above 1, tile-blocked | 0.046 (0.028-0.066) | 0.061 (0.041-0.080) |
| All samples, time split | 0.040 (0.021-0.059); AUC 0.707 | 0.057 (0.042-0.071); AUC 0.716 |
| All samples, tile-blocked | 0.036 (0.011-0.056) | 0.057 (0.038-0.074) |
| Median 1 or less alone | -0.049 (-0.102--0.006) | 0.020 (-0.010-0.049) |

  The skill over a calibrated persistence is real but small. The first version's 0.37 was against 0/1 persistence and is withdrawn. The V4 gate's own check (recomputation, all samples, other bootstrap) reported 0.040 (0.027-0.054) vs persistence and 0.124 (0.104-0.146) vs constant. In cells with median 1 or less the model is worse than both references, which is why they are labeled `no-skill`.
- **Limits**: one region, one split, 3 training years, a base rate that is not stationary; cells are not independent (the bootstrap blocks by tile x year but not neighbors across tiles); the model is trained once and not refit as months arrive. The 2026-08 month could be checked against MODIS only (V4): one month, not a skill test. **Next step**: climate drivers (rainfall, temperature, humidity, fuel dryness).
- **Run**: `node pipeline/outlook.js --data data/brazil --live data/live --out data/outlook`. Add `--model gbt|logistic|auto` (default `gbt`). Output (manifest and report also carry `model`): `manifest.json`, `report.json`, `tiles/<id>.json` = `{target_month, last_observed_month, issued_at, based_on_data_to, cell[], p[], no_skill[], median[]}` (`median` is the cell's baseline median for the target month, the "usual" level), and `tiles.json` = `{"<id>": tile, ...}` with every tile in one file, named by the manifest's `bundle` (the app reads it; `tiles/` stays for installed copies of older app versions).
- **Hindcast with observed outcome**: `hindcast/manifest.json`, `hindcast/tiles.json` (the bundle) and `hindcast/tiles/<id>.json` = `{target_month, based_on_data_to, trained_to, cell[], p[], no_skill[], observed[], median[], value[]}` for the latest target month of the test window (2025-12 on the 2026-11 build), predicted by the shipped model trained to 2020-12, so out of sample. `observed` is 1 when the month's fire-cell-days (`value`) were above `median`, else 0; `no_skill` as above. Cells with a median of 0 have no outcome and are absent. The manifest gives counts, `share_above_median`, the cells with p at least 0.5 and how many of them were above (`p_ge_half_hit_share`), and the Brier score of that month over all cells and over the non-`no_skill` cells. Single-month counts only: no skill score, no interval. 2026-11 run (2025-12): 662 cells, 230 above median (34.7%); 202 cells with p >= 0.5, 110 of them above (54.5%); Brier 0.2192 (0.2188 on the 609 skill cells).

## 8. Open questions

| # | Question | Status |
|---|---|---|
| Q1 | Parent region for the fallback | Answered (assumption): 4.3 |
| Q2 | Usability of R | Answered (assumption): 4.2 |
| Q3 | NOAA-20 after S-NPP | Decided: NOAA-20 x K (4.4) |
| Q4 | MODIS confidence cutoff | Answered (supported): none |
| Q5 | Is the method published | Not as such; indirect precedent (4.1) |
| Q6 | Group R by biome instead of tiles | Open, physical check |
| Q7 | 25% CI half-width and 5-year minimums | Kept at V1; results near the line depend on the draws |
| Q8 | Static-source mask vs the 2018 typing step | Open, V1 |
| Q9 | VIIRS C2 v2 type-0 mislabeling | Verified (VIIRS 375 m guide 1.2, 6.1; fixed in v3); handled by the static-source mask, gate G2 |
