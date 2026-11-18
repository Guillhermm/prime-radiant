import { validateBbox } from '../state.js';
import { h } from './h.js';
import { segmented } from './segmented.js';
import { RADIUS_MAX, RADIUS_MIN, SHAPE_ERRORS, SHAPE_FORM_NOTE, roundShape, shapeBbox, shapeError } from '../shapes.js';

export const FIELDS = [
  { key: 'south', label: 'South', hint: 'latitude' },
  { key: 'west', label: 'West', hint: 'longitude' },
  { key: 'north', label: 'North', hint: 'latitude' },
  { key: 'east', label: 'East', hint: 'longitude' },
];
export const CIRCLE_FIELDS = [
  { key: 'lat', label: 'Latitude', hint: 'center' },
  { key: 'lon', label: 'Longitude', hint: 'center' },
  { key: 'km', label: 'Radius', hint: 'km' },
];
const NUM_RE = /^-?\d+([.,]\d+)?$/;
const LIMITS = { south: 90, north: 90, west: 180, east: 180, lat: 90, lon: 180 };
export const CIRCLE_TOO_SMALL = 'Too small: no 0.1° square has its center inside. Use a larger radius.';

const readNumber = (raw, key) => {
  const v = String(raw ?? '').trim();
  if (!v) return { error: 'Required' };
  if (!NUM_RE.test(v)) return { error: 'Enter a number, for example -15.3' };
  const n = Number(v.replace(',', '.'));
  if (LIMITS[key] && Math.abs(n) > LIMITS[key]) return { error: `Must be between -${LIMITS[key]} and ${LIMITS[key]}` };
  return { n };
};

export const circleToInputs = (shape) => (shape ? { lat: String(shape.lat), lon: String(shape.lon), km: String(shape.km) } : { lat: '', lon: '', km: '' });

/**
 * inputs: lat, lon and km strings. Returns {shape, bbox, errors}: the circle rounded as the link
 * keeps it (2 decimals, whole km) and its bounding box, or nulls with a message per field, or on
 * 'bbox' when the circle holds no cell center.
 */
export const parseCircleInputs = (inputs) => {
  const errors = {};
  const nums = {};
  for (const { key } of CIRCLE_FIELDS) {
    const r = readNumber(inputs[key], key);
    if (r.error) errors[key] = r.error;
    else nums[key] = r.n;
  }
  if (!errors.km && !(nums.km >= RADIUS_MIN && nums.km <= RADIUS_MAX)) errors.km = SHAPE_ERRORS.radius;
  if (Object.keys(errors).length) return { shape: null, bbox: null, errors };
  const shape = roundShape({ kind: 'circle', lon: nums.lon, lat: nums.lat, km: nums.km });
  const why = shapeError(shape);
  if (why === 'radius') return { shape: null, bbox: null, errors: { km: SHAPE_ERRORS.radius } };
  if (why) return { shape: null, bbox: null, errors: { bbox: CIRCLE_TOO_SMALL } };
  return { shape, bbox: shapeBbox(shape), errors };
};

export const bboxToInputs = (bbox) => (bbox
  ? { west: String(bbox[0]), south: String(bbox[1]), east: String(bbox[2]), north: String(bbox[3]) }
  : { west: '', south: '', east: '', north: '' });

// inputs: strings by key. Returns { bbox, errors } where errors maps a field key (or 'bbox' for
// the combined rule) to a message; bbox is null unless everything is valid. A decimal comma is
// accepted. Per-field problems win over the combined message from state.validateBbox.
export const parseBboxInputs = (inputs, { maxAreaDeg2 = Infinity } = {}) => {
  const errors = {};
  const nums = {};
  for (const { key } of FIELDS) {
    const r = readNumber(inputs[key], key);
    if (r.error) errors[key] = r.error;
    else nums[key] = r.n;
  }
  if (Object.keys(errors).length) return { bbox: null, errors };
  const bbox = [nums.west, nums.south, nums.east, nums.north];
  const reason = validateBbox(bbox, { maxAreaDeg2 });
  if (reason) return { bbox: null, errors: { bbox: reason } };
  return { bbox, errors };
};

export const mountPresets = (container, { presets = [], onPick }) => {
  const group = h('div', { class: 'chips', role: 'group', 'aria-label': 'Example areas' },
    presets.map((p) => h('button', { type: 'button', class: 'chip', onclick: () => onPick(p) }, p.label)));
  container.append(group);
  return group;
};

/**
 * The Area fields: a Box | Circle switch, then South, West, North and East, or Latitude, Longitude
 * and Radius. A polygon drawn on the map shows as its box with a note; editing any field drops it.
 * `onChange({bbox, shape, errors, valid})`; `set(bbox, shape)` fills the fields from outside.
 */
