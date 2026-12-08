# Prime Radiant roadmap

Status: accepted by the team on 2026-11-14 (planning ritual). Open decisions in section 12 hold their default until the team changes them. No hour estimates: sizes are S (one focused session), M (two or three), L (several, worth slicing again before starting).

## 0. How to read this

- Two humans, two tracks, one contract. **Kaue owns data and science** (pipeline, `core/` science, data hosting, live ingestion). **Guilherme owns the web app** (shell, inputs, views, the Vercel function). The axis can be swapped wholesale (decision H1); nothing else depends on who is who.
- Task ID: `M{milestone}-{K|G}{n}`. K = Kaue, G = Guilherme. Every deliverable task has exactly one owner.
- "Done" for any task: code + tests in the same commit, `node --test` green, docs that describe it true, reviewed by the other human (or the dev master) before merge.
- ✅ means the task's deliverable is built, tested and on `main`; an "open:" or Status note says what is left. ❌ means it is not done: not built, cut, or its core deliverable is missing. Checked 2026-11-15 against the code, the tests (`node --test` green) and the git log.
- Size points used for balancing: S = 1, M = 2, L = 3.
- Gates are not tasks of one person; they are checkpoints a milestone cannot pass without. Each gate names who triggers it.

## 1. Stack and repository layout

- One language: JavaScript ES modules, Node.js standard library only, zero runtime dependencies. Tests: `node --test`. No bundler, no TypeScript.
- Pipeline fallback: if the one-year spike (M0-K4) shows Node too slow or too memory-hungry, the pipeline alone moves to Python + DuckDB after an advisory check. Science stays in `core/` (JS) either way, so the contract does not change.
- Science runs in `core/`, in the browser, per AOI (area of interest). The pipeline only bins and counts. A method change bumps `method.version` without rebuilding data.

```
prime-radiant/
  core/            pure functions, shared by web, pipeline tests and api      (owner K)
    schema.js        validators: manifest, tile, Series, CalendarCell
    grid.js          lon/lat -> cell id, cell center, tile id, edge rules
    tiles.js         columnar tile reader, coverage lookup
    aggregate.js     seriesForAoi(bbox, tiles, manifest) -> {modis, viirs}
    harmonize.js     R, fallback, per-month/annual, CI -> Series harmonized
    baseline.js      median of same month over earlier complete years
    anomaly.js       percentile rank (ties split), year rank, flags      (M2)
    calendar.js      toCalendar(series...) -> CalendarCell[]; KPI model
    csv.js           aggregate CSV with metadata header, injection guard
    caveats.js       caveat ids, texts, "preliminary" flags
    index.js         public surface (stubs in M0, real by M1)
  pipeline/        FIRMS archive CSV -> tiles + manifest                     (owner K)
    read.js, bin.js, dedupe.js, write-tiles.js, manifest.js, build.js, publish.js
    live.js          NRT CSV -> data/live tiles                               (M3)
  api/live.js      Vercel function, keyed FIRMS proxy                          (owner G, M3, cuttable)
  web/                                                                        (owner G, except sensor-chart.js)
    index.html, styles/tokens.css, styles/app.css
    src/state.js     QueryState <-> URL hash
    src/views.js     VIEWS config (enabled tabs)
    src/data-source.js  manifest + tile loading, cache, fixture swap
    src/components/  app-shell, query-bar, aoi-form, map-picker, date-range, calendar-grid,
                     legend, cell-detail, kpi-strip, data-table, caveat-strip, method-drawer,
                     states, export-menu, sensor-chart (K), anomaly-layer, anomaly-summary, live-view
  fixtures/        tiny manifest, 3 tiles, 50-row FIRMS CSV per sensor, NRT CSV, live response (owner K)
  test/            unit tests sit next to the module (*.test.js); test/integration, test/e2e
  docs/            method.md (K), ux.md (G), data.md (K), deploy.md (K), README links
  .github/workflows/ci.yml (G), live.yml (K, M3)
  vercel.json      headers, CSP (K in M0, G edits from M1)
```

Ignored from the first commit: `raw/` (archive downloads), `data/` (generated tiles), `.vercel/`, `.env*`, `node_modules/`, `test-results/`.

## 2. The contract (frozen at sync point S0, end of M0)

Owned by Kaue in `core/schema.js` + `fixtures/`, reviewed by Guilherme. A change after S0 is one commit touching schema, fixtures and the contract test together, reviewed by the other human.

| Item | Shape (summary) | Producer | Consumer |
|---|---|---|---|
| Manifest `data/manifest.json` | `{schema:1, dataVersion, generated_at, base_url, grid:{res:0.1, tile_deg:10, coarse_res:1}, month0:"2000-01", last_month, granularity:"month", coverage:{modis:[from,to], viirs:[from,to], noaa20:[from,to]} (a sensor with no records in the build: `null`, every value of it null), partial_months:{modis:[YYYY-MM], viirs:[], noaa20:[]}, acquisition_days?:{Terra|Aqua|SNPP|NOAA20:{YYYY-MM:days}} (docs/data.md), satellites:{era...}, tiles:[ids], domain?:{id:"ne10m-brazil", version, file:"domain.json", res:0.1}, citation, caveats:[ids]}` (`domain` is optional: absent means no clipping) | pipeline | data-source, core |
| Tile `data/tiles/{res}/x{tx}y{ty}.json` | columnar `{cell[], month[], modis[], viirs[], noaa20[]}` (Terra-only counts sit in `modis`); `cell = row*100+col` from integer lon*10/lat*10 within the tile; month = index from `month0`; sparse: absent = 0 inside coverage, outside coverage = null | pipeline | core/tiles |
| Domain `data/domain.json` | `{rows:{latIdx:[[c0,c1],...]}}`: 0.1 deg cells that intersect the polygon, as inclusive column runs per row (latIdx 0 = lat -90, column 0 = lon -180; sorted, non-touching). A 1 deg cell is in when any of its fine cells is. Rule: inside coverage and inside the domain, absent row = 0; outside the domain every value is null (a series for an AOI wholly outside is all null, flagged `outside-domain`; partly outside, sums cover the in-domain part and the series is flagged `partial-domain`). Records outside the polygon are dropped at build (`clipped_by_domain`); the polygon is `pipeline/domain/brazil.geojson` | pipeline | core/domain, core/aggregate |
| Series | `{id: modis|viirs|harmonized|baseline|anomaly|live, unit:"fire-cell-days", start:"YYYY-MM", values:(number|null)[], flags?, method:{id,version}, comparable:boolean}`; null = sensor not operating, 0 = none detected (hard rule) | core | web |
| CalendarCell | `{year, month, value, status: observed|harmonized|no-data|partial, estimated:boolean, flags?:string[], median?, rank?}` | core/calendar | calendar-grid, cell-detail, kpi-strip |
| QueryState | `{bbox:[w,s,e,n], shape: {kind:'circle',lon,lat,km}|{kind:'poly',ring}|null, name: string|null, from:"YYYY-MM", to:"YYYY-MM", view: calendar|sensors|anomalies|live, layer: counts|anomaly}` in URL hash `#aoi=bbox:w,s,e,n&name=..&from=..&to=..&view=..&layer=..` (`aoi` also `region:<id>`, `circle:lon,lat,km` or `poly:lon,lat;...`) | web/state | web |
| Core API | `seriesForAoi`, `harmonize`, `baseline`, `toCalendar`, `kpis`, `toCsv` (M1); `anomaly`, `flags`, `yearRank` (M2); live tiles share the tile shape with `day[]` instead of `month[]` (M3) | core | web |
| Live (M3) | `data/live/manifest.json` + tiles with `day[]`; `GET /api/live?bbox=&days=` -> Series `id:"live", comparable:false` | pipeline/live, api | live-view |

Contract test (`test/integration/contract.test.js`): fixtures validate against schema; from M1-K4 on, a sample of real tiles and the real manifest validate too.

## 3. Milestones and gates

| Milestone | Goal | Exit gates |
|---|---|---|
| M0 | Bootstrap, contract, spikes, archive request, hosting set up | S0 contract freeze; designer gate D0 (IA + phone wireframes); spike decisions recorded |
| M1 | A + B fully working on real archive data, tested, excellent UX, deployed | SF gate V1 (unit, binning, harmonization, median, caveats); designer gate D1 in running app; QA sign-off Q1; security pass; public URL; demo script |
| M2 | C anomalies | SF gate V2 (baseline, percentile rank, flag rule, n>=9); D2; Q2 |
| M3 | D live | SF gate V3 (live labeling, comparability, provisional wording); secret scan + `npm audit` equivalent; D3; Q3 |

Gate rules:
- **SF gates (V1-V3)**: run `second-foundation:validate` on the method note and the known-answer tests. Triggered by Kaue. Until a number's gate passes, the UI shows it labeled "preliminary" and it does not ship to the public URL as final. If V1 rejects harmonization, M1 ships with the raw-only toggle (MODIS-only and VIIRS-only, no harmonized line) and A uses MODIS-only units 2002-07 onward (mathematician's simpler route), so A+B stay complete.
- **Designer gates (D0-D3)**: `foundation:designer` reviews wireframes (D0) and the running app at desktop and ~400px phone width (D1-D3). Triggered by Guilherme.
- **QA gates (Q1-Q3)**: `foundation:qa` checks every acceptance criterion of the milestone and the pyramid shape. Triggered by whoever integrates (Guilherme for M1, M2; Kaue for M3).
- **Review**: every diff reviewed by the dev master before QA.

## 4. M0: bootstrap, contract, spikes

