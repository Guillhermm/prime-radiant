import { caveat, FIXED_IDS } from '../../../core/caveats.js';
import { h } from './h.js';
import { icon } from './icons.js';

/**
 * What the caveat line shows. It has no close control by design (docs/ux.md section 2). The
 * Preliminary badge follows core's gate map: it shows while the method is not validated.
 */
export const stripModel = ({ gates } = {}) => {
  const preliminary = caveat('not-validated', gates).preliminary;
  return {
    // Gate V12 D: the two fixed caveats, in one line.
    text: FIXED_IDS.map((id) => caveat(id, gates).short).join(' '),
    preliminary,
    badge: preliminary ? 'Preliminary' : null,
    readMore: 'All caveats',
  };
};

/** The phone summary of the area box: the triggered caveats' labels. */
export const areaSummary = (triggered) => triggered.map((t) => t.label).join(' · ');

// Above 40rem the area box is always open and its summary hidden; below, it is a closed <details>.
const WIDE = '(width > 40rem)';

/**
 * mount(container, {onReadMore(trigger), matchMedia}). The fixed caveats in one line, then one
 * quieter box with the area's triggered caveats (core's selectCaveats, at most two), each its own
 * block. Returns {update({caveatView}), destroy()}.
 */
export const mount = (container, deps = {}) => {
  const m = stripModel(deps);
  const more = h('button', { type: 'button', class: 'caveat-more', text: m.readMore, onclick: (ev) => deps.onReadMore?.(ev.currentTarget) });
  const summaryText = h('span', { class: 'caveat-area-label' });
  const items = h('div', { class: 'caveat-area-texts' });
  const area = h('details', { class: 'caveat-area', hidden: true },
    h('summary', { class: 'caveat-area-summary' }, icon('warning'), summaryText, icon('chevron', 'caveat-area-chevron')),
    h('div', { class: 'caveat-area-body' }, icon('warning', 'caveat-area-icon'), items));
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
    update: ({ caveatView = null } = {}) => {
      const triggered = caveatView?.triggered ?? [];
      summaryText.textContent = areaSummary(triggered);
      items.replaceChildren(...triggered.map((t) => h('div', { class: 'caveat-item', 'data-id': t.id },
        h('p', {}, h('strong', { text: `${t.short} ` }), t.texts[0]),
        ...t.texts.slice(1).map((text) => h('p', { text })))));
      area.hidden = triggered.length === 0;
    },
    destroy: () => { mq?.removeEventListener?.('change', fit); container.replaceChildren(); },
  };
};
