import { cellCenter } from '../../core/grid.js';

// Output of pipeline/outlook.js (docs/method.md section 7), served next to the archive tiles.
export const OUTLOOK_URLS = {
  unchecked: '../data/outlook/manifest.json',
  checked: '../data/outlook/hindcast/manifest.json',
  report: '../data/outlook/report.json',
};

const isYm = (v) => typeof v === 'string' && /^\d{4}-\d{2}$/.test(v);
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isFlag = (v) => v === 0 || v === 1;

/**
 * Checks one tile and returns its squares keyed "west,south", or throws a TypeError naming the problem.
 * `checked` tiles must also carry observed[] and value[].
 */
export const parseTile = (id, tile, { checked = false } = {}) => {
  const fields = checked ? ['cell', 'p', 'no_skill', 'median', 'observed', 'value'] : ['cell', 'p', 'no_skill', 'median'];
  for (const f of fields) if (!Array.isArray(tile?.[f])) throw new TypeError(`outlook tile ${id}: ${f} is not an array`);
  const n = tile.cell.length;
  for (const f of fields) if (tile[f].length !== n) throw new TypeError(`outlook tile ${id}: ${f} has ${tile[f].length} entries for ${n} cells`);
  const out = [];
  for (let i = 0; i < n; i++) {
    const p = tile.p[i];
    if (!isNum(p) || p < 0 || p > 1) throw new TypeError(`outlook tile ${id}: p[${i}] is not a probability`);
    if (!isFlag(tile.no_skill[i]) || !isNum(tile.median[i]) || tile.median[i] < 0) throw new TypeError(`outlook tile ${id}: cell ${i} has a bad no_skill or median`);
    if (checked && (!isFlag(tile.observed[i]) || !isNum(tile.value[i]) || tile.value[i] < 0)) throw new TypeError(`outlook tile ${id}: cell ${i} has a bad outcome`);
    const { lon, lat } = cellCenter(id, tile.cell[i], 1);
    const w = lon - 0.5;
    const s = lat - 0.5;
    out.push({
      key: `${w},${s}`, w, s, tile: id, p, noSkill: tile.no_skill[i] === 1, median: tile.median[i],
      ...(checked ? { observed: tile.observed[i] === 1, value: tile.value[i] } : {}),
    });
  }
  return out;
};

const isYear = (v) => Number.isInteger(v) && v >= 1900 && v <= 2200;

/** median_years [from, to] (calendar years), or null when absent; anything else is an error. */
export const parseMedianYears = (v) => {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length !== 2 || !isYear(v[0]) || !isYear(v[1]) || v[0] > v[1]) throw new TypeError('outlook manifest: median_years must be [from, to] years');
  return [v[0], v[1]];
};

/** nrt_months [first, last] ("YYYY-MM"), or null when absent or null; anything else is an error. */
export const parseNrtMonths = (v) => {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length !== 2 || !v.every(isYm) || v[0] > v[1] || !v.every((x) => Number(x.slice(5, 7)) >= 1 && Number(x.slice(5, 7)) <= 12)) {
    throw new TypeError('outlook manifest: nrt_months must be [first, last] months or null');
  }
  return [v[0], v[1]];
};

const parseManifest = (m, checked) => {
  if (!isYm(m?.target_month) || !isDay(m.based_on_data_to) || !Array.isArray(m.tiles)) throw new TypeError('outlook manifest: target_month, based_on_data_to or tiles missing');
  if (!checked && m.mode !== 'hindcast' && m.mode !== 'forecast') throw new TypeError(`outlook manifest: unknown mode "${m.mode}"`);
  if (checked && !['brier', 'share_above_median', 'p_ge_half_cells', 'p_ge_half_above_median'].every((k) => isNum(m[k]))) throw new TypeError('outlook hindcast manifest: summary missing');
  parseMedianYears(m.median_years);
  parseNrtMonths(m.nrt_months);
  if (m.bundle !== undefined && m.bundle !== 'tiles.json') throw new TypeError('outlook manifest: bundle must be "tiles.json"');
  return m;
};

