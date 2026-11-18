import { h } from './h.js';
import { icon } from './icons.js';
import { outlineRings } from '../regions.js';
import { formatCount } from '../format.js';
import {
  POLY_MAX, SHAPE_ERRORS, haversineKm, roundShape, sameShape, selfIntersects, shapeBbox, shapeError, shapeMask, shapeSetText, simplifyRing, wouldCross,
} from '../shapes.js';

export const MAP_DEFAULT = { center: [-15, -55], zoom: 3 };
const PRECISION = 4;
const MIN_SIDE = 0.1; // one grid cell; a smaller box would hold no cell center

const round = (x) => Number(x.toFixed(PRECISION));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// A click point is {lat, lng}. The box is clamped to the world; the form rules (west < east,
// south < north) hold by construction, and null means the two points are the same place.
export const bboxFromCorners = (a, b) => {
  const lons = [a.lng, b.lng].map((v) => clamp(v, -180, 180));
  const lats = [a.lat, b.lat].map((v) => clamp(v, -90, 90));
  const bbox = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)].map(round);
  return bbox[0] < bbox[2] && bbox[1] < bbox[3] ? bbox : null;
};

export const sameBbox = (a, b) => (a === null || b === null ? a === b : a.every((v, i) => v === b[i]));

export const isTooSmall = (bbox) => bbox[2] - bbox[0] < MIN_SIDE || bbox[3] - bbox[1] < MIN_SIDE;

// Leaflet bounds are [[south, west], [north, east]].
export const bboxToBounds = ([w, s, e, n]) => [[s, w], [n, e]];
export const boundsToBbox = ([[s, w], [n, e]]) => [w, s, e, n];
/** Rings of [lon, lat] corners as Leaflet [lat, lng] rings; drawn as one path, the even-odd fill keeps holes open. */
export const ringsToLatLngs = (rings) => rings.map((ring) => ring.map(([lon, lat]) => [lat, lon]));

const deg = (v, pos, neg) => `${Math.abs(v).toFixed(1)}°${v < 0 ? neg : pos}`;
/** "Area set: 8.0°S to 12.5°S, 45.0°W to 50.0°W." for [west, south, east, north]: north then south, east then west. */
export const areaSetText = ([w, s, e, n]) => `Area set: ${deg(n, 'N', 'S')} to ${deg(s, 'N', 'S')}, ${deg(e, 'E', 'W')} to ${deg(w, 'E', 'W')}.`;

export const ARM_TEXT = 'Click two opposite corners.';
/** The armed hint while a region's outline is shown. */
export const outlineHint = (name) => `${name || 'Region'} boundary. Draw a shape to replace it.`;

export const TOOLS = [
  { id: 'rect', icon: 'toolRect', label: 'Rectangle' },
  { id: 'circle', icon: 'toolCircle', label: 'Circle' },
  { id: 'triangle', icon: 'toolTriangle', label: 'Triangle' },
  { id: 'poly', icon: 'toolPolygon', label: 'Polygon' },
  { id: 'lasso', icon: 'toolLasso', label: 'Freehand lasso' },
];

// The hints say Tap on a coarse pointer (a finger) and Click otherwise.
const verb = (touch) => (touch ? 'Tap' : 'Click');
export const crossText = ({ touch = false } = {}) => `That edge would cross another. ${verb(touch)} somewhere else or undo.`;
export const tooSmallBox = ({ touch = false } = {}) => `That area is too small. ${verb(touch)} two corners at least 0.1 degrees apart.`;

