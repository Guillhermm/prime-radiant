import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ANALYTICS_SCRIPT = '/_vercel/insights/script.js';
const PAGES_ORIGIN = /^https:\/\/[^/]+\/pages\//;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
};

// Mirrors what Vercel serves as static files: the top-level entries .vercelignore re-includes with "!/name",
// the header rules that match the path, the redirects and the internal rewrites from vercel.json (redirects first, then files,
// then rewrites, as on Vercel). `extra` adds dev-only folders (fixtures).
// A folder vercel.json rewrites to an external origin (/data/ to the R2 bucket) is served from the
// local folder of that name instead, so local runs use the local data/. The rewrites to the
// bucket's pages/ (the fire pages) are served from `pagesDir`, raw/pages by default.
// The subset of Vercel's path syntax vercel.json uses: literals, :name, :name* and :name(regex).
const compileRoute = (source) => {
  const names = [];
  let re = '';
  // A :name(regex) group may hold one level of parentheses, as in a lookahead.
  for (const [, name, mod, literal] of source.matchAll(/:(\w+)(\((?:[^()]|\([^()]*\))*\)|\*)?|([^:]+)/g)) {
    if (literal) { re += literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
    names.push(name);
    re += mod === '*' ? '(.*)' : mod ?? '([^/]+)';
  }
  return { re: new RegExp(`^${re}$`), names };
};

const route = (rules, path) => {
  for (const rule of rules) {
    const m = rule.compiled.re.exec(path);
    if (!m) continue;
    const params = Object.fromEntries(rule.compiled.names.map((n, i) => [n, m[i + 1]]));
    return { rule, destination: rule.destination.replace(/:(\w+)\*?/g, (_, n) => params[n] ?? '') };
  }
  return null;
};

export const loadSite = async (root, { extra = [], pagesDir = join(root, 'raw', 'pages') } = {}) => {
  const config = JSON.parse(await readFile(join(root, 'vercel.json'), 'utf8'));
  const ignore = await readFile(join(root, '.vercelignore'), 'utf8');
  const rewritten = (config.rewrites ?? []).filter((r) => /^https:\/\//.test(r.destination)).map((r) => /^\/([^/]+)\/:path\*$/.exec(r.source)?.[1]).filter(Boolean);
  const allowed = [...ignore.matchAll(/^!\/([^/\s]+)\s*$/gm)].map((m) => m[1]).concat(rewritten, extra);
  const headerRules = config.headers.map((h) => ({ compiled: compileRoute(h.source), values: Object.fromEntries(h.headers.map((x) => [x.key, x.value])) }));
  // `headers` is the app's own rule (the first), for callers that answer a request themselves.
  const headers = headerRules[0].values;
  const compile = (r) => ({ ...r, compiled: compileRoute(r.source) });
  const rewrites = (config.rewrites ?? []).filter((r) => r.destination.startsWith('/') || PAGES_ORIGIN.test(r.destination)).map(compile);
  return { root: resolve(root), pagesDir: resolve(pagesDir), allowed, headers, headerRules, redirects: (config.redirects ?? []).map(compile), rewrites };
};

export const createStaticServer = (site) => createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const matched = Object.assign({}, ...site.headerRules.filter((h) => h.compiled.re.test(url.pathname)).map((h) => h.values));
  const send = (status, extraHeaders = {}, body) => { res.writeHead(status, { ...matched, ...extraHeaders }); res.end(body); };
  let path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return send(400);
  }
  // Vercel injects the Web Analytics script on deployments only: an empty one keeps local runs quiet.
  if (path === ANALYTICS_SCRIPT) return send(200, { 'content-type': TYPES['.js'] }, '');
  const redirect = route(site.redirects, path);
  if (redirect) return send(redirect.rule.permanent ? 308 : 307, { location: redirect.destination + url.search });
  const read = async (p) => {
    const file = resolve(join(site.root, p.endsWith('/') ? `${p}index.html` : p));
    const top = file.slice(site.root.length + 1).split(sep)[0];
    if (!file.startsWith(site.root + sep) || !site.allowed.includes(top) || file.endsWith('.test.js')) return null;
    try {
      return { type: TYPES[extname(file)] ?? 'application/octet-stream', body: await readFile(file) };
    } catch {
      return null;
    }
  };
  // A page rewrite reads inside pagesDir only; nothing else under raw/ is ever served.
  const readPage = async (rel) => {
    const file = resolve(join(site.pagesDir, rel));
    if (!file.startsWith(site.pagesDir + sep)) return null;
    try {
      return { type: TYPES[extname(file)] ?? 'application/octet-stream', body: await readFile(file) };
    } catch {
      return null;
    }
  };
  const rewritten = async () => {
    const rw = route(site.rewrites, path);
    if (!rw) return null;
    return PAGES_ORIGIN.test(rw.destination) ? readPage(rw.destination.replace(PAGES_ORIGIN, '')) : read(rw.destination);
  };
  const hit = (await read(path)) ?? (await rewritten());
  if (!hit) return send(404);
  return send(200, { 'content-type': hit.type }, hit.body);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const server = createStaticServer(await loadSite(root, { extra: ['fixtures'] }));
  server.listen(8433, '127.0.0.1', () => console.log('http://127.0.0.1:8433/'));
}