/** Track record from the unchecked manifest's time-split skill, and the test years from report.json. */
export const trackRecord = (manifest, report) => {
  const t = manifest?.skill?.temporal;
  const from = report?.test?.from;
  const to = report?.test?.to;
  const trainedTo = report?.counts?.train_to;
  if (!isNum(t?.bss_persistence) || !Array.isArray(t.bss_persistence_ci) || !isYm(from) || !isYm(to) || !isYm(trainedTo)) return null;
  return { bss: t.bss_persistence, ci: t.bss_persistence_ci, from: from.slice(0, 4), to: to.slice(0, 4), trainedTo: trainedTo.slice(0, 4) };
};

/**
 * The 10 deg tiles that passed the per-tile skill gate (gate V9 rule S), from the unchecked
 * manifest's tile_skill or the report's; null when neither has one (an outlook built before the gate).
 */
export const shownTiles = (manifest, report) => {
  const shown = (manifest?.tile_skill ?? report?.tile_skill)?.shown;
  return Array.isArray(shown) && shown.every((id) => typeof id === 'string') ? new Set(shown) : null;
};

/**
 * Whether a 10 deg tile was scored by that gate (report.json `tile_skill.tiles`): true, false when it
 * had too little data (or no test sample at all, so no entry), null when the report has no tile list.
 */
export const tileTested = (report, id) => {
  const tiles = report?.tile_skill?.tiles;
  return tiles && typeof tiles === 'object' ? tiles[id]?.scored === true : null;
};

/** [from, to] years of the test window the skill was measured on (report.json), or null. */
export const testYears = (report) => (isYm(report?.test?.from) && isYm(report?.test?.to) ? [report.test.from.slice(0, 4), report.test.to.slice(0, 4)] : null);

/**
 * Loads both months. Each month fails on its own: a missing or invalid file leaves that month out.
 * Resolves to {months, track, liveFailed}: the current outlook first (it is what people open the tab
 * for), then the checked hindcast; months is empty when nothing loaded. liveFailed is true when the
 * unchecked slot did not load. A no-skill square whose tile failed the skill gate has `tileHidden` and
 * `tileTested` (above), a square whose tile passed `tilePassed`; each month carries `testYears`.
 * The manifests and report.json come first: `onHead(data)` gets the same shape with every month's
 * squares still empty, and those Maps fill in place as tiles arrive, each one told to
 * `onTile({checked, live, tiles, squares})` (tiles: the month's tile ids). A manifest with `bundle`
 * has every tile in that one file; without it (outlooks published before the bundle) each tile is
 * its own file under tiles/.
 */
