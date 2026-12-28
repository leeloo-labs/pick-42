'use strict';

const { normalizeCardName, normalizedHeader, numberValue, parseCsv, percentValue, readColumn } = require('../csv.cjs');

const ADJUSTED_IN_HAND = 'In Hand WR (adjusted)';

function parseUntappedCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) throw new Error('The Untapped CSV is empty.');

  // Use a single basis for the export, including when an adjusted value is blank.
  const sampleSizeAdjusted = Object.keys(rows[0]).some((header) => normalizedHeader(header) === normalizedHeader(ADJUSTED_IN_HAND));
  const rate = (row, adjustedHeader, aliases) => percentValue(readColumn(row, sampleSizeAdjusted ? [adjustedHeader] : aliases));
  const cards = rows.map((row) => {
    const name = readColumn(row, ['Card', 'Name', 'Card Name']);
    if (!name) return null;
    const inHandWinRateDelta = rate(row, 'In Hand WR Δ (adjusted)', ['In Hand WR Δ (comparable to IIH)', 'In Hand WR Delta', 'In Hand WR Difference', 'In Hand Win Rate Difference', 'IWD', 'IIH']);
    return {
      key: normalizeCardName(name),
      name,
      inHandWinRate: rate(row, ADJUSTED_IN_HAND, ['In Hand WR (comparable to GIH WR)', 'In Hand WR', 'In Hand Win Rate', 'GIH WR']),
      inHandWinRateDelta,
      improvementInHand: inHandWinRateDelta,
      openingHandWinRate: rate(row, 'In Opening Hand WR (adjusted)', ['In Opening Hand WR (comparable to OH WR)', 'In Opening Hand WR', 'Opening Hand WR']),
      playedWinRate: rate(row, 'Played WR (adjusted)', ['Played WR', 'Played Win Rate']),
      includedWinRate: rate(row, 'Included WR (adjusted)', ['Included WR', 'Included Win Rate']),
      avgLastOffered: numberValue(readColumn(row, ['Avg Last Offered (comparable to ALSA)', 'Avg Last Offered', 'Average Last Offered', 'ALSA'])),
      games: numberValue(readColumn(row, ['Total Games', 'Games', '# Games'])),
      ...(sampleSizeAdjusted ? { sampleSizeAdjusted } : {}),
      source: 'untapped'
    };
  }).filter(Boolean);

  if (!cards.some((card) => card.inHandWinRate !== null)) {
    throw new Error('The Untapped CSV has no usable In Hand WR values.');
  }
  return cards;
}

module.exports = { parseUntappedCsv };
