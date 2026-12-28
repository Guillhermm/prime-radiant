import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_SKILL_MEDIAN } from '../../../pipeline/outlook.js';
import { BANNED } from '../outlook-copy.js';
import { LOW_COUNT, LOW_MEDIAN, squareCaveats, areaSquares, areaSummary, binOf, cardModel, chanceBin, noSkillKeyOf, outlookMap, outcomeOf, outlookTable, nextSteps, viewHref, pctOf, squareLine, tilesExtent, frameOf } from './outlook-view.js';

const sq = (w, s, p, extra = {}) => ({ key: `${w},${s}`, w, s, p, noSkill: false, median: 10, ...extra });
const month = (target, checked, list) => ({
  target, checked, basedOn: checked ? '2025-11-30' : '2025-12-31', trainedTo: '2020-12', archiveEnd: '2025-12',
  baseRate: checked ? 0.4512 : null, summary: checked ? { brier: 0.2192, shareAbove: 0.3474, half: 202, halfAbove: 110 } : null,
  squares: new Map(list.map((q) => [q.key, q])),
});
const dec = month('2025-12', true, [
  sq(-48, -10, 0.62, { observed: true, value: 19, median: 14 }),
  sq(-47, -10, 0.3, { observed: true, value: 30, median: 14 }),
  sq(-48, -11, 0.5, { observed: false, value: 2, median: 14 }),
  sq(-47, -11, 0.7, { observed: true, value: 15, median: 14 }),
  sq(-60, -20, 0.2, { noSkill: true, observed: true, value: 2, median: 1 }),
]);
const jan = month('2026-01', false, [sq(-48, -10, 0.41), sq(-47, -10, 0.66), sq(-46, -10, 0.58), sq(-47, -11, 0.2, { noSkill: true, median: 0 })]);
const model = outlookMap([dec, jan]);
const track = { bss: 0.0604, ci: [0.0454, 0.0772], from: '2022', to: '2025', trainedTo: '2020' };
const tocantins = { bbox: [-48, -11, -46, -9], name: 'Tocantins' };

const strings = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);

test('bins use the whole percent; 46-54% is the even-chance band', () => {
  assert.equal(pctOf(0.549), 55);
  assert.deepEqual([34, 35, 45, 46, 54, 55, 64, 65].map(chanceBin), ['ol-b2', 'ol-b1', 'ol-b1', 'ol-0', 'ol-0', 'ol-a1', 'ol-a1', 'ol-a2']);
});

test('outcome: with or against the lean, no lean, too close to call, no skill, missing', () => {
  assert.equal(outcomeOf(sq(0, 0, 0.62, { observed: true, value: 19, median: 14 })), 'with');
  assert.equal(outcomeOf(sq(0, 0, 0.62, { observed: false, value: 9, median: 14 })), 'against');
  assert.equal(outcomeOf(sq(0, 0, 0.45, { observed: false, value: 9, median: 14 })), 'with');
  assert.equal(outcomeOf(sq(0, 0, 0.3, { observed: true, value: 30, median: 14 })), 'against');
  assert.equal(outcomeOf(sq(0, 0, 0.5, { observed: false, value: 2, median: 14 })), 'none');
  assert.equal(outcomeOf(sq(0, 0, 0.7, { observed: true, value: 15, median: 14 })), 'close');
  assert.equal(outcomeOf(sq(0, 0, 0.7, { noSkill: true, observed: true, value: 15, median: 1 })), 'noskill');
  assert.equal(outcomeOf(sq(0, 0, 0.7)), 'missing');
});

test('binOf: the chance ramp, the two outcome fills, hatch for no skill, none when absent', () => {
  assert.equal(binOf(dec, 'hindcast', '-48,-10'), 'ol-a1');
  assert.equal(binOf(dec, 'happened', '-48,-10'), 'ol-a2');
  assert.equal(binOf(dec, 'happened', '-48,-11'), 'ol-b2');
  assert.equal(binOf(dec, 'happened', '-60,-20'), 'ol-ns');
  assert.equal(binOf(jan, 'happened', '-48,-10'), 'ol-b1', 'an unchecked month has no outcome layer');
  assert.equal(binOf(jan, 'hindcast', '-60,-20'), 'none');
});

