'use strict';

const { resolveLineSource, splitCsvLine } = require('../seventeenlands-dataset.cjs');
const { normalizeCardName } = require('../csv.cjs');

const profiles = new Map([
  ['TDM', { event: 'PremierDraft', format: 'premier', cards: require('./tdm-cards.json') }],
  ['TRK', { event: 'PickTwoDraft', format: 'pick-two', cards: require('./trk-cards.json') }]
]);

function draftColumns(line, cards, pickTwo) {
  const names = splitCsvLine(line.replace(/^\uFEFF/, '')).map(name =>
    name.replace(/^(pack_card_|pool_)(.+)$/, (_, prefix, card) => prefix + normalizeCardName(card)));
  const columns = new Map(names.map((name, i) => [name, i]));
  if (columns.size !== names.length) throw new Error('Duplicate draft columns.');
  function col(name) {
    if (!columns.has(name)) throw new Error('Missing draft column ' + name);
    return columns.get(name);
  }
  const basics = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].map(normalizeCardName);
  const keys = cards.map(card => normalizeCardName(card.name));
  const allowed = new Set([...keys, ...basics]);
  if (names.some(name => /^(?:pack_card_|pool_)/.test(name) && !allowed.has(name.replace(/^(?:pack_card_|pool_)/, '')))) {
    throw new Error('Unexpected draft card.');
  }
  const pack = keys.map(key => col('pack_card_' + key));
  const pool = keys.map(key => col('pool_' + key));
  const choices = new Map(keys.map((key, i) => [key, i]));
  for (const basic of basics) {
    if (!columns.has('pack_card_' + basic)) continue;
    choices.set(basic, pack.length);
    pack.push(col('pack_card_' + basic));
  }
  return { pack, pool, choices, size: names.length, pick: col('pick'), second: pickTwo ? col('pick_2') : null,
    set: col('expansion'), event: col('event_type'), date: col('draft_time'), draft: col('draft_id') };
}

