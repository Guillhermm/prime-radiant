import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadOutlook, outlookLoader, parseMedianYears, parseNrtMonths, parseTile, shownTiles, testYears, trackRecord, tileTested } from './outlook-data.js';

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
  assert.deepEqual(a, { key: '-60,-20', w: -60, s: -20, tile: 'x12y7', p: 0.62, noSkill: false, median: 14, observed: true, value: 19 });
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

test('the current outlook (mode forecast) loads as the live month, first, with its build date', async () => {
  const f = files();
  f['o/manifest.json'] = { ...f['o/manifest.json'], mode: 'forecast', target_month: '2026-11', last_observed_month: '2026-10', based_on_data_to: '2026-10-31', issued_at: '2026-11-17T05:03:44.959Z', median_years: [2012, 2025], nrt_months: ['2026-08', '2026-10'] };
  f['o/hindcast/manifest.json'] = { ...f['o/hindcast/manifest.json'], median_years: [2012, 2024], nrt_months: ['2025-10', '2025-11'] };
  const { months, liveFailed } = await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS });
  assert.deepEqual(months.map((m) => [m.target, m.live, m.checked]), [['2026-11', true, false], ['2025-12', false, true]]);
  assert.equal(months[0].builtOn, '2026-11-17');
  assert.deepEqual(months.map((m) => [m.medianYears, m.nrtMonths]), [[[2012, 2025], ['2026-08', '2026-10']], [[2012, 2024], null]], 'a checked month has no provisional months');
  assert.equal(liveFailed, false);
});

test('an unknown mode is refused, and a failed current month is reported', async () => {
  const f = files();
  f['o/manifest.json'] = { ...f['o/manifest.json'], mode: 'nowcast' };
  const r = await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS });
  assert.deepEqual(r.months.map((m) => m.target), ['2025-12']);
  assert.equal(r.liveFailed, true);
});

test('without report.json there is no track record and no base rate', async () => {
  const f = files();
  delete f['o/report.json'];
  const { months, track } = await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS });
  assert.equal(track, null);
  assert.equal(months[0].baseRate, null);
  assert.equal(trackRecord(null, null), null);
});

test('median_years and nrt_months: absent or null is fine, a malformed value is refused', () => {
  assert.deepEqual(parseMedianYears([2012, 2025]), [2012, 2025]);
  assert.equal(parseMedianYears(undefined), null);
  assert.deepEqual(parseNrtMonths(['2026-08', '2026-10']), ['2026-08', '2026-10']);
  assert.equal(parseNrtMonths(null), null);
  assert.equal(parseNrtMonths(undefined), null);
  for (const bad of [[2025, 2012], ['2012', '2025'], [2012], 2012, [2012.5, 2025]]) assert.throws(() => parseMedianYears(bad), TypeError);
  for (const bad of [['2026-10', '2026-08'], ['2026-13', '2026-13'], ['2026-8', '2026-10'], '2026-08', []]) assert.throws(() => parseNrtMonths(bad), TypeError);
});

test('a forecast manifest without nrt_months loads with no provisional months; a malformed one fails that month', async () => {
  const f = files();
  f['o/manifest.json'] = { ...f['o/manifest.json'], mode: 'forecast', target_month: '2026-11', based_on_data_to: '2026-10-31' };
  const ok = await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS });
  assert.deepEqual([ok.months[0].target, ok.months[0].nrtMonths, ok.months[0].medianYears, ok.liveFailed], ['2026-11', null, null, false]);
  f['o/manifest.json'] = { ...f['o/manifest.json'], nrt_months: ['2026-10'] };
  const bad = await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS });
  assert.deepEqual([bad.months.map((m) => m.target), bad.liveFailed], [['2025-12'], true]);
});

test('gate V9 rule S: no-skill squares of a tile that failed the skill gate are tileHidden; test years come from the report', async () => {
  const f = files();
  // x12y7 failed: its one-time skill square (no_skill 0 in the hindcast) is not touched, the no-skill ones are.
  f['o/manifest.json'] = { ...f['o/manifest.json'], tile_skill: { tiles_tested: 2, shown: ['x13y7'] } };
  f['o/tiles/x12y7.json'] = { ...janTile, no_skill: [1, 1] };
  const { months } = await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS });
  const [dec, jan] = months;
  assert.deepEqual([...jan.squares.values()].map((q) => q.tileHidden), [true, true]);
  assert.deepEqual([...dec.squares.values()].map((q) => [q.noSkill, q.tileHidden]), [[false, false], [true, true]], 'the hindcast reads the same gate');
  assert.deepEqual(jan.testYears, ['2022', '2025']);
  assert.ok([...jan.squares.values()].every((q) => q.tilePassed === false), 'x12y7 failed');

  const before = await loadOutlook({ fetchFn: fetchFrom(files()), urls: URLS });
  assert.ok([...before.months[0].squares.values()].every((q) => q.tileHidden === false), 'an outlook built before the gate has no hidden tiles');

  const passed = files();
  passed['o/manifest.json'] = { ...passed['o/manifest.json'], tile_skill: { shown: ['x12y7'] } };
  const p = await loadOutlook({ fetchFn: fetchFrom(passed), urls: URLS });
  assert.equal(p.months[0].squares.get('-59,-19').tileHidden, false, 'median-0 no-skill square in a shown tile keeps its own reason');
  assert.equal(p.months[0].squares.get('-59,-19').tilePassed, true);
});