/** The status line for `tool` with `n` points placed; `touch` words it for a finger. */
export const stepText = (tool, n, { touch = false } = {}) => {
  const v = verb(touch);
  if (tool === 'rect') return n ? `First corner set. ${v} the opposite corner.` : `${v} two opposite corners.`;
  if (tool === 'circle') return n ? `${v} the edge to set the radius.` : `${v} the center of the circle.`;
  if (tool === 'triangle') return n ? `Point ${n} of 3 set.` : `${v} three points.`;
  if (tool === 'lasso') return 'Drag around the area. Release to close.';
  if (!n) return `${v} to add points. ${v} the first point to close.`;
  if (n >= POLY_MAX) return 'Point limit reached. Close the shape.';
  if (n < 3) return `${n} ${n === 1 ? 'point' : 'points'}. Keep ${touch ? 'tapping' : 'clicking'}.`;
  return touch ? `${n} points. Tap the first point or Finish to close.` : `${n} points. Click the first point, double-click or press Enter to close.`;
};

const coarse = () => Boolean(globalThis.matchMedia?.('(pointer: coarse)').matches);

const vendorUrl = (name) => new URL(`../../vendor/leaflet/${name}`, import.meta.url).href;

let loading = null;
// Leaflet is a classic script that sets window.L; loaded once, on first use.
const loadLeaflet = () => {
  if (globalThis.L) return Promise.resolve(globalThis.L);
  loading ??= new Promise((resolve, reject) => {
    document.head.append(h('link', { rel: 'stylesheet', href: vendorUrl('leaflet.css') }));
    const script = h('script', { src: vendorUrl('leaflet.js') });
    script.addEventListener('load', () => resolve(globalThis.L));
    script.addEventListener('error', () => { loading = null; reject(new Error('Leaflet failed to load')); });
    document.head.append(script);
  });
  return loading;
};

const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';


const MULTI_POINT = { rect: 2, circle: 2, triangle: 3, poly: POLY_MAX };
const remPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
const formatKm = (km) => formatCount(Math.round(km));
const clampPt = ({ lat, lng }) => [clamp(lng, -180, 180), clamp(lat, -90, 90)];
const toLatLng = ([lon, lat]) => [lat, lon];

/**
 * mount(container, {bbox, shape, outline, onChange, skipTo}). Five draw tools: rectangle, circle,
 * triangle and polygon by clicks, and a freehand lasso by dragging. A rectangle is a box; the other
 * tools commit a shape (shapes.js), drawn as the 0.1 deg squares that count (solid, stepped) over the
 * geometry drawn (dashed). `outline` ({rings, name}, rings from regions.outlineRings) is a region's
 * stepped boundary, shown instead of its box until something is drawn. `onChange(bbox, shape)` fires
 * only for user edits, so a form `setBbox` never loops back. Escape cancels the shape in progress and
 * disarms; Undo, Backspace or Delete remove the last point; Enter or a double-click closes a polygon.
 * Desktop: a toolbar over a collapsible map. Phone: hidden until `openFull()`, then full screen with
 * Done and Cancel (Cancel restores the area from when it opened) and the tools in a bottom dock.
 * show() and openFull() arm the rectangle.
 * Returns {setBbox(bbox, outline, shape), show(), openFull(), closeFull(), destroy()}.
 */
