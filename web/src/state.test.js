import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkMessage, parseHash, serializeHash, defaultState, createStore, validateBbox, cleanName, NAME_MAX } from './state.js';
import { VIEWS } from './views.js';

// Sensors is enabled only with ?preview=1; these tests use it as a non-default view.
const views = VIEWS.map((v) => ({ ...v, enabled: true }));

const span = { from: '2012-01', to: '2025-12' };
const full = { bbox: [-60.5, -15, -50, -5.25], shape: null, region: null, name: 'São Félix & Co', from: '2020-01', to: '2023-12', view: 'sensors', layer: 'anomaly' };

test('round trip parse(serialize(s)) equals s', () => {
  for (const [s, sp] of [[full, span], [defaultState(), null], [{ ...full, bbox: null, name: null }, span], [{ ...full, name: null }, span], [defaultState({ span }), span]]) {
    const { state, errors } = parseHash(serializeHash(s), { span: sp, views });
    assert.deepEqual(errors, []);
    assert.deepEqual(state, s);
  }
});

test('serialize uses the documented format', () => {
  assert.equal(serializeHash(full), '#aoi=bbox:-60.5,-15,-50,-5.25&name=S%C3%A3o%20F%C3%A9lix%20%26%20Co&from=2020-01&to=2023-12&view=sensors&layer=anomaly');
});

test('empty and missing hash give defaults without errors', () => {
  for (const h of ['', '#', undefined]) {
    const r = parseHash(h);
    assert.deepEqual(r.state, defaultState());
    assert.deepEqual(r.errors, []);
  }
});

test('unknown keys are ignored', () => {
  const r = parseHash('#foo=1&view=sensors', { views });
  assert.equal(r.state.view, 'sensors');
  assert.deepEqual(r.errors, []);
});

const bad = (hash, field, opts) => {
  const r = parseHash(hash, opts);
  assert.ok(r.errors.some((e) => e.field === field && e.reason), `${hash} should fail on ${field}`);
  return r.state;
};

test('invalid bbox cases fall back with a reason', () => {
  for (const h of [
    '#aoi=bbox:1,2,3', '#aoi=bbox:a,b,c,d', '#aoi=foo', '#aoi=bbox:,,,',
    '#aoi=bbox:0,-91,10,10', '#aoi=bbox:0,0,10,91',
    '#aoi=bbox:-181,0,10,10', '#aoi=bbox:0,0,181,10',
    '#aoi=bbox:10,0,10,5', '#aoi=bbox:20,0,10,5',
    '#aoi=bbox:0,5,10,5', '#aoi=bbox:0,6,10,5',
  ]) assert.equal(bad(h, 'bbox').bbox, null);
});

test('area cap is a parameter, off by default', () => {
  assert.equal(parseHash('#aoi=bbox:-100,-50,100,50').errors.length, 0);
  assert.equal(bad('#aoi=bbox:0,0,10,10', 'bbox', { maxAreaDeg2: 99 }).bbox, null);
  assert.deepEqual(parseHash('#aoi=bbox:0,0,10,10', { maxAreaDeg2: 100 }).state.bbox, [0, 0, 10, 10]);
});

test('invalid dates fall back', () => {
  for (const h of ['#from=2020', '#from=2020-13', '#from=2020-00', '#to=abc', '#from=']) {
    const key = h.startsWith('#from') ? 'from' : 'to';
    assert.equal(bad(h, key)[key], null);
  }
});

test('dates outside the span fall back to the span defaults', () => {
  assert.equal(bad('#from=2000-01', 'from', { span }).from, span.from);
  assert.equal(bad('#to=2030-01', 'to', { span }).to, span.to);
  assert.equal(parseHash('#from=2012-01&to=2025-12', { span }).errors.length, 0);
});

test('from after to is rejected', () => {
  const r = parseHash('#from=2023-01&to=2020-01');
  assert.equal(r.state.from, null);
  assert.equal(r.state.to, null);
  assert.equal(r.errors.length, 2);
});

