import { UNIT_SENTENCE } from './legend.js';
import { caveat, caveatsFor } from '../../../core/caveats.js';
import { FIRMS_ACKNOWLEDGMENT, METHOD_URL, SOFTWARE_CITATION, SOFTWARE_DOI_URL, currentCitation } from '../../../core/citation.js';
import { HARMONIZE_METHOD } from '../../../core/harmonize.js';
import { INSTRUMENT, satelliteSpans } from '../satellites.js';
import { MONTH_ABBR } from '../format.js';
import { syntheticModel } from './synthetic-band.js';
import { feedbackLink } from './feedback-link.js';
import { h } from './h.js';
import { icon, mark, svgEl } from './icons.js';
import { trapTab } from './focus-trap.js';
import { MIN_DENSITY_CELLS } from '../regions.js';


const FAMILY_LABEL = { modis: 'MODIS', viirs: 'VIIRS S-NPP', noaa20: 'VIIRS NOAA-20' };

/** Status line: core's gate map says whether the method passed the science gate. */
export const statusText = (gates) => (caveat('not-validated', gates).preliminary
  ? 'Status: preliminary. The method has not passed the science review yet.'
  : 'Status: validated by independent checks (November 2026), with the caveats below. Near-real-time data is not validated yet.');

/**
 * Drawer content from the manifest; any missing manifest field is skipped, never invented.
 * `caveats` are the open area's, those its caveat strip does not show (core's selectCaveats `rest`);
 * without an area, the ones the build implies.
 */
export const methodModel = (manifest, { gates, caveats = null } = {}) => {
  manifest ??= {};
  const citation = currentCitation(manifest.citation) ?? null;
  const general = caveatsFor(null, { gates, domain: manifest.domain ?? null, global: !manifest.domain });
  const sats = satelliteSpans(manifest);
  const sensors = [];
  for (const [family, span] of Object.entries(manifest.coverage ?? {})) {
    if (!Array.isArray(span)) continue;
    const names = sats.filter((s) => s.family === family).map((s) => `${s.name} from ${s.from}`).join(', ');
    sensors.push({ label: FAMILY_LABEL[family] ?? family.toUpperCase(), text: `${span[0]} to ${span[1]}${names ? ` (${names})` : ''}` });
  }
  return {
    title: 'About',
    preliminary: caveat('not-validated', gates).preliminary,
    status: statusText(gates),
    method: `${HARMONIZE_METHOD.id}, version ${HARMONIZE_METHOD.version}`,
    unit: `Unit: fire-cell-day, one grid cell with at least one detection on one UTC day. ${UNIT_SENTENCE} The km² are those of the 0.1° grid squares inside the area, the same density the regions use.`,
    summary: 'The harmonized series is VIIRS S-NPP where it operates and MODIS scaled to VIIRS-equivalent by a ratio R elsewhere, marked estimated. After S-NPP, NOAA-20 scaled by a ratio K continues it.',
    grid: 'Assumption: detections are binned into a 0.1 degree grid (about 11 km at the equator), coarser than either sensor pixel at nadir.',
    sensors,
    domain: manifest.domain ? `Data domain: ${manifest.domain.id}, version ${manifest.domain.version}. Areas outside it have no data, never zero.` : null,
    version: manifest.dataVersion ?? null,
    citation,
    // The pipeline's citation opens with the FIRMS acknowledgment; it is not repeated.
    acknowledgment: citation?.includes('We acknowledge') ? null : (manifest.acknowledgment ?? FIRMS_ACKNOWLEDGMENT),
    caveatsTitle: caveats ? 'More caveats for this area' : 'Caveats',
    caveats: (caveats ?? general).filter((c) => c.kind === 'caveat'),
    densityCaveat: DENSITY_CAVEAT,
    methodUrl: METHOD_URL,
    cite: { text: SOFTWARE_CITATION, href: SOFTWARE_DOI_URL },
    lead: 'MODIS has watched for fires since 2000. VIIRS took over with finer pixels in 2012. They count fires differently, so the app scales MODIS to VIIRS-equivalent before drawing the calendar.',
    steps: STEPS,
    synthetic: syntheticModel(manifest),
  };
};

