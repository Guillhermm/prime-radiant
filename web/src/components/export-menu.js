import { toCsv } from '../../../core/index.js';
import { h } from './h.js';
import { icon } from './icons.js';
import { NRT_CITATION } from '../../../core/caveats.js';
import { currentCitation } from '../../../core/citation.js';
import { imageModel, renderSvg, synthNote, toPng } from './export-image.js';
import { popover, restoreFocus } from './popover.js';
import { nextItem } from './share-menu.js';
import * as toast from './toast.js';
import { FIRMS_ARCHIVE_LABEL, FIRMS_ARCHIVE_URL, hotspotCsv, hotspotLabel, hotspotTileIds, monthLabel, provenanceLines } from '../hotspots.js';
import { formatCount } from '../format.js';

const addMonths = (ym, n) => {
  const i = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1 + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};

const SLUG_MAX = 60;

/** "Kasaï-Oriental, Democratic Republic of the Congo" to "kasai-oriental-democratic-republic-of-the-congo"; '' when nothing is left. */
export const areaSlug = (name) => String(name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').slice(0, SLUG_MAX).replace(/^-+|-+$/g, '');

/**
 * "prime-radiant-kasai-oriental-democratic-republic-of-the-congo-2001-01-2026-10.csv": the area's
 * slug, then the first and last month of the exported series. Without a usable name the slug is left out.
 */
export const exportFilename = (series, { prefix = 'prime-radiant', ext = 'csv', area = '' } = {}) => {
  const last = addMonths(series.start, Math.max(0, series.values.length - 1));
  const slug = areaSlug(area);
  return `${prefix}${slug ? `-${slug}` : ''}-${series.start}-${last}.${ext}`;
};

const MIME = 'text/csv;charset=utf-8';

/**
 * The CSV of what is on screen. core.toCsv writes it, RFC 4180 with its formula-injection guard:
 * the Calendar as `calendar` rows, the Sensors view as one long `sensors` table.
 * @param {'calendar'|'sensors'} kind
 * @param {{series: object, cells?: object[], sensors?: object, meta: object}} what `series` names the file
 */
export const csvExport = (kind, { series, cells, sensors, meta }) => ({
  filename: exportFilename(series, { area: meta?.aoi, ...(kind === 'sensors' ? { prefix: 'prime-radiant-sensors' } : {}) }),
  mime: MIME,
  text: kind === 'sensors' ? toCsv('sensors', { ...sensors, harmonized: series }, meta) : toCsv('calendar', cells, meta),
});

/**
 * Adds a region's `# key: value` lines after the area lines of a CSV header, escaped the way
 * core/csv.js escapes its own (commas to `;`, so a spreadsheet keeps each line in one cell).
 */
export const withRegionLines = (text, lines) => {
  const meta = lines.map(([k, v]) => `# ${k}: ${String(v).replace(/[\r\n]+/g, ' ').replaceAll(',', ';').replaceAll('"', "'")}`);
  const rows = text.split('\r\n');
  const at = rows.findIndex((r) => r.startsWith('# aoi bbox'));
  rows.splice(at < 0 ? 0 : at + 1, 0, ...meta);
  return rows.join('\r\n');
};

export const SYNTHETIC_LINE = `# ${synthNote}`;

/** Puts the synthetic warning on the first line of the file when the data is synthetic. */
export const withSyntheticNote = (text, synthetic) => (synthetic ? `${SYNTHETIC_LINE}\r\n${text}` : text);

export const savedMessage = (filename) => `${filename.endsWith('.png') ? 'Image' : 'CSV'} saved: ${filename}`;

/** "prime-radiant-hotspots-<area>-2026-11.csv", the area's slug left out when empty. */
export const hotspotFilename = (month, area = '') => {
  const slug = areaSlug(area);
  return `prime-radiant-hotspots${slug ? `-${slug}` : ''}-${month}.csv`;
};

export const hotspotSavedMessage = (filename, rows) => `CSV saved: ${filename}, ${formatCount(rows)} ${rows === 1 ? 'row' : 'rows'}`;
export const noHotspotsMessage = (month) => `No hotspots in this area in ${monthLabel(month)}.`;

/**
 * The month's raw FIRMS rows inside the area as a CSV Blob. `what` is {info (manifest.hotspots),
 * bbox, mask, meta (csvMeta of the result), areaLines ([key, value] region or shape lines),
 * synthetic}; `fetchDocs(ids)` resolves to the validated tiles. The header is the other exports'
 * provenance, its citation with the NRT products only when NRT rows are in the file.
 * @returns {Promise<{rows: number, filename?: string, mime?: string, blob?: Blob}>} no file with 0 rows
 */
export const hotspotExport = async (what, { fetchDocs, yieldFn } = {}) => {
  const { info, bbox, mask = null, meta, areaLines = [], synthetic = false } = what;
  const docs = await fetchDocs(hotspotTileIds(info, { bbox, mask }));
  const base = String(meta.citation ?? '').replace(NRT_CITATION, '').trim();
  const header = (nrt) => provenanceLines(toCsv('calendar', [], { ...meta, citation: nrt ? `${base} ${NRT_CITATION}`.trim() : base }).split('\r\n'));
  const { parts, rows } = await hotspotCsv(docs, { bbox, mask }, { header, month: info.month, ...(yieldFn ? { yieldFn } : {}) });
  if (!rows) return { rows };
  const head = withSyntheticNote(areaLines.length ? withRegionLines(parts[0], areaLines) : parts[0], synthetic);
  return { rows, filename: hotspotFilename(info.month, meta.aoi), mime: MIME, blob: new Blob([head, ...parts.slice(1)], { type: MIME }) };
};

export const EXPORT_ITEMS = [
  { id: 'csv', label: 'This view (CSV)', icon: 'table' },
  { id: 'png', label: 'Image (PNG)', icon: 'image' },
];

/**
 * The calendar of the current area and period as a PNG file. `what` is {cells, aoiCells, series,
 * title, bbox, manifest, synthetic, generated, url}; `rasterize` turns the model into a Blob (tests).
 */
// Months from the near-real-time products also cite those products (gate V8, C1).
const citationFor = (manifestCitation, cells) => {
  const citation = currentCitation(manifestCitation);
  return cells.some((c) => c.provisional) ? `${citation ?? ''} ${NRT_CITATION}`.trim() : citation;
};

export const imageExport = async (what, { rasterize = (m) => toPng(renderSvg(m)) } = {}) => {
  const model = imageModel({
    cells: what.cells, aoiCells: what.aoiCells, title: what.title, bbox: what.bbox, synthetic: what.synthetic, url: what.url,
    dataVersion: what.manifest.dataVersion, citation: citationFor(what.manifest.citation, what.cells), generated: what.generated ?? new Date().toISOString().slice(0, 10),
  });
  return { filename: exportFilename(what.series, { ext: 'png', area: what.title }), mime: 'image/png', blob: await rasterize(model) };
};

const browserDownload = ({ filename, mime, text, blob }) => {
  const url = URL.createObjectURL(blob ?? new Blob([text], { type: mime }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  // Safari can start the download after click() returns; revoking at once cancels it.
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};

let seq = 0;

/**
 * mount(container, deps). An Export button with a menu: CSV of what is on screen, a PNG of the
 * calendar and, when the build has them, the month's raw hotspot rows of the area with a link to
 * the FIRMS archive (`hotspotInfo()` is manifest.hotspots or null, `getHotspots()` the input of
 * hotspotExport, `fetchHotspots(ids)` its tiles). The menu follows the share menu's keys (arrows, Home, End; Escape and Tab close and
 * focus returns to the button). deps: `getFile()` returns {filename, mime, text} or null before an
 * area loads, `getImage()` the input of imageExport or null, `isSynthetic()`; optional
 * `download(file)`, `notify(message, {kind})` and `rasterize` for tests. Results go to a toast.
 * Returns {setDisabled(reason), destroy()}: a reason disables the button (aria-disabled, so it
 * stays focusable, and the menu does not open) and becomes its description; null enables it.
 */
export const mount = (container, deps) => {
  const download = deps.download ?? browserDownload;
  const notify = deps.notify ?? toast.show;
  const id = `export-menu-${++seq}`;
  const button = h('button', {
    type: 'button', class: 'btn btn-primary export-button', popovertarget: id, 'aria-haspopup': 'menu', 'aria-controls': id, 'aria-label': 'Export',
  }, icon('download'), h('span', { class: 'btn-label', text: 'Export' }), icon('chevron'));
  const why = h('span', { id: 'export-why', class: 'sr-only' });
  const hotspotItem = h('button', { type: 'button', role: 'menuitem', tabindex: '-1', class: 'export-item', 'data-id': 'hotspots', hidden: true }, icon('crosshair'), h('span', { class: 'export-item-label' }));
  const archiveLink = h('a', {
    role: 'menuitem', tabindex: '-1', class: 'export-item export-link', href: FIRMS_ARCHIVE_URL, target: '_blank', rel: 'noopener noreferrer', hidden: true,
  }, icon('external'), h('span', { class: 'export-item-label', text: FIRMS_ARCHIVE_LABEL }), h('span', { class: 'sr-only', text: ' (opens in a new tab)' }));
  const rule = h('div', { role: 'separator', class: 'export-sep', hidden: true });
  const menu = h('div', { id, class: 'export-menu', popover: 'auto', role: 'menu', 'aria-label': 'Export' },
    EXPORT_ITEMS.map((it) => h('button', { type: 'button', role: 'menuitem', tabindex: '-1', class: 'export-item', 'data-id': it.id }, icon(it.icon), it.label)),
    rule, hotspotItem, archiveLink);
  // The hotspot rows are a build option: the item, its link and the rule show only when the manifest has them.
  const paintHotspots = () => {
    const label = hotspotLabel(deps.hotspotInfo?.() ?? null);
    hotspotItem.lastChild.textContent = label ?? '';
    for (const el of [rule, hotspotItem, archiveLink]) el.hidden = !label;
  };
  container.replaceChildren(button, why, menu);
  const disabled = () => button.getAttribute('aria-disabled') === 'true';
  // Registered before the popover's own listeners: a canceled click also cancels popovertarget.
  button.addEventListener('click', (e) => {
    if (!disabled()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  });
  const ctl = popover(menu, [button], {
    onOpen: () => {
      paintHotspots();
      const r = button.getBoundingClientRect();
      menu.style.setProperty('--pop-top', `${Math.round(r.bottom + 6)}px`);
      menu.style.setProperty('--pop-end', `${Math.round(document.documentElement.clientWidth - r.right)}px`);
      requestAnimationFrame(() => menu.querySelector('[role=menuitem]')?.focus());
    },
    onClose: (btn) => restoreFocus(menu, btn),
    closeOnScroll: true,
  });
  const setDisabled = (reason) => {
    why.textContent = reason ?? '';
    if (reason) {
      ctl.hide();
      button.setAttribute('aria-disabled', 'true');
      button.setAttribute('aria-describedby', why.id);
      button.title = reason;
    } else {
      button.removeAttribute('aria-disabled');
      button.removeAttribute('aria-describedby');
      button.removeAttribute('title');
    }
  };
  let busy = false;
  const runHotspots = async () => {
    const what = deps.getHotspots?.();
    if (!what) return notify('Nothing to export yet. Choose an area first.', { kind: 'error' });
    busy = true;
    hotspotItem.setAttribute('aria-disabled', 'true');
    try {
      notify(`Preparing the hotspot rows for ${monthLabel(what.info.month)}…`, { kind: 'info', ms: 60000 });
      const file = await hotspotExport({ ...what, synthetic: deps.isSynthetic?.() ?? false }, { fetchDocs: deps.fetchHotspots });
      if (!file.rows) return notify(noHotspotsMessage(what.info.month), { kind: 'info' });
      download(file);
      return notify(hotspotSavedMessage(file.filename, file.rows));
    } finally {
      busy = false;
      hotspotItem.removeAttribute('aria-disabled');
    }
  };
  const run = async (kind) => {
    ctl.hide();
    try {
      if (kind === 'hotspots') return busy ? undefined : await runHotspots();
      if (kind === 'csv') {
        const file = deps.getFile();
        if (!file) return notify('Nothing to export yet. Choose an area first.', { kind: 'error' });
        download({ ...file, text: withSyntheticNote(file.text, deps.isSynthetic?.() ?? false) });
        return notify(savedMessage(file.filename));
      }
      const what = deps.getImage?.();
      if (!what) return notify('Nothing to export yet. Choose an area first.', { kind: 'error' });
      const file = await imageExport({ ...what, synthetic: deps.isSynthetic?.() ?? false }, deps.rasterize ? { rasterize: deps.rasterize } : {});
      download(file);
      return notify(savedMessage(file.filename));
    } catch (err) {
      return notify(`Export failed: ${err.message}`, { kind: 'error' });
    }
  };
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('[role=menuitem]');
    if (b?.tagName === 'A') ctl.hide();
    else if (b) run(b.dataset.id);
  });
  menu.addEventListener('keydown', (e) => {
    const list = [...menu.querySelectorAll('[role=menuitem]:not([hidden])')];
    if (e.key === 'Tab') { ctl.hide(); return; }
    const n = nextItem(e.key, list.indexOf(document.activeElement), list.length);
    if (n === null) return;
    e.preventDefault();
    list[n].focus();
  });
  return { setDisabled, destroy: () => container.replaceChildren() };
};