test('disabled, unknown view and unknown layer fall back', () => {
  assert.equal(bad('#view=zzz', 'view').view, 'calendar');
  assert.equal(bad('#layer=zzz', 'layer').layer, 'counts');
});

test('one bad field does not discard the others', () => {
  const r = parseHash('#aoi=bad&view=sensors&layer=anomaly', { views });
  assert.equal(r.state.view, 'sensors');
  assert.equal(r.state.layer, 'anomaly');
});

test('validateBbox accepts a good box', () => {
  assert.equal(validateBbox([-10, -10, 10, 10]), null);
});

test('store notifies subscribers, skips no-ops, supports unsubscribe', () => {
  const store = createStore(defaultState());
  const seen = [];
  const off = store.subscribe((s) => seen.push(s.view));
  store.set({ view: 'sensors' });
  store.set({ view: 'sensors' });
  assert.deepEqual(seen, ['sensors']);
  assert.equal(store.get().view, 'sensors');
  off();
  store.set({ view: 'calendar' });
  assert.deepEqual(seen, ['sensors']);
});

test('store treats equal bbox arrays as no change', () => {
  const store = createStore({ ...defaultState(), bbox: [0, 0, 1, 1] });
  let n = 0;
  store.subscribe(() => n++);
  store.set({ bbox: [0, 0, 1, 1] });
  store.set({ bbox: [0, 0, 2, 2] });
  assert.equal(n, 1);
});

test('Sensors, Anomalies and Live open from a link', () => {
  assert.equal(parseHash('#view=sensors').state.view, 'sensors');
  assert.equal(parseHash('#view=anomalies').state.view, 'anomalies');
  assert.equal(parseHash('#view=live').state.view, 'live');
});

test('cleanName trims, strips control characters and caps at 80 characters', () => {
  assert.equal(cleanName('  Pantanal  '), 'Pantanal');
  assert.equal(cleanName('Pan\u0000ta\nnal\u007f'), 'Pantanal');
  assert.equal(cleanName('x'.repeat(100)), 'x'.repeat(NAME_MAX));
  // Code points, not UTF-16 units: a cap never splits a surrogate pair.
  assert.equal([...cleanName('🔥'.repeat(90))].length, NAME_MAX);
  assert.equal(cleanName('a'.repeat(79) + ' b'), 'a'.repeat(79));
});

test('cleanName gives null for empty, blank or non-string input', () => {
  for (const v of ['', '   ', '\u0001\u0002', null, undefined, 42, ['a']]) assert.equal(cleanName(v), null);
});

test('name travels in the hash and comes back cleaned', () => {
  const r = parseHash('#aoi=bbox:-58,-20,-55,-16&name=%20Pantanal%0A%20', { views });
  assert.deepEqual(r.errors, []);
  assert.equal(r.state.name, 'Pantanal');
  assert.equal(parseHash(`#aoi=bbox:-58,-20,-55,-16&name=${'y'.repeat(100)}`).state.name, 'y'.repeat(NAME_MAX));
  assert.equal(parseHash('#aoi=bbox:-58,-20,-55,-16&name=Mato+Grosso').state.name, 'Mato Grosso');
});

test('an empty name falls back to no name with a reason', () => {
  for (const h of ['#aoi=bbox:-58,-20,-55,-16&name=', '#aoi=bbox:-58,-20,-55,-16&name=%20%01']) assert.equal(bad(h, 'name').name, null);
});

test('a name without an area is dropped quietly, and never serialized', () => {
  assert.deepEqual(parseHash('#name=Pantanal'), { state: defaultState(), errors: [] });
  assert.equal(serializeHash({ ...defaultState(), name: 'Pantanal' }), '#view=calendar&layer=counts');
});