// Count one opportunity per decision, regardless of how many copies the
// pool or pack contains. In Pick Two the selections are simultaneous.
async function analyzeDrafts(source, cards, set = 'TDM') {
  const profile = profiles.get(set);
  if (!profile) throw new Error('Unsupported draft set.');
  cards ||= profile.cards;
  const pickTwo = profile.format === 'pick-two';
  const size = cards.length;
  const counts = new Uint32Array(size * size * 2);
  const coOffers = pickTwo ? new Uint32Array(size * size * 2) : null;
  const offered = new Uint16Array(size + 5);
  const owned = new Uint16Array(size);
  let keys, rows = 0, decisions = 0, excludedDuplicates = 0, firstDate, lastDate;
  for await (const line of resolveLineSource(source).openLines()) {
    if (!keys) { keys = draftColumns(line, cards, pickTwo); continue; }
    if (!line) continue;
    const row = line.includes('"') ? splitCsvLine(line) : line.split(',');
    if (row[keys.set] !== set || row[keys.event] !== profile.event) throw new Error('Expected ' + set + ' ' + profile.event + ' picks.');
    const date = row[keys.date]?.slice(0, 10);
    const pick = keys.choices.get(normalizeCardName(row[keys.pick]));
    const second = pickTwo ? keys.choices.get(normalizeCardName(row[keys.second])) : null;
    const inPack = index => index !== undefined && Number(row[keys.pack[index]]) > 0;
    if (row.length !== keys.size || !row[keys.draft] || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !inPack(pick) || (pickTwo && !inPack(second))) throw new Error('Invalid ' + set + ' selection at row ' + (rows + 2));
    if (!firstDate || date < firstDate) firstDate = date;
    if (!lastDate || date > lastDate) lastDate = date;
    if (++rows % 2000 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    let n = 0, m = 0, total = 0;
    for (let i = 0; i < keys.pack.length; i++) {
      const qty = row[keys.pack[i]];
      if (qty === '0') continue;
      if (!/^\d+(?:\.0+)?$/.test(qty)) throw new Error('Invalid pack count at row ' + (rows + 1));
      if (Number(qty)) offered[n++] = i;
      total += Number(qty);
    }
    for (let i = 0; i < size; i++) {
      const qty = row[keys.pool[i]];
      if (qty === '0') continue;
      if (!/^\d+(?:\.0+)?$/.test(qty)) throw new Error('Invalid pool count at row ' + (rows + 1));
      if (Number(qty)) owned[m++] = i;
    }
    // Three rows of the original TRK file select the same single copy twice.
    if (pickTwo && pick === second && Number(row[keys.pack[pick]]) < 2) {
      excludedDuplicates++;
      continue;
    }
    if (n < 2 || (pickTwo && total <= 2)) continue;
    decisions++;
    for (let j = 0; j < n; j++) {
      const b = offered[j];
      if (b >= size) continue;
      const tookB = pick === b || second === b;
      for (let i = 0; i < m; i++) {
        const a = owned[i];
        if (a === b) continue;
        const offset = (a * size + b) * 2;
        counts[offset]++;
        if (tookB) counts[offset + 1]++;
      }
      if (!pickTwo) continue;
      // Pack columns were visited in catalog order, so a < b. One entry
      // per distinct co-offer regardless of the order of the two picks.
      for (let i = 0; i < j; i++) {
        const a = offered[i], offset = (a * size + b) * 2;
        coOffers[offset]++;
        if (tookB && (pick === a || second === a)) coOffers[offset + 1]++;
      }
    }
  }
  if (!decisions) throw new Error('No ' + set + ' draft choices found.');
  const pairs = {}, together = {};
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) {
      if (i === j) continue;
      const at = (i * size + j) * 2;
      const key = cards[i].id + '-' + cards[j].id;
      pairs[key] = [counts[at], counts[at + 1]];
      if (pickTwo && i < j) together[key] = [coOffers[at], coOffers[at + 1]];
    }
  }
  return { set, format: profile.format, rows, decisions, firstDate, lastDate, pairs,
    ...(pickTwo ? { excludedDuplicates, together } : {}) };
}

function compactDrafts(report, entries) {
  const pairs = {}, together = {};
  for (const { ids, key } of entries) {
    if (ids.length !== 2) continue;
    for (const direction of [ids.join('-'), [ids[1], ids[0]].join('-')]) pairs[direction] = report.pairs[direction];
    if (report.together) together[key] = report.together[key];
  }
  return { ...report, pairs, ...(report.together ? { together } : {}) };
}

function validDrafts(report, set = 'TDM') {
  const validCounts = table => table && !Array.isArray(table) && Object.keys(table).length > 0 &&
    Object.values(table).every(row => Array.isArray(row) && row.length === 2 &&
      row.every(n => Number.isSafeInteger(n) && n >= 0) && row[1] <= row[0] && row[0] <= report.decisions);
  return profiles.has(set) && report?.set === set && report.format === profiles.get(set).format && Number.isSafeInteger(report.rows) &&
    Number.isSafeInteger(report.decisions) && report.decisions > 0 && report.decisions <= report.rows &&
    [report.firstDate, report.lastDate].every(date => /^\d{4}-\d{2}-\d{2}$/.test(date)) && report.firstDate <= report.lastDate &&
    validCounts(report.pairs) && (report.format !== 'pick-two' ||
      (Number.isSafeInteger(report.excludedDuplicates) && report.excludedDuplicates >= 0 &&
       report.decisions + report.excludedDuplicates <= report.rows && validCounts(report.together) &&
       Object.keys(report.together).length * 2 === Object.keys(report.pairs).length &&
       Object.keys(report.together).every(key => report.pairs[key] && report.pairs[key.split('-').reverse().join('-')])));
}

module.exports = { analyzeDrafts, compactDrafts, validDrafts };
