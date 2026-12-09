import { formatCount } from '../format.js';
import { formatDensity, MIN_DENSITY_CELLS, rankRegions, REGION_COPY, regionRowLabel } from '../regions.js';
import { h } from './h.js';

// The width goes through the CSSOM: the CSP has no 'unsafe-inline', so a style attribute would be dropped.
const bar = (share) => {
  const fill = h('i');
  fill.style.setProperty('--share', share.toFixed(4));
  return h('span', { class: 'rl-bar', 'aria-hidden': 'true' }, fill);
};

/**
 * The Regions list of the area drawer (M4-G1 UI spec, section 2): a column head, then one
 * `aria-pressed` row per region, ranked by `sort`. `regions` is already scoped; `scopeName` names
 * the scope in the empty and all-zero lines, and `country` drops the country from the rows.
 * Returns {el, rows, press(id)}.
 */
export const regionList = ({ regions, sort, year, synthetic = false, scopeName, country = false, pressed = null, minCells = MIN_DENSITY_CELLS, onPick, onSquares }) => {
  if (!regions.length) {
    const el = h('div', { class: 'rl-none' }, h('p', { class: 'hp-none', text: REGION_COPY.none(scopeName) }),
      h('button', { type: 'button', class: 'btn btn-ghost rl-squares', text: 'Show squares', onclick: () => onSquares?.() }));
    return { el, rows: [], press: () => {} };
  }
  const ranked = rankRegions(regions, sort, { minCells });
  const metric = (x) => (sort === 'density' ? x.density : x.region.value);
  const top = Math.max(0, ...ranked.filter((x) => !x.small && metric(x) != null).map(metric));
  const rows = ranked.map((x) => {
    const r = x.region;
    // An unranked row gets no bar: its density is shown, not compared.
    const share = top > 0 && !x.small && metric(x) != null ? Math.min(1, metric(x) / top) : 0;
    const row = h('button', {
      type: 'button', class: 'hs-row is-region', 'aria-pressed': 'false', 'data-region': r.id,
      'aria-label': regionRowLabel(x, year), onclick: () => onPick(r),
    },
      h('span', { class: 'hs-rank', text: x.rank == null ? '–' : String(x.rank) }),
      h('span', { class: 'hs-name' },
        h('b', { text: r.name }),
        h('small', { text: country ? `${formatCount(r.cells)} squares` : `${r.country} · ${formatCount(r.cells)} squares` }),
        bar(share)),
      h('span', { class: `rl-num${sort === 'total' ? ' is-sorted' : ''}`, text: formatCount(r.value) }),
      h('span', { class: `rl-num${sort === 'density' ? ' is-sorted' : ''}${x.small ? ' is-small' : ''}`, text: `${formatDensity(x.density)}${x.small && x.density != null ? '*' : ''}` }));
    return row;
  });
  const head = h('div', { class: 'rl-head', 'aria-hidden': 'true' },
    h('span', { text: 'Region' }),
    h('span', { class: sort === 'total' ? 'is-sorted' : '', text: 'Total' }),
    h('span', { class: sort === 'density' ? 'is-sorted' : '', text: 'Per 1,000 km²' }));
  const allZero = regions.every((r) => r.value === 0);
  const footnote = sort === 'density' && ranked.some((x) => x.small && x.density != null) ? h('p', { class: 'rl-foot', text: REGION_COPY.footnote(minCells) }) : null;
  const el = h('div', { class: 'rl', 'data-sort': sort },
    allZero ? h('p', { class: 'hp-none', text: REGION_COPY.allZero(scopeName, year) }) : null,
    head,
    h('ol', { class: 'ad-rows rl-rows', 'data-kind': 'regions' }, rows.map((r) => h('li', {}, r))),
    footnote,
    h('ul', { class: 'rl-notes' }, REGION_COPY.notes(year, { synthetic, scope: scopeName }).map((t) => h('li', { text: t }))));
  const press = (id) => rows.forEach((r) => r.setAttribute('aria-pressed', String(Boolean(id) && r.dataset.region === id)));
  press(pressed);
  return { el, rows, press };
};
