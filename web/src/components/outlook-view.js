import { COPY, dayName } from '../outlook-copy.js';
import { centerLabel, formatCount } from '../places.js';
import { mount as mountTable, tableModel } from './data-table.js';
import { h } from './h.js';
import { binPaths, mountHeatMap, swatch } from './heat-map.js';
import { parseTileId, tileId, TILE_DEG } from '../../../core/grid.js';
import { seasonShift } from '../../../core/tile-share.js';
import { icon, svgEl } from './icons.js';
import { segmented } from './segmented.js';
import { parseHash, serializeHash } from '../state.js';

/** Whole percent, the number every label and bin uses, so a square never reads 55% and sits in the even bin. */
export const pctOf = (p) => Math.round(p * 100);

/** Five bins centered on an even chance; 46-54% is the no-lean band (a display choice, gate V5). */
export const chanceBin = (pct) => (pct < 35 ? 'ol-b2' : pct <= 45 ? 'ol-b1' : pct < 55 ? 'ol-0' : pct < 65 ? 'ol-a1' : 'ol-a2');

/**
 * What happened next to the lean, descriptive only (gate V5): 'with' or 'against' the lean, 'none'
 * for no lean, 'close' within 1 fire-cell-day of usual, 'noskill', or 'missing' without an outcome.
 */
export const outcomeOf = (sq) => {
  if (sq.noSkill) return 'noskill';
  if (typeof sq.observed !== 'boolean') return 'missing';
  if (Math.abs(sq.value - sq.median) <= 1) return 'close';
  const pct = pctOf(sq.p);
  if (pct >= 55) return sq.observed ? 'with' : 'against';
  if (pct <= 45) return sq.observed ? 'against' : 'with';
  return 'none';
};

/** Fill of a square for a month and layer; 'none' when the month has no value for it. */
export const binOf = (month, layer, key) => {
  const sq = month?.squares.get(key);
  if (!sq) return 'none';
  if (sq.noSkill) return 'ol-ns';
  if (layer === 'happened' && month.checked) return typeof sq.observed === 'boolean' ? (sq.observed ? 'ol-a2' : 'ol-b2') : 'none';
  return chanceBin(pctOf(sq.p));
};

const cellBbox = (w, s) => [w, s, w + 1, s + 1];

/** A usual count at or below this gives no outlook whatever the tile: NO_SKILL_MEDIAN in pipeline/outlook.js. */
export const LOW_MEDIAN = 1;
// A square with no chance says why: usual activity is too low, the nearer reason (gate V14 B), else its tile
// failed the skill test or had too little data for one (gate V9 rule S).
const whyNone = (month, sq) => (sq.tileHidden && sq.median > LOW_MEDIAN ? COPY.noOutlook(month.testYears, sq.tileTested) : COPY.lowActivity(month));

/** The app's link `hash` with another tab, on `bbox` when given, else on the area it has. */
export const viewHref = (hash, view, bbox = null) => serializeHash({
  ...parseHash(hash).state, view, ...(bbox ? { bbox, region: null, shape: null, name: null } : {}),
});

/**
 * Where to go when a card has no chance to show: the calendar's median row, and Live while the
 * outlook's month is under way (`now`). `bbox` is a picked square's box, null for the area itself.
 */
export const nextSteps = (month, bbox = null, now = new Date()) => [
  { view: 'calendar', text: COPY.linkUsual(month), bbox },
  ...(month.live && month.target === now.toISOString().slice(0, 7) ? [{ view: 'live', text: COPY.linkSoFar(month), bbox }] : []),
];

/**
 * One map for every month: the union of their squares, so geometry, zoom and selection never move.
 * `frame` ({west, east, south, north}) fixes the extent (the tiles' box, known before any square);
 * without it the extent is the squares' own.
 */
export const outlookMap = (months, frame = null) => {
  const all = new Map();
  for (const m of months) for (const q of m.squares.values()) if (!all.has(q.key)) all.set(q.key, { key: q.key, w: q.w, s: q.s, bbox: cellBbox(q.w, q.s), bin: 'none' });
  const squares = [...all.values()].sort((a, b) => b.s - a.s || a.w - b.w);
  if (!squares.length) return null;
  // Loops, not Math.min(...list): a spread of tens of thousands of arguments can overflow the stack.
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const q of squares) {
    if (q.w < west) west = q.w;
    if (q.w + 1 > east) east = q.w + 1;
    if (q.s < south) south = q.s;
    if (q.s + 1 > north) north = q.s + 1;
  }
  return { west, east, south, north, ...frame, squares, ranks: new Map(), byKey: new Map(squares.map((q) => [q.key, q])) };
};

