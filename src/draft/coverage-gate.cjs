'use strict';

function evaluateRecommendationGate({
  recommendations = [],
  demo = false,
  hasSeventeenLands = false,
  hasUntapped = false,
  contextLabel = 'this set'
} = {}) {
  const draftable = recommendations.filter((card) => !card.isBasicLand);
  const coveredByBoth = draftable.filter((card) => card.sourceCoverage === 2).length;
  const coveredByAny = draftable.filter((card) => card.sourceCoverage >= 1).length;
  const total = draftable.length;
  const bothCoverage = total ? coveredByBoth / total : 0;
  const covered = source => draftable.filter(card => Number.isFinite(card.sourceScores?.[source])).length;
  const bySource = { seventeenLands: covered('seventeenLands'), untapped: covered('untapped') };
  const best = Math.max(bySource.seventeenLands, bySource.untapped);
  const counts = { coveredByBoth, coveredByAny, bySource, total };

  if (!total) {
    return { ready: false, kind: 'waiting', message: 'Waiting for a draft pack', coveredByBoth, coveredByAny, total };
  }
  if (demo) {
    return { ready: true, kind: 'demo', message: 'Sample data is active for the sample draft only', coveredByBoth, coveredByAny, total };
  }
  if (draftable.some(card => /^Arena card \d+$/.test(card.name))) {
    return { ...counts, ready: false, kind: 'identity', message: 'Some cards need names. Check the Arena card catalog.' };
  }
  if (bothCoverage >= 0.9) {
    return { ...counts, ready: true, kind: 'ready', message: 'Both sources cover the live pack' };
  }
  if (best / total >= 0.9) {
    return { ...counts, ready: true, kind: 'partial', message: `Partial data · ${best}/${total} covered by one source` };
  }
  if (!coveredByAny && (!hasSeventeenLands || !hasUntapped)) {
    return { ...counts, ready: false, kind: 'missing-sources', message: `No matching ratings for ${contextLabel}. Add a 17Lands or Untapped CSV.` };
  }
  return { ...counts, ready: false, kind: 'low-coverage',
    message: `One source needs ${Math.ceil(total * 0.9)} of ${total} nonbasic cards. 17Lands covers ${bySource.seventeenLands}, Untapped covers ${bySource.untapped}.` };

}

// The renderer receives measurements even when coverage is insufficient, but
// never a recommendation order or score disguised as an unranked card list.
function presentDraftRecommendations(recommendations, gate) {
  if (gate.ready) return recommendations;
  return [...recommendations].sort((left, right) => left.packIndex - right.packIndex).map((card) => ({
    ...card,
    score: null,
    philosophyDelta: null,
    adjustments: {},
    sourceScores: {},
    dataScore: null,
    contextualRank: null,
    rawRank: null,
    eligible: false,
    highlight: null,
    reasons: [],
    pickOutlook: null,
    metrics: { ...card.metrics, impactFlag: null }
  }));
}

module.exports = { evaluateRecommendationGate, presentDraftRecommendations };
