import { PREVIEW_VIEWS, viewsFor } from './views.js';
import { createStore, linkMessage, parseHash, serializeHash } from './state.js';
import { fireCountries } from './fire-pages.js';
import { indexHome, placeArea } from './place-search.js';
import { findPreset, presetsFor } from './presets.js';
import { centerLabel, dataRegionBbox, defaultArea, hotspotPresets, placeAt, squareName } from './places.js';
import * as appShell from './components/app-shell.js';
import * as queryBar from './components/query-bar.js';
import { spanFromManifest } from './components/date-range.js';
import { h } from './components/h.js';
import * as legend from './components/legend.js';
import * as themeControl from './components/theme-control.js';
import * as exportMenu from './components/export-menu.js';
import { csvExport } from './components/export-menu.js';
import * as toast from './components/toast.js';
import * as verdictRow from './components/verdict-row.js';
import * as calendarGrid from './components/calendar-grid.js';
import * as mapPicker from './components/map-picker.js';
import * as caveatStrip from './components/caveat-strip.js';
import * as cellDetail from './components/cell-detail.js';
import * as methodDrawer from './components/method-drawer.js';
import * as areaDrawer from './components/area-drawer.js';
import * as states from './components/states.js';
import * as anomalyLayer from './components/anomaly-layer.js';
import * as anomalySummary from './components/anomaly-summary.js';
import * as radiant from './components/radiant.js';
import * as dataTable from './components/data-table.js';
import * as liveView from './components/live-view.js';
import * as sensorsView from './components/sensors-view.js';
import * as outlookView from './components/outlook-view.js';
import { segmented } from './components/segmented.js';
import * as offlineChip from './components/offline-chip.js';
import * as syntheticBand from './components/synthetic-band.js';
import { icon } from './components/icons.js';
import { previewLive } from './preview-stubs.js';
import { createDataSource, dataSourceConfig } from './data-source.js';
import { boundaryShort, outlineRings, regionCsvLines, regionTitle } from './regions.js';
import { shapeCsvLines, shapeMask, shapeParam } from './shapes.js';
import { withRegionLines } from './components/export-menu.js';
import { preferRegions } from './components/heat-map.js';
import { liveInput, LIVE_REASONS } from './live-data.js';
import { loadOutlook, OUTLOOK_URLS, outlookLoader } from './outlook-data.js';
import { buildResult, countryAt, csvMeta, isInBrazil, isSyntheticManifest, sliceSeries } from './view-data.js';
import { closeIosHint, isIOS, registerSW, showIosHint } from './pwa.js';

const offerUpdate = (apply) => {
  const toast = h('div', { class: 'update-toast', role: 'status' }, h('span', { text: 'A new version is ready.' }),
    h('button', { type: 'button', class: 'btn btn-primary', text: 'Reload', onclick: apply }));
  document.body.append(toast);
};

const reducedMotion = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
const isPhone = () => Boolean(globalThis.matchMedia?.('(max-width: 40rem)').matches);