test('one map for both months: the union of squares, and an area lists its squares nearest the center first', () => {
  assert.equal(model.squares.length, 6);
  assert.deepEqual([model.west, model.east, model.south, model.north], [-60, -45, -20, -9]);
  assert.deepEqual(areaSquares(model, [-48, -10, -47, -9]).map((q) => q.key), ['-48,-10']);
  assert.equal(areaSquares(model, tocantins.bbox).length, 4, 'a square on the east edge is outside');
  assert.deepEqual(areaSquares(model, null), []);
});

test('area summary counts outcomes in a checked month and leans in an unchecked one', () => {
  const keys = areaSquares(model, tocantins.bbox).map((q) => q.key);
  assert.deepEqual(areaSummary(dec, keys), { withLean: 1, called: 2, close: 1, noLean: 1 });
  assert.deepEqual(areaSummary(jan, keys), { skill: 2, above: 1 });
});

test('December card: both rows, the outcome, the note, the month score and the track record', () => {
  const c = cardModel(dec, model, { area: { bbox: [-48, -10, -47, -9], name: 'Tocantins' }, track });
  assert.equal(c.eyebrow, 'Your area · 9.5°S 47.5°W · Tocantins');
  assert.deepEqual(c.rows.map((r) => [r.label, r.bin, r.value, r.note]), [
    ['Hindcast', 'ol-a1', '62%', 'leaned above usual'],
    ['What happened', 'ol-a2', '19 fire-cell-days', 'above usual (14)'],
  ]);
  assert.equal(c.verdict, 'Went with the lean.');
  assert.match(c.note, /^A 60% lean still goes the other way/);
  assert.equal(c.bar, 62);
  assert.deepEqual(c.caveats, [], 'no daily-share.json, no season note');
  assert.deepEqual(c.dl.map(([k]) => k), ['Run as if issued', 'Model'], 'one square: no Area line');
  assert.deepEqual(c.scored.map(([k]) => k), ['Month score', 'Track record', 'What it shows', 'How it works'], 'the scores fold under How it scored');
});

test('an area of several squares gets the Area line; a pick outside it is named as a picked square', () => {
  const c = cardModel(dec, model, { area: tocantins, track });
  assert.deepEqual(c.dl[0], ['Area', '1 of 2 squares went with the lean, 1 too close to call, 1 no lean.']);
  const p = cardModel(dec, model, { area: tocantins, picked: '-60,-20' });
  assert.equal(p.eyebrow, 'Picked square · 19.5°S 59.5°W');
  assert.equal(p.verdict, 'Usually little or no fire here in December, so no hindcast is shown. 2 fire-cell-days happened; usual is 1.');
  assert.equal(p.bar, null);
  assert.equal(p.rows[0].value, 'No hindcast for this square');
});

test('January card: the hindcast row only, not checked, no score', () => {
  const c = cardModel(jan, model, { area: tocantins, track });
  assert.deepEqual(c.rows.map((r) => r.value), ['41%']);
  assert.equal(c.rows[0].note, 'leans at or below usual');
  assert.equal(c.verdict, null);
  assert.equal(c.notChecked, 'Not checked: our archive ends December 2025.');
  assert.deepEqual(c.dl[0], ['Area', '1 of 2 squares lean above usual.']);
  assert.deepEqual(c.scored.map(([k]) => k), ['Track record', 'What it shows', 'How it works'], 'no month score without an outcome');
});

