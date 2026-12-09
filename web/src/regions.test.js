import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  boundaryNote, boundaryShort, densityOf, formatDensity, hasRegions, MIN_DENSITY_CELLS, outlineRings, rankRegions,
  REGION_COPY, regionChipLabel, regionCsvLines, regionRowLabel, regionsIn, regionTitle, regionValueLine, ringsPath, regionFormNote,
} from './regions.js';

// area_km2 = cells * 100 keeps the arithmetic readable: density = value / cells * 10.
const R = (id, value, cells, extra = {}) => ({ id, name: id, country: 'Brazil', value, cells, area_km2: cells * 100, res: 0.1, bbox: [0, 0, 1, 1], ...extra });

test('density is fire-cell-days per 1,000 km2 of area_km2, null without an area; one decimal under 10', () => {
  assert.equal(densityOf({ value: 41230, area_km2: 103000 }), (41230 / 103000) * 1000);
  assert.equal(densityOf({ value: 5, cells: 9 }), null, 'an old build without area_km2');
  assert.equal(formatDensity(null), '–');
  assert.equal(formatDensity(0), '0');
  assert.equal(formatDensity(6.04), '6.0');
  assert.equal(formatDensity(45.6), '46');
  assert.equal(formatDensity(1204.4), '1,204');
});

test('regionsIn filters by country, keeps overview order; hasRegions needs a non-empty array', () => {
  const o = { regions: [R('BR-MT', 9, 1), R('AR-X', 8, 1, { country: 'Argentina' }), R('BR-PA', 7, 1)] };
  assert.deepEqual(regionsIn(o, 'Brazil').map((r) => r.id), ['BR-MT', 'BR-PA']);
  assert.equal(regionsIn(o).length, 3);
  assert.equal(hasRegions(o), true);
  assert.equal(hasRegions({ regions: [] }), false);
  assert.equal(hasRegions({}), false);
});

test('rankRegions: total keeps value order, density re-ranks, ties keep data order', () => {
  const list = [R('A-1', 1000, 1000), R('A-2', 900, 100), R('A-3', 900, 100), R('A-4', 500, 50)];
  assert.deepEqual(rankRegions(list, 'total', { minCells: null }).map((x) => [x.region.id, x.rank]), [['A-1', 1], ['A-2', 2], ['A-3', 3], ['A-4', 4]]);
  // Densities: 10, 90, 90, 100.
  assert.deepEqual(rankRegions(list, 'density', { minCells: null }).map((x) => [x.region.id, x.rank]), [['A-4', 1], ['A-2', 2], ['A-3', 3], ['A-1', 4]]);
});

test('rankRegions: under 100 squares (gate V6) a region goes last by density, unranked; never by total; no area is never ranked by density', () => {
  assert.equal(MIN_DENSITY_CELLS, 100);
  const list = [R('A-1', 1000, 1000), R('DF', 500, 43), R('A-3', 2000, 100)];
  assert.deepEqual(rankRegions(list, 'density').map((x) => [x.region.id, x.rank, x.small]), [['A-3', 1, false], ['A-1', 2, false], ['DF', null, true]]);
  assert.ok(rankRegions(list, 'total').every((x) => !x.small && x.rank));
  const noArea = rankRegions([{ ...R('A-9', 9, 500), area_km2: undefined }, R('A-1', 1, 500)], 'density');
  assert.deepEqual(noArea.map((x) => [x.region.id, x.rank]), [['A-1', 1], ['A-9', null]]);
});

test('labels: title, row name with rank, chip, value line, boundary copy', () => {
  const r = { id: 'BR-MT', name: 'Mato Grosso', country: 'Brazil', value: 41230, cells: 9031, area_km2: 103000, res: 0.1 };
  assert.equal(regionTitle(r), 'Mato Grosso, Brazil');
  assert.equal(regionTitle(r, { withCountry: false }), 'Mato Grosso');
  assert.equal(regionRowLabel({ region: r, rank: 1, density: densityOf(r) }, 2025),
    'Region 1, Mato Grosso, Brazil, 41,230 fire-cell-days in 2025, 400 fire-cell-days per 1,000 km², 9,031 squares');
  assert.match(regionRowLabel({ region: r, rank: null, density: 2 }, 2025), /^Region not ranked, /);
  assert.equal(regionChipLabel(r), 'Area: Mato Grosso, Brazil, region drawn with 0.1° squares. Change area');
  assert.equal(regionValueLine(r, 2025), '41,230 fire-cell-days in 2025 · 0.1° squares');
  assert.equal(boundaryNote(), 'Boundary drawn with 0.1° squares (about 11 km). A square counts for the region that holds its center.');
  assert.equal(boundaryShort(), 'Boundary drawn with 0.1° squares.');
  assert.deepEqual(regionCsvLines(r), [['area', 'region BR-MT, Mato Grosso, Brazil'],
    ['boundary', '0.1 degree squares, 9031 cells, each square assigned to the region holding its center']]);
});

