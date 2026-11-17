import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { liveCommands, outlookCommand, outlookDue, refresh } from './refresh-local.mjs';

const roots = [];
after(() => roots.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const makeRoot = ({ issued } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-refresh-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'data/outlook'), { recursive: true });
  if (issued) fs.writeFileSync(path.join(root, 'data/outlook/manifest.json'), JSON.stringify({ issued_at: issued }));
  return root;
};
// The stub node runner writes the --out folder the real step would.
const run = (root, now, over = {}) => {
  const logs = [];
  const ran = [];
  const node = (args) => {
    ran.push(args[0]);
    if (over.failOn === args[0]) throw new Error('boom');
    const out = path.join(root, args[args.indexOf('--out') + 1]);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ issued_at: now.toISOString(), fresh: true }));
  };
  return refresh({ root, now, log: (s) => logs.push(s), download: async () => {}, node, ...over.deps, forceOutlook: over.force }).then((r) => ({ r, logs, ran }));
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

test('live commands: Brazil only without a mask, share domain with one, --prev only when data/live exists', () => {
  const [a, b] = liveCommands();
  assert.deepEqual(a.slice(-2), ['--domain', 'pipeline/domain/brazil.geojson']);
  assert.ok(!b.includes('--prev'));
  const [m, n] = liveCommands({ mask: 'raw/static-mask.json', maskVersion: 'v1', prevExists: true });
  assert.ok(m.includes('--mask') && m.includes('--share-domain') && !m.includes('--domain'));
  assert.deepEqual(n.slice(0, 3), ['pipeline/live-merge.js', '--prev', 'data/live']);
});

test('outlook command reads the Brazil build and data/live, writes data/outlook', () => {
  assert.deepEqual(outlookCommand(), ['pipeline/outlook.js', '--data', 'raw/build-brazil', '--live', 'data/live', '--out', 'data/outlook']);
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

test('first days of a new month: the outlook is rebuilt and swapped in', async () => {
  const root = makeRoot({ issued: '2026-11-03T10:00:00' });
  const { r, ran } = await run(root, new Date('2026-12-02T10:00:00'));
  assert.deepEqual(r, { live: true, outlook: true });
  assert.equal(ran.at(-1), 'pipeline/outlook.js');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data/outlook/manifest.json'))).fresh, true);
});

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
