'use strict';

// Offline only. Keep every pair in the research output, including pairs with
// no observations. The app ships just the counts for published interactions.
const { resolveLineSource, splitCsvLine } = require('../seventeenlands-dataset.cjs');
const { normalizeCardName } = require('../csv.cjs');
const catalog = require('./trk-cards.json');

const events = new Map([
  ['PremierDraft', 'premier'],
  ['PickTwoDraft', 'pick-two'], ['TradDraft', 'traditional']
]);
const basics = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']);

function readColumns(line, cards, set) {
  const columns = splitCsvLine(line.replace(/^\uFEFF/, ''));
  const byName = new Map(columns.map((name, i) => [normalizeCardName(name), i]));
  if (byName.size !== columns.length) throw new Error('Ambiguous game-data columns');
  const column = (name) => {
    const index = byName.get(normalizeCardName(name));
    if (index === undefined) throw new Error(`Missing game-data column ${name}`);
    return index;
  };
  const lead = Object.fromEntries(['expansion', 'event_type', 'draft_id', 'game_time', 'main_colors',
    'num_turns', 'on_play', 'user_game_win_rate_bucket', 'won'].map(name => [name, column(name)]));
  const ids = new Set(cards.map(card => normalizeCardName(card.name)));
  for (const name of columns.filter(name => name.startsWith('deck_')).map(name => name.slice(5))) {
    if (!basics.has(name) && !ids.has(normalizeCardName(name))) throw new Error(`Unknown ${set} card ${name}`);
  }
  return {
    lead, size: columns.length,
    cards: cards.map(({ name }) => [column('deck_' + name), column('opening_hand_' + name), column('drawn_' + name)])
  };
}

function stratum(row, lead) {
  const turns = Number(row[lead.num_turns]);
  const skill = row[lead.user_game_win_rate_bucket];
  return [row[lead.main_colors], row[lead.on_play], turns <= 6 ? 0 : turns <= 10 ? 1 : turns <= 14 ? 2 : 3,
    skill ? Math.floor(Number(skill) * 10) : '?'].join('|');
}

// An exploratory screen for lines to inspect by hand. The interaction contrast
// subtracts the two single-card associations. Center on games with similar
// colors, play/draw, turn count and player win-rate bucket. Small buckets shrink
// toward the overall rate. This is descriptive, never a ranking adjustment.
function screen(counts, residuals) {
  let contrast = 0;
  let variance = 0;
  for (let group = 0; group < 4; group++) {
    const n = counts[group * 2];
    if (n < 50) return null;
    contrast += (group === 0 || group === 3 ? 1 : -1) * residuals[group] / (n + 100);
    variance += 0.25 / n;
  }
  return Number((contrast / Math.sqrt(variance)).toFixed(3));
}

// Historical exports use 0.0 and 1.0 in some late-added card columns.
const countPattern = /^\d+(?:\.0+)?$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

