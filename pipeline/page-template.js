/**
 * HTML of the fire pages (pipeline/pages.js). The input is pageModel's object (its shape is documented
 * there) plus an optional `shareImage`: true when share.png was written beside the page
 * (pipeline/page-image.js), else the tags name the site's /og-image.png. Nothing is computed here: the
 * page prints what the model carries. Every interpolated string goes through esc(). No script but the
 * JSON-LD data block, and no inline style: the CSP is script-src and style-src 'self'. The spec is
 * docs/ux.md section 12; the styles are web/styles/page.css.
 */
import { METHOD_URL, SOFTWARE_DOI_URL } from '../core/citation.js';
import { BINS } from '../web/src/bins.js';
import { feedbackUrl } from '../web/src/components/feedback-link.js';
import { MONTH_ABBR, MONTH_NAMES, abbreviateCount, formatCount } from '../web/src/format.js';

const SITE = 'https://primeradiant.zenus.systems';
/** First year of VIIRS S-NPP: earlier values are MODIS estimates. */
const VIIRS_FROM = 2012;
/** Longest meta description before a search result cuts it. */
export const DESCRIPTION_MAX = 155;

export const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// --- words ---

// A positive estimate that rounds to 0 is never printed as 0: 0 means none detected.
const orUnderOne = (format) => (v) => (v > 0 && v < 0.5 ? '<1' : format(v));
/** A count as the app prints it. */
export const count = orUnderOne(formatCount);
const short = orUnderOne(abbreviateCount);
const cellDays = (v) => `${count(v)} fire-cell-${count(v) === '1' ? 'day' : 'days'}`;

const and = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const monthYear = (m) => `${MONTH_NAMES[m.month - 1]} ${m.year}`;

// Country names of overview.json that take an article in a sentence.
const ARTICLE = /^(Comoros|Gambia|Maldives|Netherlands|Philippines|Seychelles|Bahamas|Gaza Strip|West Bank|Caribbean Netherlands|United .*|Federated .*|.*Republic( of .*)?|.* Islands)$/;
/** A country's name as it reads in a sentence. */
export const inSentence = (name) => (ARTICLE.test(name) ? `the ${name}` : name);
const placeOf = (model) => (model.country ? model.name : inSentence(model.name));

/**
 * What the usual year supports saying (gate V13), for the page and the share image. kind: 'peak' (the
 * model calls the peak stable, one to three months tied), 'unstable' (a top median, but no month stands
 * out from year to year), 'zero' (every monthly median is 0), 'short' (not enough history).
 */
export const seasonOf = ({ peak, peakMonths: peaks, typical, everyMonthlyMedianZero }) => {
  if (everyMonthlyMedianZero) return { kind: 'zero', peaks: [], median: 0 };
  if (!peaks.length) return { kind: 'short', peaks: [], median: null };
  if (!peak.stable || peaks.length > 3) return { kind: 'unstable', peaks: [], median: null };
  return { kind: 'peak', peaks, median: typical[peaks[0] - 1].median };
};

/** The years behind the medians of `typical`, or of the listed months only: {from, to, text}, null without a median. */
export const medianSpan = (typical, months = null) => {
  const known = typical.filter((t) => t.median !== null && (!months || months.includes(t.month)));
  if (!known.length) return null;
  const [from, to] = [Math.min(...known.map((t) => t.from)), Math.max(...known.map((t) => t.to))];
  return { from, to, text: from === to ? String(from) : `${from}–${to}` };
};

const NO_MONTH = 'No single month stands out from year to year';

/** Third line of the share image, and the start of its alternative text. */
export const shareLine = (model) => {
  const { kind, peaks } = seasonOf(model);
  if (kind === 'peak') return `Fire usually peaks around ${and(peaks.map((p) => (peaks.length > 2 ? MONTH_ABBR : MONTH_NAMES)[p - 1]))}`;
  if (kind === 'unstable') return NO_MONTH;
  if (kind === 'zero') return 'Every monthly median is 0';
  return 'Every month of the record';
};

// The table's highest month. Months that print the same number are tied: none is named then.
const mostLine = (months) => {
  const top = Math.max(0, ...months.map((m) => m.value ?? 0));
  if (top === 0) return [];
  const tied = months.filter((m) => m.value !== null && count(m.value) === count(top));
  return [tied.length === 1 ? `The month with the most was ${monthYear(tied[0])}, with ${count(top)}.` : `The most in any month was ${count(top)}.`];
};

