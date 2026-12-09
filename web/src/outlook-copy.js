// Every word the Outlook view shows, in one place, as validated at gates V5 and V7 (2026-11-17,
// both accepted with caveats). A month with `live` set is the model's current outlook; the others
// are hindcasts. Numbers and periods come from the data files (median_years, nrt_months); only the
// December 2025 reference scores (per target month) and the season caveats (per calendar month)
// the gates wrote by hand are kept here, and a month without them leaves that sentence out.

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

/** Gate V5 reference scores that the data files do not carry, by target month. */
export const MONTH_FACTS = {
  '2025-12': {
    references: 'The past-rate rule (based on whether last month was above usual) also scored 0.22; a flat 45% scored 0.24. One month says little.',
  },
};

/** Gate V5 season caveats, by calendar month (1-12), so any year's December or January gets its own. */
export const SEASON_CAVEATS = {
  12: "December is late season in the Northeast and after the rains begin in central Brazil, so 'usual' means very different amounts of fire from region to region.",
  1: 'January is the rainy season across most of Brazil but the start of the dry season in the far north. Less reliable here.',
};
export const seasonCaveat = (ym) => SEASON_CAVEATS[Number(ym.slice(5, 7))] ?? null;
// The season caveats describe Brazil; a 1° square outside this box does not get them.
export const BRAZIL_BOX = [-74, -34, -34, 6];
export const inBrazilBox = (w, s) => w >= BRAZIL_BOX[0] && w < BRAZIL_BOX[2] && s >= BRAZIL_BOX[1] && s < BRAZIL_BOX[3];

/** "Aug-Oct 2026", "Oct 2026" or "Nov 2025-Feb 2026" for a [first, last] pair of "YYYY-MM". */
export const monthSpan = ([a, b]) => {
  const short = (ym) => MON[Number(ym.slice(5, 7)) - 1];
  if (a === b) return `${short(a)} ${a.slice(0, 4)}`;
  if (a.slice(0, 4) === b.slice(0, 4)) return `${short(a)}-${short(b)} ${a.slice(0, 4)}`;
  return `${short(a)} ${a.slice(0, 4)}-${short(b)} ${b.slice(0, 4)}`;
};

// Transition months, when rain onset or retreat decides the month (method.md section 7, gate V4).
export const isTransition = (ym) => [10, 11, 12, 2, 3, 4].includes(Number(ym.slice(5, 7)));
const fullDay = (d) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;

