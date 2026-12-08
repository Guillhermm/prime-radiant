import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Hashes recorded from the official npm tarballs (docs/ux.md 5.6 and 8).
const PINNED = {
  'web/vendor/leaflet/leaflet.js': 'db49d009c841f5ca34a888c96511ae936fd9f5533e90d8b2c4d57596f4e5641a',
  'web/vendor/leaflet/leaflet.css': 'a7837102824184820dfa198d1ebcd109ff6d0ff9a2672a074b9a1b4d147d04c6',
  'web/vendor/leaflet/LICENSE': '53e8dc25862014e4324741ca18fbe3611e11d42ef69f59f86ea8c5389647d4cb',
  'web/vendor/leaflet/images/layers.png': '1dbbe9d028e292f36fcba8f8b3a28d5e8932754fc2215b9ac69e4cdecf5107c6',
  'web/vendor/leaflet/images/layers-2x.png': '066daca850d8ffbef007af00b06eac0015728dee279c51f3cb6c716df7c42edf',
  'web/fonts/fira-code-latin-400-normal.woff2': '6dc9da171ccea71d525379ee1cbf51d143e31acac330a251bb71b3d6060e687c',
  'web/fonts/fira-code-latin-500-normal.woff2': '9e4da5ad2c147be02544df5a732d22830a82b1e9800dc06267ba656f5c40f7e9',
  'web/fonts/fira-sans-latin-400-normal.woff2': '3e38d8c01fe97529fbf0a086bf958d724b723ca7fc8be77b4ba5745f6259b6ca',
  'web/fonts/fira-sans-latin-500-normal.woff2': '88d3e420adee3fa99ae50c15b123e3c9a07ce0ec0c03a01bd6bdd5232822da28',
  'web/fonts/fira-sans-latin-600-normal.woff2': '55e09735e30d8492afac5d59ac433c6b367bb7dd00c46e157cfe95c9fb29e833',
  'web/fonts/fira-sans-latin-700-normal.woff2': 'c753d7153cac2cfeb877264d18f11197ca672d3e04ba1472154a54777a4e354d',
  'web/fonts/OFL-fira-code.txt': '126cd7bf732b86f42885f1fbf682e6aeea456672c7fdb99f2d557ec44e468a28',
  'web/fonts/OFL-fira-sans.txt': '18aabf190848725e2576eefb5c29ba06aac1029d02132252a7f312eac2e50cf3',
};

const bytes = (p) => readFileSync(fileURLToPath(new URL(`../../${p}`, import.meta.url)));
const sha256 = (p) => createHash('sha256').update(bytes(p)).digest('hex');

for (const [path, hash] of Object.entries(PINNED)) {
  test(`vendored file is unmodified: ${path}`, () => {
    assert.equal(sha256(path), hash);
  });
}

test('vendored Leaflet banner says 1.9.4', () => {
  assert.match(bytes('web/vendor/leaflet/leaflet.js').toString('utf8', 0, 200), /Leaflet 1\.9\.4,/);
});