test('aoi=region:<id> parses, serializes and wins over a bbox', () => {
  const r = parseHash('#aoi=region:BR-MT&view=calendar');
  assert.equal(r.state.region, 'BR-MT');
  assert.equal(r.state.bbox, null);
  assert.equal(r.errors.length, 0);
  assert.match(serializeHash(r.state), /^#aoi=region:BR-MT&/);
  assert.equal(parseHash(serializeHash(r.state)).state.region, 'BR-MT');
  assert.equal(serializeHash({ ...r.state, bbox: [1, 2, 3, 4] }).includes('bbox'), false);
});

test('a malformed region id falls back and reports it', () => {
  for (const id of ['br-mt', 'BR-', 'BR-ABCD', '../x', 'BR-MT%2F..', 'BR_MT', '']) {
    const r = parseHash(`#aoi=region:${id}`);
    assert.equal(r.state.region, null, id);
    assert.equal(r.errors[0].field, 'region', id);
  }
  assert.equal(defaultState().region, null);
});

test('aoi=circle: and aoi=poly: parse to a shape whose bbox is its bounding box, and round trip', () => {
  const c = parseHash('#aoi=circle:-46.12,-8.40,50&name=Fire%20ring&view=calendar');
  assert.deepEqual([c.errors, c.state.shape, c.state.name], [[], { kind: 'circle', lon: -46.12, lat: -8.4, km: 50 }, 'Fire ring']);
  assert.deepEqual(c.state.bbox, [-46.58, -8.85, -45.66, -7.95]);
  const p = parseHash('#aoi=poly:-50,-10;-46,-12;-45,-8&view=calendar');
  assert.deepEqual([p.errors, p.state.shape.ring, p.state.bbox], [[], [[-50, -10], [-46, -12], [-45, -8]], [-50, -12, -45, -8]]);
  for (const st of [c.state, p.state]) {
    assert.deepEqual(parseHash(serializeHash(st), { views }).state, st);
    assert.match(serializeHash(st), /^#aoi=(circle|poly):/);
  }
  assert.equal(serializeHash(p.state).startsWith('#aoi=poly:-50.00,-10.00;-46.00,-12.00;-45.00,-8.00&'), true);
});

test('a link with more decimals is rounded to 2 before anything reads it', () => {
  assert.deepEqual(parseHash('#aoi=circle:-46.1249,-8.4,49.6').state.shape, { kind: 'circle', lon: -46.12, lat: -8.4, km: 50 });
});

test('a bad shape in the link falls back to no area with the reason', () => {
  for (const h of ['#aoi=circle:0,0,5000', '#aoi=circle:x', '#aoi=poly:0,0;1,1;1,0;0,1', '#aoi=poly:0,0;1,1', '#aoi=poly:0.01,0.01;0.04,0.01;0.01,0.04']) {
    const r = parseHash(h);
    assert.deepEqual([r.state.shape, r.state.bbox, r.errors[0]?.field], [null, null, 'shape'], h);
  }
});

test('the store treats the same shape from a new parse as unchanged', () => {
  const store = createStore(parseHash('#aoi=circle:1,2,30').state);
  let calls = 0;
  store.subscribe(() => { calls += 1; });
  store.set(parseHash('#aoi=circle:1,2,30').state);
  assert.equal(calls, 0);
  store.set(parseHash('#aoi=circle:1,2,31').state);
  assert.equal(calls, 1);
});

test('view=outlook opens the Outlook tab, and an unknown view says the calendar is shown', () => {
  assert.deepEqual(parseHash('#view=outlook'), { state: { ...defaultState(), view: 'hindcast' }, errors: [] });
  assert.match(serializeHash(parseHash('#aoi=bbox:1,2,3,4&view=outlook').state), /view=hindcast/);
  assert.deepEqual(parseHash('#view=nope').errors, [{ field: 'view', reason: 'unknown view' }]);
  const view = 'This link asked for a page that does not exist. Showing the calendar.';
  assert.equal(linkMessage([]), '');
  assert.equal(linkMessage(parseHash('#view=nope').errors), view);
  assert.equal(linkMessage([{ field: 'name', reason: 'name is empty' }]), 'Ignored from the link: name (name is empty)');
  assert.equal(linkMessage([{ field: 'name', reason: 'name is empty' }, { field: 'view', reason: 'unknown view' }]), `${view} Ignored from the link: name (name is empty)`);
  assert.equal(parseHash('#view=constructor').state.view, 'calendar');
});
