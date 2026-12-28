# Architecture

How the parts fit: where the data comes from, which workflow builds what, where it lands and which
screen reads it. Every arrow below was traced in `.github/workflows/*.yml`, `pipeline/`, `core/`,
`web/`, `tools/` and `vercel.json`; file and directory names are the ones the code writes. The
bucket layout was also checked against the public data domain on 2026-12-08 (data version
`202612081407`).

## 1. System context

```mermaid
flowchart LR
  subgraph FIRMS["NASA FIRMS"]
    ZIP["Yearly country files<br/>all-countries zips or Brazil CSVs"]
    AREA["Area API<br/>SP, else NRT (MAP_KEY)"]
    NRT["NOAA-20 NRT 7-day CSV<br/>keyless"]
  end
  NE["Natural Earth<br/>admin-1 v5.1.2 on GitHub"]
  GHA["GitHub Actions<br/>ci, publish-data, outlook, live"]
  R2["Cloudflare R2<br/>data.primeradiantdata.com"]
  VERCEL["Vercel<br/>static app from main<br/>/data/* rewrite"]
  USER["Browser<br/>app + service worker"]

  ZIP --> GHA
  AREA --> GHA
  NRT --> GHA
  NE --> GHA
  GHA -->|"publish.js, S3 API (SigV4)"| R2
  R2 -->|"published manifest, tiles, live"| GHA
  VERCEL -->|"/data/:path* proxied"| R2
  USER -->|"same-origin /, /data/"| VERCEL
```

GitHub Actions is the only writer: it downloads from FIRMS and Natural Earth, builds, and uploads
to R2 with `pipeline/publish.js`. The `outlook` and `live` jobs also read back what is already
published, straight from the R2 custom domain. The browser only talks to its own origin: Vercel
serves the static app and rewrites `/data/:path*` to `https://data.primeradiantdata.com/:path*`, so
the CSP keeps `connect-src 'self'` and the service worker can cache data. No keyed endpoint is
called from the browser.

## 2. Workflows and data

```mermaid
flowchart LR
  ZIP["FIRMS yearly zips / Brazil CSVs"]
  AREA["FIRMS area API"]
  NE["Natural Earth admin-1"]
  NRT["FIRMS NOAA-20 NRT 7d"]

  subgraph PD["publish-data"]
    PB["build.js"] --> PP["publish.js"]
  end
  subgraph OL["outlook"]
    OB["outlook.js"] --> OP["publish.js --outlook<br/>forecast only"]
  end
  subgraph LV["live"]
    LB["live.js + live-merge.js"] --> LP["publish.js --live"]
  end
  subgraph CIW["ci"]
    CT["node --test"]
  end

  subgraph R2["R2"]
    RV["v/VER/ + manifest.json<br/>+ versions.json"]
    RO["outlook/"]
    RL["live/"]
  end

  subgraph APP["App"]
    A1["Calendar, Sensors, Anomalies"]
    A2["Place picker, regions"]
    A3["Static and persistent warnings"]
    A4["Export: hotspots CSV"]
    A5["Outlook tab"]
    A6["Live tab"]
  end

  ZIP --> PB
  AREA --> PB
  NE --> PB
  PP --> RV
  RV -->|"manifest, tiles/1"| OB
  RL --> OB
  OP --> RO
  NRT --> LB
  RV -->|"static-mask.json"| LB
  RL -->|"previous live"| LB
  LP --> RL
  RV --> A1
  RV --> A2
  RV --> A3
  RV --> A4
  RO --> A5
  RL --> A6
  RV --> A6
```

Three workflows write to R2 and one (`ci`) only tests. `publish-data` produces everything the
archive views read; `outlook` and `live` each build on what `publish-data` already published, so a
failed archive run leaves them reading the previous version. The Live tab combines both: the live
tiles for this month and the archive result of the same area (its past years and the build's
`daily-share.json`) for the comparison.

