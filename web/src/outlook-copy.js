// Every word the Outlook view shows, in one place, as validated at gates V5 and V7 (2026-11-17,
// both accepted with caveats). A month with `live` set is the model's current outlook; the others
// are hindcasts. Numbers and periods come from the data files (median_years, nrt_months, the test
// years); a sentence whose numbers the files do not carry is left out.

export const BANNED = ['fire risk', 'fire forecast', 'forecast', 'next month', 'prediction', 'equal chances', 'untouched'];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "December 2025" for "2025-12". */
export const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const plural = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1].replace(/y$/, 'ie')}s`;
/** "30 Nov 2025" for "2025-11-30". */
export const dayName = (d) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
/** The day after `d`: the date a run using data to `d` would have been issued. */
export const dayAfter = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;

// The box of the Amazon example (view-data.js nearBrazil); the outlook's season notes come from each tile's own timing.
export const BRAZIL_BOX = [-74, -34, -34, 6];

/** "Aug-Oct 2026", "Oct 2026" or "Nov 2025-Feb 2026" for a [first, last] pair of "YYYY-MM". */
export const monthSpan = ([a, b]) => {
  const short = (ym) => MON[Number(ym.slice(5, 7)) - 1];
  if (a === b) return `${short(a)} ${a.slice(0, 4)}`;
  if (a.slice(0, 4) === b.slice(0, 4)) return `${short(a)}-${short(b)} ${a.slice(0, 4)}`;
  return `${short(a)} ${a.slice(0, 4)}-${short(b)} ${b.slice(0, 4)}`;
};

const dayMonth = (d) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const monthOnly = (ym) => MONTHS[Number(ym.slice(5, 7)) - 1];
const kind = (m) => (m.live ? 'outlook' : 'hindcast');
const inYears = (years) => (years ? `In ${years[0]}-${years[1]} the` : 'The');

export const COPY = {
  tab: 'Outlook',
  tagExperimental: 'Experimental',
  title: (m) => `${monthName(m.target)} ${kind(m)}`,
  sub: (m) => (m.live
    ? `Uses data to ${dayMonth(m.basedOn)}. Fires in ${monthOnly(m.target)} are not in it.`
    : `Run as if issued on ${dayMonth(dayAfter(m.basedOn))} ${dayAfter(m.basedOn).slice(0, 4)}${m.checked ? ', then checked against what happened.' : `. Not checked: our archive ends ${monthName(m.archiveEnd)}.`}`),
  definition: (m, checked = null) => (m.live
    ? `An outlook runs the model on the latest complete month.${checked ? ` The ${monthName(checked.target)} hindcast shows how the same model did on a month we can check.` : ''}`
    : `A hindcast runs the model on past data as if it were issued then, so it can be checked ${m.checked ? 'against what happened' : 'once the outcome is in'}.`),
  monthControl: 'Month',
  monthOption: (m) => `${monthName(m.target)} · ${m.live ? 'outlook' : m.checked ? 'checked' : 'not checked'}`,
  monthOptionShort: (m) => `${MON[Number(m.target.slice(5, 7)) - 1]} ${m.target.slice(0, 4)} · ${m.live ? 'outlook' : m.checked ? 'checked' : 'not checked'}`,
  layerControl: 'Map layer',
  layerHindcast: 'Hindcast',
  layerHappened: 'What happened',
  noOutcome: (m) => (m.live ? `Not checked yet: ${monthName(m.target)} is still under way.` : `No outcome to compare: our archive ends ${monthName(m.archiveEnd)}.`),
  // Gate V7: months of near-real-time data under an outlook are provisional.
  provisional: (m) => (m.nrtMonths ? [`${monthSpan(m.nrtMonths)} use near-real-time data; they will be replaced by final data.`, 'Near-real-time months may include about 1% non-fire heat sources.'] : []),

  caveatLead: 'Experimental.',
  caveat: 'Based only on past detections, not weather. Not a fire-danger rating; see ',
  // V4 text, with the target month in place of the relative one, as the V4 hindcast rule allows.
  meaningLabel: 'What it shows',
  meaning: (m) => `Chance that ${monthName(m.target)} hotspot activity in this 1° square is above its usual (median) level, learned only from past satellite hotspot counts. No rainfall, weather or drought data. Not a fire-danger rating or a count of fires.`,
  linkInpe: { text: 'INPE Risco de Fogo', href: 'https://terrabrasilis.dpi.inpe.br/queimadas/portal/' },
  linkGwis: { text: 'GWIS', href: 'https://gwis.jrc.ec.europa.eu/' },
  // GWIS is the fire-danger link everywhere; INPE Risco de Fogo only for an area known to be in Brazil.
  dangerLinks: (inBrazil) => (inBrazil ? [COPY.linkInpe, COPY.linkGwis] : [COPY.linkGwis]),

  mapTitle: (m, layer) => (layer === 'happened' ? `What happened, ${monthName(m.target)}` : `Chance of above-usual activity, ${monthName(m.target)}`),
  mapSub: (m, layer) => (m.live ? `1° squares · data through ${dayName(m.basedOn)}` : layer === 'happened' ? `1° squares · outcome, ${monthName(m.target)}` : `1° squares · model trained on years to ${m.trainedTo.slice(0, 4)}`),
  mapLabel: 'Outlook map in 1° squares. Arrow keys move one square, Shift and an arrow five, Enter picks the square.',
  bins: ['under 35%', '35–45%', '46–54% even chance', '55–64%', '65% or more'],
  // One mark for every reason; the key names them all once the per-tile test hides squares.
  noOutlookKey: (m) => `no ${kind(m)} here`,
  noOutlookKeyAll: (m) => `no ${kind(m)} here: little activity, too little data to test the model, or the model did not pass its test`,
  // Physical-plausibility condition at gate V9 C3: shown wherever a chance is shown.
  limits: 'Predicts season timing, not extreme years; lightning and weather are not modeled.',
  aboveKey: 'above usual',
  belowKey: 'at or below usual',
  noOutcomeKey: 'no outcome recorded',
  legendHindcast: (m) => `Chance of above-usual hotspot activity. Centered on an even chance (50%). Brown leans above usual, teal leans at or below. Dot: no ${kind(m)} here.`,
  legendUsual: (m) => (m.medianYears ? `Usual is the median of this square's earlier ${plural(m.target)}, ${m.medianYears[0]}-${m.medianYears[1]}.` : null),

  eyebrowArea: (center, name) => ['Your area', center, name].filter(Boolean).join(' · '),
  eyebrowSquare: (center) => `Picked square · ${center}`,
  rowHindcast: (m) => (m.live ? 'Outlook' : 'Hindcast'),
  rowHappened: 'What happened',
  lean: (pctValue, checked) => {
    if (pctValue >= 55) return checked ? 'leaned above usual' : 'leans above usual';
    if (pctValue <= 45) return checked ? 'leaned at or below usual' : 'leans at or below usual';
    return 'no lean, near an even chance';
  },
  noOutlookValue: (m) => `No ${kind(m)} for this square`,
  noOutlookCell: (m) => `No ${kind(m)}`,
  // Gate V9 rule S, for the whole 10° tile, years from report.json. `tested` is true when the tile was
  // scored and did not pass (the lower 95% bound and the yearly check, so "reliably"), false when it
  // had too little data to be scored, null when the files do not say: then the words hold for both.
  noOutlook: (years, tested) => ({
    true: `${inYears(years)} model did not reliably beat a simple rule based on last month in this 10° area.`,
    false: 'Too few squares or past months with fire in this 10° area to test the model.',
  }[tested] ?? 'No test shows that the model beats a simple rule based on last month in this 10° area.'),
  // The square's own usual activity is too low (NO_SKILL_MEDIAN in pipeline/outlook.js).
  lowActivity: (m) => `Usually little or no fire here in ${monthOnly(m.target)}, so no ${kind(m)} is shown.`,
  whatHappened: (value, median) => `${value} fire-cell-days happened; usual is ${median}.`,
  linkUsual: (m) => `See the usual ${monthOnly(m.target)} in the calendar`,
  linkSoFar: (m) => `See ${monthOnly(m.target)} so far`,
  // Gate V9 C3 math re-check: a passed tile is described only this way, never as accuracy or with its own score.
  tilePassed: (years) => (years ? `This 10° area beat persistence in ${years[0]}-${years[1]}.` : 'This 10° area beat persistence.'),
  happenedValue: (v) => `${v} fire-cell-days`,
  happenedNote: (above, median) => `${above ? 'above usual' : 'at or below usual'} (${median})`,
  outcome: { with: 'Went with the lean.', against: 'Went against the lean.', none: 'No lean.', close: 'Within 1 fire-cell-day of usual: too close to call from satellite counts.' },
  outcomeNote: 'A 60% lean still goes the other way about 4 times in 10. Judge the hindcast on many squares, not one.',
  notInMonth: (m) => `No ${kind(m)} for this square in ${monthName(m.target)}.`,
  noOutcomeSquare: 'No outcome recorded for this square.',
  outside: 'The outlook has no squares in this area.',
  noSquares: 'No outlook squares fall in this area.',
  notChecked: (m) => (m.live ? `Not checked yet: ${monthName(m.target)} is still under way.` : `Not checked: our archive ends ${monthName(m.archiveEnd)}.`),
  // Per-tile season shifts (method.md section 7): the month a tile's usual activity at least doubles or at most halves.
  seasonShift: (kind, ym) => `The fire season usually ${kind === 'onset' ? 'starts' : 'ends'} in ${MONTHS[Number(ym.slice(5, 7)) - 1]} here, so last month says less about this one.`,
  // The cutoff of 10 is an assumption, not a measured threshold.
  lowCount: 'Low counts: this square usually has 10 fire-cell-days or fewer in this month, so a few detections decide the outcome. The cutoff of 10 is an assumption.',
  barStart: '0%',
  barMid: '50% even chance',
  barEnd: '100%',

  areaChecked: ({ withLean, called, close, noLean }) => [`${withLean} of ${called} squares went with the lean`, close ? `${close} too close to call` : null, noLean ? `${noLean} no lean` : null].filter(Boolean).join(', ') + '.',
  areaUnchecked: ({ above, skill }) => `${above} of ${skill} squares lean above usual.`,
  areaLabel: 'Area',

  baseRate: (m) => (m.baseRate == null ? null : `In a typical month about ${pct(m.baseRate)} of squares end above usual; in ${monthName(m.target)}, ${pct(m.summary.shareAbove)} did.`),
  brier: (m) => `${monthName(m.target)}: Brier ${m.summary.brier.toFixed(2)} (0 is perfect). One month says little.`,
  aggregate: (m) => `Squares at 50% or more ended above usual ${m.summary.halfAbove} of ${m.summary.half} times (${pct(m.summary.halfAbove / m.summary.half)}), against ${pct(m.summary.shareAbove)} of all squares.`,
  monthScore: 'Month score',
  scored: 'How it scored',
  about: 'About this outlook',
  usesLabel: 'Uses hotspots to',
  builtLabel: 'Built',
  howLabel: 'How it works',
  dataLabel: 'Recent data',

  issuedLabel: 'Run as if issued',
  issued: (m) => `${dayName(dayAfter(m.basedOn))}, using hotspots to ${dayName(m.basedOn)}`,
  modelLabel: 'Model',
  model: (m) => `Trained on years to ${m.trainedTo.slice(0, 4)}`,
  trackLabel: 'Track record',
  track: (s) => `Over ${s.from}-${s.to} its Brier score was ${pct(s.bss)} better (95% CI ${(s.ci[0] * 100).toFixed(1)}–${pct(s.ci[1], 1)}) than the past-rate rule, in squares with usual activity above 1. Trained on years to ${s.trainedTo}; the model was chosen using ${s.from}-${s.to} scores.`,
  trackNote: 'Validated on standard-processing data (2022-2025); near-real-time months are provisional. August and September 2023 are missing from the test set (partial July 2023).',

  tableToggle: 'Show as table',
  tableCaption: (m) => `${m.live ? `${monthName(m.target)} outlook` : `Hindcast for ${monthName(m.target)}`}, one row per 1° square, sorted by chance; squares without an ${kind(m)} last.`,
  tableCorner: 'Square',
  tableColumns: (m) => (m.checked
    ? ['Hindcast (%)', 'Usual (median)', 'What happened (fire-cell-days)', 'Above usual', 'Went with the lean']
    : [m.live ? 'Outlook (%)' : 'Hindcast (%)', 'Usual (median)']),
  yes: 'yes',
  no: 'no',
  tableOutcome: { with: 'yes', against: 'no', none: 'no lean', close: 'too close to call', missing: 'no outcome' },

  loading: 'Loading the outlook',
  error: 'The outlook data did not load.',
  liveFailed: 'The current outlook did not load.',
  errorHint: 'Check your connection and try again.',
  retry: 'Try again',
};
