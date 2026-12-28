'use strict';

// node scripts/analyze-trk-pick-two.cjs <game.csv.gz> <replay.csv.gz> <draft.csv.gz>
const fs = require('node:fs');
const path = require('node:path');
const { createLibrary } = require('../src/draft/synergies/trk-library.cjs');
const { analyze, compactReport, validReport } = require('../src/draft/synergies/game-data.cjs');
const { analyzeReplays, compactReplays, validReplays } = require('../src/draft/synergies/replay-data.cjs');
const { analyzeDrafts, compactDrafts, validDrafts } = require('../src/draft/synergies/draft-data.cjs');
const { saveReports } = require('./analyze-trk-games.cjs');

async function run(gameFile, replayFile, draftFile) {
  if (!gameFile || !replayFile || !draftFile) throw new Error('Provide TRK Pick Two game, replay and draft exports in that order.');
  const library = createLibrary();
  const { cards, entries } = library;
  const games = await analyze(gameFile, cards, { set: 'TRK' });
  if (!validReport(games, 'pick-two', 'TRK')) throw new Error('Expected TRK Pick Two games.');
  const replay = compactReplays(await analyzeReplays(replayFile, cards, 'TRK'), entries);
  const draft = compactDrafts(await analyzeDrafts(draftFile, cards, 'TRK'), entries);
  if (!validReplays(replay, 'TRK') || !validDrafts(draft, 'TRK')) throw new Error('Invalid TRK Pick Two evidence.');
  const file = path.join(__dirname, '../src/draft/synergies/trk-pick-two.json');
  const json = JSON.stringify({ replay, draft }, null, 2).replace(/\[\s+(\d[\d,\s]+)\]/g, (_, values) => '[' + values.replace(/\s/g, '') + ']');
  saveReports({ 'pick-two': compactReport(games, entries) }, library);
  fs.writeFileSync(file, json + '\n');
  console.log(games.games, 'games,', replay.games, 'replays,', draft.decisions, 'draft choices,', draft.excludedDuplicates, 'invalid duplicate selections excluded.');
  console.log(games.candidates.length, 'pairs with at least 50 games per group.');
}

if (require.main === module) run(...process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