export const COPY = {
  tab: 'Outlook',
  tagExperimental: 'Experimental',
  tagKind: (m) => (m.live ? 'Outlook' : 'Hindcast'),
  title: (m) => (m.live
    ? `${monthName(m.target)} outlook, from data through ${fullDay(m.basedOn)} (does not include fires detected so far this month).${isTransition(m.target) ? ` ${MONTHS[Number(m.target.slice(5, 7)) - 1]} is a transition month; low confidence.` : ''}`
    : m.checked ? `Hindcast for ${monthName(m.target)}, checked against what happened` : `Hindcast for ${monthName(m.target)}, not checked: our archive ends ${monthName(m.archiveEnd)}.`),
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

  // V4 text, with the target month in place of the relative one, as the V4 hindcast rule allows.
  caveatLead: 'Experimental.',
  caveat: (m) => `Chance that ${monthName(m.target)} hotspot activity in this 1° square is above its usual (median) level, learned only from past satellite hotspot counts. No rainfall, weather or drought data. Not a fire-danger rating or a count of fires. For fire danger, see `,
  linkInpe: { text: 'INPE Risco de Fogo', href: 'https://terrabrasilis.dpi.inpe.br/queimadas/portal/' },
  linkGwis: { text: 'GWIS', href: 'https://gwis.jrc.ec.europa.eu/' },
  // GWIS is the fire-danger link everywhere; INPE Risco de Fogo only for an area known to be in Brazil.
  dangerLinks: (inBrazil) => (inBrazil ? [COPY.linkInpe, COPY.linkGwis] : [COPY.linkGwis]),

  mapTitle: (m, layer) => (layer === 'happened' ? `What happened, ${monthName(m.target)}` : `Chance of above-usual activity, ${monthName(m.target)}`),
  mapSub: (m, layer) => (m.live ? `1° squares · data through ${dayName(m.basedOn)}` : layer === 'happened' ? `1° squares · outcome, ${monthName(m.target)}` : `1° squares · model trained on years to ${m.trainedTo.slice(0, 4)}`),
  mapLabel: 'Outlook map in 1° squares. Arrow keys move one square, Shift and an arrow five, Enter picks the square.',
  bins: ['under 35%', '35–45%', '46–54% even chance', '55–64%', '65% or more'],
  noSkillKey: 'no skill here',
  // One hatch for both no-skill reasons; the key names both once a tile failed the skill gate.
  noSkillBothKey: 'no skill here: little activity, or did not beat persistence',
  // Physical-plausibility condition at gate V9 C3: shown wherever a chance is shown.
  limits: 'Predicts season timing, not extreme years; lightning and weather are not modeled.',
  aboveKey: 'above usual',
  belowKey: 'at or below usual',
  noOutcomeKey: 'no outcome recorded',
  legendHindcast: 'Chance of above-usual hotspot activity. Centered on an even chance (50%). Brown leans above usual, teal leans at or below. Hatched: no skill here.',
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
  noSkillValue: 'No skill',
  // Gate V9 rule S: a square whose 10° tile failed the per-tile skill gate. Years from report.json.
  noOutlookValue: 'No outlook',
  noOutlookKey: 'no outlook here',
  noOutlook: (years) => (years ? `No outlook here: it did not beat persistence in ${years[0]}-${years[1]}.` : 'No outlook here: it did not beat persistence.'),
  // Gate V9 C3 math re-check: a passed tile is described only this way, never as accuracy or with its own score.
  tilePassed: (years) => (years ? `This 10° area beat persistence in ${years[0]}-${years[1]}.` : 'This 10° area beat persistence.'),
  noOutlookChecked: (years, value, median) => `${COPY.noOutlook(years)} ${value} fire-cell-days happened; usual is ${median}.`,
  happenedValue: (v) => `${v} fire-cell-days`,
  happenedNote: (above, median) => `${above ? 'above usual' : 'at or below usual'} (${median})`,
  outcome: { with: 'Went with the lean.', against: 'Went against the lean.', none: 'No lean.', close: 'Within 1 fire-cell-day of usual: too close to call from satellite counts.' },
  outcomeNote: 'A 60% lean still goes the other way about 4 times in 10. Judge the hindcast on many squares, not one.',
  noSkillChecked: (value, median) => `No skill here. ${value} fire-cell-days happened; usual is ${median}.`,
  noSkillUnchecked: 'Little or no fire this month here; the model has no skill.',
  notInMonth: (m) => `No ${m.live ? 'outlook' : 'hindcast'} for this square in ${monthName(m.target)}.`,
  noOutcomeSquare: 'No outcome recorded for this square.',
  outside: 'The outlook has no squares in this area.',
  noSquares: 'No outlook squares fall in this area.',
  notChecked: (m) => (m.live ? `Not checked yet: ${monthName(m.target)} is still under way.` : `Not checked: our archive ends ${monthName(m.archiveEnd)}.`),
  lowConfidence: 'Low confidence.',
  barStart: '0%',
  barMid: '50% even chance',
  barEnd: '100%',

  areaChecked: ({ withLean, called, close, noLean }) => [`${withLean} of ${called} squares went with the lean`, close ? `${close} too close to call` : null, noLean ? `${noLean} no lean` : null].filter(Boolean).join(', ') + '.',
  areaUnchecked: ({ above, skill }) => `${above} of ${skill} squares lean above usual.`,
  areaLabel: 'Area',

  baseRate: (m) => (m.baseRate == null ? null : `In a typical month about ${pct(m.baseRate)} of squares end above usual; in ${monthName(m.target)}, ${pct(m.summary.shareAbove)} did.`),
  brier: (m) => `${monthName(m.target)}: Brier ${m.summary.brier.toFixed(2)} (0 is perfect).${MONTH_FACTS[m.target]?.references ? ` ${MONTH_FACTS[m.target].references}` : ''}`,
  aggregate: (m) => `Squares at 50% or more ended above usual ${m.summary.halfAbove} of ${m.summary.half} times (${pct(m.summary.halfAbove / m.summary.half)}), against ${pct(m.summary.shareAbove)} of all squares.`,
  monthScore: 'Month score',
  scored: 'How it scored',
  about: 'About this outlook',
  usesLabel: 'Uses hotspots to',
  builtLabel: 'Built',

  issuedLabel: 'Run as if issued',
  issued: (m) => `${dayName(dayAfter(m.basedOn))}, using hotspots to ${dayName(m.basedOn)}`,
  modelLabel: 'Model',
  model: (m) => `Trained on years to ${m.trainedTo.slice(0, 4)}`,
  trackLabel: 'Track record',
  track: (s) => `Over ${s.from}-${s.to} its Brier score was ${pct(s.bss)} better (95% CI ${(s.ci[0] * 100).toFixed(1)}–${pct(s.ci[1], 1)}) than the past-rate rule, in squares with usual activity above 1. Trained on years to ${s.trainedTo}; the model was chosen using ${s.from}-${s.to} scores.`,
  trackNote: 'Validated on standard-processing data (2022-2025); near-real-time months are provisional. August and September 2023 are missing from the test set (partial July 2023).',

  tableToggle: 'Show as table',
  tableCaption: (m) => `${m.live ? `${monthName(m.target)} outlook` : `Hindcast for ${monthName(m.target)}`}, one row per 1° square, sorted by chance; no-skill squares last.`,
  tableCorner: 'Square',
  tableColumns: (m) => (m.checked
    ? ['Hindcast (%)', 'Usual (median)', 'What happened (fire-cell-days)', 'Above usual', 'Went with the lean']
    : [m.live ? 'Outlook (%)' : 'Hindcast (%)', 'Usual (median)']),
  yes: 'yes',
  no: 'no',
  tableOutcome: { with: 'yes', against: 'no', none: 'no lean', close: 'too close to call', noskill: 'no skill', missing: 'no outcome' },

  loading: 'Loading the outlook',
  error: 'The outlook data did not load.',
  liveFailed: 'The current outlook did not load.',
  errorHint: 'Check your connection and try again.',
  retry: 'Try again',
};
