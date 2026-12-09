import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { liveCommands, areaCommand, buildCommand, buildDir, countryCommand, outlookCommand, outlookDue, previousMonthEnd, refresh } from './refresh-local.mjs';

const roots = [];
after(() => roots.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const makeRoot = ({ issued, mask = true } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-refresh-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'data/outlook'), { recursive: true });
  if (issued) fs.writeFileSync(path.join(root, 'data/outlook/manifest.json'), JSON.stringify({ issued_at: issued }));
  if (mask) {
    fs.mkdirSync(path.join(root, 'raw'), { recursive: true });
    fs.writeFileSync(path.join(root, 'raw/static-mask.json'), '{}');
    fs.writeFileSync(path.join(root, 'data/manifest.json'), JSON.stringify({ dataVersion: 'v1' }));
  }
  return root;
};
// The stub node runner writes the --out folder the real step would.
const run = (root, now, over = {}) => {
  const logs = [];
  const ran = [];
  const node = (args) => {
    ran.push(args[0]);
    if (over.failOn === args[0]) throw new Error('boom');
    if (args[0] === 'tools/fetch-country.mjs') return `${over.zipYear ?? 2025}\n`;
    if (args[0] === 'tools/fetch-area.mjs') return '';
    const out = path.join(root, args[args.indexOf('--out') + 1]);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ issued_at: now.toISOString(), fresh: true }));
  };
  return refresh({ root, now, log: (s) => logs.push(s), download: async () => {}, admin1: async () => {}, node, ...over.deps, scope: over.scope, forceOutlook: over.force }).then((r) => ({ r, logs, ran }));
};

test('outlookDue: not on the 1st, due when the last one is from an earlier month or missing', () => {
  const d = (s) => new Date(s);
  assert.equal(outlookDue(d('2026-12-01T12:00:00'), null), false);
  assert.equal(outlookDue(d('2026-12-02T12:00:00'), null), true);
  assert.equal(outlookDue(d('2026-12-02T12:00:00'), '2026-11-17T03:00:00Z'), true);
  assert.equal(outlookDue(d('2026-12-09T12:00:00'), '2026-12-02T09:00:00'), false);
  assert.equal(outlookDue(d('2027-01-05T12:00:00'), '2026-01-05T09:00:00'), true, 'same month, other year');
  assert.equal(outlookDue(d('2026-12-05T12:00:00'), 'garbage'), true);
});

test('live commands: always masked and worldwide, --prev only when data/live exists', () => {
  const [a, b] = liveCommands({ mask: 'raw/static-mask.json', maskVersion: 'v1' });
  assert.deepEqual(a, ['pipeline/live.js', '--in', 'raw/nrt', '--out', 'raw/live-new', '--mask', 'raw/static-mask.json', '--mask-version', 'v1']);
  assert.ok(!a.includes('--domain') && !a.includes('--share-domain') && !b.includes('--prev'));
  const [, n] = liveCommands({ mask: 'raw/static-mask.json', maskVersion: 'v1', prevExists: true });
  assert.deepEqual(n.slice(0, 3), ['pipeline/live-merge.js', '--prev', 'data/live']);
});

