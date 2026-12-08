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

/** Gate V10 rule P, the wording of docs/gates/V10.md. */
export const persistentWarning = (cells, share) => `${cells} grid ${cells === 1 ? 'cell' : 'cells'} here showed heat on at least a quarter of days in 10 of the last 12 months, in every season. That fits an industrial source (gas flare, mine, plant) or a long-smoldering peat fire, not a passing vegetation fire. ${cells === 1 ? 'It holds' : 'They hold'} ${pctText(share)}% of this area's detections over the last 12 months, so recent highs here, especially outside the fire season, may come from ${cells === 1 ? 'it' : 'them'}.`;

/** The area's persistence line (gate V10 rule P): a result's `persistentSources`, null when it does not warn. */
export const persistentLine = (p) => (p?.warn ? persistentWarning(p.cells, p.share) : null);

/** mount(container, {onReadMore(trigger)}). Returns {update({staticSources, persistentSources}), destroy()}. */
export const mount = (container, deps = {}) => {
  const m = stripModel(deps);
  const more = h('button', { type: 'button', class: 'caveat-more', text: m.readMore, onclick: (ev) => deps.onReadMore?.(ev.currentTarget) });
  const staticText = h('span', { class: 'caveat-text' });
  const staticEl = h('p', { class: 'caveat-line caveat-static', hidden: true }, icon('warning'), staticText);
  const persistentText = h('span', { class: 'caveat-text' });
  const persistentEl = h('p', { class: 'caveat-line caveat-persistent', hidden: true }, icon('warning'), persistentText);
  container.replaceChildren(h('p', { class: 'caveat-line' },
    icon('warning'),
    h('span', { class: 'caveat-text', text: m.text }),
    m.badge && h('span', { class: 'badge', text: m.badge }),
    more), staticEl, persistentEl);
  return {
    update: ({ staticSources = null, persistentSources = null } = {}) => {
      const line = staticLine(staticSources);
      staticText.textContent = line ?? '';
      staticEl.hidden = !line;
      const p = persistentLine(persistentSources);
      persistentText.textContent = p ?? '';
      persistentEl.hidden = !p;
    },
    destroy: () => container.replaceChildren(),
  };
};
