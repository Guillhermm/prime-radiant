import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8');
const publish = read('publish-data.yml');
const outlook = read('outlook.yml');
const pages = read('pages.yml');
const stepIndex = (yml, name) => yml.indexOf(`- name: ${name}`);

test('publish-data runs monthly and on demand, fetching the area API with the MAP_KEY secret', () => {
  assert.match(publish, /schedule:\n\s+- cron: '0 3 2 \* \*'/);
  assert.match(publish, /workflow_dispatch:/);
  assert.match(publish, /node tools\/fetch-area\.mjs --world --from "\$FROM" --to "\$LAST" --out raw\/area\b/);
  assert.match(publish, /MAP_KEY: \$\{\{ secrets\.MAP_KEY \}\}/);
  assert.match(publish, /--products raw\/area\/products\.json/);
});

test('publish-data hardcodes no year: the zip year is probed and the area window follows it', () => {
  const code = publish.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /\b20\d\d\b/);
  assert.match(code, /fetch-country\.mjs --scope global --out raw\/global --to latest/);
  assert.match(code, /FROM="\$\(\(ZIP_YEAR \+ 1\)\)-01-01"/);
  assert.match(code, /if \[\[ "\$LAST" < "\$FROM" \]\]/);
  assert.match(code, /AREA_ARGS=\(--in raw\/area --products raw\/area\/products\.json\)/);
});

test('publish-data names the last complete month for the hotspot export in both builds', () => {
  assert.match(publish, /HOT="\$\(date -u -d "\$\(date -u \+%Y-%m-01\) -1 day" \+%Y-%m\)"/);
  assert.equal(publish.match(/pipeline\/build\.js [^\n]*--hotspots-month "\$HOT"/g).length, 2);
});

test('publish-data tests before any download and publishes last', () => {
  const order = ['Test', 'Download the FIRMS country files', 'Download the rest from the FIRMS area API (world)', 'Build tiles', 'Publish to R2'].map((n) => stepIndex(publish, n));
  assert.ok(order.every((i) => i > 0), 'every step exists');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'steps in this order');
});

test('outlook runs after a successful publish-data run and keeps its own monthly fallback', () => {
  assert.match(outlook, /workflow_run:\n\s+workflows: \[publish-data\]\n\s+types: \[completed\]/);
  assert.match(outlook, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(outlook, /- cron: '15 4 3 \* \*'/);
});

test('outlook downloads the build\'s daily-share.json for the live months, and runs on without it', () => {
  assert.match(outlook, /if ! curl -fsS -o raw\/build\/daily-share\.json "\$BASE\/v\/\$VERSION\/daily-share\.json"; then\n\s+rm -f raw\/build\/daily-share\.json/);
  assert.ok(outlook.indexOf('raw/build/daily-share.json') < outlook.indexOf('node pipeline/outlook.js --data raw/build'));
});

test('outlook publishes only a forecast that has tiles', () => {
  assert.match(outlook, /if \[ "\$MODE" != "forecast" \]; then/);
  assert.match(outlook, /if \[ "\$TILES" = "0" \]; then/);
  assert.ok(stepIndex(outlook, 'Publish to R2 (forecast only)') > stepIndex(outlook, 'Build the outlook'));
});

test('actions are pinned to commit SHAs', () => {
  for (const yml of [publish, outlook, pages]) {
    for (const [, ref] of yml.matchAll(/uses: [\w-]+\/[\w-]+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
  }
});

test('pages runs by hand and after a successful publish-data run, tests first, then generates and publishes', () => {
  assert.match(pages, /workflow_dispatch:/);
  assert.match(pages, /workflow_run:\n\s+workflows: \[publish-data\]\n\s+types: \[completed\]/);
  assert.match(pages, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.doesNotMatch(pages, /schedule:/);
  assert.match(pages, /node pipeline\/pages\.js --base https:\/\/data\.primeradiantdata\.com --admin1 raw\/ne\/admin1\.geojson --out raw\/pages\n/);
  // The same Natural Earth file the build makes its region masks from, by URL and hash.
  for (const re of [/https:\/\/raw\.githubusercontent\.com\/nvkelso\/\S+/, /[0-9a-f]{64}  raw\/ne\/admin1\.geojson/]) assert.equal(pages.match(re)?.[0], publish.match(re)?.[0], String(re));
  assert.match(pages, /node pipeline\/publish\.js --pages --in raw\/pages/);
  const order = ['Test', 'Generate the pages', 'Publish to R2'].map((n) => stepIndex(pages, n));
  assert.ok(order.every((i) => i > 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});