test('outside the outlook squares, an empty area and a square missing that month say so, with no numbers', () => {
  const out = cardModel(dec, model, { area: { bbox: [10, 40, 12, 42], name: 'Rome' } });
  assert.equal(out.message, 'The outlook has no squares in this area.');
  assert.deepEqual(out.rows, []);
  assert.equal(cardModel(dec, model, { area: { bbox: [-55, -15, -54, -14] } }).message, 'No outlook squares fall in this area.');
  assert.equal(cardModel(jan, model, { area: { bbox: [-60, -20, -59, -19] } }).message, 'No hindcast for this square in January 2026.');
});

test('a square reads the layer on screen first, then the other one', () => {
  const q = model.byKey.get('-48,-10');
  assert.equal(squareLine(dec, 'hindcast', q), '9.5°S 47.5°W: hindcast 62%, leaned above usual; happened: above usual, 19 fire-cell-days.');
  assert.equal(squareLine(dec, 'happened', q), '9.5°S 47.5°W: happened: above usual, 19 fire-cell-days; hindcast 62%, leaned above usual.');
  assert.equal(squareLine(jan, 'hindcast', q), '9.5°S 47.5°W: hindcast 41%, leans at or below usual.');
});

test('every square has its percent in its name, except no-skill squares, which say so', () => {
  for (const m of [dec, jan]) {
    for (const q of model.squares) {
      const s = m.squares.get(q.key);
      if (!s) continue;
      const line = squareLine(m, 'hindcast', q);
      assert.ok(s.noSkill ? line.includes('no hindcast here') : line.includes(`${pctOf(s.p)}%`), line);
    }
  }
});

test('table: sorted by chance, no-skill rows last, five columns when checked and two when not', () => {
  const t = outlookTable(dec);
  assert.equal(t.columns.length, 5);
  assert.deepEqual(t.rows.map((r) => r.cells[0]), ['70%', '62%', '50%', '30%', 'No hindcast']);
  assert.deepEqual(t.rows[0].cells, ['70%', '14', '15', 'yes', 'too close to call']);
  assert.equal(outlookTable(jan).columns.length, 2);
});

test('no card, line or table of the view uses a banned phrase', () => {
  const texts = [];
  for (const m of [dec, jan]) {
    for (const q of model.squares) {
      texts.push(...strings(cardModel(m, model, { area: tocantins, picked: q.key, track })), squareLine(m, 'hindcast', q), squareLine(m, 'happened', q));
    }
    texts.push(...strings(outlookTable(m)));
  }
  for (const t of texts) for (const w of BANNED) assert.ok(!t.toLowerCase().includes(w), `"${w}" in: ${t}`);
});

const nov = { ...month('2026-11', false, [sq(-48, -10, 0.62), sq(-47, -10, 0.2, { noSkill: true, median: 1 })]), live: true, basedOn: '2026-10-31', builtOn: '2026-11-17', archiveEnd: '2026-10' };
const novModel = outlookMap([nov, dec]);

test('live outlook card: an Outlook row in the present tense, not checked yet, low confidence, run details folded', () => {
  const c = cardModel(nov, novModel, { area: { bbox: [-48, -10, -47, -9], name: 'Tocantins' }, track });
  assert.deepEqual(c.rows.map((r) => [r.label, r.value, r.note]), [['Outlook', '62%', 'leans above usual']]);
  assert.equal(c.verdict, null);
  assert.equal(c.notChecked, null, 'said once, in the map slot');
  assert.equal(c.caveats.length, 1);
  assert.match(c.caveats[0], /^Low counts: /, 'the square usually has 10 fire-cell-days');
  assert.deepEqual(c.dl, []);
  assert.equal(c.scoredTitle, 'About this outlook');
  assert.equal(c.scoredOpen, false, 'folded on every width');
  assert.deepEqual(c.scored.map(([k]) => k), ['What it shows', 'How it works', 'Uses hotspots to', 'Built', 'Model', 'Track record']);
  assert.deepEqual(c.scored.slice(2, 5), [['Uses hotspots to', '31 Oct 2026'], ['Built', '17 Nov 2026'], ['Model', 'Trained on years to 2020']]);
  const nrt = cardModel({ ...nov, nrtMonths: ['2026-08', '2026-10'] }, novModel, { area: tocantins }).scored.find(([k]) => k === 'Recent data');
  assert.match(nrt[1][0], /^Aug-Oct 2026 use near-real-time data/);
  assert.match(c.scored[5][1][1], /^Validated on standard-processing data \(2022-2025\)/);
});

