'use strict';

// Maintainer tool. Only fetch the published files listed in the reviewed
// manifest. The app never needs access to raw game archives or this script.
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { setTimeout: wait } = require('node:timers/promises');
const { aggregate } = require('./aggregate-ratings.cjs');
const { compactCard, REQUEST_HEADERS, fetchScryfallSet } = require('../src/draft/scryfall.cjs');
const { normalizeCardName: key } = require('../src/draft/csv.cjs');
const sets = require('./ratings-sets.json');
const extras = ['sds', 'mar', 'soa', 'tle', 'eos', 'fca', 'otp', 'big', 'wot'];
const inputs = 'dist/ratings-input';
const counts = 'dist/counts';
const download = process.argv.includes('--download');

async function archive(relative) {
  const target = path.join(inputs, path.basename(relative));
  if (!fs.existsSync(target)) {
    if (!download) throw new Error('Missing ' + target);
    await wait(500);
    const response = await fetch('https://data.17landscapes.com/analysis_data/' + relative);
    if (!response.ok) throw new Error(relative + ' HTTP ' + response.status);
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(target + '.part'));
    fs.renameSync(target + '.part', target);
  }
  return target;
}

function write(file, data) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(data));
  fs.renameSync(file + '.tmp', file);
}

async function collectCards(names) {
  for (const setCode of [...sets.map(set => set.code), ...extras]) {
    const file = path.join(inputs, setCode + '.json');
    if (!fs.existsSync(file)) {
      if (!download) throw new Error('Missing ' + file);
      const payload = await fetchScryfallSet({ setCode, fetchImpl: async (url, options) => {
        await wait(350);
        const response = await fetch(url, options);
        if (setCode !== 'om1' || !response.ok) return response;
        // Match the printed Omenpaths names used in the Arena export.
        const page = await response.json();
        for (const card of page.data || []) {
          for (const face of [card, ...(card.card_faces || [])]) {
            if (!face.printed_name) continue;
            face.name = face.printed_name;
            face.oracle_text = face.printed_text || face.oracle_text;
          }
        }
        return { ok: true, json: async () => page };
      }});
      write(file, payload);
    }
    for (const card of JSON.parse(fs.readFileSync(file, 'utf8')).cards) {
      names.delete(key(card.name));
      if (card.cardFaces?.length) names.delete(key(card.cardFaces[0].name));
    }
  }
  if (!download) return;
  const remaining = [...names.values()];
  const cards = [];
  while (remaining.length) {
    await wait(500);
    const identifiers = remaining.splice(0, 70).map(name => ({ name }));
    const response = await fetch('https://api.scryfall.com/cards/collection', {
      method: 'POST', headers: { ...REQUEST_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifiers })
    });
    if (!response.ok) throw new Error('Scryfall HTTP ' + response.status);
    const page = await response.json();
    cards.push(...page.data.map(compactCard));
    for (const {name} of page.not_found || []) {
      await wait(500);
      const match = await fetch('https://api.scryfall.com/cards/named?exact=' + encodeURIComponent(name), { headers: REQUEST_HEADERS });
      if (match.ok) cards.push(compactCard(await match.json()));
      else console.warn('Check card manually:', name);
    }
  }
  write(path.join(inputs, 'extra.json'), { cards });
}

async function main() {
  fs.mkdirSync(inputs, { recursive: true });
  fs.mkdirSync(counts, { recursive: true });
  await archive('cards/cards.csv');
  const names = new Map();
  for (const {code, events} of sets) {
    const set = code.toUpperCase();
    for (const event of events) {
      const input = await archive('game_data/game_data_public.' + set + '.' + event + '.csv.gz');
      const data = await aggregate(input, set, event);
      write(path.join(counts, set + '.' + data.format + '.json'), data);
      console.log(set, event, data.games, data.last);
      for (const [raw] of data.cards) {
        const name = raw === 'Bespoke B?' ? 'Bespoke Bō' : raw;
        names.set(key(name), name);
      }
    }
  }
  await collectCards(names);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
