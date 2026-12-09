// Local refresh of data/live (daily, the same steps live.yml runs in CI) and, monthly, the gap fill
// after the yearly country files, the build on top of it and data/outlook. The scope is worldwide
// unless --scope brazil asks for the Brazil build.
//   node tools/refresh-local.mjs [--scope global|brazil] [--force-outlook]
// Meant for launchd (tools/launchd, docs/deploy.md). Logs to logs/refresh-local.log (gitignored).
// Nothing here publishes or touches R2.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const NRT_URL = 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Global_7d.csv';

/** True from the 2nd of the month on, when data/outlook was issued in an earlier month (or is missing). */
export const outlookDue = (now, issuedAt) => {
  if (now.getDate() < 2) return false;
  if (!issuedAt) return true;
  const d = new Date(issuedAt);
  if (Number.isNaN(d.getTime())) return true;
  return d.getFullYear() * 12 + d.getMonth() < now.getFullYear() * 12 + now.getMonth();
};

export const issuedAtOf = (outlookDir) => {
  try { return JSON.parse(fs.readFileSync(path.join(outlookDir, 'manifest.json'), 'utf8')).issued_at ?? null; } catch { return null; }
};

/** The node argument lists for the live build and merge, as live.yml runs them (needs the static mask). */
export const liveCommands = ({ mask, maskVersion, prevExists = false }) => [
  ['pipeline/live.js', '--in', 'raw/nrt', '--out', 'raw/live-new', '--mask', mask, '--mask-version', maskVersion],
  ['pipeline/live-merge.js', ...(prevExists ? ['--prev', 'data/live'] : []), '--next', 'raw/live-new', '--out', 'raw/live-merged'],
];

/** The Brazil scope: country CSVs fetched by hand, the area API from 2026 on. */
export const AREA_FROM = '2026-01-01';
export const buildDir = (scope) => (scope === 'brazil' ? 'raw/build-brazil-2026' : 'raw/build-global');

export const ADMIN1_URL = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_10m_admin_1_states_provinces.geojson';
export const ADMIN1_SHA256 = '22d0e3ad85eb3e27f17cabf8ba2d50e554fbc27a87796ff891d958185da62fb5';