async function analyze(source, cards = catalog, { research = true, set = 'TRK' } = {}) {
  if (!['TRK', 'WOE', 'TDM'].includes(set)) throw new Error('Unsupported set');
  const drafts = new Set();
  const strata = new Map();
  const lines = resolveLineSource(source);
  const size = cards.length;
  const counts = new Uint32Array(size * size * 8);
  const residuals = research ? new Float64Array(size * size * 4) : null;
  const deck = new Uint16Array(size);
  const seen = new Uint8Array(size);

  // Ordinary imports need just one pass. Offline research first measures
  // the reference win rates used to screen candidates in the second pass.
  function countPairs(row, keys, won, lineNumber, residual) {
    let n = 0;
    for (let i = 0; i < size; i++) {
      const [d, h, r] = keys.cards[i];
      if (row[d] === '0') continue;
      if (!countPattern.test(row[d]) || !countPattern.test(row[h]) || !countPattern.test(row[r])) {
        throw new Error(`Missing or invalid card counts in row ${lineNumber}`);
      }
      if (Number(row[d]) > 0) {
        deck[n++] = i;
        seen[i] = Number(Number(row[h]) + Number(row[r]) > 0);
      }
    }
    for (let a = 0; a < n; a++) {
      const i = deck[a];
      for (let b = a + 1; b < n; b++) {
        const j = deck[b];
        // Canonical catalog order. Neither, first only, second only, both.
        const cell = (i * size + j) * 4 + seen[i] + 2 * seen[j];
        counts[cell * 2]++;
        counts[cell * 2 + 1] += won;
        if (research) residuals[cell] += residual;
      }
    }
  }

  let keys, header, event, firstDate, lastDate, games = 0, wins = 0, excludedContender = 0;
  async function scan(baseline = false) {
    let lineNumber = 0, scanned = 0, skipped = 0, wonCount = 0;
    for await (const line of lines.openLines()) {
      if (++lineNumber === 1) {
        if (header !== undefined && header !== line) throw new Error('Game file changed during scan');
        header = line;
        keys = readColumns(line, cards, set);
        continue;
      }
      if (!line) continue;
      // 17Lands quotes card names in the header. Numeric cells need no CSV unescaping.
      const row = line.includes('"') ? splitCsvLine(line) : line.split(',');
      const { lead } = keys;
      const type = row[lead.event_type];
      const date = row[lead.game_time]?.slice(0, 10);
      if (row.length !== keys.size || !row[lead.draft_id] || !datePattern.test(date) || !/^(True|False)$/i.test(row[lead.won])) {
        throw new Error(`Incomplete game row ${lineNumber}`);
      }
      if (lineNumber % 1500 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      // The public PremierDraftCombined export includes Contender events.
      if (set === 'TRK' && row[lead.expansion] === set && type === 'ContenderDraft') {
        skipped++;
        continue;
      }
      if (row[lead.expansion] !== set || (set !== 'TRK' && type !== 'PremierDraft') || !events.has(type) || (event && event !== type)) {
        throw new Error(`Expected a single ${set} format, received ${row[lead.expansion]} ${type}`);
      }
      event = type;
      const won = Number(/^true$/i.test(row[lead.won]));
      scanned++;
      wonCount += won;
      const key = research && stratum(row, lead);
      if (baseline) {
        const bucket = strata.get(key) || { games: 0, wins: 0 };
        strata.set(key, bucket);
        bucket.games++;
        bucket.wins += won;
        continue;
      }
      if (!firstDate || date < firstDate) firstDate = date;
      if (!lastDate || date > lastDate) lastDate = date;
      drafts.add(row[lead.draft_id]);
      const bucket = research && strata.get(key);
      if (research && !bucket) throw new Error('Game file changed during scan');
      const residual = research ? won - (bucket.wins + 50 * wins / games) / (bucket.games + 50) : 0;
      countPairs(row, keys, won, lineNumber, residual);
    }
    if (skipped && event !== 'PremierDraft') throw new Error('Contender rows require a TRK Premier Draft export.');
    if (!scanned) throw new Error('No games found');
    if (games && (scanned !== games || wonCount !== wins || skipped !== excludedContender)) throw new Error('Game file changed during scan');
    games = scanned;
    wins = wonCount;
    excludedContender = skipped;
  }
  if (research) await scan(true);
  await scan();
  const pairs = {};
  const candidates = [];
  for (let i = 0; i < size; i++) {
    for (let j = i + 1; j < size; j++) {
      const offset = (i * size + j) * 4;
      const key = [cards[i].id, cards[j].id].join('-');
      const cells = Array.from(counts.subarray(offset * 2, offset * 2 + 8));
      pairs[key] = cells;
      if (!research) continue;
      const score = screen(cells, residuals.subarray(offset, offset + 4));
      if (score !== null) candidates.push({ key, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return { set, format: events.get(event), events: [event], firstDate, lastDate, games, wins, excludedContender, drafts: drafts.size, pairs, candidates };
}

// Pair keys and counts stay in catalog order even if a play is explained
// with the second card first. Discard draft ids and exploratory scores.
function compactReport(report, entries) {
  const { set, format, events, firstDate, lastDate, games, wins, excludedContender, drafts } = report;
  const pairs = {};
  for (const entry of entries) {
    if (entry.ids.length === 2) pairs[entry.key] = report.pairs[entry.key];
  }
  return { set, format, events, firstDate, lastDate, games, wins, excludedContender, drafts, pairs };
}

function validReport(report, format, set = 'TRK') {
  if (!['TRK', 'WOE', 'TDM'].includes(set)) return false;
  if (set !== 'TRK' && (format !== 'premier' || report?.excludedContender)) return false;
  if (report?.set !== set || report.format !== format || !format ||
      !Array.isArray(report.events) || report.events.length !== 1 || events.get(report.events[0]) !== format ||
      !datePattern.test(report.firstDate) || !datePattern.test(report.lastDate) || report.firstDate > report.lastDate ||
      !Number.isSafeInteger(report.games) || report.games < 1 ||
      !Number.isSafeInteger(report.drafts) || report.drafts < 1 || report.drafts > report.games ||
      !Number.isSafeInteger(report.wins) || report.wins < 0 || report.wins > report.games ||
      !Number.isSafeInteger(report.excludedContender) || report.excludedContender < 0 ||
      (report.excludedContender && format !== 'premier') ||
      !report.pairs || Array.isArray(report.pairs) || !Object.keys(report.pairs).length) return false;
  return Object.values(report.pairs).every(cells => Array.isArray(cells) && cells.length === 8 &&
    cells.every((n, i) => Number.isSafeInteger(n) && n >= 0 && (i % 2 === 0 || n <= cells[i - 1])) &&
    cells[0] + cells[2] + cells[4] + cells[6] <= report.games &&
    cells[1] + cells[3] + cells[5] + cells[7] <= report.wins);
}

module.exports = { analyze, compactReport, validReport, screen };