// Copy from docs/method.md sections 1, 4 and 5, as validated at gate V1; edits go through the science gate.
export const STEPS = [
  { title: 'Count fire-cell-days', text: 'A 0.1° grid cell counts once per UTC day with at least one detection, per sensor family, however many pixels or overpasses saw it.' },
  { title: 'Scale MODIS to VIIRS-equivalent', text: 'R is the ratio of VIIRS to MODIS counts over the full months both flew, 2012 to 2021, per area, with a 95% interval. MODIS × R fills the months before VIIRS, marked estimated. A sparse area borrows R from a wider region, marked low confidence.' },
  { title: 'Continue after S-NPP', text: 'K is the ratio of S-NPP to NOAA-20 counts over the months both flew. NOAA-20 × K continues the series after S-NPP, marked estimated.' },
  { title: 'Compare with the median', text: 'Each month is compared with the median of the same month in at least 5 earlier complete years. Anomalies show only once their science review has passed.' },
];

// Gate V11: per km2 is fair across cell sizes, not across overpass rates or water.
export const DENSITY_CAVEAT = { short: 'Colors across latitudes.', long: 'Satellites pass more often near the poles, so short fires there are more likely to be seen: compare colors across latitudes with care. Lakes and sea inside an area count toward its km², so coastal areas read lower.' };

// docs/method.md 2c and gate V6; the boundary source is pipeline/domain/README.md.
export const REGIONS_CREDIT = 'Region boundaries: Natural Earth admin-1 (public domain).';

export const REGIONS_NOTE = [
  "A region is a state or province from Natural Earth's admin-1 boundaries. We do not count fires inside the exact border: we count the 0.1° grid squares (about 11 km) that make up the region, and a square belongs to the region that holds its center.",
  'Near a border, a few fires on one side may be counted on the other. Some coastal and border squares belong to no state, so the states do not add up to the country total.',
  `Density is fire-cell-days per 1,000 km² of the region's area inside the data domain. It is our own measure: national agencies usually publish totals only. Regions with fewer than ${MIN_DENSITY_CELLS} squares show a density but are not ranked by it.`,
];

/** One line on drawn areas (circle, triangle, polygon, lasso): the states' rule (gate V6). */
export const DRAWN_AREA_NOTE = 'A drawn area counts the 0.1° squares whose center is inside it, the same rule as states.';