### Kaue

✅ **M0-K1 Request FIRMS archive data (day 1, first thing)** · S · depends: none
- Deliverable: requests submitted in the FIRMS Archive Download Tool (Earthdata login, delivered by email): (a) global, one full year (2023 default), MODIS C6.1 standard + VIIRS S-NPP standard, for the spike; (b) demo region (H3 default) full span, MODIS from 2000-11-01, VIIRS S-NPP 2012-01-20 to 2026-11-02; (c) global full span per sensor (requested now because of email lag; used only if the spike passes). NOAA-20 standard from 2018-04-01 requested for the demo region, and globally with (c), for the factor K (H11).
- Acceptance: request confirmations saved (ids only, no credentials) in `docs/data.md` with request date, product, version, region, span; download location `raw/` is gitignored.
- Tests: none (no code). Docs: `docs/data.md`.
- Files: `docs/data.md`, `.gitignore`.

✅ **M0-K2 Contract: schema, fixtures, contract test** · M · depends: M0-G1
- Deliverable: `core/schema.js` (validators for manifest, tile, Series, CalendarCell, returning a list of errors), `core/grid.js` (cell id, center, tile id, edge rule: a point on a cell edge belongs to the cell to its east/north; lon 180 maps to -180), `fixtures/manifest.json`, three tiles (one crossing the antimeridian neighbor, one with an empty month, one coarse), `fixtures/firms-modis-50.csv`, `fixtures/firms-viirs-50.csv` hand-built with known answers, `fixtures/README.md` listing the expected totals.
- Acceptance: every fixture validates; an invalid tile (mismatched column lengths, month out of range, negative count) fails with a named error; grid known answers pass (cell edge, +/-180, poles clamp).
- Tests: unit `core/schema.test.js`, `core/grid.test.js`; integration `test/integration/contract.test.js`.
- Files: `core/schema.js`, `core/grid.js`, `fixtures/*`, `test/integration/contract.test.js`.

✅ **M0-K3 Core API stubs** · S · depends: M0-K2
- Deliverable: `core/index.js` exporting the M1 API with real signatures. `seriesForAoi` already real on fixtures if cheap, else stub; `harmonize`, `baseline`, `toCalendar`, `kpis`, `toCsv` return fixture-shaped values tagged `method.id:"stub"`. JSDoc on every export is the interface doc.
- Acceptance: every stub output passes `core/schema.js`; Guilherme can render every M1 view from `core/index.js` + fixtures without waiting for real science.
- Tests: unit `core/index.test.js` (shape of each export).
- Files: `core/index.js`, `core/*.js` (stubs).

✅ **M0-K4 One-year size spike** · M · depends: M0-K1 (a) delivered, M0-K2
- Deliverable: throwaway-quality but tested streaming prototype (`pipeline/read.js` + `bin.js` minimal) run on the global year: tile count, total raw and brotli size at 0.1 and 1 deg, wall time, peak memory (`/usr/bin/time -l`), detections in vs fire-cell-days out. Recorded in `docs/data.md` with the decision: global vs demo region (H3), Node vs Python fallback, Vercel static vs external tile host (with M0-G3).
- Acceptance: numbers measured, not estimated; extrapolation to the full span stated as extrapolation; decision written.
- Tests: unit tests on the prototype parsers carry into M1-K1.
- Files: `pipeline/read.js`, `pipeline/bin.js`, `docs/data.md`.

✅ **M0-K5 Method note draft and early science questions** · S · depends: none
- Deliverable: `docs/method.md` v0: unit (fire-cell-days, type=0, 0.1 deg assumption), dedupe rules, era definitions, R definition, fallback rule, baseline rule, caveat list. Open questions sent to the Second Foundation now so answers arrive before M1-K6: parent region definition for the fallback (default: enclosing 10 x 10 deg tile, then continent box), threshold 129 MODIS fire-cell-days, physicist on NOAA-20 after S-NPP, MODIS confidence cutoff (default: no confidence filter, stated).
- Acceptance: every assumption labeled as assumption; each open question has an owner in the Second Foundation and a default.
- Tests: none. Files: `docs/method.md`.

