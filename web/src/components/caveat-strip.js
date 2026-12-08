import { caveat, catalog, staticSourcesWarning } from '../../../core/caveats.js';
import { h } from './h.js';
import { icon } from './icons.js';

export const STRIP_TEXT = 'Hotspot counts, not burned area. Values before VIIRS are scaled to VIIRS-equivalent (MODIS × R).';

/**
 * What the caveat line shows. It has no close control by design (docs/ux.md section 2). The
 * Preliminary badge follows core's gate map: it shows while the method is not validated.
 */
export const stripModel = ({ gates, text = STRIP_TEXT } = {}) => {
  const preliminary = caveat('not-validated', gates).preliminary;
  return {
    text,
    preliminary,
    badge: preliminary ? 'Preliminary' : null,
    readMore: 'How this is made',
    count: catalog(gates).filter((c) => c.kind === 'caveat').length,
  };
};

/** The area's static-source line (gate V9 rule W): a result's `staticSources`, null when it does not warn. */
export const staticLine = (staticSources) => (staticSources?.warn ? staticSourcesWarning(staticSources.share) : null);

/** "21", "less than 1" when a nonzero share rounds to 0, and never 100 below a whole. */
const pctText = (share) => {
  const pct = Math.min(Math.round(share * 100), share < 1 ? 99 : 100);
  return pct === 0 && share > 0 ? 'less than 1' : String(pct);
};

/** Gate V10 rule P, the wording of docs/gates/V10.md; the share sentence is left out when the share is null. */
export const persistentWarning = (cells, share) => `${cells} grid ${cells === 1 ? 'cell' : 'cells'} here showed heat on at least a quarter of days in 10 of the last 12 months, in every season. That fits an industrial source (gas flare, mine, plant) or a long-smoldering peat fire, not a passing vegetation fire.${share === null ? '' : ` ${cells === 1 ? 'It holds' : 'They hold'} ${pctText(share)}% of this area's detections over the last 12 months, so recent highs here, especially outside the fire season, may come from ${cells === 1 ? 'it' : 'them'}.`}`;

/** The area's persistence line (gate V10 rule P): a result's `persistentSources`, null when it does not warn. */
export const persistentLine = (p) => (p?.warn ? persistentWarning(p.cells, p.share) : null);

/** The phone summary of the area box; the gated texts stay whole inside it. */
export const AREA_SUMMARY = 'Static heat sources may be counted in this area';

// Above 40rem the area box is always open and its summary hidden; below, it is a closed <details>.
const WIDE = '(width > 40rem)';

/**
 * mount(container, {onReadMore(trigger), matchMedia}). The global caveat line, then one quieter box
 * for the area's own warnings (gate V9 rule W and gate V10 rule P), each text its own paragraph.
 * Returns {update({staticSources, persistentSources}), destroy()}.
 */
export const mount = (container, deps = {}) => {
  const m = stripModel(deps);
  const more = h('button', { type: 'button', class: 'caveat-more', text: m.readMore, onclick: (ev) => deps.onReadMore?.(ev.currentTarget) });
  const staticEl = h('p', { class: 'caveat-static', hidden: true });
  const persistentEl = h('p', { class: 'caveat-persistent', hidden: true });
  const area = h('details', { class: 'caveat-area', hidden: true },
    h('summary', { class: 'caveat-area-summary' }, icon('warning'), h('span', { text: AREA_SUMMARY }), icon('chevron', 'caveat-area-chevron')),
    h('div', { class: 'caveat-area-body' }, icon('warning', 'caveat-area-icon'), h('div', { class: 'caveat-area-texts' }, staticEl, persistentEl)));
  container.replaceChildren(h('p', { class: 'caveat-line' },
    icon('warning'),
    h('span', { class: 'caveat-text', text: m.text }),
    m.badge && h('span', { class: 'badge', text: m.badge }),
    more), area);
  const mq = (deps.matchMedia ?? globalThis.matchMedia)?.call(globalThis, WIDE);
  const fit = () => { area.open = Boolean(mq?.matches); };
  fit();
  mq?.addEventListener?.('change', fit);
  return {
    update: ({ staticSources = null, persistentSources = null } = {}) => {
      const a = staticLine(staticSources);
      const b = persistentLine(persistentSources);
      staticEl.textContent = a ?? '';
      staticEl.hidden = !a;
      persistentEl.textContent = b ?? '';
      persistentEl.hidden = !b;
      area.hidden = !a && !b;
    },
    destroy: () => { mq?.removeEventListener?.('change', fit); container.replaceChildren(); },
  };
};
