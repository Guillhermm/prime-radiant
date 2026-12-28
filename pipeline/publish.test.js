import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateVersions } from '../core/schema.js';
import { IMMUTABLE, loadBuild, KEEP_ARCHIVE_VERSIONS, ROOT_CACHE, archiveKeep, createR2, keepVersions, publish, publishLive, publishOutlook, publishPages, publishedManifest, r2Config, rollback, sign, signingKey } from './publish.js';

const ENV = { R2_ACCOUNT_ID: 'a'.repeat(32), R2_ACCESS_KEY_ID: 'AKID-TEST', R2_SECRET_ACCESS_KEY: 'secret-test-value', R2_BUCKET: 'prime-radiant-data' };
const fixture = (rel) => fs.readFileSync(new URL(`../fixtures/${rel}`, import.meta.url));

// A one-tile build from the fixtures: manifest, domain, fine and coarse x17y13.
const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const makeBuild = ({ version = '20261115', tile, chunks = false } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-publish-'));
  dirs.push(dir);
  const manifest = { ...JSON.parse(fixture('manifest.json')), dataVersion: version, tiles: ['x17y13'] };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'domain.json'), fixture('domain.json'));
  for (const res of ['0.1', '1']) {
    fs.mkdirSync(path.join(dir, 'tiles', res), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tiles', res, 'x17y13.json'), tile ?? fixture(`tiles/${res}/x17y13.json`));
  }
  if (chunks) {
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...manifest, chunks: { deg: 1 } }));
    fs.cpSync(new URL('../fixtures/tiles/0.1/x17y13', import.meta.url), path.join(dir, 'tiles', '0.1', 'x17y13'), { recursive: true });
  }
  return dir;
};

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
// In-memory R2: path-style S3 for PUT, GET, DELETE and ListObjectsV2 (with delimiter), recording every call.
const fakeR2 = (seed = {}) => {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, { body: v, headers: {} }]));
  const calls = [];
  const fetchFn = async (url, { method, headers, body }) => {
    const u = new URL(url);
    const key = decodeURIComponent(u.pathname.split('/').slice(2).join('/'));
    calls.push({ method, key, query: u.search, headers });
    assert.match(headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKID-TEST\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/);
    const reply = (status, text = '') => ({ ok: status < 300, status, text: async () => text });
    if (method === 'PUT') { store.set(key, { body: Buffer.from(body).toString(), headers }); return reply(200); }
    if (method === 'DELETE') { store.delete(key); return reply(204); }
    if (u.searchParams.get('list-type') === '2') {
      const prefix = u.searchParams.get('prefix');
      const delim = u.searchParams.get('delimiter');
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      if (delim) {
        const pre = [...new Set(keys.map((k) => k.slice(prefix.length)).filter((r) => r.includes(delim)).map((r) => prefix + r.slice(0, r.indexOf(delim) + 1)))];
        return reply(200, `<ListBucketResult>${pre.map((p) => `<CommonPrefixes><Prefix>${xml(p)}</Prefix></CommonPrefixes>`).join('')}<IsTruncated>false</IsTruncated></ListBucketResult>`);
      }
      return reply(200, `<ListBucketResult>${keys.map((k) => `<Contents><Key>${xml(k)}</Key></Contents>`).join('')}<IsTruncated>false</IsTruncated></ListBucketResult>`);
    }
    const hit = store.get(key);
    return hit ? reply(200, hit.body) : reply(404, '<Error><Code>NoSuchKey</Code></Error>');
  };
  return { store, calls, fetchFn };
};

test('publish validates hotspot tiles, uploads them with the version and refuses a count that does not match', async () => {
  const withHotspots = (count) => {
    const dir = makeBuild();
    const block = { ...JSON.parse(fixture('golden/manifest.json')).hotspots, count };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')), hotspots: block }));
    fs.mkdirSync(path.join(dir, 'hotspots'));
    fs.writeFileSync(path.join(dir, 'hotspots', 'x17y13.json'), fixture('golden/hotspots/x17y13.json'));
    return dir;
  };
  const out = await publish({ dir: withHotspots(33), env: ENV, dryRun: true, log: () => {} });
  assert.ok(out.keys.includes('v/20261115/hotspots/x17y13.json'));
  await assert.rejects(publish({ dir: withHotspots(32), env: ENV, dryRun: true, log: () => {} }), /hotspots hold 33 rows but the manifest says 32/);
  const missing = withHotspots(33);
  fs.rmSync(path.join(missing, 'hotspots', 'x17y13.json'));
  await assert.rejects(publish({ dir: missing, env: ENV, dryRun: true, log: () => {} }), /hotspots\/x17y13.json is listed in the manifest but missing/);
  const bad = withHotspots(33);
  fs.writeFileSync(path.join(bad, 'hotspots', 'x17y13.json'), fixture('golden/hotspots/x17y13.json').toString().replace('"modis"', '"goes"'));
  await assert.rejects(publish({ dir: bad, env: ENV, dryRun: true, log: () => {} }), /hotspots\/x17y13.json fails validation: BAD_SENSOR/);
});

