import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { findChrome, launch } from './cdp.mjs';
import { createStaticServer, loadSite } from '../../tools/serve.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = findChrome();
const skip = chrome ? false : 'no Chrome found (set CHROME_PATH to run the end-to-end tests)';
if (!chrome && process.env.REQUIRE_CHROME) throw new Error('REQUIRE_CHROME is set but no Chrome was found');

let server;
let browser;
let base;

before(async () => {
  if (skip) return;
  const site = await loadSite(root, { extra: ['fixtures'] });
  const serveFile = createStaticServer(site).listeners('request')[0];
  // The fixtures' manifest has no `chunks` (the publish tests start from it); this origin adds it.
  server = createServer(async (req, res) => {
    if (new URL(req.url, 'http://x').pathname !== '/fixtures/manifest.json') return serveFile(req, res);
    const m = JSON.parse(await readFile(new URL('../../fixtures/manifest.json', import.meta.url), 'utf8'));
    res.writeHead(200, { ...site.headers, 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ...m, chunks: { deg: 1 } }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(chrome);
});

after(async () => {
  await browser?.close();
  server?.close();
});

test('chunked fixtures: an example loads its 1 deg tile and only the chunks it touches, never the whole fine tile', { skip }, async () => {
  const page = await browser.newPage({ width: 1280, height: 900 });
  await page.goto(`${base}/?fixtures=1`);
  const EXAMPLE = '.ex.chip-example, .pv-cta:not([disabled]):not([hidden])';
  await page.until(`document.querySelector('${EXAMPLE}')`, 'first-run example cards');
  await page.click(EXAMPLE);
  await page.until(`document.querySelector('.view-calendar .cal-grid') && !document.querySelector('.view-calendar').hidden`, 'calendar after an example');
  const urls = await page.evaluate(`performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname).filter((p) => p.includes('/tiles/'))`);
  assert.ok(urls.includes('/fixtures/tiles/1/x17y13.json'), 'the 1 deg tile');
  assert.ok(urls.some((p) => /^\/fixtures\/tiles\/0\.1\/x17y13\/\d+\.json$/.test(p)), 'at least one chunk');
  assert.ok(!urls.includes('/fixtures/tiles/0.1/x17y13.json'), 'not the 10 deg fine tile');
  // Where data/outlook/ is not served (CI) the Outlook probe is one expected 404, as in app.test.js.
  assert.deepEqual(page.problems.filter((p) => !/404 .*\/data\/outlook\/report\.json/.test(p)), []);
  await page.close?.();
});
