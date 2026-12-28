/**
 * Fire outlook CLI (experimental, method.md section 7): train and validate the logistic model on a
 * build's 1 deg tiles, then write next-month predictions as small tiles.
 *   node pipeline/outlook.js --data data/brazil [--live data/live] --out data/outlook [--model-out core/data/outlook-model.json]
 * With --live, complete months after the archive's VIIRS (NOAA-20 x K from the live tiles, missing days scaled
 * by the tile's daily share, at most 3 days missing) extend the series, so the target is the month after the
 * latest complete month. Output: <out>/manifest.json, <out>/report.json,
 * <out>/tiles/<id>.json = {target_month, last_observed_month, issued_at, based_on_data_to, cell[], p[], no_skill[]},
 * <out>/tiles.json = {"<id>": tile, ...} (manifest.bundle; the same under hindcast/). Deterministic; no network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { baseline, KNOWN_PARTIAL_MONTHS } from '../core/baseline.js';
import { addMonths, monthIndex } from '../core/months.js';
import { coverageLookup } from '../core/tiles.js';
import { fitGbt, chooseRounds, predictGbt, logit, fitPlatt, applyPlatt, logLoss } from '../core/outlook-gbt.js';
import { parseTileId } from '../core/grid.js';
import { liveTiming } from '../core/tile-share.js';
import { FEATURES_GBT, FEATURES_ENSO, ninoAt, cellLat, bootstrapPairedDiff, brier, bootstrapCellBss, neighborAnomaly, FEATURES, OUTLOOK_METHOD, featuresAt, fitLogistic, outcome, predict, scoreSet } from '../core/outlook.js';

// Spreading a global build's samples into Math.min/max overflows the call stack, so these loop.
export const maxOf = (items, f) => { let m = -Infinity; for (const x of items) { const v = f(x); if (v > m) m = v; } return m; };
export const minOf = (items, f) => { let m = Infinity; for (const x of items) { const v = f(x); if (v < m) m = v; } return m; };

const FOLDS = 5;
/** Cells whose target median is at most this carry `no-skill` (gate V4 O2). */
export const NO_SKILL_MEDIAN = 1;
/** A live month with more than this many days missing is not usable, whatever its tiles' timing. */
export const MAX_MISSING_DAYS = 3;
/** The committed Nino 3.4 table (pipeline/nino34.js), or null when absent. */
export const loadNino = () => { try { return JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'core', 'data', 'nino34.json'), 'utf8')); } catch { return null; } };
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const dayNum = (d) => Date.parse(`${d}T00:00:00Z`) / 864e5;
const dayStr = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
const round = (x, d = 4) => (x === null || x === undefined ? null : +x.toFixed(d));
const roundDeep = (o) => o && JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'number' ? round(v, 4) : v)));

/** 1 deg cell of a 0.1 deg cell id inside the same 10 deg tile (as write-tiles coarsen). */
const coarseCell = (c) => Math.floor(c / 100 / 10) * 10 + Math.floor((c % 100) / 10);

/**
 * Monthly NOAA-20 x K values per 1 deg cell from the live tiles, for months fully inside the live
 * period (last day before the fetch day). Per month: counted days are in NOAA-20 coverage and not
 * partial; a month with more than MAX_MISSING_DAYS days missing is unusable. A cell's sum of counted days x K is
 * divided by the share of its 10 deg tile's month that the counted days normally hold (the tile's `s` in the
 * build's daily-share.json, where the tile-month passes the timing rule, else an even share), so a month
 * with gaps is scaled to a whole month. Live builds carry the static-source mask, so no type scaling is
 * applied; a live manifest without `static_mask` yields no months. Absent rows on a counted day are 0.
 * @param {object|null} shareDoc the build's daily-share.json, or null for even shares
 * @returns {{months: Map<number, Map<string, number>>, list: {month: string, counted: number, days: number, usable: boolean}[]}}
 */
export function liveMonths(liveDir, manifest, K, shareDoc = null) {
  const lm = readJson(path.join(liveDir, 'manifest.json'));
  const d0 = dayNum(lm.day0), last = dayNum(lm.last_day);
  const fetchDay = dayNum(String(lm.fetched_at).slice(0, 10));
  const cov = lm.coverage?.noaa20;
  const partial = new Set(lm.partial_days?.noaa20 ?? []);
  const counted = (d) => Array.isArray(cov) && d >= cov[0] && d <= cov[1] && !partial.has(d);
  const info = new Map();
  for (let d = d0; d <= last; d++) {
    const day = dayStr(d), ym = day.slice(0, 7);
    if (!info.has(ym)) info.set(ym, { month: ym, days: new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).getUTCDate(), counted: 0, doms: [], lastDay: null });
    const e = info.get(ym);
    e.lastDay = day;
    if (d < fetchDay && counted(day)) { e.counted++; e.doms.push(+day.slice(8)); }
  }
  const usable = new Map();
  for (const e of info.values()) {
    const whole = e.lastDay === dayStr(Date.UTC(+e.month.slice(0, 4), +e.month.slice(5), 0) / 864e5) && dayNum(e.lastDay) < fetchDay;
    e.usable = Boolean(lm.static_mask) && whole && e.counted > 0 && e.days - e.counted <= MAX_MISSING_DAYS;
    if (e.usable) usable.set(e.month, e);
  }
  const sums = new Map([...usable.keys()].map((ym) => [ym, new Map()]));
  for (const tile of lm.tiles) {
    const t = readJson(path.join(liveDir, 'tiles', '0.1', `${tile}.json`));
    t.cell.forEach((c, i) => {
      const day = dayStr(d0 + t.day[i]), ym = day.slice(0, 7);
      const v = t.noaa20[i];
      if (!sums.has(ym) || v === null || !counted(day) || dayNum(day) >= fetchDay) return;
      const key = `${tile}:${coarseCell(c)}`;
      const m = sums.get(ym);
      m.set(key, (m.get(key) ?? 0) + v);
    });
  }
  // The share of a tile's month that the counted days hold: the tile's table when it passes the timing rule
  // (day 20 stands for the whole month), else an even split.
  const fracs = new Map();
  const fracOf = (tile, e) => {
    const key = `${tile}:${e.month}`;
    if (!fracs.has(key)) {
      const month = +e.month.slice(5);
      const timing = shareDoc ? liveTiming(shareDoc, { tiles: [tile], month, day: 20 }) : null;
      const row = timing?.usable ? timing.s : null;
      const inc = (dom) => (row ? row[dom - 1] - (dom > 1 ? row[dom - 2] : 0) : 1 / e.days);
      fracs.set(key, e.doms.reduce((a, dom) => a + inc(dom), 0));
    }
    return fracs.get(key);
  };
  const months = new Map();
  for (const [ym, m] of sums) {
    const e = usable.get(ym);
    const scaled = new Map();
    for (const [k, v] of m) {
      const f = fracOf(k.slice(0, k.indexOf(':')), e);
      if (f > 0) scaled.set(k, (v * K) / f);
    }
    months.set(monthIndex(ym) - monthIndex(manifest.month0), scaled);
  }
  return { months, list: [...info.values()].map(({ month, counted: c, days, usable: u }) => ({ month, counted: c, days, usable: u })), fetchedAt: lm.fetched_at };
}