test('live outlook: squares read as outlook, the table has two columns, nothing banned', () => {
  assert.equal(squareLine(nov, 'hindcast', novModel.byKey.get('-48,-10')), '9.5°S 47.5°W: outlook 62%, leans above usual.');
  assert.deepEqual(outlookTable(nov).columns, ['Outlook (%)', 'Usual (median)']);
  const texts = novModel.squares.flatMap((q) => [...strings(cardModel(nov, novModel, { area: tocantins, picked: q.key, track })), squareLine(nov, 'hindcast', q)]);
  texts.push(...strings(outlookTable(nov)));
  for (const t of texts) for (const w of BANNED) assert.ok(!t.toLowerCase().includes(w), `"${w}" in: ${t}`);
});

// x11y8 holds the square at -48, -10 (tile row 8, column 13 is -50 to -40 W and 0 to 10 S: tile x13y8).
const shares = (exps) => ({ tiles: { x13y8: exps.map((exp) => ({ exp })) } });
const SEASON = shares([10, 10, 10, 10, 20, 100, 400, 400, 400, 100, 30, 10]);

test('per-tile season notes: onset and retreat months name the month, a steady month and a missing table say nothing', () => {
  const live = (target) => ({ ...month(target, false, [sq(-48, -10, 0.62, { median: 50 })]), live: true, basedOn: '2026-01-01', archiveEnd: target });
  const card = (target, doc) => cardModel(live(target), outlookMap([live(target)]), { area: { bbox: [-48, -10, -47, -9] }, shares: doc }).caveats;
  assert.deepEqual(card('2026-06', SEASON), ['The fire season usually starts in June here, so last month says less about this one.']);
  assert.deepEqual(card('2026-10', SEASON), ['The fire season usually ends in October here, so last month says less about this one.']);
  assert.deepEqual(card('2026-08', SEASON), [], 'August is as active as July');
  assert.deepEqual(card('2026-06', null), []);
  assert.deepEqual(card('2026-06', { tiles: {} }), [], 'no table for the tile');
  assert.deepEqual(card('2027-12', SEASON), [], 'December: both months under 10% of the peak');
});

test('the season note is the tile\'s own, not Brazil\'s: the same rule in Africa and for a hindcast month', () => {
  const africa = month('2025-12', true, [sq(23, -8, 0.7, { observed: true, value: 20, median: 50 })]);
  const doc = { tiles: { x20y8: [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10].map((exp) => ({ exp })) } };
  doc.tiles.x20y8[11] = { exp: 400 };
  doc.tiles.x20y8[10] = { exp: 100 };
  const a = cardModel(africa, outlookMap([africa]), { area: { bbox: [23, -8, 24, -7], name: null }, shares: doc });
  assert.deepEqual(a.caveats, ['The fire season usually starts in December here, so last month says less about this one.'], 'a hindcast month gets it too');
});

test('low counts: a square whose median is 10 or fewer fire-cell-days gets its own caveat, separate from the season note', () => {
  assert.equal(LOW_COUNT, 10);
  const m = month('2026-06', false, [sq(-48, -10, 0.6, { median: 10 }), sq(-47, -10, 0.6, { median: 11 })]);
  const md = outlookMap([m]);
  const q = md.byKey.get('-48,-10');
  assert.equal(squareCaveats(m, q, m.squares.get('-48,-10'), SEASON).length, 2);
  assert.match(squareCaveats(m, q, m.squares.get('-48,-10'), null)[0], /^Low counts: this square usually has 10 fire-cell-days or fewer/);
  assert.match(squareCaveats(m, q, m.squares.get('-48,-10'), null)[0], /cutoff of 10 is an assumption/);
  assert.deepEqual(squareCaveats(m, md.byKey.get('-47,-10'), m.squares.get('-47,-10'), null), []);
});

