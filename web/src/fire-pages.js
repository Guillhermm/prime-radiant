// The list of country pages (/fires/<country>/, pipeline/pages.js) the Home search sends a country to.

export const FIRE_COUNTRIES_URL = '/fires/countries.json';
const PATH = /^\/fires\/[a-z0-9-]+\/$/;

/** The [{name, path, aliases?}] of a countries.json body, or null when anything in it is not as documented (docs/data.md). */
export const validCountries = (body) => {
  const list = body?.schema === 1 ? body.countries : null;
  if (!Array.isArray(list)) return null;
  const named = (n) => typeof n === 'string' && Boolean(n.trim());
  const ok = list.every((c) => named(c?.name) && typeof c.path === 'string' && PATH.test(c.path)
    && (c.aliases === undefined || (Array.isArray(c.aliases) && c.aliases.every(named))));
  return ok ? list.map(({ name, path, aliases }) => (aliases ? { name, path, aliases } : { name, path })) : null;
};

/** The listed countries; none when the file is missing or invalid. Never rejects. */
export const loadCountries = async (fetchFn = (...a) => fetch(...a)) => {
  try {
    const res = await fetchFn(FIRE_COUNTRIES_URL);
    return (res.ok && validCountries(await res.json())) || [];
  } catch {
    return [];
  }
};

let shared = null;
/** loadCountries() once per visit, for the search and the hottest list alike. Asked for on first use, never at load. */
export const fireCountries = () => { shared ??= loadCountries(); return shared; };
