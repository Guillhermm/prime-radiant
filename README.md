# Prime Radiant

A web app that harmonizes MODIS and VIIRS active-fire detections from NASA FIRMS into one
burning-activity calendar per area. Built for the NASA Space Apps Challenge 2026, challenge
"Harmonization of MODIS and VIIRS Hot Spots".

## Status

Web app (Guilherme's track), served on real FIRMS data in production (synthetic and fixture data stay for local work and tests), redesigned to design 3: first-run screen that suggests the hottest 1° area and offers the top hotspots as examples, a place picker (heat map of the newest full VIIRS year and ranked hotspots from `overview.json`), latest-month verdict with the Radiant (a polar year-by-month view), calendar grid with year totals and a median row, selected-month panel (docked on desktop, sheet on phone), area and period chips, caveats, an About drawer on the method, an Export menu (CSV of the numbers on screen, or a PNG image of the calendar), plus the Sensors, Anomalies and Live tabs. The numbers come from `core/` (Kaue's track): fire-cell-days per month, worldwide, MODIS scaled to VIIRS-equivalent with the ratio R and NOAA-20 continuing S-NPP with K, and the median baseline, all accepted at science gate V1 ([docs/gates/V1.md](docs/gates/V1.md)). Every view is on. Anomalies shows core's percentile ranks, flags, flagged periods and year rank, accepted at science gate V2 ([docs/gates/V2.md](docs/gates/V2.md)). Live compares this month so far (NOAA-20 near-real-time detections scaled to S-NPP with K) with the same days of earlier VIIRS-era years, accepted with caveats at gate V3 ([docs/gates/V3.md](docs/gates/V3.md)); live data covers the world, and from day 10 the month so far is compared with the area's usual timing where gate V12 B allows it ([docs/gates/V12.md](docs/gates/V12.md), below 50°N and outside onset months, accepted with caveats), with a running total otherwise; on synthetic data it shows placeholder numbers tagged Preview. Comparisons with the median (delta, rank, typical year) keep a Preview tag; V1 did not cover them. On a build clipped to a domain, an area outside it shows an outside-domain state, never zeros.

Deployed at https://primeradiant.zenus.systems (Vercel, from `main`; see [docs/deploy.md](docs/deploy.md)). Production reads its data from a Cloudflare R2 bucket through `/data/`, filled by the manual `publish-data` workflow (FIRMS download, build, tests, publish). The first publish (data version `20261115`, Brazil, 2000-11 to 2025-12) ran on 2026-11-15; nothing synthetic is deployed any more. The workflow now builds the whole world by default (FIRMS all-countries zips, `docs/data.md`, "Global build") and drops gas flares and other static heat sources with a mask (gate G2, [docs/gates/G2.md](docs/gates/G2.md)); the first global publish (data version `202611151751`) ran on 2026-11-15; its science check, gate G1 ([docs/gates/G1.md](docs/gates/G1.md)), accepted it with caveats except the type filter; the masked publish `202611152226` (2026-11-15) fixed that, and the app shows the global caveats without a preliminary tag. Live data comes from the daily `live` workflow (NOAA-20 NRT 7-day file, keyless, merged into a rolling record and published to R2 under `live/`). There is no live proxy: the app calls no keyed endpoint. Demo walkthrough: [docs/demo.md](docs/demo.md). Plan: [docs/roadmap.md](docs/roadmap.md). Architecture: [docs/architecture.md](docs/architecture.md). Where each method works and is validated: [docs/validation.md](docs/validation.md).

| Product line | Status |
|---|---|
| A. Burning calendar per area | built: core's counts, harmonization and median baseline (gate V1); published to R2 and served in production |
| B. Sensor comparison (MODIS, S-NPP, NOAA-20, harmonized) | built: core's R and K, validated at gate V1, applied to the harmonized series |
| C. Anomalies against a multi-year baseline | built on real data: core's ranks, flags, flagged periods and year rank (gate V2) |
| D. Live season from near-real-time data | Built: daily NRT job, Live view on real data worldwide; the month in progress is compared where its usual timing is known (gates V3, V5, V12 B, accepted with caveats) |

## Run

Requires Node.js 22 or later. Locally the app reads the gitignored `data/`. Fill it with synthetic demo data (fire on six continents, about 25 MB, labeled "Synthetic demo data" in the app), or with a real build (the worldwide build in `docs/data.md`, about 10 GB of downloads; the optional Brazil build is `node tools/fetch-country.mjs --scope brazil`, then `node pipeline/build.js --in raw/country --out data --domain pipeline/domain/brazil.geojson --admin1 pipeline/domain/brazil-admin1.geojson`, about 3 GB):

```sh
npm run mock && npm run serve
```

Then open the address `serve` prints (the app is served at `/`, as in production). `/?fixtures=1` loads the tiny test fixtures instead.

Fire pages per country and state (`pipeline/pages.js`, served at `/fires/`): built, not yet published ([docs/deploy.md](docs/deploy.md), "Fire pages").

## Run the tests

Requires Node.js 22 or later. There is nothing to install.

```sh
node --test
```

## Data

NASA FIRMS (Fire Information for Resource Management System) active-fire products, MODIS
Collection 6.1 and VIIRS 375 m. The FIRMS and LANCE acknowledgment, the algorithm papers and the
product DOIs are in `core/citation.js` and `docs/data.md`; the app shows them in the About drawer
and in every export.

## Cite

`CITATION.cff` holds the software citation (GitHub shows it as "Cite this repository"). Each GitHub
release is archived on Zenodo, which mints a DOI per version and one concept DOI for all versions
Concept DOI, for all versions: [10.5281/zenodo.25025957](https://doi.org/10.5281/zenodo.25025957). The app shows it in the About drawer, the footer and every CSV header. The archive is the repository at the release tag: code, method and validation docs (`docs/`) and the small test fixtures. The FIRMS-derived data is not in it: it is rebuilt from FIRMS by the pipeline and served under `/data/`, and each export names its data version. Cite the NASA FIRMS data as well.
