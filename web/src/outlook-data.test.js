import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadOutlook, parseTile, trackRecord } from './outlook-data.js';

const URLS = { unchecked: 'o/manifest.json', checked: 'o/hindcast/manifest.json', report: 'o/report.json' };

// x12y7 covers 60-50 W, 20-10 S; cell 0 is its south-west 1 deg square.
const decTile = { target_month: '2025-12', cell: [0, 11], p: [0.62, 0.3], no_skill: [0, 1], median: [14, 1], observed: [1, 0], value: [19, 0] };
const janTile = { target_month: '2026-01', cell: [0, 12], p: [0.41, 0.5], no_skill: [0, 0], median: [9, 3] };
const files = () => ({
  'o/hindcast/manifest.json': { target_month: '2025-12', based_on_data_to: '2025-11-30', trained_to: '2020-12', tiles: ['x12y7'], brier: 0.2192, share_above_median: 0.3474, p_ge_half_cells: 202, p_ge_half_above_median: 110 },
  'o/hindcast/tiles/x12y7.json': decTile,
  'o/manifest.json': { mode: 'hindcast', target_month: '2026-01', last_observed_month: '2025-12', based_on_data_to: '2025-12-31', tiles: ['x12y7'], skill: { temporal: { bss_persistence: 0.0604, bss_persistence_ci: [0.0454, 0.0772] } } },
  'o/tiles/x12y7.json': janTile,
  'o/report.json': { test: { from: '2022-01', to: '2025-12' }, counts: { train_to: '2020-12' }, references: { constant: 0.4512 } },
});
const fetchFrom = (f) => async (url) => (url in f ? { ok: true, status: 200, json: async () => f[url] } : { ok: false, status: 404, json: async () => null });

test('parseTile keys squares by their south-west corner and keeps the outcome', () => {
  const [a, b] = parseTile('x12y7', decTile, { checked: true });
  assert.deepEqual(a, { key: '-60,-20', w: -60, s: -20, p: 0.62, noSkill: false, median: 14, observed: true, value: 19 });
  assert.equal(b.key, '-59,-19');
  assert.equal(b.noSkill, true);
});

test('parseTile rejects ragged arrays, bad probabilities and missing outcomes', () => {
  assert.throws(() => parseTile('x12y7', { ...janTile, p: [0.4] }), /p has 1 entries/);
  assert.throws(() => parseTile('x12y7', { ...janTile, p: [1.2, 0.5] }), /not a probability/);
  assert.throws(() => parseTile('x12y7', janTile, { checked: true }), /observed is not an array/);
  assert.throws(() => parseTile('x12y7', { ...decTile, observed: [2, 0] }, { checked: true }), /bad outcome/);
});

test('loadOutlook returns the checked month first, with the summary, base rate and track record', async () => {
  const { months, track } = await loadOutlook({ fetchFn: fetchFrom(files()), urls: URLS });
  assert.deepEqual(months.map((m) => [m.target, m.checked]), [['2025-12', true], ['2026-01', false]]);
  const [dec, jan] = months;
  assert.deepEqual(dec.summary, { brier: 0.2192, shareAbove: 0.3474, half: 202, halfAbove: 110 });
  assert.equal(dec.baseRate, 0.4512);
  assert.equal(dec.archiveEnd, '2025-12');
  assert.equal(jan.trainedTo, '2020-12');
  assert.equal(jan.squares.get('-60,-20').p, 0.41);
  assert.deepEqual(track, { bss: 0.0604, ci: [0.0454, 0.0772], from: '2022', to: '2025', trainedTo: '2020' });
});

test('a missing month is left out; nothing loaded gives no months', async () => {
  const f = files();
  delete f['o/hindcast/tiles/x12y7.json'];
  assert.deepEqual((await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS })).months.map((m) => m.target), ['2026-01']);
  assert.deepEqual((await loadOutlook({ fetchFn: fetchFrom({}), urls: URLS })).months, []);
});

test('a forward-looking output is not shown: its words are not approved', async () => {
  const f = files();
  f['o/manifest.json'] = { ...f['o/manifest.json'], mode: 'forecast' };
  assert.deepEqual((await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS })).months.map((m) => m.target), ['2025-12']);
});

test('without report.json there is no track record and no base rate', async () => {
  const f = files();
  delete f['o/report.json'];
  const { months, track } = await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS });
  assert.equal(track, null);
  assert.equal(months[0].baseRate, null);
  assert.equal(trackRecord(null, null), null);
});
