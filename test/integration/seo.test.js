import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ANALYTICS_SCRIPT } from '../../tools/serve.mjs';

const read = (p) => readFileSync(fileURLToPath(new URL(`../../${p}`, import.meta.url)), 'utf8');
const html = read('web/index.html');
const ORIGIN = 'https://primeradiant.zenus.systems';
const meta = (attr, name) => new RegExp(`<meta ${attr}="${name}" content="([^"]*)">`).exec(html)?.[1];

test('title and description fit what search results show', () => {
  const title = /<title>([^<]*)<\/title>/.exec(html)[1];
  assert.ok(title.startsWith('Prime Radiant') && title.length <= 60, title);
  const desc = meta('name', 'description');
  assert.ok(desc.length >= 70 && desc.length <= 160, `${desc.length} chars`);
});

test('canonical, og:url, the JSON-LD url and the sitemap name the same page', () => {
  const canonical = /<link rel="canonical" href="([^"]+)">/.exec(html)[1];
  assert.equal(canonical, `${ORIGIN}/`);
  assert.equal(meta('property', 'og:url'), canonical);
  const ld = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.equal(ld['@type'], 'WebApplication');
  assert.equal(ld.url, canonical);
  const locs = [...read('web/sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, [canonical]);
  assert.match(read('web/sitemap.xml'), /^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/);
  assert.match(read('web/robots.txt'), new RegExp(`^Sitemap: ${ORIGIN}/sitemap.xml$`, 'm'));
});

test('share image: absolute URL to the committed 1200x630 file, same image for X', () => {
  const img = meta('property', 'og:image');
  assert.equal(img, `${ORIGIN}/og-image.png`);
  assert.equal(meta('name', 'twitter:image'), img);
  assert.equal(meta('property', 'og:image:width'), '1200');
  assert.equal(meta('property', 'og:image:height'), '630');
  assert.equal(meta('name', 'twitter:card'), 'summary_large_image');
  const png = readFileSync(fileURLToPath(new URL('../../web/og-image.png', import.meta.url)));
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
});

test('Vercel Web Analytics loads from the same origin, so the CSP stays at self', () => {
  assert.ok(html.includes(`<script defer src="${ANALYTICS_SCRIPT}"></script>`));
  const csp = JSON.parse(read('vercel.json')).headers[0].headers.find((h) => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /connect-src 'self';/);
});

test('crawlers without JavaScript get a heading and the same claims as the description', () => {
  const ns = /<noscript>([\s\S]*?)<\/noscript>/.exec(html)[1];
  assert.match(ns, /<h1>Prime Radiant/);
  for (const w of ['MODIS', 'VIIRS', 'NASA FIRMS', 'since 2000']) assert.ok(ns.includes(w), w);
});

test('Google Search Console ownership token is in the head', () => {
  assert.equal(meta('name', 'google-site-verification'), 'rkg6DyBZ44QyNpVlFY7fIc9RAp6hZkBTdyDLKzNcZQI');
});