export const mount = (container, { bbox = null, shape = null, outline = null, onChange = () => {}, skipTo = '#main-view' } = {}) => {
  let L = null;
  let map = null;
  let current = bbox;
  let currentShape = shape;
  let rings = shape ? outlineRings(shapeMask(shape)) : outline?.rings ?? null;
  let regionName = shape ? null : outline?.name ?? null;
  let saved = null;
  let committed = [];
  let draft = [];
  let tool = null;
  let pts = [];
  let cursor = null;
  let refused = false;
  let nearFirst = false;
  let failed = null; // the last shape that failed, drawn in error ink until the next action
  let stroke = null; // the lasso's points while the pointer is down
  let strokeId = null;
  let lastPx = null;

  const say = h('span', { role: 'status' });
  const live = h('span', { class: 'map-live', 'aria-hidden': 'true' });
  const status = h('p', { class: 'map-status' }, say, live);
  const finishChip = h('button', { type: 'button', class: 'btn btn-primary map-finish-chip', hidden: true }, icon('check'), 'Finish shape');
  const hud = h('div', { class: 'map-hud' }, status, finishChip);
  const tip = (b, label) => { b.setAttribute('aria-label', label); b.dataset.tip = label; };
  const button = (cls, ic, label, attrs = {}) => {
    const b = h('button', { type: 'button', class: `icon-btn map-tool ${cls}`, ...attrs }, icon(ic));
    tip(b, label);
    return b;
  };
  const toolBtns = TOOLS.map((t) => button(t.id === 'rect' ? 'map-draw' : `map-${t.id}`, t.icon, t.label, { 'aria-pressed': 'false', 'data-tool': t.id }));
  const undo = button('map-undo', 'undo', 'Undo last point', { 'aria-disabled': 'true' });
  const finishBtn = h('button', { type: 'button', class: 'btn btn-primary map-finish', disabled: true }, icon('check'), 'Finish');
  const clear = button('map-clear', 'eraser', 'Clear area');
  const toggle = button('map-toggle', 'map', 'Show map', { 'aria-expanded': 'false', 'aria-controls': 'map-body' });
  const done = h('button', { type: 'button', class: 'btn btn-primary map-done' }, 'Done');
  const cancel = h('button', { type: 'button', class: 'btn btn-ghost map-cancel' }, 'Cancel');
  const skip = h('a', { class: 'skip-link', href: skipTo }, 'Skip map');
  const canvas = h('div', {
    class: 'map-canvas', role: 'group',
    'aria-label': 'Map for drawing an area. Optional: the Area fields hold the same values',
  });
  const actions = h('div', { class: 'map-actions is-idle' }, undo, finishBtn);
  const body = h('div', { class: 'map-body is-collapsed', id: 'map-body', inert: '' }, h('div', { class: 'map-body-inner' }, canvas, hud));
  const bar = h('div', { class: 'map-bar' }, h('span', { class: 'map-label', text: 'Map' }),
    h('div', { class: 'map-tools' }, h('div', { class: 'map-shapes', role: 'group', 'aria-label': 'Draw tool' }, toolBtns), actions, h('div', { class: 'map-misc' }, clear, toggle)));
  const full = h('div', { class: 'map-full-bar' }, cancel, h('h2', { class: 'map-full-title', text: 'Draw an area' }), done);
  const panel = h('section', { class: 'map-panel', 'aria-label': 'Map picker' }, skip, full, bar, body);
  container.replaceChildren(panel);

  const isFull = () => panel.classList.contains('is-full');
  // When the map opens from a click, focus lands on Rectangle quietly (no ring, no tip) until a key is pressed.
  let lastInput = 'pointer';
  const onPointer = () => { lastInput = 'pointer'; };
  const onKey = () => { lastInput = 'key'; };
  document.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('keydown', onKey, true);
  const focusFirstTool = () => {
    const b = toolBtns[0];
    b.classList.toggle('is-quiet', lastInput === 'pointer');
    b.focus();
  };
  toolBtns.forEach((b) => {
    b.addEventListener('blur', () => b.classList.remove('is-quiet'));
    b.addEventListener('keydown', () => b.classList.remove('is-quiet'));
  });
  const tell = (msg, { error = false } = {}) => {
    say.replaceChildren(...(error ? [icon('warning', 'map-warn')] : []), msg);
    status.classList.toggle('is-error', error);
    live.textContent = '';
  };
  const paintClear = () => {
    if (current) clear.removeAttribute('aria-disabled');
    else clear.setAttribute('aria-disabled', 'true');
  };
  const closable = () => tool === 'poly' && pts.length >= 3 && !selfIntersects(pts);
  const paintActions = () => {
    const busy = Boolean(tool && tool !== 'lasso' && pts.length);
    actions.classList.toggle('is-idle', !busy);
    if (pts.length) undo.removeAttribute('aria-disabled');
    else undo.setAttribute('aria-disabled', 'true');
    finishBtn.hidden = tool !== 'poly';
    finishBtn.disabled = !closable();
    finishChip.hidden = !closable();
    canvas.classList.toggle('is-sketching', busy);
  };
  paintClear();

  // The OSM tiles stay light in both themes, so the overlays use fixed light inks.
  const ink = (name = '--color-map-ink') => getComputedStyle(panel).getPropertyValue(name).trim();
  const add = (list, layer) => { list.push(layer.addTo(map)); return layer; };

  const drawCommitted = ({ enter = false } = {}) => {
    if (!map) return;
    committed.forEach((l) => l.remove());
    committed = [];
    if (!current) return;
    const c = ink();
    const className = `map-committed${enter ? ' map-enter' : ''}`;
    const fill = { color: c, weight: 2, fillOpacity: 0.15, interactive: false, className };
    add(committed, rings ? L.polygon(ringsToLatLngs(rings), fill) : L.rectangle(bboxToBounds(current), fill));
    // The drawn outline goes over the squares' fill, so its dashes keep full contrast.
    if (currentShape) {
      const geo = { color: c, weight: 2, dashArray: '5 4', fill: false, interactive: false, className };
      add(committed, currentShape.kind === 'circle'
        ? L.circle([currentShape.lat, currentShape.lon], { ...geo, radius: currentShape.km * 1000 })
        : L.polygon(currentShape.ring.map(toLatLng), geo));
    }
  };

  let frame = 0;
  const paintDraft = () => {
    frame = 0;
    // The committed area dims while a new shape is under way.
    canvas.classList.toggle('is-sketching', Boolean(stroke || (tool && pts.length)));
    if (!map) return;
    draft.forEach((l) => l.remove());
    draft = [];
    const c = ink();
    const err = ink('--color-map-error');
    const line = { color: c, weight: 2, dashArray: '6 4', interactive: false, fill: false };
    const vertex = (p, r = 5) => add(draft, L.circleMarker(toLatLng(p), { radius: r, color: c, weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false }));
    if (failed) {
      const style = { color: err, weight: 2, dashArray: '6 4', fill: false, interactive: false };
      add(draft, failed.kind === 'circle' ? L.circle([failed.lat, failed.lon], { ...style, radius: failed.km * 1000 }) : L.polygon(failed.ring.map(toLatLng), style));
    }
    if (stroke) { add(draft, L.polyline(stroke.map(toLatLng), line)); return; }
    if (!tool || !pts.length) return;
    const cur = cursor && clampPt(cursor);
    if (tool === 'rect') {
      if (cur) add(draft, L.rectangle(bboxToBounds(bboxFromCorners({ lng: pts[0][0], lat: pts[0][1] }, cursor) ?? [...pts[0], ...pts[0]]), { ...line, fill: true, fillOpacity: 0.08 }));
      vertex(pts[0]);
      return;
    }
    if (tool === 'circle') {
      if (cur) {
        const km = haversineKm(pts[0], cur);
        add(draft, L.circle(toLatLng(pts[0]), { ...line, radius: km * 1000, fill: true, fillOpacity: 0.08 }));
        add(draft, L.polyline([toLatLng(pts[0]), toLatLng(cur)], { color: c, weight: 1.5, dashArray: '2 4', interactive: false }));
        const label = h('span', { text: `${formatKm(km)} km` });
        add(draft, L.marker([(pts[0][1] + cur[1]) / 2, (pts[0][0] + cur[0]) / 2], { icon: L.divIcon({ className: 'map-radius', html: label, iconSize: null }), interactive: false, keyboard: false }));
      }
      vertex(pts[0]);
      return;
    }
    if (pts.length >= 3) add(draft, L.polygon(pts.map(toLatLng), { stroke: false, fillColor: c, fillOpacity: 0.08, interactive: false }));
    if (pts.length >= 2) add(draft, L.polyline(pts.map(toLatLng), line));
    if (cur) {
      const to = nearFirst ? pts[0] : cur;
      add(draft, L.polyline([toLatLng(pts.at(-1)), toLatLng(to)], { color: refused ? err : c, weight: 1.5, dashArray: '2 4', interactive: false }));
    }
    pts.forEach((p, i) => vertex(p, i === 0 && nearFirst ? 7 : 5));
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(paintDraft); };

  const syncMap = () => {
    if (!map) return;
    if (tool) map.doubleClickZoom.disable(); else map.doubleClickZoom.enable();
    if (tool === 'lasso') map.dragging.disable(); else map.dragging.enable();
  };
  const pressTools = () => toolBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
  const armText = () => (rings && !currentShape && pts.length === 0 && tool !== 'lasso' ? outlineHint(regionName) : stepText(tool, pts.length, { touch: coarse() }));

  const stopDrawing = () => {
    tool = null;
    pts = [];
    cursor = null;
    stroke = null;
    strokeId = null;
    refused = false;
    nearFirst = false;
    pressTools();
    canvas.classList.remove('is-drawing', 'is-lasso');
    syncMap();
    paintActions();
    paintDraft();
  };
  const arm = (id = 'rect') => {
    tool = id;
    pts = [];
    stroke = null;
    refused = false;
    nearFirst = false;
    pressTools();
    canvas.classList.add('is-drawing');
    canvas.classList.toggle('is-lasso', id === 'lasso');
    syncMap();
    tell(armText());
    paintActions();
    paintDraft();
  };
  const cancelDrawing = () => { stopDrawing(); tell('Drawing canceled.'); };

  const fitTo = (b) => { if (b && map) map.fitBounds(bboxToBounds(b), { maxZoom: 8, padding: [16, 16] }); };
  const commit = (b, s) => {
    current = b;
    currentShape = s;
    rings = s ? outlineRings(shapeMask(s)) : null;
    regionName = null;
    failed = null;
    stopDrawing();
    drawCommitted({ enter: true });
    paintClear();
    onChange(b, s);
  };
  const finishBox = (b) => {
    if (!b || isTooSmall(b)) { stopDrawing(); tell(tooSmallBox({ touch: coarse() }), { error: true }); return; }
    commit(b, null);
    tell(areaSetText(b));
  };
  // A failed shape keeps the tool armed, so the next try is one gesture away; the area stays as it was.
  const finishShape = (raw) => {
    const s = roundShape(raw);
    const why = shapeError(s);
    if (why) {
      const keep = tool;
      failed = raw;
      arm(keep);
      tell(SHAPE_ERRORS[why === 'vertices' ? 'tooSmall' : why], { error: true });
      return;
    }
    commit(shapeBbox(s), s);
    tell(shapeSetText(s, shapeMask(s)));
  };
  const finishPoly = () => {
    if (tool !== 'poly' || pts.length < 3) return;
    if (selfIntersects(pts)) { refused = true; tell(crossText({ touch: coarse() }), { error: true }); schedule(); return; }
    finishShape({ kind: 'poly', ring: pts });
  };
  const undoPoint = () => {
    if (!tool || !pts.length) return;
    pts.pop();
    refused = false;
    nearFirst = false;
    tell(armText());
    paintActions();
    schedule();
  };

  const px = (p) => map.latLngToContainerPoint(toLatLng(p));
  const pxDist = (a, b) => px(a).distanceTo(px(b));
  const clearFailed = () => { if (failed) { failed = null; schedule(); } };

  const onClick = (ev) => {
    if (!tool || tool === 'lasso') return;
    clearFailed();
    const p = clampPt(ev.latlng);
    if (tool === 'rect') {
      if (!pts.length) { pts = [p]; tell(stepText('rect', 1, { touch: coarse() })); paintActions(); schedule(); return; }
      finishBox(bboxFromCorners({ lng: pts[0][0], lat: pts[0][1] }, ev.latlng));
      return;
    }
    if (tool === 'circle') {
      if (!pts.length) { pts = [p]; tell(stepText('circle', 1, { touch: coarse() })); paintActions(); schedule(); return; }
      finishShape({ kind: 'circle', lon: pts[0][0], lat: pts[0][1], km: haversineKm(pts[0], p) });
      return;
    }
    if (tool === 'poly' && pts.length >= 3 && pxDist(pts[0], p) <= 0.75 * remPx()) { finishPoly(); return; }
    // The second click of a double-click lands on the point just placed.
    if (pts.length && pxDist(pts.at(-1), p) < 4) return;
    if (pts.length >= MULTI_POINT[tool]) { tell(stepText(tool, pts.length, { touch: coarse() })); return; }
    if (wouldCross(pts, p)) { refused = true; tell(crossText({ touch: coarse() }), { error: true }); schedule(); return; }
    pts.push(p);
    refused = false;
    if (tool === 'triangle' && pts.length === 3) { finishShape({ kind: 'poly', ring: pts }); return; }
    tell(stepText(tool, pts.length, { touch: coarse() }));
    paintActions();
    schedule();
  };
  const onMove = (ev) => {
    if (!tool || stroke) return;
    cursor = ev.latlng;
    if (!pts.length) return;
    const p = clampPt(cursor);
    if (tool === 'poly' || tool === 'triangle') {
      nearFirst = tool === 'poly' && pts.length >= 3 && pxDist(pts[0], p) <= 0.75 * remPx();
      refused = !nearFirst && wouldCross(pts, p);
    }
    if (tool === 'circle') live.textContent = ` Radius: ${formatKm(haversineKm(pts[0], p))} km.`;
    schedule();
  };

  // The lasso: one pointer pressed and dragged; a second finger (a pinch) drops the stroke.
  const endStroke = () => {
    const ring = stroke;
    stroke = null;
    strokeId = null;
    if (!ring || ring.length < 3) { schedule(); tell(armText()); return; }
    finishShape({ kind: 'poly', ring: simplifyRing(ring) });
  };
  canvas.addEventListener('pointerdown', (ev) => {
    if (tool !== 'lasso' || !map) return;
    if (strokeId !== null) { stroke = null; strokeId = null; schedule(); return; }
    if (!ev.isPrimary || ev.button !== 0 || ev.target.closest?.('.leaflet-control')) return;
    clearFailed();
    strokeId = ev.pointerId;
    try { canvas.setPointerCapture(ev.pointerId); } catch { /* a synthetic pointer has nothing to capture */ }
    lastPx = map.mouseEventToContainerPoint(ev);
    stroke = [clampPt(map.containerPointToLatLng(lastPx))];
    ev.preventDefault();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (ev.pointerId !== strokeId || !stroke) return;
    const at = map.mouseEventToContainerPoint(ev);
    if (at.distanceTo(lastPx) < 4) return;
    lastPx = at;
    stroke.push(clampPt(map.containerPointToLatLng(at)));
    schedule();
  });
  canvas.addEventListener('pointerup', (ev) => { if (ev.pointerId === strokeId) endStroke(); });
  canvas.addEventListener('pointercancel', (ev) => { if (ev.pointerId === strokeId) { stroke = null; strokeId = null; schedule(); } });
  canvas.addEventListener('keydown', (ev) => {
    if (!tool) return;
    if (ev.key === 'Enter' && tool === 'poly') { ev.preventDefault(); finishPoly(); } else if ((ev.key === 'Backspace' || ev.key === 'Delete') && pts.length) { ev.preventDefault(); undoPoint(); }
  });

  toolBtns.forEach((b) => b.addEventListener('click', () => {
    if (tool === b.dataset.tool) { cancelDrawing(); return; }
    if (!isOpen()) setOpen(true);
    failed = null;
    arm(b.dataset.tool);
  }));
  undo.addEventListener('click', undoPoint);
  finishBtn.addEventListener('click', finishPoly);
  finishChip.addEventListener('click', finishPoly);
  clear.addEventListener('click', () => {
    if (!current) return;
    stopDrawing();
    current = null;
    currentShape = null;
    rings = null;
    regionName = null;
    drawCommitted();
    paintClear();
    tell('Area cleared.');
    onChange(null, null);
  });
  panel.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (tool) { ev.stopPropagation(); cancelDrawing(); } else if (isFull()) closeFull(true);
  });

  const fit = () => {
    if (!map) return;
    map.invalidateSize();
    fitTo(current);
  };

  const init = async () => {
    if (map) return;
    try {
      L = await loadLeaflet();
    } catch {
      tell('The map could not load. Use the Area fields instead.');
      return;
    }
    map = L.map(canvas, {
      center: MAP_DEFAULT.center, zoom: MAP_DEFAULT.zoom, minZoom: 2, maxBounds: [[-90, -180], [90, 180]], maxBoundsViscosity: 1,
      worldCopyJump: false,
    });
    // Leaflet's own prefix carries a flag icon; it is credited in the footer instead. OSM's credit stays.
    map.attributionControl.setPrefix(false);
    L.tileLayer(OSM, { attribution: ATTRIBUTION, maxZoom: 18, noWrap: true }).addTo(map);
    map.on('click', onClick);
    map.on('mousemove', onMove);
    map.on('dblclick', () => { if (tool === 'poly') finishPoly(); });
    syncMap();
    drawCommitted();
    paintDraft();
    fit();
  };

  // The body collapses by height (CSS); while collapsed it is inert, so nothing inside takes focus.
  const isOpen = () => toggle.getAttribute('aria-expanded') === 'true';
  const setOpen = (open) => {
    toggle.setAttribute('aria-expanded', String(open));
    tip(toggle, open ? 'Hide map' : 'Show map');
    body.classList.toggle('is-collapsed', !open);
    body.inert = !open;
    if (open) init().then(fit);
    else if (tool) { stopDrawing(); tell(''); }
  };
  body.addEventListener('transitionend', (ev) => { if (ev.target === body && isOpen()) fit(); });
  toggle.addEventListener('click', () => setOpen(!isOpen()));

  let opener = null;
  const closeFull = (revert) => {
    panel.classList.remove('is-full');
    document.body.classList.remove('map-open');
    stopDrawing();
    if (revert) {
      ({ bbox: current, shape: currentShape, rings, regionName } = saved);
      drawCommitted();
      paintClear();
      onChange(current, currentShape);
    }
    opener?.focus?.();
  };
  done.addEventListener('click', () => closeFull(false));
  cancel.addEventListener('click', () => closeFull(true));

  return {
    setBbox(b, outline = null, s = null) {
      const sh = b ? s : null;
      const ring = sh ? outlineRings(shapeMask(sh)) : b ? outline?.rings ?? null : null;
      const name = !sh && ring ? outline.name ?? null : null;
      if (sameBbox(b, current) && sameShape(sh, currentShape) && (sh || ring === rings) && name === regionName) return;
      current = b;
      currentShape = sh;
      rings = ring;
      regionName = name;
      drawCommitted();
      if (tool && !pts.length) tell(armText());
      paintClear();
      fitTo(b);
    },
    show() {
      if (!isOpen()) setOpen(true);
      arm('rect');
      focusFirstTool();
    },
    openFull() {
      opener = document.activeElement;
      saved = { bbox: current, shape: currentShape, rings, regionName };
      panel.classList.add('is-full');
      document.body.classList.add('map-open');
      setOpen(true);
      arm('rect');
      focusFirstTool();
    },
    /** Leaves full screen keeping the area drawn so far, without moving focus (another overlay takes it). */
    closeFull() {
      if (!isFull()) return;
      opener = null;
      closeFull(false);
    },
    destroy: () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
      map?.remove();
      container.replaceChildren();
    },
  };
};