// Calls fn once el's position on the page and its width have been the same for three frames, or after `ms`.
// The width tells that the docked panel is still opening: the narrowing header can wrap late and push el down.
const whenStill = (el, fn, ms = 1000) => {
  const t0 = performance.now();
  let last = null;
  let still = 0;
  const tick = () => {
    const r = el.getBoundingClientRect();
    const at = `${r.top + scrollY} ${r.width}`;
    still = at === last ? still + 1 : 0;
    last = at;
    if (still >= 3 || performance.now() - t0 > ms) fn();
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

// Same-document View Transition where supported (Baseline 2025); a plain swap otherwise.
const viewTransition = (fn) => {
  if (!document.startViewTransition || reducedMotion()) { fn(); return; }
  // A transition skipped by the next one rejects `ready`; the swap itself still happens.
  document.startViewTransition(fn).ready.catch(() => {});
};

// Mounts a result component on the first ready result and updates it on later ones; a new query
// keeps the previous result on screen until its replacement arrives. Returns a getter for the
// component's controller (null until the first result).
const mountResults = (data, deps, component, el) => {
  let ctl = null;
  let shown = null;
  // Status-only changes keep the same result; repainting would rebuild the grid and drop focus.
  const paint = ({ result }) => {
    if (!result || result === shown) return;
    shown = result;
    if (ctl) ctl.update(deps(result));
    else ctl = component.mount(el, deps(result));
  };
  data.subscribe(paint);
  paint(data.get());
  return () => ctl;
};

const slicedSensors = (r) => Object.fromEntries(['modis', 'viirs', 'noaa20'].map((id) => [id, sliceSeries(r.sensors[id], r.from, r.to)]));

// Core's ranks merged into the result's cells, once per result.
const ranked = new WeakMap();
const anomalyCells = (r) => {
  if (!ranked.has(r)) ranked.set(r, anomalyLayer.withAnomaly(r.cells, r.anomaly));
  return ranked.get(r);
};

const anomalyDeps = (r, { onSelect, onClose }) => ({
  cells: anomalyCells(r), aoiKm2: r.aoiKm2,
  onSelect: (cell) => onSelect(cell, { layer: 'anomaly' }), onClose,
});

/** The calendar card: header (title, stepped legend bar, layer and display switches), grid(s), legend foot. */
const mountCalendarCard = (el, ctx) => {
  const { store, data, views, onSelect, onClose } = ctx;
  const sub = h('p', { class: 'sub' });
  const rampHost = h('div', { class: 'ramp-host' });
  const tools = h('div', { class: 'cal-tools' });
  const head = h('div', { class: 'cal-head' }, h('div', { class: 'cal-head-text' }, h('h2', { text: 'Fire-cell-days by month' }), sub), rampHost, tools);
  const countsEl = h('div');
  const anomalyEl = h('div', { hidden: true });
  const foot = h('div', { class: 'cal-foot' });
  el.replaceChildren(h('section', { class: 'card cal-card', 'aria-label': 'Fire-cell-days by month' }, head, countsEl, anomalyEl, foot));

  const choices = queryBar.layerChoices(views);
  if (choices.length) {
    const fs = h('fieldset', { class: 'layer seg' }, h('legend', { class: 'sr-only', text: 'Color by' }),
      choices.map((c) => h('label', {},
        h('input', { type: 'radio', name: 'layer', value: c.id, checked: store.get().layer === c.id, onchange: () => store.set({ layer: c.id }) }), queryBar.LAYER_LABELS[c.id])));
    tools.append(fs);
  }
  const display = segmented('Display', [{ id: 'grid', label: 'Grid', on: true }, { id: 'table', label: 'Table', on: false }], (id) => ctx.grids.forEach((g) => g()?.setTable(id === 'table')));
  tools.append(display.el);
  ctx.showTable = (year) => { display.set('table'); ctx.grids.forEach((g) => g()?.showYear(year)); };

  const countsDeps = (r) => ({ cells: r.cells, aoiKm2: r.aoiKm2, typical: r.typical, onSelect, onClose });
  ctx.grids.push(mountResults(data, countsDeps, calendarGrid, countsEl));
  ctx.grids.push(mountResults(data, (r) => ({ ...anomalyDeps(r, { onSelect, onClose }), synthetic: ctx.synthetic }), anomalyLayer, anomalyEl));
  data.subscribe(({ result }) => {
    if (!result) return;
    sub.textContent = `Newest year on top. Number in each cell: fire-cell-days.${calendarGrid.mostlyEstimated(result.cells) ? ' All values are estimated.' : ''}`;
  });

  const layerOf = (s) => (choices.length && s.layer === 'anomaly' ? 'anomaly' : 'counts');
  const lg = legend.mount(foot, { layer: layerOf(store.get()) });
  const keyProvisional = ({ result }) => { if (result) lg.update({ provisional: result.provisional }); };
  data.subscribe(keyProvisional);
  keyProvisional(data.get());
  const show = (s) => {
    const l = layerOf(s);
    countsEl.hidden = l === 'anomaly';
    anomalyEl.hidden = l !== 'anomaly';
    rampHost.replaceChildren(legend.ramp(l));
    lg.update({ layer: l });
  };
  store.subscribe(show);
  show(store.get());
};

// Mount slots. Each receives the slot element and the shared context; see start().
export const MOUNTS = {
  calendar: mountCalendarCard,
  verdict: (el, ctx) => {
    ctx.verdict = mountResults(ctx.data, (r) => ({
      cells: r.cells, allCells: r.allCells, kpis: r.kpis, typical: r.typical, aoiKm2: r.aoiKm2,
      onSelect: (c) => ctx.onSelect(c), onHover: (c) => ctx.grids[0]?.()?.link(c && { year: c.year, month: c.month }),
    }), verdictRow, el);
  },
  sensors: (el, ctx) => {
    const { data, synthetic } = ctx;
    mountResults(data, (r) => ({
      sensors: slicedSensors(r), harmonized: { ...r.harmonized, series: r.series }, manifest: r.manifest, synthetic,
    }), sensorsView, el);
  },
  anomalies: (el, { data, synthetic, onSelect, onClose }) => {
    const answer = h('section', { class: 'card answer-card anomaly-answer', 'aria-label': 'Latest month against its history' });
    const answerText = h('div');
    const radiantHost = h('div');
    answer.append(answerText, radiantHost);
    const grid = h('div');
    const tableHost = h('div', { hidden: true });
    const key = h('div', { class: 'anomaly-key' });
    const display = segmented('Display', [{ id: 'grid', label: 'Grid', on: true }, { id: 'table', label: 'Table', on: false }], (id) => {
      grid.hidden = id === 'table';
      tableHost.hidden = id !== 'table';
    });
    const head = h('div', { class: 'cal-head' },
      h('div', { class: 'cal-head-text' },
        h('h2', { text: 'How unusual was each month' }),
        h('p', { class: 'sub', text: 'Number: percentile among the same month in earlier years.' })),
      legend.ramp('anomaly'), h('div', { class: 'cal-tools' }, display.el));
    const summary = h('div', { class: 'anomaly-row' });
    const caveats = h('section', { class: 'card anomaly-caveats', 'aria-label': 'About these ranks', hidden: true });
    el.replaceChildren(h('div', { class: 'anomaly-view' }, answer, summary,
      h('section', { class: 'card cal-card anomaly-card', 'aria-label': 'How unusual was each month' },
        head, synthetic ? h('span', { class: 'chart-stamp-html', 'aria-hidden': 'true', text: 'SYNTHETIC DATA' }) : null, grid, tableHost, key), caveats));
    mountResults(data, (r) => anomalyDeps(r, { onSelect, onClose }), anomalyLayer, grid);
    const keyLegend = legend.mount(key, { layer: 'anomaly', marksOnly: true });
    let rad = null;
    let shown = null;
    data.subscribe(({ result: r }) => {
      if (!r || r === shown) return;
      shown = r;
      const cells = anomalyCells(r);
      dataTable.mount(tableHost, { model: anomalyLayer.anomalyTableModel(cells, { synthetic }) });
      const a = anomalyLayer.anomalyAnswer(cells);
      const tags = synthetic ? h('span', { class: 'tag tag-synth', text: 'Synthetic' }) : null;
      if (!a) {
        answerText.replaceChildren(h('p', { class: 'eyebrow answer-eyebrow' }, h('span', { text: 'Latest month' }), tags),
          h('p', { class: 'answer-lead', text: 'No month in this range has enough earlier years to rank it.' }));
      } else {
        // A record headline drops the month and year, so the eyebrow carries them.
        const eyebrow = a.headline.startsWith(a.when) ? 'Latest month' : `Latest month · ${a.when}`;
        // Native replaceChildren writes a null argument as the text "null", so the optional line is spread in.
        answerText.replaceChildren(h('p', { class: 'eyebrow answer-eyebrow' }, h('span', { text: eyebrow }), tags),
          h('p', { class: 'answer-big live-headline' }, a.headline, a.provisional ? h('span', { class: 'tag tag-fire', text: calendarGrid.PROVISIONAL_TAG }) : null),
          h('p', { class: 'answer-lead', text: a.sentence }),
          h('p', { class: 'hint', text: a.flaggedText }),
          ...(a.provisional ? [h('p', { class: 'prov-line', text: calendarGrid.PROVISIONAL_LINE })] : []));
      }
      // A period opens its first month the way a grid cell does, with that month's rank and flag.
      const pick = ({ year, month }) => {
        const c = cells.find((x) => x.year === year && x.month === month);
        if (c) onSelect(c, { layer: 'anomaly' });
      };
      keyLegend.update({ provisional: r.provisional });
      const provMonths = r.cells.filter((c) => c.provisional).map((c) => `${c.year}-${String(c.month).padStart(2, '0')}`);
      summary.replaceChildren(anomalySummary.periodsCard(anomalySummary.periodsInRange(r.anomaly, r.from, r.to), { onSelect: pick, provisional: provMonths }),
        anomalySummary.yearRankCard(anomalySummary.yearRankModel(r.yearRank, { from: r.from, to: r.to })));
      const notes = anomalySummary.anomalyCaveats(r.caveats);
      caveats.hidden = !notes.length;
      caveats.replaceChildren(...anomalySummary.caveatList(notes));
      const radDeps = { cells, aoiKm2: r.aoiKm2, labels: 'abbr', classOf: (c) => (typeof c.rank === 'number' ? `rb rd-${anomalyLayer.divClass(c.rank)}` : 'rb rd-norank'), onSelect: (c) => onSelect(c, { layer: 'anomaly' }) };
      if (rad) rad.update(radDeps);
      else rad = radiant.mount(radiantHost, radDeps);
    });
  },
  live: (el, ctx) => {
    const { data, preview, synthetic, source, store } = ctx;
    const dot = (input) => ctx.setTabDot?.('live', input.reason === undefined && states.liveStatus(input.fetched_at).available ? `updated in the last ${states.LIVE_STALE_HOURS} hours` : null);
    if (synthetic) {
      if (!preview) return;
      mountResults(data, (r) => {
        const input = previewLive(r.cells);
        dot(input);
        return { input, synthetic };
      }, liveView, el);
      return;
    }
    // Real data: the NOAA-20 live record against the archive (gates V3, V12 B).
    let ctl = null;
    let shown = null;
    const paint = async ({ result: r }) => {
      if (!r || r === shown) return;
      shown = r;
      const [live, tileShare] = await Promise.all([source.live(r.bbox), source.dailyShare()]);
      if (shown !== r) return;
      const input = liveInput({ result: r, live, tileShare });
      dot(input);
      if (ctl) ctl.update({ input });
      // Try again on a failed daily-share.json: the data source does not cache the failure, so a repaint fetches it anew.
      else ctl = liveView.mount(el, { input, onRetry: () => { shown = null; paint(data.get()); } });
    };
    data.subscribe(paint);
    paint(data.get());
  },
  // The outlook's files load when the tab opens; the view shows its placeholder until they are in.
  hindcast: (el, { store, outlook, areaOf, source, countryOfBox = null }) => {
    let ctl = null;
    let shown = null;
    // A drawn box is in Brazil when the region holding its center is, found once per box.
    const boxInBrazil = new Map();
    const put = (s, area) => {
      const key = `${s.bbox.join()}|${s.name}|${area.inBrazil}`;
      if (ctl) { if (key !== shown) ctl.setArea(area); shown = key; }
      else if (s.view === 'hindcast') { ctl = outlookView.mount(el, { load: outlook, area, shares: source.dailyShare }); shown = key; }
    };
    const show = (st) => {
      const s = areaOf(st);
      if (!s.bbox) return;
      const box = s.bbox.join();
      put(s, { bbox: s.bbox, name: s.name, inBrazil: s.inBrazil || boxInBrazil.get(box) === true });
      if (s.region || s.inBrazil || !countryOfBox || boxInBrazil.has(box)) return;
      boxInBrazil.set(box, null);
      countryOfBox(s.bbox).then((c) => {
        boxInBrazil.set(box, c === 'Brazil');
        const now = areaOf(store.get());
        if (c === 'Brazil' && !now.region && now.bbox?.join() === box) put(now, { bbox: now.bbox, name: now.name, inBrazil: true });
      }, () => boxInBrazil.delete(box));
    };
    store.subscribe(show);
    show(store.get());
    return () => show(store.get());
  },
};

// iOS Safari has no beforeinstallprompt. The footer always says how to install; a card says it
// once, after the first area loads, above the bottom tab bar.
const IOS_HOW = 'Install: tap Share, then Add to Home Screen.';
const iosCard = () => {
  const close = h('button', { type: 'button', class: 'ios-hint-close', 'aria-label': 'Close the install tip' }, icon('close'));
  const el = h('aside', { class: 'ios-card', 'aria-label': 'Install tip' }, icon('share'), h('span', { text: IOS_HOW }), close);
  close.addEventListener('click', () => {
    el.remove();
    document.getElementById('main-view')?.focus({ preventScroll: true });
  });
  return el;
};

const mountInstall = (slot) => {
  const standalone = Boolean(globalThis.matchMedia?.('(display-mode: standalone)').matches);
  if (isIOS(navigator) && !standalone && navigator.standalone !== true) { slot.replaceChildren(h('p', { class: 'ios-hint' }, icon('share'), h('span', { text: IOS_HOW }))); return; }
  if (standalone) return;
  let prompt = null;
  const btn = h('button', { type: 'button', class: 'btn install-button', hidden: true }, icon('install'), 'Install app');
  btn.addEventListener('click', async () => {
    if (!prompt) return;
    prompt.prompt();
    await prompt.userChoice.catch(() => null);
    prompt = null;
    btn.hidden = true;
  });
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); prompt = e; btn.hidden = false; });
  window.addEventListener('appinstalled', () => { btn.hidden = true; });
  slot.replaceChildren(btn);
};

