import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CACHE_VERSION, SHELL_CACHE, DATA_CACHE, SHELL_FILES, shellUrls, routeFor, staleCaches, cacheable, networkFirst, shellResponse } from './sw-lib.js';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const SCOPE = 'http://localhost:8433/';
const req = (url, method = 'GET') => ({ url, method });

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

test('cache names carry the version', () => {
  assert.match(CACHE_VERSION, /^v\d+$/);
  assert.equal(SHELL_CACHE, `pr-shell-${CACHE_VERSION}`);
  assert.equal(DATA_CACHE, `pr-data-${CACHE_VERSION}`);
});

test('every precached file exists, with no duplicates', () => {
  assert.equal(new Set(SHELL_FILES).size, SHELL_FILES.length);
  for (const p of SHELL_FILES) {
    if (p === './') continue;
    assert.ok(existsSync(join(repo, 'web', p)), `${p} exists`);
  }
});

test('every runtime file under web/ and core/ is precached (drift guard)', () => {
  // robots.txt, sitemap.xml and the share image are for crawlers and link previews, not the offline app.
  // styles/page.css styles the /fires/ pages, which are served from R2 and are not part of the app shell.
  const skip = (f) => /\/\.[^/]+$/.test(f) || f.endsWith('.test.js') || f.endsWith('/web/sw.js') || f.endsWith('/web/worker.js') || f.endsWith('/web/src/sw-lib.js') || /OFL-|LICENSE$/.test(f) || /\/web\/(robots\.txt|sitemap\.xml|og-image\.png|styles\/page\.css)$/.test(f);
  const files = [...walk(join(repo, 'web')), ...walk(join(repo, 'core'))].filter((f) => !skip(f))
    .map((f) => relative(join(repo, 'web'), f));
  const missing = files.filter((f) => !SHELL_FILES.includes(f));
  assert.deepEqual(missing, [], 'add these to SHELL_FILES in sw-lib.js and bump CACHE_VERSION');
});

test('shellUrls resolves against the scope, so localhost and production share one list', () => {
  const urls = shellUrls(SCOPE);
  assert.ok(urls.includes('http://localhost:8433/'));
  assert.ok(urls.includes('http://localhost:8433/core/index.js'));
  assert.ok(shellUrls('https://primeradiant.zenus.systems/').includes('https://primeradiant.zenus.systems/src/main.js'));
});

test('routing: shell, data, tiles and non-GET', () => {
  assert.equal(routeFor(req('http://localhost:8433/src/main.js'), SCOPE), 'shell');
  assert.equal(routeFor(req('http://localhost:8433/?fixtures=1'), SCOPE), 'shell');
  assert.equal(routeFor(req('http://localhost:8433/core/grid.js'), SCOPE), 'shell');
  assert.equal(routeFor(req('http://localhost:8433/data/manifest.json'), SCOPE), 'network-first');
  assert.equal(routeFor(req('http://localhost:8433/data/v/20261115/overview.json'), SCOPE), 'network-first', 'overview.json is data, cached like the manifest');
  assert.equal(routeFor(req('http://localhost:8433/data/v/20261115/hotspots/x17y13.json'), SCOPE), 'bypass', 'hotspot rows are large one-off downloads');
  assert.equal(routeFor(req('http://localhost:8433/data/hotspots/x17y13.json'), SCOPE), 'bypass');
  assert.equal(routeFor(req('http://localhost:8433/data/v/20261115/tiles/1/hotspots.json'), SCOPE), 'network-first', 'only the folder is bypassed');
  assert.equal(routeFor(req('http://localhost:8433/fixtures/manifest.json'), SCOPE), 'network-first');
  assert.equal(routeFor(req('http://localhost:8433/data/v/20261208/tiles/0.1/x17y13/54.json'), SCOPE), 'network-first', '1 deg chunks are data too');
  assert.equal(routeFor(req('https://tile.openstreetmap.org/3/1/2.png'), SCOPE), 'bypass');
  assert.equal(routeFor(req('http://localhost:8433/src/main.js', 'POST'), SCOPE), 'bypass');
  assert.equal(routeFor(req('http://localhost:8433/unknown.js'), SCOPE), 'bypass');
});

test('staleCaches drops only older pr- caches', () => {
  assert.deepEqual(staleCaches([SHELL_CACHE, DATA_CACHE, 'pr-shell-v0', 'pr-data-v0', 'other-app']), ['pr-shell-v0', 'pr-data-v0']);
});

test('manifest has a stable scoped id, relative start_url/scope and standalone display', () => {
  const m = JSON.parse(readFileSync(join(repo, 'web/manifest.webmanifest'), 'utf8'));
  assert.equal(m.id, '/prime-radiant');
  assert.equal(m.start_url, './');
  assert.equal(m.scope, './');
  assert.equal(m.display, 'standalone');
  assert.ok(m.name && m.short_name && m.description);
  assert.ok(m.icons.length > 0 && m.icons.every((i) => existsSync(join(repo, 'web', i.src))));
  const tokens = readFileSync(join(repo, 'web/styles/tokens.css'), 'utf8');
  assert.ok(tokens.includes(`--color-bg: ${m.background_color}`));
});

const res = (status = 200, type = 'basic') => ({ status, type, ok: status >= 200 && status < 300, clone() { return this; } });
const fakeCache = ({ put = async () => {}, hit = null } = {}) => {
  const puts = [];
  return { puts, match: async () => hit, put: (k, r) => { puts.push(k); return put(k, r); } };
};

test('cacheable: only a complete basic 200', () => {
  assert.equal(cacheable(res()), true);
  assert.equal(cacheable(res(206)), false);
  assert.equal(cacheable(res(404)), false);
  assert.equal(cacheable(res(0, 'opaque')), false);
  assert.equal(cacheable(null), false);
});

test('network-first: a rejecting Cache.put is swallowed and the page still gets the response', async () => {
  const pending = [];
  const cache = fakeCache({ put: async () => { throw new Error('NetworkError: Cache.put() encountered a network error'); } });
  const r = res();
  const out = await networkFirst({ url: 'https://x/data/a.bin' }, { cache, fetch: async () => r, waitUntil: (p) => pending.push(p) });
  assert.equal(out, r);
  assert.equal(cache.puts.length, 1);
  await Promise.all(pending);
});

test('network-first: a 206 is not stored; offline falls back to the cache', async () => {
  const cache = fakeCache({ hit: 'cached' });
  await networkFirst({ url: 'u' }, { cache, fetch: async () => res(206) });
  assert.equal(cache.puts.length, 0);
  assert.equal(await networkFirst({ url: 'u' }, { cache, fetch: async () => { throw new TypeError('offline'); } }), 'cached');
  await assert.rejects(networkFirst({ url: 'u' }, { cache: fakeCache(), fetch: async () => { throw new TypeError('offline'); } }), TypeError);
});

test('shell: cached copy answers, the refresh put may reject without an unhandled rejection', async () => {
  const pending = [];
  const cache = fakeCache({ hit: 'cached', put: async () => { throw new Error('NetworkError'); } });
  const out = await shellResponse({ url: 'https://x/src/main.js?v=1' }, { cache, fetch: async () => res(), waitUntil: (p) => pending.push(p) });
  assert.equal(out, 'cached');
  await Promise.all(pending);
  await Promise.all(pending);
  assert.deepEqual(cache.puts, ['https://x/src/main.js']);
  const miss = fakeCache({ put: async () => { throw new Error('NetworkError'); } });
  const r = res();
  assert.equal(await shellResponse({ url: 'https://x/a' }, { cache: miss, fetch: async () => r }), r);
});