const peakClause = (place, peaks, b = String) => `Fire detections in ${place} usually peak around ${and(peaks.map((p) => b(MONTH_NAMES[p - 1])))}`;

/** The answer as sentences; `e` escapes data and `b` marks the key words (both do nothing in plain text). */
const answerOf = (model, e = String, b = String) => {
  const place = e(placeOf(model));
  const { kind, peaks, median } = seasonOf(model);
  const { show, years } = model.busiestYear;
  const out = {
    peak: () => [`${peakClause(place, peaks, b)}, with a ${e(medianSpan(model.typical, peaks).text)} median of ${e(cellDays(median))}${peaks.length > 1 ? ' each' : ''}.`],
    unstable: () => [`${NO_MONTH} in ${place}.`],
    zero: () => [`Every monthly median in ${place} is 0.`, ...mostLine(model.months).map(e)],
    short: () => [`There is not enough history to name the usual fire months of ${place}.`],
  }[kind]();
  if (show) out.push(`The busiest year since VIIRS began in 2012 was ${b(e(years[0]))}.`);
  return out;
};

/** As many whole sentences as fit; the first one always, cut at a word when it is too long itself. */
export const describe = (sentences, max = DESCRIPTION_MAX) => {
  let out = sentences[0];
  if (out.length > max) return `${out.slice(0, max - 1).replace(/[\s,]+\S*$/, '')}…`;
  for (const s of sentences.slice(1)) {
    if (`${out} ${s}`.length > max) break;
    out = `${out} ${s}`;
  }
  return out;
};

// A long name can push the full answer over the limit: the peak alone is still a whole sentence.
const descriptionOf = (model, period) => {
  const [head, ...rest] = answerOf(model);
  const { kind, peaks } = seasonOf(model);
  return describe([kind === 'peak' && head.length > DESCRIPTION_MAX ? `${peakClause(placeOf(model), peaks)}.` : head, ...rest, period]);
};

// --- document ---

// The fonts are preloaded because a late swap rewraps the answer and moves what is below it.
const layout = ({ path, title, description, crumbs = [], image = null, body }) => {
  const url = `${SITE}${path}`;
  const img = image ?? { url: `${SITE}/og-image.png`, alt: 'Prime Radiant flame mark on a dark background: fire history, one calendar. MODIS and VIIRS, harmonized.' };
  const page = { '@context': 'https://schema.org', '@type': 'WebPage', name: title, description, url, image: img.url, inLanguage: 'en', isPartOf: { '@type': 'WebSite', name: 'Prime Radiant', url: `${SITE}/` } };
  if (crumbs.length) page.breadcrumb = { '@type': 'BreadcrumbList', itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: `${SITE}${c.path}` })) };
  // "<" is escaped so no name can close the script element.
  const ld = JSON.stringify(page).replace(/</g, '\\u003c');
  const meta = (attr, key, value) => `<meta ${attr}="${key}" content="${esc(value)}">`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${meta('name', 'description', description)}