test('without a static mask data/live is kept and nothing is built', async () => {
  const root = makeRoot({ issued: '2026-11-03T10:00:00', mask: false });
  fs.mkdirSync(path.join(root, 'data/live'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data/live/manifest.json'), '{"old":true}');
  const { r, logs, ran } = await run(root, new Date('2026-11-17T10:00:00'));
  assert.deepEqual(r, { live: false, outlook: false });
  assert.deepEqual(ran, []);
  assert.ok(logs.some((l) => /no raw\/static-mask\.json, data\/live kept/.test(l)));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data/live/manifest.json'))).old, true);
});

test('outlook command reads the worldwide build by default, the Brazil one on request', () => {
  assert.deepEqual(outlookCommand(), ['pipeline/outlook.js', '--data', 'raw/build-global', '--live', 'data/live', '--out', 'data/outlook']);
  assert.equal(outlookCommand('brazil')[2], 'raw/build-brazil-2026');
  assert.equal(buildDir('global'), 'raw/build-global');
});

test('previousMonthEnd: the last day of the month before, across a year end and a leap February', () => {
  assert.equal(previousMonthEnd(new Date('2026-12-02T10:00:00')), '2026-11-30');
  assert.equal(previousMonthEnd(new Date('2027-01-02T10:00:00')), '2026-12-31');
  assert.equal(previousMonthEnd(new Date('2028-03-05T10:00:00')), '2028-02-29');
});

test('global monthly commands: all-countries zips, the world area window after the newest zip year, no clip', () => {
  assert.deepEqual(countryCommand(), ['tools/fetch-country.mjs', '--scope', 'global', '--out', 'raw/global', '--to', 'latest']);
  const now = new Date('2026-12-02T10:00:00');
  const fill = areaCommand(now, 'global', 2025);
  assert.deepEqual(fill, ['tools/fetch-area.mjs', '--world', '--from', '2026-01-01', '--to', '2026-11-30', '--out', 'raw/area']);
  assert.equal(areaCommand(now, 'global', 2026), null, 'the zips already reach last month');
  const build = buildCommand('global', fill);
  assert.deepEqual(build.filter((a, i) => build[i - 1] === '--in'), ['raw/global', 'raw/area']);
  assert.equal(build[build.indexOf('--products') + 1], 'raw/area/products.json');
  assert.ok(!build.includes('--domain'));
  assert.equal(build[build.indexOf('--admin1') + 1], 'raw/ne/admin1.geojson');
  assert.equal(build[build.indexOf('--persistent-prev') + 1], 'none');
  assert.ok(!buildCommand('global', null).includes('--products'));
});

test('brazil monthly commands: gap fill from 2026-01-01 through last month, clipped build with the products file', () => {
  const fill = areaCommand(new Date('2026-12-02T10:00:00'), 'brazil');
  assert.deepEqual(fill, ['tools/fetch-area.mjs', '--brazil', '--from', '2026-01-01', '--to', '2026-11-30', '--out', 'raw/area-2026']);
  const build = buildCommand('brazil', fill);
  assert.deepEqual(build.filter((a, i) => build[i - 1] === '--in'), ['raw/country', 'raw/area-2026']);
  assert.equal(build[build.indexOf('--products') + 1], 'raw/area-2026/products.json');
  assert.equal(build[build.indexOf('--domain') + 1], 'pipeline/domain/brazil.geojson');
  assert.ok(build.includes('--admin1'));
});

test('daily run on a day the outlook is current: live refreshed, outlook skipped', async () => {
  const root = makeRoot({ issued: '2026-11-03T10:00:00' });
  const { r, logs, ran } = await run(root, new Date('2026-11-17T10:00:00'));
  assert.deepEqual(r, { live: true, outlook: false });
  assert.deepEqual(ran, ['pipeline/live.js', 'pipeline/live-merge.js']);
  assert.ok(fs.existsSync(path.join(root, 'data/live/manifest.json')));
  assert.ok(logs.includes('outlook: not due'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data/outlook/manifest.json'))).issued_at, '2026-11-03T10:00:00');
});

test('first days of a new month: gap fill, build and outlook run in order and are swapped in', async () => {
  const root = makeRoot({ issued: '2026-11-03T10:00:00' });
  const { r, ran } = await run(root, new Date('2026-12-02T10:00:00'));
  assert.deepEqual(r, { live: true, outlook: true });
  assert.deepEqual(ran.slice(2), ['tools/fetch-country.mjs', 'tools/fetch-area.mjs', 'pipeline/build.js', 'pipeline/outlook.js']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data/outlook/manifest.json'))).fresh, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'raw/build-global/manifest.json'))).fresh, true);
  assert.ok(!fs.existsSync(path.join(root, 'raw/build-new')));
});

test('worldwide: no area window when the zips already reach last month', async () => {
  const root = makeRoot({ issued: '2026-11-03T10:00:00' });
  const { r, ran, logs } = await run(root, new Date('2026-12-02T10:00:00'), { zipYear: 2026 });
  assert.equal(r.outlook, true);
  assert.ok(!ran.includes('tools/fetch-area.mjs'));
  assert.ok(logs.some((l) => /nothing after the 2026 zips/.test(l)));
});

test('--scope brazil keeps the Brazil build: no country download, the clipped build in raw/build-brazil-2026', async () => {
  const root = makeRoot({ issued: '2026-11-03T10:00:00' });
  const { r, ran } = await run(root, new Date('2026-12-02T10:00:00'), { scope: 'brazil' });
  assert.equal(r.outlook, true);
  assert.deepEqual(ran.slice(2), ['tools/fetch-area.mjs', 'pipeline/build.js', 'pipeline/outlook.js']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'raw/build-brazil-2026/manifest.json'))).fresh, true);
});

for (const failOn of ['tools/fetch-area.mjs', 'pipeline/build.js']) {
  test(`a failed ${failOn} keeps the previous build and outlook and skips what follows`, async () => {
    const root = makeRoot({ issued: '2026-11-03T10:00:00' });
    fs.mkdirSync(path.join(root, 'raw/build-global'), { recursive: true });
    fs.writeFileSync(path.join(root, 'raw/build-global/manifest.json'), '{"old":true}');
    const { r, ran, logs } = await run(root, new Date('2026-12-02T10:00:00'), { failOn });
    assert.equal(r.outlook, false);
    assert.equal(ran.at(-1), failOn);
    assert.ok(logs.some((l) => /FAILED, build and data\/outlook unchanged/.test(l)));
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'raw/build-global/manifest.json'))).old, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data/outlook/manifest.json'))).issued_at, '2026-11-03T10:00:00');
  });
}

test('a failed download leaves data/live alone and is logged; the outlook step still runs when due', async () => {
  const root = makeRoot({ issued: '2026-11-03T10:00:00' });
  fs.mkdirSync(path.join(root, 'data/live'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data/live/manifest.json'), '{"old":true}');
  const { r, logs } = await run(root, new Date('2026-12-02T10:00:00'), { deps: { download: async () => { throw new Error('HTTP 503'); } } });
  assert.equal(r.live, false);
  assert.equal(r.outlook, true);
  assert.match(r.error, /503/);
  assert.ok(logs.some((l) => l.startsWith('live: FAILED')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data/live/manifest.json'))).old, true);
});

test('a failed outlook build keeps the previous data/outlook', async () => {
  const root = makeRoot({ issued: '2026-11-03T10:00:00' });
  const { r } = await run(root, new Date('2026-12-02T10:00:00'), { failOn: 'pipeline/outlook.js' });
  assert.equal(r.outlook, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data/outlook/manifest.json'))).issued_at, '2026-11-03T10:00:00');
});

test('--force-outlook rebuilds even when current', async () => {
  const root = makeRoot({ issued: '2026-11-03T10:00:00' });
  const { r } = await run(root, new Date('2026-11-17T10:00:00'), { force: true });
  assert.equal(r.outlook, true);
});