/**
 * Harmonized-equivalent monthly series per 1 deg cell: S-NPP as observed, else NOAA-20 x K, else
 * null (MODIS is not used). A month partial for the supplying sensor is null. K = sum(S-NPP) /
 * sum(NOAA-20) over months both sensors operated and neither is partial (method.md 4.4, one
 * scalar for the whole build). With `liveDir`, usable live months after the archive fill the nulls.
 */
export function loadCells(dataDir, { liveDir = null } = {}) {
  const manifest = readJson(path.join(dataDir, 'manifest.json'));
  const cov = coverageLookup(manifest);
  const n0 = monthIndex(manifest.last_month) - monthIndex(manifest.month0) + 1;
  const pv = new Set([...KNOWN_PARTIAL_MONTHS, ...(manifest.partial_months?.viirs ?? [])]);
  const pn = new Set([...KNOWN_PARTIAL_MONTHS, ...(manifest.partial_months?.noaa20 ?? [])]);
  const ym = (i) => addMonths(manifest.month0, i);
  const raw = [];
  for (const tile of manifest.tiles) {
    const t = readJson(path.join(dataDir, 'tiles', '1', `${tile}.json`));
    const byCell = new Map();
    t.cell.forEach((c, i) => {
      if (!byCell.has(c)) byCell.set(c, { tile, cell: c, v: new Array(n0).fill(null), n: new Array(n0).fill(null) });
      const e = byCell.get(c);
      if (t.month[i] < n0) { e.v[t.month[i]] = t.viirs[i]; e.n[t.month[i]] = t.noaa20[i]; }
    });
    for (const e of byCell.values()) raw.push(e);
  }
  // Sparse rows: inside coverage a missing row is 0, outside it is null.
  for (const e of raw) {
    for (let i = 0; i < n0; i++) {
      if (cov('viirs', i) && e.v[i] === null) e.v[i] = 0;
      if (cov('noaa20', i) && e.n[i] === null) e.n[i] = 0;
    }
  }
  let sv = 0, sn = 0;
  for (let i = 0; i < n0; i++) {
    if (!cov('viirs', i) || !cov('noaa20', i) || pv.has(ym(i)) || pn.has(ym(i))) continue;
    for (const e of raw) { sv += e.v[i]; sn += e.n[i]; }
  }
  const K = sn > 0 ? sv / sn : null;
  let live = null;
  if (liveDir) {
    const shareFile = path.join(dataDir, 'daily-share.json');
    live = liveMonths(liveDir, manifest, K, fs.existsSync(shareFile) ? readJson(shareFile) : null);
  }
  // Months whose values came from near-real-time data: archive months by the sensor that supplied
  // them (manifest.nrt_months, from the build's --products) and every usable live month.
  const nrt = new Set(live ? [...live.months.keys()].map((i) => ym(i)) : []);
  for (let i = 0; i < n0; i++) {
    const sensor = cov('viirs', i) && !pv.has(ym(i)) ? 'viirs' : K !== null && cov('noaa20', i) && !pn.has(ym(i)) ? 'noaa20' : null;
    if (sensor && manifest.nrt_months?.[sensor]?.includes(ym(i))) nrt.add(ym(i));
  }
  const n = Math.max(n0, ...(live ? [...live.months.keys()].map((i) => i + 1) : []));
  const cells = raw.map((e) => {
    const values = new Array(n + 1).fill(null);
    for (let i = 0; i < n0; i++) {
      if (cov('viirs', i) && !pv.has(ym(i))) values[i] = e.v[i];
      else if (K !== null && cov('noaa20', i) && !pn.has(ym(i))) values[i] = e.n[i] * K;
    }
    for (const [i, m] of live?.months ?? []) if (values[i] === null) values[i] = m.get(`${e.tile}:${e.cell}`) ?? 0;
    return { tile: e.tile, cell: e.cell, values };
  });
  return { manifest, n, K, cells, live, nrtMonths: [...nrt].sort() };
}

const yearOf = (month0, T) => addMonths(month0, T).slice(0, 4);

/**
 * Samples of every cell: features at t for target T = t+1, with outcome, median, and the
 * `above` flag of persistence. `zeroT` lists the months where a cell had a value but a median of 0
 * (no outcome: no-skill cells).
 */