const overlaps = ([w, s, e, n], q) => q.w < e && q.w + 1 > w && q.s < n && q.s + 1 > s;

/** Squares of the map under an area, nearest the area's center first. */
export const areaSquares = (model, bbox) => {
  if (!model || !bbox) return [];
  const cx = (bbox[0] + bbox[2]) / 2;
  const cy = (bbox[1] + bbox[3]) / 2;
  const d = (q) => (q.w + 0.5 - cx) ** 2 + (q.s + 0.5 - cy) ** 2;
  return model.squares.filter((q) => overlaps(bbox, q)).sort((a, b) => d(a) - d(b));
};

/** Counts over an area's squares, for the Area line. */
export const areaSummary = (month, keys) => {
  const sqs = keys.map((k) => month.squares.get(k)).filter(Boolean);
  const skill = sqs.filter((q) => !q.noSkill);
  if (!month.checked) return { skill: skill.length, above: skill.filter((q) => pctOf(q.p) >= 55).length };
  const out = skill.map(outcomeOf);
  const n = (k) => out.filter((o) => o === k).length;
  return { withLean: n('with'), called: n('with') + n('against'), close: n('close'), noLean: n('none') };
};

const outsideRegion = (model, bbox) => bbox[2] <= model.west || bbox[0] >= model.east || bbox[3] <= model.south || bbox[1] >= model.north;

/**
 * The card's texts for one month. `picked` is a square key chosen on the map (it wins over the
 * area's own square); `area` is {bbox, name}. Returns plain data, rendered by cardEl.
 */
/** Notes under a square's chance, none without one: its 10° tile's season shift this month (the tile's own daily-share.json), and low counts. */
export const squareCaveats = (month, q, sq, shares) => {
  const out = [];
  if (!sq || sq.noSkill) return out;
  const shift = seasonShift(shares, tileId(Math.floor((q.w + 180) / TILE_DEG), Math.floor((q.s + 90) / TILE_DEG)), Number(month.target.slice(5, 7)));
  if (shift) out.push(COPY.seasonShift(shift, month.target));
  if (typeof sq.median === 'number' && sq.median <= LOW_COUNT) out.push(COPY.lowCount);
  return out;
};
export const LOW_COUNT = 10;