test('SigV4 matches the AWS documentation examples (IAM ListUsers, S3 GET with Range)', () => {
  const secret = 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY';
  assert.equal(signingKey(secret, '20150830', 'us-east-1', 'iam').toString('hex'), 'c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9');
  const iam = sign({
    method: 'GET', url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, accessKeyId: 'AKIDEXAMPLE', secretAccessKey: secret,
    region: 'us-east-1', service: 'iam', now: new Date('2015-08-30T12:36:00Z'), payloadHeader: false,
  });
  assert.equal(iam.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7');
  const s3 = sign({
    method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' },
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 's3', now: new Date('2013-05-24T00:00:00Z'),
  });
  assert.match(s3.authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('publish uploads every file under v/{version}/, verifies, then writes the root manifest last', async () => {
  const r2 = fakeR2();
  const logs = [];
  const out = await publish({ dir: makeBuild(), env: ENV, fetchFn: r2.fetchFn, log: (s) => logs.push(s) });
  const puts = r2.calls.filter((c) => c.method === 'PUT');
  assert.deepEqual(puts.map((c) => c.key).sort(), ['manifest.json', 'v/20261115/domain.json', 'v/20261115/manifest.json', 'v/20261115/tiles/0.1/x17y13.json', 'v/20261115/tiles/1/x17y13.json', 'versions.json']);
  assert.equal(puts.at(-1).key, 'manifest.json', 'root manifest last');
  const lastPut = r2.calls.findIndex((c) => c.method === 'PUT' && c.key === 'manifest.json');
  assert.ok(r2.calls.slice(0, lastPut).some((c) => c.query.includes('prefix=v%2F20261115%2F')), 'the version is listed back before the switch');
  for (const c of puts) {
    assert.equal(c.headers['cache-control'], c.key === 'manifest.json' || c.key === 'versions.json' ? ROOT_CACHE : IMMUTABLE);
    assert.equal(c.headers['content-type'], 'application/json');
  }
  const root = JSON.parse(r2.store.get('manifest.json').body);
  assert.equal(root.base_url, 'data/v/20261115/', 'resolved from the site root, as data-source does');
  assert.equal(r2.store.get('v/20261115/manifest.json').body, r2.store.get('manifest.json').body, 'the versioned copy is what a rollback restores');
  assert.equal(out.sent, true);
  assert.ok(logs.every((l) => !l.includes(ENV.R2_SECRET_ACCESS_KEY) && !l.includes(ENV.R2_ACCOUNT_ID) && !/https?:/.test(l)), 'logs carry no secret, account or URL');
});

test('the publish keeps the new and the previous archive version; a published version is never rewritten', async () => {
  const seed = { 'manifest.json': JSON.stringify({ dataVersion: '20261101' }) };
  for (const v of ['20261001', '20261015', '20261101']) seed[`v/${v}/manifest.json`] = '{}';
  const r2 = fakeR2(seed);
  const out = await publish({ dir: makeBuild(), env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  assert.deepEqual([...r2.store.keys()].filter((k) => k.startsWith('v/')).map((k) => k.split('/')[1]).filter((v, i, a) => a.indexOf(v) === i).sort(), ['20261101', '20261115']);
  assert.deepEqual(out.removed.sort(), ['20261001', '20261015']);
  assert.equal(out.previous, '20261101');

  const before = r2.store.size;
  await assert.rejects(publish({ dir: makeBuild(), env: ENV, fetchFn: r2.fetchFn, log: () => {} }), /v\/20261115\/ is already published/);
  assert.equal(r2.store.size, before, 'nothing sent');
  assert.deepEqual(keepVersions('c', null, ['a', 'b', 'c']), new Set(['c', 'b']));
});

const entry = (dataVersion, generated_at) => ({ dataVersion, generated_at, last_month: '2026-10', nrt_months: null });

test('versions.json: previous entries plus the new one, newest first, written before the root switch', async () => {
  const old = [entry('20261101', '2026-11-01T00:00:00Z'), entry('20261001', '2026-10-01T00:00:00Z')];
  const r2 = fakeR2({ 'versions.json': JSON.stringify(old), 'manifest.json': JSON.stringify({ dataVersion: '20261101' }), 'v/20261101/manifest.json': '{}', 'v/20261001/manifest.json': '{}' });
  await publish({ dir: makeBuild(), env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  const idx = JSON.parse(r2.store.get('versions.json').body);
  assert.deepEqual(idx.map((x) => x.dataVersion), ['20261115', '20261101'], 'a pruned version leaves the index');
  assert.deepEqual(Object.keys(idx[0]), ['dataVersion', 'generated_at', 'last_month', 'nrt_months']);
  assert.equal(idx[0].last_month, JSON.parse(fixture('manifest.json')).last_month);
  assert.equal(r2.store.get('versions.json').headers['cache-control'], ROOT_CACHE);
  const puts = r2.calls.filter((c) => c.method === 'PUT').map((c) => c.key);
  assert.ok(puts.indexOf('versions.json') < puts.indexOf('manifest.json'));
});

test('versions.json missing or corrupt: rebuilt from the v/ manifests', async () => {
  const pm = (v, at) => JSON.stringify(publishedManifest({ ...JSON.parse(fixture('manifest.json')), dataVersion: v, generated_at: at }));
  for (const bad of [undefined, '{not json', '{"a":1}']) {
    const seed = { 'manifest.json': '{}', 'v/20261001/manifest.json': pm('20261001', '2026-10-01T00:00:00Z'), 'v/20261101/manifest.json': pm('20261101', '2026-11-01T00:00:00Z'), 'v/20260901/manifest.json': '{}' };
    if (bad !== undefined) seed['versions.json'] = bad;
    const r2 = fakeR2(seed);
    await publish({ dir: makeBuild(), env: ENV, fetchFn: r2.fetchFn, log: () => {} });
    assert.deepEqual(JSON.parse(r2.store.get('versions.json').body).map((x) => x.dataVersion), ['20261115', '20261101'], 'rebuilt from the valid manifests, limited to the kept versions');
  }
});

test('versions.json: a failed verification writes neither it nor the root manifest', async () => {
  const r2 = fakeR2();
  const dropList = async (url, init) => {
    const res = await r2.fetchFn(url, init);
    if (init.method === 'GET' && new URL(url).searchParams.get('prefix') === 'v/20261115/') return { ok: true, status: 200, text: async () => '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>' };
    return res;
  };
  await assert.rejects(publish({ dir: makeBuild(), env: ENV, fetchFn: dropList, log: () => {} }), /keys missing/);
  assert.equal(r2.store.has('versions.json'), false);
  assert.equal(r2.store.has('manifest.json'), false);
});

test('validateVersions accepts the index and names each bad entry', () => {
  assert.deepEqual(validateVersions([entry('a', '2026-11-01T00:00:00Z')]), []);
  assert.deepEqual(validateVersions([{ ...entry('a', '2026-11-01T00:00:00Z'), nrt_months: { modis: [], viirs: [], noaa20: ['2026-10'] } }]), []);
  const codes = (v) => validateVersions(v).map((e) => e.code);
  assert.deepEqual(codes({}), ['NOT_ARRAY']);
  assert.deepEqual(codes([entry('a', 'x'), entry('a', '2026-11-01T00:00:00Z')]), ['BAD_GENERATED_AT', 'DUPLICATE_VERSION']);
  assert.deepEqual(codes([{ ...entry('a/b', '2026-11-01T00:00:00Z'), last_month: '2026-13', nrt_months: { modis: [] } }]), ['BAD_DATA_VERSION', 'BAD_LAST_MONTH', 'BAD_NRT_MONTHS']);
});

test('leftovers of a failed upload (no versioned manifest) are overwritten by the next try', async () => {
  const r2 = fakeR2({ 'manifest.json': JSON.stringify({ dataVersion: '20261101' }), 'v/20261101/manifest.json': '{}', 'v/20261115/tiles/1/x17y13.json': 'partial' });
  const out = await publish({ dir: makeBuild(), env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  assert.equal(out.version, '20261115');
  assert.notEqual(r2.store.get('v/20261115/tiles/1/x17y13.json').body, 'partial');
});

test('a build that fails validation aborts before any request', async () => {
  const r2 = fakeR2();
  const bad = makeBuild({ tile: JSON.stringify({ cell: [1], month: [], modis: [], viirs: [], noaa20: [] }) });
  await assert.rejects(publish({ dir: bad, env: ENV, fetchFn: r2.fetchFn, log: () => {} }), /tiles\/0\.1\/x17y13\.json fails validation/);
  const badOverview = makeBuild();
  fs.writeFileSync(path.join(badOverview, 'overview.json'), JSON.stringify({ schema: 1 }));
  await assert.rejects(publish({ dir: badOverview, env: ENV, fetchFn: r2.fetchFn, log: () => {} }), /overview\.json fails validation/);
  const unsafe = makeBuild({ version: '../x' });
  await assert.rejects(publish({ dir: unsafe, env: ENV, fetchFn: r2.fetchFn, log: () => {} }), /dataVersion/);
  assert.equal(r2.calls.length, 0);
});

test('dry run validates and lists the keys but sends nothing, and needs no credentials', async () => {
  const r2 = fakeR2();
  const out = await publish({ dir: makeBuild(), env: {}, fetchFn: r2.fetchFn, dryRun: true, log: () => {} });
  assert.equal(out.sent, false);
  assert.equal(out.keys.at(-1), 'manifest.json');
  assert.equal(r2.calls.length, 0);
});

test('missing credentials fail by name, never by value', async () => {
  await assert.rejects(publish({ dir: makeBuild(), env: { ...ENV, R2_SECRET_ACCESS_KEY: '' }, fetchFn: fakeR2().fetchFn, log: () => {} }), /^Error: publish: R2_SECRET_ACCESS_KEY is not set$/);
});

test('a key missing after upload leaves the live manifest untouched', async () => {
  const r2 = fakeR2({ 'manifest.json': '{"dataVersion":"old"}' });
  const lossy = async (url, init) => (init.method === 'PUT' && url.includes('domain.json') ? { ok: true, status: 200, text: async () => '' } : r2.fetchFn(url, init));
  await assert.rejects(publish({ dir: makeBuild(), env: ENV, fetchFn: lossy, log: () => {} }), /1 keys missing after upload \(first: v\/20261115\/domain\.json\)/);
  assert.equal(r2.store.get('manifest.json').body, '{"dataVersion":"old"}');
});

test('rollback copies a kept version\'s manifest to the root', async () => {
  const old = JSON.stringify(publishedManifest({ ...JSON.parse(fixture('manifest.json')), dataVersion: '20261101' }));
  const r2 = fakeR2({ 'v/20261101/manifest.json': old, 'manifest.json': '{}' });
  await rollback({ version: '20261101', env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  assert.equal(r2.store.get('manifest.json').body, old);
  assert.equal(r2.store.get('manifest.json').headers['cache-control'], ROOT_CACHE);
  assert.equal(r2.store.get('v/20261101/manifest.json').body, old);
  await assert.rejects(rollback({ version: '20250101', env: ENV, fetchFn: r2.fetchFn, log: () => {} }), /not in the bucket/);
});

const makeLive = (fetchedAt = '2026-11-15T06:10:00Z') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-publish-live-'));
  dirs.push(dir);
  const manifest = { ...JSON.parse(fixture('golden/live/manifest.json')), fetched_at: fetchedAt };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'domain.json'), fixture('golden/live/domain.json'));
  fs.mkdirSync(path.join(dir, 'tiles', '0.1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tiles', '0.1', 'x17y13.json'), fixture('golden/live/tiles/0.1/x17y13.json'));
  return dir;
};

test('live publish: under live/v/{fetched_at}/, root live/manifest.json last, archive versions untouched, older live pruned', async () => {
  const r2 = fakeR2({ 'manifest.json': '{"dataVersion":"20261115"}', 'v/20261115/manifest.json': '{}' });
  const first = await publishLive({ dir: makeLive('2026-11-14T06:10:00Z'), env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  assert.equal(first.version, '20261114061000');
  const root = JSON.parse(r2.store.get('live/manifest.json').body);
  assert.equal(root.base_url, 'data/live/v/20261114061000/');
  assert.ok(r2.store.has('live/v/20261114061000/tiles/0.1/x17y13.json'));
  await publishLive({ dir: makeLive('2026-11-15T06:10:00Z'), env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  const third = await publishLive({ dir: makeLive('2026-11-16T06:10:00Z'), env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  assert.deepEqual(third.removed, ['20261114061000']);
  assert.ok(r2.store.has('v/20261115/manifest.json'), 'the archive is not touched');
  await assert.rejects(publishLive({ dir: makeLive('2026-11-16T06:10:00Z'), env: ENV, fetchFn: r2.fetchFn, log: () => {} }), /already published/);
});

const makeOutlook = ({ mode = 'forecast', tiles = ['x10y7'], skip = null } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-outlook-'));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, 'tiles'));
  fs.mkdirSync(path.join(dir, 'hindcast/tiles'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ schema: 1, mode, target_month: '2026-12', tiles }));
  fs.writeFileSync(path.join(dir, 'report.json'), '{}');
  fs.writeFileSync(path.join(dir, 'hindcast/manifest.json'), '{}');
  for (const id of tiles) if (id !== skip) fs.writeFileSync(path.join(dir, 'tiles', `${id}.json`), '{"p":[]}');
  return dir;
};

test('outlook publish: files under outlook/, manifest last, stale keys removed, archive and live untouched', async () => {
  const r2 = fakeR2({ 'manifest.json': '{}', 'live/manifest.json': '{}', 'outlook/tiles/old.json': '{}', 'outlook/manifest.json': '{"old":1}' });
  const out = await publishOutlook({ dir: makeOutlook(), env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  assert.equal(out.sent, true);
  assert.deepEqual(out.removed, ['outlook/tiles/old.json']);
  assert.equal(JSON.parse(r2.store.get('outlook/manifest.json').body).target_month, '2026-12');
  assert.ok(r2.store.has('outlook/tiles/x10y7.json') && r2.store.has('outlook/report.json') && r2.store.has('outlook/hindcast/manifest.json'));
  assert.equal(r2.store.get('outlook/tiles/x10y7.json').headers['cache-control'], ROOT_CACHE);
  assert.ok(!r2.store.has('outlook/tiles/old.json'));
  assert.equal(r2.store.get('manifest.json').body, '{}');
  const puts = r2.calls.filter((c) => c.method === 'PUT').map((c) => c.key);
  assert.equal(puts.at(-1), 'outlook/manifest.json', 'the manifest is written last');
  assert.ok(r2.calls.every((c) => c.method !== 'DELETE' || c.key.startsWith('outlook/')));
});

test('outlook publish: a hindcast is refused before anything is sent', async () => {
  const r2 = fakeR2();
  await assert.rejects(publishOutlook({ dir: makeOutlook({ mode: 'hindcast' }), env: ENV, fetchFn: r2.fetchFn, log: () => {} }), /only "forecast"/);
  assert.equal(r2.calls.length, 0);
});

test('outlook publish: a forecast with no tiles is refused before anything is sent', async () => {
  const r2 = fakeR2();
  await assert.rejects(publishOutlook({ dir: makeOutlook({ tiles: [] }), env: ENV, fetchFn: r2.fetchFn, log: () => {} }), /fails validation/);
  assert.equal(r2.calls.length, 0);
});

test('outlook publish: a manifest tile that is missing fails validation; dry run sends nothing', async () => {
  const r2 = fakeR2();
  await assert.rejects(publishOutlook({ dir: makeOutlook({ tiles: ['x10y7', 'x11y7'], skip: 'x11y7' }), env: ENV, fetchFn: r2.fetchFn, log: () => {} }), /tiles\/x11y7.json/);
  const dry = await publishOutlook({ dir: makeOutlook(), env: ENV, fetchFn: r2.fetchFn, dryRun: true, log: () => {} });
  assert.equal(dry.sent, false);
  assert.equal(dry.keys.at(-1), 'outlook/manifest.json');
  assert.equal(r2.calls.length, 0);
});

test('archive versions past the newest KEEP_ARCHIVE_VERSIONS are pruned, never the new or the previous live one', async () => {
  const old = Array.from({ length: 13 }, (_, i) => `202501${String(i + 10).padStart(2, '0')}`);
  const seed = { 'manifest.json': JSON.stringify({ dataVersion: '20250110' }) };
  for (const v of old) seed[`v/${v}/manifest.json`] = '{}';
  const r2 = fakeR2(seed);
  const out = await publish({ dir: makeBuild(), env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  const left = [...new Set([...r2.store.keys()].filter((k) => k.startsWith('v/')).map((k) => k.split('/')[1]))].sort();
  assert.equal(KEEP_ARCHIVE_VERSIONS, 2);
  assert.deepEqual(left, ['20250110', '20250122', '20261115'], 'the newest two plus the previous live one');
  assert.equal(out.removed.length, 11);
  assert.ok(JSON.parse(r2.store.get('versions.json').body).every((x) => left.includes(x.dataVersion)), 'versions.json lists only kept versions');
  assert.deepEqual(archiveKeep('d', 'a', ['a', 'b', 'c'], 2), new Set(['d', 'c', 'a']));
});

test('loadBuild accepts chunks that match the 1 deg rows', () => {
  assert.equal(loadBuild(makeBuild({ chunks: true })).files.filter((f) => f.startsWith('tiles/0.1/x17y13/')).length, 4);
});
test('loadBuild refuses a missing chunk, an extra chunk and a chunk with another cell', () => {
  const missing = makeBuild({ chunks: true });
  fs.rmSync(path.join(missing, 'tiles/0.1/x17y13/12.json'));
  assert.throws(() => loadBuild(missing), /12\.json is missing/);
  const extra = makeBuild({ chunks: true });
  fs.copyFileSync(path.join(extra, 'tiles/0.1/x17y13/12.json'), path.join(extra, 'tiles/0.1/x17y13/13.json'));
  assert.throws(() => loadBuild(extra), /13\.json has no row/);
  const wrong = makeBuild({ chunks: true });
  fs.copyFileSync(path.join(wrong, 'tiles/0.1/x17y13/12.json'), path.join(wrong, 'tiles/0.1/x17y13/54.json'));
  assert.throws(() => loadBuild(wrong), /outside 1 deg cell 54/);
});

test('R2 calls retry a 5xx, a 429 and a dropped connection, never a 4xx, and give up after the last attempt', async () => {
  const r2 = fakeR2();
  const script = (replies) => {
    const seen = [];
    const fetchFn = async (url, init) => {
      seen.push(init.method);
      assert.ok(init.signal instanceof AbortSignal, 'every request has a timeout');
      const next = replies.shift();
      if (next === 'drop') throw new TypeError('fetch failed');
      return next ? { ok: false, status: next, text: async () => '<Error><Code>X</Code></Error>' } : r2.fetchFn(url, init);
    };
    return { seen, client: createR2({ ...r2Config(ENV), fetchFn, backoff: () => 0 }) };
  };
  const ok = script([503, 'drop', 429]);
  await ok.client.put('a.json', '{}', { contentType: 'application/json', cacheControl: IMMUTABLE });
  assert.equal(ok.seen.length, 4);
  assert.equal(r2.store.get('a.json').body, '{}');
  const down = script([500, 500, 500, 500, 500]);
  await assert.rejects(down.client.put('b.json', '{}', { contentType: 'application/json', cacheControl: IMMUTABLE }), /PUT b\.json failed with HTTP 500/);
  assert.equal(down.seen.length, 4);
  const denied = script([403]);
  await assert.rejects(denied.client.put('c.json', '{}', { contentType: 'application/json', cacheControl: IMMUTABLE }), /HTTP 403/);
  assert.equal(denied.seen.length, 1);
  const absent = script([]);
  assert.equal(await absent.client.get('nothing.json'), null);
  assert.equal(absent.seen.length, 1);
});

const makePages = (countries = ['brazil', 'chad'], extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-pages-'));
  dirs.push(dir);
  const files = { 'index.html': 'i', 'sitemap.xml': 's', 'countries.json': '{}', ...Object.fromEntries(countries.map((c) => [`${c}/index.html`, c])), ...extra };
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), body);
  }
  return dir;
};

test('pages publish: under pages/ with content types, countries.json after the pages, stale keys removed after the listing, nothing else touched', async () => {
  const r2 = fakeR2({ 'manifest.json': '{}', 'pages/index.html': 'old', 'pages/gone/index.html': 'old' });
  const out = await publishPages({ minPages: 1, allowRemovals: true, dir: makePages(['brazil', 'chad'], { 'brazil/share.png': 'png' }), env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  assert.deepEqual(out.removed, ['pages/gone/index.html']);
  assert.equal(out.pages, 3);
  const puts = r2.calls.filter((c) => c.method === 'PUT');
  assert.deepEqual(puts.slice(-3).map((c) => c.key), ['pages/sitemap.xml', 'pages/index.html', 'pages/countries.json']);
  assert.equal(r2.store.get('pages/countries.json').headers['content-type'], 'application/json');
  const type = (k) => r2.store.get(k).headers['content-type'];
  assert.deepEqual([type('pages/brazil/index.html'), type('pages/sitemap.xml'), type('pages/brazil/share.png')], ['text/html; charset=utf-8', 'application/xml; charset=utf-8', 'image/png']);
  assert.ok(puts.every((c) => c.headers['cache-control'] === ROOT_CACHE && c.key.startsWith('pages/')));
  assert.ok(r2.calls.findIndex((c) => c.method === 'DELETE') > r2.calls.findLastIndex((c) => c.method === 'PUT'));
});

test('pages publish: refused without index.html, with another file type, or removing most published pages', async () => {
  const r2 = fakeR2(Object.fromEntries(['index.html', 'a/index.html', 'b/index.html', 'c/index.html', 'd/index.html', 'e/index.html', 'f/index.html'].map((f) => [`pages/${f}`, 'x'])));
  const bare = makePages();
  fs.rmSync(path.join(bare, 'index.html'));
  const run = (dir, more = {}) => publishPages({ minPages: 1, dir, env: ENV, fetchFn: r2.fetchFn, log: () => {}, ...more });
  await assert.rejects(run(bare), /index\.html is missing/);
  await assert.rejects(run(makePages(['brazil'], { 'notes.json': '{}' })), /holds notes\.json/);
  const noList = makePages();
  fs.rmSync(path.join(noList, 'countries.json'));
  await assert.rejects(run(noList), /countries\.json is missing/);
  assert.equal(r2.calls.length, 0);
  await assert.rejects(run(makePages(['brazil'])), /6 of the 7 published pages would be removed/);
  assert.ok(r2.calls.every((c) => c.method === 'GET'));
  const dry = await run(makePages(), { dryRun: true, env: {} });
  assert.equal(dry.sent, false);
});

test('pages publish: an --only run is refused, on the first publish too', async () => {
  const r2 = fakeR2();
  await assert.rejects(publishPages({ minPages: 1, dir: makePages(['brazil'], { PARTIAL: '--only BR' }), env: ENV, fetchFn: r2.fetchFn, log: () => {} }), /partial --only run/);
  assert.equal(r2.calls.length, 0);
});

test('pages publish: a key missing after upload removes nothing', async () => {
  const r2 = fakeR2({ 'pages/gone/index.html': 'old' });
  const lossy = async (url, init) => (init.method === 'PUT' && url.includes('chad') ? { ok: true, status: 200, text: async () => '' } : r2.fetchFn(url, init));
  await assert.rejects(publishPages({ minPages: 1, dir: makePages(), env: ENV, fetchFn: lossy, allowRemovals: true, log: () => {} }), /nothing was removed/);
  assert.ok(r2.store.has('pages/gone/index.html'));
});

test('pages publish: fewer than the minimum is refused, an empty set on a first publish too', async () => {
  const r2 = fakeR2();
  const run = (dir) => publishPages({ dir, env: ENV, fetchFn: r2.fetchFn, log: () => {} });
  await assert.rejects(run(makePages([])), /1 pages is fewer than the minimum of 1000/);
  await assert.rejects(run(makePages()), /3 pages is fewer than the minimum of 1000/);
  assert.equal(r2.calls.length, 0);
});

test('pages publish: removing more than 10% of the published pages needs the flag', async () => {
  const names = Array.from({ length: 19 }, (_, i) => `c${i}`);
  const published = () => fakeR2(Object.fromEntries(['index.html', ...names.map((n) => `${n}/index.html`)].map((f) => [`pages/${f}`, 'x'])));
  const run = (r2, countries, more = {}) => publishPages({ dir: makePages(countries), env: ENV, fetchFn: r2.fetchFn, log: () => {}, minPages: 1, ...more });
  assert.equal((await run(published(), names.slice(2))).removed.length, 2, '10% of 20 is allowed');
  const r2 = published();
  await assert.rejects(run(r2, names.slice(3)), /3 of the 20 published pages would be removed/);
  assert.ok(r2.calls.every((c) => c.method === 'GET'));
  assert.equal((await run(r2, names.slice(3), { allowRemovals: true })).removed.length, 3);
});