test('gate V9 rule S: a square whose tile failed the skill gate says so with the test years, one never scored says there was too little data, distinct from low activity', () => {
  const hidden = (m, extra = {}) => month(m.target, m.checked, [...m.squares.values()].map((q) => (q.noSkill ? { ...q, tileHidden: true, tileTested: true, median: 5, ...extra } : q)));
  const janH = { ...hidden(jan), testYears: ['2022', '2025'] };
  const c = cardModel(janH, model, { area: { bbox: [-47, -11, -46, -10], name: null } });
  assert.deepEqual([c.rows[0].value, c.verdict, c.bar], ['No hindcast for this square', 'In 2022-2025 the model did not reliably beat a simple rule based on last month in this 10° area.', null]);
  assert.equal(cardModel(jan, model, { area: { bbox: [-47, -11, -46, -10], name: null } }).verdict, 'Usually little or no fire here in January, so no hindcast is shown.');
  assert.equal(cardModel({ ...hidden(jan), testYears: null }, model, { area: { bbox: [-47, -11, -46, -10], name: null } }).verdict, 'The model did not reliably beat a simple rule based on last month in this 10° area.');
  const verdictOf = (extra) => cardModel({ ...hidden(jan, extra), testYears: ['2022', '2025'] }, model, { area: { bbox: [-47, -11, -46, -10], name: null } }).verdict;
  assert.equal(verdictOf({ tileTested: false }), 'Too few squares or past months with fire in this 10° area to test the model.');
  for (const tileTested of [true, false, null]) assert.equal(verdictOf({ tileTested, median: LOW_MEDIAN }), 'Usually little or no fire here in January, so no hindcast is shown.', 'low activity comes first in every tile (gate V14 B)');
  assert.equal(LOW_MEDIAN, NO_SKILL_MEDIAN);
  assert.match(verdictOf({ tileTested: null }), /^No test shows that the model beats/);

  const decH = { ...hidden(dec), testYears: ['2022', '2025'] };
  const d = cardModel(decH, model, { area: { bbox: [-60, -20, -59, -19], name: null } });
  assert.equal(d.verdict, 'In 2022-2025 the model did not reliably beat a simple rule based on last month in this 10° area. 2 fire-cell-days happened; usual is 5.');
  const q = model.byKey.get('-60,-20');
  assert.match(squareLine(decH, 'hindcast', q), /no hindcast here/);
  const row = outlookTable(decH).rows.find((r) => r.cells[0] === 'No hindcast');
  assert.equal(row.cells.at(-1), 'no hindcast here');
});

test('global outlook (gate V9 C3): the limits line wherever a chance shows, one dot key naming every reason, the season note from the tile', () => {
  const LIMITS = 'Predicts season timing, not extreme years; lightning and weather are not modeled.';
  const c = cardModel(jan, model, { area: { bbox: [-48, -10, -47, -9], name: null } });
  assert.equal(c.limits, LIMITS);
  assert.equal(cardModel(jan, model, { area: { bbox: [-47, -11, -46, -10], name: null } }).limits, null, 'no chance, no line');
  assert.equal(noSkillKeyOf(jan), 'no hindcast here');
  const hidden = month(jan.target, false, [...jan.squares.values()].map((q) => (q.noSkill ? { ...q, tileHidden: true } : q)));
  assert.equal(noSkillKeyOf(hidden), 'no hindcast here: little activity, too little data to test the model, or the model did not pass its test');

  const africa = month('2025-12', true, [sq(23, -8, 0.7, { observed: true, value: 20, median: 10 })]);
  const a = cardModel(africa, outlookMap([africa]), { area: { bbox: [23, -8, 24, -7], name: null } });
  assert.ok(!a.caveats.some((t) => /fire season/.test(t)), 'no daily-share.json, no season note');
  assert.equal(a.limits, LIMITS);
});

