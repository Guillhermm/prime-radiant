import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validatePlaces } from '../../core/schema.js';
import { COUNTRY_ALIASES, HOME_ORDER, countryEntry, fold, indexHome, indexPlaces, matchKind, matchPlaces, placeArea, placeSub } from './place-search.js';

const entry = (name, kind, country, bbox, alt = []) => ({ name, alt, kind, country, bbox });
const PLACES = {
  schema: 1,
  source: { id: 'test', version: '1' },
  entries: [
    entry('Amazon basin', 'region', null, [-78.77, -20.13, -46.17, 4.82], ['Bacia do rio Amazonas']),
    entry('Amazonas', 'state', 'Brazil', [-73.82, -9.84, -56.31, 2.24]),
    entry('Brazil', 'country', 'Brazil', [-74, -34, -34, 5.3], ['Brasil']),
    entry('Mato Grosso', 'state', 'Brazil', [-61.6, -18.1, -50.2, -7.3]),
    entry('Mato Grosso do Sul', 'state', 'Brazil', [-58.2, -24.1, -50.9, -17.2]),
    entry('Pantanal', 'region', null, [-60.63, -21.4, -54.87, -15.58]),
    entry('Pará', 'state', 'Brazil', [-58.9, -9.9, -46.1, 2.6]),
    entry('Paraguay', 'country', 'Paraguay', [-62.7, -27.6, -54.3, -19.3]),
    entry('Paraná', 'state', 'Brazil', [-54.62, -26.71, -48.03, -22.52]),
    entry('Paraná', 'region', null, [-60, -34, -44, -15], ['Paraná Basin']),
    entry('São Paulo', 'state', 'Brazil', [-53.1, -25.3, -44.2, -19.8]),
    entry('Wraps the antimeridian', 'region', null, [179, -10, -179, -5]),
  ],
};
const index = indexPlaces(PLACES);
const names = (q, opts) => matchPlaces(index, q, opts).map((e) => `${e.name}/${e.kind}`);

test('the fixture is a valid places file', () => {
  assert.deepEqual(validatePlaces(PLACES), []);
});

test('fold drops case and accents', () => {
  assert.equal(fold('São PAULO'), 'sao paulo');
  assert.equal(fold('Pará'), 'para');
});

test('matchKind tells exact, prefix and word start apart, and ignores mid-word hits', () => {
  assert.equal(matchKind('para', 'para'), 'exact');
  assert.equal(matchKind('parana', 'para'), 'prefix');
  assert.equal(matchKind('mato grosso do sul', 'grosso'), 'word');
  assert.equal(matchKind('bacia do rio amazonas', 'amaz'), 'word');
  assert.equal(matchKind('amazonas', 'zonas'), null);
  assert.equal(matchKind('anything', ''), null);
});

test('matching is case- and accent-insensitive, on the name and the alternates', () => {
  assert.deepEqual(names('PANT'), ['Pantanal/region']);
  assert.deepEqual(names('sao p'), ['São Paulo/state']);
  assert.deepEqual(names('brasil'), ['Brazil/country']);
  assert.deepEqual(names('  pará '), ['Pará/state', 'Paraná/region', 'Paraná/state', 'Paraguay/country']);
});

test('ranking: exact, then prefix, then word start; ties by kind (region, state, country), then name', () => {
  assert.deepEqual(names('para'), ['Pará/state', 'Paraná/region', 'Paraná/state', 'Paraguay/country']);
  assert.deepEqual(names('amazon'), ['Amazon basin/region', 'Amazonas/state']);
  assert.deepEqual(names('grosso'), ['Mato Grosso/state', 'Mato Grosso do Sul/state']);
  assert.deepEqual(names('mato grosso'), ['Mato Grosso/state', 'Mato Grosso do Sul/state']);
  // "Basin" starts a word of an alternate name of Paraná and of the name of Amazon basin.
  assert.deepEqual(names('basin'), ['Amazon basin/region', 'Paraná/region']);
});

test('at most eight results, none for a blank query or no match', () => {
  const many = indexPlaces({ entries: Array.from({ length: 20 }, (_, i) => entry(`Area ${i}`, 'region', null, [0, 0, 1, 1])) });
  assert.equal(matchPlaces(many, 'area').length, 8);
  assert.equal(matchPlaces(many, 'area', { limit: 3 }).length, 3);
  assert.deepEqual(names(''), []);
  assert.deepEqual(names('   '), []);
  assert.deepEqual(names('zzz'), []);
});

