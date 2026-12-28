import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DESCRIPTION_MAX, describe, esc, inSentence, renderIndex, renderPage, seasonOf, shareLine } from './page-template.js';
import { colorOf, contrast, loadThemes } from '../tools/contrast.mjs';

const evil = '"><script>x()</script>&\'';
const month = (year, m, value, more = {}) => ({ year, month: m, value, bin: value === null ? 'nodata' : value === 0 ? 0 : 3, provisional: false, ...more });
const typical = (medians) => medians.map((median, i) => ({ month: i + 1, median, from: median === null ? null : 2003, to: median === null ? null : 2025 }));
const HIDDEN = { show: false, years: [], total: null };
const model = {
  kind: 'region', id: 'XX-1', name: 'Mato Grosso', path: '/fires/a/b/', country: { name: 'Brazil', path: '/fires/a/' },
  appLink: { href: '/#aoi=region:XX-1&view=calendar', approximate: false }, record: { from: '2000-11', to: '2026-11' }, dataVersion: 'v1',
  months: [month(2026, 10, 12), month(2026, 11, 1234.4, { provisional: true }), month(2001, 1, null), month(2001, 2, 0)],
  typical: typical([0, 0, 0, 0, 0, 0, 0, 0, 11779, 5, 2, 1]), peakMonths: [9], peak: { stable: true }, everyMonthlyMedianZero: false,
  years: [{ year: 2026, total: 1246.4, partial: true }, { year: 2025, total: 16579, partial: false }, { year: 2001, total: null, partial: true }],
  busiestYear: HIDDEN, basis: null,
  latest: { year: 2026, month: 11, value: 1234.4, median: 2433, partial: false, provisional: true, comparable: true, compare: { kind: 'pct', text: '49% below the median' } },
  notes: { notFires: 'It is not an area burned.', zero: 'Zero note.', estimated: 'Estimated note.', provisional: 'Provisional note.', staticSources: 'Static note.', built: 'Built from data generated on 2026-12-09.' },
  caveats: { fixed: [], triggered: [], more: [] },
  children: [], siblings: [{ name: 'Pará', path: '/fires/a/para/' }, { name: 'Paraná', path: '/fires/a/parana/' }, { name: 'Acre', path: '/fires/a/acre/' }], small: [],
  credits: { software: 'https://doi.org/x' },
};
const render = (more) => renderPage({ ...model, ...more });
const answer = (html) => /<p class="answer">(.*?)<\/p>/.exec(html)[1].replace(/<\/?b>/g, '');
const quiet = { typical: typical(Array(12).fill(0)), peakMonths: [], peak: { stable: false }, everyMonthlyMedianZero: true };

test('every interpolated string is escaped, the JSON-LD block included', () => {
  assert.equal(esc(evil), '&quot;&gt;&lt;script&gt;x()&lt;/script&gt;&amp;&#39;');
  const html = render({
    name: evil, country: { name: evil, path: evil }, dataVersion: evil, siblings: [{ name: evil, path: evil }], shareImage: true,
    notes: Object.fromEntries(Object.keys(model.notes).map((k) => [k, evil])), caveats: { ...model.caveats, triggered: [{ id: 'x', short: evil, text: evil, detail: [] }] },
    latest: { ...model.latest, compare: { kind: 'pct', text: evil } }, appLink: { href: evil, approximate: false },
  });
  assert.doesNotMatch(html, /<script>/);
  assert.equal(html.match(/<\/script>/g).length, 1, 'only the data block closes a script');
  assert.equal(JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html)[1]).url, 'https://primeradiant.zenus.systems/fires/a/b/');
  const country = render({ country: null, name: evil, children: [{ name: evil, path: evil }], small: [{ name: evil, appLink: evil }], basis: { regions: 2 }, appLink: { href: evil, approximate: true } });
  assert.doesNotMatch(country, /<script>/);
});