test('gate V6 copy: heading, km2 sort line, footnote, the two notes (the low-year clause only for 2025 with the Brazil scope)', () => {
  assert.equal(`${REGION_COPY.heading} Brazil${REGION_COPY.headingYear(2025)}`, 'Most fire activity in Brazil, 2025 (VIIRS S-NPP)');
  assert.equal(REGION_COPY.sorted('density'), 'Regions sorted by fire-cell-days per 1,000 km²');
  assert.equal(REGION_COPY.footnote(MIN_DENSITY_CELLS), '* Fewer than 100 squares: density too uncertain to rank.');
  assert.deepEqual(REGION_COPY.notes(2025, { scope: 'Brazil' }), [
    'One year only. Rankings change from year to year with weather; 2025 was a low fire year in the Amazon.',
    'Counts days with fire in each 11 km square, not area burned or fire intensity.',
  ]);
  assert.equal(REGION_COPY.notes(2025)[0], 'One year only. Rankings change from year to year with weather.', 'every country at once');
  assert.equal(REGION_COPY.notes(2025, { scope: 'Bolivia' })[0], 'One year only. Rankings change from year to year with weather.');
  assert.equal(REGION_COPY.notes(2024, { scope: 'Brazil' })[0], 'One year only. Rankings change from year to year with weather.');
  assert.equal(REGION_COPY.notes(2025, { synthetic: true, scope: 'Brazil' })[0], 'One year only. Rankings change from year to year with weather.', 'synthetic 2025 data is not the real low year');
});

// Fine indexes: column 1800 is lon 0, row 900 is lat 0.
const fine = (rows) => ({ id: 'FX-A', res: 0.1, bbox: [0, 0, 1, 1], rows });
const area = (ring) => ring.reduce((a, p, i) => { const q = ring[(i + 1) % ring.length]; return a + (p[0] * q[1] - q[0] * p[1]); }, 0) / 2;

test('outlineRings: one cell is one square ring, counterclockwise', () => {
  const rings = outlineRings(fine({ 900: [[1800, 1800]] }));
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 4);
  assert.ok(rings[0].some(([x, y]) => x === 0 && y === 0) && rings[0].some(([x, y]) => x === 0.1 && y === 0.1));
  assert.ok(area(rings[0]) > 0);
});

test('outlineRings: an L shape keeps six corners; a ring of cells has an outer ring and a hole the other way round', () => {
  const l = outlineRings(fine({ 900: [[1800, 1801]], 901: [[1800, 1800]] }));
  assert.equal(l.length, 1);
  assert.equal(l[0].length, 6);
  const donut = outlineRings(fine({ 900: [[1800, 1802]], 901: [[1800, 1800], [1802, 1802]], 902: [[1800, 1802]] }));
  assert.equal(donut.length, 2);
  const areas = donut.map(area).sort((a, b) => a - b);
  assert.ok(areas[0] < 0 && areas[1] > 0, 'hole and outer ring wind opposite ways');
  assert.ok(Math.abs(areas[1] - 0.09) < 1e-9 && Math.abs(areas[0] + 0.01) < 1e-9);
});

test('outlineRings: two separate cells are two rings', () => {
  assert.equal(outlineRings(fine({ 900: [[1800, 1800], [1805, 1805]] })).length, 2);
});

const perimeter = (rings) => rings.reduce((t, ring) => t + ring.reduce((a, p, i) => { const q = ring[(i + 1) % ring.length]; return a + Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]); }, 0), 0);

test('outlineRings: no line between neighboring cells, only the outer edge', () => {
  assert.deepEqual(outlineRings(fine({ 900: [[1800, 1801]] })), [[[0, 0], [0.2, 0], [0.2, 0.1], [0, 0.1]]]);
  const block = outlineRings(fine({ 900: [[1800, 1802]], 901: [[1800, 1802]], 902: [[1800, 1802]] }));
  assert.equal(block.length, 1);
  assert.ok(Math.abs(perimeter(block) - 1.2) < 1e-9, '3x3 block: only its 12 outer edges');
});

test('outlineRings: cells touching at a corner keep all eight edges', () => {
  const rings = outlineRings(fine({ 900: [[1800, 1800]], 901: [[1801, 1801]] }));
  assert.ok(Math.abs(perimeter(rings) - 0.8) < 1e-9);
});

test('ringsPath maps corners through toXY into closed subpaths', () => {
  assert.equal(ringsPath([[[0, 0], [1, 0], [1, 1]]], ([x, y]) => [x * 10, -y * 10]), 'M0 0L10 0L10 -10Z');
});

test('regionFormNote says the Area numbers are the region\'s bounding box', () => {
  assert.equal(regionFormNote('Maranhão'), 'Maranhão: boundary from 0.1° squares. These numbers are its bounding box.');
});