test('entries the area form could not apply are not suggested', () => {
  assert.deepEqual(names('wraps'), []);
  assert.deepEqual(indexPlaces(null), []);
});

test('placeSub names the kind and the country', () => {
  assert.equal(placeSub(PLACES.entries[1]), 'State or province · Brazil');
  assert.equal(placeSub(PLACES.entries[5]), 'Region');
  assert.equal(placeSub(PLACES.entries[2]), 'Country');
});

const OVERVIEW = {
  regions: [
    { id: 'US-AK', name: 'Alaska', country: 'United States of America' },
    { id: 'BR-MT', name: 'Mato Grosso', country: 'Brazil' },
    { id: 'AR-B', name: 'Buenos Aires', country: 'Argentina' },
    { id: 'AR-C', name: 'Buenos Aires', country: 'Argentina' },
    { id: 'XX-PA', name: 'Pará', country: 'Elsewhere' },
  ],
};
const WORLD = {
  entries: [
    entry('United States of America', 'country', null, [172.47, 18.9, -66.97, 71.42], ['United States']),
    entry('New Zealand', 'country', null, [165.88, -52.61, -171.18, -8.54], ['Nova Zelândia']),
    entry('New Zealand', 'region', null, [165.71, -47.56, 178.94, -34.17]),
    entry('Dem. Rep. Congo', 'country', null, [12.21, -13.46, 31.29, 5.38], ['Democratic Republic of the Congo']),
    entry('Tanzania', 'country', null, [29.32, -11.74, 40.45, -0.98], ['Tanzânia']),
    entry('Guam', 'country', null, [144.6, 13.2, 145, 13.7]),
    entry('Guam', 'state', 'Guam', [144.6, 13.2, 145, 13.7]),
    entry('Alaska', 'state', 'United States of America', [172.47, 51.21, -129.98, 71.42]),
    entry('Alaska', 'region', null, [172.49, 51.37, -140.99, 71.41]),
    entry('Mato Grosso', 'state', 'Brazil', [-61.6, -18.1, -50.2, -7.3]),
    entry('Mato Grosso Plateau', 'region', null, [-60, -17, -51, -10]),
    entry('Pará', 'state', 'Brazil', [-58.9, -9.9, -46.1, 2.6]),
    entry('Buenos Aires', 'state', 'Argentina', [-63.4, -41, -56.7, -33.3]),
    entry('Eastern', 'state', 'Fiji', [177.95, -20.68, -178.21, -17.14]),
  ],
};
const PAGES = [['United States of America', 'united-states-of-america'], ['New Zealand', 'new-zealand'], ['Democratic Republic of the Congo', 'democratic-republic-of-the-congo'], ['United Republic of Tanzania', 'united-republic-of-tanzania'], ['Caribbean Netherlands', 'caribbean-netherlands']]
  .map(([name, slug]) => ({ name, path: `/fires/${slug}/` }));
const home = (q, pages = PAGES, overview = OVERVIEW) => matchPlaces(indexHome(WORLD, overview, pages), q, { order: HOME_ORDER });
const areaOf = (q, overview) => { const [e] = home(q, PAGES, overview); return e ? placeArea(e) : null; };

test('Home: a listed country goes to its page, found by its page name or any name places.json has for it', () => {
  assert.equal(home('united states')[0].path, '/fires/united-states-of-america/');
  assert.equal(home('nova zel')[0].path, '/fires/new-zealand/');
  assert.equal(home('dem. rep')[0].name, 'Democratic Republic of the Congo');
  assert.equal(home('tanzania')[0].path, '/fires/united-republic-of-tanzania/');
  assert.equal(home('caribbean')[0].path, '/fires/caribbean-netherlands/', 'with no places.json country');
  assert.ok(home('united states')[0].bbox === undefined, 'a country carries no box');
});

test('Home: without the list no country is offered, nor a box under a country\'s name', () => {
  for (const q of ['united states', 'new zealand', 'tanzania', 'guam']) assert.deepEqual(home(q, []), [], q);
  assert.equal(home('guam').length, 0, 'an unlisted country stays out when others are listed');
  assert.equal(home('mato', [])[0].region, 'BR-MT', 'states still are');
});

