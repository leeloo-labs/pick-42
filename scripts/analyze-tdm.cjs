'use strict';

// node scripts/analyze-tdm.cjs <folder with the five Premier Draft exports>
const fs = require('node:fs');
const path = require('node:path');
const { createTdmLibrary } = require('../src/draft/synergies/tdm-library.cjs');
const { analyze, compactReport, validReport } = require('../src/draft/synergies/game-data.cjs');
const { analyzeReplays, compactReplays, validReplays } = require('../src/draft/synergies/replay-data.cjs');
const { analyzeDrafts, compactDrafts, validDrafts } = require('../src/draft/synergies/tdm-drafts.cjs');
const { parseSeventeenLandsCsv } = require('../src/draft/sources/seventeenlands.cjs');
const { parseUntappedCsv } = require('../src/draft/sources/untapped.cjs');

function save(games, replays, drafts) {
  const { entries } = createTdmLibrary();
  const premier = compactReport(games, entries);
  const replay = compactReplays(replays, entries);
  const draft = compactDrafts(drafts, entries);
  if (!validReport(premier, 'premier', 'TDM') || !validReplays(replay, 'TDM') || !validDrafts(draft)) {
    throw new Error('Invalid TDM Premier data');
  }
  const file = path.join(__dirname, '../src/draft/synergies/tdm-evidence.json');
  const json = JSON.stringify({ premier, replay, draft }, null, 2).replace(/\[\s+(\d[\d,\s]+)\]/g, (_, values) => '[' + values.replace(/\s/g, '') + ']');
  fs.writeFileSync(file, json + '\n');
  console.log(premier.games, 'games,', replay.games, 'replay rows and', draft.decisions, 'draft choices. Samples are reported separately.');
}

// Verify the two independent card lists without bundling personal ratings.
function ratings(folder) {
  const files = fs.readdirSync(folder);
  const { cards } = createTdmLibrary();
  return [
    ['seventeenLands', /^card-ratings.*\.csv$/i, parseSeventeenLandsCsv, 'gihWinRate'],
    ['untapped', /^Untapped.*\.csv$/i, parseUntappedCsv, 'inHandWinRate']
  ].map(([source, pattern, parse, field]) => {
    const matching = files.filter(name => pattern.test(name));
    if (matching.length !== 1) throw new Error('Expected one ' + source + ' Premier ratings file.');
    const label = matching[0];
    const text = fs.readFileSync(path.join(folder, label), 'utf8');
    const rows = parse(text);
    const names = new Set(rows.map(row => row.name));
    if (names.size !== cards.length || rows.length !== cards.length || cards.some(c => !names.has(c.name))) {
      throw new Error('Ratings do not match the TDM sheet for ' + source);
    }
    console.log(source, rows.filter(row => Number.isFinite(row[field])).length, 'usable ratings');
    return { source, label, text, setCode: 'tdm', format: 'premier' };
  });
}

async function run(folder) {
  if (!folder) throw new Error('Provide the directory containing all five TDM Premier Draft exports.');
  ratings(folder);
  const { cards } = createTdmLibrary();
  const file = type => path.join(folder, type + '_data_public.TDM.PremierDraft.csv.gz');
  const games = await analyze(file('game'), cards, { set: 'TDM' });
  console.table(games.candidates.slice(0, 30));
  const replays = await analyzeReplays(file('replay'), cards, 'TDM');
  save(games, replays, await analyzeDrafts(file('draft'), cards));
}

if (require.main === module) run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { save, ratings };
