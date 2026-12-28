'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { analyzePoolSynergy, rankPickTwoPairs, recommendPickTwoPair, scoreDraftPack, inferDraftLane } = require('../src/draft/blend-engine.cjs');
const { allocateLands, buildLimitedDecks } = require('../src/draft/deck-builder.cjs');
const library = require('../src/draft/ratings/index.cjs');
const catalog = new Map(Object.values(library.catalog()).map(card => [card.name, card]));
const officer = catalog.get('Academy Instructor');
const maco = catalog.get('MACO Strike Team');
const spock = catalog.get('Spock, Always Your Friend');
const aura = catalog.get("Captain's Tutelage");
const outsider = { name: 'Gold creature', manaCost: '{B}{G}', typeLine: 'Creature — Elf' };
const draft = { format: 'Pick Two Draft', setCode: 'TRK', pool: [] };
function pack(cards, rates, options = {}) {
  const args = { ...draft, cards, seventeenLands: cards.map((card, i) => ({
    name: card.name, gihWinRate: rates[i], gamesInHand: 9000
  })), ...options };
  return { ...args, recommendations: scoreDraftPack(args) };
}

test('a whole pair can beat every partner of the highest individual card', () => {
  const args = pack([spock, aura, outsider], [55, 54, 56]);
  assert.equal(args.recommendations[0].name, outsider.name);
  const pairs = rankPickTwoPairs(args);
  assert.equal(pairs.length, 3);
  const best = pairs[0];
  assert.deepEqual([best.first.name, best.second.name].sort(), [aura.name, spock.name]);
  assert.match(best.reason, /Spock can find Captain/);
  for (const card of [spock, aura]) {
    const pinned = recommendPickTwoPair({ ...args, firstName: card.name });
    assert.equal(pinned.first.name, card.name);
    assert.equal(pinned.score, best.score);
  }
  const reverse = pack([outsider, aura, spock], [56, 54, 55]);
  assert.equal(recommendPickTwoPair(reverse).score, best.score);
});

test('pairs use physical copies, omit basics and unrated cards and honor a lock', () => {
  const basic = { name: 'Island', typeLine: 'Basic Land — Island' };
  const args = pack([aura, aura, outsider, basic, maco], [53, 53, 60, 65, null], {
    lane: { status: 'locked', mode: 'lock-no-splash', colors: ['R','U'], confidence: 100 }
  });
  const pairs = rankPickTwoPairs(args);
  assert.equal(pairs.length, 3);
  assert.deepEqual([pairs[0].first.packIndex, pairs[0].second.packIndex], [0, 1]);
  assert.ok(pairs.every(pair => pair.first.packIndex < 3 && pair.second.packIndex < 3));
  assert.equal(recommendPickTwoPair({ ...args, firstName: basic.name }), null);
  assert.equal(recommendPickTwoPair(pack([spock, aura], [51, 50])), null);
});

test('Officer tokens can support their own producer and another payoff in either direction', () => {
  const ordinary = catalog.get('Starfleet Security');
  const solo = analyzePoolSynergy(officer, [ordinary]);
  assert.deepEqual(solo.reasons.map(reason => reason.detail), ['creates its own Officer tokens']);
  assert.ok(analyzePoolSynergy(officer, [maco]).score > solo.score);
  assert.ok(analyzePoolSynergy(maco, [officer]).score > 0);
  assert.equal(analyzePoolSynergy(ordinary, [officer]).score, 0);
});

test('Pick Two postpones commitment and Stay Open removes inferred color and trophy pressure', () => {
  const pool = Array.from({ length: 18 }, (_, i) => i % 2 ? officer : catalog.get('Cloistered Telepath'));
  const args = { ...draft, packNumber: 2, pool };
  assert.notEqual(inferDraftLane({ ...args, pool: pool.slice(0, 14) }).status, 'committed');
  assert.equal(inferDraftLane(args).status, 'committed');
  const lane = inferDraftLane({ ...args, preference: { mode: 'stay-open' } });
  const choice = pack([maco, spock, aura], [55, 56, 57], { ...args, lane });
  for (const card of choice.recommendations) {
    assert.equal(Math.abs(card.adjustments.color), 0);
    assert.equal(card.adjustments.lane, 0);
    assert.equal(card.adjustments.archetype, 0);
    assert.equal(card.draftLane.tier, 0);
  }
});

test('hybrid double pips require sources only when the other half is unavailable', () => {
  const cards = [catalog.get('The Duras Sisters'), catalog.get("La'An Noonien-Singh, Security")];
  const mana = colors => allocateLands(cards, [], { colors, splashColors: [] }, 17);
  assert.equal(mana(['U','R']).targets.R, 9);
  assert.equal(mana(['B','R']).targets.R, 6);
});

test('Pick Two compares complete builds, explains risky mana and respects a no-splash preference', () => {
  const names = ['Federation Probe', 'Open Communications', 'Marooned', 'Starfleet Security', 'The Duras Sisters',
    spock.name, spock.name, 'Planetary Patrol', 'Boarding Action', 'Perils of the Past', aura.name,
    'Cloistered Telepath', 'Cloistered Telepath', 'Plasma Cascade', 'Consider the Prime Directive',
    'Consider the Prime Directive', officer.name, 'Melkotian Adjudicator', 'Make It So',
    "La'An Noonien-Singh, Security", 'Emergency Holographic Crew', 'Interstellar Effigy', 'Silicate Surveyor',
    'Temporal Conqueror', 'Temporal Conqueror', maco.name, 'Common Goal', 'Earth, Sector 001', 'Orion'];
  const pool = names.map(name => catalog.get(name));
  const args = { ...draft, pool, seventeenLands: names.map((name, index) => ({
    name, gihWinRate: index >= 23 ? 65 : 54, gamesInHand: 8000
  })) };
  const [base, splash] = buildLimitedDecks(args);
  assert.equal(base.name, 'Izzet');
  assert.equal(base.summary.total, 40);
  assert.match(base.label, /MANA TARGETS MET/);
  assert.ok(splash.score > base.score && splash.mana.warnings.length);
  assert.match(splash.label, /SHORT/);
  const locked = buildLimitedDecks({ ...args, preferredLane: { status: 'locked', mode: 'lock-no-splash', colors: ['U','R'] } });
  assert.ok(locked.every(build => !build.splashColors.length));
});
