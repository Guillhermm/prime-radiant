import { indexPlaces, matchPlaces, placeSub } from '../place-search.js';
import { NAME_MAX } from '../state.js';
import { sameBbox } from '../places.js';
import { h } from './h.js';
import { icon } from './icons.js';

export const DEFAULT_NAME = 'Custom area';

/**
 * Next combobox state after a key (WAI-ARIA APG, editable combobox with list autocomplete):
 * Down and Up open the list and move through it, wrapping; Alt+Down opens it without moving;
 * Enter picks the active option; Escape closes an open list. Null when the key is not the
 * combobox's to handle, so Enter can still submit the form and Escape close the sheet.
 */
export const comboKey = (key, { open, active, count }, { alt = false } = {}) => {
  if (key === 'ArrowDown') {
    if (!count) return null;
    if (!open) return { open: true, active: alt ? -1 : 0 };
    return { open: true, active: alt ? active : (active + 1) % count };
  }
  if (key === 'ArrowUp') {
    if (!count) return null;
    if (!open) return { open: true, active: count - 1 };
    return { open: true, active: active <= 0 ? count - 1 : active - 1 };
  }
  if (key === 'Enter') return open && active >= 0 ? { open: false, active: -1, pick: active } : null;
  if (key === 'Escape') return open ? { open: false, active: -1 } : null;
  return null;
};

/** "8 places match" for the polite status line; empty when nothing to say. */
export const countText = (n) => (n ? `${n} ${n === 1 ? 'place matches' : 'places match'}. Up and down arrows to choose.` : '');

/** The Home search's words (docs/ux.md, "First screen"). */
export const SEARCH_COPY = {
  label: 'Find a country, state or province',
  placeholder: 'For example, California',
  loading: 'Loading place names…',
  failed: 'Place names did not load. Pick a square on the map instead.',
  none: (query) => `No place called "${query}". Try the country, or `,
  noCountries: () => 'Country pages did not load. Try a state or province, or ',
  draw: 'draw an area',
};

/**
 * What the Home search says in place of its list: 'loading', 'failed', 'none', 'noCountries' (no match,
 * and no country could have matched: their list is missing, invalid or empty), or null (nothing typed,
 * or there are matches). `status` is where places.json stands: 'loading', 'ready' or 'failed'.
 */
export const searchMessage = ({ query, status, count, countries = true }) => {
  if (!query.trim()) return null;
  if (status !== 'ready') return status;
  if (count) return null;
  return countries ? 'none' : 'noCountries';
};

/**
 * The area's Name, with suggestions from places.json. mount(container, {loadPlaces, onPick}):
 * loadPlaces() resolves to a validated places file or null and is called once, on first focus.
 * onPick(entry) fires when a suggestion is chosen. Returns {value(), set(name, bbox), isPrefilled(), coords(bbox)}:
 * set() fills the field for an area; coords() tells it the area's coordinates changed, and while
 * the user has not typed a name of their own, a different area turns it back into "Custom area".
 * `label`, `placeholder` and `value` set the field's words. `search: {onDraw(input)}` is the Home search:
 * a magnifier, a message while the names load, fail or match nothing (with a button that calls onDraw),
 * and Enter on an open list picks its first match. `loadIndex()` resolves to the entries to search, or
 * null (those of places.json by default), and `order` ranks their kinds on equal matches (matchPlaces).
 */
