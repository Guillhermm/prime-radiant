import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const cff = read('CITATION.cff');
const pkg = JSON.parse(read('package.json'));
const field = (k) => cff.match(new RegExp(`^${k}: (.+)$`, 'm'))?.[1].trim();

test('CITATION.cff version and license match package.json', () => {
  assert.equal(field('version'), pkg.version);
  assert.equal(field('license'), pkg.license);
});

test('CITATION.cff names both authors listed in NOTICE', () => {
  assert.equal(field('cff-version'), '1.2.0');
  for (const name of ['Zeni', 'Melo']) assert.match(cff, new RegExp(`family-names: ${name}$`, 'm'));
  assert.match(read('NOTICE'), /Guilherme Almeida Zeni and Kauê Melo/);
});