<link rel="canonical" href="${esc(url)}">
${meta('property', 'og:type', 'website')}
${meta('property', 'og:site_name', 'Prime Radiant')}
${meta('property', 'og:url', url)}
${meta('property', 'og:title', title)}
${meta('property', 'og:description', description)}
${meta('property', 'og:image', img.url)}
${meta('property', 'og:image:width', 1200)}
${meta('property', 'og:image:height', 630)}
${meta('property', 'og:image:alt', img.alt)}
${meta('property', 'og:locale', 'en_US')}
${meta('name', 'twitter:card', 'summary_large_image')}
${meta('name', 'twitter:title', title)}
${meta('name', 'twitter:description', description)}
${meta('name', 'twitter:image', img.url)}
${meta('name', 'twitter:image:alt', img.alt)}
<script type="application/ld+json">${ld}</script>
<link rel="icon" href="/icons/mark.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<meta name="theme-color" content="#0c0d17" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#eef1f8" media="(prefers-color-scheme: light)">
${[400, 500, 600, 700].map((w) => `<link rel="preload" href="/fonts/fira-sans-latin-${w}-normal.woff2" as="font" type="font/woff2" crossorigin>`).join('\n')}
<link rel="stylesheet" href="/styles/tokens.css">
<link rel="stylesheet" href="/styles/page.css">
</head>
<body>
<div class="fp">
<header class="top"><a class="brand" href="/"><img src="/icons/mark.svg" alt="" width="19" height="28">Prime Radiant</a><a class="find" href="/">Find another place</a></header>
${body}
</div>
</body>
</html>
`;
};

const footer = ({ path, dataVersion, built = null }) => `<footer class="foot">
<p>Fire data: NASA FIRMS (LANCE, ESDIS), provided as is. Boundaries: Natural Earth. ${built ? `${esc(built)} ` : ''}Data version ${esc(dataVersion)}.</p>
<p class="foot-links"><a href="${esc(METHOD_URL)}">Method</a> <a href="${esc(SOFTWARE_DOI_URL)}">Cite</a> <a href="${esc(feedbackUrl({ page: `${SITE}${path}`, dataVersion }))}">Report a problem with this page</a></p>
</footer>`;

const TAG = '<span class="tag">Preview</span>';
const byName = (a, b) => a.name.localeCompare(b.name, 'en');
const links = (items) => `<ul class="links">${[...items].sort(byName).map((x) => `<li>${x.home ? `<span>${esc(x.name)}</span>` : `<a href="${esc(x.path ?? x.appLink)}">${esc(x.name)}</a>`}</li>`).join('')}</ul>`;

// --- parts ---

// The tag stays on the line of the label's last word.
const fact = (dt, dd, small, preview = false) => `<div><dt>${preview ? dt.replace(/\S+$/, (w) => `<span class="keep">${w} ${TAG}</span>`) : dt}</dt><dd>${dd}${small ? `<small>${small}</small>` : ''}</dd></div>`;

const latestFact = (l) => {
  const month = MONTH_NAMES[l.month - 1];
  const marks = [l.partial && 'partial', l.provisional && 'provisional'].filter(Boolean);
  const dt = esc([monthYear(l), ...marks].join(', '));
  if (l.value === null) return fact(dt, 'No comparable data');
  let small = 'not enough history for a median';
  if (l.comparable && l.compare) small = `${esc(l.compare.text)}${l.compare.kind === 'ratio' ? ' the median' : ''} of ${esc(count(l.median))}`;
  else if (l.median !== null) small = `${l.value === 0 ? 'none detected; ' : ''}usual ${month}:\u00a0${esc(count(l.median))}`;
  return fact(dt, esc(count(l.value)), small, l.median !== null);
};

const peakFact = ({ kind, peaks, median }, typical) => (kind === 'peak' ? fact('Peak month', esc(and(peaks.map((p) => MONTH_NAMES[p - 1]))), `${esc(medianSpan(typical, peaks).text)} median ${esc(count(median))}${peaks.length > 1 ? ' each' : ''}`, true) : '');

const yearFact = (years) => {
  const y = years.find((x) => !x.partial && x.total !== null);
  return y ? fact(`${esc(y.year)}, whole year`, esc(count(y.total)), `fire-cell-${count(y.total) === '1' ? 'day' : 'days'}`) : '';
};

const swap = (full, compact) => (full === compact ? esc(full) : `<span class="l">${esc(full)}</span><span class="s" aria-hidden="true">${esc(compact)}</span>`);

// One drawing for every width: x in percent and the text in rem, so the labels never shrink with it.
const PLOT = { top: 11, base: 88 };
const pct = (v) => `${Number(v.toFixed(2))}%`;
/** The months to highlight: those that print the peak's median, so two equal labels never differ in color. */
export const peakBars = (model) => {
  const { kind, median } = seasonOf(model);
  return kind === 'peak' ? model.typical.filter((t) => t.median !== null && count(t.median) === count(median)).map((t) => t.month) : [];
};

const usualYear = (model, season) => {
  const max = Math.max(0, ...model.typical.map((t) => t.median ?? 0));
  if (max === 0) return `<p class="none">${season.kind === 'short' ? 'Not enough history for the usual year.' : 'Every monthly median is 0.'}</p>`;
  const step = 100 / 12;
  const lit = peakBars(model);
  const text = model.typical.map((t, i) => `${MONTH_NAMES[i]} ${t.median === null ? 'not enough history' : count(t.median)}`).join(', ');
  const label = (full, compact) => (full === compact ? esc(full) : `<tspan class="l">${esc(full)}</tspan><tspan class="s">${esc(compact)}</tspan>`);
  const bars = model.typical.map(({ median }, i) => {
    const h = median === null ? 0 : (median / max) * (PLOT.base - PLOT.top);
    const x = pct(step * (i + 0.5));
    return `${h ? `<rect class="${lit.includes(i + 1) ? 'pk' : 'b'}" x="${pct(step * (i + 0.12))}" y="${pct(PLOT.base - h)}" width="${pct(step * 0.76)}" height="${pct(h)}" rx="3"/>` : ''
    }<text x="${x}" y="${pct(PLOT.base - h)}" dy="-.5em">${median === null ? '–' : label(count(median), short(median))}</text><text class="m" x="${x}" y="100%" dy="-.4em">${label(MONTH_ABBR[i], MONTH_ABBR[i][0])}</text>`;
  }).join('');
  return `<div class="scroll"><svg class="season" role="img" aria-label="${esc(`Median fire-cell-days per calendar month: ${text}.`)}">${bars}<line class="ax" x1="0" x2="100%" y1="${PLOT.base}%" y2="${PLOT.base}%"/></svg></div>`;
};

const NO_DATA = '<span aria-hidden="true">–</span><span class="vh">No comparable data</span>';
const monthTable = ({ months, years }) => {
  const by = new Map(months.map((m) => [`${m.year}-${m.month}`, m]));
  // A month that is not in the model is outside the record: an empty cell.
  const cell = (m) => {
    if (!m) return '<td></td>';
    if (m.value === null) return `<td class="cn">${NO_DATA}</td>`;
    return `<td class="c${esc(m.bin)}">${swap(count(m.value), short(m.value))}${m.provisional ? '<i>*</i>' : ''}</td>`;
  };
  const total = (y) => (y.total === null ? NO_DATA : `${swap(count(y.total), short(y.total))}${y.partial ? '†' : ''}`);
  return `<div class="scroll" role="region" aria-labelledby="months" tabindex="0"><table class="cal" aria-labelledby="months">
