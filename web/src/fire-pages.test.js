import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fireCountries, loadCountries, validCountries } from './fire-pages.js';

const body = (countries, schema = 1) => ({ schema, countries });

test('countries.json: names and paths of the documented shape', () => {
  assert.deepEqual(validCountries(body([{ name: 'Brazil', path: '/fires/brazil/', extra: 1 }])), [{ name: 'Brazil', path: '/fires/brazil/' }]);
  assert.deepEqual(validCountries(body([])), []);
});

test('countries.json: optional aliases are non-empty names', () => {
  const entry = { name: 'Eswatini', path: '/fires/eswatini/' };
  assert.deepEqual(validCountries(body([{ ...entry, aliases: ['Swaziland'] }])), [{ ...entry, aliases: ['Swaziland'] }]);
  for (const aliases of ['Swaziland', [''], [1], null]) assert.equal(validCountries(body([{ ...entry, aliases }])), null, String(aliases));
});

test('countries.json: one bad entry, another schema or another shape rejects the whole file', () => {
  for (const path of ['https://evil.example/', '//evil.example/', '/fires/', '/fires/brazil', '/fires/brazil/para/', '/fires/../x/', '/fires/Brazil/', 'javascript:alert(1)', null]) {
    assert.equal(validCountries(body([{ name: 'Brazil', path: '/fires/brazil/' }, { name: 'X', path }])), null, String(path));
  }
  assert.equal(validCountries(body([{ name: ' ', path: '/fires/x/' }])), null);
  assert.equal(validCountries(body([], 2)), null);
  assert.equal(validCountries([]), null);
  assert.equal(validCountries(null), null);
});

test('a missing, broken or invalid file gives no countries', async () => {
  const answer = (ok, json) => async () => ({ ok, json });
  assert.deepEqual(await loadCountries(answer(true, async () => body([{ name: 'Fiji', path: '/fires/fiji/' }]))), [{ name: 'Fiji', path: '/fires/fiji/' }]);
  assert.deepEqual(await loadCountries(answer(false, async () => body([]))), []);
  assert.deepEqual(await loadCountries(answer(true, async () => { throw new SyntaxError('html'); })), []);
  assert.deepEqual(await loadCountries(answer(true, async () => ({}))), []);
  assert.deepEqual(await loadCountries(async () => { throw new TypeError('offline'); }), []);
});

test('the search and the hottest list share one request', async () => {
  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = async () => { asked++; return { ok: true, json: async () => body([]) }; };
  try {
    assert.deepEqual(await Promise.all([fireCountries(), fireCountries()]), [[], []]);
    await fireCountries();
    assert.equal(asked, 1);
  } finally { globalThis.fetch = real; }
});
