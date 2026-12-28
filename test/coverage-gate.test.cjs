'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateRecommendationGate } = require('../src/draft/coverage-gate.cjs');

function pack(coverage) {
  return coverage.map((sourceCoverage, index) => ({ name: `Card ${index + 1}`, sourceCoverage, sourceScores: { seventeenLands: sourceCoverage ? 55 : null, untapped: sourceCoverage === 2 ? 55 : null }, isBasicLand: false }));
}

test('allows a visible partial ranking when one source covers at least 90% of the pack', () => {
  const result = evaluateRecommendationGate({
    recommendations: pack([1, 1, 1, 1, 1, 1, 1, 1, 1, 0]),
    hasSeventeenLands: true,
    hasUntapped: false,
    contextLabel: 'HOB Quick Draft'
  });
  assert.equal(result.ready, true);
  assert.equal(result.kind, 'partial');
  assert.equal(result.coveredByAny, 9);
});

test('pauses rankings below 90% single-source coverage', () => {
  const result = evaluateRecommendationGate({
    recommendations: pack([1, 1, 1, 1, 1, 1, 1, 1, 0, 0]),
    hasSeventeenLands: true,
    hasUntapped: false,
    contextLabel: 'HOB Quick Draft'
  });
  assert.equal(result.ready, false);
  assert.equal(result.kind, 'low-coverage');
  assert.equal(result.coveredByAny, 8);
});

test('complementary gaps cannot combine into an eligible source', () => {
  const recommendations = pack([2,2,2,2,2,2,1,1,1,1]);
  for (const row of recommendations.slice(-2)) row.sourceScores = { seventeenLands: null, untapped: 50 };
  const result = evaluateRecommendationGate({recommendations});
  assert.equal(result.ready, false);
  assert.equal(result.coveredByAny, 10);
  assert.deepEqual(result.bySource, {seventeenLands:8, untapped:8});
});

test('still pauses when no card has a usable rating', () => {
  const result = evaluateRecommendationGate({
    recommendations: pack([0, 0, 0]),
    hasSeventeenLands: true,
    hasUntapped: false,
    contextLabel: 'HOB Quick Draft'
  });
  assert.equal(result.ready, false);
  assert.equal(result.kind, 'missing-sources');
});
