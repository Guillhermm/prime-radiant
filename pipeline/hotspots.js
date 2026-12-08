/**
 * Hotspot export (docs/data.md): the individual detections of the build's last complete month,
 * one file per 10 deg tile, `hotspots/x{tx}y{ty}.json`. Raw rows: the static-source mask is not
 * applied (the `type` column stays, so a researcher can filter), but the bbox and domain clips of
 * the build do. Rows are spilled to a temporary folder, one file per month and tile, for the newest
 * months seen only; the month to export is known once the whole input has been read, and only one
 * tile of it is ever held in memory. With a `month` hint (build.js `--hotspots-month`) only that
 * month is spilled, which bounds the temporary folder in a global build; the month is then exported
 * only when the input reaches its last day.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOTSPOT_FIELDS } from '../core/schema.js';
import { tileOf } from '../core/grid.js';
import { compareTileIds } from './write-tiles.js';

const KEPT_MONTHS = 3;
const FLUSH_BYTES = 8 << 20;
const SENSOR_OF = { Terra: 'modis', Aqua: 'modis', SNPP: 'viirs', NOAA20: 'noaa20' };
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

/** 'NRT' for a near-real-time source (the file or its folder is named nrt), else 'SP' (archive and standard processing). */
export function productOf(file) {
  const name = (p) => path.basename(p);
  return [name(file), name(path.dirname(file))].some((n) => /(^|[^a-z])nrt([^a-z]|$)/i.test(n)) ? 'NRT' : 'SP';
}

/**
 * The month to export: the last complete calendar month of the input. That is the manifest's last
 * month when the newest row read is on its last day, else the month before (a build in mid-April
 * exports March). A sensor partial that month (an outage, or S-NPP's end on 2026-11-02) simply has
 * fewer rows.
 */
export const hotspotMonth = (manifest, lastDay) => {
  const last = manifest.last_month;
  const [y, m] = last.split('-').map(Number);
  const end = `${last}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
  if (lastDay && lastDay >= end) return last;
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

const lastDayOf = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

const num = (s) => (s === undefined || s === '' || !Number.isFinite(Number(s)) ? null : Number(s));

/** One row, fields in HOTSPOT_FIELDS order. `rec` comes from readFirms with `stats.detail` and `allTypes`. */
export function hotspotRow(rec, product) {
  const conf = rec.confidence === undefined || rec.confidence === '' ? null : num(rec.confidence) ?? rec.confidence;
  const frp = num(rec.frp);
  return [
    round(rec.lat, 4), round(rec.lon, 4), rec.utcDay, rec.time, SENSOR_OF[rec.satellite], rec.satellite, conf,
    frp === null ? null : round(frp, 1), rec.daynight ?? null,
    // The area API NRT files get a placeholder type 0 (tools/fetch-area.mjs): not a real value.
    product === 'NRT' || !rec.hasType ? null : rec.type, product,
  ];
}

export function createHotspots({ month: hint, log = console.error } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-hotspots-'));
  const months = new Map(); // YYYY-MM -> Map tile -> {file}
  const buffers = new Map(); // file -> lines waiting to be appended
  let buffered = 0;
  let floor = ''; // the oldest kept month once KEPT_MONTHS are held
  let lastDay = ''; // the newest UTC day read, exported sensors only
  const flush = () => {
    for (const [file, lines] of buffers) fs.appendFileSync(file, lines.join(''));
    buffers.clear();
    buffered = 0;
  };
  return {
    /** Keeps the row of a record. Other satellites (NOAA-21) are not exported. */
    add(rec, product) {
      if (!SENSOR_OF[rec.satellite]) return;
      if (rec.utcDay > lastDay) lastDay = rec.utcDay;
      const month = rec.utcDay.slice(0, 7);
      if (hint && month !== hint) return;
      let kept = months.get(month);
      if (!kept) {
        if (month < floor) return; // older than the newest months kept
        months.set(month, (kept = new Map()));
        if (months.size > KEPT_MONTHS) {
          const oldest = [...months.keys()].sort()[0];
          for (const f of months.get(oldest).values()) buffers.delete(f.file);
          months.delete(oldest);
          fs.rmSync(path.join(dir, oldest), { recursive: true, force: true });
        }
        if (months.size === KEPT_MONTHS) floor = [...months.keys()].sort()[0];
      }
      const row = hotspotRow(rec, product);
      const tile = tileOf(rec.lon, rec.lat);
      let slot = kept.get(tile);
      if (!slot) {
        const file = path.join(dir, month, `${tile}.tsv`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        kept.set(tile, (slot = { file }));
      }
      const line = `${rec.utcDay}|${row[3]}|${rec.satellite}|${row[0]}|${row[1]}\t${JSON.stringify(row)}\n`;
      let lines = buffers.get(slot.file);
      if (!lines) buffers.set(slot.file, (lines = []));
      lines.push(line);
      buffered += line.length;
      if (buffered > FLUSH_BYTES) flush();
    },
    /**
     * Writes `hotspots/{id}.json` for each tile of the export month and returns the manifest block, or
     * null when that month has no rows. A detection read twice keeps its standard-processing copy.
     * Removes the temporary folder.
     */
    finish(manifest, outDir) {
      flush();
      const month = hint ?? hotspotMonth(manifest, lastDay);
      if (hint && lastDay < lastDayOf(hint)) {
        log(`hotspots: no export, the input ends ${lastDay || 'empty'}, before the last day of ${hint}`);
        fs.rmSync(dir, { recursive: true, force: true });
        return null;
      }
      const from = path.join(dir, month);
      const ids = (fs.existsSync(from) ? fs.readdirSync(from) : []).map((n) => n.replace(/\.tsv$/, '')).sort(compareTileIds);
      let count = 0;
      const out = path.join(outDir, 'hotspots');
      for (const id of ids) {
        const rows = new Map();
        for (const line of fs.readFileSync(path.join(from, `${id}.tsv`), 'utf8').split('\n')) {
          if (!line) continue;
          const tab = line.indexOf('\t');
          const key = line.slice(0, tab);
          const json = line.slice(tab + 1);
          if (!rows.has(key) || json.endsWith(',"SP"]')) rows.set(key, json);
        }
        fs.mkdirSync(out, { recursive: true });
        const body = [...rows.keys()].sort().map((k) => rows.get(k));
        const head = `{"schema":1,"month":"${month}","fields":${JSON.stringify(HOTSPOT_FIELDS)},"rows":[`;
        fs.writeFileSync(path.join(out, `${id}.json`), `${head}\n${body.join(',\n')}\n]}\n`);
        count += rows.size;
      }
      fs.rmSync(dir, { recursive: true, force: true });
      return ids.length ? { month, tiles: ids, fields: HOTSPOT_FIELDS, count } : null;
    },
  };
}