/** Last day of the month before `now`, local time, as YYYY-MM-DD. */
export const previousMonthEnd = (now) => {
  const d = new Date(now.getFullYear(), now.getMonth(), 0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** The all-countries zips up to the newest year FIRMS has published; the year is the command's stdout. */
export const countryCommand = () => ['tools/fetch-country.mjs', '--scope', 'global', '--out', 'raw/global', '--to', 'latest'];

/** The area API gap fill, or null when the zips already reach the end of last month. */
export const areaCommand = (now, scope, zipYear) => {
  const to = previousMonthEnd(now);
  if (scope === 'brazil') return ['tools/fetch-area.mjs', '--brazil', '--from', AREA_FROM, '--to', to, '--out', 'raw/area-2026'];
  const from = `${zipYear + 1}-01-01`;
  return from > to ? null : ['tools/fetch-area.mjs', '--world', '--from', from, '--to', to, '--out', 'raw/area'];
};

/** The build on the downloads. The local build is never published, so it keeps no sticky set (build.js would fetch the live site's and fail offline). */
export const buildCommand = (scope, area) => (scope === 'brazil'
  ? ['pipeline/build.js', '--in', 'raw/country', '--in', 'raw/area-2026', '--out', 'raw/build-new',
    '--domain', 'pipeline/domain/brazil.geojson', '--admin1', 'pipeline/domain/brazil-admin1.geojson', '--products', 'raw/area-2026/products.json',
    '--persistent-prev', 'none']
  : ['pipeline/build.js', '--in', 'raw/global', ...(area ? ['--in', 'raw/area', '--products', 'raw/area/products.json'] : []), '--out', 'raw/build-new',
    '--admin1', 'raw/ne/admin1.geojson', '--persistent-prev', 'none']);

export const outlookCommand = (scope = 'global') => ['pipeline/outlook.js', '--data', buildDir(scope), '--live', 'data/live', '--out', 'data/outlook'];

const defaultDeps = (root) => ({
  log: (s) => {
    const line = `${new Date().toISOString()} ${s}\n`;
    fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
    fs.appendFileSync(path.join(root, 'logs', 'refresh-local.log'), line);
    process.stdout.write(line);
  },
  download: async (url, dest) => {
    const res = await fetch(url, { headers: { 'user-agent': 'prime-radiant-local-refresh' } });
    if (!res.ok) throw new Error(`download: ${url} answered HTTP ${res.status}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  },
  admin1: async (dest, download) => {
    if (fs.existsSync(dest)) return;
    await download(ADMIN1_URL, dest);
    const sha = createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
    if (sha !== ADMIN1_SHA256) { fs.rmSync(dest); throw new Error(`admin-1 file has sha256 ${sha}, expected ${ADMIN1_SHA256}`); }
  },
  node: (args) => {
    const r = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`node ${args[0]} failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ')}`);
    return r.stdout;
  },
});

/** Runs the daily live refresh, then the monthly steps when due. A failed step leaves data/live, the build and
 * data/outlook as they were, and a failed gap fill or build skips the outlook so it is never rebuilt on stale data. */
export const refresh = async ({ root, now = new Date(), forceOutlook = false, scope = 'global', ...over }) => {
  const d = { ...defaultDeps(root), ...over };
  const rel = (p) => path.join(root, p);
  const swap = (from, to) => {
    fs.rmSync(`${to}.old`, { recursive: true, force: true });
    if (fs.existsSync(to)) fs.renameSync(to, `${to}.old`);
    fs.renameSync(from, to);
    fs.rmSync(`${to}.old`, { recursive: true, force: true });
  };
  const result = { live: false, outlook: false };
  try {
    await d.download(NRT_URL, rel('raw/nrt/J1_VIIRS_C2_Global_7d.csv'));
    if (!fs.existsSync(rel('raw/static-mask.json'))) {
      d.log('live: no raw/static-mask.json, data/live kept as it was');
    } else {
      const maskVersion = JSON.parse(fs.readFileSync(rel('data/manifest.json'), 'utf8')).dataVersion;
      for (const dir of ['raw/live-new', 'raw/live-merged']) fs.rmSync(rel(dir), { recursive: true, force: true });
      for (const args of liveCommands({ mask: 'raw/static-mask.json', maskVersion, prevExists: fs.existsSync(rel('data/live/manifest.json')) })) d.node(args);
      swap(rel('raw/live-merged'), rel('data/live'));
      result.live = true;
      d.log('live: data/live refreshed');
    }
  } catch (e) {
    d.log(`live: FAILED, data/live unchanged: ${e.message}`);
    result.error = e.message;
  }
  if (forceOutlook || outlookDue(now, issuedAtOf(rel('data/outlook')))) {
    let step = 'gap fill';
    try {
      let zipYear = null;
      if (scope === 'global') {
        zipYear = Number(String(d.node(countryCommand())).trim());
        if (!Number.isInteger(zipYear)) throw new Error('fetch-country printed no year');
      }
      const fill = areaCommand(now, scope, zipYear);
      if (fill) {
        d.node(fill);
        d.log(`gap fill: ${fill[fill.indexOf('--out') + 1]} through ${previousMonthEnd(now)}`);
      } else d.log(`gap fill: nothing after the ${zipYear} zips yet`);
      step = 'build';
      if (scope === 'global') await d.admin1(rel('raw/ne/admin1.geojson'), d.download);
      fs.rmSync(rel('raw/build-new'), { recursive: true, force: true });
      d.node(buildCommand(scope, fill));
      swap(rel('raw/build-new'), rel(buildDir(scope)));
      d.log(`build: ${buildDir(scope)} rebuilt`);
      step = 'outlook';
      fs.rmSync(rel('raw/outlook-new'), { recursive: true, force: true });
      const outlook = outlookCommand(scope);
      outlook[outlook.indexOf('--out') + 1] = 'raw/outlook-new';
      d.node(outlook);
      swap(rel('raw/outlook-new'), rel('data/outlook'));
      result.outlook = true;
      d.log('outlook: data/outlook rebuilt');
    } catch (e) {
      d.log(`${step}: FAILED, ${step === 'outlook' ? 'data/outlook' : 'build and data/outlook'} unchanged: ${e.message}`);
      result.error ??= e.message;
    }
  } else d.log('outlook: not due');
  return result;
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { 'force-outlook': { type: 'boolean', default: false }, scope: { type: 'string', default: 'global' } } });
  if (!['global', 'brazil'].includes(values.scope)) { console.error('refresh-local: --scope must be global or brazil'); process.exit(2); }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  refresh({ root, scope: values.scope, forceOutlook: values['force-outlook'] }).then((r) => process.exit(r.error ? 1 : 0));
}
