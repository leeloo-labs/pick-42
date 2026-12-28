'use strict';

const { normalizeCardName } = require('../csv.cjs');
const { normalizeFormat } = require('../archetype-corpus.cjs');
const { createLibrary } = require('./trk-library.cjs');
const { analyze, compactReport, validReport } = require('./game-data.cjs');
const { createWoeLibrary } = require('./woe-library.cjs');
const { analyzeReplays, compactReplays, validReplays } = require('./replay-data.cjs');
const { createTdmLibrary } = require('./tdm-library.cjs');
const { analyzeDrafts, compactDrafts, validDrafts } = require('./draft-data.cjs');

const libraries = new Map([['TRK', createLibrary()], ['WOE', createWoeLibrary()], ['TDM', createTdmLibrary()]]);
const woe = require('./woe-evidence.json');
const tdm = require('./tdm-evidence.json');
const bundled = { TRK: require('./trk-evidence.json'), WOE: { premier: woe.premier }, TDM: { premier: tdm.premier } };
const pickTwo = require('./trk-pick-two.json');
const replays = { TRK: pickTwo.replay, WOE: woe.replay, TDM: tdm.replay };
const drafts = { TRK: pickTwo.draft, TDM: tdm.draft };
const cardIds = new Map();
for (const [set, library] of libraries) {
  const names = new Map();
  for (const card of library.cards) {
    names.set(normalizeCardName(card.name), card.id);
    const alternate = card.adventure || card.omen;
    if (alternate) names.set(normalizeCardName(card.name + ' // ' + alternate.name), card.id);
  }
  cardIds.set(set, names);
}

// Purely advisory. The caller passes the active, OUT-filtered pool. A live
// match is based on the event itself, never a PREP selection or another set.
function spotInteractions({ draft, pool = [], excludedNames = [], builds = [], prepFormat, prepSet }) {
  const library = libraries.get(String(draft.setCode || '').toUpperCase());
  const live = Boolean(library);
  const set = library?.set || libraries.get(String(prepSet).toUpperCase())?.set || 'WOE';
  const result = {
    set, live, format: live ? normalizeFormat(draft.format) : prepFormat,
    pool: [], pack: [], byCard: {}, builds: {}, poolIds: [], packIds: []
  };
  if (!live) return result;
  const ids = cardIds.get(set);
  const idFor = card => ids.get(normalizeCardName(card.name));
  const present = cards => new Set(cards.map(idFor).filter(Boolean));
  const excluded = new Set(excludedNames.map(name => ids.get(normalizeCardName(name))).filter(Boolean));
  const active = card => !excluded.has(idFor(card));
  const inPool = present(pool.filter(active));
  const pack = draft.isSealed ? [] : (draft.pack || []).filter(active);
  const inPack = present(pack);
  result.poolIds = [...inPool];
  result.packIds = [...inPack];
  const picks = result.format === 'pick-two' ? 2 : 1;
  for (const entry of library.entries) {
    const needed = entry.ids.filter(id => !inPool.has(id));
    if (!needed.length) {
      result.pool.push(entry.key);
    } else if (needed.length <= picks && needed.every(id => inPack.has(id))) {
      result.pack.push(entry.key);
      for (const card of pack) {
        if (!needed.includes(idFor(card))) continue;
        const matches = result.byCard[card.name] ||= [];
        if (!matches.some(match => match.key === entry.key)) {
          matches.push({ key: entry.key, title: entry.title, caution: entry.caution, picks: needed.length });
        }
      }
    }
  }
  for (const build of builds.filter(item => item.available)) {
    const main = present([...build.mainDeck, ...build.lands]);
    const cuts = present(build.cuts);
    const matches = { deck: [], cuts: [], ids: [...main] };
    for (const entry of library.entries) {
      if (!entry.ids.every(id => inPool.has(id))) continue;
      const missing = entry.ids.filter(id => !main.has(id));
      if (!missing.length) matches.deck.push(entry.key);
      else if (missing.length === 1 && cuts.has(missing[0])) matches.cuts.push(entry.key);
    }
    result.builds[build.id] = matches;
  }
  return result;
}

function createSpotter(storage) {
  const local = {};
  for (const set of libraries.keys()) {
    local[set] = {};
    const saved = storage?.read(set);
    for (const format of Object.keys(bundled[set])) {
      if (validReport(saved?.[format], format, set)) local[set][format] = saved[format];
    }
    if (replays[set] && validReplays(saved?.replay, set)) local[set].replay = saved.replay;
    if (drafts[set] && validDrafts(saved?.draft, set)) local[set].draft = saved.draft;
  }
  return {
    library(set = 'TRK') {
      if (!libraries.has(set)) throw new Error('Unsupported synergy set.');
      const { replay, draft, ...reports } = local[set];
      return { ...libraries.get(set), reports: { ...bundled[set], ...reports }, imported: Object.keys(local[set]),
        replay: replay || replays[set] || null, draft: draft || drafts[set] || null };
    },
    async importGames(source, set = 'TRK', kind = 'games') {
      if (!storage?.write) throw new Error('Local storage unavailable.');
      const library = libraries.get(set);
      if (!library) throw new Error('Unsupported synergy set.');
      let report, key, valid;
      if (kind === 'replay' && replays[set]) {
        report = compactReplays(await analyzeReplays(source, library.cards, set), library.entries);
        valid = validReplays(report, set);
        key = 'replay';
      } else if (kind === 'draft' && drafts[set]) {
        report = compactDrafts(await analyzeDrafts(source, library.cards, set), library.entries);
        valid = validDrafts(report, set);
        key = 'draft';
      } else if (kind === 'games') {
        report = compactReport(await analyze(source, library.cards, { research: false, set }), library.entries);
        valid = validReport(report, report.format, set);
        key = report.format;
      } else throw new Error('Unsupported synergy import.');
      if (!valid) throw new Error('Incomplete ' + set + ' ' + kind + ' data.');
      const next = { ...local[set], [key]: report };
      storage.write(next, set);
      local[set] = next;
      return kind === 'draft' ? { rows: report.rows, format: report.format } : { games: report.games, format: report.format };
    }
  };
}

module.exports = { createSpotter, spotInteractions };