export function buildSamples(cells, month0, nino = null) {
  const samples = [];
  const forecast = [];
  const zeroT = [];
  let ninoUsed = null;
  let last = -1;
  for (const c of cells) c.values.forEach((v, i) => { if (v !== null && i > last) last = i; });
  const ninoSeries = nino ? Array.from({ length: last + 2 }, (_, i) => nino.values[addMonths(month0, i)] ?? null) : null;
  const gxy = (c) => { const { tx, ty } = parseTileId(c.tile); return [tx * 10 + (c.cell % 10), ty * 10 + Math.floor(c.cell / 10)]; };
  const at = new Map();
  for (const c of cells) {
    const b = baseline({ start: month0, values: c.values });
    c.medians = b.series.values;
    c.medianYears = b.yearsUsed.map((ys, i) => (b.reasons[i] === null ? ys : []));
    const [X, Y] = gxy(c);
    at.set(`${X},${Y}`, c);
  }
  for (const c of cells) {
    const medians = c.medians;
    const [X, Y] = gxy(c);
    const nbrs = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const o = (dx || dy) && at.get(`${X + dx},${Y + dy}`);
      if (o) nbrs.push(o);
    }
    for (let T = 1; T <= last + 1; T++) {
      const mo = Number(addMonths(month0, T).slice(5));
      const y = outcome(c.values, medians, T);
      const x = featuresAt(c.values, medians, T - 1, mo);
      if (x) {
        const xg = [...x, neighborAnomaly(nbrs, T - 1)];
        const nn = ninoSeries && ninoAt(ninoSeries, T - 1);
        const xe = nn ? [...xg, nn.nino, nn.lag3, cellLat(c.tile, c.cell)] : null;
        if (y !== null) samples.push({ tile: c.tile, cell: c.cell, T, x, xg, xe, y, value: c.values[T], med: medians[T], above: x[0] > 0 ? 1 : 0 });
        if (T === last + 1) { forecast.push({ tile: c.tile, cell: c.cell, x, xg, xe, med: medians[T] }); if (nn) ninoUsed = { requested: addMonths(month0, T - 1), month: addMonths(month0, nn.usedT), lag3_month: addMonths(month0, nn.usedLag), fallback: nn.fallback }; }
      }
      if (x && c.values[T] !== null && medians[T] === 0) zeroT.push(T);
    }
  }
  return { samples, forecast, zeroT, lastMonth: addMonths(month0, last), ninoUsed };
}

const col = (rows, k) => rows.map((r) => r[k]);
const mean = (xs) => xs.reduce((s, v) => s + v, 0) / xs.length;

/** Constant base rate and calibrated persistence P(above next | above now), fit on training samples. */
export function calibrate(train) {
  const c = mean(col(train, 'y'));
  const rate = (a) => { const r = train.filter((s) => s.above === a); return r.length ? mean(col(r, 'y')) : c; };
  return { constant: c, persistence: [rate(0), rate(1)] };
}

/** Gradient-boosted settings: depth 3, lr 0.1; rounds chosen on the last training year (training period only). */
export const GBT_OPTS = { depth: 3, lr: 0.1, bins: 32, lambda: 1, minLeaf: 20 };

/**
 * A model kind turns training samples into a scorer. `logistic` uses the six features, `gbt` the
 * seven (with the neighbour anomaly) and picks its rounds on the last calendar year of the training
 * samples, then refits on all of them.
 */
export function fitKind(kind, train, month0, fixedRounds = null) {
  if (kind === 'logistic') {
    const m = fitLogistic(col(train, 'x'), col(train, 'y'), {});
    return { model: m, score: (s) => predict(m, s.x) };
  }
  if (kind === 'gbt-enso') return fitEnso(train, month0, fixedRounds);
  let rounds = fixedRounds, valLoss = null;
  if (rounds === null) {
    const lastYear = maxOf(train, (s) => +yearOf(month0, s.T));
    const tr = train.filter((s) => +yearOf(month0, s.T) < lastYear), va = train.filter((s) => +yearOf(month0, s.T) === lastYear);
    ({ rounds, loss: valLoss } = chooseRounds({ X: col(tr, 'xg'), y: col(tr, 'y') }, { X: col(va, 'xg'), y: col(va, 'y') }, GBT_OPTS));
  }
  const m = { ...fitGbt(col(train, 'xg'), col(train, 'y'), { ...GBT_OPTS, rounds }), rounds, validation_log_loss: valLoss };
  return { model: m, score: (s) => predictGbt(m, s.xg) };
}

/** Hyperparameter grid of gbt-enso, searched on the training period only (validation year = the last). */
export const ENSO_GRID = { depth: [2, 3, 4], lr: [0.05, 0.1] };

/**
 * gbt-enso: GBT on the ten features with depth and lr searched over ENSO_GRID, rounds by early stopping
 * on the last training year, then Platt scaling fit on that year's predictions of the model trained on the
 * earlier years and kept only when it lowers the validation Brier. The model is then refit on all training
 * samples. `fixed` = a previous result's `tuned` (depth, lr, rounds, platt): no search, used by the tile folds.
 */