<thead><tr><th scope="col"><span class="l">Year</span></th>${MONTH_ABBR.map((m) => `<th scope="col">${swap(m, m[0])}</th>`).join('')}<th scope="col" class="yt">Total</th></tr></thead>
<tbody>
${years.map((y) => `<tr><th scope="row">${esc(y.year)}</th>${MONTH_ABBR.map((_, i) => cell(by.get(`${y.year}-${i + 1}`))).join('')}<td class="yt">${total(y)}</td></tr>`).join('\n')}
</tbody></table></div>`;
};

const LEGEND = `<ul class="key"><li>Fire-cell-days per 1,000 km²:</li>${BINS.map((b) => `<li><i class="c${b.id}"></i>${esc(b.label)}</li>`).join('')}<li><i class="cn"></i>– No comparable data</li></ul>`;

// The estimate caveat says more than the plain line, and the near-real-time one names a mark of the app.
const readLines = ({ notes, caveats }) => {
  const triggered = caveats.triggered.filter((c) => c.id !== 'nrt');
  const estimate = triggered.some((c) => c.id === 'estimate');
  return [
    ...[notes.zero, estimate ? null : notes.estimated, notes.provisional, notes.staticSources].filter(Boolean).map((n) => `<li>${esc(n)}</li>`),
    ...triggered.map((c) => `<li><strong>${esc(c.short)}</strong> ${esc(c.text)}</li>`),
  ].join('');
};

const places = (model) => {
  if (model.country) return model.siblings.length ? `<section class="card"><h2>Elsewhere in ${esc(inSentence(model.country.name))}</h2>${links(model.siblings)}</section>` : '';
  if (!model.children.length && !model.small.length) return '';
  return `<section class="card"><h2>States and provinces</h2>${model.children.length ? links(model.children) : ''}${model.small.length ? `<h3>Too small for a page: these open in the app</h3>${links(model.small)}` : ''}</section>`;
};

// --- pages ---

export const renderPage = (model) => {
  const { name, country, record, path, notes } = model;
  const place = country ? `${name}, ${country.name}` : name;
  const [from, to] = [record.from, record.to].map((ym) => ym.slice(0, 4));
  const [first, last] = [record.from, record.to].map((ym) => monthYear({ year: ym.slice(0, 4), month: Number(ym.slice(5)) }));
  const season = seasonOf(model);
  const span = medianSpan(model.typical);
  const stable = season.kind === 'peak';
  // No area link when the app has no box for the place: its home would not show it.
  const linked = Boolean(model.appLink?.href) && !model.appLink.home;
  const open = (cls = '') => `<a class="btn-primary${cls}" href="${esc(model.appLink.href)}">Open ${esc(placeOf(model))} in the app</a>`;
  const crumbs = [{ name: 'Fire history', path: '/fires/' }, ...(country ? [{ name: country.name, path: country.path }] : [])];
  const body = `<main>
