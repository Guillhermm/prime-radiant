// Local refresh of data/live (daily) and data/outlook (monthly), the same steps live.yml runs in CI.
//   node tools/refresh-local.mjs [--force-outlook]
// Meant for launchd (tools/launchd, docs/deploy.md). Logs to logs/refresh-local.log (gitignored).
// Nothing here publishes or touches R2.
import fs from 'node:fs';
import path from 'node:path';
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

/** The node argument lists for the live build and merge, as live.yml runs them (Brazil only, mask when present). */
export const liveCommands = ({ mask = null, maskVersion = null, prevExists = false } = {}) => [
  ['pipeline/live.js', '--in', 'raw/nrt', '--out', 'raw/live-new',
    ...(mask ? ['--mask', mask, '--mask-version', maskVersion, '--share-domain', 'pipeline/domain/brazil.geojson'] : ['--domain', 'pipeline/domain/brazil.geojson'])],
  ['pipeline/live-merge.js', ...(prevExists ? ['--prev', 'data/live'] : []), '--next', 'raw/live-new', '--out', 'raw/live-merged'],
];

export const outlookCommand = () => ['pipeline/outlook.js', '--data', 'raw/build-brazil', '--live', 'data/live', '--out', 'data/outlook'];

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
  node: (args) => {
    const r = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`node ${args[0]} failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ')}`);
    return r.stdout;
  },
});

/** Runs the daily live refresh, then the outlook when due. A failed step leaves data/live and data/outlook as they were. */
export const refresh = async ({ root, now = new Date(), forceOutlook = false, ...over }) => {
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
    const mask = fs.existsSync(rel('raw/static-mask.json')) ? 'raw/static-mask.json' : null;
    const maskVersion = mask ? JSON.parse(fs.readFileSync(rel('data/manifest.json'), 'utf8')).dataVersion : null;
    for (const dir of ['raw/live-new', 'raw/live-merged']) fs.rmSync(rel(dir), { recursive: true, force: true });
    for (const args of liveCommands({ mask, maskVersion, prevExists: fs.existsSync(rel('data/live/manifest.json')) })) d.node(args);
    swap(rel('raw/live-merged'), rel('data/live'));
    result.live = true;
    d.log('live: data/live refreshed');
  } catch (e) {
    d.log(`live: FAILED, data/live unchanged: ${e.message}`);
    result.error = e.message;
  }
  if (forceOutlook || outlookDue(now, issuedAtOf(rel('data/outlook')))) {
    try {
      fs.rmSync(rel('raw/outlook-new'), { recursive: true, force: true });
      const args = outlookCommand();
      args[args.indexOf('--out') + 1] = 'raw/outlook-new';
      d.node(args);
      swap(rel('raw/outlook-new'), rel('data/outlook'));
      result.outlook = true;
      d.log('outlook: data/outlook rebuilt');
    } catch (e) {
      d.log(`outlook: FAILED, data/outlook unchanged: ${e.message}`);
      result.error ??= e.message;
    }
  } else d.log('outlook: not due');
  return result;
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { 'force-outlook': { type: 'boolean', default: false } } });
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  refresh({ root, forceOutlook: values['force-outlook'] }).then((r) => process.exit(r.error ? 1 : 0));
}