export function fitEnso(train, month0, fixed = null) {
  let tuned = fixed, grid = null, platt = null;
  if (!tuned) {
    const lastYear = maxOf(train, (s) => +yearOf(month0, s.T));
    const tr = train.filter((s) => +yearOf(month0, s.T) < lastYear), va = train.filter((s) => +yearOf(month0, s.T) === lastYear);
    const T = { X: col(tr, 'xe'), y: col(tr, 'y') }, V = { X: col(va, 'xe'), y: col(va, 'y') };
    grid = [];
    for (const depth of ENSO_GRID.depth) for (const lr of ENSO_GRID.lr) {
      const r = chooseRounds(T, V, { ...GBT_OPTS, depth, lr }, lr < 0.1 ? 600 : 300);
      grid.push({ depth, lr, rounds: r.rounds, validation_log_loss: r.loss });
    }
    const best = grid.reduce((a, b) => (b.validation_log_loss < a.validation_log_loss - 1e-9 ? b : a));
    const m = fitGbt(T.X, T.y, { ...GBT_OPTS, depth: best.depth, lr: best.lr, rounds: best.rounds });
    const z = V.X.map((x) => logit(m, x));
    const cal = fitPlatt(z, V.y);
    const rawB = brier(z.map((v) => 1 / (1 + Math.exp(-v))), V.y), calB = brier(z.map((v) => applyPlatt(cal, v)), V.y);
    platt = { ...cal, validation_brier_raw: rawB, validation_brier_calibrated: calB, kept: calB < rawB };
    tuned = { depth: best.depth, lr: best.lr, rounds: best.rounds, platt: platt.kept ? { a: cal.a, b: cal.b } : null };
  }
  const m = { ...fitGbt(col(train, 'xe'), col(train, 'y'), { ...GBT_OPTS, depth: tuned.depth, lr: tuned.lr, rounds: tuned.rounds }), rounds: tuned.rounds, tuned, grid, platt,
    validation_log_loss: grid ? Math.min(...grid.map((g) => g.validation_log_loss)) : null };
  return { model: m, score: (s) => (tuned.platt ? applyPlatt(tuned.platt, logit(m, s.xe)) : predictGbt(m, s.xe)) };
}

/** Calibrated persistence of each tile, refit on that tile's own training samples (gate V9, rule S). */
export function tileCalibrations(train) {
  const by = new Map();
  for (const s of train) {
    const e = by.get(s.tile) ?? by.set(s.tile, { n: [0, 0], y: [0, 0] }).get(s.tile);
    e.n[s.above]++; e.y[s.above] += s.y;
  }
  const out = new Map();
  for (const [tile, e] of by) out.set(tile, { n: e.n, persistence: [e.n[0] ? e.y[0] / e.n[0] : null, e.n[1] ? e.y[1] / e.n[1] : null] });
  return out;
}

/** Calendar years from `from` to `to`, both "YYYY-MM". */
export const yearsBetween = (from, to) => { const ys = []; for (let y = +from.slice(0, 4); y <= +to.slice(0, 4); y++) ys.push(String(y)); return ys; };

/** Every tile of a month in one file, next to its manifest. tiles/ stays for installed copies of the app. */
export const BUNDLE = 'tiles.json';
const writeTiles = (dir, byTile) => {
  fs.mkdirSync(path.join(dir, 'tiles'), { recursive: true });
  for (const [id, t] of byTile) fs.writeFileSync(path.join(dir, 'tiles', `${id}.json`), `${JSON.stringify(t)}\n`);
  fs.writeFileSync(path.join(dir, BUNDLE), `${JSON.stringify(Object.fromEntries(byTile))}\n`);
};

/** Gate V9 rule S thresholds. */
export const TILE_RULE = { min_cells: 30, min_train_per_state: 30, min_years_positive: 3, draws: 1000, ci: 0.95 };

/**
 * Skill per 10 deg tile on the headline test samples `{s, p}`, against the tile's own calibrated
 * persistence. A tile is scored with at least 30 distinct 1 deg cells, all test years present and at
 * least 30 training samples in each persistence state; it passes when the lower 95% bound of its BSS
 * (cells and years bootstrapped separately) is above 0 and its BSS is above 0 in at least 3 years.
 * @returns {Map<string, object>} tile -> {scored, pass, reason?, n, cells, bss, ci, bss_by_year, years_positive}
 */
export function tileSkill({ s, p }, tileRefs, testYears, month0, rule = TILE_RULE) {
  const by = new Map();
  s.forEach((r, i) => { const a = by.get(r.tile) ?? by.set(r.tile, []).get(r.tile); a.push(i); });
  const out = new Map();
  for (const [tile, idx] of by) {
    const ref = tileRefs.get(tile);
    const cells = new Set(), years = new Set();
    for (const i of idx) { cells.add(s[i].cell); years.add(yearOf(month0, s[i].T)); }
    const base = { n: idx.length, cells: cells.size };
    let reason = null;
    if (!ref || ref.n[0] < rule.min_train_per_state || ref.n[1] < rule.min_train_per_state) reason = 'few_training_samples';
    else if (cells.size < rule.min_cells) reason = 'few_cells';
    else if (testYears.some((y) => !years.has(y))) reason = 'missing_test_year';
    if (reason) { out.set(tile, { scored: false, pass: false, reason, ...base }); continue; }
    const blocks = new Map(), perYear = new Map(testYears.map((y) => [y, { sm: 0, sp: 0 }]));
    let sm = 0, sp = 0;
    for (const i of idx) {
      const r = s[i], y = yearOf(month0, r.T);
      const em = (p[i] - r.y) ** 2, ep = (ref.persistence[r.above] - r.y) ** 2;
      const k = `${r.cell}|${y}`;
      const b = blocks.get(k) ?? blocks.set(k, { cell: r.cell, year: y, sm: 0, sp: 0 }).get(k);
      b.sm += em; b.sp += ep;
      const py = perYear.get(y);
      if (py) { py.sm += em; py.sp += ep; }
      sm += em; sp += ep;
    }
    const bss = sp > 0 ? 1 - sm / sp : null;
    const ci = bootstrapCellBss([...blocks.values()], { draws: rule.draws });
    const byYear = {};
    let positive = 0;
    for (const [y, v] of perYear) { byYear[y] = v.sp > 0 ? 1 - v.sm / v.sp : null; if (byYear[y] !== null && byYear[y] > 0) positive++; }
    const pass = ci !== null && ci[0] > 0 && positive >= rule.min_years_positive;
    out.set(tile, { scored: true, pass, ...base, bss, ci, bss_by_year: byYear, years_positive: positive });
  }
  return out;
}

