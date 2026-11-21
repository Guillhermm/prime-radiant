import { MONTH_NAMES, formatCount, monthLabel } from '../format.js';
import { compareToMedian, peakMonths, rankSentence, sameMonth, yearTotals, yearsSpan } from '../stats.js';
import { h } from './h.js';
import * as radiant from './radiant.js';
import { PROVISIONAL_LINE, PROVISIONAL_TAG } from './calendar-grid.js';

export const NO_MEDIAN = 'Not enough history for a median';
export const ZERO_NOTE = 'No hotspots detected; the sensors were operating.';

/**
 * The answer first: the latest month against its median (core.baseline), then plain sums. Every
 * comparison and the peak month carry the Preview tag: gate V1 validated the median, not the
 * comparison with it, nor the typical year behind the peak month.
 * @param {{cells: object[], allCells?: object[], kpis: {total: number}, typical?: object[]}} r
 */
export const verdictModel = ({ cells, allCells = cells, kpis, typical = [] }) => {
  const last = cells[cells.length - 1] ?? null;
  const withData = cells.filter((c) => c.value !== null);
  const allZero = withData.length > 0 && withData.every((c) => c.value === 0);
  let latest = null;
  if (last) {
    const name = MONTH_NAMES[last.month - 1];
    latest = {
      eyebrow: `${monthLabel(last.year, last.month)} · latest month${last.status === 'partial' ? ', partial' : ''}`,
      value: last.value === null ? 'No data' : formatCount(last.value),
      unit: last.value === null ? 'The sensors were not operating this month.' : 'fire-cell-days',
      compare: null,
      versus: null,
      sentence: null,
      provisional: last.provisional === true,
    };
    const cmp = last.value === null ? null : compareToMedian(last.value, last.median);
    if (cmp) {
      // The pill is the short form ("97% below"); the line beside it names the median (docs/ux.md 11.3).
      latest.compare = { ...cmp, pill: cmp.kind === 'pct' ? cmp.text.replace(/ (of )?the median$/, '').replace(/^equal to$/, 'equal') : cmp.text };
      latest.versus = cmp.kind === 'pct' ? `${name} median ${formatCount(last.median)}` : `vs ${name} median ${formatCount(last.median)}`;
      const w = yearsSpan(last.medianYears);
      const rank = rankSentence(sameMonth(cells, last, allCells), last.month);
      // The rank names the median's pool; the median part repeats the years only when there is no rank.
      latest.sentence = rank ? `${rank} · median of the same years`
        : (w && `median of earlier years, ${w.from === w.to ? w.from : `${w.from}–${w.to}`}`) || null;
    } else if (last.value !== null) {
      latest.sentence = NO_MEDIAN;
    }
    if (allZero) latest.sentence = ZERO_NOTE;
    // A rank on a near-real-time month carries the same label as the month (gate V8, C1).
    if (latest.provisional && latest.sentence && latest.sentence !== ZERO_NOTE) latest.sentence += ' · provisional';
  }
  const provisional = cells.filter((c) => c.provisional).length;
  const peaks = peakMonths(typical);
  const peak = peaks[0] ?? null;
  const years = yearTotals(cells);
  const busiest = years.filter((y) => y.busiest);
  const noSeason = !peak && typical.some((t) => t.median !== null);
  const facts = [
    {
      id: 'peak', k: 'Peak month', preview: true,
      v: peak ? peaks.map((t) => MONTH_NAMES[t.month - 1]).join(', ') : noSeason ? 'No recurring fire season' : 'Not enough history',
      s: peak ? `median ${formatCount(Math.round(peak.median))}${peaks.length > 1 ? ' each, tied' : ''}, all years ${peak.from}–${peak.to}` : '',
    },
    {
      id: 'busiest', k: 'Busiest year',
      v: busiest.length ? busiest.map((y) => y.year).join(', ') : years.some((y) => y.total !== null) ? 'No complete year' : 'None',
      s: busiest.length ? `${formatCount(busiest[0].total)}${busiest.length > 1 ? ' each, tied' : ''}` : '',
    },
    {
      id: 'total', k: 'Total in range',
      v: withData.length ? formatCount(kpis.total) : 'No data',
      s: `${cells.length} ${cells.length === 1 ? 'month' : 'months'}${allZero ? ', sensors operating' : ''}${provisional ? ` · ${provisional} provisional` : ''}`,
    },
  ];
  return { latest, facts };
};