const monthIdx = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
const mon = (m) => `${MONTH_ABBR[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

export const TIMELINE = { width: 440, row: 32, axis: 18, labelRoom: 200 };

/**
 * Sensor timeline from the manifest: one bar per satellite from its first to its last month
 * (satelliteSpans), x in a frame `width` units wide (the rendered width in px, so text sizes in
 * CSS are real sizes). Null without satellites or a last month.
 */
export const timelineModel = (manifest, width = TIMELINE.width) => {
  const sats = satelliteSpans(manifest);
  if (!sats.length || !manifest.last_month) return null;
  const startYear = Math.min(...sats.map((s) => Number(s.from.slice(0, 4))));
  const lo = startYear * 12;
  const hi = monthIdx(manifest.last_month) + 1;
  const x = (m) => ((m - lo) / (hi - lo)) * width;
  const rows = sats.map((s, i) => ({
    family: s.family,
    label: `${s.name} · ${INSTRUMENT[s.family]} · ${mon(s.from)} to ${mon(s.to)}`,
    x0: x(monthIdx(s.from)), x1: x(monthIdx(s.to) + 1), y: i * TIMELINE.row,
  }));
  const endYear = Number(manifest.last_month.slice(0, 4));
  const ticks = [];
  for (let y = startYear; y <= endYear; y += 6) ticks.push({ year: y, x: x(y * 12) });
  const viirs = manifest.coverage?.viirs?.[0];
  return {
    width, rows, ticks,
    overlap: viirs ? x(monthIdx(viirs)) : null,
    height: rows.length * TIMELINE.row + TIMELINE.axis,
    label: `Sensor timeline: ${sats.map((s) => `${s.name} ${mon(s.from)} to ${mon(s.to)}`).join(', ')}`,
  };
};

const f1 = (n) => Number(n.toFixed(1));
const timelineSvg = (t) => {
  const W = t.width;
  const svg = svgEl('svg', { class: 'timeline', viewBox: `0 0 ${W} ${t.height}`, role: 'img', 'aria-label': t.label });
  const axisY = t.height - TIMELINE.axis + 4;
  svg.append(svgEl('line', { x1: 0, x2: W, y1: axisY, y2: axisY, class: 'tl-axis' }));
  if (t.overlap !== null) svg.append(svgEl('line', { x1: f1(t.overlap), x2: f1(t.overlap), y1: 0, y2: axisY, class: 'tl-overlap' }));
  for (const tk of t.ticks) {
    const tx = svgEl('text', { x: f1(Math.min(tk.x, W - 34)), y: t.height - 2, class: 'tl-tick' });
    tx.textContent = String(tk.year);
    svg.append(tx);
  }
  t.rows.forEach((r, i) => {
    // A label that would run off the right edge ends at the edge instead.
    const end = r.x0 > W - TIMELINE.labelRoom;
    const label = svgEl('text', { x: f1(end ? W : r.x0), y: r.y + 12, 'text-anchor': end ? 'end' : 'start', class: 'tl-label' });
    label.textContent = r.label;
    svg.append(label, svgEl('rect', { x: f1(r.x0), y: r.y + 16, width: f1(r.x1 - r.x0), height: 10, rx: 5, class: `tl-bar tl-${r.family}${i % 2 ? ' tl-second' : ''}` }));
  });
  return svg;
};


/**
 * mount(container, {manifest, trigger, themeMount(el)}). `trigger` is the slot that receives the
 * Method button. A modal dialog per the APG: focus to the title, Tab trapped, Escape and the scrim
 * close it, focus returns to the trigger. Returns {open(returnTo?), close(), update({manifest, caveats}), destroy()}.
 */
export const mount = (container, deps) => {
  let manifest = deps.manifest;
  let caveats = null;
  let returnTo = null;
  let isOpen = false;

  const build = () => {
    const m = methodModel(manifest, { caveats });
    const t = timelineModel(manifest);
    const section = (title, ...body) => h('section', { class: 'drawer-section' }, h('h3', { text: title }), ...body);
    const title = h('h2', { id: 'drawer-title', tabindex: '-1', text: 'Two satellite records, one calendar' });
    const theme = h('div', { class: 'drawer-theme' });
    const panel = h('div', { class: 'drawer-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'drawer-title' },
      h('div', { class: 'grabber', 'aria-hidden': 'true' }),
      h('div', { class: 'panel-top' },
        h('span', { class: 'eyebrow' }, 'About', m.preliminary ? h('span', { class: 'badge', text: 'Preliminary' }) : null),
        h('button', { type: 'button', class: 'icon-btn drawer-close', 'aria-label': 'Close About', onclick: () => close() }, icon('close'))),
      title,
      h('p', { class: 'lead', text: m.lead }),
      t && timelineSvg(t),
      h('ol', { class: 'steps' }, m.steps.map((s) => h('li', {}, h('span', {}, h('b', { text: s.title }), s.text)))),
      h('p', { class: 'note', text: `${m.status} Method: ${m.method}.` }),
      section('Unit', h('p', { text: m.unit }), h('p', { text: m.grid })),
      m.sensors.length > 0 && section('Sensor dates', h('ul', {}, m.sensors.map((s) => h('li', {}, h('strong', { text: `${s.label} ` }), s.text)))),
      h('section', { class: 'drawer-section', id: 'method-caveats' }, h('h3', { tabindex: '-1', text: m.caveatsTitle }), h('ul', {}, m.caveats.map((c) => h('li', {}, h('strong', { text: `${c.short} ` }), c.long, c.preliminary ? h('span', { class: 'tag', text: 'Preliminary' }) : null)),
        h('li', {}, h('strong', { text: `${m.densityCaveat.short} ` }), m.densityCaveat.long))),
      // The mark's key sits apart from the data sections so its colors are not read as a scale.
      h('section', { class: 'drawer-section logo-section' }, h('h3', { text: 'The logo' }),
        h('div', { class: 'flame-key' }, mark('mark mark-key'), h('div', {},
          h('p', { class: 'logo-lead', text: 'The flame in the Prime Radiant mark stands for the two records. Its colors are not a data scale.' }),
          h('ul', {},
            h('li', {}, h('i', { class: 'key-modis', 'aria-hidden': 'true' }), 'Violet half: MODIS'),
            h('li', {}, h('i', { class: 'key-viirs', 'aria-hidden': 'true' }), 'Orange half: VIIRS'),
            h('li', {}, h('i', { class: 'key-harm', 'aria-hidden': 'true' }), 'Yellow core: the harmonized series'))))),
      deps.hasRegions?.() && h('section', { class: 'drawer-section', id: 'method-regions' },
        h('h3', { tabindex: '-1', text: 'Regions' }), ...REGIONS_NOTE.map((t) => h('p', { text: t }))),
      h('section', { class: 'drawer-section', id: 'method-drawn' }, h('h3', { tabindex: '-1', text: 'Drawn areas' }), h('p', { text: DRAWN_AREA_NOTE })),
      section('Data', m.version && h('p', { class: 'mono', text: `Data version: ${m.version}` }), m.domain && h('p', { text: m.domain }), m.citation && h('p', { text: m.citation }), m.acknowledgment && h('p', { text: m.acknowledgment }),
        h('p', {}, h('a', { href: m.methodUrl, rel: 'noopener noreferrer', target: '_blank', text: 'Full method (docs/method.md on GitHub)' })),
        h('p', {}, 'Cite this app: ', h('a', { href: m.cite.href, rel: 'noopener noreferrer', target: '_blank', text: m.cite.text })),
        deps.hasRegions?.() && h('p', { text: REGIONS_CREDIT }),
        m.synthetic && h('p', { class: 'synth-note', text: `${m.synthetic.label}. ${m.synthetic.sentence}` })),
      section('Theme', theme),
      h('p', { class: 'drawer-feedback' }, feedbackLink({ dataVersion: m.version })));
    panel.addEventListener('keydown', onKeydown);
    deps.themeMount?.(theme);
    return h('div', { class: 'drawer-backdrop', onclick: (ev) => { if (ev.target === ev.currentTarget) close(); } }, panel);
  };

  const onKeydown = (ev) => {
    if (ev.key === 'Escape') { ev.stopPropagation(); close(); return; }
    trapTab(ev, ev.currentTarget);
  };

  // Redraw the timeline at its rendered width so its labels keep their CSS size on every screen.
  const fitTimeline = () => {
    const svg = container.querySelector('.timeline');
    const w = Math.round(svg?.getBoundingClientRect().width ?? 0);
    const t = w && timelineModel(manifest, w);
    if (t && w !== TIMELINE.width) svg.replaceWith(timelineSvg(t));
  };

  // `at: 'regions'`, `'drawn'` or `'caveats'` opens on that section (the boundary link, the caveat strip).
  const open = (from, { at = null } = {}) => {
    if (isOpen) return;
    deps.beforeOpen?.();
    isOpen = true;
    returnTo = from ?? document.activeElement;
    container.replaceChildren(build());
    button.setAttribute('aria-expanded', 'true');
    document.documentElement.classList.add('drawer-open');
    fitTimeline();
    const target = at ? container.querySelector(`#method-${at} h3`) : null;
    if (target) target.scrollIntoView({ block: 'start' });
    (target ?? container.querySelector('#drawer-title')).focus({ preventScroll: Boolean(target) });
  };
  const close = () => {
    if (!isOpen) return;
    isOpen = false;
    container.replaceChildren();
    button.setAttribute('aria-expanded', 'false');
    document.documentElement.classList.remove('drawer-open');
    if (returnTo?.isConnected) returnTo.focus();
    returnTo = null;
  };

  const button = h('button', { type: 'button', class: 'btn btn-ghost method-button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': 'About', onclick: (ev) => open(ev.currentTarget) },
    icon('info', 'icon-phone'), h('span', { class: 'btn-label', text: 'About' }));
  deps.trigger?.replaceChildren(button);

  return {
    open,
    close,
    // `caveats: null` (no area open) falls back to the build's general caveats.
    update: (next) => {
      manifest = next.manifest ?? manifest;
      if ('caveats' in next) caveats = next.caveats;
    },
    destroy: () => { close(); deps.trigger?.replaceChildren(); },
  };
};