export const start = async (root = document.getElementById('app')) => {
  const params = new URLSearchParams(location.search);
  const fixtures = params.get('fixtures') === '1';
  // One list for the whole app: the hotspots from overview.json join it when they arrive.
  const presets = presetsFor({ fixtures });
  const source = createDataSource(dataSourceConfig({ fixtures }));
  // The Outlook tab exists when data/outlook/report.json does (one small file, one 404 where the
  // outlook is not hosted). Its other files load only when the tab opens.
  const outlookProbe = fetch(OUTLOOK_URLS.report).then((r) => r.ok).catch(() => false);
  let manifestError = null;
  const manifest = await source.manifest().catch((e) => { manifestError = e; return null; });
  const places = { status: manifest ? 'loading' : 'missing', overview: null };
  const overviewReady = manifest ? source.overview() : Promise.resolve(null);
  const synthetic = isSyntheticManifest(manifest);
  const hasOutlook = await outlookProbe;
  const { views, preview } = viewsFor({ synthetic, previewParam: params.get('preview') === '1', hindcast: hasOutlook });
  const outlook = outlookLoader(loadOutlook);
  const span = manifest ? spanFromManifest(manifest) : null;
  const { state, errors } = parseHash(location.hash, { span, views });
  const store = createStore(state);
  // A region (aoi=region:<id>) is an area whose box and name come from the data, never the URL:
  // overview.json's regions, else the mask once loaded.
  const masks = new Map();
  const regionOf = (id) => {
    const r = places.overview?.regions?.find((x) => x.id === id);
    const m = masks.get(id);
    return r ?? (m ? { id, name: null, country: '', bbox: m.bbox, cells: null, value: null } : null);
  };
  const hasArea = (s) => s.bbox !== null || Boolean(s.region);
  // The state as an area for the views that read bbox and name.
  const areaOf = (s) => {
    if (!s.region) return { ...s, inBrazil: isInBrazil({ manifest }) };
    const r = regionOf(s.region);
    return { ...s, bbox: r?.bbox ?? null, name: r?.name ? regionTitle(r) : null, inBrazil: isInBrazil({ country: r?.country || null, manifest }) };
  };
  // The committed region's stepped outline, while the form still holds its box; one ring set per region.
  const outlines = new Map();
  const outlineFor = (bbox) => {
    const id = store.get().region;
    const m = id && masks.get(id);
    if (!m || !bbox || !mapPicker.sameBbox(m.bbox, bbox)) return null;
    if (!outlines.has(id)) outlines.set(id, outlineRings(m));
    return { rings: outlines.get(id), name: regionOf(id)?.name ?? null };
  };
  const loadMask = async (id) => {
    if (masks.has(id)) return masks.get(id);
    const m = await source.regionMask(id);
    masks.set(id, m);
    return m;
  };

  const shell = appShell.mount(root, {
    views,
    activeView: state.view,
    onView: (view) => {
      // Home does what the brand link does: an empty hash clears the area.
      if (view === 'home') location.hash = '';
      else if (hasArea(store.get())) viewTransition(() => store.set({ view }));
      else openDefault(view, document.getElementById(`tab-${view}`));
    },
    previewIds: synthetic ? PREVIEW_VIEWS : [],
    synthetic,
    dataVersion: manifest?.dataVersion,
  });
  const { slots } = shell;
  const data = createStore({ status: 'idle', result: null, error: null });
  // Everything that changes the query goes through the hash; the hashchange listener feeds the store.
  // A new area never inherits the previous one's name, and a box replaces a region or a drawn shape.
  const goTo = (patch) => {
    const reset = {
      ...('bbox' in patch && !('name' in patch) ? { name: null } : {}), ...('bbox' in patch && !('region' in patch) ? { region: null } : {}),
      ...('bbox' in patch && !('shape' in patch) ? { shape: null } : {}),
    };
    location.hash = serializeHash({ ...store.get(), ...reset, ...patch });
  };
  const titleOf = (s) => appShell.heroModel(areaOf(s), { presets }).title;

  const status = h('p', { class: 'status', role: 'status' });
  const domainText = h('span');
  const domainIcon = h('span', { class: 'domain-icon' }, icon('info'));
  // A region's note opens on Regions; a drawn shape's on Drawn areas.
  const regionLink = h('button', { type: 'button', class: 'btn-inline domain-link', hidden: true, text: 'How regions are counted', onclick: (ev) => drawer.open(ev.currentTarget, { at: store.get().shape ? 'drawn' : 'regions' }) });
  const domainNote = h('p', { class: 'domain-note', hidden: true }, domainIcon, domainText, regionLink);
  shell.context.append(status, h('div', { class: 'domain-row' }, domainNote));
  const showErrors = (list) => { status.textContent = linkMessage(list); };
  showErrors(errors);
  const map = {};
  const qb = queryBar.mount(slots.query, {
    store, span, goTo, presets, mapSlot: slots.map,
    onAoiInput: (v) => { if (v.valid) map.ctl?.setBbox(v.bbox, v.shape ? null : outlineFor(v.bbox), v.shape); },
    onDrawMap: () => map.ctl?.openFull(),
    onMapToggle: () => (isPhone() ? map.ctl?.openFull() : map.ctl?.show()),
    onAreaChip: (chip) => areas.open(chip),
    titleOf,
    regionOf,
    loadPlaces: () => source.places(),
  });
  map.ctl = mapPicker.mount(slots.map, { bbox: areaOf(state).bbox, shape: state.shape, outline: outlineFor(areaOf(state).bbox), onChange: (b, sh) => qb.aoi.set(b, sh) });

  const drawer = methodDrawer.mount(slots.drawer, {
    trigger: slots.method, manifest, hasRegions: () => Boolean(places.overview?.regions?.length), beforeOpen: () => { map.ctl?.closeFull(); qb.close(); areas.close({ restore: false }); }, themeMount: (el) => themeControl.mount(el),
  });
  // The place picker. Its primary keeps the view and changes only the area; from Home it opens the calendar.
  const areas = areaDrawer.mount(slots.areaDrawer, {
    trigger: slots.areas,
    getOverview: () => places,
    isHome: () => !hasArea(store.get()),
    currentBbox: () => store.get().bbox,
    currentRegion: () => store.get().region,
    loadMask,
    onCommitRegion: (region) => {
      const home = !hasArea(store.get());
      goTo({ ...queryBar.presetPatch({ bbox: null }, store.get(), span), region: region.id, ...(home ? { view: 'calendar' } : {}) });
      if (home) window.scrollTo({ top: 0 });
    },
    beforeOpen: () => { map.ctl?.closeFull(); qb.close(); drawer.close(); },
    onCommit: (bbox) => {
      const home = !hasArea(store.get());
      goTo({ ...queryBar.presetPatch({ bbox, name: squareName(placeAt(places.overview, bbox)) ?? centerLabel(bbox) }, store.get(), span), ...(home ? { view: 'calendar' } : {}) });
      if (home) window.scrollTo({ top: 0 });
    },
    onManual: (target, back) => qb.open(target === 'both' ? (isPhone() ? 'area' : 'map') : target, back ?? undefined),
  });
  toast.prepare();
  // The service worker serves cached tiles offline, so a fetch can succeed with the network down:
  // the browser's online flag and network failures both drive the chip.
  const offline = offlineChip.mount(slots.offline);
  const paintOffline = () => {
    const d = data.get();
    const failed = (d.status === 'error' && d.error?.kind === 'network') || (manifest === null && manifestError?.kind === 'network');
    offline.set({ failed, hasData: d.status === 'ready' || (d.status === 'idle' && manifest !== null) });
  };
  data.subscribe(paintOffline);
  paintOffline();
  syntheticBand.mount(slots.synthetic, {
    manifest, tagSlot: slots.synthTag, below: [...document.querySelectorAll('.topbar, .page')], onMethod: (btn) => drawer.open(btn),
  });
  const strip = caveatStrip.mount(slots.caveat, { onReadMore: (btn) => drawer.open(btn, { at: 'caveats' }) });
  themeControl.mount(slots.themeFoot);
  mountInstall(slots.install);
  const exportCtl = exportMenu.mount(slots.export, {
    isSynthetic: () => synthetic,
    // The Sensors view exports its four series; every other view the calendar cells.
    getFile: () => {
      const r = data.get().result;
      if (!r) return null;
      const what = { series: r.series, cells: r.cells, sensors: slicedSensors(r), meta: csvMeta(r, { aoi: titleOf(store.get()), url: location.href }) };
      const file = csvExport(store.get().view === 'sensors' ? 'sensors' : 'calendar', what);
      const region = r.region && regionOf(r.region.id);
      const { shape } = store.get();
      if (r.masked && !r.region && shape) return { ...file, text: withRegionLines(file.text, shapeCsvLines(shape, shapeMask(shape))) };
      return region?.cells != null ? { ...file, text: withRegionLines(file.text, regionCsvLines(region)) } : file;
    },
    hotspotInfo: () => data.get().result?.manifest.hotspots ?? null,
    getHotspots: () => {
      const r = data.get().result;
      if (!r?.manifest.hotspots) return null;
      const region = r.region && regionOf(r.region.id);
      const { shape } = store.get();
      const areaLines = r.masked && !r.region && shape ? shapeCsvLines(shape, shapeMask(shape)) : region?.cells != null ? regionCsvLines(region) : [];
      return { info: r.manifest.hotspots, bbox: r.bbox, mask: r.masked ? areaMask : null, meta: csvMeta(r, { aoi: titleOf(store.get()), url: location.href }), areaLines };
    },
    fetchHotspots: (ids) => source.hotspots(ids),
    // The image is the calendar of the area and period, whichever view is open.
    getImage: () => {
      const r = data.get().result;
      if (!r) return null;
      return { cells: r.cells, aoiKm2: r.aoiKm2, series: r.series, bbox: r.bbox, manifest: r.manifest, title: titleOf(store.get()), url: location.href };
    },
  });

  const countryOfBox = async (b) => countryAt((await overviewReady)?.regions, [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], source.regionMask);
  const ctx = { store, slots, span, data, source, preview, synthetic, views, outlook, goTo, areaOf, countryOfBox, grids: [], verdict: null, setTabDot: shell.setTabDot };
  const grid = () => ctx.grids[0]?.();
  const allGrids = () => ctx.grids.map((g) => g()).filter(Boolean);
  const detail = cellDetail.mount(slots.detail, {
    aoiKm2: 0,
    context: () => {
      const r = data.get().result;
      // Ranks ride along so the anomaly panel can color its bar strip; the counts panel ignores them.
      return r ? { cells: anomalyCells(r), allCells: r.allCells, manifest: r.manifest, caveats: r.caveats, ratios: { R: r.harmonized.R, K: r.harmonized.K, bigFire: r.harmonized.bigFire } } : {};
    },
    onClose: () => { allGrids().forEach((g) => g.select?.(null)); ctx.verdict?.()?.select(null); },
    onStep: (key) => (store.get().layer === 'anomaly' ? ctx.grids[1]?.() : grid())?.step?.(key),
    onShowTable: (cell) => { detail.close(); ctx.showTable?.(cell.year); },
  });
  ctx.onSelect = (cell, opts) => {
    const sel = { year: cell.year, month: cell.month };
    allGrids().forEach((g) => g.select?.(sel));
    ctx.verdict?.()?.select(sel);
    detail.open(cell, opts);
  };
  ctx.onClose = () => detail.close();

  // The shell hides slots.empty once an area is set; the loading, error and zero states
  // reuse it, so it is shown again here, and the result groups hidden while no result is valid.
  const exampleSource = createDataSource(dataSourceConfig({ fixtures }));
  let exampleQueue = Promise.resolve();
  // One source aborts its previous load, so the example areas load one after another.
  const loadExample = (p) => {
    const next = exampleQueue.then(async () => {
      const { manifest: m, tiles, domain, global } = await exampleSource.load(p.bbox);
      return buildResult({ bbox: p.bbox, from: null, to: null, manifest: m, tiles, domain, global });
    });
    exampleQueue = next.catch(() => null);
    return next;
  };
  // The picked card sits below the fold on phone and the result is shorter than the first-run
  // screen, so without the scroll the page would open past the verdict.
  const openExample = (preset, patch = {}) => {
    goTo({ ...queryBar.presetPatch(preset, store.get(), span), ...patch });
    window.scrollTo({ top: 0 });
    document.getElementById('main-view')?.focus({ preventScroll: true });
  };
  // A view picked on the first screen opens, with nothing selected, the last area chosen this
  // session, else the suggestion (the hottest hotspot, or the fixture area); with neither, the picker.
  let lastArea = state.bbox;
  let lastName = state.name;
  let lastRegion = state.region;
  const openDefault = (view, from) => {
    if (lastRegion) { goTo({ ...queryBar.presetPatch({ bbox: null }, store.get(), span), region: lastRegion, view }); window.scrollTo({ top: 0 }); return; }
    const pick = defaultArea({ last: lastArea, suggestion: presets[0]?.bbox ?? null });
    if (pick) openExample({ bbox: pick.bbox, name: pick.kind === 'last' ? lastName : presets[0]?.name ?? null }, { view });
    else areas.open(from);
  };
  // A month picked on the home Radiant opens the calendar on that area and selects the month once
  // its result is in (see the subscription after the mounts).
  let pendingMonth = null;
  const stateView = states.mount(slots.empty, {
    presets, overview: null, overviewSettled: false, manifest, synthetic, loadExample,
    dataRegion: () => source.domain().then((d) => dataRegionBbox(manifest, d)),
    onPick: (id) => openExample(findPreset(id, presets)),
    onPickMonth: (preset, cell) => {
      pendingMonth = { bbox: preset.bbox, year: cell.year, month: cell.month };
      openExample(preset, { view: 'calendar' });
    },
    onRetry: () => run(store.get()),
    onRegions: (btn) => { preferRegions(); areas.open(btn); },
    onDraw: (btn) => qb.open('map', btn),
    onCoords: (btn) => qb.open('area', btn),
    // The first screen's map: a pick previews the area without touching the hash and becomes the
    // area the tabs open; Open the calendar commits it.
    currentArea: () => (lastArea ? { bbox: lastArea, name: lastName } : null),
    onPreview: ({ bbox, name }) => { lastArea = bbox; lastName = name; },
    onOpen: (area) => openExample(area, { view: 'calendar' }),
    // A country goes to its page; anything else opens the calendar at once, with focus on its title
    // once the hash has been applied.
    loadCountries: fireCountries,
    loadPlaceIndex: async () => {
      const [p, overview, countries] = await Promise.all([source.places(), overviewReady, fireCountries()]);
      return p && indexHome(p, overview, countries);
    },
    onPlace: (entry) => {
      if (entry.path) { location.assign(entry.path); return; }
      const area = placeArea(entry);
      window.addEventListener('hashchange', () => {
        window.scrollTo({ top: 0 });
        shell.context.querySelector('h1').focus({ preventScroll: true });
      }, { once: true });
      goTo({ ...queryBar.presetPatch(area, store.get(), span), region: area.region, view: 'calendar' });
    },
  });
  let shownState = null;
  const paintState = () => {
    const d = data.get();
    const screen = states.screenState({ hasArea: hasArea(store.get()), status: d.status, cells: d.result?.cells, outside: d.result?.domain.outside });
    // The hindcast reads its own files, already loaded: the archive's loading, error and outside states
    // are not about it, and hiding it while the archive loads made it paint twice.
    const own = hasArea(store.get()) && store.get().view === 'hindcast';
    slots.empty.hidden = own || screen.kind === null;
    // Sensors, Anomalies and Live bring their own answer card.
    slots.verdict.hidden = !screen.results || store.get().view !== 'calendar';
    slots.caveat.hidden = !hasArea(store.get());
    if (!screen.results) shell.groups.forEach((g) => { g.hidden = !own || g.dataset.for !== 'hindcast'; });
    exportCtl.setDisabled(screen.kind === 'outside' ? states.outsideExport(places.overview?.region?.name) : null);
    const next = screen.kind === 'error' ? (d.error?.kind === 'region-missing' ? { kind: 'region-missing', id: d.error.id } : states.errorState(d.error, { offline: offline.state().online === false }))
      : screen.kind && { kind: screen.kind };
    const key = JSON.stringify(next);
    if (key === shownState) return;
    shownState = key;
    if (next) stateView.show(next);
    else stateView.clear();
  };

  data.subscribe(({ status: st, result }) => {
    if (st !== 'ready') return;
    detail.close({ restore: false });
    detail.update({ aoiKm2: result.aoiKm2 });
    drawer.update({ manifest: result.manifest, caveats: result.caveatView.rest });
    paintNote(result);
    strip.update({ caveatView: result.caveatView });
    slots.version.textContent = `Data: ${result.manifest.dataVersion}`;
  });

  // One pill under the title: the partial-domain notice, a region's or drawn shape's boundary note, or both in one line.
  const paintNote = (result) => {
    const note = states.domainNote(result.domain, places.overview?.region?.name);
    const region = result.masked ? boundaryShort() : null;
    domainText.textContent = [note, region].filter(Boolean).join(' ');
    domainIcon.replaceChildren(icon(region && !note ? 'region' : 'info'));
    regionLink.hidden = !region;
    regionLink.textContent = result.region ? 'How regions are counted' : 'How drawn areas are counted';
    domainNote.hidden = !note && !region;
  };

  // A mount returns a function when what it shows depends on data that arrives after the first paint.
  const refreshMounts = Object.entries(MOUNTS).map(([name, mountFn]) => mountFn(slots[name], ctx)).filter((r) => typeof r === 'function');

  const standalone = Boolean(globalThis.matchMedia?.('(display-mode: standalone)').matches);
  let iosShown = false;
  const offerIosCard = ({ status: st }) => {
    if (iosShown || st !== 'ready' || !hasArea(store.get()) || !showIosHint(navigator, { standalone })) return;
    iosShown = true;
    closeIosHint(); // shown once: the key is written as it appears
    document.body.append(iosCard());
  };
  data.subscribe(offerIosCard);

  const loadArea = async (s) => {
    // A drawn shape's cells load through the region path (its mask, then the mask's tiles).
    if (s.shape) return source.loadShape(shapeMask(s.shape));
    if (!s.region) return { bbox: s.bbox, ...(await source.load(s.bbox)) };
    const reg = await source.loadRegion(s.region);
    masks.set(s.region, reg.region);
    qb.refresh();
    refreshMounts.forEach((r) => r());
    return reg;
  };
  // A 404 for a valid id: the region is not in this build.
  const isMissing = (err) => err?.kind === 'http' && err.status === 404;

  let seq = 0;
  // The loaded region's or shape's mask, which the hotspot export filters rows with.
  let areaMask = null;
  const run = async (s) => {
    const { from, to } = s;
    const mine = ++seq;
    if (!hasArea(s)) { source.cancel(); data.set({ status: 'idle', result: null, error: null }); return; }
    data.set({ status: 'loading', error: null });
    try {
      const { bbox, manifest: m, tiles, domain, global, mask = null, staticRemoved, persistent, excluded } = await loadArea(s);
      if (mine !== seq) return;
      areaMask = mask;
      data.set({ status: 'ready', result: buildResult({ bbox, from, to, manifest: m, tiles, domain, global, mask, staticRemoved, persistent, excluded, country: s.region ? regionOf(s.region)?.country || null : null }), error: null });
    } catch (err) {
      if (mine !== seq || err?.kind === 'aborted') return;
      data.set({ status: 'error', error: s.region && isMissing(err) ? { kind: 'region-missing', id: s.region } : err });
    }
  };

  window.addEventListener('online', () => { if (data.get().status === 'error') run(store.get()); });
  window.addEventListener('offline', () => { shownState = null; paintState(); });

  const render = (s) => {
    shell.update({ view: s.view, hasArea: hasArea(s), hero: appShell.heroModel(areaOf(s), { presets, span, synthetic }) });
    paintState();
  };
  data.subscribe(() => render(store.get()));
  // Registered after the grids and the panel reset, so the selection lands on the painted result.
  data.subscribe(({ status: st, result }) => {
    if (st !== 'ready' || !pendingMonth) return;
    const want = pendingMonth;
    if (want.bbox.join() !== result.bbox.join()) return;
    pendingMonth = null;
    const cell = result.cells.find((c) => c.year === want.year && c.month === want.month);
    if (!cell) return;
    ctx.onSelect(cell);
    const el = document.querySelector('.view-calendar .cal-cell.is-selected');
    if (!el) return;
    // Beside a docked panel, focus goes to the cell as a click on it would, and the cell is scrolled to
    // the middle of the screen. Under a sheet (which takes focus), the cell is scrolled just clear of
    // it, as for a tapped cell. Either way only once the rows above the grid stop growing (1 s at most).
    const sheet = () => document.querySelector('.panel-host.is-sheet .panel');
    if (!sheet() && !isPhone()) el.focus({ preventScroll: true });
    whenStill(el, () => {
      const panel = sheet();
      if (!panel) { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reducedMotion() ? 'instant' : 'smooth' }); return; }
      const r = el.getBoundingClientRect();
      const by = cellDetail.scrollForSheet({ cellTop: r.top, cellBottom: r.bottom, sheetTop: window.innerHeight - panel.offsetHeight });
      if (by) window.scrollBy(0, by);
    });
  });
  // Home is the bare `#`: going there drops every parameter and closes whatever was open over the page.
  const hashOf = (s) => (hasArea(s) ? serializeHash(s) : '');
  const closeAll = () => {
    detail.close({ restore: false });
    drawer.close();
    areas.close({ restore: false });
    qb.close();
    map.ctl?.closeFull(true);
    document.querySelectorAll(':popover-open').forEach((p) => p.hidePopover());
  };
  let lastQuery = state;
  store.subscribe((s) => {
    if (s.region) lastRegion = s.region;
    else if (s.bbox) { lastArea = s.bbox; lastName = s.name; lastRegion = null; }
    if (!hasArea(s) && hasArea(lastQuery)) closeAll();
    if (!hasArea(s)) drawer.update({ caveats: null });
    const next = hashOf(s);
    if (location.hash !== next) location.hash = next;
    render(s);
    const shapeOf = (x) => (x.shape ? shapeParam(x.shape) : null);
    if (s.bbox !== lastQuery.bbox || shapeOf(s) !== shapeOf(lastQuery) || s.region !== lastQuery.region || s.from !== lastQuery.from || s.to !== lastQuery.to) {
      lastQuery = s;
      run(s);
    }
  });
  window.addEventListener('hashchange', () => {
    const parsed = parseHash(location.hash, { span, views });
    showErrors(parsed.errors);
    store.set(parsed.state);
  });
  render(state);
  run(state);
  // overview.json is optional: without it the hero keeps its manual buttons and the picker says so.
  overviewReady.then((overview) => {
    places.overview = overview;
    places.status = overview ? 'ready' : 'missing';
    presets.push(...hotspotPresets(overview));
    stateView.update({ overview, overviewSettled: true });
    // The first screen updates in place, so its Radiant is not drawn twice; any other state is redrawn.
    if (!stateView.refresh()) shownState = null;
    render(store.get());
    qb.refresh();
    areas.update();
    refreshMounts.forEach((r) => r());
  });
  return store;
};

if (typeof document !== 'undefined' && document.getElementById('app')) {
  start();
  registerSW({ onUpdate: offerUpdate });
}