<nav class="crumb" aria-label="Breadcrumb">${crumbs.map((c) => `<a href="${esc(c.path)}">${esc(c.name)}</a>`).join(' <span aria-hidden="true">/</span> ')}</nav>
<h1>${stable ? `When does ${esc(placeOf(model))} burn?` : `Fire record of ${esc(placeOf(model))}`}</h1>
<p class="answer">${answerOf(model, esc, (w) => `<b>${w}</b>`).join(' ')}</p>
<p class="unit">${esc(notes.notFires)}</p>
${model.basis ? `<p class="unit">Total of all states and provinces${model.basis.statesDoNotSum ? ', drawn with 0.1° squares and computed as one area, so the state pages do not add up to it exactly' : ' drawn with 0.1° squares'}. Some coastal squares are left out.</p>\n` : ''}${linked ? `<div class="cta">${open()}<p>${model.appLink.approximate ? `Opens a box around ${esc(placeOf(model))}, so its totals differ from this page.` : 'Compare sensors, see this month so far, export the numbers.'}</p></div>\n` : ''}<dl class="facts">${model.latest ? latestFact(model.latest) : ''}${peakFact(season, model.typical)}${yearFact(model.years)}</dl>
<section class="card"><h2>The usual year ${TAG}</h2><p class="sub">Median fire-cell-days in each month${span ? `, ${esc(span.text)}` : ''}.${span && span.from < VIIRS_FROM ? ` Estimated from MODIS before ${VIIRS_FROM}.` : ''}</p>${usualYear(model, season)}</section>
<section class="card"><h2 id="months">Every month since ${esc(from)}</h2><p class="sub">Fire-cell-days. Newest year on top.</p>${monthTable(model)}
${LEGEND}<p class="sub marks">* provisional, may change. † part of the year only. Before 2012, estimated from MODIS.</p>${linked ? open(' again') : ''}</section>
<section class="card"><h2>Before you use these numbers</h2><ul class="read">${readLines(model)}</ul></section>
${places(model)}
</main>
${footer({ path, dataVersion: model.dataVersion, built: notes.built })}`;
  return layout({
    path, body, crumbs: [...crumbs, { name, path }],
    title: `${place} fire ${stable ? 'season and history' : 'history'}, ${from}–${to} | Prime Radiant`,
    description: descriptionOf(model, `Every month from ${first} to ${last}, from NASA MODIS and VIIRS satellites.`),
    image: model.shareImage ? { url: `${SITE}${path}share.png`, alt: `${place}: ${shareLine(model)}. Median fire-cell-days per month${span ? `, ${span.from} to ${span.to}` : ''}.` } : null,
  });
};

/** /fires/: {path, dataVersion, countries: [{name, path}]} */
export const renderIndex = ({ path, dataVersion, countries }) => {
  const answer = 'Pick a country to see when it usually burns and every month of its satellite fire record since 2000.';
  return layout({
    path, title: 'Fire season and history by country, state and province | Prime Radiant', description: answer,
    body: `<main class="index">
<h1>Fire history by country</h1>
<p class="answer">${answer}</p>
<p class="unit">Each country page lists its states and provinces. Data: NASA FIRMS, from the MODIS and VIIRS satellites.</p>
<section class="card"><h2>Countries</h2>${links(countries)}</section>
</main>
${footer({ path, dataVersion })}`,
  });
};
