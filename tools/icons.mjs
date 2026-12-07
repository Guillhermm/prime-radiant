// Rasterizes web/icons/mark.svg into the PWA PNGs and the 1200x630 share image with headless Chrome (no dependencies).
// Usage: node tools/icons.mjs            writes web/icons/*.png and web/og-image.png
//        node tools/icons.mjs --sheet f  also writes a contact sheet of all sizes to f
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome, launch } from '../test/e2e/cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const iconsDir = join(root, 'web/icons');
const mark = readFileSync(join(iconsDir, 'mark.svg'), 'utf8');
const markUri = `data:image/svg+xml;base64,${Buffer.from(mark).toString('base64')}`;
const BG = '#0c0d17'; // --color-bg in tokens.css

// fill: flame height as a share of the canvas. Maskable keeps the whole flame inside the 80% safe circle.
export const TARGETS = [
  { file: 'apple-touch-icon.png', size: 180, fill: 0.78 },
  { file: 'icon-192.png', size: 192, fill: 0.84 },
  { file: 'icon-512.png', size: 512, fill: 0.84 },
  { file: 'icon-maskable-512.png', size: 512, fill: 0.6, bg: BG },
];

export const iconHtml = ({ size, fill, bg }) =>
  `<body style="margin:0;width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;background:${bg ?? 'transparent'}">` +
  `<img src="${markUri}" style="height:${Math.round(size * fill)}px">`;

const font = (weight) => `@font-face{font-family:Fira Sans;font-weight:${weight};src:url(data:font/woff2;base64,${readFileSync(join(root, `web/fonts/fira-sans-latin-${weight}-normal.woff2`)).toString('base64')})}`;

// Link previews (Open Graph, X) crop nothing at 1200x630; the copy matches og:title in index.html.
export const OG = { file: 'og-image.png', width: 1200, height: 630 };
export const ogHtml = () =>
  `<meta charset="utf-8"><style>${font(400)}${font(600)}${font(700)}body{margin:0;width:${OG.width}px;height:${OG.height}px;background:${BG};color:#eef1f8;font-family:Fira Sans;display:flex;align-items:center;gap:72px;padding:0 96px;box-sizing:border-box}` +
  `h1{margin:0;font-size:76px;font-weight:700;line-height:1.05}p{margin:24px 0 0;font-size:40px;font-weight:400;color:#a4adc4}` +
  `.brand{font-size:30px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#ff8a4c;margin:0 0 28px}.foot{margin-top:56px;font-size:26px}</style>` +
  `<img src="${markUri}" style="height:360px"><div><div class="brand">Prime Radiant</div><h1>Fire history, one calendar</h1>` +
  `<p>MODIS and VIIRS, harmonized</p><p class="foot">Data: NASA FIRMS · primeradiant.zenus.systems</p></div>`;

const render = async (chrome, html, width, height = width) => {
  const page = await chrome.newPage({ width, height });
  await page.transparent();
  await page.goto(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
  await page.until('document.readyState === "complete" && [...document.images].every((i) => i.complete) && document.fonts.status === "loaded"', 'image and font load');
  const png = await page.screenshot();
  await page.close();
  return png;
};

const sheetHtml = () => {
  const tile = (bg, fg, size, scaled = false) =>
    `<div style="background:${bg};padding:16px;display:flex;flex-direction:column;align-items:center;gap:8px;color:${fg};font:12px sans-serif"><img src="${markUri}" style="height:${scaled ? 160 : size}px">${size}px${scaled ? " (shown at 160)" : ""}</div>`;
  const row = (bg, fg) => `<div style="background:${bg};display:flex;align-items:flex-end;gap:12px;padding:12px">${[16, 32, 180, 512].map((s) => tile(bg, fg, s, s === 512)).join('')}</div>`;
  const maskable = `data:image/png;base64,${readFileSync(join(iconsDir, 'icon-maskable-512.png')).toString('base64')}`;
  const crop = `<div style="background:#888;padding:16px;display:flex;gap:16px;color:#000;font:12px sans-serif"><div><img src="${maskable}" style="width:256px;border-radius:50%"><br>maskable, circle crop</div><div><img src="${maskable}" style="width:256px"><br>maskable, full</div></div>`;
  return `<body style="margin:0">${row('#151622', '#fff')}${row('#ffffff', '#000')}${crop}`;
};

const main = async () => {
  const chromePath = findChrome();
  if (!chromePath) throw new Error('Chrome not found; set CHROME_PATH');
  const chrome = await launch(chromePath);
  try {
    for (const t of TARGETS) writeFileSync(join(iconsDir, t.file), await render(chrome, iconHtml(t), t.size));
    writeFileSync(join(root, 'web', OG.file), await render(chrome, ogHtml(), OG.width, OG.height));
    const i = process.argv.indexOf('--sheet');
    if (i > 0) writeFileSync(process.argv[i + 1], await render(chrome, sheetHtml(), 1000, 760));
  } finally {
    await chrome.close();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