const tag = () => h('span', { class: 'tag', text: 'Preview' });

/**
 * mount(container, {cells, allCells, kpis, typical, aoiCells, onHover(cell|null), onSelect(cell)}).
 * Returns {update(next), select(sel|null), destroy()}.
 */
export const mount = (container, deps) => {
  let d = deps;
  const heroCard = h('article', { class: 'card card-hero', 'aria-label': 'Latest month' });
  const radiantCard = h('article', { class: 'card radiant-card', 'aria-label': 'The Radiant' });
  const factsCard = h('article', { class: 'card facts', 'aria-label': 'Facts in range' });
  container.replaceChildren(h('section', { class: 'verdict', 'aria-label': 'Key figures' }, heroCard, radiantCard, factsCard));

  const radiantDeps = () => ({
    cells: d.cells, aoiCells: d.aoiCells,
    onHover: (c) => d.onHover?.(c), onSelect: (c) => d.onSelect?.(c),
    tooltip: (c) => `${monthLabel(c.year, c.month).replace(/^(\w{3})\w*/, '$1')} · ${formatCount(c.value)}`,
  });
  const miniHost = h('div', { class: 'radiant-mini' });
  const bigHost = h('div', { class: 'radiant-big' });
  const mini = radiant.mount(miniHost, { ...radiantDeps(), labels: false, compact: true });
  const big = radiant.mount(bigHost, radiantDeps());

  const paint = () => {
    const m = verdictModel(d);
    const l = m.latest;
    const hero = l ? [
      h('div', { class: 'hero-row' },
        h('div', {},
          h('p', { class: 'eyebrow hero-eyebrow' }, h('span', { text: l.eyebrow }), l.provisional ? h('span', { class: 'tag tag-fire', text: PROVISIONAL_TAG }) : null),
          h('p', { class: 'hero-num', text: l.value }),
          h('p', { class: 'unit-l', text: l.unit })),
        miniHost),
      l.compare && h('p', { class: 'delta' },
        h('span', { class: `pill pill-${l.compare.dir}`, text: l.compare.pill }), h('span', { text: l.versus }), tag()),
      l.sentence && h('p', { class: 'delta sub2', text: l.sentence }),
      l.provisional && h('p', { class: 'prov-line', text: PROVISIONAL_LINE }),
    ] : [h('p', { class: 'eyebrow', text: 'No months in range' })];
    heroCard.replaceChildren(...hero.filter(Boolean));
    radiantCard.replaceChildren(bigHost, h('div', { class: 'radiant-copy' },
      h('p', { class: 'eyebrow', text: 'The Radiant' }),
      h('p', { text: 'Rings are years, the oldest at the center and the newest on the rim. Slices are months.' }),
      h('p', { class: 'hint', text: 'The bright arc is the fire season. Point at a slice to find it in the grid.' })));
    factsCard.replaceChildren(...m.facts.map((f) => h('div', { class: 'fact', 'data-fact': f.id },
      h('span', { class: 'k' }, f.k, f.preview ? tag() : null),
      h('span', { class: 'v', text: f.v }),
      h('span', { class: 's', text: f.s }))));
  };
  paint();
  return {
    update: (next) => {
      d = { ...d, ...next };
      mini.update({ ...radiantDeps(), labels: false, compact: true });
      big.update(radiantDeps());
      paint();
    },
    select: (sel) => { mini.select(sel); big.select(sel); },
    destroy: () => container.replaceChildren(),
  };
};
