'use strict';

const { resolveLineSource, splitCsvLine } = require('../seventeenlands-dataset.cjs');
const { normalizeCardName } = require('../csv.cjs');

const replayFormats = new Map([
  ['WOE', { event: 'PremierDraft', format: 'premier' }],
  ['TDM', { event: 'PremierDraft', format: 'premier' }],
  ['TRK', { event: 'PickTwoDraft', format: 'pick-two' }]
]);

// The public replay exports group actions by the active player's turn, up to
// 30 turns per player. The opponent's turn still has a *user* spell column.
// There is no ordering within a turn, target list or record of costs paid.
function schema(line, cards, set) {
  // 17Lands spells All Good Things... with spaces between the dots.
  const deckName = name => 'deck_' + normalizeCardName(name);
  const names = splitCsvLine(line.replace(/^\uFEFF/, '')).map(name =>
    name.startsWith('deck_') ? deckName(name.slice(5)) : name);
  const index = new Map(names.map((name, i) => [name, i]));
  if (index.size !== names.length) throw new Error('Ambiguous replay columns.');
  function column(name) {
    if (!index.has(name)) throw new Error('Missing replay column ' + name);
    return index.get(name);
  }
  const deck = new Map();
  for (const card of cards) {
    const position = column(deckName(card.name));
    deck.set(card.arenaId, position);
    const alternate = card.adventure || card.omen;
    if (alternate) deck.set(alternate.arenaId, position);
  }
  const known = new Set([...cards.map(card => card.name), 'Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].map(normalizeCardName));
  if (names.some(name => name.startsWith('deck_') && !known.has(name.slice(5)))) throw new Error('Unexpected ' + set + ' deck column.');
  function turn(side, number) {
    const field = suffix => column(side + '_turn_' + number + '_' + suffix);
    return {
      casts: side === 'user' ? [field('creatures_cast'), field('non_creatures_cast'), field('user_instants_sorceries_cast')]
        : [field('user_instants_sorceries_cast')],
      creatures: field('eot_user_creatures_in_play'), other: field('eot_user_non_creatures_in_play'),
      opponentOther: set === 'TRK' ? field('eot_oppo_non_creatures_in_play') : null,
      life: field('eot_user_life'), opponent: field('eot_oppo_life')
    };
  }
  const turns = Array.from({ length: 30 }, (_, i) => [turn('user', i + 1), turn('oppo', i + 1)]);
  return {
    size: names.length, deck, play: turns.flat(), draw: turns.flatMap(([user, oppo]) => [oppo, user]),
    set: column('expansion'), event: column('event_type'), time: column('game_time'), onPlay: column('on_play'),
    number: column('num_turns'), draft: column('draft_id')
  };
}

function snapshot(row, turn) {
  // All-zero padding after a game ends is not a battlefield snapshot.
  if (!turn || !(Number(row[turn.life]) || Number(row[turn.opponent]))) return null;
  return new Set([row[turn.creatures], row[turn.other]].filter(Boolean).flatMap(value => value.split('|').map(Number)));
}

async function analyzeReplays(source, cards, set = 'WOE') {
  const profile = replayFormats.get(set);
  if (!profile) throw new Error('Unsupported replay set.');
  cards ||= set === 'TRK' ? require('./trk-cards.json') : set === 'TDM' ? require('./tdm-cards.json') : require('./woe-cards.json');
  const faces = cards.flatMap(card => {
    const alternate = card.adventure || card.omen;
    return alternate ? [card.arenaId, alternate.arenaId] : [card.arenaId];
  });
  const order = new Map(faces.map((id, i) => [id, i]));
  const size = faces.length;
  // Direction is explicit. Each pair stores the number of games with the
  // first cast earlier, tied, or later, plus two narrower snapshot counts.
  // For TRK also count a noncreature ID newly appearing on the opposing
  // side as it disappears from ours. This is a snapshot comparison only.
  const width = set === 'TRK' ? 6 : 5;
  const counts = new Uint32Array(size * size * width);
  let keys, games = 0, firstDate, lastDate, observed = 0;
  const first = new Map();
  for await (const line of resolveLineSource(source).openLines()) {
    if (!keys) { keys = schema(line, cards, set); continue; }
    if (!line) continue;
    const row = line.includes('"') ? splitCsvLine(line) : line.split(',');
    if (row[keys.set] !== set || row[keys.event] !== profile.event) throw new Error('Expected ' + set + ' ' + profile.event + ' replay data.');
    const date = row[keys.time]?.slice(0, 10);
    const length = Number(row[keys.number]);
    if (row.length !== keys.size || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !row[keys.draft] ||
        !/^(True|False)$/i.test(row[keys.onPlay]) || !Number.isSafeInteger(length) || length < 1) {
      throw new Error('Incomplete ' + set + ' replay row ' + (games + 2));
    }
    if (!firstDate || date < firstDate) firstDate = date;
    if (!lastDate || date > lastDate) lastDate = date;
    games++;
    if (games % 750 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    const turns = /^true$/i.test(row[keys.onPlay]) ? keys.play : keys.draw;
    first.clear();
    for (let t = 0; t < Math.min(length * 2, turns.length); t++) {
      for (const column of turns[t].casts) {
        if (!row[column]) continue;
        for (const value of row[column].split('|')) {
          if (!/^\d+(?:\.0+)?$/.test(value)) throw new Error('Invalid replay spell ID in row ' + (games + 1));
          const id = Number(value);
          if (first.has(id) || !keys.deck.has(id)) continue;
          const copies = row[keys.deck.get(id)];
          if (!/^\d+(?:\.0+)?$/.test(copies)) throw new Error('Missing replay deck count in row ' + (games + 1));
          if (Number(copies)) first.set(id, t);
        }
      }
    }
    if (first.size) observed++;
    for (const [b, later] of first) {
      const prior = snapshot(row, turns[later - 1]);
      const current = prior && snapshot(row, turns[later]);
      for (const [a, earlier] of first) {
        if (a === b || keys.deck.get(a) === keys.deck.get(b)) continue;
        const offset = (order.get(a) * size + order.get(b)) * width;
        counts[offset + (earlier < later ? 0 : earlier === later ? 1 : 2)]++;
        if (earlier < later && current && prior.has(a)) {
          counts[offset + 3]++;
          if (!current.has(a)) {
            counts[offset + 4]++;
            if (set === 'TRK') {
              const was = row[turns[later - 1].opponentOther].split('|').map(Number);
              const now = row[turns[later].opponentOther].split('|').map(Number);
              if (!was.includes(a) && now.includes(a)) counts[offset + 5]++;
            }
          }
        }
      }
    }
  }
  if (!games || !observed) throw new Error('No matching ' + set + ' ' + profile.event + ' spell casts in the replay file.');
  const pairs = {};
  for (let a = 0; a < size; a++) {
    for (let b = 0; b < size; b++) {
      const at = (a * size + b) * width;
      if (counts[at] || counts[at + 1] || counts[at + 2]) pairs[faces[a] + '-' + faces[b]] = Array.from(counts.subarray(at, at + width));
    }
  }
  return { set, format: profile.format, games, firstDate, lastDate, pairs };
}

function compactReplays(report, entries) {
  const pairs = {};
  for (const entry of entries) {
    if (!entry.spells) continue;
    pairs[entry.spells.join('-')] = report.pairs[entry.spells.join('-')] || Array(report.set === 'TRK' ? 6 : 5).fill(0);
  }
  return { ...report, pairs };
}

function validReplays(report, set = 'WOE') {
  return replayFormats.has(set) && report?.set === set && report.format === replayFormats.get(set).format && Number.isSafeInteger(report.games) && report.games > 0 &&
    [report.firstDate, report.lastDate].every(date => /^\d{4}-\d{2}-\d{2}$/.test(date)) && report.firstDate <= report.lastDate &&
    report.pairs && !Array.isArray(report.pairs) && Object.keys(report.pairs).length > 0 &&
    Object.values(report.pairs).every(row => Array.isArray(row) && row.length === (set === 'TRK' ? 6 : 5) &&
      row.every(n => Number.isSafeInteger(n) && n >= 0) && row[0] + row[1] + row[2] <= report.games &&
      (set !== 'TRK' || row[5] <= row[4]) && row[4] <= row[3] && row[3] <= row[0]);
}

module.exports = { analyzeReplays, compactReplays, validReplays };
