'use strict';

// Combine offline aggregate output with public 17Lands card IDs and compact
// Scryfall set files. No draft IDs, players, file paths or individual games.
const fs = require('node:fs');
const path = require('node:path');
const { normalizeCardName: key, parseCsv } = require('../src/draft/csv.cjs');
const sets = require('./ratings-sets.json');
const { formats } = require('./aggregate-ratings.cjs');
const [inputs, counts] = process.argv.slice(2);
const output = path.join(__dirname, '../src/draft/ratings');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const scryfall = new Map();
const catalog = {};
const bySet = {};
const basics = new Set(['Island', 'Plains', 'Swamp', 'Mountain', 'Forest']);
const cardFiles = fs.readdirSync(inputs).filter(f => /^[a-z0-9]+\.json$/.test(f)).sort();
for (const file of cardFiles) {
  for (const card of read(path.join(inputs, file)).cards) {
    const front = card.cardFaces?.[0] || card;
    const fields = [front.manaCost, front.typeLine, front.oracleText, front.power, front.toughness, card.rarity];
    for (const name of [card.name, front.name]) scryfall.set(key(name), fields);
  }
}
const publicIds = parseCsv(fs.readFileSync(path.join(inputs, 'cards.csv'), 'utf8'));
// Arena uses the printed names for OM1. The public card helper omits
// these group IDs, so pair a reviewed ID map with public printed names.
for (const [id, name] of Object.entries(require('./om1-ids.json'))) publicIds.push({id, name});
const fixName = name => name === 'Bespoke B?' ? 'Bespoke Bō' : name;
const used = new Set();
for (const { code, name, releasedAt, events: expected } of sets) {
  const events = {};
  for (const file of fs.readdirSync(counts).filter(f => f.startsWith(code.toUpperCase() + '.') && f.endsWith('.json')).sort()) {
    const { set, format, event, games, first, last, skipped, excluded, cards } = read(path.join(counts, file));
    if (set !== code.toUpperCase() || events[format] || !Number.isSafeInteger(games) || games <= 0 || cards.length < 100
      || !expected.includes(event) || formats[event.replace(/Combined$/, '')] !== format
      || file !== set + '.' + format + '.json' || first > last) throw new Error(file);
    // Keep only aggregate counts. Retain low-sample names for set verification.
    const rows = cards.filter(([card]) => !basics.has(card));
    const names = new Set();
    for (const row of rows) {
      row[0] = fixName(row[0]);
      const cardKey = key(row[0]);
      if (!cardKey || names.has(cardKey) || row.length !== 9 || row.slice(1).some((value, i) =>
        !Number.isSafeInteger(value) || value < 0 || (i % 2 === 0 && value > row[i + 2]))) throw new Error('Invalid counts in ' + file);
      names.add(cardKey);
      used.add(cardKey);
    }
    events[format] = { event, games, first, last, skipped, excluded, rows };
  }
  if (Object.keys(events).length !== expected.length) throw new Error('Incomplete aggregates for ' + code);
  bySet[code] = { name, releasedAt, events };
}
for (const {id, name: original, rarity} of publicIds) {
  const name = fixName(original);
  if (!/^\d+$/.test(id) || !used.has(key(name)) && !basics.has(name)) continue;
  const fields = scryfall.get(key(name));
  if (fields) catalog[id] = [name, ...fields.slice(0, 5), rarity || fields[5]];
}
for (const [name] of Object.values(catalog)) used.delete(key(name));
if (used.size) throw new Error('Missing Arena identities for ' + [...used].join(', '));
fs.mkdirSync(output, { recursive: true });
const data = { version: 1, source: 'Pick 42 calculations from 17Lands Public Data', license: 'CC BY 4.0', sets: bySet };
fs.writeFileSync(path.join(output, 'data.json'), JSON.stringify(data) + '\n');
fs.writeFileSync(path.join(output, 'cards.json'), JSON.stringify(catalog) + '\n');
console.log(Object.keys(bySet).length, 'sets,', Object.keys(catalog).length, 'Arena IDs');