| Workflow | Input | Output in R2 | Shown in |
|---|---|---|---|
| `ci` | the repository | none | none (test status) |
| `publish-data` (`extent=global`, default) | FIRMS all-countries zips (`data/country/zips/`), MODIS from 2000, S-NPP from 2012, NOAA-20 from 2018, up to the newest year FIRMS has for all three (`tools/fetch-country.mjs --to latest`); FIRMS area API for January of the next year through the last complete month, SP where FIRMS has it, else NRT (`tools/fetch-area.mjs --world`, `MAP_KEY`, skipped when that window is empty); Natural Earth admin-1 v5.1.2, sha256 pinned | `v/VER/` (layout in section 5), then `versions.json`, then the root `manifest.json` | `tiles/`, `global.json`: Calendar, Sensors, Anomalies. `overview.json`: first screen and place picker. `places.json`: area name suggestions. `regions/`: region list and region areas. `masked.json`: static-source warning (rule W). `persistent.json`: persistence warning (rule P). `daily-share.json`: Live, month in progress. `hotspots/`: Export, hotspot CSV of the last complete month. `static-mask.json`: read by `live` only |
| `publish-data` (`extent=brazil`) | FIRMS Brazil CSVs, clipped to `pipeline/domain/brazil.geojson`; no area API; admin-1 from `pipeline/domain/brazil-admin1.geojson` | same, plus `domain.json` | same |
| `outlook` | the published root `manifest.json`, `v/VER/manifest.json` and every `v/VER/tiles/1/*.json`; the published `live/` (optional); `core/data/` tables | `outlook/manifest.json`, `report.json`, `tiles.json`, `tiles/`, `hindcast/`; only when `mode` is `forecast` and there is at least one tile | Outlook tab (view id `hindcast`), shown when `outlook/report.json` is served |
| `live` | FIRMS `J1_VIIRS_C2_Global_7d.csv` (keyless); `v/VER/static-mask.json` of the published version (without it the job keeps the published live data); the published `live/` | `live/manifest.json`, `live/v/LIVEVER/` | Live tab |

## 3. Schedule and chaining

```mermaid
flowchart LR
  C1["cron 30 3 * * *<br/>daily 03:30 UTC"] --> LIVE["live"]
  C2["cron 0 3 2 * *<br/>2nd of month 03:00 UTC"] --> PD["publish-data"]
  C3["cron 15 4 3 * *<br/>3rd of month 04:15 UTC"] --> OUT["outlook"]
  PD -->|"workflow_run completed,<br/>runs only on success"| OUT
  D["workflow_dispatch"] --> LIVE
  D --> PD
  D --> OUT
  P["push, pull_request"] --> CI["ci"]
```

All times are UTC. `outlook` runs after every successful `publish-data` run and again on the 3rd,
so a new archive version gets its outlook the same day. GitHub fires `schedule` and `workflow_run`
only for workflow files on the default branch (`main`), and runs `main`'s copy: a changed
`outlook.yml` on a branch is not chained until it is merged
([GitHub docs](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)).
Each workflow has its own concurrency group with `cancel-in-progress: false`. On the 2nd, `live`
(03:30) starts while `publish-data` (up to 330 minutes) may still be running, and reads the
version that is live at that moment.

## 4. Publish sequence

```mermaid
sequenceDiagram
  participant P as publish.js
  participant R as R2 (S3 API)
  P->>P: loadBuild: validate manifest, both tile levels, chunks, hotspots, domain, overview, masked, persistent, places, global
  P->>R: GET v/VER/manifest.json (must be missing)
  P->>R: GET manifest.json (previous version)
  loop 6 at a time
    P->>R: PUT v/VER/file (immutable)
  end
  P->>R: PUT v/VER/manifest.json (base_url data/v/VER/)
  P->>R: LIST v/VER/
  alt a key is missing
    P-->>P: throw, root manifest unchanged
  end
  P->>R: LIST v/ (versions present)
  P->>P: keep the newest 2, the new one and the previous live one
  P->>R: GET versions.json (rebuilt from v/*/manifest.json if invalid)
  P->>R: PUT versions.json (max-age 300)
  P->>R: PUT manifest.json (the switch, max-age 300)
  loop each dropped version
    P->>R: LIST v/OLD/, then DELETE every key
  end
```

