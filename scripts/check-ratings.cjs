'use strict';

// Diagnostic only. Count pack coverage, never picks or player outcomes.
const { resolveLineSource, splitCsvLine } = require('../src/draft/seventeenlands-dataset.cjs');
const { profile } = require('../src/draft/ratings/index.cjs');
const { normalizeCardName } = require('../src/draft/csv.cjs');
const { normalizeFormat } = require('../src/draft/archetype-corpus.cjs');
const basics = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']);
async function check(file) {
  const [, set, event] = file.match(/draft_data_public\.([A-Z0-9]+)\.(\w+?)((?:Combined)?)\.csv\.gz$/);
  const slot = profile(set.toLowerCase()).slots[normalizeFormat(event)];
  const rated = new Set(slot.data.filter(row => row.winRateBasis).map(row => row.key));
  let indexes, header, passes = 0, packs = 0, late = 0, latePasses = 0;
  for await (const line of resolveLineSource(file).openLines()) {
    if (!header) {
      header = splitCsvLine(line);
      indexes = header.flatMap((name,i) => {
        if (!name.startsWith('pack_card_') || basics.has(name.slice(10))) return [];
        const key = normalizeCardName(name.slice(10).replace('Bespoke B?', 'Bespoke Bō'));
        return [[i, rated.has(key)]];
      });
      if (!indexes.length) throw new Error('No pack columns');
      continue;
    }
    const row = line.includes('"') ? splitCsvLine(line) : line.split(',');
    if (row[0] !== set || row.length !== header.length) throw new Error('Invalid draft row');
    if (row[1] !== event) continue;
    let n = 0, hits = 0;
    for (const [i, has] of indexes) {
      n += Number(row[i]);
      if (has) hits += Number(row[i]);
    }
    if (!n) continue;
    const pass = Number(hits / n >= 0.9);
    if (n <= 5) { late++; latePasses += pass; }
    passes += pass;
    if (++packs === 10000) break;
  }
  if (!packs || !late) throw new Error('No representative packs for ' + file);
  console.log(set, event, passes, packs, latePasses, late);
}
(async () => { for (const file of process.argv.slice(2)) await check(file); })();
