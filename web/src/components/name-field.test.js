import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comboKey, countText, SEARCH_COPY, searchMessage } from './name-field.js';

const closed = { open: false, active: -1, count: 3 };
const at = (active) => ({ open: true, active, count: 3 });

test('Down opens the list on the first option, then moves and wraps', () => {
  assert.deepEqual(comboKey('ArrowDown', closed), { open: true, active: 0 });
  assert.deepEqual(comboKey('ArrowDown', at(0)), { open: true, active: 1 });
  assert.deepEqual(comboKey('ArrowDown', at(2)), { open: true, active: 0 });
  assert.deepEqual(comboKey('ArrowDown', at(-1)), { open: true, active: 0 });
});

test('Alt+Down opens the list without choosing an option', () => {
  assert.deepEqual(comboKey('ArrowDown', closed, { alt: true }), { open: true, active: -1 });
  assert.deepEqual(comboKey('ArrowDown', at(1), { alt: true }), { open: true, active: 1 });
});

test('Up opens the list on the last option, then moves and wraps', () => {
  assert.deepEqual(comboKey('ArrowUp', closed), { open: true, active: 2 });
  assert.deepEqual(comboKey('ArrowUp', at(2)), { open: true, active: 1 });
  assert.deepEqual(comboKey('ArrowUp', at(0)), { open: true, active: 2 });
  assert.deepEqual(comboKey('ArrowUp', at(-1)), { open: true, active: 2 });
});

test('arrows do nothing without suggestions', () => {
  assert.equal(comboKey('ArrowDown', { open: false, active: -1, count: 0 }), null);
  assert.equal(comboKey('ArrowUp', { open: false, active: -1, count: 0 }), null);
});

test('Enter picks the active option and closes; without one it is left to the form', () => {
  assert.deepEqual(comboKey('Enter', at(1)), { open: false, active: -1, pick: 1 });
  assert.equal(comboKey('Enter', at(-1)), null);
  assert.equal(comboKey('Enter', closed), null);
});

test('Escape closes an open list; on a closed one it is left to the sheet', () => {
  assert.deepEqual(comboKey('Escape', at(1)), { open: false, active: -1 });
  assert.equal(comboKey('Escape', closed), null);
});

test('other keys belong to the text field', () => {
  for (const k of ['a', 'Home', 'End', 'ArrowLeft', 'Tab', 'Backspace']) assert.equal(comboKey(k, at(0)), null);
});

test('countText words the number of matches', () => {
  assert.equal(countText(0), '');
  assert.match(countText(1), /^1 place matches/);
  assert.match(countText(8), /^8 places match/);
});

test('the Home search speaks only when there is text and no match to show', () => {
  const at = (query, status, count = 0) => searchMessage({ query, status, count });
  assert.equal(at('', 'loading'), null);
  assert.equal(at('  ', 'failed'), null, 'blank text says nothing');
  assert.equal(at('cali', 'loading'), 'loading');
  assert.equal(at('cali', 'failed'), 'failed');
  assert.equal(at('cali', 'ready', 1), null);
  assert.equal(at('zzz', 'ready', 0), 'none');
  assert.equal(`${SEARCH_COPY.none('zzz')}${SEARCH_COPY.draw}.`, 'No place called "zzz". Try the country, or draw an area.');
});

test('the Home search without its country list never says a country does not exist', () => {
  const at = (countries, count = 0) => searchMessage({ query: 'Netherlands', status: 'ready', count, countries });
  assert.equal(at(true), 'none');
  assert.equal(at(false), 'noCountries');
  assert.equal(at(false, 2), null, 'a state that matches is still listed');
  assert.equal(`${SEARCH_COPY.noCountries('Netherlands')}${SEARCH_COPY.draw}.`, 'Country pages did not load. Try a state or province, or draw an area.');
});
