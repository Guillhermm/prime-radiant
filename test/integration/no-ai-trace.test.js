// Published text (docs, app, code comments) stays impersonal: no agent roles, and nothing that reads
// as a tool giving people instructions. Disclosing that AI tools were used is fine (submission.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = new URL('../../', import.meta.url).pathname;
const targets = ['docs', 'README.md', 'CITATION.cff', 'web', 'core', 'pipeline', 'tools', '.github'];
const textExt = new Set(['.md', '.js', '.mjs', '.json', '.css', '.html', '.yml', '.yaml', '.txt', '.webmanifest', '.svg', '.cff']);
const banned = /dev master|mathematician|physicist|reviewer|designer|second foundation|\bfoundation\b|science team|(?<!user[- ])\bagents?\b|claude|\b(?:the|for the) humans\b|humans should|\bAI\b/i;

// Path prefixes and lines that match for another reason: font license files name the font designer, vendored libraries are not ours.
const skipPaths = ['web/fonts/', 'web/vendor/'];
const allowLines = [/^\d\. \*\*AI disclosure:\*\* Space Apps asks/, /Development was assisted by AI coding agents \(Claude Code\)/];

const walk = (p, out = []) => {
  const abs = path.join(root, p);
  if (!fs.existsSync(abs)) return out;
  if (fs.statSync(abs).isDirectory()) {
    for (const n of fs.readdirSync(abs)) {
      if (n === 'node_modules' || n === '.git') continue;
      walk(path.join(p, n), out);
    }
  } else if (textExt.has(path.extname(p))) out.push(p);
  return out;
};

test('no agent roles and no instructions to people in published text', () => {
  const hits = [];
  for (const file of targets.flatMap((t) => walk(t))) {
    if (skipPaths.some((s) => file.startsWith(s))) continue;
    fs.readFileSync(path.join(root, file), 'utf8').split('\n').forEach((line, i) => {
      if (banned.test(line) && !allowLines.some((re) => re.test(line))) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(hits, []);
});
