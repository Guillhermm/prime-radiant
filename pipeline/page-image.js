/**
 * Share images of the fire pages: a 1200x630 PNG per page, drawn as SVG and captured with headless
 * Chrome (the driver of the end-to-end tests, no dependency). One browser and one tab, reused for every
 * image: Chrome stops painting the tabs that are not in front, so more tabs stall. Without Chrome, or after a failure, the pages left without an image keep /og-image.png:
 * pass `shareImage: rendered.has(model.path)` to renderPage. The layout is in docs/ux.md section 12.
 */
import fs from 'node:fs';
import path from 'node:path';
import { findChrome, launch } from '../test/e2e/cdp.mjs';
import { MONTH_ABBR } from '../web/src/format.js';
import { count, esc, medianSpan, peakBars, shareLine } from './page-template.js';

const WIDTH = 1200;
const HEIGHT = 630;
const WEB = new URL('../web/', import.meta.url);
const WEIGHTS = [400, 500, 600, 700];
const TIMEOUT = 20_000;

/** The place name as drawn: 76 px, 56 px over 24 characters; over 36, cut at the last space, comma or hyphen that fits. */
export const nameFit = (name) => {
  const chars = [...name];
  const size = chars.length > 24 ? 56 : 76;
  if (chars.length <= 36) return { size, text: name };
  const head = chars.slice(0, 36).join('');
  const cut = /^(.*[^\s,\-–/])[\s,\-–/]/u.exec(head)?.[1] ?? chars.slice(0, 35).join('');
  return { size, text: `${cut}…` };
};

/** The image as an SVG document. Dark only; bars are scaled to the place's own highest median. */
export const shareSvg = (model, mark = '') => {
  const lit = peakBars(model);
  const { size, text } = nameFit(model.name);
  const max = Math.max(0, ...model.typical.map((t) => t.median ?? 0));
  const step = (WIDTH - 128) / 12;
  const years = medianSpan(model.typical);
  const span = `atellite fire record ${model.record.from.slice(0, 4)}–${model.record.to.slice(0, 4)}`;
  const bars = model.typical.map(({ median }, i) => {
    const h = max > 0 && median > 0 ? Math.max(4, (median / max) * 210) : 0;
    const x = 64 + i * step;
    const peak = lit.includes(i + 1);
    return `${h ? `<rect x="${(x + 6).toFixed(1)}" y="${(520 - h).toFixed(1)}" width="${(step - 12).toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(6, h / 2)}" fill="${peak ? '#fbba1f' : '#5b6388'}"/>` : ''
    }${h && count(median) === count(max) ? `<text x="${(x + step / 2).toFixed(1)}" y="${(508 - h).toFixed(1)}" text-anchor="middle" font-size="24" font-weight="600" fill="#eef1f8">${esc(count(median))}</text>` : ''
    }<text x="${(x + step / 2).toFixed(1)}" y="552" text-anchor="middle" font-size="24" fill="#a4adc4">${MONTH_ABBR[i]}</text>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="'Fira Sans', sans-serif">
<rect width="${WIDTH}" height="${HEIGHT}" fill="#0c0d17"/>
<text x="64" y="92" font-size="28" font-weight="500" fill="#a4adc4">${model.country ? `${esc(model.country.name)} · s` : 'S'}${span}</text>
<text x="64" y="176" font-size="${size}" font-weight="700" letter-spacing="-1.5" fill="#eef1f8">${esc(text)}</text>
<text x="64" y="240" font-size="40" font-weight="500" fill="#fbba1f">${esc(shareLine(model))}</text>
${bars}<line x1="64" x2="1136" y1="520.5" y2="520.5" stroke="#5b6388"/>
<text x="64" y="600" font-size="22" fill="#a4adc4">Median fire-cell-days per month${years ? `, ${years.text}` : ''}. Data: NASA FIRMS</text>
${mark}<text x="1136" y="600" text-anchor="end" font-size="24" font-weight="600" letter-spacing="1" fill="#eef1f8">PRIME RADIANT</text>
</svg>`;
};

const markSvg = () => fs.readFileSync(new URL('icons/mark.svg', WEB), 'utf8').trim().replace('<svg ', '<svg x="906" y="573" width="22" height="32" ');

// Runs in the page: the fonts are given as data, so nothing is fetched.
const fontsScript = () => {
  const faces = WEIGHTS.map((w) => [w, fs.readFileSync(new URL(`fonts/fira-sans-latin-${w}-normal.woff2`, WEB)).toString('base64')]);
  return `(async () => {
    document.documentElement.style.overflow = 'hidden'; document.body.style.margin = '0';
    for (const [weight, data] of ${JSON.stringify(faces)}) document.fonts.add(await new FontFace('Fira Sans', 'url(data:font/woff2;base64,' + data + ')', { weight: String(weight) }).load());
  })()`;
};
// Two frames, so the capture never holds the image before.
const drawScript = (svg) => `(async () => {
  const doc = new DOMParser().parseFromString(${JSON.stringify(svg)}, 'image/svg+xml');
  if (doc.querySelector('parsererror')) throw new Error('invalid SVG');
  document.body.replaceChildren(document.adoptNode(doc.documentElement));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
})()`;

const within = (promise, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took over ${TIMEOUT / 1000} s`)), TIMEOUT); })]).finally(() => clearTimeout(timer));
};

/**
 * Writes the image of every model to `fileOf(model)` and returns the Set of the `path` of the models
 * that got one. Never throws for a missing or failing Chrome: it logs and returns what was written.
 */
export const renderShareImages = async (models, fileOf, { chrome = findChrome(), log = console.log } = {}) => {
  const done = new Set();
  if (!models.length) return done;
  if (!chrome || !fs.existsSync(chrome)) {
    log('pages: Chrome not found, no share images: the pages use /og-image.png');
    return done;
  }
  const mark = markSvg();
  let browser = null;
  let failed = null;
  try {
    browser = await launch(chrome);
    const page = await within(browser.newPage({ width: WIDTH, height: HEIGHT }), 'opening a tab');
    await within(page.evaluate(fontsScript()), 'loading the fonts');
    for (const model of models) {
      await within(page.evaluate(drawScript(shareSvg(model, mark))), `drawing ${model.path}`);
      const png = await within(page.screenshot(), `capturing ${model.path}`);
      const file = fileOf(model);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, png);
      done.add(model.path);
    }
  } catch (err) {
    failed = err;
  }
  await browser?.close();
  if (failed) log(`pages: share images stopped at ${done.size} of ${models.length} (${failed.message}); the others use /og-image.png`);
  return done;
};