/** Report and manifest blocks of tileSkill(): the rule, the counts and the expected chance passes. */
export function tileSkillSummary(skills, tilesWithForecast = null) {
  const list = [...skills.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  const scored = list.filter(([, v]) => v.scored).length;
  const passed = list.filter(([, v]) => v.pass).map(([id]) => id);
  const summary = { rule: TILE_RULE, tiles_tested: list.length, tiles_scored: scored, tiles_shown: passed.length, expected_chance_passes: round(list.length * 0.025, 3), shown: passed,
    ...(tilesWithForecast ? { forecast_tiles_hidden: tilesWithForecast.filter((id) => !skills.get(id)?.pass).length } : {}) };
  return { summary, tiles: Object.fromEntries(list.map(([id, v]) => [id, roundDeep(v)])) };
}

function evaluate(fit, ref, test, month0) {
  return scoreSet({
    p: test.map(fit.score), constant: test.map(() => ref.constant),
    persist: test.map((s) => ref.persistence[s.above]), y: col(test, 'y'),
    block: test.map((s) => `${s.tile}|${yearOf(month0, s.T)}`),
  });
}

/**
 * Train on targets <= trainTo, test on targets in [testFrom, testTo]; plus 5-fold tile blocking.
 * The headline skill counts test samples whose target median is above NO_SKILL_MEDIAN; the share left out is reported.
 * `kind` is `logistic` or `gbt`.
 */
export function trainAndValidate(allSamples, zeroT, month0, { trainTo = '2020-12', testFrom = '2022-01', testTo = '2025-12', kind = 'logistic' } = {}) {
  const samples = kind === 'gbt-enso' ? allSamples.filter((s) => s.xe) : allSamples;
  const [a, b, c] = [trainTo, testFrom, testTo].map(monthIndex).map((m) => m - monthIndex(month0));
  const train = samples.filter((s) => s.T <= a);
  const test = samples.filter((s) => s.T >= b && s.T <= c);
  if (!train.length || !test.length) throw new Error(`no samples: train ${train.length}, test ${test.length}`);
  const fit = fitKind(kind, train, month0);
  const model = fit.model;
  const ref = calibrate(train);
  const tileRefs = tileCalibrations(train);
  const head = test.filter((s) => s.med > NO_SKILL_MEDIAN);
  const low = test.filter((s) => s.med <= NO_SKILL_MEDIAN);
  const tiles = [...new Set(samples.map((s) => s.tile))].sort();
  const blocked = (set) => {
    const folded = [];
    for (let f = 0; f < FOLDS; f++) {
      const held = new Set(tiles.filter((_, i) => i % FOLDS === f));
      const tr = train.filter((s) => !held.has(s.tile));
      const te = set.filter((s) => held.has(s.tile));
      if (!tr.length || !te.length) continue;
      const ft = fitKind(kind, tr, month0, kind === 'gbt' ? model.rounds : kind === 'gbt-enso' ? model.tuned : null);
      const r = calibrate(tr);
      for (const s of te) folded.push({ s, p: ft.score(s), r });
    }
    if (!folded.length) return null;
    const out = { folds: FOLDS, ...scoreSet({
      p: folded.map((f) => f.p), constant: folded.map((f) => f.r.constant),
      persist: folded.map((f) => f.r.persistence[f.s.above]), y: folded.map((f) => f.s.y),
      block: folded.map((f) => `${f.s.tile}|${yearOf(month0, f.s.T)}`),
    }) };
    Object.defineProperty(out, 'raw', { value: { s: folded.map((f) => f.s), p: folded.map((f) => f.p) } }); // not serialized
    return out;
  };
  const zero = zeroT.filter((T) => T >= b && T <= c).length;
  const raws = (set) => ({ s: set, p: set.map(fit.score) });
  const spatial = blocked(head), spatialAll = blocked(test);
  return {
    kind, model, score: fit.score, ref, tileRefs, testYears: yearsBetween(testFrom, testTo),
    raw: { head: raws(head), all: raws(test), low: raws(low), spatial: spatial?.raw ?? null, spatial_all: spatialAll?.raw ?? null }, counts: { train: train.length, test: head.length, test_all: test.length, test_median_le_1: low.length, train_from: addMonths(month0, minOf(train, (s) => s.T)), train_to: trainTo },
    no_skill_share_of_test: (zero + low.length) / (zero + test.length),
    no_skill_test: { median_0: zero, median_le_1: low.length, skill_cells_months: head.length },
    temporal: evaluate(fit, ref, head, month0),
    spatial,
    temporal_all: evaluate(fit, ref, test, month0), spatial_all: spatialAll,
    temporal_median_le_1: low.length ? evaluate(fit, ref, low, month0) : null,
  };
}

/**
 * Out-of-sample predictions of the latest test target month, next to what happened. `fitted` is a
 * trainAndValidate() result. Cells with a baseline median of 0 have no outcome and are not in it.
 */
export function hindcastOf(fitted, month0, { issuedAt = null, cells = null, tileOk = null } = {}) {
  const { s, p } = fitted.raw.all;
  if (!s.length) return null;
  const T = maxOf(s, (r) => r.T);
  const target = addMonths(month0, T);
  const through = dayStr(dayNum(`${target}-01`) - 1);
  const byTile = new Map();
  const n = { cells: 0, no_skill: 0, above: 0, skill: 0, p_ge_half: 0, p_ge_half_above: 0 };
  let sq = 0, sqSkill = 0;
  s.forEach((r, i) => {
    if (r.T !== T) return;
    if (!byTile.has(r.tile)) byTile.set(r.tile, { target_month: target, based_on_data_to: through, trained_to: fitted.counts.train_to, cell: [], p: [], no_skill: [], observed: [], median: [], value: [] });
    const t = byTile.get(r.tile);
    const ns = r.med > NO_SKILL_MEDIAN && (!tileOk || tileOk(r.tile)) ? 0 : 1;
    const q = round(p[i], 3);
    t.cell.push(r.cell); t.p.push(q); t.no_skill.push(ns); t.observed.push(r.y); t.median.push(round(r.med, 2)); t.value.push(round(r.value, 2));
    n.cells++; n.no_skill += ns; n.above += r.y; sq += (q - r.y) ** 2;
    if (!ns) { n.skill++; sqSkill += (q - r.y) ** 2; }
    if (q >= 0.5) { n.p_ge_half++; n.p_ge_half_above += r.y; }
  });
  const manifest = { schema: 1, status: 'experimental', bundle: BUNDLE, target_month: target, based_on_data_to: through, trained_to: fitted.counts.train_to, issued_at: issuedAt,
    median_years: medianYearsOf(cells, T), model: fitted.kind, tiles: [...byTile.keys()].sort(), cells: n.cells, no_skill_cells: n.no_skill, cells_above_median: n.above,
    share_above_median: round(n.above / n.cells),
    p_ge_half_cells: n.p_ge_half, p_ge_half_above_median: n.p_ge_half_above, p_ge_half_hit_share: n.p_ge_half ? round(n.p_ge_half_above / n.p_ge_half) : null,
    brier: round(sq / n.cells), brier_skill_cells: n.skill ? round(sqSkill / n.skill) : null, skill_cells: n.skill,
    note: 'Out-of-sample: the target month is in the test window, after the training period. Cells with a baseline median of 0 have no outcome and are left out.' };
  return { manifest, tiles: byTile };
}

/** [first, last] year the target month's median is taken over, across the cells that have one (core/baseline.js). */
export function medianYearsOf(cells, T) {
  const ys = (cells ?? []).flatMap((c) => c.medianYears?.[T] ?? []);
  return ys.length ? [minOf(ys, (y) => y), maxOf(ys, (y) => y)] : null;
}

const key = (s) => `${s.tile}:${s.cell}:${s.T}`;

/**
 * Paired Brier difference A minus B (negative = A better) on the samples both scored, with the crossed
 * tile x year bootstrap 95% interval. `a` and `b` are `{s, p}` parallel arrays (trainAndValidate().raw.*).
 */
export function pairedBrier(a, b, month0) {
  const pb = new Map(b.s.map((s, i) => [key(s), b.p[i]]));
  const blocks = new Map();
  a.s.forEach((s, i) => {
    const q = pb.get(key(s));
    if (q === undefined) return;
    const k = `${s.tile}|${yearOf(month0, s.T)}`;
    const e = blocks.get(k) ?? blocks.set(k, { tile: s.tile, year: yearOf(month0, s.T), d: 0, n: 0 }).get(k);
    e.d += (a.p[i] - s.y) ** 2 - (q - s.y) ** 2; e.n++;
  });
  const r = bootstrapPairedDiff([...blocks.values()]);
  return { n: [...blocks.values()].reduce((t, e) => t + e.n, 0), diff: r.diff, ci: r.ci };
}

/** Paired differences of one model against another on the four sets V4 reports. */
export function pairedAgainst(a, b, month0) {
  const out = {};
  for (const k of ['head', 'all', 'low', 'spatial', 'spatial_all']) out[k] = a.raw[k] && b.raw[k] && a.raw[k].s.length ? pairedBrier(a.raw[k], b.raw[k], month0) : null;
  return out;
}

/**
 * Ship rule of gbt-enso against the current GBT: default only when the paired Brier difference (new minus
 * current) is negative on all samples with its 95% upper bound below 0, and not worse (point difference
 * at most 0) on median above 1 and on the tile-blocked sets. Otherwise the current GBT stays the default.
 */
export function shipRule(paired) {
  const all = paired.all, head = paired.head, sp = paired.spatial, spa = paired.spatial_all;
  const checks = {
    all_samples_negative_ci_below_0: !!all && all.diff < 0 && all.ci[1] < 0,
    median_gt_1_not_worse: !!head && head.diff <= 0,
    tile_blocked_not_worse: !!sp && !!spa && sp.diff <= 0 && spa.diff <= 0,
  };
  return { passes: Object.values(checks).every(Boolean), checks, rule: 'new minus current GBT Brier: all samples diff < 0 with 95% CI upper < 0; median > 1 diff <= 0; tile-blocked (median > 1 and all) diff <= 0' };
}

export const GBT_METHOD = { id: 'outlook-gbt', version: 1 };
export const ENSO_METHOD = { id: 'outlook-gbt-enso', version: 1 };

/**
 * Decision rule for the default model (O-GBT). `choice` is `auto`, `logistic` or `gbt` (forced by --model).
 * Auto picks GBT only when, on the headline set (median above 1, time split), its BSS vs calibrated
 * persistence beats the logistic one with a non-overlapping 95% CI (GBT lower bound above the logistic
 * upper bound), or clearly better: higher point estimate by at least 0.01 and GBT lower bound above the
 * logistic point estimate; and the tile-blocked point estimate is not worse. Otherwise logistic stays.
 */
export function chooseModel(lg, gb, choice = 'auto') {
  const l = lg.temporal, g = gb.temporal;
  const ls = lg.spatial?.bss_persistence ?? -Infinity, gs = gb.spatial?.bss_persistence ?? -Infinity;
  const nonOverlap = g.bss_persistence_ci[0] > l.bss_persistence_ci[1];
  const clearly = g.bss_persistence - l.bss_persistence >= 0.01 && g.bss_persistence_ci[0] > l.bss_persistence;
  const better = (nonOverlap || clearly) && gs >= ls;
  const model = choice === 'auto' ? (better ? 'gbt' : 'logistic') : choice;
  return { model, requested: choice, rule: 'gbt if (CI lower > logistic CI upper or diff >= 0.01 with CI lower > logistic point) and tile-blocked not worse; BSS vs calibrated persistence, median above 1, time split',
    logistic_bss_persistence: round(l.bss_persistence), gbt_bss_persistence: round(g.bss_persistence), logistic_ci: l.bss_persistence_ci.map((x) => round(x)), gbt_ci: g.bss_persistence_ci.map((x) => round(x)),
    gbt_beats_logistic: better };
}

const skill = (s) => s && { n: s.n, brier: s.brier, brier_constant: s.brier_constant, brier_persistence_calibrated: s.brier_persistence_calibrated,
  bss_constant: s.bss_constant, bss_constant_ci: s.bss_constant_ci, bss_persistence: s.bss_persistence, bss_persistence_ci: s.bss_persistence_ci,
  auc: s.auc, auc_persistence: s.auc_persistence };

/**
 * Whole run: returns {manifest, report, model, tiles}; writes files when outDir is given.
 * `now` (default: the live fetch time, else the current time) decides forecast vs hindcast: the
 * output is a forecast only when the last observed month is the month before `now`'s month.
 */
export function runOutlook({ dataDir, liveDir = null, outDir, modelOut, now = null, issuedAt = null, command = 'node pipeline/outlook.js', model: choice = 'default', nino = loadNino(), tileGate = true, ...split }) {
  const { manifest, K, cells, live, nrtMonths } = loadCells(dataDir, { liveDir });
  const { samples, forecast, zeroT, lastMonth, ninoUsed } = buildSamples(cells, manifest.month0, nino);
  const lg = trainAndValidate(samples, zeroT, manifest.month0, { ...split, kind: 'logistic' });
  const gb = trainAndValidate(samples, zeroT, manifest.month0, { ...split, kind: 'gbt' });
  const wantEnso = choice === 'default' || choice === 'gbt-enso';
  const en = wantEnso ? trainAndValidate(samples, zeroT, manifest.month0, { ...split, kind: 'gbt-enso' }) : null;
  const paired = en && { vs_gbt: pairedAgainst(en, gb, manifest.month0), vs_logistic: pairedAgainst(en, lg, manifest.month0) };
  const ship = paired && shipRule(paired.vs_gbt);
  const base = chooseModel(lg, gb, choice === 'default' || choice === 'gbt-enso' ? 'gbt' : choice);
  const decision = choice === 'gbt-enso' ? { ...base, model: 'gbt-enso', requested: 'gbt-enso' } : choice === 'default' && ship.passes ? { ...base, model: 'gbt-enso', requested: 'default' } : base;
  if (en) decision.ship_rule = { ...ship, paired_brier_diff: roundDeep(paired) };
  const v = decision.model === 'gbt-enso' ? en : decision.model === 'gbt' ? gb : lg;
  const target = addMonths(lastMonth, 1);
  const ref = new Date(now ?? live?.fetchedAt ?? Date.now());
  const complete = addMonths(ref.toISOString().slice(0, 7), -1);
  const mode = lastMonth === complete ? 'forecast' : 'hindcast';
  const tileSk = tileSkill(v.raw.head, v.tileRefs, v.testYears, manifest.month0);
  const tileOk = (id) => !tileGate || tileSk.get(id)?.pass === true;
  const rounded = (x) => x.map((r) => round(r, 6));
  const refs = { constant: round(v.ref.constant, 4), persistence_given_above: round(v.ref.persistence[1], 4), persistence_given_not_above: round(v.ref.persistence[0], 4) };
  const side = (r) => ({ temporal: skill(roundDeep(r.temporal)), spatial: skill(roundDeep(r.spatial)) });
  const common = { status: 'experimental', model: decision.model, trained: { from: v.counts.train_from, to: v.counts.train_to, samples: v.counts.train }, command, dataVersion: manifest.dataVersion,
    references: refs, metrics: side(v), decision, compared: { logistic: side(lg), gbt: side(gb), ...(en ? { 'gbt-enso': side(en) } : {}) } };
  const model = decision.model === 'gbt-enso'
    ? { method: ENSO_METHOD, ...common, features: FEATURES_ENSO, nino34: ninoUsed, bias: round(v.model.bias, 6), lr: v.model.lr, depth: v.model.depth, rounds: v.model.rounds,
      tuning: roundDeep({ grid: v.model.grid, platt: v.model.platt }), platt: roundDeep(v.model.tuned.platt), validation_log_loss: round(v.model.validation_log_loss, 6),
      trees: JSON.parse(JSON.stringify(v.model.trees)) }
    : decision.model === 'gbt'
    ? { method: GBT_METHOD, ...common, features: FEATURES_GBT, bias: round(v.model.bias, 6), lr: v.model.lr, depth: v.model.depth, rounds: v.model.rounds, validation_log_loss: round(v.model.validation_log_loss, 6),
      trees: JSON.parse(JSON.stringify(v.model.trees)) }
    : { method: OUTLOOK_METHOD, ...common, features: FEATURES, mean: rounded(v.model.mean), std: rounded(v.model.std), weights: rounded(v.model.weights), bias: round(v.model.bias, 6) };
  const report = { method: model.method, status: 'experimental', dataVersion: manifest.dataVersion, K: round(K, 4),
    test: { from: split.testFrom ?? '2022-01', to: split.testTo ?? '2025-12' }, counts: v.counts,
    no_skill_share_of_test: round(v.no_skill_share_of_test), no_skill_test: v.no_skill_test, references: model.references, model: decision.model, decision, compared: model.compared,
    gbt_full: decision.model !== 'logistic' ? undefined : roundDeep({ temporal: gb.temporal, spatial: gb.spatial, temporal_all: gb.temporal_all, spatial_all: gb.spatial_all, temporal_median_le_1: gb.temporal_median_le_1, rounds: gb.model.rounds }),
    nino34: ninoUsed, enso: en && roundDeep({ tuned: en.model.tuned, grid: en.model.grid, platt: en.model.platt, rounds: en.model.rounds, temporal: en.temporal, spatial: en.spatial, temporal_all: en.temporal_all, spatial_all: en.spatial_all, temporal_median_le_1: en.temporal_median_le_1 }),
    live_months: live?.list ?? null, temporal: roundDeep(v.temporal), spatial: roundDeep(v.spatial),
    temporal_all: roundDeep(v.temporal_all), spatial_all: roundDeep(v.spatial_all), temporal_median_le_1: roundDeep(v.temporal_median_le_1) };
  const tileSummary = tileSkillSummary(tileSk, [...new Set(forecast.map((f) => f.tile))]);
  report.tile_skill = { ...tileSummary.summary, tiles: tileSummary.tiles };
  const issued = issuedAt ?? ref.toISOString();
  const through = dayStr(dayNum(`${addMonths(lastMonth, 1)}-01`) - 1);
  const stamp = { target_month: target, last_observed_month: lastMonth, issued_at: issued, based_on_data_to: through };
  const byTile = new Map();
  let sumP = 0, noSkill = 0;
  for (const f of forecast) {
    if (!byTile.has(f.tile)) byTile.set(f.tile, { ...stamp, cell: [], p: [], no_skill: [], median: [] });
    const t = byTile.get(f.tile);
    const p = round(v.score(f), 3);
    const ns = f.med > NO_SKILL_MEDIAN && tileOk(f.tile) ? 0 : 1;
    t.cell.push(f.cell); t.p.push(p); t.no_skill.push(ns); t.median.push(round(f.med, 2));
    sumP += p; noSkill += ns;
  }
  const hind = hindcastOf(v, manifest.month0, { issuedAt: issued, cells, tileOk });
  const outManifest = { schema: 1, status: 'experimental', mode, bundle: BUNDLE, ...stamp,
    ...(mode === 'hindcast' ? { hindcast_note: `latest complete month is ${complete}; the newest data this output has is ${lastMonth}` } : {}),
    median_years: medianYearsOf(cells, monthIndex(target) - monthIndex(manifest.month0)),
    nrt_months: nrtMonths.length ? [nrtMonths[0], nrtMonths.at(-1)] : null,
    dataVersion: manifest.dataVersion, grid: { res: 1, tile_deg: 10 },
    tiles: [...byTile.keys()].sort(), cells: forecast.length, no_skill_cells: noSkill, no_skill_share: round(forecast.length ? noSkill / forecast.length : 0),
    tile_skill: tileSummary.summary, nino34: ninoUsed, model: decision.model, mean_p: round(forecast.length ? sumP / forecast.length : null), skill: model.metrics, no_skill_share_of_test: round(v.no_skill_share_of_test), method: model.method };
  if (outDir) {
    writeTiles(outDir, byTile);
    if (hind) {
      fs.rmSync(path.join(outDir, 'hindcast'), { recursive: true, force: true });
      writeTiles(path.join(outDir, 'hindcast'), hind.tiles);
      fs.writeFileSync(path.join(outDir, 'hindcast', 'manifest.json'), `${JSON.stringify(hind.manifest, null, 2)}\n`);
    }
    fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(outManifest, null, 2)}\n`);
    fs.writeFileSync(path.join(outDir, 'report.json'), `${JSON.stringify({ ...stamp, mode, ...report }, null, 2)}\n`);
  }
  if (modelOut) fs.writeFileSync(modelOut, `${JSON.stringify(model, null, 2)}\n`);
  return { manifest: outManifest, report, model, tiles: byTile, hindcast: hind };
}

async function main() {
  const { values } = parseArgs({ options: { data: { type: 'string' }, live: { type: 'string' }, out: { type: 'string' }, 'model-out': { type: 'string' }, model: { type: 'string' } } });
  if (!values.data || !values.out) {
    console.error('usage: node pipeline/outlook.js --data <build dir> [--live <live dir>] --out <dir> [--model-out core/data/outlook-model.json]');
    process.exit(2);
  }
  const command = `node pipeline/outlook.js --data ${values.data}${values.live ? ` --live ${values.live}` : ''} --out ${values.out}${values['model-out'] ? ` --model-out ${values['model-out']}` : ''}${values.model ? ` --model ${values.model}` : ''}`;
  const { report, manifest } = runOutlook({ dataDir: values.data, liveDir: values.live, issuedAt: new Date().toISOString(), outDir: values.out, modelOut: values['model-out'], command, model: values.model ?? 'default' });
  const strip = (s) => s && { ...s, reliability: undefined };
  console.log(JSON.stringify({ model: report.model, decision: report.decision, compared: report.compared, mode: manifest.mode, target_month: manifest.target_month, last_observed_month: manifest.last_observed_month,
    cells: manifest.cells, mean_p: manifest.mean_p, no_skill_share: manifest.no_skill_share, no_skill_share_of_test: report.no_skill_share_of_test,
    counts: report.counts, references: report.references, live_months: report.live_months, temporal: strip(report.temporal), spatial: strip(report.spatial),
    temporal_all: strip(report.temporal_all), spatial_all: strip(report.spatial_all), temporal_median_le_1: strip(report.temporal_median_le_1) }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