Versioned keys are immutable (`max-age=31536000, immutable`) and never rewritten: a version whose
`manifest.json` exists is refused. The root manifest is written last, after the upload is listed
back, so readers switch atomically. Every request is retried up to 4 attempts on HTTP 429, 5xx, a
network error or a 60 s timeout, with 1, 2 and 4 s waits (`createR2`). `--live` follows the same
steps under `live/v/LIVEVER/` (version from `fetched_at`, keeps the new and the previous one, no
index file); `--outlook` writes mutable keys under `outlook/`, `outlook/manifest.json` last, then
deletes keys the new outlook no longer has. `--rollback VER` points the root manifest back at a
version still in the bucket. `versions.json` is read by the publisher only; the app does not fetch it.

## 5. R2 data layout

```text
manifest.json                 root: points at the live archive version (base_url data/v/VER/)
versions.json                 index of the archive versions kept (2)
v/VER/                        one archive build, immutable; VER is the build's UTC time, YYYYMMDDHHMM
  manifest.json               copy of the root manifest for this version (rollback target)
  tiles/1/xTXyTY.json         1° level of a 10° tile, columns cell, month, modis, viirs, noaa20
  tiles/0.1/xTXyTY.json       0.1° level of the whole 10° tile
  tiles/0.1/xTXyTY/K.json     0.1° chunk of 1° cell K (0..99); manifest.chunks = {deg: 1}
  global.json                 whole-world series, precomputed fallback level
  overview.json               place picker: newest full VIIRS year heat map, hotspots, regions list
  regions/ID.json             region masks (e.g. BR-MT), written when admin-1 is given
  places.json                 name suggestions from pipeline/domain/ne-gazetteer.json
  masked.json                 what the static-source mask removed (rule W)
  static-mask.json            the mask itself, for the live job
  persistent.json             cells flagged by rule P over the last 12 months
  daily-share.json            per-tile within-month timing: Live month in progress (V12 B), outlook live months and season notes
  hotspots/xTXyTY.json        raw rows of the last complete month, per 10° tile
  domain.json                 Brazil build only; the global build has none
live/
  manifest.json               points at live/v/LIVEVER/
  v/LIVEVER/                  current and previous only; LIVEVER from fetched_at, YYYYMMDDHHMMSS
    manifest.json
    tiles/0.1/xTXyTY.json     daily columns cell, day, modis, viirs, noaa20
    domain.json               only when built clipped to Brazil
outlook/                      mutable, forecast only
  manifest.json
  report.json
  tiles.json                  every tile in one file (manifest.bundle), what the app fetches
  tiles/xTXyTY.json           per 1° cell: p, no_skill, median (installed older app versions)
  hindcast/manifest.json
  hindcast/tiles.json         bundle of the checked month
  hindcast/tiles/xTXyTY.json  adds observed, value
```

The app reaches all of it under `/data/`; the published `base_url` values carry the `data/`
prefix for that reason. Locally the same tree is the gitignored `data/` folder, served by
`tools/serve.mjs`.

### 5.1 Fire pages (built, not yet published)

`pipeline/pages.js` reads the published build over HTTP and writes static HTML per country and per
state or province; `publish.js --pages` uploads it under `pages/` (mutable), which `vercel.json`
serves at `/fires/`. Run by `pages.yml` after `publish-data` or by hand ([deploy.md](deploy.md),
"Fire pages"; page data in [data.md](data.md)).

## 6. Browser load sequence

