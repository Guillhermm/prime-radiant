import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOOTER, GROUP_IDS, VIEW_ICONS, heroModel, tabsModel, nextTabIndex, viewTitle } from './app-shell.js';
import { ICON_NAMES } from './icons.js';
import { VIEWS } from '../views.js';

test('disabled views are absent from the tabs', () => {
  const off = VIEWS.map((v) => ({ ...v, enabled: v.id !== 'live' }));
  assert.deepEqual(tabsModel(off, 'calendar').map((t) => [t.id, t.selected]), [['calendar', true], ['sensors', false], ['anomalies', false], ['hindcast', false]]);
  assert.deepEqual(tabsModel(VIEWS, 'sensors').map((t) => [t.id, t.selected]), [['calendar', false], ['sensors', true], ['anomalies', false], ['hindcast', false], ['live', false]]);
});

test('tab keys wrap and ignore others', () => {
  assert.equal(nextTabIndex('ArrowRight', 1, 2), 0);
  assert.equal(nextTabIndex('ArrowLeft', 0, 2), 1);
  assert.equal(nextTabIndex('Home', 1, 3), 0);
  assert.equal(nextTabIndex('End', 0, 3), 2);
  assert.equal(nextTabIndex('a', 0, 2), null);
  assert.equal(nextTabIndex('Home', 0, 0), null);
});

test('title names the view', () => {
  assert.equal(viewTitle(VIEWS, 'calendar'), 'Calendar - Prime Radiant');
  assert.equal(viewTitle(VIEWS, 'live'), 'Live - Prime Radiant');
  assert.equal(viewTitle(VIEWS, 'nope'), 'Prime Radiant');
});

test('the shell has a result group for every view', () => {
  assert.deepEqual(GROUP_IDS, VIEWS.map((v) => v.id));
});

test('hero names the matching example area and the period', () => {
  const presets = [{ id: 'p', label: 'Pantanal', bbox: [-58, -20, -55, -17] }];
  const h = heroModel({ view: 'calendar', bbox: [-58, -20, -55, -17], from: '2012-01', to: null }, { presets, span: { from: '2000-11', to: '2025-12' } });
  assert.deepEqual(h, { eyebrow: 'Burning activity calendar', title: 'Pantanal', subtitle: 'Fire-cell-days per month, 2012-01 to 2025-12.' });
});

test('the area\'s own name wins over the example label', () => {
  const presets = [{ id: 'p', label: 'Pantanal', bbox: [-58, -20, -55, -17] }];
  assert.equal(heroModel({ view: 'calendar', bbox: [-58, -20, -55, -17], name: 'My ranch' }, { presets }).title, 'My ranch');
  assert.equal(heroModel({ view: 'calendar', bbox: [1, 2, 3, 4], name: 'My ranch' }).title, 'My ranch');
  assert.equal(heroModel({ view: 'calendar', bbox: null, name: 'My ranch' }).title, 'Choose an area');
});

test('hero falls back to a custom area and to a prompt without an area', () => {
  assert.equal(heroModel({ view: 'live', bbox: [1, 2, 3, 4] }, { presets: [] }).title, 'Custom area');
  assert.equal(heroModel({ view: 'sensors', bbox: [1, 2, 3, 4] }, { synthetic: true }).eyebrow, 'Sensors · two records, one series · Synthetic data');
  assert.equal(heroModel({ view: 'anomalies', bbox: [1, 2, 3, 4] }).eyebrow, 'Anomalies · each month against its own history');
  assert.equal(heroModel({ view: 'hindcast', bbox: [1, 2, 3, 4] }, { synthetic: true }).eyebrow, 'Outlook · real FIRMS data', 'the outlook is real data, never tagged synthetic');
  const none = heroModel({ view: 'calendar', bbox: null });
  assert.equal(none.title, 'Choose an area');
  assert.match(none.subtitle, /example area/);
});

test('footer names the authors with accents, the Apache-2.0 notice and the three attributions, never "all rights reserved"', () => {
  assert.deepEqual(FOOTER.authors.map((a) => a.name), ['Guilherme Almeida Zeni', 'Kauê Melo']);
  assert.deepEqual(FOOTER.authors.map((a) => a.href), ['https://github.com/Guillhermm', 'https://github.com/kauemelo01']);
  assert.match(FOOTER.rights, /^© 2026 .*Apache-2\.0\.$/);
  assert.doesNotMatch(JSON.stringify(FOOTER), /all rights reserved/i);
  assert.equal(FOOTER.attributions.length, 3);
  assert.ok(FOOTER.links.some((l) => l.text === 'Cite (DOI)' && l.href === 'https://doi.org/10.5281/zenodo.25025957'));
  assert.ok(FOOTER.attributions.some((a) => a.includes('OpenStreetMap contributors')));
  assert.ok(FOOTER.attributions.some((a) => a.includes('Natural Earth (public domain)')));
  assert.doesNotMatch(JSON.stringify(FOOTER.attributions), /Details in NOTICE/, 'NOTICE is not deployed: it is a GitHub link');
  const hrefs = FOOTER.links.map((l) => l.href);
  for (const f of ['', '/blob/main/NOTICE', '/blob/main/docs/method.md']) assert.ok(hrefs.includes(`https://github.com/Guillhermm/prime-radiant${f}`));
});

test('Home and every view have a bottom-bar icon, and the footer links are https', () => {
  assert.ok(['home', ...VIEWS.map((v) => v.id)].every((id) => ICON_NAMES.includes(VIEW_ICONS[id])));
  assert.ok(FOOTER.links.every((l) => l.href.startsWith('https://')));
  assert.match(FOOTER.tagline, /MODIS since 2000 and VIIRS since 2012/);
});

test('draw buttons use the rectangle with a pencil, the area chip a dashed rectangle', () => {
  assert.ok(ICON_NAMES.includes('drawArea') && ICON_NAMES.includes('areaDashed'));
  assert.ok(!ICON_NAMES.includes('area'), 'the old pentagon is gone');
});

test('hero for a region: its name from the data, "Region" until it arrives, never the id', () => {
  assert.equal(heroModel({ view: 'calendar', bbox: [-61.6, -18, -50.2, -7.4], region: 'BR-MT', name: 'Mato Grosso, Brazil' }).title, 'Mato Grosso, Brazil');
  const loading = heroModel({ view: 'calendar', bbox: null, region: 'BR-MT', name: null, from: '2001-01', to: '2002-01' });
  assert.equal(loading.title, 'Region');
  assert.match(loading.subtitle, /^Fire-cell-days per month/);
});