export const mount = (container, {
  id = 'area-name', label = 'Name', placeholder = null, value = DEFAULT_NAME, search = null,
  loadPlaces = async () => null, loadIndex = async () => { const p = await loadPlaces(); return p && indexPlaces(p); }, order, onPick = () => {},
} = {}) => {
  const listId = `${id}-list`;
  const input = h('input', {
    id, type: 'text', autocomplete: 'off', spellcheck: 'false', maxlength: String(NAME_MAX * 2), value, placeholder,
    role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': listId,
  });
  const list = h('ul', { id: listId, role: 'listbox', class: 'combo-list', 'aria-label': 'Places', hidden: true });
  const status = h('p', { class: 'sr-only', role: 'status' });
  // Pressing the message (or its button) must not blur the field, which would hide it first.
  const msg = search ? h('div', { class: 'combo-msg', hidden: true, onpointerdown: (ev) => ev.preventDefault() }) : null;
  const combo = h('div', { class: 'combo' }, search ? icon('search', 'combo-icon') : null, input, list, msg);
  container.append(h('div', { class: `field name-field${search ? ' place-search' : ''}` }, h('label', { for: id, text: label }), combo, status));

  let index = null;
  let loading = 'loading';
  let requested = false;
  let matches = [];
  let open = false;
  let active = -1;
  let base = { name: value, bbox: null };
  let auto = true;
  let prefilled = true;
  let statusTimer = 0;

  const paint = () => {
    list.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
    const opts = [...list.children];
    opts.forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    if (open && active >= 0) {
      input.setAttribute('aria-activedescendant', opts[active].id);
      opts[active].scrollIntoView?.({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };

  // Shows the message for the current text and returns its words for the status line.
  const paintMessage = () => {
    if (!msg) return '';
    const kind = document.activeElement === input ? searchMessage({ query: input.value, status: loading, count: matches.length, countries: index?.some((e) => e.kind === 'country') }) : null;
    msg.hidden = kind === null;
    if (kind === null) return '';
    if (kind === 'loading' || kind === 'failed') { msg.replaceChildren(SEARCH_COPY[kind]); return SEARCH_COPY[kind]; }
    const text = SEARCH_COPY[kind](input.value.trim());
    msg.replaceChildren(text, h('button', { type: 'button', class: 'btn-inline', text: SEARCH_COPY.draw, onclick: () => { msg.hidden = true; search.onDraw?.(input); } }), '.');
    return `${text}${SEARCH_COPY.draw}.`;
  };

  const pick = (i) => {
    const e = matches[i];
    if (!e) return;
    input.value = e.name;
    base = { name: e.name, bbox: e.bbox };
    auto = true;
    prefilled = false;
    open = false;
    active = -1;
    paint();
    onPick(e);
  };

  const refresh = () => {
    matches = index ? matchPlaces(index, input.value, { order }) : [];
    list.replaceChildren(...matches.map((e, i) => h('li', {
      id: `${listId}-${i}`, role: 'option', class: 'combo-opt', 'aria-selected': 'false',
      onpointerdown: (ev) => ev.preventDefault(), onclick: () => pick(i),
    }, h('span', { class: 'combo-name', text: e.name }), h('span', { class: 'combo-sub', text: placeSub(e) }))));
    open = matches.length > 0 && document.activeElement === input;
    active = -1;
    paint();
    const said = paintMessage();
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { status.textContent = open ? countText(matches.length) : said; }, 400);
  };

  // Focus selects the whole name, so typing replaces it. A click would collapse that selection on
  // mouseup, so the mouseup that follows a pointer focus is canceled.
  let keepSelection = false;
  input.addEventListener('pointerdown', () => { keepSelection = document.activeElement !== input; });
  input.addEventListener('mouseup', (ev) => { if (keepSelection) ev.preventDefault(); keepSelection = false; });
  input.addEventListener('focus', () => {
    input.select();
    if (requested) return;
    requested = true;
    loadIndex().then((found) => {
      index = found;
      loading = index ? 'ready' : 'failed';
      if ((index || search) && document.activeElement === input && input.value !== base.name) refresh();
    }, () => { loading = 'failed'; if (search) refresh(); });
  });
  input.addEventListener('input', () => { auto = false; refresh(); });
  input.addEventListener('blur', () => { open = false; active = -1; paint(); });
  // Tab reaches the message's button, so the message goes only when focus leaves both.
  if (msg) combo.addEventListener('focusout', (ev) => { if (!combo.contains(ev.relatedTarget)) msg.hidden = true; });
  input.addEventListener('keydown', (ev) => {
    if (search && ev.key === 'Enter' && open && active < 0) { ev.preventDefault(); pick(0); return; }
    if (ev.key === 'Escape' && msg && !msg.hidden) { msg.hidden = true; ev.stopPropagation(); return; }
    const next = comboKey(ev.key, { open, active, count: matches.length }, { alt: ev.altKey });
    if (!next) return;
    ev.preventDefault();
    ev.stopPropagation();
    if ('pick' in next) { pick(next.pick); return; }
    ({ open, active } = next);
    paint();
  });

  return {
    value: () => input.value,
    set(name, bbox = null) {
      base = { name: name ?? DEFAULT_NAME, bbox };
      auto = true;
      prefilled = true;
      input.value = base.name;
      open = false;
      paint();
    },
    /** True while the field still shows what set() put there: the user neither typed nor picked a name. */
    isPrefilled: () => auto && prefilled && input.value === base.name,
    coords(bbox) {
      if (!auto || !bbox) return;
      input.value = base.bbox && sameBbox(bbox, base.bbox) ? base.name : DEFAULT_NAME;
    },
    input,
  };
};
