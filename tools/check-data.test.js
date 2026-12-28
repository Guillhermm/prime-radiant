import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staticUrls, coarseUrls, chunkUrlsOf, outlookUrls, problemOf, pool, probe } from './check-data.mjs';

const R = 'https://x.test/';
const manifest = { base_url: 'data/v/1/', tiles: ['x1y1', 'x2y2'], chunks: { deg: 1 }, domain: { file: 'domain.json' }, masked: { file: 'masked.json' } };

test('staticUrls lists the files next to the tiles, skipping those the build lacks', () => {
  assert.deepEqual(staticUrls(manifest, R), [R + 'data/v/1/domain.json', R + 'data/v/1/masked.json', R + 'data/v/1/overview.json', R + 'data/v/1/places.json', R + 'data/v/1/global.json']);
});

test('coarseUrls and chunkUrlsOf follow the manifest and the 1 deg rows', () => {
  assert.deepEqual(coarseUrls(manifest, R), [R + 'data/v/1/tiles/1/x1y1.json', R + 'data/v/1/tiles/1/x2y2.json']);
  assert.deepEqual(chunkUrlsOf(manifest, 'x1y1', { cell: [7, 3, 7] }, R), [R + 'data/v/1/tiles/0.1/x1y1/3.json', R + 'data/v/1/tiles/0.1/x1y1/7.json']);
});

test('outlookUrls puts each manifest tile under its own folder', () => {
  const urls = outlookUrls({ 'data/outlook/manifest.json': { tiles: ['x1y1'] }, 'data/outlook/hindcast/manifest.json': null }, R);
  assert.deepEqual(urls, [R + 'data/outlook/manifest.json', R + 'data/outlook/tiles/x1y1.json', R + 'data/outlook/hindcast/manifest.json']);
  assert.deepEqual(outlookUrls({ 'data/outlook/manifest.json': { bundle: 'tiles.json' } }, R), [R + 'data/outlook/manifest.json', R + 'data/outlook/tiles.json']);
});

test('problemOf flags non-200, empty and unparseable bodies', () => {
  assert.equal(problemOf(200, '{"a":1}'), null);
  assert.equal(problemOf(404, ''), 'HTTP 404');
  assert.equal(problemOf(200, ''), 'empty body');
  assert.equal(problemOf(200, '{"a"'), 'body is not valid JSON');
});

test('pool never runs more than the limit at once', async () => {
  let now = 0;
  let peak = 0;
  await pool([1, 2, 3, 4, 5, 6, 7], 3, async () => { now += 1; peak = Math.max(peak, now); await new Promise((r) => setTimeout(r, 2)); now -= 1; });
  assert.equal(peak, 3);
});

const answer = (body, status = 200) => ({ status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('probe reports an empty chunk, a 404 and a network error, and counts every object', async () => {
  const files = {
    'data/manifest.json': { base_url: 'data/v/1/' },
    'data/v/1/manifest.json': { base_url: 'data/v/1/', tiles: ['x1y1'], chunks: { deg: 1 } },
    'data/v/1/overview.json': {}, 'data/v/1/global.json': {},
    'data/v/1/tiles/1/x1y1.json': { cell: [3, 4, 5] },
    'data/v/1/tiles/0.1/x1y1/3.json': '',
    'data/v/1/tiles/0.1/x1y1/4.json': {},
    'data/outlook/manifest.json': { tiles: ['x1y1'] },
    'data/outlook/hindcast/manifest.json': {},
    'data/outlook/report.json': {},
    'data/outlook/tiles/x1y1.json': {},
  };
  const fetchFn = async (url) => {
    const path = url.replace(R, '');
    if (path.endsWith('x1y1/5.json')) throw new Error('reset');
    return path in files ? answer(files[path]) : answer('', 404);
  };
  const { checked, problems } = await probe({ site: 'https://x.test/', fetchFn });
  assert.equal(checked, 13);
  assert.deepEqual(problems.map((p) => [p.url.replace(R, ''), p.problem]).sort(), [
    ['data/v/1/places.json', 'HTTP 404'],
    ['data/v/1/tiles/0.1/x1y1/3.json', 'empty body'],
    ['data/v/1/tiles/0.1/x1y1/5.json', 'no answer (reset)'],
  ]);
});
