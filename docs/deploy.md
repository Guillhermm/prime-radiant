# Deploy

"Checked" means read on the linked page or observed on 2026-11-14. "Not checked" means no source confirmed it.

## Production

- URL: https://primeradiant.zenus.systems (custom domain set by the team in the Vercel project). Hosting: Vercel Hobby, Git integration.
- Redeploy: push to `main` (the humans push); Vercel builds and promotes. Previews come from other branches. Nothing in this repo deploys by itself.
- Build: none (`buildCommand: null`, no install step, no dependencies). The deploy uploads `web/` and `core/`.
- Data: `/data/*` is rewritten to the R2 bucket (see "Data hosting (H5)"), so production shows real FIRMS data once the first publish has run. Until then `/data/manifest.json` has nothing behind it and the app shows its load error. The synthetic generator (`npm run mock`) is for local use only; a synthetic manifest still turns on the "Synthetic demo data" band.
- To check in the Vercel dashboard once (not checked): Project, Settings, Build and Deployment, Build Command is not set to `node tools/mock-data.mjs` by hand. `vercel.json` overrides it, but what `null` does there is not documented.

### Security pass, 2026-11-14

Made when production still built synthetic data with the site; the data rows below describe that setup.

Scanned (read-only requests against production, headless Chrome, repo grep):
- Headers: on `/`, a JS file and `/data/manifest.json` every header in the table below is present exactly as in `vercel.json`.
- 404 on `/tools/` (and `serve.mjs`), `/test/`, `/pipeline/`, `/raw/`, `/fixtures/`, `/docs/`, `/package.json`, `*.test.js`, `/.vercelignore`, `/.git/config`, `/.env`, `/README.md`.
- 200, expected and harmless: `/tools/mock-data.mjs` (uploaded on purpose so the build can run; synthetic generator, no secrets), `/vercel.json` (the header config, public anyway).
- Headless Chrome at 1440 and 400 px, `/` and `/web/?preview=1#live`, service worker active: 0 CSP violations, 0 console errors, 0 exceptions. Not exercised: the map picker (OSM tiles), because it does not render in that flow.
- Secrets: grep of the repo (`key`, `secret`, `token`, `password`, `MAP_KEY`, 32-hex strings, private-key headers) found only `MAP_KEY` names in docs and tests with a fake test key; none of the fetched JS files match; no `.env*`, `.pem` or `.key` file is tracked.
- `npm audit` does not apply: `package.json` has no dependencies and there is no lockfile, so there is nothing to audit. Vendored code is checked another way (below).
- Vendored dependencies, scanned 2026-12-08: the OSV (Open Source Vulnerabilities) API `POST https://api.osv.dev/v1/query` returned `{}` (no advisories) for `leaflet` 1.9.4 (version from the banner and `version="1.9.4"` in `leaflet.js`; 1.9.4 is also the registry's `latest`), `@fontsource/fira-sans` 5.3.0 and `@fontsource/fira-code` 5.3.0, all npm. The GitHub advisory database, searched on the web (the API was rate limited), lists nothing for `leaflet` itself, only a 2020 report on the unrelated plugin `leaflet-gpx`. Integrity: the registry tarballs were re-downloaded keyless; the Leaflet files and the six `.woff2` files match the vendored bytes (sha256), and the tarball sha256 values equal those recorded in `docs/ux.md` 5.6 and 8. Result: no advisory applies, so there is no usage question.
- Repeatable check: `test/integration/vendor-integrity.test.js` pins the sha256 of every vendored file and the Leaflet banner version; no network. After updating a vendored file, change the hash there and in `docs/ux.md`. Rerun the OSV query by hand when bumping a version or before a release (not automated: the suite has no network).
- `access-control-allow-origin: *` appears on static responses. It is not in `vercel.json`, so it comes from the Vercel platform; its default for static files was observed, not read in the docs. It only lets other origins read public files with `fetch`; the files are already public and carry no credentials, so it is left as is. `Cross-Origin-Resource-Policy: same-origin` still stops other sites embedding them as no-cors subresources.

Not checked: Hobby WAF rate limits; HSTS preload submission (the header has `preload`, the domain is not submitted).

## Search, share previews and analytics

- `web/index.html` carries the title, meta description, canonical URL, Open Graph and X (Twitter) tags and a schema.org `WebApplication` block in JSON-LD. No `Dataset` entry: the app has no downloadable data file, only CSV aggregates per area, and the FIRMS data is NASA's. The `<noscript>` block repeats the description for crawlers and visitors without JavaScript. `test/integration/seo.test.js` keeps canonical, `og:url`, JSON-LD and sitemap on the same URL.
- `web/robots.txt` and `web/sitemap.xml` are served at the root by the rewrite in `vercel.json`. The app is one page with hash routes, so the sitemap lists `/` only; update its `lastmod` when the page changes in a way search results should pick up.
- `web/og-image.png` (1200x630) is the link preview, rendered by `node tools/icons.mjs` from the mark and the Fira Sans files; rerun it when the copy in `ogHtml` changes.
- Vercel Web Analytics (enabled in the dashboard) loads `/_vercel/insights/script.js`, a same-origin path Vercel adds to each deployment once analytics is on, so the CSP stays at `'self'`. The `@vercel/analytics` npm package is not used: it targets frameworks with a bundler, and this app ships no dependencies. `tools/serve.mjs` answers that path with an empty script, so local runs and tests stay quiet. Not checked until the first deploy after enabling: that the script answers 200 and page views reach the dashboard (`/_vercel/insights/script.js` returned 404 on 2026-12-07, before that deploy). Hash changes (`#view=...`) are not documented by Vercel as separate page views.

## Static site and headers (M0-K6)

`vercel.json` serves the repo root (`outputDirectory: "."`), because the app imports `../../core/`. There is no build step. `.vercelignore` is an allowlist (`/*`, then `!/web`, `!/core`, `!/vercel.json`, then `*.test.js`), so `raw/`, `data/`, `pipeline/`, `tools/`, `fixtures/`, `test/`, `docs/` and the test files are not uploaded. `data/` must stay out: Vercel gives the filesystem precedence over rewrites, so a deployed `data/` would shadow the R2 rewrite. `tools/serve.mjs` serves the local `data/` where `vercel.json` rewrites `/data/` to R2, so local runs and the end-to-end tests keep using local files. The app is served at `/`: rewrites map `/` and `/index.html` to `web/index.html`, `/sw.js` to `web/worker.js`, `/manifest.webmanifest`, `/theme-init.js`, `/robots.txt`, `/sitemap.xml` and `/og-image.png` to their `web/` files and `/src/`, `/styles/`, `/fonts/`, `/icons/`, `/vendor/` to the same folders under `web/`; `/core/` is already at the root, so the `../../core/` imports resolve. Old `/web/...` URLs redirect (307, query kept) to the same path without `/web`; `/web/sw.js` is deliberately not redirected (see Migration from /web/ below). The security headers apply to every path but `/sitemap.xml`, which has its own rule with the same headers and a CSP of `default-src 'none'; style-src 'unsafe-inline'; img-src data:`: the browser's XML viewer styles its tree inline, and the site CSP would show the sitemap as run-together text. Two rules never match one path, because Vercel does not document which value wins when they do. `test/integration/headers.test.js` asserts the config; `tools/serve.mjs` mirrors it (allowlist, redirects, rewrites, headers) for `npm run serve` (127.0.0.1:8433) and the end-to-end tests. Consequence: `?fixtures=1` works locally only, not on the deployed site.

Checked on production before the R2 switch: `.vercelignore` re-inclusion works (the 404 list is in the Security pass).

| Header | Value | Note |
|---|---|---|
| Content-Security-Policy | `default-src 'self'` plus `img-src` tiles, `connect-src 'self'`, `frame-ancestors 'none'` | See placeholders below |
| Strict-Transport-Security | `max-age=63072000; includeSubDomains; preload` | Drop `preload` if the domain is not meant for the preload list |
| X-Content-Type-Options | `nosniff` | |
| Referrer-Policy | `strict-origin-when-cross-origin` | Must not be stricter: OSM requires the Referer |
| Permissions-Policy | camera, microphone, geolocation, payment, usb disabled | |

CSP placeholders to change when decided:
- `img-src`: `https://tile.openstreetmap.org` is the OpenStreetMap tile host (M0-G4, used by the map picker). The bare host is needed because tiles are requested without a subdomain; replace it if the basemap changes.
- `connect-src`: `'self'` only. Tiles come from R2 through the same-origin `/data/` rewrite, so the bucket host is not listed.
- `font-src 'self'`: Fira Sans and Fira Code are self-hosted in `web/fonts/` (source and checksums in `docs/ux.md` 5.6); no font CDN is contacted.
- `style-src 'self'`: Leaflet sets styles through `element.style`, which CSP allows; if the app injects `<style>` or `style=""` attributes, this must be revisited.

Checked: vercel.json shape (`$schema`, `headers[].source`, `headers[].headers[]` key/value, `outputDirectory` string or null, `framework: null` for "Other") against https://vercel.com/docs/project-configuration/vercel-json (page last updated per docs index 2026-08-25 on https://vercel.com/docs/project-configuration).
Headers were observed with `curl -I` on production on 2026-11-14 (see Security pass), before the R2 switch.

## H5 research

Vercel Hobby limits ([limits](https://vercel.com/docs/limits), last updated 2026-09-16):
- Checked: CLI static file uploads, max source size 100 MB on Hobby (1 GB Pro). Over the limit the deployment fails.
- Checked: max 15,000 source files per CLI deployment; more requires `vercel deploy --archive=tgz`.
- Checked: no upper limit on build output files, but 100,000+ slow builds (45 minute build cap).
- Conflict, not resolved: the changelog "[CLI deployment limits removed](https://vercel.com/changelog/cli-deployment-limits-removed)" says CLI-specific limits were removed without listing which, while the limits page still shows 100 MB. Treat 100 MB as binding until a test deploy proves otherwise.
- Not checked: Hobby bandwidth and per-file size caps for static output.

Ignore handling for `vercel deploy`:
- Checked: `.vercelignore` is honored ([doc](https://vercel.com/docs/deployments/vercel-ignore)); `/*` plus `!` entries gives an allowlist.
- Checked: [build-features](https://vercel.com/docs/builds/build-features) lists `.gitignore` itself among files never uploaded. That is the file being skipped, not proof its patterns are applied.
- Not checked: whether the CLI applies `.gitignore` patterns. No doc says so. Safe path: create `.vercelignore` explicitly, and note `data/` (gitignored tiles) must be uploaded, so an ignore file that excludes it would break option (a). Do not rely on `.gitignore` either way; verify with `vercel deploy` on a preview and the file list in the deployment's `/_src`.

Cloudflare R2 ([pricing](https://developers.cloudflare.com/r2/pricing/)):
- Checked: free per month: 10 GB-month Standard storage, 1 million Class A ops, 10 million Class B ops (reads such as GetObject), egress free. Infrequent Access storage is not free.
- Checked: CORS via dashboard bucket Settings or `npx wrangler r2 bucket cors set <bucket> --file cors.json` ([doc](https://developers.cloudflare.com/r2/buckets/cors/)). Wrangler format: `{"rules":[{"allowed":{"origins":["https://app.example"],"methods":["GET"]}}]}`. Custom domains return CORS headers automatically once a policy exists; browsers must send an `Origin` header.
- Not checked: CORS on the public `r2.dev` URL (the page does not mention it; whether `r2.dev` is rate limited was also not read).

Decision H5: Cloudflare R2, decided by the humans on 2026-11-15. See "Data hosting (H5)".

## Data hosting (H5)

Status: live. `pipeline/publish.js` and the publish workflow are unit tested with a stubbed `fetch`. The first publish ran by hand on 2026-11-15 (`20261115`, 36 files verified); the workflow has not run yet, it is manual and the data has not changed since.

- Bucket `prime-radiant-data`, Standard storage, location ENAM. CORS allows GET and HEAD from `https://primeradiant.zenus.systems` and `http://127.0.0.1:8433` (not needed by the rewrite, kept for direct use). A lifecycle rule aborts incomplete multipart uploads after 1 day.
- Custom domain `https://data.primeradiantdata.com` on its own Cloudflare zone. Certificate active since 2026-11-15.
- Layout: `v/{dataVersion}/manifest.json`, `v/{dataVersion}/domain.json`, `v/{dataVersion}/tiles/0.1/*.json`, `v/{dataVersion}/tiles/1/*.json`, `v/{dataVersion}/tiles/0.1/x{tx}y{ty}/{k}.json` (1 deg chunks of the fine level, see `docs/data.md`), `v/{dataVersion}/overview.json`, `v/{dataVersion}/places.json` and `v/{dataVersion}/global.json` (from the first publish that includes them), all `Cache-Control: public, max-age=31536000, immutable`; the root `manifest.json` (`public, max-age=300`) is a copy of the live version's manifest. Its `base_url` is `data/v/{dataVersion}/`, resolved by `web/src/data-source.js` against the site root, so it stays relative.
- Serving: `vercel.json` rewrites `/data/:path*` to `https://data.primeradiantdata.com/:path*`. The app keeps fetching same-origin `/data/`, so CSP, CORS and the service worker (which caches only same-origin `data/`) are unchanged. Chosen over a direct fetch with `connect-src https://data.primeradiantdata.com` for that reason: a direct fetch would also lose offline tiles. Its cost: tile bytes count against Vercel's Fast Data Transfer (100 GB a month on Hobby, [limits](https://vercel.com/docs/limits)) instead of R2's free egress, and a proxied request times out after 30 s. If traffic ever nears the cap, switch to the direct fetch.
- Checked on [Rewrites](https://vercel.com/docs/routing/rewrites): external rewrites forward to an outside origin, and Vercel honors upstream `cache-control` on them by default for projects created on or after 2026-04-06 (older projects need `x-vercel-enable-rewrite-caching`; this project's creation date is not checked). The page names no plan restriction. Checked on [vercel.json](https://vercel.com/docs/project-configuration/vercel-json): "precedence is given to the filesystem prior to rewrites being applied". Not checked: a Hobby-specific statement on external rewrites (none found either way).
- Publish op counts: a global build had 427 fine and 427 coarse tiles plus a few JSON files, about 860 PUTs; the chunks add one PUT each, about 17,213 more (counted from production's 1 deg tiles, 2026-12-08), so about 18,100 PUTs per version (Class A, free tier 1 million a month), plus about 19 list calls of 1,000 keys to list the version back. Not measured on a real publish.
- Publish: `node pipeline/publish.js --in <build dir>` with `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` in the environment. It validates every file with `core/schema.js` (any error aborts before the first request), uploads to `v/{dataVersion}/`, lists the prefix back and aborts if a key is missing, then writes `versions.json` (see `docs/data.md`), then the root manifest. After the switch it keeps only the new and the previous archive version (`KEEP_ARCHIVE_VERSIONS` = 2, about 1.2 GB) and deletes older ones; `live/v/*` also keeps two. Older versions are not reachable: a researcher keeps the exported CSV or PNG, which carries the data version, and `versions.json` lists only the two versions kept, with what each held. A version whose `v/{dataVersion}/manifest.json` is already in the bucket is refused, because its files are cached as immutable; leftovers of a failed upload (no versioned manifest yet) are overwritten. The workflow names each build by its UTC time (`YYYYMMDDHHMM`). Every request times out after 60 s and is retried up to 3 times (1, 2 and 4 s apart) on a 5xx, a 429 or a dropped connection, never on another 4xx; uploads run 6 at a time. `--dry-run` validates and lists the keys without credentials or requests. Logs carry keys and counts only.
- Workflow `.github/workflows/publish-data.yml` (monthly, cron `0 3 2 * *`, and `workflow_dispatch` with input `extent`, default `global`): `global` first frees runner disk (`/usr/share/dotnet`, `/usr/local/lib/android`, `/opt/ghc`, `/opt/hostedtoolcache`, `/usr/share/swift`, `/usr/local/share/boost`, `/usr/local/julia*`; the step prints `df` and `du` before and after, and the paths are the ones of the Ubuntu runner image, not checked locally), then downloads the all-countries zips up to the newest year FIRMS has published (48 files, about 9.8 GB, while 2025 is the newest) with `tools/fetch-country.mjs --scope global --to latest`, which probes FIRMS with HEAD requests (an unpublished year answers HTTP 404; checked 2026-12-08 for 2026 and 2027) and prints the year Y, then everything after the zips from the FIRMS area API for the whole world with `tools/fetch-area.mjs --world --from <Y+1>-01-01 --to <last day of the previous month> --out raw/area`, skipped with a log line when that window is empty, i.e. the zips already reach the last complete month (secret `MAP_KEY`; about 200 requests, 36,000 transactions against 5,000 per 10 minutes per key, so 70 to 80 minutes; the tool reads `/mapserver/mapkey_status` before each request and waits when the window would overflow), and the Natural Earth admin-1 file (sha256 checked). It builds with `--in raw/global --in raw/area --products raw/area/products.json` (the last two only when the area step ran) and no clip, plus `--hotspots-month` set to the last complete month (both extents, so the hotspot export spills only that month), deletes the inputs, runs `node --test`, publishes. Expected peak disk: 9.8 GB zips + 4.6 GB 2026 CSVs + the build output, about 15 GB, against 14 GB free before the cleanup and roughly 30 GB or more after it (to be confirmed from the `df` lines of the first run). `brazil` downloads the 48 Brazil CSVs (about 3 GB), no 2026, and builds with `--domain pipeline/domain/brazil.geojson --admin1 pipeline/domain/brazil-admin1.geojson`. No year is written in the workflow: when FIRMS publishes the next yearly zips, the next run takes them and the area window shrinks. Cost when a zip is late: a world day of one product is 36 transactions (3 products), so about 108 per day and 3,300 per month; a window of 14 months (January of Y+1 through the following February) is about 425 days, 46,000 transactions, which at 5,000 per 10 minutes is about 1.5 hours of pacing plus download time, and the 330-minute timeout is the limit to watch beyond roughly 24 months. Every run refetches the area window (a fresh runner keeps nothing). Local refresh keeps its own `raw/area-2026` path and `AREA_FROM` (`tools/refresh-local.mjs`, Brazil only), which still need the same change. Timeout 330 minutes; the private-repo runner has 2 CPUs, 8 GB of RAM and 14 GB of SSD ([GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners), read 2026-11-15). The first global run published `202611151751` on 2026-11-15 (409 coarse tiles; gate G1); the first masked one `202611152226` (gate G2), which pruned the Brazil-only `20261115` (both have since been pruned: they return 404). Actions are pinned to commit SHAs; one run at a time, never cancelled midway. The `outlook` workflow also starts when a `publish-data` run succeeds (`workflow_run`), rather than being a step of this job: it keeps its own timeout, concurrency group and failure isolation, so a failed outlook never marks a published archive as failed, and it needs no second copy of its steps. Its own monthly cron (the 3rd) stays as a fallback. A `workflow_run` trigger only fires from the default branch. Secret to add: `MAP_KEY` (the FIRMS key).
- Secrets: the four `R2_*` values live only in GitHub Actions repository secrets and in a local, gitignored `.env` for a manual publish (`.env.example` lists the names; run `node --env-file=.env pipeline/publish.js --in <build dir>`). The S3 keys are an R2 API token with Object Read and Write on this bucket only. `.env` holds `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for bucket administration; neither is used by the publish.
- Compression (found 2026-11-15): Cloudflare compresses the bucket's JSON with zstd for clients that accept it, and the Vercel cache for the `/data/` rewrite does not vary on `Accept-Encoding`. Once a zstd copy is cached, every client gets it, including the ones that cannot decode it (Safari through 18.7 on iOS, per [caniuse](https://caniuse.com/zstd)). Seen on the root `manifest.json`: `content-encoding: zstd` returned to a request that accepted only gzip. Fixed the same day: a Cloudflare compression rule (zone phase `http_response_compression`) on `data.primeradiantdata.com` allows gzip only, so every copy Vercel caches is one all browsers decode. Checked after the change: the root manifest, `domain.json` and all 34 tiles answer gzip through `/data/` from the São Paulo edge; other Vercel regions not checked, a redeploy drops any zstd copy left there. The admin token needs Zone, Response Compression, Edit for this rule.
- Rollout order for the 1 deg chunks: publish data that has both formats first (the 10 deg fine tiles and the chunks, manifest with `chunks: {deg: 1}`), then deploy the app that reads chunks. An app that reads chunks needs the manifest's `chunks` to use them: with an older manifest (data published before the chunks, or a rollback to it) it reads whole fine tiles, so either order of rollback is safe while the fine tiles are still published. Dropping the 10 deg fine tiles from the build is a later step, after the chunk-reading app has been live for one publish. The shell files changed (`web/src/data-source.js`), `CACHE_VERSION` was `v49` then (`v54` now); `/data/` chunk URLs are network-first in the service worker like every data file.
- Roll back: `node pipeline/publish.js --rollback <dataVersion>` copies `v/{dataVersion}/manifest.json` to the root. Only the previous version is still in the bucket, so it is the only possible target. Browsers and Vercel see the change within the root manifest's 5 minutes.

- Storage: a global archive version is about 0.61 GB (measured on `202612080210`), so the two kept versions take about 1.2 GB of R2's 10 GB free tier ([R2 pricing](https://developers.cloudflare.com/r2/pricing/)). Extra manual dispatches do not add up: each publish prunes back to two.
- Delete a version by hand (the publish already keeps only two): never the live one (read the root `manifest.json`, `dataVersion`). If a version is cited, keep it. Otherwise delete every key under `v/{dataVersion}/` (Cloudflare dashboard, R2, bucket, Objects, or `wrangler r2 object delete <bucket>/<key>` per key, or an S3 client with the bucket's token), then remove its entry from `versions.json` and upload the file again (`application/json`, `cache-control: public, max-age=300`). The next publish drops index entries whose version is no longer in the bucket.

### Empty cached data bodies (2026-12-08)

One chunk (`tiles/0.1/x11y8/13.json`) was served as HTTP 200 with `content-encoding: gzip`, `x-vercel-cache: HIT` and a 0-byte body, while the same URL with a query string returned the full object. The object in R2 was intact, and `immutable, 1 year` made the Vercel edge (and any browser that got it) keep the empty body. Cause: not proven. `pipeline/publish.js` uploads plain JSON (`content-type` and `cache-control` only, no `content-encoding`); the gzip comes from Cloudflare in front of R2, and Vercel's `/data/*` rewrite caches the proxied response. The edge also serves the cached gzip bytes to clients that send no `Accept-Encoding`, so its cache entry does not vary by encoding; one bad compressed response is then kept. No safe config change was found, so the fixes are defensive:

- `web/src/data-source.js` refetches a data file once (`?r=<time>`, `cache: 'no-store'`) when its body is empty, not JSON or fails validation, then fails with the file's URL in the error (shown as "File: ..." in the error state). A 404 or a network error is not retried and is never turned into zeros.
- `node tools/check-data.mjs [--site URL] [--concurrency 4]` GETs every object of the live version through the public site (version manifest, the files next to the tiles, every 1 deg tile, every chunk the 1 deg rows list, the outlook manifests, report and tiles) and exits 1 on any non-200 or unparseable body. Run it after each publish (about 18,300 objects, about 10 minutes at concurrency 4). It does not cover regions or hotspot tiles.
- To clear a bad edge entry now: Vercel project, Settings, Caches, Purge CDN cache. Browsers that already hold the empty body stay broken until they run the new app (shell cache `v53` or later).

## Live data (M3-K2)

- Layout in the same bucket: `live/v/{fetched}/manifest.json`, `live/v/{fetched}/domain.json` (Brazil-only builds) or
  `share-domain.json` (worldwide builds), `live/v/{fetched}/tiles/0.1/*.json`
  (immutable, `{fetched}` is `fetched_at` as digits) and the root `live/manifest.json` (`max-age=300`, `base_url`
  `data/live/v/{fetched}/`). The app reads `/data/live/manifest.json` through the same `/data/` rewrite.
- `node pipeline/publish.js --live --in <dir>` validates the live manifest and tiles, uploads, lists them back, writes the root
  manifest, then prunes every live version but the new one and the previous one. A version already published is refused.
- `.github/workflows/live.yml` (daily cron and `workflow_dispatch`) uses the four `R2_*` secrets; a failed step publishes
  nothing, so the app keeps the last live data and shows it as unavailable after 48 hours.

## Monthly outlook

- `.github/workflows/outlook.yml` (monthly cron on the 3rd, and `workflow_dispatch`) downloads the published archive build (`manifest.json` and `tiles/1/`) and the published live data, runs `node pipeline/outlook.js`, and publishes only when the manifest's `mode` is `forecast`; a `hindcast` is logged and skipped. Active since the push of 2026-12-07. It publishes nothing while the published archive build ends in 2025-12: checked on 2026-12-07 against production data, the run takes about 13 minutes and 1.8 GB and yields a forecast for 2026-12 with no tiles, because no cell has the 2026 months the model needs (the live data starts in November). The step skips an outlook with no tiles, and `publish.js --outlook` refuses one. A global outlook in production needs a global 2026 archive build and a science gate on the global model (gates V4, V5 and V7 checked Brazil). Not verified: the download step and a first scheduled run.
- `node pipeline/publish.js --outlook --in <dir> [--dry-run]` uploads `manifest.json`, `report.json`, `tiles/` and `hindcast/` to `outlook/` in the bucket (the layout the app reads as `data/outlook/`, `max-age=300`), writes the manifest last after listing the files back, and removes keys of the previous outlook that are gone. It refuses any mode but `forecast`. The app shows the Outlook tab when `/data/outlook/report.json` answers at start, and fetches the tiles at idle or when the tab opens, so production has no tab until a forecast is published. The local refresh (below) builds a Brazil-only outlook from the local 2026 build; production is global, so that outlook is not published there.

## Local refresh (launchd)

`tools/refresh-local.mjs` keeps `data/live` and `data/outlook` current on one machine without publishing anything. Daily it downloads the NOAA-20 NRT 7-day file and runs `pipeline/live.js` and `pipeline/live-merge.js` (Brazil only, or with the static mask when `raw/static-mask.json` exists). From the 2nd of a month on, when `data/outlook` was issued in an earlier month, it runs three steps in order:

1. `tools/fetch-area.mjs --from 2026-01-01 --to <last day of the previous month>` extends `raw/area-2026` (needs `MAP_KEY` in `.env`; see `docs/data.md`). Days that FIRMS now has as standard processing (SP) replace their near-real-time (NRT) files.
2. `pipeline/build.js` rebuilds `raw/build-brazil-2026` from `raw/country` and `raw/area-2026`, with `--products` so the manifest carries `nrt_months`.
3. `pipeline/outlook.js --data raw/build-brazil-2026 --live data/live --out data/outlook`.

Each step writes to a temporary folder that replaces the old one only on success. A failed gap fill or build skips the outlook, so it is never rebuilt on a stale build; the next daily run tries again. Log: `logs/refresh-local.log` (gitignored). `--force-outlook` runs the monthly steps regardless. A full monthly run took 22 minutes and 690 MB on a MacBook Air (`docs/data.md`).

Install:

```sh
REPO=~/projects/nasa-challenge-2026/prime-radiant
mkdir -p "$REPO/logs" ~/Library/LaunchAgents
sed -e "s#__REPO__#$REPO#g" -e "s#__NODE__#$(command -v node)#" \
  "$REPO/tools/launchd/systems.zenus.prime-radiant.refresh.plist" > ~/Library/LaunchAgents/systems.zenus.prime-radiant.refresh.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/systems.zenus.prime-radiant.refresh.plist
launchctl kickstart "gui/$(id -u)/systems.zenus.prime-radiant.refresh"   # optional first run
```

Uninstall:

```sh
launchctl bootout "gui/$(id -u)/systems.zenus.prime-radiant.refresh"
rm ~/Library/LaunchAgents/systems.zenus.prime-radiant.refresh.plist
```

It runs daily at 09:30; a run missed while the Mac sleeps happens at wake. Not verified: the plist was linted with `plutil`, never loaded.

## PWA, service worker and extra headers (round 2)

Status: built, tested locally and observed on production (service worker active, no console errors). Production origin is `https://primeradiant.zenus.systems`; all paths are relative, so localhost works unchanged.

- Manifest `web/manifest.webmanifest`: `id` `/prime-radiant` (resolved against the origin, stable and unique to this app), `start_url` and `scope` `./` (the site root, since the manifest is served at `/manifest.webmanifest`), standalone, colors from `tokens.css`. Icons: `icons/mark.svg` (the flame on transparency, also the favicon) plus PNGs 192, 512, 512 maskable and `apple-touch-icon.png` in `web/icons/`, generated by `node tools/icons.mjs` (headless Chrome).
- Service worker `web/worker.js`, served at `/sw.js` (module worker, scope `/`, so no `Service-Worker-Allowed` header). Pure logic in `web/src/sw-lib.js`: the shell is precached (`SHELL_FILES`, including `core/`, fonts and Leaflet) and served from cache while refreshed in the background; `data/` and `fixtures/` are network-first with a cache fallback; only a complete same-origin 200 is stored (never a 206, opaque or error response), and a failed `Cache.put` (a body stream cut off mid-write, a large tile, the page leaving) is swallowed so the page still gets its response (`networkFirst`, `shellResponse`, `putQuietly`); `data/**/hotspots/` (the raw-row export, large one-off downloads) is left to the browser and never stored; other origins (OSM tiles) are left to the browser. Old `pr-*` caches are deleted on activate. A new worker waits; the page shows "A new version is ready" and reloads after the user accepts. Bump `CACHE_VERSION` whenever a shell file changes; a unit test fails if a runtime file is missing from `SHELL_FILES`.
- Headers added: `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `X-Frame-Options: DENY` (legacy of `frame-ancestors 'none'`), `manifest-src 'self'`, `worker-src 'self'`, more `Permissions-Policy` features.
- CSV formula injection: `core/csv.js` prefixes every text field starting with `= + - @` (tab, CR) with an apostrophe; numbers stay numeric. The web export calls core's `toCsv` and adds nothing but the synthetic first line.
- Not checked: COOP/CORP effects on the OSM tile images (CORP governs responses we serve, not tiles we load; checked only that the local suite stays green).

## Migration from /web/

The app used to live at `/web/`, with a service worker (scope `/web/`) that serves the cached shell, so a plain redirect would never be seen by installed copies. `web/sw.js` is now a legacy worker: browsers re-check the registered script URL `/web/sw.js` on every navigation inside `/web/`, so it replaces the old worker, deletes every `pr-*` cache, unregisters itself and navigates open windows to the same URL under `/`. Keep it (and keep `/web/sw.js` out of `vercel.json` redirects) for as long as old installs may exist; there is no expiry date, it is a few lines and costs nothing. New visitors register `/sw.js` (scope `/`), whose activate step also deletes caches left by the old worker. The manifest keeps `id` `/prime-radiant`, so an installed PWA is the same app; its `start_url`/`scope` move to `/` when the browser refreshes the manifest (Chrome does this on its own schedule, some platforms need a reinstall). Until then a launch of the old icon opens `/web/`, lands on `/` through the worker or the redirect, and works.