```mermaid
sequenceDiagram
  participant M as main.js
  participant D as data-source.js
  participant W as service worker
  participant V as Vercel /data/ to R2
  M->>D: load(bbox), loadRegion(id) or loadShape(mask)
  D->>W: GET data/manifest.json
  W->>V: network-first
  V-->>D: manifest, validateManifest
  par optional, null on any failure
    D->>W: global.json, masked.json, persistent.json
  and only when the manifest names one
    D->>W: domain.json
  end
  D->>D: tilesNeeded: coarse ids (only the ring when global.json loaded), fine ids (none above MAX_FINE_CELLS)
  D->>W: tiles/1/ID.json (6 at a time)
  D->>W: tiles/0.1/ID/K.json for the 1° cells the area touches
  D->>D: validateTile each, joinChunks
  D-->>M: manifest, tiles, domain, global, staticRemoved, persistent
  M->>M: buildResult: seriesForAoi, seriesForLevels, harmonize, baseline, anomaly, toCalendar, kpis
  M->>M: data store set, views repaint
```

A new query aborts the previous one. The manifest, domain and validated tiles are cached for the
session; `overview.json`, `places.json`, the live data (`live/manifest.json` and its tiles) and the
outlook files load on their own paths (only `report.json` at start, the rest when the Outlook tab opens) and fall back to null when missing. Every number on screen
comes from `core/`, run in the browser on the validated tiles.

```mermaid
flowchart LR
  REQ["fetch event"] --> ROUTE{"routeFor"}
  ROUTE -->|"GET /data/**/hotspots/"| BY["bypass: browser fetch, not stored"]
  ROUTE -->|"GET /data/, /fixtures/"| NF["network-first, pr-data cache as offline fallback"]
  ROUTE -->|"precached shell file"| SH["cached copy now, refreshed in background, pr-shell cache"]
  ROUTE -->|"non-GET, other origin, anything else"| BY
```

The worker is `web/worker.js`, served at `/sw.js` by the Vercel rewrite; its logic is the pure
`web/src/sw-lib.js`. Both cache names carry `CACHE_VERSION`, bumped whenever a precached file
changes: install precaches the shell with `cache: 'reload'`, activate deletes every other `pr-*`
cache, and the page decides when the waiting worker takes over (`web/src/pwa.js`). Only complete
same-origin 200 responses are stored. `web/sw.js` is the legacy `/web/` worker that unregisters
itself.

## 7. Science pipeline

```mermaid
flowchart TB
  subgraph BUILD["pipeline/build.js (publish-data)"]
    DET["FIRMS detections<br/>archive SP + area API NRT splice (V7, V9)"]
    TYPE["type 0 only; NRT stamped type 0 by fetch-area (V1, V7)"]
    MASK["static-source mask, 0.1° (G2)"]
    FCD["0.1° fire-cell-days per month, dedupe<br/>worldwide, no clip (V1, G1)"]
    RW["masked.json, rule W (V9)"]
    RP["persistent.json, rule P (V10)"]
    DET --> TYPE --> MASK --> FCD
    MASK -.-> RW
    FCD -.-> RP
  end
  subgraph CORE["core/ in the browser"]
    AOI["area series + fallback levels<br/>area, tiles, ring, world"]
    RK["R: MODIS to VIIRS, K: NOAA-20 to S-NPP (V1)"]
    FILL["S-NPP outage fill: NOAA-20 x K,<br/>never below the partial count (V8)"]
    BASE["harmonized series, median baseline (V1)"]
    ANOM["anomalies: ranks, flags, year rank (V2)"]
    CAL["calendar density per km² (V11)"]
    REG["region ranking (V6)"]
    AOI --> RK --> FILL --> BASE
    BASE --> ANOM
    BASE --> CAL
  end
  LIVE["live: NRT daily tiles, month to date vs archive band (V3, V5)"]
  OUT["outlook: next-month chance per 1° cell, hindcast (V4, V5, V7)"]
  FCD --> AOI
  FCD --> REG
  FCD --> OUT
  BASE --> LIVE
```

The pipeline filters and counts; R, K, the outage fill, the baseline and the anomalies run in
`core/` at query time, so changing them needs no rebuild (`global.json` and `overview.json` are
precomputed with the same `core/` functions and do). The mask runs before binning, so masked records never
reach a tile, and rule P only warns: nothing it flags is removed. Each label names the gate that
accepted the step; no number reaches the app before its gate.