export const mount = (container, { bbox = null, shape = null, maxAreaDeg2 = Infinity, presets = [], onChange = () => {}, onPreset = () => {} } = {}) => {
  let mode = shape?.kind === 'circle' ? 'circle' : 'box';
  let held = shape?.kind === 'poly' ? shape : null;
  const inputs = {};
  const msgs = {};
  const field = ({ key, label, hint }, value, inputmode = 'decimal') => {
    inputs[key] = h('input', { id: `aoi-${key}`, type: 'text', inputmode, autocomplete: 'off', value, 'aria-describedby': `aoi-${key}-msg aoi-bbox-msg aoi-note` });
    msgs[key] = h('p', { class: 'field-msg', id: `aoi-${key}-msg` });
    return h('div', { class: 'field' }, h('label', { for: `aoi-${key}` }, label, h('span', { class: 'hint' }, ` (${hint})`)), inputs[key], msgs[key]);
  };
  const initial = bboxToInputs(mode === 'box' ? bbox : null);
  const initialCircle = circleToInputs(mode === 'circle' ? shape : null);
  const row = h('div', { class: 'aoi-fields' }, FIELDS.map((f) => field(f, initial[f.key])));
  const circleRow = h('div', { class: 'aoi-fields aoi-circle' }, CIRCLE_FIELDS.map((f) => field(f, initialCircle[f.key], f.key === 'km' ? 'numeric' : 'decimal')));
  const bboxMsg = h('p', { class: 'field-msg', id: 'aoi-bbox-msg' });
  const note = h('p', { class: 'hint aoi-note', id: 'aoi-note', hidden: true });
  const setNote = (text) => { note.textContent = text ?? ''; note.hidden = !text; };
  const keys = () => (mode === 'circle' ? CIRCLE_FIELDS : FIELDS).map((f) => f.key);

  const refresh = () => {
    const values = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]));
    const touched = keys().some((k) => values[k].trim());
    const parsed = mode === 'circle' ? parseCircleInputs(values) : { ...parseBboxInputs(values, { maxAreaDeg2 }), shape: null };
    const { errors } = parsed;
    // An untouched form is "incomplete", not "wrong": no messages until the user types.
    for (const k of Object.keys(inputs)) {
      const show = touched && keys().includes(k) ? errors[k] ?? '' : '';
      msgs[k].textContent = show;
      if (show) inputs[k].setAttribute('aria-invalid', 'true');
      else inputs[k].removeAttribute('aria-invalid');
    }
    bboxMsg.textContent = touched ? errors.bbox ?? '' : '';
    const sh = parsed.shape ?? (held && parsed.bbox ? held : null);
    onChange({ bbox: parsed.bbox, shape: sh, errors, valid: parsed.bbox !== null });
  };
  const switchTo = (m) => {
    mode = m;
    seg.set(m);
    row.hidden = m !== 'box';
    circleRow.hidden = m !== 'circle';
  };
  const seg = segmented('Shape', [{ id: 'box', label: 'Box', on: mode === 'box' }, { id: 'circle', label: 'Circle', on: mode === 'circle' }], (m) => {
    held = null;
    setNote(null);
    switchTo(m);
    refresh();
  });
  seg.el.classList.add('aoi-shape');
  switchTo(mode);
  // A drawn polygon is neither Box nor Circle: nothing is picked while the fields hold its box.
  if (held) { seg.set(null); setNote(SHAPE_FORM_NOTE); }
  for (const el of Object.values(inputs)) el.addEventListener('input', () => { if (held) seg.set(mode); held = null; setNote(null); refresh(); });

  const fillBox = (b) => {
    const v = bboxToInputs(b);
    for (const { key } of FIELDS) inputs[key].value = v[key];
  };
  const presetBox = presets.length ? h('div', { class: 'presets' }, h('span', { class: 'label' }, 'Try an example')) : null;
  if (presetBox) mountPresets(presetBox, {
    presets,
    onPick: (p) => {
      held = null;
      switchTo('box');
      fillBox(p.bbox);
      refresh();
      onPreset(p);
    },
  });

  container.append(...[h('fieldset', { class: 'aoi' }, h('legend', {}, 'Area'), seg.el, note, row, circleRow, bboxMsg), presetBox].filter(Boolean));
  refresh();
  return {
    /** Sets the fields; any note goes, since the numbers it described were replaced. A circle switches to Circle; a polygon shows its box with a note. */
    set(b, s = null) {
      setNote(null);
      held = b && s?.kind === 'poly' ? s : null;
      if (b && s?.kind === 'circle') {
        switchTo('circle');
        const v = circleToInputs(s);
        for (const { key } of CIRCLE_FIELDS) inputs[key].value = v[key];
      } else {
        switchTo('box');
        fillBox(b);
        if (held) { seg.set(null); setNote(SHAPE_FORM_NOTE); }
      }
      refresh();
    },
    /** A line under the Area legend about what the numbers mean (null removes it); the next edit removes it too. */
    note: setNote,
    focus: () => (mode === 'circle' ? inputs.lat : inputs.south).focus(),
  };
};
