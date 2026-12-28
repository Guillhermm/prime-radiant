import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nameFit, renderShareImages, shareSvg } from './page-image.js';
import { findChrome } from '../test/e2e/cdp.mjs';

const typical = (medians) => medians.map((median, i) => ({ month: i + 1, median, from: 2003, to: 2025 }));
const model = {
  name: 'Mato Grosso', path: '/fires/brazil/mato-grosso/', country: { name: 'Brazil' }, record: { from: '2000-11', to: '2026-11' },
  months: [{ year: 2020, month: 9, value: 5 }], typical: typical([null, 0, 100, 0, 0, 0, 0, 0, 11779, 0, 0, 0]), peakMonths: [9], peak: { stable: true }, everyMonthlyMedianZero: false,
};

test('the name shrinks over 24 characters and is cut over 36', () => {
  assert.deepEqual(nameFit('Mato Grosso'), { size: 76, text: 'Mato Grosso' });
  assert.equal(nameFit('a'.repeat(25)).size, 56);
  assert.equal(nameFit('Vatovavy-Fitovinany, Atsimo-Atsinanana and 3 more').text, 'Vatovavy-Fitovinany, Atsimo…');
  assert.equal(nameFit("Libertador General Bernardo O'Higgins").text, 'Libertador General Bernardo…');
  assert.equal(nameFit('a'.repeat(37)).text, `${'a'.repeat(35)}…`);
});

test('the image names the place, its peak and the peak count, escaped', () => {
  const svg = shareSvg(model);
  assert.match(svg, />Brazil · satellite fire record 2000–2026</);
  assert.match(svg, />Fire usually peaks around September</);
  assert.match(svg, />11,779</);
  assert.match(svg, />Median fire-cell-days per month, 2003–2025\. Data: NASA FIRMS</);
  assert.equal(svg.match(/rx=/g).length, 2, 'no bar for a zero or a missing median');
  assert.match(shareSvg({ ...model, country: null }), />Satellite fire record 2000–2026</);
  assert.match(shareSvg({ ...model, name: 'N\'zi <b>&' }), />N&#39;zi &lt;b&gt;&amp;</);
});

test('months that print the peak count are highlighted and labeled alike', () => {
  const svg = shareSvg({ ...model, typical: typical([0, 0, 0, 0, 0, 0, 1, 1.0033, 0, 0, 0, 0]), peakMonths: [8] });
  assert.equal(svg.match(/<rect [^>]*fill="#fbba1f"/g).length, 2);
  assert.equal(svg.match(/>1</g).length, 2);
});

test('an unstable peak highlights no bar and keeps the highest count', () => {
  const svg = shareSvg({ ...model, peak: { stable: false } });
  assert.match(svg, />No single month stands out from year to year</);
  assert.doesNotMatch(svg, /<rect [^>]*fill="#fbba1f"/);
  assert.match(svg, />11,779</);
});

test('a place without a peak has an empty axis', () => {
  const svg = shareSvg({ ...model, typical: typical(Array(12).fill(0)), peakMonths: [], everyMonthlyMedianZero: true });
  assert.match(svg, />Every monthly median is 0</);
  assert.doesNotMatch(svg, /rx=/);
});

test('without Chrome, or with one that does not start, no image is written and nothing throws', async () => {
  const lines = [];
  const log = (l) => lines.push(l);
  const fileOf = () => assert.fail('no file');
  assert.equal((await renderShareImages([model], fileOf, { chrome: null, log })).size, 0);
  assert.equal((await renderShareImages([model], fileOf, { chrome: '/nonexistent/chrome', log })).size, 0);
  assert.equal((await renderShareImages([model], fileOf, { chrome: process.execPath, log })).size, 0);
  assert.match(lines[0], /Chrome not found/);
  assert.match(lines[1], /Chrome not found/);
  assert.match(lines[2], /stopped at 0 of 1/);
});

test('Chrome draws a 1200x630 PNG per place, each its own', { skip: findChrome() ? false : 'Chrome not found' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-share-'));
  const other = { ...model, name: 'Acre', path: '/fires/brazil/acre/' };
  const fileOf = (m) => path.join(dir, m.path, 'share.png');
  try {
    const done = await renderShareImages([model, other], fileOf, { log: () => {} });
    assert.deepEqual([...done], [model.path, other.path]);
    const [a, b] = [model, other].map((m) => fs.readFileSync(fileOf(m)));
    assert.deepEqual([a.readUInt32BE(16), a.readUInt32BE(20)], [1200, 630]);
    assert.ok(!a.equals(b));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