test('a square in a tile that passed reads "beat persistence" with the test years, and no tile score', () => {
  const passed = { ...month(jan.target, false, [...jan.squares.values()].map((q) => ({ ...q, tilePassed: true }))), testYears: ['2022', '2025'] };
  const c = cardModel(passed, model, { area: { bbox: [-48, -10, -47, -9], name: null } });
  assert.equal(c.limits, 'This 10° area beat persistence in 2022-2025. Predicts season timing, not extreme years; lightning and weather are not modeled.');
  assert.ok(!strings(c).some((t) => /accura|BSS/i.test(t)));
});

test('no chance, no season or low-count note, and links onward instead', () => {
  const m = { ...month('2026-06', false, [sq(-48, -10, 0.6, { noSkill: true, median: 1 })]), live: true };
  const md = outlookMap([m]);
  const area = { bbox: [-48, -10, -47, -9] };
  const now = new Date('2026-06-20T00:00:00Z');
  const c = cardModel(m, md, { area, shares: SEASON, now });
  assert.deepEqual(c.caveats, []);
  assert.deepEqual(c.next, [{ view: 'calendar', text: 'See the usual June in the calendar', bbox: null }, { view: 'live', text: 'See June so far', bbox: null }]);
  assert.deepEqual(cardModel(m, md, { area, picked: '-48,-10', now }).next[0].bbox, [-48, -10, -47, -9], 'a picked square opens on its own box');
  assert.equal(nextSteps(m, null, new Date('2026-07-01T00:00:00Z')).length, 1, 'Live only while the month is under way');
  assert.equal(nextSteps(dec, null, new Date('2025-12-20T00:00:00Z')).length, 1, 'no Live link for a hindcast');
  assert.equal(cardModel(m, md, { area: { bbox: [10, 10, 11, 11] }, now }).next.length, 2, 'an area with no squares too');
  assert.equal(cardModel(dec, model, { area: tocantins }).next, null, 'a chance needs no way out');
});

test('viewHref keeps the area, its name and its dates, or moves to a picked square', () => {
  const hash = '#aoi=region:BR-MT&from=2001-01&to=2020-12&view=hindcast&layer=counts';
  assert.equal(viewHref(hash, 'live'), '#aoi=region:BR-MT&from=2001-01&to=2020-12&view=live&layer=counts');
  assert.equal(viewHref(hash, 'calendar', [1, 2, 2, 3]), '#aoi=bbox:1,2,2,3&from=2001-01&to=2020-12&view=calendar&layer=counts');
});

test('outlookMap takes its extent from loops, so a month of hundreds of thousands of squares does not overflow', () => {
  const squares = new Map();
  for (let w = -180; w < 180; w++) for (let s = -60; s < 840; s++) squares.set(`${w},${s}`, { key: `${w},${s}`, w, s });
  const m = outlookMap([{ squares }]);
  assert.equal(m.squares.length, 324000);
  assert.deepEqual([m.west, m.east, m.south, m.north], [-180, 180, -60, 840]);
});

test('tilesExtent is the box of the tile ids, the preview frame before any square is in', () => {
  assert.deepEqual(tilesExtent(['x12y7', 'x14y9', 'x10y5']), { west: -80, east: -30, south: -40, north: 10 });
  assert.deepEqual(tilesExtent(['x0y0', 'x35y17']), { west: -180, east: 180, south: -90, north: 90 });
});

test('outlookMap takes a given frame (the tiles\' box) over its squares\' own extent', () => {
  const frame = frameOf([{ manifest: { tiles: ['x12y7'] } }, { manifest: { tiles: ['x13y7'] } }]);
  assert.deepEqual(frame, { west: -60, east: -40, south: -20, north: -10 });
  const m = outlookMap([dec], frame);
  assert.deepEqual([m.west, m.east, m.south, m.north], [-60, -40, -20, -10]);
});