test('no inline script or style, canonical and share tags, styles from /styles/', () => {
  const html = render();
  assert.doesNotMatch(html, /<style|\sstyle=|\son\w+=/);
  assert.deepEqual([...html.matchAll(/<script([^>]*)>/g)].map((m) => m[1].trim()), ['type="application/ld+json"']);
  assert.match(html, /<link rel="canonical" href="https:\/\/primeradiant\.zenus\.systems\/fires\/a\/b\/">/);
  for (const tag of ['og:title', 'og:description', 'og:image', 'twitter:card', 'name="description"']) assert.ok(html.includes(tag), tag);
  assert.match(html, /href="\/styles\/tokens\.css">\n<link rel="stylesheet" href="\/styles\/page\.css"/);
  assert.match(html, /<title>Mato Grosso, Brazil fire season and history, 2000–2026 \| Prime Radiant<\/title>/);
});

test('the share tags name share.png only when it was written', () => {
  assert.match(render(), /og:image" content="https:\/\/primeradiant\.zenus\.systems\/og-image\.png"/);
  const html = render({ shareImage: true });
  assert.match(html, /og:image" content="https:\/\/primeradiant\.zenus\.systems\/fires\/a\/b\/share\.png"/);
  assert.match(html, /og:image:alt" content="Mato Grosso, Brazil: Fire usually peaks around September\. Median fire-cell-days per month, 2003 to 2025\."/);
});

test('no comparable data, none detected and outside the record stay distinct', () => {
  const row = /<th scope="row">2001<\/th>(.*?)<\/tr>/.exec(render())[1];
  assert.match(row, /^<td class="cn"><span aria-hidden="true">–<\/span><span class="vh">No comparable data<\/span><\/td><td class="c0">0<\/td><td><\/td>/);
  assert.match(row, /<td class="yt"><span aria-hidden="true">–/);
  assert.doesNotMatch(render(), /not operating/);
});

test('the full number stays in the markup beside the compact one, provisional and partial are marked', () => {
  const html = render();
  assert.match(html, /<span class="l">1,234<\/span><span class="s" aria-hidden="true">1\.2k<\/span><i>\*<\/i>/);
  assert.match(html, /<span class="l">1,246<\/span><span class="s" aria-hidden="true">1\.2k<\/span>†/);
  assert.match(html, /<td class="c3">12<\/td>/, 'one copy when both forms are the same');
});

test('a positive value that rounds to 0 is never printed as 0', () => {
  assert.match(render({ months: [month(2026, 11, 0.3)] }), /<td class="c3">&lt;1<\/td>/);
});

test('a stable peak names its month, tied months together', () => {
  const html = render();
  assert.equal(answer(html), 'Fire detections in Mato Grosso usually peak around September, with a 2003–2025 median of 11,779 fire-cell-days.');
  assert.match(html, /<h1>When does Mato Grosso burn\?<\/h1>/);
  assert.match(html, /name="description" content="Fire detections in Mato Grosso usually peak around September/);
  assert.equal(html.match(/<rect class="pk"/g).length, 1);
  assert.match(html, /<dt>Peak <span class="keep">month <span class="tag">Preview<\/span><\/span><\/dt><dd>September<small>2003–2025 median 11,779<\/small>/);
  assert.match(answer(render({ typical: typical([0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0]), peakMonths: [8, 9] })), /peak around August and September, with a 2003–2025 median of 1 fire-cell-day each\./);
});

test('every month that prints the peak median is highlighted, the sentence names the peak only', () => {
  const html = render({ typical: typical([0, 0, 0, 0, 0, 0, 1, 1.0033, 0.4, 0, 0, 0]), peakMonths: [8] });
  assert.equal(html.match(/<rect class="pk"/g).length, 2);
  assert.equal(html.match(/<rect class="b"/g).length, 1);
  assert.match(answer(html), /usually peak around August, with a 2003–2025 median of 1 fire-cell-day\./);
});

test('an unstable peak names no month anywhere, highlights no bar and has two facts', () => {
  const html = render({ peak: { stable: false } });
  assert.equal(answer(html), 'No single month stands out from year to year in Mato Grosso.');
  assert.match(html, /<h1>Fire record of Mato Grosso<\/h1>/);
  assert.match(html, /<title>Mato Grosso, Brazil fire history, 2000–2026/);
  assert.match(html, /name="description" content="No single month stands out from year to year in Mato Grosso\./);
  assert.doesNotMatch(html, /class="pk"|Peak month|usually peak/);
  assert.equal(html.match(/<dt>/g).length, 2);
  assert.match(render({ peak: { stable: false }, shareImage: true }), /og:image:alt" content="Mato Grosso, Brazil: No single month stands out from year to year\./);
  assert.equal(seasonOf({ ...model, peakMonths: [1, 2, 3, 4] }).kind, 'unstable', 'four tied months never name one');
});

test('every monthly median 0: the plain sentence, then the highest month when there is one', () => {
  const most = render({ ...quiet, months: [month(2022, 2, 4), month(2022, 3, 1), month(2022, 4, 0), month(2002, 1, null)] });
  assert.equal(answer(most), 'Every monthly median in Mato Grosso is 0. The month with the most was February 2022, with 4.');
  assert.equal(answer(render({ ...quiet, months: [month(2022, 2, 1), month(2010, 3, 0.98)] })), 'Every monthly median in Mato Grosso is 0. The most in any month was 1.');
  const zero = render({ ...quiet, months: [month(2002, 6, null), month(2002, 7, 0)] });
  assert.equal(answer(zero), 'Every monthly median in Mato Grosso is 0.');
  for (const html of [most, zero]) assert.doesNotMatch(html, /most years|<svg|Peak month/);
});

test('missing medians are not read as zero medians', () => {
  assert.match(answer(render({ typical: typical([null, ...Array(11).fill(0)]), peakMonths: [], peak: { stable: false } })), /not enough history/);
});

test('a month without a median is a gap in the chart, not a zero', () => {
  const html = render({ typical: typical([null, 3, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0]) });
  assert.match(html, /January not enough history, February 3, March 0/);
  assert.equal(html.match(/<rect /g).length, 2);
  assert.match(html, />–<\/text>/);
});

test('the latest month: a comparison only when the model marks it comparable, else the usual value', () => {
  const small = (latest) => /<dl class="facts"><div><dt>(.*?)<\/dt><dd>(.*?)<\/dd>/.exec(render({ latest: { ...model.latest, ...latest } })).slice(1).join(' | ').replace(/<[^>]+>/g, ' ').replace(/ +/g, ' ');
  assert.match(small({}), /November 2026, provisional Preview \| 1,234 49% below the median of 2,433/);
  assert.match(small({ compare: { kind: 'ratio', text: '2.6×' } }), /2\.6× the median of 2,433/);
  const plain = small({ comparable: false, compare: null });
  assert.match(plain, /provisional Preview \| 1,234 usual November:\u00a02,433/);
  assert.doesNotMatch(plain, /%|below|above|×/);
  assert.doesNotMatch(small({ comparable: false }), /%/, 'the mark decides, not the presence of a comparison');
  assert.match(small({ value: 0, median: 0, comparable: false, compare: null }), /none detected; usual November:\u00a00/);
  assert.match(small({ value: null, comparable: false, compare: null }), /\| No comparable data/);
  assert.doesNotMatch(small({ median: null, comparable: false, compare: null }), /Preview/);
  assert.match(small({ median: null, comparable: false, compare: null }), /not enough history for a median/);
  assert.doesNotMatch(render({ latest: { ...model.latest, sentence: '5th busiest of 24' } }), /5th busiest/);
});

test('a busiest year is printed only as the model allows', () => {
  const of = (busiestYear) => render({ busiestYear });
  assert.doesNotMatch(of(HIDDEN), /busiest/i);
  assert.match(answer(of({ show: true, years: [2020], total: 5000 })), /\. The busiest year since VIIRS began in 2012 was 2020\.$/);
});

test('without an app link for the area there is no button, and a small place without one is plain text', () => {
  const html = render({ country: null, basis: { regions: 2 }, appLink: { href: '/', approximate: false, home: true }, small: [{ name: 'Far Isle', appLink: '/', home: true }] });
  assert.doesNotMatch(html, /btn-primary|in the app<\/a>|Opens a box/);
  assert.match(html, /<li><span>Far Isle<\/span><\/li>/);
});

test('a country page: article, basis line, box note, its states and the small ones', () => {
  const html = render({ country: null, name: 'Netherlands', siblings: [], basis: { regions: 12 }, appLink: { href: '/#x', approximate: true }, children: [{ name: 'Gelderland', path: '/g/' }], small: [{ name: 'Utrecht', appLink: '/#u' }] });
  assert.match(html, /<h1>When does the Netherlands burn\?<\/h1>/);
  assert.match(html, /Total of all states and provinces drawn with 0\.1° squares\. Some coastal squares are left out\./);
  assert.match(html, /Opens a box around the Netherlands, so its totals differ from this page\./);
  assert.match(html, /States and provinces.*Gelderland.*open in the app.*href="\/#u">Utrecht/s);
  assert.deepEqual(['United States of America', 'Central African Republic', 'Republic of the Congo', 'Solomon Islands', 'The Bahamas', 'Brazil', 'Dominica'].map(inSentence),
    ['the United States of America', 'the Central African Republic', 'the Republic of the Congo', 'the Solomon Islands', 'The Bahamas', 'Brazil', 'Dominica']);
});

test('triggered caveats follow the plain lines, the estimate one replaces its plain line', () => {
  const triggered = [{ id: 'estimate', short: 'Estimates.', text: 'Up to 16%.', detail: [] }, { id: 'nrt', short: 'NRT.', text: 'Under the bracket.', detail: [] }];
  const html = render({ caveats: { ...model.caveats, triggered } });
  assert.match(html, /Zero note.*Provisional note.*Static note.*<strong>Estimates\.<\/strong> Up to 16%\./s);
  assert.doesNotMatch(html, /Estimated note|bracket/);
  assert.match(render(), /Estimated note/);
});

test('links are in alphabetical order with accents folded', () => {
  assert.deepEqual([...render().matchAll(/<li><a href="[^"]*">([^<]*)</g)].map((m) => m[1]), ['Acre', 'Pará', 'Paraná']);
});

test('no page says risk, danger, burned area, forecast or worst', () => {
  const pages = [render(), render(quiet), render({ peak: { stable: false } }), render({ country: null, basis: { regions: 1 } }), renderIndex({ path: '/fires/', dataVersion: 'v1', countries: [] })];
  for (const html of pages) assert.doesNotMatch(html, /\brisk|danger|burned area|forecast|\bworst/i);
});

test('the description is cut at a sentence', () => {
  assert.equal(describe(['One.', 'Two.', 'x'.repeat(200)]), 'One. Two.');
  assert.ok(describe([`${'word '.repeat(60)}.`]).length <= DESCRIPTION_MAX);
});

test('a country whose states do not add up says so', () => {
  const html = render({ country: null, siblings: [], basis: { regions: 27, statesDoNotSum: true } });
  assert.match(html, /Total of all states and provinces, drawn with 0\.1° squares and computed as one area, so the state pages do not add up to it exactly\. Some coastal squares are left out\./);
});

test('the medians carry their years, and MODIS only when they reach before 2012', () => {
  const spans = (from) => model.typical.map((t) => ({ ...t, from: t.month > 6 ? from : from + 1 }));
  const old = render({ typical: spans(2002) });
  assert.match(old, /Median fire-cell-days in each month, 2002–2025\. Estimated from MODIS before 2012\.<\/p>/);
  assert.match(answer(old), /with a 2002–2025 median of 11,779/, 'the years of the peak month itself');
  assert.match(answer(render({ typical: spans(2002), peakMonths: [1] })), /with a 2003–2025 median/);
  assert.match(render({ typical: spans(2012) }), /in each month, 2012–2025\.<\/p>/);
  assert.match(render({ typical: typical(Array(12).fill(null)), peakMonths: [] }), /in each month\.<\/p>/);
});

test('the description is a whole sentence within the limit, for the longest names too', () => {
  for (const name of ['Acre', 'Vatovavy-Fitovinany, Atsimo-Atsinanana and 3 more', 'Vatovavy-Fitovinany, Atsimo-Atsinanana and 13 more places']) {
    for (const more of [{}, { peakMonths: [8, 9, 10] }, { busiestYear: { show: true, years: [2020] } }, { peak: { stable: false } }, quiet]) {
      const text = /name="description" content="(.*?)"/.exec(render({ name, ...more }))[1];
      assert.ok(text.length <= DESCRIPTION_MAX && text.endsWith('.'), text);
    }
  }
});

test('share line', () => {
  assert.equal(shareLine(model), 'Fire usually peaks around September');
  assert.equal(shareLine({ ...model, peakMonths: [8, 9, 10] }), 'Fire usually peaks around Aug, Sep and Oct');
  assert.equal(shareLine({ ...model, peak: { stable: false } }), 'No single month stands out from year to year');
  assert.equal(shareLine({ ...model, ...quiet }), 'Every monthly median is 0');
});

test('the index lists the countries', () => {
  const html = renderIndex({ path: '/fires/', dataVersion: 'v1', countries: [{ name: 'A & B', path: '/fires/a-b/' }] });
  assert.match(html, /<a href="\/fires\/a-b\/">A &amp; B<\/a>/);
});

test('a full record stays under 60 KB', () => {
  const months = [];
  const years = [];
  for (let y = 2026; y >= 2000; y--) { years.push({ year: y, total: 654321, partial: false }); for (let m = 1; m <= 12; m++) months.push(month(y, m, 123456)); }
  assert.ok(Buffer.byteLength(render({ months, years, siblings: Array.from({ length: 90 }, (_, i) => ({ name: `Some province ${i}`, path: `/fires/a-country/some-province-${i}/` })) })) < 60 * 1024);
});

test('every text pair of page.css reaches 4.5:1 and every state 3:1 in both themes', () => {
  const css = fs.readFileSync(new URL('../web/styles/page.css', import.meta.url), 'utf8');
  const bins = [0, 1, 2, 3, 4, 5, 6].map((b) => [`bin-${b}-text`, `bin-${b}`, 4.5]);
  const pairs = [
    ...['color-text', 'color-text-muted', 'color-accent', 'color-highlight'].map((t) => [t, 'color-bg', 4.5]), ...['color-text', 'color-text-muted', 'color-accent'].map((t) => [t, 'color-surface', 4.5]),
    ['color-cta-text', 'color-cta', 4.5], ['nodata-text', 'nodata-bg', 4.5], ['color-focus', 'color-bg', 3], ['color-focus', 'color-surface', 3], ['color-highlight', 'color-surface', 3], ...bins,
  ];
  for (const [name, theme] of Object.entries(loadThemes())) {
    for (const [fg, bg, min] of pairs) {
      assert.ok(css.includes(`var(--${fg})`), `--${fg} is not used by page.css`);
      const ratio = contrast(colorOf(theme, fg, '#000000'), colorOf(theme, bg, '#000000'));
      assert.ok(ratio >= min, `${name}: ${fg} on ${bg} is ${ratio.toFixed(2)}`);
    }
  }
});