export const cardModel = (month, model, { area = null, picked = null, track = null, shares = null, checked = null, now = new Date() } = {}) => {
  const keys = areaSquares(model, area?.bbox).map((q) => q.key);
  const key = picked ?? keys.find((k) => month.squares.has(k)) ?? keys[0] ?? null;
  const trackRow = track ? [[COPY.trackLabel, [COPY.track(track), COPY.trackNote]]] : [];
  const about = [[COPY.meaningLabel, COPY.meaning(month)], [COPY.howLabel, COPY.definition(month, checked)]];
  // The live outlook keeps its run details folded on every width (gate V7 phone length); a hindcast
  // shows them and folds only its scores, open on desktop.
  const base = month.live
    ? {
      dl: [], scoredTitle: COPY.about, scoredOpen: false,
      scored: [...about, [COPY.usesLabel, dayName(month.basedOn)], COPY.provisional(month).length ? [COPY.dataLabel, COPY.provisional(month)] : null, month.builtOn ? [COPY.builtLabel, dayName(month.builtOn)] : null, [COPY.modelLabel, COPY.model(month)], ...trackRow].filter(Boolean),
    }
    : { dl: [[COPY.issuedLabel, COPY.issued(month)], [COPY.modelLabel, COPY.model(month)]], scoredTitle: COPY.scored, scoredOpen: null, scored: [...trackRow, ...about] };
  if (!key) {
    const outside = area?.bbox && model && outsideRegion(model, area.bbox);
    return { ...base, eyebrow: COPY.eyebrowArea(null, area?.name), message: outside ? COPY.outside : COPY.noSquares, rows: [], next: nextSteps(month, null, now) };
  }
  const q = model.byKey.get(key);
  const center = centerLabel(q.bbox);
  const eyebrow = picked && !keys.includes(picked) ? COPY.eyebrowSquare(center) : COPY.eyebrowArea(center, area?.name);
  const sq = month.squares.get(key);
  const caveats = squareCaveats(month, q, sq, shares);
  const next = nextSteps(month, picked ? q.bbox : null, now);
  if (!sq) return { ...base, eyebrow, message: COPY.notInMonth(month), rows: [], caveats, next };

  const pct = pctOf(sq.p);
  const rows = [{
    label: COPY.rowHindcast(month), bin: binOf(month, 'hindcast', key),
    value: sq.noSkill ? COPY.noOutlookValue(month) : `${pct}%`, words: sq.noSkill, note: sq.noSkill ? null : COPY.lean(pct, month.checked),
  }];
  let verdict = null;
  let note = null;
  if (month.checked) {
    const o = outcomeOf(sq);
    if (o === 'missing') verdict = COPY.noOutcomeSquare;
    else if (o === 'noskill') verdict = `${whyNone(month, sq)} ${COPY.whatHappened(formatCount(sq.value), formatCount(sq.median))}`;
    else {
      rows.push({ label: COPY.rowHappened, bin: binOf(month, 'happened', key), value: COPY.happenedValue(formatCount(sq.value)), note: COPY.happenedNote(sq.observed, formatCount(sq.median)) });
      verdict = COPY.outcome[o];
      note = o === 'with' || o === 'against' ? COPY.outcomeNote : null;
    }
  } else if (sq.noSkill) verdict = whyNone(month, sq);

  const summary = areaSummary(month, keys);
  const several = keys.filter((k) => month.squares.has(k)).length > 1;
  const areaLine = several ? (month.checked ? (summary.called + summary.close + summary.noLean ? COPY.areaChecked(summary) : null) : (summary.skill ? COPY.areaUnchecked(summary) : null)) : null;
  const score = month.checked ? [COPY.brier(month), COPY.aggregate(month), COPY.baseRate(month)].filter(Boolean) : null;
  return {
    ...base, eyebrow, rows, verdict, note, caveats, next: sq.noSkill ? next : null,
    bar: sq.noSkill ? null : pct,
    limits: sq.noSkill ? null : [sq.tilePassed ? COPY.tilePassed(month.testYears) : null, COPY.limits].filter(Boolean).join(' '),
    // The live month says "Not checked yet" once, in the map's layer slot.
    notChecked: month.checked || month.live ? null : COPY.notChecked(month),
    dl: [areaLine ? [COPY.areaLabel, areaLine] : null, ...base.dl].filter(Boolean),
    scored: [score ? [COPY.monthScore, score] : null, ...base.scored].filter(Boolean),
  };
};

/** Screen reader line for a square: the layer on screen first, then the other one in a checked month. */
export const squareLine = (month, layer, q) => {
  const sq = month.squares.get(q.key);
  const where = centerLabel(q.bbox);
  if (!sq) return `${where}: ${COPY.notInMonth(month)}`;
  const chance = sq.noSkill ? COPY.noOutlookKey(month) : `${month.live ? 'outlook' : 'hindcast'} ${pctOf(sq.p)}%, ${COPY.lean(pctOf(sq.p), month.checked)}`;
  if (!month.checked) return `${where}: ${chance}.`;
  const happened = typeof sq.observed === 'boolean'
    ? `happened: ${sq.observed ? COPY.aboveKey : COPY.belowKey}, ${COPY.happenedValue(formatCount(sq.value))}`
    : COPY.noOutcomeKey;
  return layer === 'happened' ? `${where}: ${happened}; ${chance}.` : `${where}: ${chance}; ${happened}.`;
};

