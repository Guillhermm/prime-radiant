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
      key: `${w},${s}`, w, s, p, noSkill: tile.no_skill[i] === 1, median: tile.median[i],
      ...(checked ? { observed: tile.observed[i] === 1, value: tile.value[i] } : {}),
    });
  }
  return out;
};

const parseManifest = (m, checked) => {
  if (!isYm(m?.target_month) || !isDay(m.based_on_data_to) || !Array.isArray(m.tiles)) throw new TypeError('outlook manifest: target_month, based_on_data_to or tiles missing');
  if (!checked && m.mode !== 'hindcast') throw new TypeError(`outlook manifest: mode "${m.mode}" is not a hindcast`);
  if (checked && !['brier', 'share_above_median', 'p_ge_half_cells', 'p_ge_half_above_median'].every((k) => isNum(m[k]))) throw new TypeError('outlook hindcast manifest: summary missing');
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
 * Loads both months. Each month fails on its own: a missing or invalid file leaves that month out.
 * Resolves to {months: [checked?, unchecked?], track}; months is empty when nothing loaded.
 */
export const loadOutlook = async ({ fetchFn = (...a) => fetch(...a), urls = OUTLOOK_URLS } = {}) => {
  const json = async (url) => {
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
  };
  const tileUrl = (manifestUrl, id) => `${manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1)}tiles/${id}.json`;
  const month = async (url, checked) => {
    const m = parseManifest(await json(url), checked);
    const tiles = await Promise.all(m.tiles.map(async (id) => parseTile(id, await json(tileUrl(url, id)), { checked })));
    const squares = new Map(tiles.flat().map((q) => [q.key, q]));
    return {
      target: m.target_month, checked, basedOn: m.based_on_data_to, trainedTo: m.trained_to ?? null,
      archiveEnd: m.last_observed_month ?? null, squares, manifest: m,
      summary: checked ? { brier: m.brier, shareAbove: m.share_above_median, half: m.p_ge_half_cells, halfAbove: m.p_ge_half_above_median } : null,
    };
  };
  const [checked, unchecked, report] = await Promise.allSettled([month(urls.checked, true), month(urls.unchecked, false), json(urls.report)]);
  const rep = report.status === 'fulfilled' ? report.value : null;
  const months = [checked, unchecked].filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const trainedTo = rep?.counts?.train_to ?? months.find((m) => m.trainedTo)?.trainedTo ?? null;
  const baseRate = isNum(rep?.references?.constant) ? rep.references.constant : null;
  for (const m of months) {
    m.trainedTo ??= trainedTo;
    m.baseRate = m.checked ? baseRate : null;
  }
  // The unchecked month's archive end is the last observed month; the checked one has its outcome.
  const archiveEnd = months.find((m) => !m.checked)?.archiveEnd ?? months.find((m) => m.checked)?.target ?? null;
  for (const m of months) m.archiveEnd ??= archiveEnd;
  const usable = months.filter((m) => m.trainedTo);
  return { months: usable, track: trackRecord(unchecked.status === 'fulfilled' ? unchecked.value.manifest : null, rep) };
};
