'use strict';

// Usage: node scripts/analyze-trk-games.cjs input.csv.gz [more.csv.gz ...]
// Print leads for manual inspection. Only the compact, format-specific counts
// for already published pairs are bundled with the app.
const fs = require('node:fs');
const path = require('node:path');
const { analyze, compactReport, validReport } = require('../src/draft/synergies/game-data.cjs');
const { createLibrary } = require('../src/draft/synergies/trk-library.cjs');

async function run(files) {
  if (!files.length) throw new Error('Provide one or more 17Lands TRK game exports');
  const library = createLibrary();
  const evidence = {};
  for (const file of files) {
    const result = await analyze(file);
    const { pairs, candidates, ...summary } = result;
    if (evidence[result.format]) throw new Error('Use one file per format');
    evidence[result.format] = compactReport(result, library.entries);
    if (!validReport(evidence[result.format], result.format)) throw new Error('Invalid TRK report');
    console.log(summary, Object.keys(pairs).length, 'pairs screened', candidates.length, 'with 50+ games per group');
    console.table(candidates.slice(0, 20));
  }
  saveReports(evidence, library);
}

function saveReports(evidence, library) {
  const output = path.resolve(__dirname, '../src/draft/synergies/trk-evidence.json');
  const saved = fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : {};
  const merged = {};
  for (const format of ['premier', 'pick-two', 'traditional']) {
    const report = evidence[format] || saved[format];
    if (!report) continue;
    if (!validReport(report, format) || library.entries.some(entry => entry.ids.length === 2 && !report.pairs[entry.key])) {
      throw new Error(`Rebuild the ${format} report with a matching game export`);
    }
    merged[format] = compactReport(report, library.entries);
  }
  const pretty = JSON.stringify(merged, null, 2).replace(/\[\s+(\d[\d,\s]+)\]/g, (_, cells) => '[' + cells.replace(/\s/g, '') + ']');
  fs.writeFileSync(output, pretty + '\n');
}
if (require.main === module) run(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { saveReports };
