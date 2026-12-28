import { NAME_MAX, validateBbox } from './state.js';

// Name suggestions for the area form, from places.json (docs/data.md). Matching ignores case
// and accents, on the name and every alternate name.

export const SUGGEST_LIMIT = 8;
const KIND_ORDER = { region: 0, state: 1, country: 2 };
/** On Home a country or a state is likelier meant than a plateau of the same name. */
export const HOME_ORDER = { country: 0, state: 1, region: 2 };
const KIND_LABEL = { region: 'Region', state: 'State or province', country: 'Country' };
const RANK = { exact: 0, prefix: 1, word: 2 };

/** Lowercase without diacritics: "São Paulo" -> "sao paulo". */
export const fold = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const withKeys = (e) => ({ ...e, keys: [e.name, ...(e.alt ?? [])].map(fold) });

const WORD_EDGE = /[^\p{L}\p{N}]/u;

/** How `key` (folded) matches `q` (folded): 'exact', 'prefix', 'word' (a later word starts with it) or null. */
export const matchKind = (key, q) => {
  if (!q) return null;
  if (key === q) return 'exact';
  if (key.startsWith(q)) return 'prefix';
  for (let i = key.indexOf(q, 1); i > 0; i = key.indexOf(q, i + 1)) {
    if (WORD_EDGE.test(key[i - 1])) return 'word';
  }
  return null;
};

/**
 * The searchable entries of a places file already checked with core's validatePlaces: each keeps
 * its folded keys, and entries whose bbox the app could not apply (west not below east) are left out.
 */
export const indexPlaces = (places) => (places?.entries ?? [])
  .filter((e) => validateBbox(e.bbox) === null)
  .map(withKeys);

/**
 * Country pages named unlike any places.json country, name or alternate, and that country's name there.
 * Caribbean Netherlands has none, so it is found by its own name alone.
 */
export const COUNTRY_ALIASES = {
  'Baykonur Cosmodrome': 'Baikonur',
  'Dhekelia Sovereign Base Area': 'Dhekelia',
  'Gaza Strip': 'Palestine',
  'Guinea Bissau': 'Guinea-Bissau',
  'Hong Kong S.A.R.': 'Hong Kong',
  'Macau S.A.R': 'Macao',
  Macedonia: 'North Macedonia',
  'Republic of Serbia': 'Serbia',
  Swaziland: 'eSwatini',
  'United Republic of Tanzania': 'Tanzania',
  'West Bank': 'Palestine',
};

/**
 * The places.json country a page's name stands for: the one with that name, else the only one with it
 * as an alternate name (case and accents ignored), else the one COUNTRY_ALIASES gives. Null without one.
 */
export const countryEntry = (name, countries) => {
  const exact = countries.find((e) => fold(e.name) === fold(name));
  if (exact) return exact;
  const alt = countries.filter((e) => (e.alt ?? []).some((a) => fold(a) === fold(name)));
  if (alt.length === 1) return alt[0];
  return countries.find((e) => e.name === COUNTRY_ALIASES[name]) ?? null;
};

const regionKey = (name, country) => `${name}|${country}`;

/**
 * The Home search's entries. Countries are the listed pages (fire-pages.js), each with its `path` and the
 * alternate names places.json has for it; a country never opens a box, which would count its neighbors'
 * fires under its name. A state whose name and country match exactly one of overview.regions gets
 * `region`, its id; other states (marked `box`) and the geographic regions keep their box, and are left out when it
 * crosses 180° or when they carry a country's name ("New Zealand", the islands).
 */
export const indexHome = (places, overview = null, countries = []) => {
  const entries = places?.entries ?? [];
  const known = entries.filter((e) => e.kind === 'country');
  const countryNames = new Set([
    ...known.flatMap((e) => [e.name, ...(e.alt ?? [])]),
    ...entries.filter((e) => e.kind === 'state').map((e) => e.country),
    ...countries.flatMap((c) => [c.name, ...(c.aliases ?? [])]),
  ].map(fold));
  const regions = new Map();
  for (const r of overview?.regions ?? []) {
    const k = regionKey(r.name, r.country);
    regions.set(k, regions.has(k) ? null : r.id);
  }
  const pages = countries.map(({ name, path, aliases = [] }) => {
    const e = [name, ...aliases].map((n) => countryEntry(n, known)).find(Boolean);
    return { name, alt: [...aliases, ...(e ? [e.name, ...(e.alt ?? [])] : [])], kind: 'country', country: null, path };
  });
  const areas = entries.filter((e) => e.kind !== 'country').map((e) => {
    const region = e.kind === 'state' ? regions.get(regionKey(e.name, e.country)) : null;
    if (region) return { ...e, region };
    return e.kind === 'state' ? { ...e, box: true } : e;
  }).filter((e) => e.region || (validateBbox(e.bbox) === null && !countryNames.has(fold(e.name))));
  return [...pages, ...areas].map(withKeys);
};

/**
 * The name of an area that is not the place itself: "Box around Aragatsotn, Armenia", "1° square in
 * Mato Grosso, Brazil". A link holds NAME_MAX characters, so a longer name drops its country rather
 * than being cut mid-word.
 */
export const nameOfPart = (prefix, state, country) => {
  const full = `${prefix} ${[state, country].filter(Boolean).join(', ')}`;
  return state && [...full].length > NAME_MAX ? `${prefix} ${state}` : full;
};

/** The area a state or region opens: its region's outline when it has one, else its box, a state's named as one. */
export const placeArea = (e) => (e.region
  ? { region: e.region, bbox: null, name: null }
  : { region: null, bbox: e.bbox, name: e.kind === 'state' ? nameOfPart('Box around', e.name, e.country) : e.name });

/**
 * Up to `limit` entries matching `query`, best first: exact, then prefix, then word start (the best
 * of the name and its alternates), ties broken by kind (`order`: region, state, country) and then by name.
 */
export const matchPlaces = (index, query, { limit = SUGGEST_LIMIT, order = KIND_ORDER } = {}) => {
  const q = fold(query).trim();
  if (!q) return [];
  const hits = [];
  for (const e of index) {
    let best = Infinity;
    for (const k of e.keys) {
      const m = matchKind(k, q);
      if (m) best = Math.min(best, RANK[m]);
    }
    if (best !== Infinity) hits.push({ e, best });
  }
  hits.sort((a, b) => a.best - b.best || order[a.e.kind] - order[b.e.kind] || a.e.name.localeCompare(b.e.name, 'en'));
  return hits.slice(0, limit).map((x) => x.e);
};

/** The option's second line: "State or province · Brazil", or the kind alone; a state the Home search opens as a box says so. */
export const placeSub = (e) => [KIND_LABEL[e.kind], e.country && e.country !== e.name ? e.country : null, e.box ? 'opens a box around it' : null].filter(Boolean).join(' · ');
