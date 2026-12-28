import { VIEWS, DEFAULT_VIEW, isEnabledView } from './views.js';
import { REGION_ID } from '../../core/schema.js';
import { parseShapeParam, shapeBbox, shapeParam } from './shapes.js';

export const LAYERS = ['counts', 'anomaly'];
export const DEFAULT_LAYER = 'counts';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const REGION_ID_RE = REGION_ID;
const NUM_RE = /^-?\d+(\.\d+)?$/;

// The Outlook tab's id is 'hindcast' (views.js); people type and share the word on the tab.
export const VIEW_ALIAS = { outlook: 'hindcast' };

// maxAreaDeg2 (H4, area cap in square degrees) and span (manifest {from, to}) are not
// final: with the defaults, the cap and the date span checks are off.
export const defaultState = ({ span = null } = {}) => ({
  bbox: null,
  // A drawn circle or polygon (shapes.js); bbox is then its bounding box, so box readers keep working.
  shape: null,
  region: null,
  name: null,
  from: span ? span.from : null,
  to: span ? span.to : null,
  view: DEFAULT_VIEW,
  layer: DEFAULT_LAYER,
});

export const validateBbox = (bbox, { maxAreaDeg2 = Infinity } = {}) => {
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) return 'bbox must be four numbers';
  const [w, s, e, n] = bbox;
  if (s < -90 || s > 90 || n < -90 || n > 90) return 'latitude out of range [-90, 90]';
  if (w < -180 || w > 180 || e < -180 || e > 180) return 'longitude out of range [-180, 180]';
  if (!(w < e)) return 'west must be less than east';
  if (!(s < n)) return 'south must be less than north';
  if ((e - w) * (n - s) > maxAreaDeg2) return `area exceeds the cap of ${maxAreaDeg2} square degrees`;
  return null;
};

export const NAME_MAX = 80;

// An area's name as it may travel in the link: control characters stripped, trimmed, at most
// NAME_MAX characters (code points, so an accent or emoji is never cut in half). Null when nothing is left.
export const cleanName = (raw) => {
  if (typeof raw !== 'string') return null;
  const name = [...raw.replace(/\p{Cc}/gu, '').trim()].slice(0, NAME_MAX).join('').trim();
  return name || null;
};

const validateMonth = (m, span) => {
  if (typeof m !== 'string' || !MONTH_RE.test(m)) return 'date must be YYYY-MM';
  if (span && (m < span.from || m > span.to)) return `date outside the available span ${span.from} to ${span.to}`;
  return null;
};

export const serializeHash = (state) => {
  const parts = [];
  if (state.region) parts.push(`aoi=region:${state.region}`);
  else if (state.shape) parts.push(`aoi=${shapeParam(state.shape)}`);
  else if (state.bbox) parts.push(`aoi=bbox:${state.bbox.join(',')}`);
  if (state.bbox && state.name) parts.push(`name=${encodeURIComponent(state.name)}`);
  if (state.from) parts.push(`from=${state.from}`);
  if (state.to) parts.push(`to=${state.to}`);
  parts.push(`view=${state.view}`, `layer=${state.layer}`);
  return `#${parts.join('&')}`;
};

/** What the status line says about a link's errors: a sentence for an unknown view, then the other fields; '' without errors. */
export const linkMessage = (errors) => {
  const other = errors.filter((e) => e.field !== 'view').map((e) => `${e.field} (${e.reason})`);
  return [
    other.length < errors.length ? 'This link asked for a page that does not exist. Showing the calendar.' : null,
    other.length ? `Ignored from the link: ${other.join('; ')}` : null,
  ].filter(Boolean).join(' ');
};

// Returns { state, errors }. Each invalid field falls back to its default and adds
// { field, reason } to errors. Unknown keys are ignored.
export const parseHash = (hash, { maxAreaDeg2 = Infinity, span = null, views = VIEWS } = {}) => {
  const state = defaultState({ span });
  const errors = [];
  const fail = (field, reason) => errors.push({ field, reason });
  const params = new URLSearchParams(String(hash ?? '').replace(/^#/, ''));

  if (params.has('aoi')) {
    const aoi = params.get('aoi');
    const r = /^region:(.*)$/.exec(aoi);
    if (r) {
      if (REGION_ID_RE.test(r[1])) state.region = r[1];
      else fail('region', 'aoi must be region:<id> with an id like BR-MT');
    }
    const sh = /^(circle|poly):/.test(aoi) ? parseShapeParam(aoi) : null;
    if (sh?.shape) { state.shape = sh.shape; state.bbox = shapeBbox(sh.shape); }
    else if (sh) fail('shape', sh.reason);
    const m = r || sh ? null : /^bbox:([^,]*),([^,]*),([^,]*),([^,]*)$/.exec(aoi);
    const parts = m ? m.slice(1) : [];
    if (!r && !sh && (!m || !parts.every((p) => NUM_RE.test(p)))) fail('bbox', 'aoi must be bbox:west,south,east,north');
    else if (m) {
      const bbox = parts.map(Number);
      const reason = validateBbox(bbox, { maxAreaDeg2 });
      if (reason) fail('bbox', reason);
      else state.bbox = bbox;
    }
  }

  // A name only means something with an area; without one it is dropped quietly.
  if (params.has('name') && state.bbox) {
    const name = cleanName(params.get('name'));
    if (name) state.name = name;
    else fail('name', 'name is empty');
  }

  const dates = {};
  for (const key of ['from', 'to']) {
    if (!params.has(key)) continue;
    const v = params.get(key);
    const reason = validateMonth(v, span);
    if (reason) fail(key, reason);
    else dates[key] = v;
  }
  const from = dates.from ?? state.from;
  const to = dates.to ?? state.to;
  if (from && to && from > to) {
    fail('from', 'from must not be after to');
    fail('to', 'from must not be after to');
  } else {
    if (dates.from) state.from = dates.from;
    if (dates.to) state.to = dates.to;
  }

  if (params.has('view')) {
    const raw = params.get('view');
    const v = Object.hasOwn(VIEW_ALIAS, raw) ? VIEW_ALIAS[raw] : raw;
    if (isEnabledView(v, views)) state.view = v;
    else fail('view', 'unknown view');
  }
  if (params.has('layer')) {
    const v = params.get('layer');
    if (LAYERS.includes(v)) state.layer = v;
    else fail('layer', `unknown layer "${v}"`);
  }
  return { state, errors };
};

export const createStore = (initial) => {
  let state = initial;
  const listeners = new Set();
  return {
    get: () => state,
    set(patch) {
      const next = { ...state, ...patch };
      if (Object.keys(next).every((k) => next[k] === state[k] ||
        (Array.isArray(next[k]) && Array.isArray(state[k]) && next[k].join() === state[k].join()) ||
        (k === 'shape' && next[k] && state[k] && shapeParam(next[k]) === shapeParam(state[k])))) return;
      state = next;
      listeners.forEach((fn) => fn(state));
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
};