test('tileTested: scored in the report, too little data or no entry, and null when the report lists no tiles', async () => {
  const report = { tile_skill: { tiles: { a: { scored: true }, b: { scored: false, reason: 'few_cells' } } } };
  assert.deepEqual(['a', 'b', 'c'].map((id) => tileTested(report, id)), [true, false, false]);
  assert.equal(tileTested({ tile_skill: { shown: [] } }, 'a'), null);
  assert.equal(tileTested(null, 'a'), null);
  const f = files();
  f['o/manifest.json'] = { ...f['o/manifest.json'], tile_skill: { shown: [] } };
  f['o/tiles/x12y7.json'] = { ...janTile, no_skill: [1, 1] };
  f['o/report.json'] = { ...f['o/report.json'], tile_skill: { tiles: { x12y7: { scored: true } } } };
  const { months } = await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS });
  assert.ok([...months[1].squares.values()].every((q) => q.tileTested === true));
});

test('shownTiles and testYears read the manifest first, then the report; anything malformed is null', () => {
  assert.deepEqual([...shownTiles({ tile_skill: { shown: ['a'] } }, { tile_skill: { shown: ['b'] } })], ['a']);
  assert.deepEqual([...shownTiles(null, { tile_skill: { shown: [] } })], []);
  assert.equal(shownTiles({}, {}), null);
  assert.equal(shownTiles({ tile_skill: { shown: [3] } }, null), null);
  assert.deepEqual(testYears({ test: { from: '2021-01', to: '2024-12' } }), ['2021', '2024']);
  assert.equal(testYears({ test: { from: '2021' } }), null);
  assert.equal(testYears(null), null);
});

test('loadOutlook hands each tile to onTile as it arrives, with its month and the month\'s tile ids', async () => {
  const f = files();
  f['o/manifest.json'] = { ...f['o/manifest.json'], mode: 'forecast' };
  const heard = [];
  await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS, onTile: (t) => heard.push(t) });
  assert.deepEqual(heard.map((t) => [t.checked, t.live, t.tiles.join(), t.squares.length]).sort(), [[false, true, 'x12y7', 2], [true, false, 'x12y7', 2]]);
});

test('outlookLoader shares one run, replays the tiles in so far to a late caller and keeps a good result', async () => {
  let runs = 0;
  let finish;
  let tell;
  const loadFn = ({ onTile }) => {
    runs++;
    tell = onTile;
    return new Promise((r) => { finish = r; });
  };
  const load = outlookLoader(loadFn);
  const early = [];
  const late = [];
  const a = load({ onTile: (t) => early.push(t) });
  tell('t1');
  const b = load({ onTile: (t) => late.push(t) });
  tell('t2');
  assert.equal(a, b);
  assert.deepEqual(early, ['t1', 't2']);
  assert.deepEqual(late, ['t1', 't2']);
  finish({ months: [{}], liveFailed: false });
  await a;
  const after = [];
  assert.equal(load({ onTile: (t) => after.push(t) }), a, 'a good run is kept');
  assert.deepEqual(after, [], 'nothing replays once settled');
  assert.equal(runs, 1);
});

test('outlookLoader drops a run that failed, found nothing or lost the current outlook, so Try again fetches anew', async () => {
  for (const outcome of [Promise.reject(new Error('down')), Promise.resolve({ months: [] }), Promise.resolve({ months: [{}], liveFailed: true })]) {
    let runs = 0;
    const load = outlookLoader(() => { runs++; return runs === 1 ? outcome : Promise.resolve({ months: [{}], liveFailed: false }); });
    await load().catch(() => null);
    await load();
    assert.equal(runs, 2);
  }
});