test('Home ranking: on equal matches country, then state, then region; the area form keeps its own', () => {
  assert.deepEqual(home('new zealand').map((e) => e.kind), ['country']);
  assert.deepEqual(home('mato').map((e) => e.name), ['Mato Grosso', 'Mato Grosso Plateau']);
  assert.deepEqual(matchPlaces(indexPlaces(WORLD), 'mato').map((e) => e.name), ['Mato Grosso Plateau', 'Mato Grosso']);
  const tie = indexHome({ entries: [entry('Zed', 'region', null, [0, 0, 1, 1]), entry('Zed', 'state', 'Brazil', [0, 0, 1, 1])] }, null, [{ name: 'Zed land', path: '/fires/zed-land/' }]);
  assert.deepEqual(matchPlaces(tie, 'ze', { order: HOME_ORDER }).map((e) => e.kind), ['country', 'state', 'region']);
});

test('countryEntry: the exact name, else one alternate name, else the alias table, never a near match', () => {
  const list = [entry('Åland', 'country', null, []), entry('Tanzania', 'country', null, []), entry('Congo', 'country', null, [], ['Republic of the Congo']), entry('A', 'country', null, [], ['Twin']), entry('B', 'country', null, [], ['Twin'])];
  assert.equal(countryEntry('Aland', list).name, 'Åland');
  assert.equal(countryEntry('Republic of the Congo', list).name, 'Congo');
  assert.equal(countryEntry('United Republic of Tanzania', list).name, 'Tanzania');
  assert.equal(countryEntry('Twin', list), null, 'two candidates are no match');
  assert.equal(countryEntry('Tanzani', list), null);
});

test('Home: the Natural Earth gazetteer resolves every country its states name, by name, alternate or alias, but one', () => {
  const { entries } = JSON.parse(readFileSync(new URL('../../pipeline/domain/ne-gazetteer.json', import.meta.url)));
  const known = entries.filter((e) => e.kind === 'country');
  const names = [...new Set(entries.filter((e) => e.kind === 'state').map((e) => e.country))];
  assert.deepEqual(names.filter((n) => !countryEntry(n, known)), ['Caribbean Netherlands']);
  for (const [page, name] of Object.entries(COUNTRY_ALIASES)) assert.ok(names.includes(page) && known.some((e) => e.name === name), page);
});

test('a state opens its region when name and country match exactly one, even with a box across 180°', () => {
  assert.deepEqual(areaOf('mato'), { region: 'BR-MT', bbox: null, name: null });
  assert.deepEqual(areaOf('alaska'), { region: 'US-AK', bbox: null, name: null });
  assert.equal(home('alaska').length, 1, 'the region of the same name has no usable box');
});

test('a state with no region, two, or one in another country opens its box, named with its country; not across 180°', () => {
  assert.deepEqual(areaOf('buenos'), { region: null, bbox: [-63.4, -41, -56.7, -33.3], name: 'Box around Buenos Aires, Argentina' });
  assert.deepEqual(areaOf('para'), { region: null, bbox: [-58.9, -9.9, -46.1, 2.6], name: 'Box around Pará, Brazil' });
  assert.equal(areaOf('mato', null).region, null);
  assert.equal(areaOf('eastern'), null);
});

test('Home: a state that opens as a box says so on its second line; the area form does not', () => {
  assert.equal(placeSub(home('buenos')[0]), 'State or province · Argentina · opens a box around it');
  assert.equal(placeSub(home('mato grosso')[0]), 'State or province · Brazil');
  assert.equal(placeSub(matchPlaces(indexPlaces(WORLD), 'buenos')[0]), 'State or province · Argentina');
});

test('a country page is found by its aliases, and no box carries an old name', () => {
  const index = indexHome({ entries: [{ name: 'Swaziland', kind: 'region', bbox: [31, -27, 32, -26] }] }, null, [{ name: 'Eswatini', path: '/fires/eswatini/', aliases: ['Swaziland'] }]);
  for (const q of ['swazi', 'eswa']) assert.deepEqual(matchPlaces(index, q).map((e) => e.path), ['/fires/eswatini/'], q);
});