✅ **M0-K6 Vercel project, domain and headers** · S · depends: M0-G1
- Deliverable: repository stays under Guilherme's personal GitHub (`Guillhermm/prime-radiant`, H6: Vercel Hobby cannot connect an org-owned repo), Kaue as collaborator; Guilherme creates the Vercel Hobby project on his account (the account owner) serving `web/` with a placeholder page; Kaue writes `vercel.json` with CSP (`default-src 'self'`, `connect-src` including the tile host and map tile host once chosen), HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'`; domain bought only after M1 deploys on `*.vercel.app` (H7).
- Acceptance: placeholder reachable on the preview URL; headers verified with `curl -I` and recorded in `docs/deploy.md`.
- Tests: `test/integration/headers.test.js` asserts `vercel.json` contains each required header.
- Files: `vercel.json`, `docs/deploy.md`.

### Guilherme

✅ **M0-G1 Repository bootstrap and CI** · S · depends: none
- Deliverable: `package.json` (`"type":"module"`, `test` = `node --test`, no dependencies), `.gitignore` (see section 1), repo `CLAUDE.md` pointing to the team contract and naming the layout, `README.md` skeleton (what it is, how to run, data citation placeholder), `.github/workflows/ci.yml` running `node --test` on push and PR, a trivial passing test.
- Acceptance: CI green on the first commit; `node --test` runs locally with zero installs.
- Tests: one smoke unit test.
- Files: `package.json`, `.gitignore`, `CLAUDE.md`, `README.md`, `.github/workflows/ci.yml`.

✅ **M0-G2 Web contract: QueryState, URL codec, VIEWS** · M · depends: M0-G1
- Deliverable: `web/src/state.js` (parse/serialize hash, validate bbox lat in [-90,90], lon in [-180,180], west<east, south<north, area cap H4, dates within manifest span; invalid input falls back to defaults with a reported reason), a tiny subscribe/notify store, `web/src/views.js` (`VIEWS` list; disabled views not rendered).
- Acceptance: round trip parse(serialize(s)) == s; every invalid case has a test; unknown keys ignored.
- Tests: unit `web/src/state.test.js`, `web/src/views.test.js`.
- Files: `web/src/state.js`, `web/src/views.js`.

✅ **M0-G3 Tile hosting spike** · S · depends: M0-K4 numbers (can start before with a guess)
- Deliverable: decision H5 between (a) tiles deployed with the site through `vercel deploy` from a local or CI build (tiles stay gitignored, so a git-triggered Vercel build cannot see them) and (b) Cloudflare R2 public bucket with CORS for the app origin, `manifest.base_url` pointing to it. Check Vercel Hobby upload and file-count limits and R2 free tier against the spike sizes; check whether the Vercel CLI honors `.gitignore` or only `.vercelignore` (unverified). Record in `docs/deploy.md`.
- Acceptance: one fixture tile fetched from the chosen host by a page on the preview URL with the CSP from M0-K6, no console errors.
- Tests: none beyond the manual check; the fetch path is tested in M1-G5.
- Files: `docs/deploy.md`.

✅ **M0-G4 Map spike** · S · depends: M0-G1
- Deliverable: decision H8 between vendored Leaflet 1.9.x + OpenStreetMap tiles (check the OSM tile usage policy and Leaflet advisories first) and a zero-dependency SVG world outline (Natural Earth 1:110m, public domain) with pan/zoom and custom rectangle draw. Prototype the rectangle draw on the chosen base.
- Acceptance: decision recorded with the policy and advisory check results (scanned, not assumed); prototype draws a bbox and emits `[w,s,e,n]`.
- Tests: unit on the pixel-to-lonlat conversion if SVG; none if Leaflet.
- Files: `docs/ux.md`, `web/vendor/` (if Leaflet).

✅ **M0-G5 UX spec and designer gate D0** · S · depends: none
- Deliverable: `docs/ux.md`: IA (tabs Calendar | Sensors | Anomalies | Live, Query bar, caveat strip, Method drawer, Export), desktop and phone wireframes (ASCII or SVG), color tokens (viridis 7 log bins, zero = lowest bin labeled 0, no data = gray hatch, PuOr 11 diverging, Okabe-Ito series), states (empty, zero, loading, error, live unavailable), a11y checklist (WCAG 2.2 AA). Run `foundation:designer` review.
- Acceptance: D0 passed; C and D slots visible in wireframes; contrast of every token pair computed.
- Tests: none. Files: `docs/ux.md`, `web/styles/tokens.css`.

### M0 parallel tracks

| Kaue | Guilherme |
|---|---|
| M0-K1 archive request (day 1, first) | M0-G1 bootstrap + CI (day 1, first) |
| M0-K5 method note + science questions | M0-G5 UX spec, D0 |
| M0-K2 contract (needs K1) | M0-G2 QueryState + VIEWS |
| M0-K6 Vercel + headers (needs K1) | M0-G4 map spike |
| M0-K3 core stubs | M0-G3 tile hosting spike (finalized with G4 numbers) |
| M0-K4 size spike (when data arrives) | (free: start M1-G1 shell) |

Load: K 1+2+1+2+1+1 = 8, G 1+2+1+1+1 = 6, plus G starts M1 early.

Sync point **S0 (contract freeze)**: both review schema, fixtures, stubs, QueryState together; spike decisions H3, H5, H8 recorded. If M0-K4 is still waiting on email delivery, S0 freezes the contract anyway; the spike result only changes extent and hosting, not shapes.

## 5. M1: A + B on real data, deployed

### Kaue (data, science, B view)

✅ **M1-K1 Pipeline reader and filter** · M · depends: S0, M0-K4
- Deliverable: `pipeline/read.js` streams `.csv` and `.csv.gz` with `node:readline` + `zlib`, header-driven columns (MODIS and VIIRS headers differ), row validation (lat/lon range, date, time HHMM, satellite, type), keeps `type=0` only, emits `{sensor, satellite, lat, lon, utcDay}`; counts of rejected rows by reason.
- Acceptance: known answers: non-vegetation types excluded; 23:59 and 00:01 UTC fall on different days; Feb 29 parsed; malformed row rejected and counted, never thrown away silently.
- Tests: unit `pipeline/read.test.js` on fixture CSVs.
- Files: `pipeline/read.js`.

✅ **M1-K2 Binning and dedupe** · M · depends: M1-K1
- Deliverable: `pipeline/bin.js` + `dedupe.js`: cell via `core/grid.js`; one fire-cell-day per (sensor family, cell, UTC day): Terra and Aqua merged into `modis` from 2002-07 (Terra-only era kept separate per the method note, default: excluded from R, shown as MODIS Terra-only in B), S-NPP only into `viirs`, NOAA-20 into its own `noaa20` family for K (H11), NOAA-21 excluded; monthly aggregation; one year at a time in memory.
- Acceptance: Terra+Aqua same cell/day counted once; points on a cell edge go to the east/north cell; lon +180 equals -180; NOAA-20 rows reach `noaa20`, never `viirs`.
- Tests: unit `pipeline/bin.test.js`, `pipeline/dedupe.test.js`.
- Files: `pipeline/bin.js`, `pipeline/dedupe.js`.

✅ **M1-K3 Tile writer, coarse level, manifest** · M · depends: M1-K2
- Deliverable: `pipeline/write-tiles.js` (columnar, sorted by cell then month, sparse), 1 deg coarse level summed from 0.1 deg, `pipeline/manifest.js` with per-sensor coverage, `last_month`, partial-month marker, citation (FIRMS + LANCE acknowledgment text, DOIs per product), `pipeline/build.js` CLI (`node pipeline/build.js --in raw/ --out data/ --years 2002-2026`).
- Acceptance: build of the fixture CSVs produces tiles byte-identical to golden files; coarse sums equal fine sums per 1 deg cell; manifest passes schema.
- Tests: integration `test/integration/pipeline.test.js` (50-row CSV -> golden tiles).
- Files: `pipeline/write-tiles.js`, `pipeline/manifest.js`, `pipeline/build.js`, `fixtures/golden/*`.

✅ **M1-K4 Full build, publish, data sanity** · M · depends: M1-K3, M0-K1 (b or c) delivered, H5
- Deliverable: full run on the chosen extent; `pipeline/publish.js` uploads to the host chosen in H5 (credentials from env only, never logged); sanity report in `docs/data.md`: per-year detections in vs fire-cell-days out per sensor, rejected-row counts, sizes, a hand-checked cell compared against FIRMS map for one day.
- Acceptance: real manifest + sample tiles pass the contract test; Guilherme's app loads real tiles from `base_url`; numbers in the report reproducible from the command recorded.
- Tests: contract test extended to a real-tile sample (path from env, skipped with a message when absent so CI stays offline).
- Files: `pipeline/publish.js`, `docs/data.md`, `test/integration/contract.test.js`.
- Status: done. Brazil published 2026-11-15 (data version `20261115`); sanity report, per-year identity check and the hand-checked Pantanal cell (September 2020) in `docs/data.md`, "Data sanity (M1-K4)", from `tools/data-sanity.mjs`; the real-tile contract checks run with `PR_REAL_DATA` set and skip without it. Still open: a human eyeballing that cell on the FIRMS map (link in `docs/data.md`).

✅ **M1-K5 Tile reader and AOI aggregation** · M · depends: S0
- Deliverable: `core/tiles.js` (decode columnar tile into lookups), `core/aggregate.js` `seriesForAoi(bbox, tiles, manifest)`: cells whose centers fall inside bbox, coarse level when AOI exceeds a cell-count threshold (default: > 20,000 fine cells), antimeridian-safe, returns `modis` and `viirs` Series with null outside each sensor's coverage and 0 inside it; `tilesForBbox(bbox, manifest)` so the web loads only what is needed.
- Acceptance: fixture AOI totals equal the hand-computed totals in `fixtures/README.md`; months before S-NPP start are null for viirs, not 0; coarse and fine give the same totals for a whole-degree AOI.
- Tests: unit `core/tiles.test.js`, `core/aggregate.test.js`.
- Files: `core/tiles.js`, `core/aggregate.js`.

✅ **M1-K6 Harmonization** · L · depends: M1-K5, M0-K5 answers
- Deliverable: `core/harmonize.js`: R = sum(V)/sum(M) over overlap months with zero-MODIS months included; fallback to parent region when AOI MODIS sum < threshold (from Second Foundation, default 129); per-calendar-month R only where each month passes threshold, else annual R; CI by resampling whole years (seeded RNG so tests are deterministic); harmonized Series = VIIRS where VIIRS operates, MODIS x R elsewhere, `estimated:true` on scaled months; result carries R, CI, which level was used, n years.
- Acceptance: V=[0,6,3], M=[0,2,1] gives R=3; harmonized overlap total equals VIIRS total; MODIS sum 0 triggers fallback; per-month vs annual switch at the threshold; CI deterministic for a fixed seed.
- Tests: unit `core/harmonize.test.js` (all mathematician known answers).
- Files: `core/harmonize.js`.
- Slice before starting: (a) R + harmonized series, (b) fallback + per-month, (c) CI.

✅ **M1-K7 Baseline and current month vs median** · S · depends: M1-K5
- Deliverable: `core/baseline.js`: median of the same calendar month over earlier complete years, current year excluded, partial months excluded, years used returned with the value.
- Acceptance: a year never enters its own baseline; even-count median averages the two middles; no complete earlier years returns null with a reason.
- Tests: unit `core/baseline.test.js`.
- Files: `core/baseline.js`.

✅ **M1-K8 Calendar and KPI view-models** · S · depends: M1-K6, M1-K7
- Deliverable: `core/calendar.js` `toCalendar` (status observed | harmonized | no-data | partial, estimated flag, median per cell) and `kpis` (total in range, current month value, median, years used, R and level, sensor era).
- Acceptance: no-data and zero never collapse; partial month labeled; KPI numbers equal the series they come from.
- Tests: unit `core/calendar.test.js`.
- Files: `core/calendar.js`.

✅ **M1-K9 CSV export and caveat catalog** · S · depends: M1-K6
- Deliverable: `core/csv.js` `toCsv(kind, series, meta)`: kinds calendar (year, month, value, status), sensors (year, month, sensor, value with sensor column, raw + harmonized in one schema); `#` metadata header with unit, AOI, sensor set, method id/version, R, data version, citation; text cells starting with `= + - @`, tab or CR prefixed with a single quote (OWASP formula injection guard; numbers untouched); RFC 4180 quoting. `core/caveats.js`: ids, short and long text, `preliminary` flag driven by gate status.
- Acceptance: export of fixture AOI matches golden CSV; injection cases escaped; null exports as empty, 0 as 0.
- Tests: unit `core/csv.test.js`, `core/caveats.test.js`.
- Files: `core/csv.js`, `core/caveats.js`.

✅ **M1-K10 Sensors view (B)** · L · depends: M1-K6, M1-G1, M1-G10 (DataTable)
- Deliverable: `web/src/components/sensor-chart.js`: hand-built SVG, three series (MODIS #0072B2, VIIRS #E69F00, harmonized black thick), dash patterns + direct labels, era line at 2012-01-20 and at 2026-11-02, toggles per series, keyboard focus on points with readable value, R + level + CI shown with plain method note, sparse-overlap warning chip, `DataTable` alternative, export buttons wired to `core/csv` through Guilherme's export menu.
- Acceptance: each series toggles independently; screen reader reads month, sensor, value; low-confidence chip appears when fallback was used; renders at 400px without horizontal page scroll.
- Tests: unit on the scale/path builder (`sensor-chart.test.js`, pure functions); integration view-model on fixtures.
- Files: `web/src/components/sensor-chart.js`.

✅ **M1-K11 Science gate V1** · S · depends: M1-K6, M1-K7, M1-K9, M1-K4
- Deliverable: `docs/method.md` v1 + known-answer tests + real-data R for the demo AOIs submitted to `second-foundation:validate`; fixes applied; `caveats.js` `preliminary` flags cleared for what passed.
- Acceptance: written verdict per item (unit, binning, R, fallback, CI, median, caveat wording); anything not passed stays labeled or is cut per the gate rule.
- Files: `docs/method.md`, `core/caveats.js`.

### Guilherme (web app, deploy)

✅ **M1-G1 App shell, tabs, layout, themes** · M · depends: M0-G2, M0-G5
- Deliverable: `web/index.html`, `app-shell.js` (top bar: name, tabs from VIEWS, Method, Export), Query bar slot, caveat strip slot, main view slot; desktop and phone layouts (view select on phone); light + dark from tokens; `rem` everywhere; reduced motion respected. DOM built with `textContent`, no `innerHTML`.
- Acceptance: tab switch updates hash and back button works; disabled views absent; layout holds at 400px and 1440px.
- Tests: unit on any pure layout helpers; e2e smoke covers it (M1-G12).
- Files: `web/index.html`, `web/styles/app.css`, `web/src/components/app-shell.js`, `web/src/main.js`.

✅ **M1-G2 AOI form and presets** · M · depends: M1-G1
- Deliverable: `aoi-form.js`: lat/lon inputs (full keyboard path), inline validation messages from `state.js`, area cap message, presets (demo AOIs from H3), explicit Apply on phone.
- Acceptance: every invalid input shows a specific message bound with `aria-describedby`; Apply disabled while invalid; presets set hash.
- Tests: unit on input-to-bbox parsing; integration on fixtures.
- Files: `web/src/components/aoi-form.js`, `query-bar.js`.

✅ **M1-G3 Map picker** · M · depends: M0-G4, M1-G2
- Deliverable: `map-picker.js` on the base chosen in H8: draw/redraw one rectangle, sync both ways with the form, collapsible on desktop, full screen from the Area sheet on phone, attribution shown.
- Acceptance: drawn bbox equals form values to 0.1 deg; keyboard users can skip the map entirely; tile host in CSP.
- Tests: unit on projection math (SVG) or on the bbox snapping helper.
- Files: `web/src/components/map-picker.js`, `vercel.json` (CSP).

✅ **M1-G4 Date range picker** · S · depends: M1-G1
- Deliverable: `date-range.js`: from/to month inputs bounded to manifest span, presets All / last 10 years / this year.
- Acceptance: from > to rejected; presets clamp to coverage.
- Tests: unit.
- Files: `web/src/components/date-range.js`.

✅ **M1-G5 Data source** · M · depends: M0-K3, M0-G3
- Deliverable: `data-source.js`: load manifest, `tilesForBbox`, fetch with in-memory cache and concurrency limit, fixture mode (`?fixtures=1` or test flag), abort on new query, typed errors (network, schema-invalid, out-of-coverage); validates every tile with `core/schema.js` before use.
- Acceptance: invalid tile surfaces an error state, never a wrong number; switching AOI cancels stale requests; first result under 3 s on the demo AOI on a cold cache (measured, recorded).
- Tests: unit with injected `fetch`; integration against fixtures served from disk.
- Files: `web/src/data-source.js`.

✅ **M1-G6 Calendar grid and legend (A)** · L · depends: M1-G1, M0-K3 (stubs), M0-G5
- Deliverable: `calendar-grid.js`: year x month grid, `role="grid"` with roving tabindex, arrow/Home/End navigation, `aria-label` per cell (month, year, value, status, estimated), sticky year column, viridis 7 log bins, zero distinct label, no-data hatch, estimated corner mark, partial month mark; `legend.js` with bins and the unit; table view toggle.
- Acceptance: no-data never painted as zero; all keys work; 1.6rem cells on phone; contrast tokens from D0.
- Tests: unit on binning (`bins.test.js`) and cell label builder; integration on fixture calendar.
- Files: `web/src/components/calendar-grid.js`, `legend.js`, `web/src/bins.js`.
- Slice before starting: (a) static render + bins + legend, (b) keyboard + aria, (c) phone layout.

✅ **M1-G7 Cell detail** · M · depends: M1-G6
- Deliverable: `cell-detail.js`: side panel on desktop, bottom sheet on phone: value, status, source sensor, R applied if estimated, median and years used, caveats relevant to that cell.
- Acceptance: opens on Enter/tap, closes on Escape, focus returns to the cell; all content via `textContent`.
- Tests: unit on the detail view-model; e2e covers open/close.
- Files: `web/src/components/cell-detail.js`.

✅ **M1-G8 KPI strip** · S · depends: M1-G1, M0-K3
- Deliverable: `kpi-strip.js` from `core.kpis`: current month vs median (number and years used), total in range, sensor era; swipe cards on phone.
- Status: replaced in design 3 by `verdict-row.js` (latest month vs median, peak month, busiest year, total in range).
- Acceptance: median shown with n years; null shows "not enough history", not 0.
- Tests: unit on formatting.
- Files: `web/src/components/kpi-strip.js`.

✅ **M1-G9 Caveats, Method drawer, states** · M · depends: M1-G1, M1-K9 (catalog; stubs until then)
- Deliverable: `caveat-strip.js` (persistent, non-dismissible), `method-drawer.js` (focus-trapped, renders `docs/method.md` content via `core/caveats.js` texts and citation from manifest), `states.js` (empty with example AOI chips, zero detections, skeleton with `aria-busy`, inline error with retry).
- Acceptance: caveats visible without a click on every view; "preliminary" label shown while the gate flag is set; drawer traps and restores focus.
- Tests: unit on focus-trap helper; e2e covers drawer.
- Files: `web/src/components/caveat-strip.js`, `method-drawer.js`, `states.js`.

✅ **M1-G10 Data table and export menu** · S · depends: M1-G1, M0-K3
- Deliverable: `data-table.js` (generic accessible table used by the calendar table view and the sensors view), `export-menu.js` (calls `core.toCsv`, downloads via Blob with a filename named after the selected range).
- Acceptance: table headers scoped; export file equals `core.toCsv` output byte for byte.
- Tests: unit on filename and table model.
- Files: `web/src/components/data-table.js`, `export-menu.js`.

✅ **M1-G11 End-to-end smoke tests** · M · depends: M1-G6, M1-K10, decision H9
- Deliverable: two or three e2e tests on fixtures served locally: open default, enter AOI via form, see calendar, open a cell, switch to Sensors, export CSV and compare with golden; one phone-width run.
- Acceptance: run offline in CI; no live network.
- Tests: `test/e2e/*.test.js`.
- Files: `test/e2e/`, `.github/workflows/ci.yml`.

✅ **M1-G12 Deploy, security pass, demo script** · M · depends: M1-K4, M1-G11, gates V1 D1 Q1
- Deliverable: production deploy on the H5 path, headers rechecked with `curl -I`, `npm audit` (or "no dependencies: nothing to audit" stated with the lockfile shown), secret grep over repo and built site, CSP violations checked in the console, `docs/deploy.md` true, `README.md` true (what is built vs planned), 3-minute demo script in `docs/demo.md`.
- Acceptance: public URL serves A+B on real data; demo script walks one AOI end to end.
- Tests: headers integration test green against `vercel.json`.
- Files: `docs/deploy.md`, `docs/demo.md`, `README.md`.
- Status: done for Brazil: production at https://primeradiant.zenus.systems serves real data and `docs/demo.md` walks the Pantanal on it. Still open: the demo script predates the global publish (it still says a global publish is planned and points at the "outside Brazil" pill), so it needs a new pass with numbers read from production.

### M1 load balance

K: 2+2+2+2+2+3+1+1+1+3+1 = 20. G: 2+2+2+1+2+3+2+1+2+1+2+2 = 22. Balanced within one M.

### M1 parallel tracks

| Kaue | Guilherme |
|---|---|
| M1-K1 reader (if spike data arrived) or M1-K5 aggregation (if not) | M1-G1 shell (on stubs) |
| M1-K2 binning + dedupe | M1-G6 calendar grid (on stubs) |
| M1-K5 aggregation | M1-G2 AOI form, M1-G4 dates |
| M1-K3 tiles + manifest | M1-G5 data source (fixtures) |
| M1-K6 harmonization (a, b, c) | M1-G3 map picker |
| M1-K7 baseline, M1-K8 view-models | M1-G7 cell detail, M1-G8 KPI strip |
| M1-K4 full build + publish | M1-G9 caveats, drawer, states; M1-G10 table + export |
| M1-K9 CSV + caveat catalog | (S1: switch data source to real tiles) |
| M1-K10 sensors view | M1-G11 e2e |
| M1-K11 gate V1 | M1-G12 deploy, security, demo |

Sync points:
- **S1 real data**: M1-K4 publishes; Guilherme points `data-source` at `base_url`; both run the app on the demo AOIs. Contract test on real tiles green.
- **S2 real science**: stubs in `core/index.js` replaced by M1-K5..G9; Guilherme's views unchanged by construction (same shapes). Any visual surprise (bins vs real ranges) fixed by the owner of the view.
- **S3 M1 release**: V1 verdict in, D1 designer review on the running preview at 400px and desktop, Q1 QA sign-off, then M1-G12 deploys. Integration owner: Guilherme.

## 6. M2: C anomalies

### Kaue

✅ **M2-K1 Anomaly core** · M · depends: M1-K7, V1
- Deliverable: `core/anomaly.js`: percentile rank of a month against its baseline with ties split evenly, year rank by total, flag when rank >= 90th percentile (threshold from V2, default 0.9) and n >= 9 baseline years; Series `id:"anomaly"`; KPI additions: count, rank of year, current-month anomaly.
- Acceptance: mathematician known answers (MAD 0 sparse case handled, ties split, n < 9 never flagged, year excluded from own baseline).
- Tests: unit `core/anomaly.test.js`.
- Files: `core/anomaly.js`, `core/calendar.js`, `core/index.js`.
- Status: built with the V2 fixes A1-A6 (S-NPP outage months filled from NOAA-20 x K, single-sensor confirmation, scaled year ranks, sparse-baseline labels).

✅ **M2-K2 Flagged periods list and figures** · M · depends: M2-K1, M1-G10
- Deliverable: `flag-list.js` (flagged months grouped into consecutive periods, rule stated on screen, keyboard selectable, selects the cell in the grid via QueryState), rank-of-year cards reusing KPI strip patterns.
- Acceptance: selecting a period focuses the first cell; rule text matches `docs/method.md`.
- Tests: unit on period grouping; integration on fixture.
- Files: `web/src/components/anomaly-summary.js`.
- Status: built: `core/periods.js` periods in the range shown as keyboard buttons that open their first month, the `flagRuleText` rule on screen, and a year-rank card from core's `yearRank` ("5–6" when observed and scaled totals disagree).

✅ **M2-K3 Science gate V2** · S · depends: M2-K1
- Deliverable: baseline + anomaly section of `docs/method.md` validated; caveat for small n and sparse areas.
- Acceptance: written verdict; unvalidated items stay "preliminary".
- Files: `docs/method.md`, `core/caveats.js`.
- Status: passed with caveats on the re-check of 2026-11-15 (`docs/gates/V2.md`).

### Guilherme

✅ **M2-G1 Anomaly layer in the grid** · M · depends: M2-K1 (stub first), M1-G6
- Deliverable: `anomaly-layer.js`: layer toggle "Counts | vs median" (QueryState `layer`), PuOr 11 diverging centered on median, flag marker independent of color, legend for the diverging ramp, cell labels include percentile rank.
- Acceptance: colorblind-safe check; flag readable without color; no-data stays hatch.
- Tests: unit on diverging bin mapping and labels.
- Files: `web/src/components/anomaly-layer.js`, `legend.js`.

✅ **M2-G2 Anomalies tab, e2e, release** · S · depends: M2-G1, M2-K2, V2
- Deliverable: enable `anomalies` in VIEWS, e2e test for toggle + flag list, D2 review, Q2, deploy, docs true (README marks C built).
- Acceptance: gates passed; demo script extended.
- Tests: `test/e2e/anomalies.test.js`.
- Files: `web/src/views.js`, `test/e2e/`, `docs/demo.md`, `README.md`.
- Status: built: Anomalies and the "Counts | vs median" layer are on for real data with core's ranks, no Preview tag, core's anomaly caveats listed; e2e in `test/e2e/app.test.js` (real-data mode). Deployed; `docs/demo.md` mentions the tab. Still open: no D2 or Q2 record in the repository.

Load: K 2+2+1 = 5, G 2+1 = 3. Guilherme absorbs M1 polish from D1/Q1 findings here; if none, Guilherme starts M3-G1.

| Kaue | Guilherme |
|---|---|
| M2-K1 anomaly core | M2-G1 anomaly layer (on stub) |
| M2-K2 flag list | M1 polish backlog / M3-G1 early |
| M2-K3 gate V2 | M2-G2 tab, e2e, release |

Sync **S4**: anomaly stub replaced by real core; V2, D2, Q2; deploy.

## 7. M3: D live

### Kaue

✅ **M3-K1 NRT gridding** · M · depends: M1-K3
- Deliverable: `pipeline/live.js`: reads FIRMS global NRT CSVs or the NRT Shapefile `.dbf` (keyless; MODIS, S-NPP and NOAA-20, 7-day default), same grid and cell rules, no type filter possible (NRT has no `type`), daily tiles in `data/live/` with `day[]`, live manifest with fetch time and source files.
- Acceptance: fixture NRT CSV -> golden live tiles; missing `type` column handled; provenance in manifest.
- Tests: unit + integration `test/integration/live.test.js` on fixtures (no network).
- Files: `pipeline/live.js`, `fixtures/nrt-*.csv`.

✅ **M3-K2 Daily GitHub Action** · M · depends: M3-K1, H5
- Deliverable: `.github/workflows/live.yml` on a daily cron: download NRT CSVs, run `pipeline/live.js`, publish live tiles to the H5 host (R2 upload, or redeploy if tiles ship with the site); upload credentials as GitHub secrets only; failure keeps the previous live data and marks `fetched_at`.
- Acceptance: a manual `workflow_dispatch` run publishes; a failed download leaves the last good data in place.
- Tests: pipeline tests cover logic; the workflow is checked by one manual run, recorded in `docs/deploy.md`.
- Files: `.github/workflows/live.yml`, `docs/deploy.md`.

✅ **M3-K3 Live comparison model and gate V3** · S · depends: M3-K1, M1-K7
- Deliverable: `core` function for current season vs historical band (per-day cumulative or monthly to date vs median and interquartile band of earlier years, method from V3), Series `live` with `comparable:false` unless V3 says otherwise; caveat "near-real-time, not yet harmonized, unfiltered by type".
- Acceptance: V3 verdict written; wording on screen matches it.
- Tests: unit on band computation.
- Files: `core/live.js`, `core/caveats.js`, `docs/method.md`.
- Status: done. V3 re-check on 2026-11-15: accepted with caveats, live clipped to Brazil (`docs/gates/V3.md`). Worldwide since gate V5 (2026-11-15, `docs/gates/V5.md`): the live job applies the static-source mask when the published data carries it; outside Brazil only whole past months are compared.

### Guilherme

✅ **M3-G1 Live view** · M · depends: M3-K3 (stub first), M1-G5
- Deliverable: `live-view.js`: current season line vs historical band, current month overlay in the calendar with a "provisional" badge, `fetched_at` shown, "Live unavailable" state when live data is missing or stale (default: older than 48 hours).
- Acceptance: never mixed into harmonized totals; stale and missing both degrade cleanly.
- Tests: unit on staleness rule and band path; integration on fixture live tiles.
- Files: `web/src/components/live-view.js`, `data-source.js`.

✅ **M3-G2 Keyed proxy api/live (cuttable)** · M · depends: M3-G1, H10
- Deliverable: `api/live.js` Vercel function: `MAP_KEY` from env (set in the Vercel dashboard by the account owner, Guilherme), bbox validated and snapped to 0.5 deg, days 1-2, whitelisted sources, `Cache-Control: s-maxage=900, stale-while-revalidate`, `fetch` injected for tests, errors never echo the upstream URL (it contains the key); WAF rate-limit rule if Hobby allows it (unverified).
- Acceptance: key never in response, logs or client bundle (grep of built site and a response capture); invalid bbox 400.
- Tests: unit with stubbed fetch, including an upstream error containing the key.
- Status: deployed without `MAP_KEY` (answers 503) and not used by the app.
- Open (gate V3): `api/live.js` counts a fire-cell-day from the union of NOAA-20, NOAA-21 and MODIS NRT, which is not comparable to the single-sensor band and includes NOAA-21, which the archive excludes. Align it with `core/live.js` (NOAA-20 x K) before the live view uses the proxy.
- Files: `api/live.js`, `vercel.json`.

✅ **M3-G3 Live release** · S · depends: M3-G1, M3-K2, V3
- Deliverable: enable `live` in VIEWS, e2e on fixture live data, secret scan, audit, D3, Q3, deploy, README and demo true.
- Tests: `test/e2e/live.test.js`.
- Files: `web/src/views.js`, `test/e2e/`, `README.md`, `docs/demo.md`.
- Status: Live is on for real data over Brazil and deployed. Still open: no D3 or Q3 record in the repository. Since the merge of `integrate/data` the month to date is also low confidence before day 7 of the month (`LIVE_MIN_DAYS`), next to the existing rule that a month whose live data starts mid-month is null under 7 counted days (`LIVE_MIN_COUNTED_DAYS`).

Load: K 2+2+1 = 5, G 2+2+1 = 5.

| Kaue | Guilherme |
|---|---|
| M3-K1 NRT gridding | M3-G1 live view (on fixtures) |
| M3-K2 daily Action | M3-G2 keyed proxy (if not cut) |
| M3-K3 comparison model, V3 | M3-G3 release |

Sync **S5**: first real Action run feeds the preview; V3, D3, Q3; integration owner Kaue (owner of the Action); Guilherme, as Vercel account owner, runs the production deploy.

## 8. Whole-project load

| | M0 | M1 | M2 | M3 | Total |
|---|---|---|---|---|---|
| Kaue | 8 | 20 | 5 | 5 | 38 |
| Guilherme | 6 | 22 | 3 | 5 | 36 |

Guilherme's slack in M0 and M2 is the buffer for D1/Q1 findings, which land mostly on the web side.

## 9. Critical path

M0-K1 archive request (email lag) -> M0-K4 spike -> H3/H5 decisions -> M1-K1..G3 pipeline -> M1-K4 full build + publish (S1) -> M1-K6 harmonization on real data -> M1-K11 gate V1 -> D1 + Q1 -> M1-G12 deploy.

Off the critical path thanks to the contract: the whole web track (runs on fixtures and stubs until S1/S2), M1-K5..G9 (run on fixtures), M2 and M3.

## 10. Risks and mitigations

| Risk | Effect | Mitigation |
|---|---|---|
| Archive delivery by email is slow | Pipeline and V1 starve | Request on day 1 (M0-K1), smallest request first; all pipeline code built on fixtures; demo region before global |
| Tile volume too big for Vercel Hobby or the browser | No global coverage | Spike measures first; demo region; coarse 1 deg level; R2 host (H5) |
| Node pipeline too slow or memory-heavy | Build does not finish | One year at a time; per-year dedupe set; Python + DuckDB fallback for the pipeline only |
| V1 rejects harmonization or R too unstable | B's main line cannot ship | Raw-only toggle + MODIS-only units for A (mathematician's simple route); A+B still complete |
| Small or zero ratio in sparse AOIs | Absurd harmonized numbers | Threshold + parent-region fallback; sparse chip; CI shown |
| null vs 0 confusion at era edges | Wrong numbers on screen | Hard rule in schema; tests at S-NPP start and end; distinct no-data hatch |
| S-NPP ended 2026-11-02 | VIIRS series stops; current months have no VIIRS | Post-S-NPP months use NOAA-20 x K (estimated mark, H11); K needs NOAA-20 archive data for every extent served |
| Archive standard product lags NRT by weeks to months (unverified) | "Current month" in A is not the calendar month | Manifest `last_month` drives the label "latest archived month"; D fills the gap |
| Two humans editing shared files | Merge conflicts | Directory ownership (section 1); shared files (`package.json`, `README.md`, `core/schema.js`, `vercel.json`) changed only in small dedicated commits |
| Map tile policy or library advisory | Map picker blocked | H8 check in M0; SVG fallback; form path always complete |
| API key leak in D | Security incident | Cron path needs no key; proxy cuttable; key tests in M3-G2; secret scan in M3-G3 |
| GitHub Action cron delay or failure | Stale live data | Stale threshold + "Live unavailable" state; last good data kept |
| CSV formula injection | Spreadsheet attack | Guard in `core/csv.js`, tested |

## 10a. After M3: global extent

✅ **M4-K1 Chunked pipeline for a global build** · L · depends: M1-K4, H3 changed to global
- Status (2026-11-15, Guilherme): built. Update: the global build with the static-source mask is published (data version `202611152226`, gates G1 and G2); the `global-extent` caveat is no longer preliminary. Earlier note: the first global publish was pending. Source: the 48 FIRMS yearly all-countries zips, read without extraction; counts compacted per finished year, tiles written one at a time; `global.json` replaces loading every coarse tile. One global year measured (150 s, 1 GB peak); the Brazil build through the new code is byte-identical. Checked 2026-11-15 (dev master, local WSL): the Brazil build chunked by year (48 CSVs) and in one pass (same files renamed without a year) gives byte-identical output, peak 674 MB chunked vs 1,485 MB one pass; `test/integration/chunked.test.js` asserts chunked equals one pass on generated two-year data and the golden tiles. One global year measured locally only on the 2026 archive DBFs (MODIS, S-NPP, NOAA-20; January to July/August, 5.1 GB): 95 s, 820 MB peak, 301 tiles, 18 MB out; no multi-year global raw on disk. The workflow downloads all zips before building (9.8 GB after freeing runner disk) rather than one file at a time. Update 2026-11-15 (dev master): the first global publish ran (data version `202611151751`). Gate G1 (`docs/gates/G1.md`) accepted the global extent with caveats and rejected the type filter outside Brazil; gate G2 (`docs/gates/G2.md`) accepted a static-source mask (`pipeline/static-mask.js`, a first pass over the VIIRS files in `pipeline/build.js`) that fixes it; a world-level R in a global build is applied but flagged low confidence. The app tags areas outside Brazil preliminary (`global-extent` caveat). The chunked-equals-one-pass test runs with the mask off, because its generated rows repeat cells the way a flare does; the golden-tile test runs with it on. Still open: the runner's time and memory for the full run are not recorded here.
- Why: the R2 side is not the limit (global tiles are estimated near 660 MB, two versions kept, against 10 GB free), the build is. Global raw CSVs are estimated near 40 GB, likely more than the free disk of a GitHub-hosted runner, and the Brazil build already peaks near 1 GB of memory.
- Deliverable: the build processes the input in parts (by year, or by region and year), downloads one file, folds it into the running tile totals and deletes it before the next, so disk holds one raw file at a time and memory stays bounded; `tools/fetch-country.mjs` and the `publish-data` workflow follow the same loop; the global source (all country files or an archive request) chosen and recorded in `docs/data.md`.
- Acceptance: a chunked build of the Brazil files gives tiles byte-identical to today's one-pass build; peak disk and memory recorded for one global year; the workflow fits in the runner's disk and time limits, or the build moves off Actions with the reason recorded.
- Gate: global extent goes through a Second Foundation check before it ships (V1 was validated on Brazil).
- Tests: integration test that chunked and one-pass builds agree on the fixtures.
- Files: `pipeline/build.js`, `tools/fetch-country.mjs`, `.github/workflows/publish-data.yml`, `docs/data.md`.

✅ **M4-G1 Rank named regions in the place picker** · M/L · depends: place picker step 1, polygon AOIs
- Status (2026-11-17): ✅ the pipeline writes per-state fire-cell-days (`overview.json` `regions[]`, 0.1 deg masks in `regions/<id>.json`, `area_km2`); the Areas drawer ranks states by total and by fire-cell-days per 1,000 km2 (states under 100 squares are not ranked by density); opening a state uses its mask as the area (`aoi=region:<id>`). Gate V6 passed with caveats (`docs/gates/V6.md`). Local only: regions are not published. The area form's map draws the state's stepped 0.1 deg outline (holes kept) until a box is drawn by hand. Open: biomes or ecoregions (source checked 2026-11-17: IBGE Biomas 1:250.000, 2019, and a 2025 edition, downloadable without a key; no IBGE text found that allows a redistributed derivative in a public repository, the BC250 terms require credit and forbid sale, so this waits on the humans or an answer from IBGE), and region ids for a global build (iso_3166_2 is not unique outside Brazil).
- Earlier: ❌ not done (2026-11-15): the core deliverable, per-state sums and polygon AOIs, is missing. Built so far: the Areas drawer ranks countries by fire-cell-days with their top squares (`pipeline/overview.js` `countries`, indexed admin-1 lookup; the publish run is in progress), the home hero heat map with a preview Radiant, a country scope for the hottest list and the place flow. Earlier:  step 1, which ranks 1 deg squares labeled with country and state, and `places.json` for area name suggestions. Not built: per-region sums and polygon AOIs (an area is still a bbox).- Deliverable: the pipeline sums fire-cell-days per state or province (Natural Earth admin-1, global, public domain) into `overview.json`; the drawer lists the hottest regions by total, with density (per 1,000 cells) as a second column and a later sort toggle; opening a region uses its polygon as the area, not its bounding box (today an area is a bbox, which would pull in the neighbors), so polygon AOIs in `core/` come first. Biomes or ecoregions after that, once a source with a checked license is chosen.
- Gate: a Second Foundation check of the per-region sums and of density as a ranking.

✅ **M4-K2 Fire outlook (experimental)** · L · depends: M2 (C) done
- Status (2026-11-17): ✅ the app has a Hindcast tab (December 2025 checked against what happened, January 2026 not checked), passed gate V5 with caveats (`docs/gates/V5.md`); it appears only when `data/outlook/` is present, which is local only: tiles are not published, so production shows no tab. Open: publishing the tiles, and a real next-month outlook (the archive ends 2025-12). Update 2026-11-17: the tab is now Outlook and shows the real November 2026 outlook (data through 2026-10-31, gate V7) first, with the December 2025 hindcast as its check; January 2026 is gone. Still local only.
- Earlier (2026-11-15, Kaue, merged from `integrate/data`): no layer in the app, tiles not published; the model, pipeline and gate V4 are built and validated. Gate V4 (`docs/gates/V4.md`) rejected the first version and passed the re-check with caveats after fixes O1-O5.
- What it predicts: per 1 deg cell, the chance that the target month's fire-cell-days land above the cell's median for that calendar month. Not ignitions, not fire danger.
- As built (simplest route): logistic regression in JavaScript (`core/outlook.js`, zero dependencies, coefficients in `core/data/outlook-model.json`), features from our own fire history only (no rainfall, weather or drought data), VIIRS era, 3 training years, near-real-time months fed in after the archive ends. Skill over a calibrated persistence is real but small (Brier skill score 0.049, 95% CI 0.032-0.066, median above 1); cells with median 1 or less are labeled `no-skill`. Method: `docs/method.md` section 7.
- Run: `node pipeline/outlook.js` writes `data/outlook/` (manifest, report, tiles). Not in the `publish-data` workflow, not published to R2.
- Planned: a layer in the app, shown as experimental with the V4 wording (`docs/method.md` section 7), issued date and data cut-off, never called fire risk or a fire forecast; publishing its tiles; climate drivers (CHIRPS rainfall, ERA5, NDVI) as the next model step. Check what INPE (Risco de Fogo) and GWIS publish before any comparison.

## 11. Cut list (in order, A and B stay complete)

1. M3-G2 keyed proxy (cron path covers D).
2. D entirely, if M2 runs late (C before D, as the humans ordered).
3. Per-calendar-month R (annual R only); CI by resampling (show R and level only, if V1 agrees).
4. Global extent (demo region only).
5. Coarse 1 deg level (only if AOI cap is lowered to match).
6. KPI swipe cards and bottom sheets on phone (stacked layout instead; phone must still work).
7. Dark theme (light only; tokens keep the door open).
8. Date presets beyond All.
9. Product ideas not in scope: MODIS continuity timeline, before/after 2012 proof (add only with slack).

Never cut: AOI by form and map, calendar with accessible ramp and no-data distinction, current month vs median, CSV export, sensor toggle with method note and caveats, tests, gates.

## 12. Open decisions for the humans (default assumed until they say otherwise)

| ID | Decision | Default |
|---|---|---|
| H1 | Who owns which track | Kaue data/science, Guilherme web; swap is free |
| H2 | Granularity | Monthly; current partial month labeled partial |
| H3 | Grid extent and demo region | Decided 2026-11-14: Brazil full history (FIRMS yearly country CSVs, 2000-2025) + global 2026 from archive Shapefiles (`docs/data.md`); the pipeline reads CSV and DBF. Changed 2026-11-15 by the humans: global full history from the FIRMS all-countries zips (M4-K1) |
| H4 | Max AOI size | 0.1 deg for AOI up to 20,000 cells, coarse 1 deg above, hard cap at continent scale (exact number after spike) |
| H5 | Where tiles live | Decided 2026-11-15: Cloudflare R2 bucket `prime-radiant-data` behind `data.primeradiantdata.com`, served same-origin through a Vercel rewrite of `/data/`; published by `pipeline/publish.js` from the `publish-data` workflow (`docs/deploy.md`, Data hosting) |
| H6 | Repository owner | Decided 2026-11-14: Guilherme's personal GitHub (`Guillhermm/prime-radiant`), Vercel project on Guilherme's Hobby account, Kaue collaborator |
| H7 | Domain | Decided: https://primeradiant.zenus.systems, set in the Vercel project (`docs/deploy.md`) |
| H8 | Map base | Decided 2026-11-14: vendored Leaflet 1.9.4 + OpenStreetMap tiles; SVG Natural Earth outline kept as the fallback (`docs/ux.md`) |
| H9 | e2e tool | Decided: headless Chrome driven over the DevTools Protocol with Node built-ins (no dependency); tests skip when Chrome is absent |
| H10 | D scope | Cron path only; keyed proxy built only with slack |
| H11 | Post-S-NPP VIIRS | Decided 2026-11-14: after 2026-11-02 VIIRS continues as NOAA-20 x K, K = sum(S-NPP)/sum(NOAA-20) per AOI over full months 2018-04 to 2026-10 (`docs/method.md` 4.4), marked estimated; needs NOAA-20 binned as its own family in M1-K2 and gate V1 |
| H12 | CSV export content | AOI aggregates, not raw detection rows |
| H13 | Harmonization route | R per AOI with fallback; MODIS-only route kept as the V1 fallback |

## 13. Notes from slicing (seams found)

- The first plan had the live cron writing `data/live` tiles and redeploying. Tiles are generated files and cannot be committed, so a git-triggered redeploy cannot see them. H5 resolves this: R2 (Action uploads, no redeploy) or a CLI deploy from the Action that rebuilds history tiles too, which needs the raw archive in CI. R2 is the simpler of the two for D.
- "Parent region" for the fallback was undefined during planning. Default in M0-K5: enclosing 10 x 10 deg tile, then a continent box; the Second Foundation decides.
- Vercel Hobby is single-user: account-dashboard actions (env vars, domain) sit with the account owner (Guilherme under H6), so the Vercel project creation in M0-K6 and the M3 `MAP_KEY` setup are done by Guilherme; Kaue keeps `vercel.json` and the headers test.
- Each human drives their own Foundation sessions on their track; the dev master reviews both, and the senior-dev seats are briefed per slice from this document.
- Before the first scheduled outlook run after judging, the published build manifest must carry `nrt_months` (republish the patched `manifest.json`, or rebuild with `node pipeline/build.js ... --products raw/area-2026/products.json`). Without it the outlook manifest's `nrt_months` is `null` and the provisional-data caveat is silently dropped.

## 14. Caveats in force and the plan after judging

Status (2026-11-20): every gate passed, most with caveats. Nothing below ships until NASA Space Apps judging ends and the freeze is lifted (no push, no workflow run, no R2 write). The caveats are what users are told today; the plan is what would retire or narrow each one. Gate records are in `docs/gates/`.

### Caveats in force

| Gate | Caveat | Where users see it |
|---|---|---|
| V1 | R is one constant per area, fit on 2012-2021; 2002-2007 (high-fire years outside the overlap range) likely run high; MODIS orbit drift after 2021 is not corrected | caveat 2, method note |
| V1 | A sensor-outage month shows its undercounted observed value, labeled `partial`; days only partly missing are not detected (small low bias) | `partial` label |
| V1 | With country files, a day with no detection in the country reads as an outage: fine for Brazil, wrong for a small country | method |
| G1 | R varies by region (boreal about 1.3, Punjab about 3.2), so a global fallback is wrong for boreal areas; 0.1 deg cells are not equal-area, so latitudes do not compare; UTC days move the date label by up to a day near the dateline | `global-extent` caveat |
| G2 | Static-source mask thresholds are an assumption, not a published rule: some flares remain (new, lit under 10 days a year, MODIS spread over cells) and a real 1 km spot burning 10+ days a year in two years is dropped | mask caveat |
| V2 | Percentile rank and the n >= 9 floor are our choices (JRC and INPE use deviation from a mean); at 9-10 years a flag means a record or near-record; a count rank is not a burned-area rank (Pantanal 2024: 5th-6th by count, 2nd by area) | anomaly caveats |
| V3 | Live is approximate: NOAA-20 scaled to S-NPP, near-real-time (NRT), type-0 share measured in Brazil; share-table error 8% (Brazil) and 21% (small areas); a regional gap can read as a low day | live caveats |
| V5 | Outside the share region live shows only a running total, no comparison with past years, because within-month timing was measured only over Brazil; newer flares or eruptions can leak past the mask | live caveats |
| V4, V5, V7 | The outlook has real but small skill (Brier skill score 0.063 against calibrated persistence) and none where the median is 1 or less (`no-skill`); no rainfall or weather, so it misses turning points; November is a transition month (low confidence); one checked month (December 2025) says little; never called fire risk or a forecast | Outlook tab copy |
| V7 | August-October 2026 come from NRT data and are provisional (about 1% non-fire heat may remain); splicing NRT onto standard processing (SP) is an assumption no source accepts or rejects | NRT label, Outlook copy |
| V6 | State ranking covers 2025 only (a low Amazon year); counts days with fire, not area or intensity; density is our own measure; DF (under 100 squares) is not ranked by density; about 2% of cells belong to no state, so states do not add up to Brazil | Areas drawer notes |

### Plan after judging

1. **Publish what is local only**: regions (`regions/`, `overview.json` `regions[]`), the outlook tiles and the patched build manifest with `nrt_months` (section 13), then turn on the monthly outlook workflow. Refresh the demo script with production numbers (M1-G status).
2. **Retire live caveats**: measure within-month shares per region from the archive to bring the month to date back outside Brazil (V5 open); make `LIVE_MIN_CELLS` depend on the band median (V3 open); find the FIRMS terms for an automated daily download, or move to the keyed area API (V3 open).
3. **Narrow harmonization caveats**: R per biome (Q6) and per region outside Brazil instead of a global fallback (G1); test a time-varying R or a drift term for MODIS after 2021 and for 2002-2007 (V1); check the Sao Paulo cane-burning lead and VIIRS typing (Q9); re-measure the mask when FIRMS publishes VIIRS version 3 country files (G2 open).
4. **NRT and SP**: measure the NRT-to-SP replacement lag and the count difference once a month exists in both; confirm whether the 2026 S-NPP gaps were real outages (V7 not checked).
5. **Outlook model**: add climate drivers (CHIRPS rainfall, ERA5, NDVI) and compare with INPE Risco de Fogo and GWIS before any claim; source the far-north January dry-season sentence or drop it (V5 hindcast not checked).
6. **Regions**: rank more than one year; biomes or ecoregions from the checked IBGE source (M4-G1 open); check `iso_3166_2` uniqueness before ranking regions outside Brazil (V6 open).

Docs fix made 2026-11-20: the hindcast record had overwritten the live-worldwide record in `docs/gates/V5.md`; both are now in that file.

## 15. Validation pass, 2026-11-20 (findings, not yet fixed)

Who and how: QA, product and the designer (Foundation) and the physicist and the reviewer (Second Foundation) drove the local app on the real 2026 Brazil build (data version `20261117`, live and outlook from `data/`) in headless Google Chrome over the DevTools Protocol, at 360, 390, 768, 1024, 1280, 1440 and 1920 px wide, light and dark. Not covered: Safari and Firefox, screen readers, the Live tab with fresh data (the local snapshot was 3 days old because the launchd refresh job is not loaded, so every area read "unavailable"). Nothing was changed in the code. IDs in brackets are the roles' own (QA, PRD product, DES design, PHY physicist, REV reviewer). Priority: P1 wrong or broken, P2 misleading or missing, P3 polish.

### P1: wrong on screen or broken

| ID | Finding | Area |
|---|---|---|
| F1 [PHY-1] | Fixed 2026-11-20. Months where S-NPP had an outage and were filled with NOAA-20 x K are labeled "Estimated (MODIS x R)" with the month's R. The value is right, the label and the factor shown are wrong (Pantanal June 2024: 830 = 883 x 0.94; MODIS x R would be 1,365). Affects 2022-06..08, 2024-05..11, 2026-03..08. Cause: `sourcesOf` in `web/src/view-data.js` ignores `viirs-outage-filled`; `BRACKET_TEXT` in the calendar grid is fixed text | web |
| F2 [QA-1, DES-1, PRD-9] | Fixed 2026-11-20. From 641 to about 960 px the top bar needs 967 px: the page scrolls sideways and About, the area button and Export are cut off | web |
| F3 [QA-4, DES-17] | Fixed 2026-11-20. The Grid/Table toggle under "vs median" does nothing and throws `setTable is not a function` (`web/src/main.js:126`) | web |
| F4 [QA-3] | Fixed 2026-11-20. Changing the period on a state turns it into a bounding box: Bahia 2025 goes from 25,582 to 43,917 and the title becomes "Custom area" | web |
| F5 [QA-2] | Fixed 2026-11-20. A deep link or reload on a state's Outlook (`#aoi=region:BR-MT&view=hindcast`) renders an empty page; through the tab it works | web |
| F6 [PHY-2, REV-2, PRD-2, QA-14] | Gate V8: the low October is real (all three sensors, all days present); NRT months get a provisional label everywhere, ranks shown with it. Near-real-time months (MODIS 2026-09..10, VIIRS 2026-08..10, `nrt_months` in the manifest) are marked provisional only on Outlook. Calendar, Anomalies, Sensors, the CSV (`observed`) and the PNG show them as final, and the headline reads "October 2026 · 0th percentile". October 2026 is the lowest of 25 Octobers in the Pantanal (35 against a median of 1,080) and in Mato Grosso. Input checked: the October NRT files cover all 31 days (about 250,000 NOAA-20 and 245,000 S-NPP detections over Brazil), so the gap is not a missing download; whether the value is real is pending a science check | web, science |

### P2: misleading or missing

| ID | Finding | Area |
|---|---|---|
| F7 [PHY-3, REV-4] | The method drawer says both "validated (gate V1)" and "Method not yet validated (preliminary)", keeps the stale "NRT type filter planned, M3" line, lists caveats that do not apply (sparse area, poles) and uses sprint jargon | web |
| F8 [PHY-4, PRD-2] | Gate V8: rejected as shown; rules in `docs/gates/V8.md` C2. "0.0x vs October median 1,080" reads as no fire (true ratio 0.03); the year rank uses the years on screen while the median uses 2002-2025; the grid's Median row (Dec 276) and the card (Dec 301) differ without saying which years; a sparse area shows "Peak month January" when every median is 0, and ties are not stated | web, science |
| F9 [PHY-6, REV-3, QA-8] | Exports are not self-describing: the CSV lists caveat ids without text and has no `source`, `factor`, `provisional` or `days_observed` columns; neither file states the area rule, data cut-off or type filtering; the PNG carries no method, R or caveats and is the calendar from every tab (QA-10); the CSV's R window `2002-08..2021-12` differs from the app's `2012-02..2021-12` | web |
| F10 [REV-1, REV-5] | No "how to cite" for the app or a figure, no app release or version, and the data build date and the NRT/standard boundary are not shown | web |
| F11 [PHY-5] | Gate V8: rejected as shown; interquartile band of yearly ratios, scatter and caveat (C3). The Sensors band has a constant width and reads as an uncertainty range, but is not one; the R interval is not carried into 2002-2011. Observed S-NPP/MODIS falls in big-fire months (Pantanal 1.49 in August 2020, 1.30 in June 2024, against monthly R 1.89 and 2.10), so the 2002-2007 peaks are probably inflated (V1 caveat; plan item 3 in section 14) | web, science |
| F12 [DES-3, PRD-1] | Live, when the data is stale or missing, shows plain text with a raw timestamp, no card, no retry and no way on; November 1-20 is then missing everywhere. Decide whether a 3-day-old snapshot should hide the view | web |
| F13 [DES-4, PHY-8] | The calendar ramp ticks are fire-cell-days per 1,000 cells while each cell prints the raw count; the ramp has no unit | web |
| F14 [DES-5, PRD-8] | Anomalies: 2003-2011 are nine empty rows with no explanation (ranks start in the VIIRS era) and the legend overlaps the Grid/Table toggle | web |
| F15 [DES-2] | Phone Calendar: the grid starts at about y 840, below the first screen at 390x844 | web |
| F16 [PRD-3, PRD-4] | Scope and export versus the brief: Home does not say the data covers Brazil; the brief suggests a CSV of hotspots, the app exports monthly aggregates without saying why | web |
| F17 [PRD-6, PRD-10, PRD-11, PHY-7] | Missing for users: fire-season start and end (needs a science check), a year selector for the state ranking, place search on Home and in the picker, biome regions | web, science |
| F18 [QA-5, QA-9, PRD-13, DES-18] | Terra-only months say "sensors were not operating"; "Total in range 312 months" counts the 20 no-data months; the harmonized record starts July 2002 without saying so; "Busiest year 2007, 5,000" has no estimated mark | web |
| F19 [PHY-10] | Gate V8: rejected as built; interim max(partial, NOAA-20 x annual K), day-level fill after a rebuild (C4). An outage fill can be lower than the partial count it replaces (June 2024: 846 counted in 27 days, filled 830 with the monthly K 0.94); pending: annual K, or the larger of the two | science |

### P3: polish

- Design: phone Anomalies period cards take about 620 px (DES-6); Anomalies hero oversized and its Radiant faint in light theme (DES-7); Sensors notes overlap the lines and the origin reads "0 0" (DES-8); Outlook headline runs five bold lines at 390 (DES-9); even-chance and no-skill squares look alike on the Outlook map (DES-10); picker "Use this area" looks disabled, the hint does not change in Regions mode, a focus ring shows on mouse open (DES-11); the Regions list says "squares" for 0.1 deg cells next to a 1 deg map (DES-12, QA-11); drawing tools have no labels or tooltips and the map is not fitted to the area or to Brazil (DES-13, QA-12, PRD-12); the phone drawing map stays bright in dark theme (DES-14); the out-of-domain card repeats the place name (DES-15); "1.1k" where the full number fits and 1,500s rounded to "2k" (DES-16); year labels shift on rows with the estimated bracket (DES-19); the caveat line breaks badly at 1024 with the panel open (DES-20); Radiant month letters about 7 px (DES-21); Home at 768-1023 is one wide card (DES-22).
- QA: tab bar clipped 4 px at 360 (QA-6); small tap targets at 390 (QA-7); the "Choose an area" tooltip stays after the form closes at 1280 (QA-13).
- Copy and credits: "fire-cell-days" against "hotspots" in the brief and banner (PRD-5); Natural Earth missing from NOTICE and the footer, FIRMS acknowledgment twice in About (REV-6); Sensors could state pixel sizes and overpass times from the user guides (PHY-9).

### Checked and fine

No console errors on any tab apart from F3; null and 0 kept apart and totals agree across views (QA). `tools/contrast.mjs` 0 failures, cell text at least 4.87:1 in both themes, focus visible, no sideways scroll outside 641-960 px (design). Both cited DOIs resolve and match (Giglio 2016, Schroeder 2014); the unit statement, the "counts, not burned area" strip and the Outlook caveats work (reviewer). Pantanal 2020 busiest, June 2024 a record, 2025 lowest; R ordering Pará 2.68 > Tocantins 2.25 > Pantanal 1.84 is physically plausible (physicist).

### Fix sprint, 2026-11-20

F1 to F5 and QA-6 are fixed in a local commit (not pushed), reviewed and signed off in Chrome against the original repros. Notes: the outage-month bracket names its sources (MODIS x R, NOAA-20 x K, or both); the Anomalies layer now has its own Table view; a region keeps its id through a period change; a view mounted before a region's box is known refreshes once the overview and mask load; between 40rem and 72rem the tabs sit in a second row of the top bar. Follow-ups found on the way:

- The row bracket spells out its sources only on runs of 6 rows or more; shorter runs read "Est.", so a single NOAA-20 x K year does not say which factor (P3).
- The Sensors line "K: used after S-NPP ends" and the method drawer's "Continue after S-NPP" leave out outage fills (part of F7).
- A name typed for a region is dropped when the box is unchanged (`commitPatch` in `web/src/components/query-bar.js`) (P3).
- At 320 px the "Anomalies" tab label nearly touches "Outlook" (P3); with the month panel open at 1024-1151 px the calendar scrolls inside its card with no sign there is more (P3).
- The top bar e2e test loads 13 pages and may time out under load.

### Suggested order

The remaining code bugs can be fixed locally (commit, no push). F6, F8, F11 and F19 passed gate V8 on 2026-11-21 with rules to build (`docs/gates/V8.md`). F2, F12, F13 and F15 need a designer spec first. The rest waits for slack or for the plan after judging (section 14).

## 16. Sprint 2026-12-07: 2026 worldwide in production

Goal: production, global but ending 2025-12 with only a rolling live window after it, gets 2026 worldwide through the last complete month every month, and a global outlook shown only where it has skill.

- Data: `publish-data.yml` runs monthly (2nd, 03:00 UTC) and fetches 2026 for the world from the FIRMS area API (`tools/fetch-area.mjs --world`, SP where FIRMS has it, else NRT, paced on the key's 10-minute window), then builds, publishes and triggers `outlook.yml`. Measured: 36 transactions and about 6 MB per product per world day; the January to November backfill is about 36,000 transactions, 70 to 80 minutes. Not verified until the first run: runner disk after the cleanup step, total run time.
- Gate V9 (`docs/gates/V9.md`), all accepted with caveats: the static-source mask is frozen on 2000-2025 and applied to 2026 (C1); NRT months are provisional, never in a baseline, and an area warns where the archive mask removed at least 5% (C2, `masked.json`); the outlook shows only 10 deg tiles that beat calibrated persistence in 2022-2025 (C3: 79 of 229 tiles on build 202611160002, 5.7 expected by chance).
- Done 2026-12-08: `publish-data.yml` has no hardcoded year. `fetch-country.mjs --to latest` probes the newest published zip year and the area API covers the years after it (skipped when the window is empty); FIRMS yearly 2026 files replace the area data by themselves once published. Still tied to 2026 on purpose or not yet moved: `MASK_SEED_BEFORE` and `MASKED_WINDOW` (frozen per gate V9 C1), the outlook train and test window (`pipeline/outlook.js`), and the local refresh (`tools/refresh-local.mjs`, `AREA_FROM`, `raw/area-2026`). Open: the outlook's transition-month wording (V4) is written for Brazil and shows everywhere, pending a science check; the e2e suite has no journey that checks 2026 months on Calendar, Anomalies and Sensors.