test('loadOutlook tells onHead the months from the manifests alone, squares empty, and fills those same Maps', async () => {
  const f = files();
  let head = null;
  let sizeAtHead = null;
  const d = await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS, onHead: (x) => { head = x; sizeAtHead = x.months.map((m) => m.squares.size); } });
  assert.deepEqual(head.months.map((m) => m.target), ['2025-12', '2026-01']);
  assert.deepEqual(sizeAtHead, [0, 0]);
  assert.equal(head.months[0].trainedTo, '2020-12');
  assert.equal(d.months[0], head.months[0], 'the same month objects, filled');
  assert.equal(d.months[0].squares.size, 2);
  const lost = files();
  delete lost['o/tiles/x12y7.json'];
  const r = await loadOutlook({ fetchFn: fetchFrom(lost), urls: URLS });
  assert.deepEqual(r.months.map((m) => m.target), ['2025-12']);
  assert.equal(r.liveFailed, true, 'a month whose tiles failed is reported like a missing one');
});

test('outlookLoader replays the head to a caller that joins after it', async () => {
  let tellHead;
  let finish;
  const load = outlookLoader(({ onHead }) => { tellHead = onHead; return new Promise((r) => { finish = r; }); });
  load();
  tellHead('head');
  const heard = [];
  load({ onHead: (x) => heard.push(x) });
  assert.deepEqual(heard, ['head']);
  finish({ months: [{}] });
});

test('gateHides says from the manifests alone whether a month lists a tile that failed the skill gate', async () => {
  const f = files();
  f['o/manifest.json'] = { ...f['o/manifest.json'], tile_skill: { shown: [] } };
  let head = null;
  await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS, onHead: (x) => { head = x; } });
  assert.deepEqual(head.months.map((m) => m.gateHides), [true, true]);
  const passed = files();
  passed['o/manifest.json'] = { ...passed['o/manifest.json'], tile_skill: { shown: ['x12y7'] } };
  const d = await loadOutlook({ fetchFn: fetchFrom(passed), urls: URLS });
  assert.deepEqual(d.months.map((m) => m.gateHides), [false, false]);
});

const bundled = () => {
  const f = files();
  for (const dir of ['o/', 'o/hindcast/']) {
    f[`${dir}manifest.json`] = { ...f[`${dir}manifest.json`], bundle: 'tiles.json' };
    f[`${dir}tiles.json`] = { x12y7: f[`${dir}tiles/x12y7.json`] };
    delete f[`${dir}tiles/x12y7.json`];
  }
  return f;
};
const spy = (f) => { const asked = []; const get = fetchFrom(f); return { asked, fetchFn: (url) => { asked.push(url); return get(url); } }; };

test('a manifest with a bundle reads every tile from that one file', async () => {
  const { asked, fetchFn } = spy(bundled());
  const heard = [];
  const { months, liveFailed } = await loadOutlook({ fetchFn, urls: URLS, onTile: (t) => heard.push(t.squares.length) });
  assert.deepEqual(months.map((m) => [m.target, m.squares.size]), [['2025-12', 2], ['2026-01', 2]]);
  assert.equal(liveFailed, false);
  assert.deepEqual(heard, [2, 2]);
  assert.deepEqual(asked.sort(), ['o/hindcast/manifest.json', 'o/hindcast/tiles.json', 'o/manifest.json', 'o/report.json', 'o/tiles.json']);
});

test('without a bundle each tile is fetched on its own', async () => {
  const { asked, fetchFn } = spy(files());
  await loadOutlook({ fetchFn, urls: URLS });
  assert.ok(asked.includes('o/tiles/x12y7.json') && asked.includes('o/hindcast/tiles/x12y7.json'));
  assert.ok(!asked.some((u) => u.endsWith('/tiles.json')));
});

test('a listed tile missing from the bundle fails that month alone, never an empty tile', async () => {
  const f = bundled();
  f['o/manifest.json'] = { ...f['o/manifest.json'], tiles: ['x12y7', 'x13y7'] };
  const heard = [];
  const r = await loadOutlook({ fetchFn: fetchFrom(f), urls: URLS, onTile: (t) => heard.push(t.checked) });
  assert.deepEqual(r.months.map((m) => m.target), ['2025-12']);
  assert.equal(r.liveFailed, true);
  assert.deepEqual(heard, [true]);
});

test('any bundle name but tiles.json is refused and nothing is fetched by it', async () => {
  for (const bundle of ['../tiles.json', 'https://example.com/tiles.json', 'all.json', '', 1, null]) {
    const f = bundled();
    f['o/manifest.json'] = { ...f['o/manifest.json'], bundle };
    const { asked, fetchFn } = spy(f);
    const r = await loadOutlook({ fetchFn, urls: URLS });
    assert.deepEqual([r.months.map((m) => m.target), r.liveFailed], [['2025-12'], true], String(bundle));
    assert.ok(!asked.includes('o/tiles.json') && !asked.includes('o/tiles/x12y7.json'));
  }
});
