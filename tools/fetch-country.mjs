// Downloads the public FIRMS yearly country files listed in docs/data.md into one folder: the yearly
// all-countries zips (48 files, about 9.8 GB), or with --scope brazil the Brazil CSVs.
//   node tools/fetch-country.mjs [--out raw/global|raw/country] [--to 2025|latest] [--scope global|brazil]
// `--to latest` probes FIRMS for the newest year with all three sensors published. The year is the
// only thing written to stdout (progress goes to stderr), so a script can capture it.
// A file already there and not empty is kept, so a local run only fetches what is missing.
import { createWriteStream } from 'node:fs';
import { mkdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const BASE = 'https://firms.modaps.eosdis.nasa.gov/data/country';
const FIRST_YEAR = 2018;
export const SOURCES = [
  { dir: 'modis', from: 2000 },
  { dir: 'viirs-snpp', from: 2012 },
  { dir: 'viirs-jpss1', from: 2018 },
];

/** Every {url, name} up to `to` inclusive (the last year FIRMS publishes as a country file). */
export const countryFiles = (to, scope = 'global') => SOURCES.flatMap(({ dir, from }) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => {
  if (scope === 'global') {
    const name = `${dir}_${from + i}_all_countries.zip`;
    return { url: `${BASE}/zips/${name}`, name };
  }
  const name = `${dir}_${from + i}_Brazil.csv`;
  return { url: `${BASE}/${dir}/${from + i}/${name}`, name };
}));

/** FIRMS answers a not-yet-published year with HTTP 404 (JSON body), checked 2026-12-08 for 2026 and 2027. */
export const latestYear = async ({ scope = 'global', now = new Date(), fetchFn = fetch } = {}) => {
  for (let year = now.getUTCFullYear(); year >= FIRST_YEAR; year--) {
    let all = true;
    for (const { url } of countryFiles(year, scope).filter((f) => f.name.includes(`_${year}_`))) {
      const res = await fetchFn(url, { method: 'HEAD' });
      if (res.status === 404) { all = false; break; }
      if (!res.ok) throw new Error(`fetch-country: probing ${url} answered HTTP ${res.status}`);
    }
    if (all) return year;
  }
  throw new Error(`fetch-country: no year from ${FIRST_YEAR} on is published`);
};

const present = async (p) => (await stat(p).catch(() => null))?.size > 0;

export const fetchAll = async ({ out, to, scope = 'global', fetchFn = fetch, log = console.log }) => {
  await mkdir(out, { recursive: true });
  for (const { url, name } of countryFiles(to, scope)) {
    const dest = join(out, name);
    if (await present(dest)) continue;
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`fetch-country: ${name} answered HTTP ${res.status}`);
    // Written to a .part file first, so an interrupted download is never mistaken for a complete one.
    await pipeline(Readable.fromWeb(res.body), createWriteStream(`${dest}.part`));
    await rename(`${dest}.part`, dest);
    log(`fetch-country: ${name}`);
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, to: { type: 'string', default: 'latest' }, scope: { type: 'string', default: 'global' } } });
  if (!['brazil', 'global'].includes(values.scope)) {
    console.error('fetch-country: --scope must be brazil or global');
    process.exit(2);
  }
  const run = async () => {
    const to = values.to === 'latest' ? await latestYear({ scope: values.scope }) : Number(values.to);
    if (!Number.isInteger(to) || to < FIRST_YEAR) {
      console.error(`fetch-country: --to must be latest or a year from ${FIRST_YEAR} on`);
      process.exit(2);
    }
    await fetchAll({ out: values.out ?? (values.scope === 'brazil' ? 'raw/country' : 'raw/global'), to, scope: values.scope, log: console.error });
    console.log(to);
  };
  run().catch((e) => { console.error(e.message); process.exit(1); });
}
