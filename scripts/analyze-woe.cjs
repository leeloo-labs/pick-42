'use strict';

// node scripts/analyze-woe.cjs game_data_public.WOE.PremierDraft.csv.gz replay_data_public.WOE.PremierDraft.csv.gz
const fs = require('node:fs');
const path = require('node:path');
const { createWoeLibrary } = require('../src/draft/synergies/woe-library.cjs');
const { analyze, compactReport, validReport } = require('../src/draft/synergies/game-data.cjs');
const { analyzeReplays, compactReplays, validReplays } = require('../src/draft/synergies/woe-replays.cjs');

function save(games, replays) {
  const { entries } = createWoeLibrary();
  const premier = compactReport(games, entries);
  const replay = compactReplays(replays, entries);
  if (!validReport(premier, 'premier', 'WOE') || !validReplays(replay)) throw new Error('Invalid WOE Premier data');
  const file = path.join(__dirname, '../src/draft/synergies/woe-evidence.json');
  const json = JSON.stringify({ premier, replay }, null, 2).replace(/\[\s+(\d[\d,\s]+)\]/g, (_, values) => '[' + values.replace(/\s/g, '') + ']');
  fs.writeFileSync(file, json + '\n');
  console.log(premier.games, 'games and', replay.games, 'replay rows. Samples are reported separately.');
}

async function run(gameFile, replayFile) {
  if (!gameFile || !replayFile) throw new Error('Provide the WOE Premier game and replay exports.');
  const { cards } = createWoeLibrary();
  const games = await analyze(gameFile, cards, { set: 'WOE' });
  console.table(games.candidates.slice(0, 30));
  save(games, await analyzeReplays(replayFile));
}

if (require.main === module) run(...process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { save };