| Step | Code | Gate |
|---|---|---|
| Unit, type 0, binning, dedupe; R and K; baseline | `pipeline/read.js`, `pipeline/bin.js`, `pipeline/dedupe.js`, `core/harmonize.js`, `core/baseline.js` | [V1](gates/V1.md) |
| Worldwide extent, no domain clip | `pipeline/build.js` | [G1](gates/G1.md) |
| Static-source mask | `pipeline/static-mask.js` | [G2](gates/G2.md) |
| Anomaly ranks, flags, year rank | `core/anomaly.js`, `core/partial.js` | [V2](gates/V2.md) |
| Live comparison (Brazil, then worldwide) | `pipeline/live.js`, `pipeline/tile-share.js`, `core/live.js`, `core/tile-share.js` | [V3](gates/V3.md), [V5](gates/V5.md), [V12](gates/V12.md) |
| Outlook and its hindcast | `pipeline/outlook.js`, `core/outlook.js` | [V4](gates/V4.md), [V5](gates/V5.md), [V7](gates/V7.md) |
| Region ranking | `core/regions.js`, `pipeline/overview.js` | [V6](gates/V6.md) |
| NRT splice after the yearly files | `tools/fetch-area.mjs` | [V7](gates/V7.md), [V9](gates/V9.md) |
| S-NPP outage fill (C4) | `core/harmonize.js` | [V8](gates/V8.md) |
| Static-source warning, rule W | `pipeline/masked.js`, `core/masked-share.js` | [V9](gates/V9.md) |
| Persistence warning, rule P | `pipeline/persistent.js`, `core/persistent.js` | [V10](gates/V10.md) |
| Calendar density per km² | `core/aggregate.js` (`areaKm2`), `web/src/view-data.js` | [V11](gates/V11.md) |

The method itself is in [method.md](method.md).

## 8. Module map

```mermaid
flowchart LR
  subgraph WEB["web/"]
    MAIN["src/main.js + components/"]
    DS["src/data-source.js, view-data.js,<br/>live-data.js, hotspots.js"]
    OD["src/outlook-data.js"]
    SWJ["worker.js"] --> SWL["src/sw-lib.js"]
    MAIN --> DS
    MAIN --> OD
  end
  subgraph CORE["core/ (imports nothing outside core)"]
    IDX["index.js: aggregate, harmonize, baseline,<br/>anomaly, calendar, live, csv"]
    SCH["schema.js, grid.js, domain.js, tiles.js"]
    DATA["data/*.json tables"]
  end
  subgraph PIPE["pipeline/"]
    BLD["build.js, live.js, outlook.js, overview.js"]
    PUB["publish.js"]
  end
  subgraph TOOLS["tools/"]
    FETCH["fetch-country, fetch-area"]
    MOCK["mock-data, data-sanity"]
    SERVE["serve, refresh-local"]
  end
  DS --> IDX
  DS --> SCH
  OD --> SCH
  MAIN --> IDX
  DS -.->|"fetch at runtime"| DATA
  BLD --> IDX
  BLD --> SCH
  BLD -.->|"reads"| DATA
  PUB --> SCH
  FETCH --> SCH
  MOCK --> BLD
  MOCK --> SCH
```

`core/` is the shared center: pure functions with no I/O and no imports from the other folders.
`web/` never imports `pipeline/`, and the validators in
`core/schema.js` are the contract between the files the pipeline writes and the files the app
reads. Three modules import `web/`: `pipeline/pages.js` (the data source, `buildResult` and the view
functions, so a fire page shows the app's numbers, section 5.1), `pipeline/page-template.js` and
`pipeline/page-image.js` (names, formats and color bins). `tools/` sits on top (`mock-data.mjs` and `data-sanity.mjs` reuse pipeline modules);
`serve.mjs` and `refresh-local.mjs` import no project code and drive the pipeline as child
processes or serve files.
