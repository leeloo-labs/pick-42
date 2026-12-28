'use strict';

// Offline only. One official 17Lands game archive per set and event.
// https://www.17lands.com/public_datasets and /metrics_definitions
const fs = require('node:fs');
const path = require('node:path');
const { splitCsvLine, resolveLineSource } = require('../src/draft/seventeenlands-dataset.cjs');
const { normalizeCardName } = require('../src/draft/csv.cjs');
const formats = { PremierDraft: 'premier', PickTwoDraft: 'pick-two', TradDraft: 'traditional', Sealed: 'sealed', TradSealed: 'traditional-sealed' };

async function aggregate(source, set, event) {
  const expected = event.replace(/Combined$/, '');
  if (!Object.hasOwn(formats, expected)) throw new Error('Unsupported event');
  let cards, lead, trailing, games = 0, skipped = 0, first = '', last = '', lineNo = 0;
  const excluded = {};
  const count = (raw) => {
    if (!/^\d{1,3}(?:\.0+)?$/.test(raw)) throw new Error('Invalid card count on line ' + lineNo);
    return Number(raw);
  };
  for await (const line of resolveLineSource(source).openLines()) {
    lineNo++;
    if (!cards) {
      const header = splitCsvLine(line.replace(/^\uFEFF/, ''));
      lead = header.indexOf('won') + 1;
      if (header[0] !== 'expansion' || header[1] !== 'event_type' || header[4] !== 'game_time' || lead < 6) throw new Error('Unknown game schema');
      cards = [];
      let i = lead;
      const keys = new Set();
      while (header[i]?.startsWith('opening_hand_')) {
        const name = header[i].slice(13);
        const key = normalizeCardName(name);
        if (!key || keys.has(key)) throw new Error('Ambiguous name ' + name);
        keys.add(key);
        for (const prefix of ['opening_hand_', 'drawn_', 'tutored_', 'deck_', 'sideboard_']) {
          if (header[i++] !== prefix + name) throw new Error('Unexpected columns for ' + name);
        }
        // Name, then numerator and denominator for GIH, GNS, GD, GP.
        cards.push([name, 0,0, 0,0, 0,0, 0,0]);
      }
      if (!cards.length || header.slice(i).some(k => !k.startsWith('user_'))) throw new Error('Incomplete card columns');
      trailing = header.length - i;
      continue;
    }
    if (!line) continue;
    const row = line.includes('"') ? splitCsvLine(line) : line.split(',');
    if (row.length !== lead + cards.length * 5 + trailing || row[0] !== set) throw new Error('Unexpected set or width on line ' + lineNo);
    if (row[1] !== expected) {
      if (!event.endsWith('Combined') || !/^[A-Za-z0-9_]+$/.test(row[1])) throw new Error('Unexpected event ' + row[1]);
      excluded[row[1]] = (excluded[row[1]] || 0) + 1;
      continue;
    }
    const date = row[4].slice(0,10);
    const result = row[lead - 1];
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || !['True','False'].includes(result)) throw new Error('Invalid game on line ' + lineNo);
    const won = Number(result === 'True');
    // Missing values in historical bonus-sheet columns mean unknown, never zero.
    const played = [];
    let total = 0;
    for (let j = 0, i = lead; j < cards.length; j++, i += 5) {
      if (row[i+3] === '0' || row[i+3] === '') continue;
      const deck = count(row[i+3]);
      if (!deck) continue;
      total += deck;
      if (!row[i] || !row[i+1] || !row[i+2]) continue;
      const drawn = count(row[i+1]);
      const seen = count(row[i]) + drawn;
      const unseen = Math.max(0, deck - seen - count(row[i+2]));
      played.push([cards[j], seen, unseen, drawn, deck]);
    }
    if (total < 40) { skipped++; continue; }
    for (const values of played) {
      for (let k = 1; k <= 4; k++) {
        values[0][2*k-1] += won * values[k];
        values[0][2*k] += values[k];
      }
    }
    games++;
    if (!first || date < first) first = date;
    if (date > last) last = date;
  }
  if (!games) throw new Error('No complete games for ' + set + ' ' + event);
  return { set, event, format: formats[expected], first, last, games, skipped, excluded, cards };
}

if (require.main === module) {
  const [, , input, out] = process.argv;
  const match = /^game_data_public\.([A-Z0-9]+)\.([A-Za-z]+)\.csv\.gz$/.exec(path.basename(input));
  if (!match) throw new Error('Expected game_data_public.SET.Event.csv.gz');
  aggregate(input, match[1], match[2]).then(data => {
    const dest = path.join(out, data.set + '.' + data.format + '.json');
    fs.writeFileSync(dest + '.tmp', JSON.stringify(data));
    fs.renameSync(dest + '.tmp', dest);
    console.log(data.set, data.format, data.games, data.skipped, data.excluded);
  }).catch(error => { console.error(input, error.message); process.exitCode = 1; });
}
module.exports = { aggregate, formats };