/** The table alternative: every square of the month, by chance, no-skill rows last. */
export const outlookTable = (month) => {
  const sqs = [...month.squares.values()].sort((a, b) => Number(a.noSkill) - Number(b.noSkill) || b.p - a.p || b.s - a.s || a.w - b.w);
  return tableModel({
    caption: COPY.tableCaption(month),
    corner: COPY.tableCorner,
    columns: COPY.tableColumns(month),
    rows: sqs.map((q) => {
      const cells = [q.noSkill ? COPY.noOutlookCell(month) : `${pctOf(q.p)}%`, formatCount(q.median)];
      if (month.checked) {
        const has = typeof q.observed === 'boolean';
        cells.push(has ? formatCount(q.value) : COPY.tableOutcome.missing, has ? (q.observed ? COPY.yes : COPY.no) : COPY.tableOutcome.missing, q.noSkill ? COPY.noOutlookKey(month) : COPY.tableOutcome[outcomeOf(q)]);
      }
      return { header: centerLabel(cellBbox(q.w, q.s)), cells };
    }),
  });
};

/** The dot's key: every reason once the per-tile test hides squares (gate V9 rule S). */
export const noSkillKeyOf = (month) => (month.gateHides || [...month.squares.values()].some((q) => q.tileHidden) ? COPY.noOutlookKeyAll(month) : COPY.noOutlookKey(month));

const legendEl = (month, layer) => {
  const item = (bin, label) => h('li', {}, swatch(bin), label);
  const ns = noSkillKeyOf(month);
  if (layer === 'happened') {
    return [h('ul', { class: 'hm-legend ol-legend' }, item('ol-a2', COPY.aboveKey), item('ol-b2', COPY.belowKey), item('ol-ns', ns)),
      COPY.legendUsual(month) ? h('p', { class: 'ol-legend-note', text: COPY.legendUsual(month) }) : null];
  }
  return [h('ul', { class: 'hm-legend ol-legend' }, ['ol-b2', 'ol-b1', 'ol-0', 'ol-a1', 'ol-a2'].map((b, i) => item(b, COPY.bins[i])), item('ol-ns', ns)),
    h('p', { class: 'ol-legend-note', text: COPY.legendHindcast(month) }),
    // Gate V9 C3: the limits sentence goes wherever chances are shown; the banner no longer carries it.
    h('p', { class: 'ol-legend-note', text: COPY.limits }),
    COPY.legendUsual(month) ? h('p', { class: 'ol-legend-note', text: COPY.legendUsual(month) }) : null];
};

const dlEl = (rows) => h('dl', { class: 'ol-dl' }, rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', {}, (Array.isArray(v) ? v : [v]).map((t) => h('p', { text: t })))]));

/** The score rows fold away on phone, where they would push the map a screen down; open elsewhere. */
const scoredOpen = () => !globalThis.matchMedia?.('(max-width: 40rem)').matches;

const cardEl = (c, { open = c.scoredOpen ?? scoredOpen() } = {}) => {
  const nodes = [h('p', { class: 'eyebrow', text: c.eyebrow })];
  if (c.message) nodes.push(h('p', { class: 'ol-msg', text: c.message }));
  if (c.rows.length) {
    nodes.push(h('div', { class: 'ol-rows' }, c.rows.map((r) => h('div', { class: 'ol-row' },
      h('span', { class: 'ol-row-k', text: r.label }), swatch(r.bin),
      h('span', { class: 'ol-row-v' }, h('b', r.words ? { class: 'is-words', text: r.value } : { text: r.value }), r.note ? h('span', { text: r.note }) : null)))));
  }
  if (c.verdict) nodes.push(h('p', { class: 'ol-verdict', text: c.verdict }));
  if (c.next) {
    const links = c.next.map((n) => h('a', { href: viewHref(location.hash, n.view, n.bbox), text: n.text }));
    // The card repaints before the app writes a new area to the address: aim the links again after it.
    queueMicrotask(() => links.forEach((a, i) => { a.href = viewHref(location.hash, c.next[i].view, c.next[i].bbox); }));
    nodes.push(h('p', { class: 'ol-next' }, links));
  }
  if (c.note) nodes.push(h('p', { class: 'hint', text: c.note }));
  if (typeof c.bar === 'number') {
    const tick = h('span', { class: 'ol-bar-at' });
    tick.style.setProperty('--at', String(c.bar / 100));
    nodes.push(h('div', { class: 'ol-bar-box', 'aria-hidden': 'true' }, h('div', { class: 'ol-bar' }, tick),
      h('div', { class: 'ol-ticks' }, h('span', { text: COPY.barStart }), h('span', { text: COPY.barMid }), h('span', { text: COPY.barEnd }))));
  }
  if (c.limits) nodes.push(h('p', { class: 'hint', text: c.limits }));
  if (c.notChecked) nodes.push(h('p', { class: 'hint', text: c.notChecked }));
  // The season and low-count notes are context, not a failure: one neutral note.
  if (c.caveats?.length) nodes.push(h('p', { class: 'ol-square-note' }, icon('info'), h('span', { text: c.caveats.join(' ') })));
  if (c.dl.length) nodes.push(dlEl(c.dl));
  if (c.scored.length) nodes.push(h('details', { class: 'disclosure ol-scored', open }, h('summary', {}, h('span', { text: c.scoredTitle }), icon('chevron', 'disclosure-chevron')), dlEl(c.scored)));
  return nodes;
};

const tag = (text, cls) => h('span', { class: `tag ${cls}`, text });

/** The box of tile ids in degrees: the map's frame, known before any square is. */
export const tilesExtent = (ids) => {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const id of ids) {
    const { tx, ty } = parseTileId(id);
    west = Math.min(west, tx * TILE_DEG - 180);
    east = Math.max(east, (tx + 1) * TILE_DEG - 180);
    south = Math.min(south, ty * TILE_DEG - 90);
    north = Math.max(north, (ty + 1) * TILE_DEG - 90);
  }
  return { west, east, south, north };
};