export const loadOutlook = async ({ fetchFn = (...a) => fetch(...a), urls = OUTLOOK_URLS, onHead = null, onTile = null } = {}) => {
  const json = async (url) => {
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
  };
  const beside = (manifestUrl, file) => `${manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1)}${file}`;
  const head = async (url, checked) => {
    const m = parseManifest(await json(url), checked);
    return {
      // `live`: the model's current outlook (mode "forecast"); the mode's own word never reaches the screen.
      target: m.target_month, checked, live: !checked && m.mode === 'forecast', basedOn: m.based_on_data_to, trainedTo: m.trained_to ?? null,
      medianYears: parseMedianYears(m.median_years), nrtMonths: checked ? null : parseNrtMonths(m.nrt_months),
      builtOn: typeof m.issued_at === 'string' && isDay(m.issued_at.slice(0, 10)) ? m.issued_at.slice(0, 10) : null,
      archiveEnd: m.last_observed_month ?? null, squares: new Map(), manifest: m, url,
      summary: checked ? { brier: m.brier, shareAbove: m.share_above_median, half: m.p_ge_half_cells, halfAbove: m.p_ge_half_above_median } : null,
    };
  };
  const [checked, unchecked, report] = await Promise.allSettled([head(urls.checked, true), head(urls.unchecked, false), json(urls.report)]);
  const rep = report.status === 'fulfilled' ? report.value : null;
  const heads = [checked, unchecked].filter((r) => r.status === 'fulfilled').map((r) => r.value)
    .sort((a, b) => Number(b.live) - Number(a.live));
  const trainedTo = rep?.counts?.train_to ?? heads.find((m) => m.trainedTo)?.trainedTo ?? null;
  const baseRate = isNum(rep?.references?.constant) ? rep.references.constant : null;
  const liveManifest = unchecked.status === 'fulfilled' ? unchecked.value.manifest : null;
  const shown = shownTiles(liveManifest, rep);
  const years = testYears(rep);
  // The unchecked month's archive end is the last observed month; the checked one has its outcome.
  const archiveEnd = heads.find((m) => !m.checked)?.archiveEnd ?? heads.find((m) => m.checked)?.target ?? null;
  for (const m of heads) {
    m.trainedTo ??= trainedTo;
    m.baseRate = m.checked ? baseRate : null;
    m.testYears = years;
    m.archiveEnd ??= archiveEnd;
    // pipeline/outlook.js marks every square of a tile that failed the gate no-skill, so a listed
    // tile outside `shown` means the month has tileHidden squares, before any tile is read.
    m.gateHides = Boolean(shown && m.manifest.tiles.some((id) => !shown.has(id)));
  }
  const usable = heads.filter((m) => m.trainedTo);
  const track = trackRecord(liveManifest, rep);
  if (usable.length) onHead?.({ months: usable, track, liveFailed: unchecked.status !== 'fulfilled' });

  const add = (m, squares) => {
    for (const q of squares) {
      q.tileHidden = Boolean(shown && q.noSkill && !shown.has(q.tile));
      if (q.tileHidden) q.tileTested = tileTested(rep, q.tile);
      q.tilePassed = Boolean(shown && shown.has(q.tile));
      m.squares.set(q.key, q);
    }
    onTile?.({ checked: m.checked, live: m.live, tiles: m.manifest.tiles, squares });
  };
  const fill = async (m) => {
    const parse = (id, tile) => parseTile(id, tile, { checked: m.checked });
    if (!m.manifest.bundle) {
      await Promise.all(m.manifest.tiles.map(async (id) => add(m, parse(id, await json(beside(m.url, `tiles/${id}.json`))))));
      return m;
    }
    const bundle = await json(beside(m.url, m.manifest.bundle));
    const tiles = m.manifest.tiles.map((id) => {
      if (!bundle || !Object.hasOwn(bundle, id)) throw new TypeError(`outlook bundle: tile ${id} is listed but missing`);
      return parse(id, bundle[id]);
    });
    tiles.forEach((squares) => add(m, squares));
    return m;
  };
  const filled = await Promise.allSettled(usable.map(fill));
  const months = filled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const liveTilesFailed = filled.some((r, i) => r.status === 'rejected' && !usable[i].checked);
  return { months, track, liveFailed: unchecked.status !== 'fulfilled' || liveTilesFailed };
};

/**
 * The Outlook view's load({onHead, onTile}): one loadOutlook run shared until it settles, so every
 * mount of the tab shares it; a caller that joins late first hears what came in so far. A run that
 * failed, found nothing, or lost the current outlook is dropped, so the view's Try again fetches anew.
 */
export const outlookLoader = (loadFn = loadOutlook) => {
  let run = null;
  let pending = false;
  let heard = [];
  const listeners = new Set();
  const settle = () => { pending = false; heard = []; listeners.clear(); };
  const tell = (kind) => (x) => { heard.push([kind, x]); listeners.forEach((l) => l[kind]?.(x)); };
  return ({ onHead = null, onTile = null } = {}) => {
    if (!run) {
      pending = true;
      run = loadFn({ onHead: tell('onHead'), onTile: tell('onTile') }).then((d) => {
        settle();
        if (!d.months.length || d.liveFailed) run = null;
        return d;
      }, (e) => {
        settle();
        run = null;
        throw e;
      });
    }
    if ((onHead || onTile) && pending) {
      const l = { onHead, onTile };
      for (const [kind, x] of heard) l[kind]?.(x);
      listeners.add(l);
    }
    return run;
  };
};
