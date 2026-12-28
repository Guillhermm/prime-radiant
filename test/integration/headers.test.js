import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
const rule = config.headers[0];
const header = (name) => rule?.headers.find((h) => h.key === name)?.value;
const csp = () => Object.fromEntries(
  header('Content-Security-Policy').split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]),
);

test('serves the repo root as static output with no build, / is served from web/, /web/ URLs redirect to /, /data/ proxies the R2 bucket', () => {
  assert.equal(config.outputDirectory, '.');
  assert.ok(config.redirects.every((r) => r.source.startsWith('/web') && !r.permanent), 'only temporary redirects from the old /web/ URLs');
  assert.ok(!config.redirects.some((r) => r.source.includes('sw')), '/web/sw.js must never redirect: it unregisters the old worker');
  assert.equal(config.buildCommand, null, 'no synthetic build: production data comes from R2');
  assert.deepEqual(config.rewrites.at(-1), { source: '/data/:path*', destination: 'https://data.primeradiantdata.com/:path*' });
  assert.deepEqual(config.rewrites.find((r) => r.source === '/'), { source: '/', destination: '/web/index.html' });
  assert.deepEqual(config.rewrites.find((r) => r.source === '/sw.js'), { source: '/sw.js', destination: '/web/worker.js' });
  assert.equal(config.framework, null);
});

test('a catch-all rule applies the security headers to every path but the sitemap', () => {
  assert.equal(rule.source, '/:path((?!sitemap\\.xml$|fires/sitemap\\.xml$).*)');
  for (const h of rule.headers) assert.ok(h.key && h.value, `non-empty header ${h.key}`);
});

test('CSP defaults to self, forbids framing and plugins', () => {
  const d = csp();
  assert.deepEqual(d['default-src'], ["'self'"]);
  assert.deepEqual(d['frame-ancestors'], ["'none'"]);
  assert.deepEqual(d['object-src'], ["'none'"]);
  assert.deepEqual(d['base-uri'], ["'self'"]);
});

test('CSP allows no inline or eval script and no wildcard source', () => {
  const d = csp();
  assert.deepEqual(d['script-src'], ["'self'"]);
  for (const sources of Object.values(d)) {
    assert.ok(!sources.includes("'unsafe-inline'") && !sources.includes("'unsafe-eval'") && !sources.includes('*'));
  }
});

test('CSP img-src and connect-src hold only the documented hosts', () => {
  const d = csp();
  assert.deepEqual(d['img-src'], ["'self'", 'data:', 'https://tile.openstreetmap.org']);
  assert.deepEqual(d['connect-src'], ["'self'"]);
});

test('HSTS lasts at least one year', () => {
  const age = Number(/max-age=(\d+)/.exec(header('Strict-Transport-Security'))?.[1]);
  assert.ok(age >= 31536000);
});

test('X-Content-Type-Options is nosniff', () => {
  assert.equal(header('X-Content-Type-Options'), 'nosniff');
});

test('Referrer-Policy still sends the origin cross-site (OSM tile policy needs a Referer)', () => {
  assert.equal(header('Referrer-Policy'), 'strict-origin-when-cross-origin');
});

test('Permissions-Policy disables camera, microphone and geolocation', () => {
  const v = header('Permissions-Policy');
  for (const f of ['camera', 'microphone', 'geolocation']) assert.match(v, new RegExp(`${f}=\\(\\)`));
});

test('CSP allows the manifest and the service worker from self only', () => {
  const d = csp();
  assert.deepEqual(d['manifest-src'], ["'self'"]);
  assert.deepEqual(d['worker-src'], ["'self'"]);
});

test('cross-origin isolation and legacy framing headers are set', () => {
  assert.equal(header('Cross-Origin-Opener-Policy'), 'same-origin');
  assert.equal(header('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.equal(header('X-Frame-Options'), 'DENY');
});

test('Permissions-Policy also disables motion sensors and FLoC', () => {
  for (const f of ['payment', 'usb', 'accelerometer', 'gyroscope', 'magnetometer', 'interest-cohort']) assert.match(header('Permissions-Policy'), new RegExp(`${f}=\\(\\)`));
});

test('the service worker is served at /sw.js, scope /, so it needs no Service-Worker-Allowed; the legacy /web/sw.js file unregisters old installs', () => {
  assert.equal(header('Service-Worker-Allowed'), undefined);
  assert.match(readFileSync(new URL('../../web/worker.js', import.meta.url), 'utf8'), /routeFor/);
  assert.match(readFileSync(new URL('../../web/sw.js', import.meta.url), 'utf8'), /unregister\(\)/);
});

test('.vercelignore deploys only web/ and core/: a data/ folder would shadow the /data/ rewrite', () => {
  const lines = readFileSync(new URL('../../.vercelignore', import.meta.url), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
  assert.equal(lines[0], '/*', 'ignore everything first');
  assert.deepEqual(lines.filter((l) => l.startsWith('!')).sort(), ['!/core', '!/vercel.json', '!/web']);
  assert.ok(lines.includes('*.test.js'), 'test files are not deployed');
});

test('the fire pages are rewritten to pages/ in the bucket, keeping the security headers; their sitemap has the sitemap rule', () => {
  const of = (source) => config.rewrites.find((r) => r.source === source)?.destination;
  const R2 = 'https://data.primeradiantdata.com/pages';
  for (const [source, to] of [['/fires', 'index.html'], ['/fires/', 'index.html'], ['/fires/sitemap.xml', 'sitemap.xml'], ['/fires/countries.json', 'countries.json'],
    ['/fires/:country([a-z0-9-]+)', ':country/index.html'], ['/fires/:country([a-z0-9-]+)/', ':country/index.html'],
    ['/fires/:country([a-z0-9-]+)/:region([a-z0-9-]+)/', ':country/:region/index.html']]) assert.equal(of(source), `${R2}/${to}`, source);
  const caught = new RegExp(`^/${/^\/:path\((.*)\)$/.exec(rule.source)[1]}$`);
  assert.ok(caught.test('/fires/brazil/'));
  assert.ok(!caught.test('/fires/sitemap.xml'));
  assert.deepEqual(config.headers.find((h) => h.source === '/fires/sitemap.xml').headers, config.headers.find((h) => h.source === '/sitemap.xml').headers);
});

test('the sitemap gets the same headers with a CSP that only lets the XML viewer style the tree', () => {
  const site = config.headers.find((h) => h.source === '/sitemap.xml');
  const keys = (r) => r.headers.map((h) => h.key).sort();
  assert.deepEqual(keys(site), keys(rule));
  for (const h of site.headers.filter((x) => x.key !== 'Content-Security-Policy')) assert.equal(h.value, header(h.key), h.key);
  const policy = site.headers.find((h) => h.key === 'Content-Security-Policy').value;
  assert.match(policy, /^default-src 'none';/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.doesNotMatch(policy, /script-src/);
});