/** The frame of the outlook's map: the box of every month's tiles. */
export const frameOf = (months) => tilesExtent(months.flatMap((m) => m.manifest?.tiles ?? []));

/**
 * mount(container, {data | load({onTile}), area, shares}). `data` is {months, track} (outlook-data.js) already
 * loaded, drawn at once with no skeleton; otherwise load() resolves to it, and the loading plate fills
 * with the squares onTile hands it. area is {bbox, name, inBrazil} of the area
 * the app has open. `shares` resolves to the build's daily-share.json (or null): a tile's season shift is noted once it is in.
 * Returns {setArea(area), destroy()}.
 */
export const mount = (container, { data: given = null, load = async () => given, area = null, shares: loadShares = async () => null }) => {
  let shares = null;
  let data = given;
  let model = null;
  let map = null;
  let monthIdx = 0;
  let layer = 'hindcast';
  let picked = null;
  let current = area;
  const root = h('section', { class: 'ol-view', 'aria-labelledby': 'ol-title' });
  container.replaceChildren(root);

  const waitLine = () => [h('p', { class: 'ol-wait', 'aria-hidden': 'true', text: `${COPY.loading}…` }), h('span', {}), h('span', {}), h('span', {}), h('span', {})];
  // Before the manifests: a bare placeholder, replaced by the real frame as soon as they are in.
  const loading = () => {
    root.setAttribute('aria-busy', 'true');
    root.replaceChildren(h('p', { class: 'sr-only', role: 'status', text: COPY.loading }),
      h('div', { class: 'ol-body' }, h('div', { class: 'card ol-card ol-sk' }, ...waitLine()), h('div', { class: 'plate ol-plate ol-sk-plate' })));
  };
  const failed = () => {
    root.removeAttribute('aria-busy');
    root.replaceChildren(h('div', { class: 'state state-box-error card', role: 'alert' },
      h('p', { class: 'state-line state-error', id: 'ol-title', text: COPY.error }), h('p', { class: 'hint', text: COPY.errorHint }),
      h('button', { type: 'button', class: 'btn btn-primary state-action', text: COPY.retry, onclick: () => start() })));
  };

  const month = () => data.months[monthIdx];
  const titleText = h('span');
  const sub = h('p', { class: 'ol-def' });
  const dangerLinks = h('span');
  const paintDangerLinks = () => dangerLinks.replaceChildren(...COPY.dangerLinks(Boolean(current?.inBrazil)).flatMap((l, i) => [
    i ? ' or ' : '', h('a', { href: l.href, rel: 'noopener noreferrer', target: '_blank', text: l.text })]), '.');
  const liveNote = h('div', { class: 'ol-live-failed', role: 'status' });
  const card = h('section', { class: 'card ol-card', 'aria-label': 'Your area' });
  const layerHost = h('div', { class: 'ol-layer' });
  const mapTitle = h('h3', { class: 'ol-map-title' });
  const mapSub = h('p', { class: 'ol-map-sub' });
  // The map's place in the plate: while tiles load, a still picture of the squares in so far, in the
  // final map's frame and box, so nothing moves when the map takes its place.
  const mapSlot = h('div', { class: 'ol-map-slot' });
  const legendHost = h('div', { class: 'ol-legend-host' });
  const tableHost = h('div', { class: 'ol-table' });
  const details = h('details', { class: 'card disclosure ol-table-box' }, h('summary', {}, h('span', { text: COPY.tableToggle }), icon('chevron', 'disclosure-chevron')), tableHost);
  details.addEventListener('toggle', () => { if (details.open) mountTable(tableHost, { model: outlookTable(month()) }); });
  let layerSeg = null;
  let frame = null;
  let still = null;
  let stillTimer = 0;
  const shownLayer = () => (month().checked ? layer : 'hindcast');

  const drawStill = () => {
    stillTimer = 0;
    if (map || !still) return;
    const m = month();
    const shown = shownLayer();
    const sq = [...m.squares.values()].map((q) => ({ w: q.w, s: q.s, bin: binOf(m, shown, q.key) }));
    const paths = binPaths(sq, (q) => (q.w - frame.west) * 10, (q) => (frame.north - q.s - 1) * 10);
    still.replaceChildren(...[...paths].map(([bin, d]) => svgEl('path', { d, class: `hm-sq hm-b${bin}` })));
  };
  // Tiles arrive by the dozen: one redraw per 200 ms at most.
  const tileIn = () => { if (!map && still) stillTimer ||= setTimeout(drawStill, 200); };

  // The fold keeps whatever the reader chose while the card repaints for a pick; a new month resets it.
  let scoredState = null;
  const paintCard = () => {
    if (!map) {
      card.classList.add('ol-sk');
      card.replaceChildren(...waitLine());
      return;
    }
    card.classList.remove('ol-sk');
    const was = card.querySelector('.ol-scored');
    if (was) scoredState = was.open;
    card.replaceChildren(...cardEl(cardModel(month(), model, { area: current, picked, track: data.track, shares, checked: data.months.find((x) => x.checked) ?? null }), scoredState === null ? {} : { open: scoredState }));
  };
  const paintMap = ({ fade = true } = {}) => {
    const m = month();
    const shown = shownLayer();
    if (map) map.setBins((q) => binOf(m, shown, q.key), { fade });
    else drawStill();
    mapTitle.textContent = COPY.mapTitle(m, shown);
    mapSub.textContent = COPY.mapSub(m, shown);
    legendHost.replaceChildren(...legendEl(m, shown).filter(Boolean));
  };
  const paintMonth = ({ fade = true } = {}) => {
    const m = month();
    titleText.textContent = COPY.title(m);
    sub.textContent = COPY.sub(m);
    // A new month starts from its own default fold.
    scoredState = null;
    card.replaceChildren();
    layerHost.replaceChildren(m.checked ? layerSeg.el : h('p', { class: 'ol-nolayer', text: COPY.noOutcome(m) }));
    if (details.open) mountTable(tableHost, { model: outlookTable(m) });
    paintMap({ fade });
    paintCard();
  };
  const placeArea = () => {
    const keys = areaSquares(model, current?.bbox);
    map.setArea(keys.length > 1 ? current.bbox : null);
    map.select(model.byKey.get(picked ?? keys[0]?.key) ?? null);
  };
  const paintLiveNote = () => {
    // The current outlook failed but the checked hindcast loaded: the tab opens on December and says so.
    liveNote.replaceChildren(...(data.liveFailed ? [h('span', { text: COPY.liveFailed }),
      h('button', { type: 'button', class: 'btn', text: COPY.retry, onclick: retryLive })] : []));
    liveNote.hidden = !data.liveFailed;
  };

  // Everything but the card and the map, from the manifests alone; the map's box is already final.
  const frameView = () => {
    map?.stop();
    map = null;
    model = null;
    root.setAttribute('aria-busy', 'true');
    frame = frameOf(data.months);
    const W = (frame.east - frame.west) * 10;
    const H = (frame.north - frame.south) * 10;
    still = svgEl('svg', { class: 'hm', viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true', focusable: 'false' });
    mapSlot.replaceChildren(h('div', { class: 'hm-map ol-map-wait' }, still), h('div', { class: 'hm-bar' }, h('p', { class: 'hm-readout' })));
    const monthSeg = data.months.length > 1
      ? segmented(COPY.monthControl, data.months.map((m, i) => ({
        id: String(i), on: i === monthIdx, aria: COPY.monthOption(m),
        label: [h('span', { class: 'seg-long', text: COPY.monthOption(m) }), h('span', { class: 'seg-short', text: COPY.monthOptionShort(m) })],
      })), (id) => { monthIdx = Number(id); paintMonth(); })
      : null;
    layerSeg = segmented(COPY.layerControl, [{ id: 'hindcast', label: COPY.layerHindcast, on: layer === 'hindcast' }, { id: 'happened', label: COPY.layerHappened, on: layer === 'happened' }], (id) => { layer = id; paintMap(); });
    const caveat = h('aside', { class: 'ol-caveat', 'aria-label': 'About this outlook' },
      h('b', { text: COPY.caveatLead }), ` ${COPY.caveat}`, dangerLinks);
    paintDangerLinks();
    paintLiveNote();
    root.replaceChildren(
      h('p', { class: 'sr-only', role: 'status', text: COPY.loading }),
      h('header', { class: 'ol-head' },
        h('h2', { id: 'ol-title', class: 'ol-title' }, titleText, ' ', tag(COPY.tagExperimental, 'tag-exp')),
        sub, liveNote),
      caveat,
      h('div', { class: 'ol-body' }, card, monthSeg ? h('div', { class: 'ol-month' }, monthSeg.el) : null,
        h('section', { class: 'plate ol-plate', 'aria-labelledby': 'ol-map-title' }, layerHost,
          h('div', { class: 'ol-map-head' }, mapTitle, mapSub), mapSlot, legendHost)),
      details);
    mapTitle.id = 'ol-map-title';
    paintMonth({ fade: false });
  };

  // The squares are all in: the interactive map and the card take the placeholders' places.
  const fill = () => {
    clearTimeout(stillTimer);
    still = null;
    model = outlookMap(data.months, frame);
    const describe = { label: COPY.mapLabel, readout: (q) => squareLine(month(), shownLayer(), q).replace(/^[^:]+: /, ''), announce: (q) => squareLine(month(), shownLayer(), q) };
    const first = areaSquares(model, current?.bbox)[0] ?? null;
    map = mountHeatMap(model, {}, {
      focus: first, describe, zoom: false, keyAt: ([lon, lat]) => `${Math.floor(lon)},${Math.floor(lat)}`,
      onPick: (q) => { picked = q.key; map.select(q); paintCard(); },
    });
    mapSlot.replaceChildren(...map.nodes);
    root.querySelector(':scope > [role=status]')?.remove();
    root.removeAttribute('aria-busy');
    paintLiveNote();
    if (details.open) mountTable(tableHost, { model: outlookTable(month()) });
    paintMap({ fade: false });
    paintCard();
    placeArea();
    map.start();
  };

  const retryLive = async () => {
    let next = null;
    try { next = await load(); } catch { next = null; }
    if (!next?.months?.length) return;
    data = next;
    monthIdx = 0;
    frameView();
    fill();
  };

  const targets = (d) => d.months.map((m) => m.target).join();
  const start = async () => {
    if (data?.months?.length) { frameView(); fill(); return; }
    loading();
    let head = null;
    try {
      data = await load({
        onHead: (d) => { head = d; data = d; monthIdx = 0; frameView(); },
        onTile: tileIn,
      });
    } catch {
      data = null;
    }
    if (!data?.months?.length) { failed(); return; }
    // A month whose tiles failed is gone from the result: the frame is redrawn without it.
    if (!head || targets(head) !== targets(data)) { monthIdx = 0; frameView(); }
    fill();
  };
  start();
  // The tile timing is a note under the chance: it joins the card when it arrives and never holds the view up.
  Promise.resolve(loadShares()).then((d) => { shares = d; if (map) paintCard(); }, () => {});

  return {
    setArea(next) {
      current = next;
      picked = null;
      paintDangerLinks();
      if (!map) return;
      placeArea();
      paintCard();
    },
    destroy() { map?.stop(); clearTimeout(stillTimer); container.replaceChildren(); },
  };
};
