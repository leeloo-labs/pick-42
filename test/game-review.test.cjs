'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ArenaLogParser } = require('../src/core/arena-log-parser.cjs');
const {
  GameReviewTracker,
  analyzePostGameReview,
  buildDeviationAnalysis,
  castableByManaBase,
  castingProblem,
  clampManualRecord,
  dominanceAnalysis,
  draftDeckMatchDecision,
  eventWrapUpVerdict,
  gameShapeAnalysis,
  isEarlyConcession,
  replaceRebuiltReviewInPlace,
  reviewDeckIdentity,
  registeredBuild,
  replayDeck,
  reviewEventGroups,
  sourceCounts,
  turningPointAnalysis
} = require('../src/draft/game-review.cjs');

const projectRoot = path.resolve(__dirname, '..');

function card(instanceId, name, manaCost, typeLine, ownerSeatId = 1) {
  return { instanceId, grpId: instanceId + 1000, name, manaCost, typeLine, ownerSeatId, controllerSeatId: ownerSeatId };
}

function state({ turn, hand, lands, complete = false, won = null }) {
  return {
    connected: true,
    complete,
    result: complete ? { winnerSeatId: won ? 1 : 2, won, reason: 'Concede' } : null,
    matchId: 'review-match',
    gameNumber: 1,
    stage: 'GameStage_Play',
    localSeatId: 1,
    turn: { number: turn, phase: 'First main', step: '', activeSeatId: 1, prioritySeatId: 1, decisionSeatId: 1 },
    players: [{ seatId: 1, label: 'You', life: 20, mulligans: 0 }],
    hand,
    graveyard: [],
    exile: [],
    stack: [],
    battlefield: lands,
    knownOpponentCards: [card(901, 'Opponent Red Spell', '{1}{R}', 'Instant', 2)]
  };
}

const burn = card(11, 'Double Red Removal', '{1}{R}', 'Instant');
const swampOne = card(21, 'Swamp', '', 'Basic Land — Swamp');
const swampTwo = card(22, 'Swamp', '', 'Basic Land — Swamp');
const swampThree = card(23, 'Swamp', '', 'Basic Land — Swamp');

test('counts visible mana sources and explains casting problems', () => {
  const sources = sourceCounts([swampOne, swampTwo]);
  assert.equal(sources.B, 2);
  assert.deepEqual(castingProblem(burn, [swampOne, swampTwo], sources), {
    kind: 'color',
    missingColors: ['R'],
    manaValue: 2
  });
});

test('keeps the selected Rakdos identity when the exact deck contains a green hybrid symbol', () => {
  const identity = reviewDeckIdentity({
    selectedBuild: { id: 'rakdos', name: 'Rakdos' },
    selectedBuildId: 'rakdos',
    mainDeck: [{ name: 'Hybrid Playable', manaCost: '{1}{B/G}' }]
  });
  assert.deepEqual(identity, { buildId: 'rakdos', name: 'Rakdos' });
});

test('only accepts a game whose deck size and opening hand match the registered draft deck', () => {
  const deck = {
    name: 'Boros Dwarves',
    total: 40,
    cards: [
      { name: 'Dwarven Mauler', grpId: 103471, quantity: 1 },
      { name: 'Stone by Sunlight', grpId: 103395, quantity: 2 }
    ],
    lands: [
      { name: 'Plains', grpId: 89204, quantity: 8 },
      { name: 'Mountain', grpId: 84597, quantity: 9 }
    ]
  };
  const base = {
    matchId: 'limited-match',
    gameNumber: 1,
    localSeatId: 1,
    battlefield: [],
    stack: [],
    zones: [{ seatId: 1, hand: 7, library: 33, graveyard: 0, exile: 0 }]
  };

  assert.equal(draftDeckMatchDecision({
    ...base,
    hand: [103471, 103395, 89204, 89204, 84597, 84597, 84597].map((grpId) => ({ grpId }))
  }, deck).status, 'accepted');

  const constructed = draftDeckMatchDecision({
    ...base,
    zones: [{ seatId: 1, hand: 7, library: 53, graveyard: 0, exile: 0 }],
    hand: [{ grpId: 103471 }]
  }, deck);
  assert.equal(constructed.status, 'rejected');
  assert.match(constructed.reason, /60-card game deck/);

  const wrongCards = draftDeckMatchDecision({ ...base, hand: [{ grpId: 999999 }] }, deck);
  assert.equal(wrongCards.status, 'rejected');
  assert.match(wrongCards.reason, /opening hand/i);
});

test('rejects an off-color replacement even when its raw score is higher', () => {
  assert.equal(castableByManaBase({ name: 'Elven Raft-Steerer', manaCost: '{2}{U}', typeLine: 'Creature' }, { B: 10, R: 7 }), false);
  assert.equal(castableByManaBase({ name: 'Smaug\'s Fury', manaCost: '{1}{R}', typeLine: 'Instant' }, { B: 10, R: 7 }), true);

  const tracker = new GameReviewTracker();
  const finisher = card(31, 'Expensive Finisher', '{4}{B}', 'Creature');
  tracker.arm({ deck: {
    name: 'Rakdos',
    cards: [{ ...finisher, quantity: 1 }],
    lands: [],
    cuts: [
      { name: 'Elven Raft-Steerer', manaCost: '{2}{U}', typeLine: 'Creature', deckValue: 99 },
      { name: 'Smaug\'s Fury', manaCost: '{1}{R}', typeLine: 'Instant', deckValue: 38 }
    ],
    total: 40,
    mana: { sources: { B: 10, R: 7 }, targets: { B: 9, R: 7 } }
  } });
  tracker.consume(state({ turn: 1, hand: [finisher], lands: [swampOne] }));
  tracker.consume(state({ turn: 3, hand: [finisher], lands: [swampOne, swampTwo] }));
  for (const turn of [5, 7, 9, 11, 13]) {
    tracker.consume(state({ turn, hand: [finisher], lands: [swampOne, swampTwo, swampThree], complete: turn === 13, won: turn === 13 ? false : null }));
  }
  assert.deepEqual(tracker.snapshot().latest.stranded[0].turnNumbers, [5, 6, 7]);

  const suggestion = tracker.snapshot().latest.suggestion;
  assert.equal(suggestion.kind, 'card-swap');
  assert.equal(suggestion.title, "Test Smaug's Fury over Expensive Finisher");
  assert.match(suggestion.detail, /registered B\/R mana base/);
});

test('excludes conditional cost reductions from printed-mana curve evidence', () => {
  const tracker = new GameReviewTracker();
  const batCloud = {
    ...card(41, 'Dreaded Bat-Cloud', '{4}{B}', 'Creature — Bat'),
    rulesText: 'This spell costs {3} less to cast if a creature died this turn.'
  };
  tracker.arm({ deck: {
    name: 'Rakdos',
    cards: [{ ...batCloud, quantity: 1 }],
    lands: [],
    cuts: [{ name: 'Valid Two Drop', manaCost: '{1}{B}', typeLine: 'Creature', deckValue: 40 }],
    total: 40,
    mana: { sources: { B: 10, R: 7 }, targets: { B: 9, R: 7 } }
  } });
  tracker.consume(state({ turn: 1, hand: [batCloud], lands: [swampOne] }));
  tracker.consume(state({ turn: 3, hand: [batCloud], lands: [swampOne, swampTwo] }));
  tracker.consume(state({ turn: 5, hand: [batCloud], lands: [swampOne, swampTwo, swampThree], complete: true, won: false }));

  const review = tracker.snapshot().latest;
  assert.equal(review.stranded.some((entry) => entry.name === 'Dreaded Bat-Cloud'), false);
  assert.equal(review.suggestion.kind, 'hold');
  assert.ok(review.observations.some((fact) => /conditional cost reduction/i.test(fact)));
});

test('counts multiple copies stranded on one turn as one distinct turn', () => {
  const tracker = new GameReviewTracker();
  const first = card(51, 'Double-Black Spell', '{1}{B}{B}', 'Instant');
  const second = card(52, 'Double-Black Spell', '{1}{B}{B}', 'Instant');
  tracker.arm({ deck: { name: 'Rakdos', cards: [], lands: [], cuts: [], total: 40, mana: { sources: { B: 10, R: 7 }, targets: {} } } });
  tracker.consume(state({ turn: 1, hand: [first, second], lands: [swampOne] }));
  for (const turn of [3, 5, 7]) tracker.consume(state({ turn, hand: [first, second], lands: [swampOne, swampTwo], complete: turn === 7, won: turn === 7 ? false : null }));
  assert.deepEqual(tracker.snapshot().latest.stranded[0].turnNumbers, [3, 4]);
  assert.equal(tracker.snapshot().latest.stranded[0].turns, 2);
});

test('turn evidence produces one low-confidence land test after a completed game', () => {
  const tracker = new GameReviewTracker();
  tracker.arm({
    draftId: 'QuickDraft_HOB_test',
    setCode: 'HOB',
    format: 'Quick Draft',
    sourceEvidence: {
      format: 'Quick Draft',
      sourceLabel: 'quick-hob.csv',
      seventeenLands: [{ name: 'Double Red Removal', improvementInHand: 2.1, gamesInHand: 5000 }]
    },
    deck: {
      source: 'Arena course deck',
      name: 'Rakdos',
      cards: [{ ...burn, quantity: 1 }],
      lands: [
        { name: 'Swamp', typeLine: 'Basic Land — Swamp', quantity: 10 },
        { name: 'Mountain', typeLine: 'Basic Land — Mountain', quantity: 7 }
      ],
      cuts: [],
      total: 40,
      mana: { sources: { B: 10, R: 7 }, targets: { B: 9, R: 7 } }
    }
  });

  tracker.consume(state({ turn: 1, hand: [burn], lands: [swampOne, swampTwo] }));
  tracker.consume(state({ turn: 3, hand: [burn], lands: [swampOne, swampTwo, swampThree] }));
  tracker.consume(state({ turn: 5, hand: [burn], lands: [swampOne, swampTwo, swampThree], complete: true, won: false }));

  const review = tracker.snapshot().latest;
  assert.equal(review.status, 'complete');
  assert.equal(review.format, 'Quick Draft');
  assert.equal(review.sourceEvidence.sourceLabel, 'quick-hob.csv');
  assert.equal(review.sourceEvidence.seventeenLands[0].improvementInHand, 2.1);
  assert.equal(review.won, false);
  assert.equal(review.yourTurnsObserved, 3);
  assert.equal(review.stranded[0].name, 'Double Red Removal');
  assert.equal(review.stranded[0].turns, 3);
  assert.equal(review.suggestion.kind, 'land-swap');
  assert.equal(review.suggestion.title, 'Test +1 Mountain / −1 Swamp');
  assert.match(review.disclaimer, /not prove/i);
});

test('a loss without repeated mana evidence recommends holding the build', () => {
  const tracker = new GameReviewTracker();
  tracker.arm({ deck: { name: 'Rakdos', cards: [], lands: [], cuts: [], total: 40, mana: { sources: {}, targets: {} } } });
  tracker.consume(state({ turn: 1, hand: [], lands: [swampOne], complete: true, won: false }));

  const review = tracker.snapshot().latest;
  assert.equal(review.won, false);
  assert.equal(review.suggestion.kind, 'hold');
  assert.match(review.suggestion.detail, /not enough reason/i);
});

test('persisted reviews hydrate without reviving an old active match', () => {
  const tracker = new GameReviewTracker();
  tracker.hydrate([{ id: 'old:1', status: 'complete', gameNumber: 1 }]);
  tracker.arm({});
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.status, 'ready');
  assert.equal(snapshot.latest.id, 'old:1');
  assert.equal(snapshot.active, null);
});

test('persisted reviews are presented by game chronology rather than file order', () => {
  const tracker = new GameReviewTracker();
  tracker.hydrate([
    { id: 'older:1', status: 'complete', startedAt: '2026-08-24T20:00:00.000Z', completedAt: '2026-08-24T20:10:00.000Z' },
    { id: 'newer:1', status: 'complete', startedAt: '2026-08-24T22:00:00.000Z', completedAt: '2026-08-24T22:10:00.000Z' }
  ]);
  assert.equal(tracker.snapshot().latest.id, 'newer:1');
});

test('history retention never keeps a misleading partial draft event', () => {
  const tracker = new GameReviewTracker({ maxReviews: 4 });
  const reviews = [];
  for (let game = 1; game <= 3; game += 1) {
    reviews.push({
      id: `old:${game}`,
      draftId: 'old-draft',
      status: 'complete',
      analysisVersion: 4,
      completedAt: `2026-08-23T20:0${game}:00.000Z`
    });
    reviews.push({
      id: `new:${game}`,
      draftId: 'new-draft',
      status: 'complete',
      analysisVersion: 4,
      completedAt: `2026-08-24T20:0${game}:00.000Z`
    });
  }
  tracker.hydrate(reviews);
  assert.deepEqual(tracker.snapshot().reviews.map((review) => review.id), ['new:3', 'new:2', 'new:1']);
});

test('legacy review rebuilds preserve chronology and replace the review in place', () => {
  const reviews = [
    { id: 'newer:1', startedAt: '2026-08-24T23:00:00.000Z', completedAt: '2026-08-24T23:10:00.000Z' },
    { id: 'legacy:1', startedAt: '2026-08-24T21:00:00.000Z', completedAt: '2026-08-24T21:10:00.000Z', captureVersion: 3 },
    { id: 'older:1', startedAt: '2026-08-24T20:00:00.000Z', completedAt: '2026-08-24T20:10:00.000Z' }
  ];
  const rebuilt = {
    id: 'legacy:1',
    startedAt: '2026-08-24T23:30:00.000Z',
    completedAt: '2026-08-24T23:30:00.100Z',
    captureVersion: 4,
    gameTrajectory: [{ gameTurn: 1 }]
  };

  const next = replaceRebuiltReviewInPlace(reviews, reviews[1], rebuilt);
  assert.deepEqual(next.map((review) => review.id), ['newer:1', 'legacy:1', 'older:1']);
  assert.equal(next[1].startedAt, reviews[1].startedAt);
  assert.equal(next[1].completedAt, reviews[1].completedAt);
  assert.equal(next[1].captureVersion, 4);
  assert.equal(next[1].gameTrajectory.length, 1);
});

test('drops a persisted review when the observed cards clearly came from another deck', () => {
  const tracker = new GameReviewTracker();
  tracker.hydrate([
    {
      id: 'wrong-deck:1',
      status: 'complete',
      deck: {
        cards: [{ name: 'Dwarven Mauler' }],
        lands: [{ name: 'Mountain' }]
      },
      drawnCards: [
        { name: 'Vampire Nighthawk', quantity: 1 },
        { name: 'Forest', quantity: 3 },
        { name: 'Overgrown Tomb', quantity: 1 }
      ]
    },
    {
      id: 'draft-deck:1',
      status: 'complete',
      deck: {
        cards: [{ name: 'Dwarven Mauler' }],
        lands: [{ name: 'Mountain' }]
      },
      drawnCards: [
        { name: 'Dwarven Mauler', quantity: 1 },
        { name: 'Mountain', quantity: 3 }
      ]
    }
  ]);

  assert.deepEqual(tracker.snapshot().reviews.map((review) => review.id), ['draft-deck:1']);
});

test('migrates the old Bat-Cloud and off-color recommendation out of saved reviews', () => {
  const tracker = new GameReviewTracker();
  tracker.hydrate([{
    id: 'old-bat-review:1',
    status: 'complete',
    gameNumber: 1,
    deck: {
      name: 'Rakdos',
      cards: [{
        name: 'Dreaded Bat-Cloud',
        manaCost: '{4}{B}',
        typeLine: 'Creature — Bat',
        rulesText: 'This spell costs {3} less to cast if a creature died this turn.'
      }],
      cuts: [{ name: 'Elven Raft-Steerer', manaCost: '{2}{U}', typeLine: 'Creature', deckValue: 99 }],
      mana: { sources: { B: 10, R: 7 }, targets: { B: 9, R: 7 } }
    },
    stranded: [{ name: 'Dreaded Bat-Cloud', kind: 'curve', turns: 4, manaValue: 5, missingColors: [] }],
    observations: ['Dreaded Bat-Cloud was stranded across 4 of your turns.'],
    suggestion: { kind: 'card-swap', title: 'Test Elven Raft-Steerer over Dreaded Bat-Cloud' }
  }]);

  const review = tracker.snapshot().latest;
  assert.equal(review.analysisVersion, 5);
  assert.deepEqual(review.stranded, []);
  assert.equal(review.suggestion.kind, 'hold');
  assert.ok(review.observations.some((fact) => /conditional cost reduction/i.test(fact)));
});

test('hydrating repairs a deck name that borrowed another set\'s themed archetype', () => {
  const tracker = new GameReviewTracker();
  const saved = (draftId, setCode, name, completedAt) => ({
    id: `${draftId}:1`,
    draftId,
    setCode,
    status: 'complete',
    gameNumber: 1,
    won: false,
    completedAt,
    deck: {
      name,
      cards: [],
      lands: [],
      cuts: [],
      mana: { sources: {}, targets: {} },
      modeledBuild: { name, score: 50, cards: {} }
    }
  });
  tracker.hydrate([
    saved('sos-dwarves', 'SOS', 'Boros Dwarves', '2026-09-02T19:54:41.346Z'),
    saved('sos-elves', 'SOS', 'Simic Elves', '2026-09-01T19:54:41.346Z'),
    saved('hob-dwarves', 'HOB', 'Boros Dwarves', '2026-08-28T19:54:41.346Z'),
    saved('no-set', null, 'Boros Dwarves', '2026-08-27T19:54:41.346Z')
  ]);

  const reviews = tracker.snapshot().reviews;
  const byDraft = Object.fromEntries(reviews.map((entry) => [entry.draftId, entry]));
  assert.equal(byDraft['sos-dwarves'].deck.name, 'Boros');
  assert.equal(byDraft['sos-dwarves'].deck.modeledBuild.name, 'Boros');
  assert.equal(byDraft['sos-elves'].deck.name, 'Simic');
  assert.equal(byDraft['hob-dwarves'].deck.name, 'Boros Dwarves');
  assert.equal(byDraft['hob-dwarves'].deck.modeledBuild.name, 'Boros Dwarves');
  assert.equal(byDraft['no-set'].deck.name, 'Boros Dwarves');

  const groups = reviewEventGroups(reviews);
  assert.equal(groups.find((group) => group.draftId === 'sos-dwarves').name, 'Boros');
  assert.equal(groups.find((group) => group.draftId === 'hob-dwarves').name, 'Boros Dwarves');
});

test('summarizes opponent mana variance, IIH draw quality, and observable card contribution', () => {
  const review = {
    captureVersion: 2,
    deck: {
      total: 40,
      lands: [{ name: 'Mountain', typeLine: 'Basic Land — Mountain', quantity: 17 }],
      cards: [
        { name: 'High Impact Dwarf', typeLine: 'Creature — Dwarf', quantity: 1 },
        { name: 'Draw Liability', typeLine: 'Creature — Dwarf', quantity: 1 }
      ]
    },
    drawnCards: [
      { name: 'Mountain', typeLine: 'Basic Land — Mountain', quantity: 4 },
      { name: 'High Impact Dwarf', typeLine: 'Creature — Dwarf', quantity: 1 },
      { name: 'Draw Liability', typeLine: 'Creature — Dwarf', quantity: 1 }
    ],
    cardsPlayed: [{ name: 'High Impact Dwarf', damage: 7, playerDamage: 5, turnsInPlay: 3 }],
    stranded: [{ name: 'Draw Liability', turns: 3, kind: 'curve' }],
    playerMana: {
      you: { timeline: [
        { playerTurn: 1, lands: 1 },
        { playerTurn: 2, lands: 2 },
        { playerTurn: 3, lands: 3 },
        { playerTurn: 4, lands: 4 }
      ] },
      opponent: { timeline: [
        { playerTurn: 1, lands: 1, visibleNonlands: 0 },
        { playerTurn: 2, lands: 2, visibleNonlands: 1 },
        { playerTurn: 3, lands: 2, visibleNonlands: 2 },
        { playerTurn: 4, lands: 2, visibleNonlands: 3 }
      ] }
    }
  };
  const analyzed = analyzePostGameReview(review, { seventeenLands: [
    { name: 'High Impact Dwarf', improvementInHand: 5.2, gamesInHand: 20000 },
    { name: 'Draw Liability', improvementInHand: -4.1, gamesInHand: 18000 }
  ] });

  assert.equal(analyzed.postGame.variance.level, 'HIGH');
  assert.equal(analyzed.postGame.variance.opponent.kind, 'starved');
  assert.match(analyzed.postGame.drawQuality.summary, /2 of the 2/);
  assert.deepEqual(analyzed.postGame.drawQuality.cards.map((card) => card.category), ['TOP-4 · DRAWN', 'TOP-4 · DRAWN']);
  assert.equal(analyzed.postGame.contributions.mvp[0].name, 'High Impact Dwarf');
  assert.equal(analyzed.postGame.contributions.lvp[0].name, 'Draw Liability');
});

function drawLuckReview({ copies, drawnFiller, captureVersion = 2 }) {
  const filler = Array.from({ length: 20 }, (_, index) => ({ name: `Filler ${index + 1}`, typeLine: 'Creature', quantity: 1 }));
  return {
    captureVersion,
    deck: {
      total: 40,
      lands: [
        { name: 'Mountain', typeLine: 'Basic Land — Mountain', quantity: 9 },
        { name: 'Swamp', typeLine: 'Basic Land — Swamp', quantity: 8 }
      ],
      cards: [
        { name: 'Burn, Burn.', typeLine: 'Instant', quantity: copies },
        { name: 'Top Two', typeLine: 'Creature', quantity: 1 },
        { name: 'Top Three', typeLine: 'Creature', quantity: 1 },
        { name: 'Top Four', typeLine: 'Creature', quantity: 1 },
        ...filler
      ]
    },
    drawnCards: [
      { name: 'Burn, Burn.', typeLine: 'Instant', quantity: 1 },
      { name: 'Top Two', typeLine: 'Creature', quantity: 1 },
      { name: 'Mountain', typeLine: 'Basic Land — Mountain', quantity: 4 },
      { name: 'Swamp', typeLine: 'Basic Land — Swamp', quantity: 2 },
      ...filler.slice(0, drawnFiller).map((card) => ({ ...card, quantity: 1 }))
    ],
    cardsPlayed: [],
    stranded: [],
    playerMana: { you: { timeline: [] }, opponent: { timeline: [] } }
  };
}

const drawLuckRows = [
  { name: 'Burn, Burn.', improvementInHand: 5, gamesInHand: 10000 },
  { name: 'Top Two', improvementInHand: 4, gamesInHand: 10000 },
  { name: 'Top Three', improvementInHand: 3, gamesInHand: 10000 },
  { name: 'Top Four', improvementInHand: 2, gamesInHand: 10000 }
];

test('drawing one of three copies is the expected baseline, not a strong draw', () => {
  const analyzed = analyzePostGameReview(drawLuckReview({ copies: 3, drawnFiller: 8 }), { seventeenLands: drawLuckRows });
  const drawQuality = analyzed.postGame.drawQuality;

  assert.equal(drawQuality.topDrawnCount, 2);
  assert.equal(drawQuality.expectedTopDrawn, 2);
  assert.equal(drawQuality.tier, 'average');
  assert.match(drawQuality.summary, /near 2\.0 of 4 for the 16 cards you saw/);
});

test('the same two top draws stay strong when every top card is a singleton seen early', () => {
  const analyzed = analyzePostGameReview(drawLuckReview({ copies: 1, drawnFiller: 0 }), { seventeenLands: drawLuckRows });
  const drawQuality = analyzed.postGame.drawQuality;

  assert.equal(drawQuality.topDrawnCount, 2);
  assert.equal(drawQuality.tier, 'strong');
  assert.ok(drawQuality.expectedTopDrawn < 1.25);
});

test('captures without drawn quantities keep the absolute draw tiers', () => {
  const analyzed = analyzePostGameReview(drawLuckReview({ copies: 3, drawnFiller: 8, captureVersion: 1 }), { seventeenLands: drawLuckRows });
  const drawQuality = analyzed.postGame.drawQuality;

  assert.equal(drawQuality.expectedTopDrawn, null);
  assert.equal(drawQuality.tier, 'strong');
});

test('IIH review hides near-neutral draws and keeps reliable material liabilities', () => {
  const review = {
    captureVersion: 2,
    deck: {
      total: 40,
      lands: [],
      cards: ['Top One', 'Top Two', 'Top Three', 'Top Four', 'Liability', 'Neutral'].map((name) => ({ name, typeLine: 'Creature' }))
    },
    drawnCards: [
      { name: 'Top One', typeLine: 'Creature', quantity: 1 },
      { name: 'Liability', typeLine: 'Creature', quantity: 1 },
      { name: 'Neutral', typeLine: 'Creature', quantity: 1 }
    ],
    cardsPlayed: [],
    stranded: [],
    playerMana: { you: { timeline: [] }, opponent: { timeline: [] } }
  };
  const values = { 'Top One': 5, 'Top Two': 4, 'Top Three': 3, 'Top Four': 2, Liability: -3.1, Neutral: -0.8 };
  const analyzed = analyzePostGameReview(review, { seventeenLands: Object.entries(values).map(([name, improvementInHand]) => ({ name, improvementInHand, gamesInHand: 10000 })) });

  assert.deepEqual(analyzed.postGame.drawQuality.cards.map((card) => [card.name, card.category]), [
    ['Top One', 'TOP-4 · DRAWN'],
    ['Top Two', 'TOP-4 · NOT DRAWN'],
    ['Top Three', 'TOP-4 · NOT DRAWN'],
    ['Top Four', 'TOP-4 · NOT DRAWN'],
    ['Liability', 'NOTABLE LIABILITY']
  ]);
});

test('does not invent an LVP for a played card with no attributable damage', () => {
  const analyzed = analyzePostGameReview({
    deck: { total: 40, lands: [], cards: [{ name: 'Quiet Support Card', typeLine: 'Creature' }] },
    drawnCards: [{ name: 'Quiet Support Card', typeLine: 'Creature', quantity: 1 }],
    cardsPlayed: [{ name: 'Quiet Support Card', damage: 0, playerDamage: 0, turnsInPlay: 1 }],
    stranded: [],
    playerMana: { you: { timeline: [] }, opponent: { timeline: [] } }
  });

  assert.deepEqual(analyzed.postGame.contributions.lvp, []);
  assert.match(analyzed.postGame.contributions.lvpEmpty, /will not call a card bad/i);
});

test('turns result, draw quality, mana variance, and underperformance into a concise verdict', () => {
  const ratedCards = ['Top One', 'Top Two', 'Top Three', 'Top Four'];
  const seventeenLands = ratedCards.map((name, index) => ({
    name,
    improvementInHand: 5 - index,
    gamesInHand: 12000
  }));
  const stableMana = {
    you: { timeline: [
      { playerTurn: 1, lands: 1 },
      { playerTurn: 2, lands: 2 },
      { playerTurn: 3, lands: 3 },
      { playerTurn: 4, lands: 4 }
    ] },
    opponent: { timeline: [
      { playerTurn: 1, lands: 1, visibleNonlands: 0 },
      { playerTurn: 2, lands: 2, visibleNonlands: 1 },
      { playerTurn: 3, lands: 3, visibleNonlands: 2 },
      { playerTurn: 4, lands: 4, visibleNonlands: 3 }
    ] }
  };
  const base = {
    status: 'complete',
    captureVersion: 2,
    deck: {
      total: 40,
      lands: [{ name: 'Mountain', typeLine: 'Basic Land — Mountain', quantity: 17 }],
      cards: ratedCards.map((name) => ({ name, typeLine: 'Creature', quantity: 1 }))
    },
    cardsPlayed: [],
    stranded: [],
    playerMana: stableMana,
    suggestion: { kind: 'hold', title: 'Hold the current build' }
  };

  const averageWin = analyzePostGameReview({
    ...base,
    won: true,
    drawnCards: [{ name: 'Top One', typeLine: 'Creature', quantity: 1 }]
  }, { seventeenLands });
  assert.equal(averageWin.postGame.verdict.label, 'RUN IT BACK');
  assert.match(averageWin.postGame.verdict.title, /average draw/i);

  const ceilingWin = analyzePostGameReview({
    ...base,
    won: true,
    drawnCards: ratedCards.map((name) => ({ name, typeLine: 'Creature', quantity: 1 }))
  }, { seventeenLands });
  assert.equal(ceilingWin.postGame.verdict.label, 'TEMPER EXPECTATIONS');
  assert.match(ceilingWin.postGame.verdict.title, /near-ceiling/i);

  const floodedLoss = analyzePostGameReview({
    ...base,
    won: false,
    drawnCards: [
      { name: 'Mountain', typeLine: 'Basic Land — Mountain', quantity: 8 },
      { name: 'Top One', typeLine: 'Creature', quantity: 1 },
      { name: 'Top Two', typeLine: 'Creature', quantity: 1 }
    ]
  }, { seventeenLands });
  assert.equal(floodedLoss.postGame.verdict.label, 'RUN IT BACK');
  assert.match(floodedLoss.postGame.verdict.title, /mana was flooded/i);

  const goodDrawLoss = analyzePostGameReview({
    ...base,
    won: false,
    drawnCards: ratedCards.slice(0, 3).map((name) => ({ name, typeLine: 'Creature', quantity: 1 })),
    stranded: [{ name: 'Top One', turns: 3, kind: 'curve' }],
    suggestion: { kind: 'card-swap', title: 'Test Reliable Two-Drop over Top One' }
  }, { seventeenLands });
  assert.equal(goodDrawLoss.postGame.verdict.label, 'TEST A CHANGE');
  assert.match(goodDrawLoss.postGame.verdict.summary, /Top One/);
  assert.match(goodDrawLoss.postGame.verdict.action, /Reliable Two-Drop/);
});

test('combines matching games into a deck-version verdict and resets after a deck change', () => {
  const seventeenLands = ['Top One', 'Top Two', 'Top Three', 'Top Four'].map((name, index) => ({
    name,
    improvementInHand: 5 - index,
    gamesInHand: 15000
  }));
  const mana = {
    you: { timeline: [
      { playerTurn: 1, lands: 1 },
      { playerTurn: 2, lands: 2 },
      { playerTurn: 3, lands: 3 },
      { playerTurn: 4, lands: 4 }
    ] },
    opponent: { timeline: [
      { playerTurn: 1, lands: 1, visibleNonlands: 0 },
      { playerTurn: 2, lands: 2, visibleNonlands: 1 },
      { playerTurn: 3, lands: 3, visibleNonlands: 2 },
      { playerTurn: 4, lands: 4, visibleNonlands: 3 }
    ] }
  };
  const deck = {
    name: 'Boros Dwarves',
    total: 40,
    cards: ['Top One', 'Top Two', 'Top Three', 'Top Four'].map((name, index) => ({ name, grpId: 100 + index, typeLine: 'Creature', quantity: 1 })),
    lands: [{ name: 'Mountain', grpId: 200, typeLine: 'Basic Land — Mountain', quantity: 17 }]
  };
  const first = {
    id: 'series-one:1',
    draftId: 'draft-series',
    completedAt: '2026-08-24T10:00:00.000Z',
    status: 'complete',
    won: true,
    deck,
    drawnCards: [{ name: 'Top One', typeLine: 'Creature', quantity: 1 }],
    cardsPlayed: [],
    stranded: [],
    playerMana: mana,
    suggestion: { kind: 'hold', title: 'Hold the current build' }
  };
  const second = {
    ...first,
    id: 'series-two:1',
    completedAt: '2026-08-24T10:20:00.000Z',
    drawnCards: [
      { name: 'Top One', typeLine: 'Creature', quantity: 1 },
      { name: 'Top Two', typeLine: 'Creature', quantity: 1 }
    ]
  };
  const combined = analyzePostGameReview(second, { seventeenLands, relatedReviews: [first, second] });
  assert.equal(combined.postGame.series.games, 2);
  assert.equal(combined.postGame.series.record, '2–0');
  assert.equal(combined.postGame.verdict.scope, 'series');
  assert.equal(combined.postGame.verdict.label, 'KEEP RUNNING IT');

  const changedDeckGame = {
    ...second,
    id: 'series-three:1',
    deck: {
      ...deck,
      cards: [...deck.cards, { name: 'New Two-Drop', grpId: 999, typeLine: 'Creature', quantity: 1 }]
    }
  };
  const reset = analyzePostGameReview(changedDeckGame, { seventeenLands, relatedReviews: [first, second, changedDeckGame] });
  assert.equal(reset.postGame.series.games, 1);
  assert.equal(reset.postGame.verdict.scope, 'game');
});

test('promotes a repeated stable-game LVP into a multi-game change test', () => {
  const seventeenLands = [
    { name: 'Top One', improvementInHand: 5, gamesInHand: 12000 },
    { name: 'Top Two', improvementInHand: 4, gamesInHand: 12000 },
    { name: 'Top Three', improvementInHand: 3, gamesInHand: 12000 },
    { name: 'Top Four', improvementInHand: 2, gamesInHand: 12000 }
  ];
  const deck = {
    name: 'Boros Dwarves',
    total: 40,
    cards: seventeenLands.map((row, index) => ({ name: row.name, grpId: 300 + index, typeLine: 'Creature', quantity: 1 })),
    lands: [{ name: 'Mountain', grpId: 400, typeLine: 'Basic Land — Mountain', quantity: 17 }]
  };
  const stableMana = {
    you: { timeline: [{ playerTurn: 1, lands: 1 }, { playerTurn: 2, lands: 2 }, { playerTurn: 3, lands: 3 }, { playerTurn: 4, lands: 4 }] },
    opponent: { timeline: [{ playerTurn: 1, lands: 1 }, { playerTurn: 2, lands: 2 }, { playerTurn: 3, lands: 3 }, { playerTurn: 4, lands: 4 }] }
  };
  const games = [1, 2].map((gameNumber) => ({
    id: `repeat-lvp:${gameNumber}`,
    draftId: 'repeat-lvp-draft',
    completedAt: `2026-08-24T11:${gameNumber}0:00.000Z`,
    status: 'complete',
    won: gameNumber === 1,
    deck,
    drawnCards: [{ name: 'Top One', typeLine: 'Creature', quantity: 1 }],
    cardsPlayed: [],
    stranded: [{ name: 'Top One', turns: 3, kind: 'curve' }],
    playerMana: stableMana,
    suggestion: { kind: 'card-swap', title: 'Test Reliable Two-Drop over Top One' }
  }));

  const analyzed = analyzePostGameReview(games[1], { seventeenLands, relatedReviews: games });
  assert.equal(analyzed.postGame.series.repeatedLvp.name, 'Top One');
  assert.equal(analyzed.postGame.series.repeatedLvp.count, 2);
  assert.equal(analyzed.postGame.verdict.label, 'TEST A CHANGE');
  assert.match(analyzed.postGame.verdict.action, /Reliable Two-Drop/);
});

test('celebrates a wire-to-wire board-and-life blowout without using final life alone', () => {
  const gameTrajectory = Array.from({ length: 10 }, (_, index) => {
    const gameTurn = index + 1;
    return {
      gameTurn,
      you: {
        life: 20,
        hand: Math.max(2, 7 - Math.ceil(gameTurn / 2)),
        nonlands: Math.max(0, Math.floor(gameTurn / 2) - 1),
        creatures: Math.max(0, Math.floor(gameTurn / 3)),
        power: Math.max(0, Math.floor(gameTurn / 3) * 3)
      },
      opponent: {
        life: Math.max(4, 20 - Math.max(0, gameTurn - 2) * 2),
        hand: Math.max(3, 7 - Math.floor(gameTurn / 3)),
        nonlands: gameTurn >= 7 ? 1 : 0,
        creatures: gameTurn >= 7 ? 1 : 0,
        power: gameTurn >= 7 ? 2 : 0
      }
    };
  });
  const review = {
    id: 'blowout:1',
    draftId: 'blowout-draft',
    status: 'complete',
    won: true,
    result: { reason: 'Concede' },
    deck: { total: 40, cards: [], lands: [] },
    drawnCards: [],
    cardsPlayed: [],
    stranded: [],
    playerMana: { you: { timeline: [] }, opponent: { timeline: [] } },
    suggestion: { kind: 'hold', title: 'Hold the current build' },
    gameTrajectory
  };

  const dominance = dominanceAnalysis(review);
  assert.equal(dominance.tier, 'blowout');
  assert.equal(dominance.neverBehind, true);
  assert.ok(dominance.controlRate >= 75);

  const analyzed = analyzePostGameReview(review);
  assert.equal(analyzed.postGame.verdict.label, 'ABSOLUTE DESTRUCTION');
  assert.equal(analyzed.postGame.verdict.tone, 'celebration');
  assert.match(analyzed.postGame.verdict.summary, /nonland permanents/i);

  const lifeOnly = dominanceAnalysis({
    ...review,
    gameTrajectory: gameTrajectory.map((snapshot, index) => ({
      ...snapshot,
      you: { ...snapshot.you, life: index < 8 ? 5 : 20, nonlands: 0, creatures: 0, power: 0 },
      opponent: { ...snapshot.opponent, nonlands: 3, creatures: 2, power: 7 }
    }))
  });
  assert.notEqual(lifeOnly.tier, 'blowout');
});

test('labels a genuinely back-and-forth win as close and recognizes a recorded triple block', () => {
  const scores = [0, -2.5, 2.3, -2.1, 4.6, 3, 8.4, 2.8, 5.3, -2.7, 1, -3.4, 2.6, 2.4, 16, 10];
  const gameTrajectory = scores.map((score, index) => ({
    gameTurn: index + 1,
    you: { life: 13, hand: 2, nonlands: 3, creatures: 2, power: 5 + score },
    opponent: { life: 13, hand: 2, nonlands: 3, creatures: 2, power: 5 }
  }));
  const review = {
    status: 'complete',
    won: true,
    result: { winnerSeatId: 2, won: true, reason: 'Concede' },
    gameTrajectory,
    damageEvents: [1, 2, 3].map((id) => ({
      kind: 'damage',
      turn: 9,
      affectedIds: [900],
      sourceCard: { stableId: id, name: `Blocker ${id}`, ownerSeatId: 2, blockState: 'BlockState_Blocking' }
    }))
  };

  const shape = gameShapeAnalysis(review);
  assert.equal(shape.tier, 'close');
  assert.equal(shape.label, 'CLOSE');
  assert.equal(shape.multiBlock.count, 3);
  assert.match(shape.detail, /3-creature block/i);
});

test('does not call a mostly controlled win close after a single brief setback', () => {
  const gameTrajectory = [0, -3, 1, 1, 8, 1, 3, -3, 4, 3, 14, 9, 14, 6, 9].map((score, index) => ({
    gameTurn: index + 1,
    you: { life: 16, hand: 3, nonlands: 3, creatures: 2, power: 5 + score },
    opponent: { life: Math.max(-1, 20 - index), hand: 3, nonlands: 3, creatures: 2, power: 5 }
  }));
  const shape = gameShapeAnalysis({
    status: 'complete',
    won: true,
    result: { winnerSeatId: 1, won: true },
    gameTrajectory,
    damageEvents: []
  });
  assert.notEqual(shape.tier, 'close');
});

test('surfaces only a fully confirmed nonlethal-attack-to-menace-lethal turning point', () => {
  const tacticalCatalog = {
    5001: { name: 'Human Soldier', typeLine: 'Creature — Human Soldier', rulesText: '' },
    5002: { name: "Eagle's Rescue", typeLine: 'Enchantment — Aura', rulesText: 'Enchanted creature gets +2/+2 and has flying.' },
    5003: { name: 'Dragon', typeLine: 'Creature — Dragon', rulesText: 'Flying' },
    5004: { name: 'Goblin Plate Mail', typeLine: 'Artifact — Equipment', rulesText: 'Equipped creature gets +1/+0 and has menace.' },
    5005: { name: 'Dreaded Bat-Cloud', typeLine: 'Creature — Bat', rulesText: 'Flying\nDeathtouch' },
    5006: { name: 'Patient Instructor', typeLine: 'Creature — Human Citizen', rulesText: 'Vigilance' },
    5007: { name: 'Thorin Oakenshield', typeLine: 'Creature — Dwarf Noble', rulesText: '' },
    5008: { name: 'Misty Mountains Raider', typeLine: 'Creature — Goblin Soldier', rulesText: '' },
    5009: { name: 'Army', typeLine: 'Creature — Goblin Army', rulesText: '' },
    5010: { name: 'Great Goblin', typeLine: 'Creature — Goblin Soldier', rulesText: '' }
  };
  const parser = new ArenaLogParser({ catalog: tacticalCatalog });
  const tracker = new GameReviewTracker();
  const context = {
    draftId: 'sanitized-draft',
    deck: { name: 'Boros Dwarves', total: 40, cards: [], lands: [], cuts: [], mana: { sources: {}, targets: {} } }
  };
  tracker.arm(context);
  parser.on('state', (next) => {
    if (next.matchId === 'sanitized-tactical-match') tracker.consume(next, context);
  });
  parser.feed(fs.readFileSync(path.join(projectRoot, 'fixtures', 'tactical-turning-point.log'), 'utf8'));

  const review = tracker.snapshot().latest;
  const turningPoint = turningPointAnalysis(review);
  assert.equal(review.captureVersion, 19);
  assert.equal(turningPoint.detected, true);
  assert.equal(turningPoint.label, 'TACTICAL EXPOSURE');
  assert.match(turningPoint.title, /Turn 20/);
  assert.match(turningPoint.summary, /Goblin Plate Mail gave Dreaded Bat-Cloud menace/);
  assert.deepEqual(turningPoint.evidence, {
    choiceTurn: 20,
    lethalTurn: 21,
    yourLife: 4,
    opponentLifeBefore: 6,
    opponentLifeAfter: 2,
    aerialBlockersBefore: 2,
    aerialBlockersAfterAttack: 1,
    lethalDamage: 5,
    attackerNames: ['Human Soldier'],
    lethalSource: 'Dreaded Bat-Cloud',
    menaceSource: 'Goblin Plate Mail'
  });

  const analyzed = analyzePostGameReview(review);
  assert.equal(analyzed.postGame.turningPoint.detected, true);
  assert.equal(analyzed.postGame.gameVerdict.label, 'RUN IT BACK');
  assert.match(analyzed.postGame.gameVerdict.title, /tactical turning point/i);
});

test('keeps the turning-point section silent when any decisive threshold is missing', () => {
  const base = {
    status: 'complete',
    won: false,
    combatChoices: [{
      id: 'choice',
      turn: 8,
      localSeatId: 1,
      board: {
        you: { life: 4, creatures: [
          { instanceId: 10, name: 'Attacking Flyer', typeLine: 'Creature', rulesText: 'Flying', tapped: false },
          { instanceId: 11, name: 'Held Flyer', typeLine: 'Creature', rulesText: 'Flying', tapped: false }
        ] },
        opponent: { life: 6, creatures: [] }
      },
      attackers: [{ instanceId: 10, name: 'Attacking Flyer', typeLine: 'Creature', rulesText: 'Flying' }]
    }],
    damageEvents: [{
      id: 'damage',
      kind: 'damage',
      turn: 9,
      amount: 5,
      affectedIds: [1],
      sourceCard: { name: 'Menace Flyer', ownerSeatId: 2, typeLine: 'Creature', rulesText: 'Flying\nMenace' }
    }],
    gameTrajectory: [{
      gameTurn: 8,
      you: { life: 4, power: 12, creatures: 4 },
      opponent: { life: 2, power: 5, creatures: 2 }
    }]
  };

  assert.equal(turningPointAnalysis({
    ...base,
    gameTrajectory: [{ ...base.gameTrajectory[0], opponent: { ...base.gameTrajectory[0].opponent, life: 0 } }]
  }).detected, false, 'a lethal attack should not be second-guessed');
  assert.equal(turningPointAnalysis({
    ...base,
    damageEvents: [{ ...base.damageEvents[0], sourceCard: { ...base.damageEvents[0].sourceCard, rulesText: 'Flying' } }]
  }).detected, false, 'ordinary flying lethal is not enough without the verified menace constraint');
  assert.equal(turningPointAnalysis({
    ...base,
    gameTrajectory: [{ ...base.gameTrajectory[0], you: { ...base.gameTrajectory[0].you, power: 5, creatures: 2 } }]
  }).detected, false, 'Pick 42 should stay silent unless the player was clearly ahead on board');
});

test('diffs the registered deck against the modeled build', () => {
  const deck = {
    source: 'Arena course deck',
    cards: [
      { name: 'Dwarven Mauler', quantity: 2 },
      { name: 'Warg Tactics', quantity: 1 },
      { name: 'Pinecone Strike', quantity: 2 }
    ],
    lands: [
      { name: 'Mountain', quantity: 10 },
      { name: 'Plains', quantity: 7 }
    ],
    modeledBuild: {
      name: 'Boros Dwarves',
      score: 55.6,
      cards: { 'Dwarven Mauler': 2, 'Stone by Sunlight': 1, 'Pinecone Strike': 2, Mountain: 9, Plains: 8 }
    }
  };
  const deviation = buildDeviationAnalysis(deck);
  assert.equal(deviation.comparable, true);
  assert.equal(deviation.differs, true);
  assert.deepEqual(deviation.added, [{ name: 'Warg Tactics', quantity: 1 }]);
  assert.deepEqual(deviation.cut, [{ name: 'Stone by Sunlight', quantity: 1 }]);
  assert.deepEqual(deviation.basics.sort((a, b) => a.name.localeCompare(b.name)), [
    { name: 'Mountain', delta: 1 },
    { name: 'Plains', delta: -1 }
  ]);

  const exactDeck = { ...deck, cards: [{ name: 'Dwarven Mauler', quantity: 2 }, { name: 'Stone by Sunlight', quantity: 1 }, { name: 'Pinecone Strike', quantity: 2 }], lands: [{ name: 'Mountain', quantity: 9 }, { name: 'Plains', quantity: 8 }] };
  assert.equal(buildDeviationAnalysis(exactDeck).differs, false);

  assert.equal(buildDeviationAnalysis({ ...deck, modeledBuild: null }), null);
  assert.equal(buildDeviationAnalysis({ ...deck, source: 'Selected Pick 42 recipe' }).comparable, false);
});

test('a loss with a deviated build offers a reversible swap toward the model', () => {
  const review = {
    status: 'complete',
    won: false,
    draftId: 'deviation-draft',
    turns: 9,
    deck: {
      source: 'Arena course deck',
      total: 40,
      fingerprint: 'dev-1',
      cards: [{ name: 'Warg Tactics', quantity: 2 }],
      lands: [{ name: 'Mountain', quantity: 17 }],
      modeledBuild: { name: 'Boros Dwarves', score: 55.6, cards: { 'Stone by Sunlight': 2, Mountain: 17 } }
    },
    drawnCards: [{ name: 'Warg Tactics', typeLine: 'Instant', quantity: 2 }],
    cardsPlayed: [],
    stranded: [{ name: 'Warg Tactics', turns: 3, kind: 'curve' }],
    playerMana: { you: { timeline: [{ playerTurn: 1, lands: 1 }, { playerTurn: 2, lands: 2 }, { playerTurn: 3, lands: 3 }] }, opponent: { timeline: [] } }
  };
  const analyzed = analyzePostGameReview(review, {});
  const verdict = analyzed.postGame.verdict;
  assert.equal(analyzed.postGame.buildDeviation.differs, true);
  assert.ok(verdict.deviation);
  assert.match(verdict.deviation.phrase, /\+2× Warg Tactics/);
  assert.match(verdict.action, /Stone by Sunlight/);
  assert.match(verdict.action, /Boros Dwarves/);
});

test('groups reviews per draft with format-aware trophy and elimination states', () => {
  const game = (draftId, index, won, extra = {}) => ({
    id: `${draftId}:${index}`,
    draftId,
    won,
    turns: 10,
    completedAt: `2026-08-2${draftId === 'p2' ? 5 : 4}T0${index}:00:00Z`,
    deck: { name: draftId === 'p2' ? 'Golgari' : 'Boros Dwarves' },
    ...extra
  });

  const quickGames = [true, true, false, true, true, true, false, false].map((won, index) => game('qd', index + 1, won, { format: 'Quick Draft' }));
  const pickTwoGames = [false, true, true, true, true].map((won, index) => game('p2', index + 1, won));
  const groups = reviewEventGroups([...quickGames, ...pickTwoGames], { currentDraftId: 'p2', currentFormat: 'Pick Two Draft' });

  assert.equal(groups.length, 2);
  const [pickTwo, quick] = groups;
  assert.equal(pickTwo.draftId, 'p2');
  assert.equal(pickTwo.record, '4-1');
  assert.equal(pickTwo.trophy, true);
  assert.equal(pickTwo.status, 'trophy');
  assert.deepEqual(pickTwo.games.map((entry) => entry.draftGameNumber), [1, 2, 3, 4, 5]);

  assert.equal(quick.record, '5-3');
  assert.equal(quick.trophy, false);
  assert.equal(quick.eliminated, true);
  assert.equal(quick.status, 'eliminated');
});

test('an event carries the set it was played in, from its games or its manual record', () => {
  const groups = reviewEventGroups(
    [{ id: 'x:1', draftId: 'x', won: true, completedAt: '2026-09-04T00:00:00Z', setCode: 'SOS', format: 'Quick Draft', deck: { name: 'Golgari' } }],
    { manualRecords: { phone: { wins: 1, losses: 0, format: 'Quick Draft', deckName: 'Rakdos', setCode: 'HOB' } } }
  );
  assert.equal(groups.find((group) => group.draftId === 'x').setCode, 'SOS');
  assert.equal(groups.find((group) => group.draftId === 'phone').setCode, 'HOB');
});

test('a manual record counts toward the event math but carries no games', () => {
  const game = (index, won) => ({ id: `pm:${index}`, draftId: 'pm', won, completedAt: `2026-08-27T0${index}:00:00Z`, deck: { name: 'Rakdos' }, postGame: {} });
  const context = { currentDraftId: 'pm', currentFormat: 'Pick Two Draft', manualRecords: { pm: { wins: 2, losses: 0, format: 'Pick Two Draft' } } };

  const live = reviewEventGroups([game(1, true)], context)[0];
  assert.equal(live.record, '3-0');
  assert.equal(live.manualRecord, '2-0');
  assert.equal(live.status, 'live');
  assert.equal(live.games.length, 1);

  const trophy = reviewEventGroups([game(1, true), game(2, true)], context)[0];
  assert.equal(trophy.record, '4-0');
  assert.equal(trophy.trophy, true);

  const wrapUp = eventWrapUpVerdict(trophy);
  assert.equal(wrapUp.label, 'TROPHY');
  assert.equal(wrapUp.evidence, '4 GAMES · 4-0 · TROPHY');
  assert.match(wrapUp.summary, /2 games were recorded manually and carried no game evidence/);
});

test('a draft played entirely elsewhere still gets an event entry', () => {
  const groups = reviewEventGroups([], {
    currentDraftId: 'phone-only',
    currentFormat: 'Pick Two Draft',
    manualRecords: { 'phone-only': { wins: 1, losses: 2, format: 'Pick Two Draft', deckName: 'Boros Dwarves' } }
  });

  assert.equal(groups.length, 1);
  assert.equal(groups[0].record, '1-2');
  assert.equal(groups[0].name, 'Boros Dwarves');
  assert.equal(groups[0].eliminated, true);
  assert.equal(groups[0].games.length, 0);
});

test('the current draft gets an event entry before its first logged game', () => {
  const groups = reviewEventGroups([], { currentDraftId: 'fresh', currentFormat: 'Pick Two Draft' });

  assert.equal(groups.length, 1);
  assert.equal(groups[0].record, '0-0');
  assert.equal(groups[0].status, 'live');
  assert.equal(groups[0].isCurrent, true);
  assert.equal(groups[0].games.length, 0);
});

test('manual records clamp to the format caps and reject junk', () => {
  assert.deepEqual(clampManualRecord('Pick Two Draft', { wins: 9, losses: 9 }), { wins: 4, losses: 2 });
  assert.deepEqual(clampManualRecord('Premier Draft', { wins: 9, losses: 9 }), { wins: 7, losses: 3 });
  assert.deepEqual(clampManualRecord('Pick Two Draft', { wins: -3, losses: 1.7 }), { wins: 0, losses: 1 });
  assert.deepEqual(clampManualRecord(null, { wins: 2.9, losses: 'x' }), { wins: 2, losses: 0 });
});

test('a pick-two draft ends at two losses and stays live before that', () => {
  const game = (index, won) => ({ id: `p2b:${index}`, draftId: 'p2b', won, completedAt: `2026-08-25T0${index}:00:00Z`, deck: { name: 'Golgari' } });
  const context = { currentDraftId: 'p2b', currentFormat: 'Pick Two Draft' };

  const live = reviewEventGroups([game(1, false), game(2, true)], context)[0];
  assert.equal(live.status, 'live');
  assert.equal(live.record, '1-1');

  const out = reviewEventGroups([game(1, false), game(2, true), game(3, false)], context)[0];
  assert.equal(out.eliminated, true);
  assert.equal(out.status, 'eliminated');
});

test('traditional drafts derive match records and trophy at three match wins', () => {
  const trad = (matchId, gameNumber, won) => ({
    id: `td:${matchId}:${gameNumber}`,
    draftId: 'td',
    matchId,
    won,
    format: 'TradDraft',
    completedAt: `2026-08-24T1${matchId}:0${gameNumber}:00Z`,
    deck: { name: 'Azorius' }
  });
  const games = [
    trad('m1', 1, true), trad('m1', 2, true),
    trad('m2', 1, true), trad('m2', 2, false), trad('m2', 3, true),
    trad('m3', 1, false), trad('m3', 2, true), trad('m3', 3, true)
  ];
  const [group] = reviewEventGroups(games, {});
  assert.equal(group.record, '3-0');
  assert.equal(group.trophy, true);
});

test('an early concession carries no deck evidence but keeps its place in the record', () => {
  const conceded = {
    status: 'complete',
    won: false,
    draftId: 'p2c',
    turns: 8,
    yourTurnsObserved: 4,
    result: { reason: 'Concede' },
    completedAt: '2026-08-25T01:00:00Z',
    deck: { name: 'Golgari', total: 40, fingerprint: 'p2c-1' },
    drawnCards: [],
    cardsPlayed: [],
    stranded: [{ name: 'Wandering Ent', turns: 2, kind: 'curve' }],
    playerMana: { you: { timeline: [{ playerTurn: 1, lands: 1 }] }, opponent: { timeline: [] } }
  };
  assert.equal(isEarlyConcession(conceded), true);
  assert.equal(isEarlyConcession({ ...conceded, won: true }), false);
  assert.equal(isEarlyConcession({ ...conceded, yourTurnsObserved: 9 }), false);
  assert.equal(isEarlyConcession({ ...conceded, result: { reason: 'Defeated' } }), false);

  const analyzed = analyzePostGameReview(conceded, {});
  assert.equal(analyzed.postGame.verdict.label, 'LIMITED EVIDENCE');
  assert.match(analyzed.postGame.verdict.summary, /still counts toward the event record/);

  const [group] = reviewEventGroups([conceded], { currentDraftId: 'p2c', currentFormat: 'Pick Two Draft' });
  assert.equal(group.record, '0-1');
  assert.equal(group.games[0].earlyConcession, true);
});

test('a decided event replaces the final verdict with a draft wrap-up', () => {
  const game = (index, won, extra = {}) => ({
    id: `wrap:${index}`,
    draftId: 'wrap',
    won,
    status: 'complete',
    completedAt: `2026-08-25T0${index}:00:00Z`,
    deck: { name: 'Golgari' },
    postGame: {
      variance: { you: { level: 'LOW', kind: 'stable' } },
      contributions: { mvp: [], lvp: [] },
      ...extra.postGame
    },
    ...extra
  });

  const eliminated = reviewEventGroups([
    game(1, false, { result: { reason: 'Concede' }, yourTurnsObserved: 3 }),
    game(2, true),
    game(3, true),
    game(4, false, { postGame: { variance: { you: { level: 'LOW', kind: 'stable' } }, contributions: { mvp: [], lvp: [{ name: 'Wandering Ent' }] } } })
  ], { currentDraftId: 'wrap', currentFormat: 'Pick Two Draft' });
  const group = eliminated[0];
  assert.equal(group.eliminated, true);
  const wrap = eventWrapUpVerdict(group);
  assert.equal(wrap.scope, 'event');
  assert.equal(wrap.label, 'DRAFT COMPLETE');
  assert.equal(wrap.title, 'Golgari · 2-2');
  assert.deepEqual(wrap.recap.map(row => row.result), ['Loss', 'Win', 'Win', 'Loss']);
  assert.match(wrap.recap[0].note, /Early concession/);
  assert.doesNotMatch(wrap.action, /another game|Wandering Ent|run it back/i);

  const trophyGroup = reviewEventGroups(
    [game(1, true), game(2, true), game(3, false), game(4, true), game(5, true)],
    { currentDraftId: 'wrap', currentFormat: 'Pick Two Draft' }
  )[0];
  assert.equal(trophyGroup.trophy, true);
  const trophyWrap = eventWrapUpVerdict(trophyGroup);
  assert.equal(trophyWrap.label, 'TROPHY');
  assert.equal(trophyWrap.tone, 'celebration');

  assert.equal(eventWrapUpVerdict(reviewEventGroups([game(1, true)], { currentDraftId: 'wrap', currentFormat: 'Pick Two Draft' })[0]), null);
});

test('a cast that never snapshots on the stack is excluded from LVP', () => {
  const dragon = card(31, 'Countered Dragon', '{5}{R}{R}', 'Creature — Dragon');
  const tracker = new GameReviewTracker();
  tracker.arm({
    draftId: 'PickTwoDraft_HOB_test',
    setCode: 'HOB',
    format: 'Pick Two Draft',
    deck: {
      source: 'Arena course deck',
      name: 'Rakdos',
      cards: [{ ...dragon, quantity: 1 }],
      lands: [{ name: 'Mountain', typeLine: 'Basic Land — Mountain', quantity: 17 }],
      cuts: [],
      total: 40,
      mana: { sources: { R: 17 }, targets: { R: 17 } }
    }
  });

  tracker.consume(state({ turn: 1, hand: [dragon], lands: [swampOne] }));
  tracker.consume(state({ turn: 3, hand: [dragon], lands: [swampOne, swampTwo] }));
  // The cast and its counter resolve within one log batch: the only trace is
  // the parser's cast event, never a stack snapshot.
  tracker.consume({
    ...state({ turn: 5, hand: [], lands: [swampOne, swampTwo], complete: true, won: true }),
    events: [{ id: 'cast-1', kind: 'cast', turn: 5, sourceCard: { ...dragon, objectType: 'GameObjectType_Card' } }]
  });

  const review = tracker.snapshot().latest;
  assert.equal(review.status, 'complete');
  assert.deepEqual(review.stranded, [], 'waiting before turn seven is normal for a seven-drop');
  assert.ok(review.observations.some((fact) => /cast but never reached the battlefield/.test(fact)));

  const analyzed = analyzePostGameReview(review, { seventeenLands: [] });
  const contributions = analyzed.postGame.contributions;
  assert.deepEqual(contributions.lvp, [], 'a cast card is never a NEVER DEPLOYED LVP, countered or not');
});

test('a face-cast card is played, not LVP, and the observation names the face', () => {
  const dragon = card(41, 'Great Dragon', '{5}{R}{R}', 'Legendary Creature — Dragon');
  const tracker = new GameReviewTracker();
  tracker.arm({ deck: { name: 'Rakdos', cards: [{ ...dragon, quantity: 1 }], lands: [], cuts: [], total: 40, mana: { sources: {}, targets: {} } } });
  tracker.consume(state({ turn: 1, hand: [dragon], lands: [swampOne] }));
  tracker.consume(state({ turn: 3, hand: [dragon], lands: [swampOne, swampTwo] }));
  tracker.consume({
    ...state({ turn: 5, hand: [], lands: [swampOne, swampTwo], complete: true, won: true }),
    events: [{
      id: 'cast-face-1',
      kind: 'cast',
      turn: 5,
      sourceCard: { ...dragon, objectType: 'GameObjectType_Card' },
      faceCard: { name: 'Dragon Breath', typeLine: 'Sorcery' }
    }]
  });

  const review = tracker.snapshot().latest;
  assert.ok(review.observations.some((fact) => fact === 'Great Dragon was cast as Dragon Breath.'));
  assert.ok(!review.observations.some((fact) => /never reached the battlefield/.test(fact)), 'a face cast did what it was played to do');

  const analyzed = analyzePostGameReview(review, { seventeenLands: [] });
  assert.deepEqual(analyzed.postGame.contributions.lvp, []);
});

test('resolved instants are never described as failing to reach the battlefield', () => {
  const trick = card(51, 'Simple Shock', '{R}', 'Instant');
  const tracker = new GameReviewTracker();
  tracker.arm({ deck: { name: 'Rakdos', cards: [{ ...trick, quantity: 1 }], lands: [], cuts: [], total: 40, mana: { sources: {}, targets: {} } } });
  tracker.consume({
    ...state({ turn: 2, hand: [], lands: [swampOne], complete: true, won: true }),
    events: [{ id: 'cast-trick-1', kind: 'cast', turn: 2, sourceCard: { ...trick, objectType: 'GameObjectType_Card' } }]
  });

  const review = tracker.snapshot().latest;
  assert.ok(!review.observations.some((fact) => /never reached the battlefield/.test(fact)));
});

test('Sealed records use format caps and Traditional Sealed counts completed matches', () => {
  assert.deepEqual(clampManualRecord('Sealed', { wins: 10, losses: 10 }), { wins: 7, losses: 3 });
  assert.deepEqual(clampManualRecord('Traditional Sealed', { wins: 10, losses: 10 }), { wins: 4, losses: 2 });
  const games = [true, false, true].map((won, index) => ({ id: `sealed-game-${index}`, draftId: 'sealed', matchId: 'match-one', format: 'Traditional Sealed', won }));
  assert.equal(reviewEventGroups(games.slice(0, 1))[0].record, '0-0');
  assert.equal(reviewEventGroups(games)[0].record, '1-0');
  const [group] = reviewEventGroups(games, { manualRecords: { sealed: { wins: 3, losses: 1 } } });
  assert.equal(group.record, '4-1');
  assert.equal(group.trophy, true);
});

test('Izzet finish preserves independent token hits, Adventures, draw links and the actual lethal split', () => {
  const catalog = {
    101: { name: 'Two-Headed Hunter', typeLine: 'Creature' },
    102: { name: 'Song of Totentanz', typeLine: 'Sorcery' },
    103: { name: 'Into the Fae Court', typeLine: 'Sorcery' },
    104: { name: 'Twice the Rage', typeLine: 'Instant — Adventure', rulesText: 'Target creature gains double strike until end of turn.' },
    105: { name: 'Twining Twins', typeLine: 'Creature' },
    106: { name: 'Rat', typeLine: 'Creature' },
    107: { name: 'Faerie', typeLine: 'Creature' },
    110: { name: 'Island', typeLine: 'Basic Land' }
  };
  const parser = new ArenaLogParser({ catalog });
  const tracker = new GameReviewTracker();
  tracker.arm({ deck: { total: 40, cards: [101, 102, 103, 105].map(id => catalog[id]), lands: [] } });
  parser.on('state', snapshot => tracker.consume(snapshot));
  for (const message of require('../fixtures/review-finish.json')) parser.feed(JSON.stringify(message));
  const review = tracker.snapshot().latest;
  assert.equal(review.mulligans, 0);
  assert.equal(review.cardsPlayed.find(c => c.name === 'Two-Headed Hunter').quantity, 1);
  assert.equal(review.cardsPlayed.find(c => c.name === 'Two-Headed Hunter').castFaceName, 'Twice the Rage');
  const song = review.cardsPlayed.find(c => c.name === 'Song of Totentanz');
  assert.equal(song.playerDamage, 12);
  assert.equal(song.creatureDamage, 1);
  assert.equal(song.tokenPlayerDamage, 12);
  const { verdict, highlights, contributions, turningPoint } = analyzePostGameReview(review).postGame;
  assert.equal(verdict.label, 'COMEBACK WIN');
  assert.equal(turningPoint.damage, 8);
  assert.match(verdict.summary, /Hunter \(6\).*Faerie \(2\)/);
  assert.match(highlights.map(h => h.text).join(), /double strike.*8.*5 Rat tokens.*12.*drew 3 cards/);
  assert.equal(contributions.mvp[0].name, song.name);
  assert.equal(turningPointAnalysis({ ...review, damageEvents: review.damageEvents.slice(0, -1) }).detected, false);
  assert.equal(turningPointAnalysis({ ...review, result: { ...review.result, reason: 'Concede' } }).detected, false);
});

test('only an observed keep confirms mulligans and repeated responses count once', () => {
  const parser = new ArenaLogParser();
  const patch = () => parser.feed(JSON.stringify({ type: 'GREMessageType_GameStateMessage', systemSeatIds: [1],
    gameStateMessage: { players: [{ systemSeatNumber: 1 }, { systemSeatNumber: 2 }] } }));
  const respond = (decision, respId) => parser.feed(JSON.stringify({ type: 'ClientMessageType_MulliganResp', respId, mulliganResp: { decision } }));
  patch();
  assert.equal(parser.snapshot().players[0].mulligans, null);
  respond('MulliganOption_Mulligan', 1);
  respond('MulliganOption_Mulligan', 1);
  respond('MulliganOption_AcceptHand', 2);
  patch();
  assert.deepEqual(parser.snapshot().players.map(p => p.mulligans), [1, null]);
});

test('seeing all four top names in 24 cards with two pairs is above average and not near-ceiling', () => {
  const cards = [2, 1, 2, 1].map((quantity, i) => ({ name: 'Top ' + i, quantity, typeLine: 'Creature' }));
  const seventeenLands = cards.map(c => ({ name: c.name, gamesInHand: 8000, improvementInHand: 4 }));
  const drawnCards = [...cards.map(c => ({ ...c, quantity: 1 })), { name: 'Others', quantity: 20 }];
  const { drawQuality } = analyzePostGameReview({ won: true, captureVersion: 6, deck: { total: 40, cards }, drawnCards }, { seventeenLands }).postGame;
  assert.equal(drawQuality.tier, 'strong');
  assert.ok(Math.abs(drawQuality.allProbability - 0.2417697049) < 1e-8);
  assert.match(drawQuality.summary, /24.2%/);
});

test('creature removal is separate from opponent damage and pre-curve waits are removed on load', () => {
  const tracker = new GameReviewTracker();
  tracker.hydrate([{ id: 'legacy', analysisVersion: 4, deck: { total: 40, cards: [{ name: 'Twins' }, { name: 'Bolt' }] },
    stranded: [{ name: 'Twins', kind: 'curve', manaValue: 4, turnNumbers: [2, 3], turns: 2 }],
    observations: ['Twins was stranded across 2 turns.'],
    cardsPlayed: [{ name: 'Bolt', playerDamage: 0, creatureDamage: 10, damage: 10 }, { name: 'Twins', playerDamage: 8, damage: 8 }] }]);
  const latest = tracker.snapshot().latest;
  assert.deepEqual(latest.stranded, []);
  assert.deepEqual(latest.observations, []);
  const { contributions } = analyzePostGameReview(latest).postGame;
  assert.equal(contributions.mvp[0].name, 'Twins');
  assert.match(contributions.damage[1].detail, /10 to creatures/);
});

function supportReplay(edit = () => {}, { catalog, states } = require('../fixtures/review-support.cjs')) {
  const parser = new ArenaLogParser({ catalog });
  const tracker = new GameReviewTracker();
  tracker.arm({ deck: { total: 40, cards: Object.values(catalog), lands: [] } });
  parser.on('state', snapshot => tracker.consume(snapshot));
  const updates = structuredClone(states);
  edit(updates);
  for (const [i, update] of updates.entries()) {
    parser.feed(JSON.stringify({ type: 'GREMessageType_GameStateMessage', systemSeatIds: [1],
      gameStateMessage: { gameStateId: i + 1, ...update } }));
  }
  return analyzePostGameReview(tracker.snapshot().latest);
}

test('Temur support follows the actual graveyard cast, targeted damage and each land trigger without adding damage', () => {
  const review = supportReplay(states => states.splice(9, 0, states[8]));
  const text = review.postGame.highlights.map(h => h.text).join(' ');
  assert.match(text, /Temporal Conqueror milled Boarding Action and returned Mountain/);
  assert.match(text, /Common Goal.*Effigy dealt 4 damage to L'Rell.*died.*4 combat damage/);
  assert.match(text, /cast Boarding Action from your graveyard.*Klingon Warrior token dealt 2 damage.*turn 16/);
  assert.match(text, /Voyager.*2 lands.*Patrol got \+2\/\+2.*4 combat damage/);
  assert.match(text, /Conqueror returned Mountain.*Patrol got \+1\/\+1.*3 combat damage/);
  assert.equal(review.cardsPlayed.reduce((sum, card) => sum + (card.playerDamage || 0), 0), 13);
  assert.equal(review.postGame.contributions.mvp[0].name, 'Planetary Patrol');
});

test('same-name copies, missing targets and unrelated triggers do not establish support', () => {
  const { postGame } = supportReplay(states => {
    states[4].annotations[0].details[0].valueInt32 = [24];
    states[1].persistentAnnotations.pop();
    states[7].persistentAnnotations = [];
    states[12].annotations[0].details[0].valueInt32 = [23];
  });
  const text = postGame.highlights.map(h => h.text).join(' ');
  assert.doesNotMatch(text, /Temporal Conqueror|Common Goal|Voyager|from your graveyard/);
  assert.match(text, /Boarding Action created 1 Klingon Warrior token/);
});

test('concession preserves the public block and pending target without awarding damage or a lethal finish', () => {
  const review = supportReplay();
  const end = review.postGame.highlights.at(-1);
  assert.equal(end.turn, 19);
  assert.match(end.text, /3 creatures.*blocked with Klingon Warrior.*2 unblocked attackers had 4 total power/);
  assert.match(end.text, /conceded at 5 life.*Captain's Tutelage still on the stack targeting your blocker/);
  assert.doesNotMatch(end.text, /resolved|lethal|dealt|first strike|Red Alert/i);
  assert.equal(review.postGame.turningPoint.detected, false);
  assert.equal(review.damageEvents.some(e => e.turn === 19), false);
});

test('combat evidence clears on phase changes and respects missing targets, unknown power and other results', () => {
  for (const edit of [
    s => { s.at(-1).turnInfo = { turnNumber: 19, phase: 'Phase_Main2', activePlayer: 2 }; },
    s => { s.at(-1).gameInfo.results[0].reason = 'ResultReason_Defeated'; },
    s => { s.at(-2).gameObjects = []; }
  ]) assert.equal(supportReplay(edit).finalCombat, null);
  const review = supportReplay(s => {
    s.at(-1).diffDeletedPersistentAnnotationIds = [3];
    delete s.at(-2).gameObjects[1].power;
  });
  assert.doesNotMatch(review.postGame.highlights.at(-1).text, /total power|targeting/);
});

const pressureReplay = edit => supportReplay(edit, require('../fixtures/review-pressure.cjs'));

test('defensive plays, card selection, opposing removal and pre-block concession follow actual instance IDs', () => {
  const review = pressureReplay();
  const { highlights, contributions, turningPoint } = review.postGame;
  const text = highlights.map(h => h.text).join(' ');
  assert.match(text, /Spock.*Boarding Action.*cast it on turn 6/);
  assert.match(text, /Boarding Action’s Klingon Warrior token blocked Saurian Explorer \(6\/5\)/);
  assert.match(text, /Temporal Conqueror blocked Saurian Explorer/);
  assert.match(text, /Common Goal.*Saurian Explorer and Photosynthetic Physician dealt 9 damage to your Silicate Surveyor/);
  assert.equal(highlights.filter(h => h.text.includes('Common Goal')).length, 1);
  assert.match(text, /declared 4 creatures as attackers with 15 total power. You conceded at 16 life before blocks/);
  assert.equal(review.finalCombat.unblocked, null);
  assert.equal(turningPoint.detected, false);
  assert.doesNotMatch(text, /lethal|prevented|unblocked|15 damage/i);
  assert.equal(contributions.damage.length, 0);
  assert.deepEqual(contributions.mvp.map(c => c.name).sort(), ['Boarding Action', 'Spock, Always Your Friend', 'Temporal Conqueror']);
});

test('unconfirmed blocks, another copy, missing death and mixed attack targets cannot establish the same conclusions', () => {
  const review = pressureReplay(states => {
    states[1].annotations[0].details[0].valueInt32 = [23];
    states[3].gameObjects[0].blockState = 'BlockState_Declared';
    states[6].annotations.splice(-2);
    states[7].gameObjects[0].attackInfo.targetId = 99;
  });
  const text = review.postGame.highlights.map(h => h.text).join(' ');
  assert.doesNotMatch(text, /cast it|token blocked|Common Goal|total power/);
  assert.match(text, /Temporal Conqueror blocked/);
  assert.equal(pressureReplay(s => { s[7].gameObjects = []; }).finalCombat, null);
});

test('one-sided loss requires sustained evidence over consecutive turns and survives the series summary', () => {
  const gameTrajectory = Array.from({ length: 11 }, (_, i) => ({
    gameTurn: i + 1, you: { power: 2, life: 16, creatures: 1 },
    opponent: { power: i < 6 ? 2 : (i === 10 ? 15 : 10), creatures: i < 6 ? 1 : 4, life: 21 }
  }));
  const review = { ...pressureReplay(), draftId: 'event', yourTurnsObserved: 5, gameTrajectory };
  const prior = { ...review, id: 'prior', won: true, result: { won: true, winnerSeatId: 1 } };
  const result = analyzePostGameReview(review, { relatedReviews: [prior] }).postGame;
  assert.equal(result.gameShape.tier, 'one-sided');
  assert.equal(result.gameVerdict.label, 'BOARD PRESSURE');
  assert.equal(result.series.record, '1–1');
  assert.match(result.verdict.summary, /15 power to your 2/);
  for (const patch of [
    { won: true }, { yourTurnsObserved: 3 }, { status: 'recording' },
    { gameTrajectory: gameTrajectory.filter(t => t.gameTurn !== 9) },
    { gameTrajectory: gameTrajectory.map(t => t.gameTurn < 11 ? { ...t, opponent: t.you } : t) },
    { gameTrajectory: gameTrajectory.map(t => ({ ...t, opponent: { ...t.opponent, life: 3 } })) }
  ]) assert.notEqual(gameShapeAnalysis({ ...review, ...patch }).tier, 'one-sided');
});

test('registered lists recover the precise recipe while explicit choices and event boundaries remain authoritative', () => {
  const temur = { id: 'temur', name: 'Temur', available: true, mainDeck: [{ name: 'Spell', quantity: 23 }],
    lands: [{ name: 'Island', quantity: 14 }, { name: 'Forest', quantity: 3 }] };
  const izzet = { ...temur, id: 'izzet', name: 'Izzet', lands: [{ name: 'Island', quantity: 17 }] };
  const builds = [izzet, temur];
  const main = [...temur.lands, ...temur.mainDeck];
  assert.equal(registeredBuild(main, builds, null), temur);
  assert.equal(registeredBuild(main, builds, 'izzet'), izzet);
  assert.equal(registeredBuild(main.slice(1), builds, null), null);
  assert.equal(registeredBuild(main, [temur, { ...temur, id: 'other' }], null), null);
  const deck = { source: 'Arena course deck', total: 40, cards: temur.mainDeck, lands: temur.lands, name: 'Izzet',
    modeledBuild: { id: 'izzet', name: 'Izzet', cards: { Spell: 23, Island: 17 } } };
  const legacy = { deck, id: 'loss', draftId: 'draft', completedAt: '2026-12-28', captureVersion: 7 };
  const earlier = { ...legacy, id: 'win', completedAt: '2026-12-27', deck: { ...deck, name: 'Temur',
    modeledBuild: { id: 'temur', name: 'Temur', cards: { Spell: 23, Island: 14, Forest: 3 } } } };
  const repaired = replayDeck(legacy, [earlier]);
  assert.equal(repaired.name, 'Temur');
  assert.equal(buildDeviationAnalysis(repaired).differs, false);
  assert.equal(replayDeck(legacy, [{ ...earlier, draftId: 'other' }]), deck);
  assert.equal(replayDeck(legacy, [{ ...earlier, deck: { ...earlier.deck, lands: izzet.lands } }]), deck);
  assert.equal(replayDeck({ ...legacy, deck: { ...deck, explicitSelection: true } }, [earlier]).name, 'Izzet');
  assert.equal(deck.name, 'Izzet');
});

test('Pick Two advice follows the whole event across deck changes, without counting a replay twice', () => {
  const game = (n, won, fingerprint = 'temur') => ({
    id: 'pick-two-' + n, draftId: 'pick-two', format: 'Pick Two Draft', status: 'complete', won,
    completedAt: '2026-12-28T10:0' + n + ':00Z', deck: { name: 'Temur', total: 40, fingerprint }
  });
  const win = game(1, true);
  const loss = game(2, false);
  const advice = (r, games) => analyzePostGameReview(r, { relatedReviews: games }).postGame.verdict;
  assert.equal(advice(loss, [win, loss]).action, 'At 1–1, the next loss ends this Pick Two draft.');
  assert.match(advice(loss, []).action, /0–1, the next loss ends/);
  const other = game(3, true, 'different-build');
  assert.match(advice(other, [win, loss, { ...loss, id: 'other', draftId: 'unrelated' }]).action, /2–1, the next loss ends/);
  assert.match(advice(game(4, true), [win, loss, other]).action, /3–1, the next win earns a trophy and the next loss ends/);
  assert.doesNotMatch(advice(win, [win]).action, /next loss/);
  assert.match(advice(game(3, false), [win, loss]).action, /finished at 1–2/);
  const premier = { ...loss, format: 'Premier Draft' };
  assert.equal(advice(premier, [{ ...win, format: 'Premier Draft' }]).action, 'Keep the current build and collect another game.');
});

test('colored costs consume distinct lands, including two copies of the same hybrid pip', () => {
  const sisters = { name: 'The Duras Sisters', manaCost: '(B/R)(B/R)' };
  const dual = { typeLine: 'Land', rulesText: '{T}: Add {B} or {R}.' };
  const mountain = card(24, 'Mountain', '', 'Basic Land');
  const island = card(25, 'Island', '', 'Basic Land');
  const problem = (spell, lands) => castingProblem(spell, lands, sourceCounts(lands));
  assert.deepEqual(problem(sisters, [mountain, island]).missingColors, ['B', 'R']);
  assert.equal(problem(sisters, [dual, island]).kind, 'color');
  assert.equal(problem(sisters, [swampOne, mountain]), null);
  assert.equal(problem(sisters, [swampOne, swampTwo]), null);
  assert.equal(problem({ manaCost: '{B}{R}' }, [dual, swampOne]), null);
  assert.equal(problem({ manaCost: '{B}{R}' }, [dual, island]).kind, 'color');
  assert.equal(castableByManaBase(sisters, { R: 1 }), false);
  assert.equal(castableByManaBase(sisters, { R: 2 }), true);
  assert.equal(castableByManaBase({ manaCost: '{R}{B/R}' }, { R: 1 }), false);
});

test('recovery, bounce and combat trades use public identities and do not inflate damage', () => {
  const replay = edit => supportReplay(edit, require('../fixtures/review-late-game.cjs')).postGame;
  const { highlights, contributions } = replay();
  const text = highlights.map(h => h.text).join(' ');
  assert.match(text, /Temporal Conqueror returned Mountain.*played it that turn/);
  assert.match(text, /Effigy returned Una Chin-Riley/);
  assert.match(text, /Effigy and Dominion Assault Force.*both died/);
  assert.match(contributions.mvp.find(row => row.name === 'Interstellar Effigy').detail, /Returned Una.*Traded with Dominion/);
  assert.equal(contributions.damage[0].label, '4 DAMAGE');
  const incomplete = replay(states => {
    states[1].annotations[0].details[0].valueInt32 = [99];
    states[2].persistentAnnotations = [];
    states[4].annotations.splice(1, 1);
  });
  assert.doesNotMatch(incomplete.highlights.map(h => h.text).join(' '), /played it|returned Una|both died/);
});

function lateManaReplay(edit = () => {}) {
  const tracker = new GameReviewTracker();
  tracker.arm({ deck: { total: 40, lands: [{ name: 'Mountain', quantity: 17 }], cards: [] } });
  const land = (id, name = 'Mountain', seat = 1) => card(id, name, '', 'Basic Land', seat);
  const board = Array.from({ length: 7 }, (_, i) => land(40 + i));
  const opening = [land(1), land(2), land(3), ...[4, 5, 6, 7].map(id => card(id, 'Spell', '', 'Instant'))];
  const updates = [state({ turn: 1, hand: opening, lands: [] })];
  const entries = ['Mountain', 'Forest', 'Forest', 'Mountain', 'Island'];
  const hand = [];
  for (const [i, name] of entries.entries()) {
    const turn = [10, 15, 16, 18, 20][i];
    const drawn = land(100 + i, name);
    if (i !== 1) hand.push(drawn);
    const update = state({ turn, hand: i === 1 ? [drawn] : hand.slice(1), lands: board });
    const entry = { kind: 'handEntry', turn, id: drawn.instanceId, from: i ? 'ZoneType_Library' : 'ZoneType_Graveyard',
      move: i ? 'Draw' : 'Return' };
    update.reviewEvents = [entry, entry];
    if (!i) update.hand = [drawn];
    if (i === 1) {
      update.turn.activeSeatId = 2;
      update.battlefield = board.concat(Array.from({ length: 7 }, (_, n) => land(200 + n, 'Forest', 2)),
        { ...land(207), controllerSeatId: 2 });
      update.reviewEvents.push({ kind: 'landEntry', id: 206, turn, from: 'ZoneType_Library', move: 'Put' });
    }
    updates.push(update);
  }
  edit(updates);
  updates.at(-1).complete = true;
  updates.at(-1).result = { won: false };
  for (const update of updates) tracker.consume(update);
  return analyzePostGameReview(tracker.snapshot().latest);
}

test('late flood includes replacement draws, excludes recovery, fetches and lands played from the other deck', () => {
  const review = lateManaReplay();
  const { variance, gameVerdict } = review.postGame;
  assert.equal(variance.headline, 'Late flood');
  assert.equal(variance.you.kind, 'flooded');
  assert.deepEqual(variance.you.lateDraws, ['Forest', 'Forest', 'Mountain', 'Island']);
  assert.equal(variance.you.observedLands, 7);
  assert.equal(review.playerMana.you.sample.cards, 11);
  assert.equal(review.cardsSeenCount, 12);
  assert.match(variance.summary, /7 lands in play and 3 in hand/);
  assert.equal(variance.opponent.finalLands, 8);
  assert.equal(variance.opponent.kind, 'stable');
  assert.match(variance.opponent.detail, /1 directly from the library, 1 from your deck/);
  assert.equal(gameVerdict.label, 'LATE FLOOD');
});

test('a selected land, interrupted run, early land drops, or missing draw event cannot establish late flood', () => {
  for (const edit of [
    updates => { updates[3].reviewEvents[0].move = 'Put'; },
    updates => { updates[3].hand[0].typeLine = 'Creature'; },
    updates => { updates[3].battlefield = updates[3].battlefield.slice(0, 3); },
    updates => { updates[4].reviewEvents = []; },
    updates => { for (const u of updates.slice(2)) u.reviewEvents[0].turn = 20; }
  ]) assert.deepEqual(lateManaReplay(edit).postGame.variance.you.lateDraws, []);
});

test('the event recap distinguishes pressure, late flood, repeated support and color requirements', () => {
  const review = lateManaReplay();
  const game = (n, won, extra) => ({
    ...review, id: 'event-' + n, draftId: 'event', format: 'Pick Two Draft', completedAt: String(n), won,
    links: [1, 2].map(() => ({ kind: 'landReturn', source: { name: 'Temporal Conqueror' } })),
    postGame: { contributions: {}, variance: { you: { level: 'LOW' } } }, ...extra
  });
  const games = [
    game(1, true, { cardsPlayed: [{ name: 'Planetary Patrol', playerDamage: 9 }] }),
    game(2, false, { postGame: { gameShape: { tier: 'one-sided' } },
      gameTrajectory: [{ opponent: { power: 15 }, you: { power: 2 } }] }),
    game(3, false, { postGame: review.postGame, stranded: [
      { name: 'The Duras Sisters', manaCost: '(B/R)(B/R)', kind: 'color', turns: 3 }] })
  ];
  const wrap = eventWrapUpVerdict(reviewEventGroups(games.reverse())[0]);
  assert.match(wrap.recap[0].note, /Planetary Patrol dealt 9/);
  assert.match(wrap.recap[1].note, /15 to your 2/);
  assert.match(wrap.recap[2].note, /Late flood/);
  assert.match(wrap.summary, /recovered a land in 3 games/);
  assert.match(wrap.action, /The Duras Sisters.*hybrid/);
  assert.doesNotMatch(wrap.action, /cut|another game|run it back/i);
  games[0].deck = { mana: { sources: { B: 0, R: 7 } } };
  assert.match(eventWrapUpVerdict(reviewEventGroups(games)[0]).action, /7 red sources and no black.*double red/);
});

const untapReplay = edit => supportReplay(edit, require('../fixtures/review-untap.cjs'));

test('an undone local spell is neither played nor credited, even when its ID is reused', () => {
  const review = untapReplay();
  assert.ok(!review.cardsPlayed.some(c => c.name === 'Torch the Tower'));
  assert.deepEqual(review.links.filter(l => l.kind === 'cast').map(l => l.source.name), ["Johann's Stopgap"]);
  const retried = untapReplay(states => {
    const { annotate } = require('../fixtures/review-support.cjs');
    states.splice(3, 0, states[1], { annotations: [annotate('UserActionTaken', 1, 30, { actionType: 1 })] });
  });
  assert.equal(retried.links.filter(l => l.kind === 'cast' && l.source.name === 'Torch the Tower').length, 1);
  assert.equal(retried.cardsPlayed.find(c => c.name === 'Torch the Tower').quantity, 1);
});

test('a resolved untap, self-bounce and final activated hit explain lethal at omitted zero life', () => {
  const review = untapReplay();
  assert.equal(review.gameTrajectory.at(-1).opponent.life, 0);
  const finish = review.postGame.turningPoint;
  assert.equal(finish.label, 'LETHAL ACTIVATION');
  assert.match(finish.summary, /Stopgap untapped Unruly Catapult.*returned your Harried Spearguard.*final point/);
  assert.equal(turningPointAnalysis({ ...review, damageEvents: [] }).detected, false);
  for (const change of [
    states => { states[9].persistentAnnotations = []; },
    states => { states[12].gameObjects[0].parentId = 21; },
    states => { states[13].persistentAnnotations = []; },
    states => { states[13].gameInfo.results[0].reason = 'ResultReason_Concede'; },
    states => { states[13].players[0].lifeTotal = 1; }
  ]) assert.equal(untapReplay(change).postGame.turningPoint.detected, false);
});

test('Wicked Role support follows both combat hits and the graveyard trigger without inflating damage', () => {
  const review = untapReplay();
  const highlights = review.postGame.highlights.map(h => h.text).join(' ');
  assert.match(highlights, /Witch's Mark.*Wicked Role.*Sleep-Cursed Faerie.*2 .*both combat/);
  assert.match(highlights, /opponent lost 1 life/);
  assert.equal(review.cardsPlayed.reduce((sum, c) => sum + c.playerDamage, 0), 9);
  const missing = untapReplay(states => {
    states[5].diffDeletedPersistentAnnotationIds = [90];
    states[6].persistentAnnotations = [];
  });
  assert.equal(missing.links.filter(l => l.kind === 'roleHit').length, 1);
  assert.ok(!missing.links.some(l => l.kind === 'roleLoss'));
  const unrelated = untapReplay(states => { states[3].persistentAnnotations[1].affectedIds = [21]; });
  assert.ok(!unrelated.links.some(l => l.kind === 'roleHit'));
});

function defenseReplay(edit = () => {}) {
  const { catalog, messages } = structuredClone(require('../fixtures/review-life-resource.cjs'));
  const state = id => messages.find(m => m.gameStateMessage?.gameStateId === id).gameStateMessage;
  edit(state, messages[10], messages);
  const parser = new ArenaLogParser({ catalog });
  const tracker = new GameReviewTracker();
  tracker.arm({ deck: { total: 40, cards: Object.values(catalog), lands: [] } });
  parser.on('state', snapshot => tracker.consume(snapshot));
  for (const m of messages) parser.feed(JSON.stringify(m));
  return analyzePostGameReview(tracker.snapshot().latest);
}

test('legal blocks, split damage and answers held at combat establish control under pressure', () => {
  const { defense, gameShape, highlights } = defenseReplay().postGame;
  assert.equal(gameShape.tier, 'controlled');
  assert.equal(defense.taken, 9);
  assert.equal(defense.remaining, 5);
  assert.deepEqual(defense.retained, ['Alchemist', 'Thief']);
  assert.equal(defense.answered, 3);
  assert.deepEqual(defense.instantMana, ['Torch', 'Firebolt']);
  assert.equal(defense.competing, true);
  assert.equal(defense.untappedLands, 2);
  assert.equal(defense.treasures, 1);
  assert.match(highlights.map(h => h.text).join(' '), /sacrificed your Treasure.*removed a Knight token/);
  assert.match(highlights.map(h => h.text).join(' '), /Bounce raised Alchemist.*dealt 3/);
});

test('missing or stale offers, blocks, unsupported mana and later draws cannot establish control', () => {
  for (const change of [
    (_, prompt) => { prompt.gameStateId--; },
    (_, prompt) => { prompt.declareBlockersReq.blockers = []; },
    (_, prompt) => { prompt.declareBlockersReq.blockers.forEach(c => { c.attackerInstanceIds = [90]; }); },
    state => { state(11).gameObjects[0].blockState = 'BlockState_Blocked'; },
    state => { state(13).players[0].lifeTotal = 4; }
  ]) assert.equal(defenseReplay(change).postGame.defense, null);
  const tapped = defenseReplay(state => { state(1).gameObjects[2].isTapped = true; });
  assert.deepEqual(tapped.postGame.defense.instantMana, []);
  assert.notEqual(tapped.postGame.gameShape.tier, 'controlled');
  for (const change of [
    state => { state(1).zones[2].objectInstanceIds = [25, 26]; },
    state => { state(16).annotations = state(16).annotations.filter(a => !a.type.includes('AnnotationType_TokenDeleted')); },
    state => { state(18).annotations = []; },
    state => { state(19).annotations = []; },
    state => { state(22).gameInfo.results[0].winningTeamId = 2; }
  ]) assert.notEqual(defenseReplay(change).postGame.gameShape.tier, 'controlled');
});

test('response attribution distinguishes a sole target from a spell with another target', () => {
  const line = edit => defenseReplay(edit).postGame.highlights.find(h => h.text.includes('Firebolt removed'))?.text;
  assert.match(line(), /while Cut In was also targeting/);
  assert.match(line(s => { s(20).persistentAnnotations.splice(1, 1); }), /leaving Cut In without its target/);
  assert.doesNotMatch(line(s => { s(20).persistentAnnotations.shift(); }), /Cut In/);
  assert.equal(line(s => { s(20).persistentAnnotations.pop(); }), undefined);
  assert.doesNotMatch(defenseReplay(s => { s(14).persistentAnnotations.pop(); }).postGame.highlights.map(h => h.text).join(), /raised Alchemist/);
});

test('graveyard recovery follows the exact copy through the library, draw and subsequent cast', () => {
  const { card, zone, target, turn, move } = require('../fixtures/review-support.cjs');
  const { catalog } = require('../fixtures/review-life-resource.cjs');
  const states = [
    { gameInfo: { matchID: 'recovery', gameNumber: 1 }, turnInfo: turn(2),
      players: [{ systemSeatNumber: 1, lifeTotal: 10 }, { systemSeatNumber: 2, lifeTotal: 8 }],
      gameObjects: [card(51, 112, 10), card(52, 104, 13), card(55, 104, 12)],
      zones: [zone(10, 51), zone(12, 55), zone(13, 52), zone(14)], persistentAnnotations: [target(1, 51, 52)] },
    { annotations: move('Put', 51, 52, 53, 13, 14), diffDeletedPersistentAnnotationIds: [1], zones: [zone(10), zone(13)] },
    { turnInfo: turn(4), gameObjects: [card(54, 104, 12)], zones: [zone(12, 54, 55)], annotations: move('Draw', 0, 53, 54, 14, 12) },
    { turnInfo: turn(6), gameObjects: [card(56, 104, 10)], zones: [zone(10, 56)], annotations: move('CastSpell', 1, 54, 56, 12, 10) },
    { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 1, reason: 'ResultReason_Concede' }] } }
  ];
  const replay = edit => supportReplay(edit, { catalog, states }).postGame.highlights.map(h => h.text).join(' ');
  assert.match(replay(), /Recovery returned Torch.*turn 2.*drew that copy and cast it on turn 6/);
  assert.doesNotMatch(replay(s => { s[3].annotations = move('CastSpell', 1, 55, 56, 12, 10); }), /and cast it/);
  assert.doesNotMatch(replay(s => { s[2].annotations = move('Draw', 0, 57, 54, 14, 12); }), /drew that copy/);
  assert.doesNotMatch(replay(s => { s[0].persistentAnnotations = []; }), /Recovery returned/);
});

function sequencingReplay(edit) {
  return supportReplay(edit, require('../fixtures/review-spell-order.cjs')).postGame;
}

test('shortfall follows the surviving target and exact Food activation with an affordable alternative', () => {
  const { highlights, contributions, turningPoint } = sequencingReplay();
  const play = highlights.find(h => h.turn === 4);
  assert.match(play.text, /Firebolt dealt 4.*Puff.*5 toughness.*Counter.*Bounce.*Puff dealt 4.*Food.*3 life/);
  assert.match(play.alternative, /Island.*6 mana.*Song of Totentanz.*X = 2.*Firebolt.*5.*3 Rats/);
  assert.equal(turningPoint.detected, false);
  assert.deepEqual(contributions.lvp, []);
  assert.equal(contributions.damage.find(c => c.name === 'Frantic Firebolt').label, '4 DAMAGE');
});

test('a lethal follow-up, missing target or missing damage mark suppresses a shortfall', () => {
  const { zone, move } = require('../fixtures/review-support.cjs');
  for (const edit of [
    s => { s[4].persistentAnnotations = []; },
    s => { delete s[5].gameObjects[0].damage; },
    s => { s[5].gameObjects[0].damage = 5; },
    s => { s[5].annotations.push(...move('SBA_Damage', 0, 25, 52, 11, 15)); },
    s => { s.splice(6, 0, { annotations: move('Destroy', 55, 25, 52, 11, 15) }); },
    s => { s[6].zones = [zone(11, 26)]; }
  ]) assert.equal(sequencingReplay(edit).highlights.some(h => h.turn === 4 && h.text.includes('survived')), false, String(edit));
});

test('sequencing uses only offered cards, eligible graveyard cards, legal land plays and distinct red mana', () => {
  const play = edit => sequencingReplay(edit).highlights.find(h => h.turn === 4);
  assert.match(play(s => { s[4].actions.shift(); }).alternative, /You had 5 mana.*X = 1/);
  for (const edit of [
    s => { s[4].actions.splice(1, 1); },
    s => { s[4].actions[1].action.instanceId = 31; },
    s => { s[4].actions[1].seatId = 2; },
    s => { s[0].gameObjects[1].isTapped = s[0].gameObjects[2].isTapped = true; },
    s => { s[0].gameObjects[1].grpId = s[0].gameObjects[2].grpId = 104; },
    s => { s[3].zones[3].objectInstanceIds = [35]; },
    s => { s[4].turnInfo = { turnNumber: 4, activePlayer: 2, phase: 'Phase_Main1' }; }
  ]) assert.equal(play(edit).alternative, undefined);
});

test('Food and life gain require the corresponding trigger, sacrificed token and activation', () => {
  const line = edit => sequencingReplay(edit).highlights.find(h => h.turn === 4).text;
  assert.doesNotMatch(line(s => { s[6].persistentAnnotations = []; }), /Food/);
  assert.doesNotMatch(line(s => { s[8].gameObjects[0].parentId = 99; }), /3 life/);
  assert.doesNotMatch(line(s => { s[9].annotations[1].affectorId = 99; }), /3 life/);
});

test('counters and defensive returns require the exact stack target, attachment, draw and recast', () => {
  const lines = edit => sequencingReplay(edit).highlights.map(h => h.text).join(' ');
  assert.match(lines(), /Counter countered Savior.*Bounce returned Hero.*drew Song of Totentanz.*Wound.*recast Hero on turn 6/);
  assert.doesNotMatch(lines(s => { s[0].persistentAnnotations.shift(); }), /countered/);
  assert.doesNotMatch(lines(s => { s[1].annotations[2].details[0].valueString = ['Resolve']; }), /countered/);
  assert.doesNotMatch(lines(s => { s[0].persistentAnnotations[1].affectedIds = [26]; }), /Wound/);
  assert.doesNotMatch(lines(s => { s[3].annotations.pop(); }), /Wound/);
  assert.doesNotMatch(lines(s => { s[3].annotations[4].affectorId = 99; }), /drew Song/);
  assert.doesNotMatch(lines(s => { s[10].annotations = []; }), /recast/);
});

test('an unrelated burn spell gets a factual survival note without a Firebolt calculation', () => {
  const fixture = structuredClone(require('../fixtures/review-spell-order.cjs'));
  fixture.catalog[101] = { name: 'Burn', manaCost: '{2}{R}', typeLine: 'Sorcery' };
  const play = supportReplay(undefined, fixture).postGame.highlights.find(h => h.turn === 4);
  assert.match(play.text, /Burn dealt 4 to Puff, 1 short/);
  assert.doesNotMatch(play.text, /graveyard/);
  assert.equal(play.alternative, undefined);
});

test('the trade highlight requires both hits on the same blocking pair to name double strike', () => {
  const { reviewHighlights } = require('../src/draft/review-highlights.cjs');
  const source = { name: 'Giant', instanceId: 20 }, target = { name: 'Puff', instanceId: 25 };
  const links = [
    { kind: 'block', turn: 8, source, target, power: 4, toughness: 5, stateId: 33 },
    { kind: 'doubleStrike', turn: 8, source: { name: 'Trick', instanceId: 26 }, target: source, stateId: 34 },
    { kind: 'trade', turn: 8, source, target, stateId: 36 }
  ];
  const line = id => reviewHighlights({ status: 'complete', links, damageEvents: [
    { turn: 8, sourceCard: source, step: 'First-strike damage', affectedIds: [id], stateId: 35, amount: 4 },
    { turn: 8, sourceCard: source, step: 'Combat damage', affectedIds: [25], stateId: 36, amount: 4 }
  ] }, 1, {}).map(h => h.text).join(' ');
  assert.match(line(25), /Trick gave Giant double strike.*4 to Puff.*4 in regular combat/);
  assert.doesNotMatch(line(27), /double strike/);
});

function heldReplay(edit) {
  return supportReplay(edit, require('../fixtures/review-held-tokens.cjs'));
}

test('public parent IDs recover one held cast and independent Rat hits across a missed resolution', () => {
  const review = heldReplay(s => s.splice(15, 0, s[13], s[14]));
  const song = review.cardsPlayed.find(c => c.name === 'Chorus');
  assert.equal(song.quantity, 1);
  assert.equal(song.tokenPlayerDamage, 3);
  assert.equal(review.cardsPlayed.reduce((n, c) => n + c.playerDamage, 0), 11);
  assert.equal(review.links.filter(l => l.kind === 'cast' && l.source.name === 'Chorus').length, 1);
  assert.equal(review.links.filter(l => l.kind === 'token' && l.source.name === 'Chorus').length, 3);
  assert.equal(review.gameTrajectory.at(-1).you.hand, 0);
  assert.equal(review.gameTrajectory.at(-1).you.creatures, 4);
  assert.match(review.postGame.highlights.at(-1).text, /held Chorus.*opening hand.*turn 6.*3 Rat tokens dealt 3.*Mage dealt 4.*8 to 1.*conceded on turn 7/);
  assert.equal(review.postGame.turningPoint.detected, false);
});

test('wrong parents, card groups, ownership and zones cannot supply missing token credit', () => {
  for (const patch of [{ parentId: 49 }, { objectSourceGrpId: 999 }, { ownerSeatId: 2 },
    { controllerSeatId: 2 }, { zoneId: 12 }, { type: 'GameObjectType_Card' }]) {
    const review = heldReplay(s => s[13].gameObjects.slice(0, 3).forEach(o => Object.assign(o, patch)));
    assert.ok(!review.links.some(l => l.source.name === 'Chorus'), JSON.stringify(patch));
    assert.ok(!review.cardsPlayed.some(c => c.name === 'Chorus'));
  }
});

test('a second copy, mismatched life totals or a different result cannot establish a held finisher', () => {
  for (const change of [
    s => { s[0].gameObjects[2].instanceId = s[0].zones[2].objectInstanceIds[0] = 99; },
    s => { s[14].players[0].lifeTotal = 2; },
    s => { s[15].gameInfo.results[0].winningTeamId = 2; }
  ]) {
    const text = heldReplay(change).postGame.highlights.map(h => h.text).join(' ');
    assert.doesNotMatch(text, /held Chorus/);
    assert.match(text, /3 Rat tokens that dealt 3/);
  }
});

test('stun and library spells are grouped only on the targeted battlefield instance', () => {
  const lines = edit => heldReplay(edit).postGame.highlights.map(h => h.text).join(' ');
  assert.match(lines(), /turns 1 and 3.*2 casts of Freeze put 6 stun counters on Launcher.*Motes put Launcher into your library/);
  assert.doesNotMatch(lines(s => { s[1].persistentAnnotations = []; }), /2 casts of Freeze/);
  assert.doesNotMatch(lines(s => { s[4].annotations[1].details[0].valueInt32 = [1]; }), /2 casts of Freeze/);
  assert.doesNotMatch(lines(s => { s[10].persistentAnnotations = []; }), /Motes/);
});

test('attack Role requires the attached ability, counter, power delta and continued effect', () => {
  const lines = edit => heldReplay(edit).postGame.highlights.map(h => h.text).join(' ');
  assert.match(lines(), /Young Hero Role.*\+1\/\+1 counter.*Mage dealt 8.*turns 4 and 6/);
  assert.doesNotMatch(lines(s => { s[12].diffDeletedPersistentAnnotationIds = [72]; }), /Mage dealt 8/);
  for (const change of [
    s => { s[6].persistentAnnotations.shift(); },
    s => { s[7].gameObjects[1].grpId++; },
    s => { s[8].diffDeletedPersistentAnnotationIds = [71]; },
    s => { s[8].gameObjects[0].power = 3; },
    s => { s[7].persistentAnnotations = []; }
  ]) assert.doesNotMatch(lines(change), /Young Hero Role/);
});

test('explicit creation takes precedence and a cancelled cast cannot claim later tokens', () => {
  const { annotate } = require('../fixtures/review-support.cjs');
  const normal = heldReplay(s => {
    s[13].annotations = [annotate('ResolutionStart', 50, 50), ...[51, 52, 53].map(id => annotate('TokenCreated', 50, id))];
  });
  assert.equal(normal.links.filter(l => l.kind === 'token' && l.source.name === 'Chorus').length, 3);
  assert.equal(normal.postGame.highlights.at(-1).attackDamage, 7);
  const cancelled = heldReplay(s => {
    s.splice(13, 0, { update: 'GameStateUpdate_Undo', prevGameStateId: 12 });
  });
  assert.ok(!cancelled.links.some(l => l.source.name === 'Chorus'));
  assert.ok(!cancelled.postGame.highlights.some(h => h.attackDamage));
});

function activationReplay(edit) {
  return supportReplay(edit, require('../fixtures/review-activation.cjs'));
}

test('targeted toughness reduction requires the same creature, modifier and zero-toughness exit', () => {
  const line = edit => activationReplay(edit).postGame.highlights.find(h => h.turn === 1)?.text;
  assert.match(line(), /Shrink gave Reveler -3\/-3.*died/);
  for (const edit of [
    s => { s[0].persistentAnnotations.shift(); },
    s => { s[0].gameObjects[0].toughness = 4; },
    s => { s[1].annotations[1].affectorId = 29; },
    s => { s[1].annotations[3].details[0].valueInt32 = [24]; },
    s => { s[1].annotations[4].details[0].valueString = ['Sacrifice']; }
  ]) assert.equal(line(edit), undefined);
});

test('paid stun activations count distinct payments, exclude natural untaps and follow the same attacker', () => {
  const replay = activationReplay(s => {
    s[3].annotations.push(s[3].annotations[0]);
    s.splice(7, 0, s[5], s[6]);
  });
  assert.match(replay.postGame.highlights.find(h => h.turn === 2).text, /4 mana on 2 activations.*2 stun counters.*Faerie.*3 combat damage/);
  assert.match(replay.postGame.contributions.mvp.find(c => c.name === 'Faerie').detail, /4 mana/);
  const line = edit => activationReplay(edit).postGame.highlights.find(h => h.turn === 2)?.text;
  assert.doesNotMatch(line(s => { s[7].annotations[0].affectorId = 88; }), /combat damage/);
  for (const edit of [
    s => { s[3].annotations.splice(0, 2); },
    s => { s[3].gameObjects[0].parentId = 22; },
    s => { s[4].annotations[1].affectedIds = [22]; },
    s => { s[4].annotations[1].details[0].valueInt32 = [1]; },
    s => { s[4].annotations.shift(); }
  ]) assert.match(line(edit), /2 mana on 1 activation/);
});

test('the opposing Role must fall off the bounced creature and trigger the local life loss', () => {
  const line = edit => activationReplay(edit).postGame.highlights.find(h => h.text.includes('returned Visitor')).text;
  assert.match(line(), /Wicked Role.*trigger cost you 1 life/);
  for (const edit of [
    s => { s[0].persistentAnnotations[1].affectedIds = [21]; },
    s => { s[9].annotations[7].details[0].valueString = ['Destroy']; },
    s => { s[9].diffDeletedPersistentAnnotationIds = [3]; }
  ]) assert.doesNotMatch(line(edit), /Role/);
  for (const edit of [
    s => { s[9].persistentAnnotations = []; },
    s => { s[9].gameObjects[1].parentId = 24; },
    s => { s[10].annotations[1].affectedIds = [2]; },
    s => { s[10].annotations[1].affectorId = 35; }
  ]) assert.doesNotMatch(line(edit), /cost you/);
});

test('draw, removal, untap and activation require independent copy-aware evidence and add no damage', () => {
  const line = edit => activationReplay(edit).postGame.highlights.find(h => h.turn === 5).text;
  assert.match(line(), /Bounce drew Torch on turn 4.*removed Visitor.*untapped Catapult.*second point/);
  const other = line(s => { s[12].annotations[0].details[0].valueInt32 = [99]; });
  assert.doesNotMatch(other, /drew Torch/);
  assert.match(other, /Torch removed Visitor.*untapped Catapult/);
  assert.doesNotMatch(line(s => { s[12].persistentAnnotations.pop(); }), /untapped/);
  assert.doesNotMatch(line(s => { s[15].gameObjects[0].parentId = 21; }), /untapped/);
  assert.equal(activationReplay().cardsPlayed.reduce((sum, c) => sum + c.playerDamage, 0), 5);
});

function combatReplay(edit) {
  return supportReplay(edit, require('../fixtures/review-combat.cjs')).postGame;
}

test('first strike explains the post-block boost, split damage and the failed second hit', () => {
  const pg = combatReplay();
  assert.match(pg.highlights.find(p => p.turn === 3).text, /blocked Attacker at 2 power.*Boost.*5 power.*4 to Blocker and 1 to you/);
  assert.match(pg.verdict.title, /Turn 5.*Blocker died before its second hit/);
  assert.match(pg.verdict.summary, /Strike.*double strike.*3.*first-strike.*4 toughness/);
  for (const edit of [
    s => { s[4].persistentAnnotations = []; },
    s => { s[5].annotations.pop(); },
    s => { s[5].annotations[1].affectedIds = [99]; },
    s => { s[5].turnInfo.step = 'Step_CombatDamage'; }
  ]) assert.notEqual(combatReplay(edit).verdict.label, 'FIRST STRIKE');
  assert.ok(!combatReplay(s => { s[0].persistentAnnotations = []; }).highlights.some(p => p.text.includes('Boost')));
});

test('incoming damage joins both steps for one attacker, excluding other copies, targets and combats', () => {
  const line = edit => combatReplay(edit).highlights.find(p => p.incomingDamage)?.text;
  assert.match(line(), /Chapters.*3 to 5.*Strike.*double strike.*10 damage.*5 first strike.*5 regular.*19 to 9/);
  for (const edit of [
    s => { s[13].annotations[0].affectedIds = [23]; },
    s => { s[13].annotations[0].details[0].valueInt32 = [2]; },
    s => { s[13].annotations[0].affectorId = 99; s[13].gameObjects = [{ ...s[9].gameObjects[0], instanceId: 99 }]; },
    s => { s.splice(13, 0, { turnInfo: { ...s[12].turnInfo, phase: 'Phase_Main2' } }); }
  ]) assert.doesNotMatch(line(edit), /10 damage|19 to 9/);
  assert.doesNotMatch(line(s => { s[11].annotations = []; }), /double strike/);
});

test('the Saga recast requires a public return and the exact hand, trigger and exile identities', () => {
  const text = edit => combatReplay(edit).highlights.map(p => p.text).join(' ');
  assert.match(text(), /Chapters exiled your Guard.*Dancer returned Chapters.*recast Chapters.*Chapters returned your Guard from exile/);
  assert.doesNotMatch(text(s => { s[8].persistentAnnotations.splice(1, 1); }), /Dancer returned|recast/);
  assert.doesNotMatch(text(s => { s[14].annotations[0].details[0].valueInt32 = [88]; }), /recast/);
  assert.doesNotMatch(text(s => { s[18].annotations[0].details[0].valueInt32 = [35]; }), /returned your Guard from exile/);
  assert.doesNotMatch(text(s => { s[17].gameObjects[0].parentId = 30; }), /returned your Guard from exile/);
});

test('extort joins a paid public trigger to both life changes without treating life loss as damage', () => {
  const line = edit => combatReplay(edit).highlights.filter(p => p.turn === 15);
  assert.match(line()[0].text, /Toll.*extort.*Dancer.*9 to 8.*20 to 21/);
  for (const edit of [
    s => { s[19].persistentAnnotations = []; },
    s => { s[20].annotations[0].affectedIds = [47]; },
    s => { s[20].annotations[1].affectorId = 50; },
    s => { s[20].annotations.pop(); },
    s => { s[20].annotations.push({ type: ['AnnotationType_DamageDealt'], affectorId: 48, affectedIds: [1] }); }
  ]) assert.deepEqual(line(edit), []);
});

test('late recovery needs a sustained low life total, matching damage, an answer and a cleared opposing board', () => {
  const game = { status: 'complete', won: false, result: { winnerSeatId: 2 },
    gameTrajectory: Array.from({ length: 13 }, (_, i) => ({ gameTurn: i + 1,
      you: { life: i < 9 ? 18 : 2, creatures: 2, power: 7, hand: 1 },
      opponent: { life: i < 10 ? 20 : i < 12 ? 13 : 8, power: i < 11 ? 4 : 0, creatures: i < 11 ? 1 : 0, hand: 3 }
    })),
    links: [{ kind: 'answer', turn: 12 }],
    damageEvents: [7, 5].map((amount, i) => ({ turn: 11 + 2 * i, amount, affectedIds: [2], sourceCard: { ownerSeatId: 1 } })) };
  const shape = edit => { const copy = structuredClone(game); edit(copy); return gameShapeAnalysis(copy); };
  assert.equal(gameShapeAnalysis(game).tier, 'recovery');
  assert.match(gameShapeAnalysis(game).detail, /2 life.*12 damage.*11 and 13.*20 to 8/);
  for (const edit of [
    r => { r.gameTrajectory.splice(11, 1); }, r => { r.gameTrajectory[11].you.life = 1; },
    r => { r.damageEvents[1].affectedIds = [99]; }, r => { r.links = []; },
    r => { r.gameTrajectory[12].opponent.creatures = 1; }, r => { r.won = true; }
  ]) assert.notEqual(shape(edit).tier, 'recovery');
});

test('noncombat life loss requires a resolving public source and excludes damage accounting', () => {
  const fixture = require('../fixtures/review-combat.cjs');
  const catalog = { ...fixture.catalog, 108: { name: 'Toll', typeLine: 'Enchantment', rulesText: 'Each opponent loses 1 life.' } };
  const line = edit => supportReplay(edit, { ...fixture, catalog }).postGame.highlights.find(p => p.turn === 15);
  assert.match(line().text, /Toll caused you to lose 1 life/);
  assert.equal(line(s => { s[20].annotations.pop(); }), undefined);
  assert.equal(line(s => { s[20].annotations.push({ type: ['AnnotationType_DamageDealt'], affectorId: 48, affectedIds: [1] }); }), undefined);
});

test('a pump after blocks also explains the split during regular damage', () => {
  const pg = combatReplay(s => { s[2].turnInfo.step = 'Step_CombatDamage'; });
  assert.match(pg.highlights.find(p => p.turn === 3).text, /Boost.*4 to Blocker and 1 to you in combat/);
});

test('Celebration needs two same-turn entries and a matching public change, draw counts respect the receiving seat', () => {
  const run = edit => supportReplay(edit, require('../fixtures/review-development.cjs')).links;
  const links = run();
  assert.equal(links.find(l => l.kind === 'opposingDraw')?.amount, 2);
  assert.equal(links.find(l => l.kind === 'celebration')?.second.name, 'Treasure');
  assert.ok(!run(s => { s[0].zones.find(z => z.zoneId === 17).ownerSeatId = 1; }).some(l => l.kind === 'opposingDraw'));
  for (const edit of [
    s => { s[3].persistentAnnotations = []; },
    s => { s[3].turnInfo = { turnNumber: 7, activePlayer: 2 }; },
    s => { s[3].gameObjects[1].controllerSeatId = 2; }
  ]) assert.ok(!run(edit).some(l => l.kind === 'celebration'));
});

test('a blink response and split damage exile require exact object and effect lineage', () => {
  const run = edit => supportReplay(edit, require('../fixtures/review-development.cjs')).postGame.highlights.map(h => h.text).join(' ');
  assert.match(run(), /Flicker exiled Engine in response to Prison.*Torch dealt 3 damage to your Engine, which went into exile/);
  assert.doesNotMatch(run(s => { s[4].persistentAnnotations[0].affectedIds = [20]; }), /Flicker/);
  assert.doesNotMatch(run(s => { s[6].gameObjects[0].parentId = 99; }), /Flicker/);
  assert.doesNotMatch(run(s => { s[10].annotations[0].affectorId = 88; }), /Torch/);
  assert.doesNotMatch(run(s => { s[9].annotations[0].affectedIds = [20]; }), /Torch/);
});

function concessionPressure() {
  const gameTrajectory = Array.from({ length: 10 }, (_, i) => ({
    gameTurn: i + 1, activeSeatId: i % 2 + 1,
    you: { life: 20, power: i < 4 ? 0 : i < 6 ? 3 : 7, creatures: i < 4 ? 0 : i < 6 ? 1 : 2, nonlands: i < 4 ? 0 : 3 },
    opponent: { life: i < 4 ? 20 : i < 6 ? 17 : i < 8 ? 14 : 6, power: i < 7 ? 0 : 2, creatures: +(i >= 7), peakCreatures: +(i >= 7), nonlands: +(i >= 7) }
  }));
  const hit = (turn, amount, instanceId) => ({ turn, amount, combatDamage: true, combatWindow: turn,
    sourceCard: { controllerSeatId: 1, name: 'Attacker ' + instanceId, instanceId }, affectedIds: [2] });
  return { status: 'complete', turns: 10, won: true, result: { winnerSeatId: 1, reason: 'Concede' }, gameTrajectory,
    deck: { total: 40, cards: [], lands: [] }, links: [{ kind: 'opposingDraw', turn: 7, source: { name: 'Study' }, amount: 2 }],
    damageEvents: [hit(5, 3, 20), hit(7, 3, 20), hit(9, 4, 20), hit(9, 4, 21)],
    playerMana: { opponent: { timeline: [1, 2, 3, 4, 5].map(n => ({ gameTurn: 2 * n, playerTurn: n, lands: n,
      sameBasic: n <= 3 ? 'Mountain' : null, basicNames: n <= 3 ? ['Mountain'] : ['Mountain', 'Island'] })) } } };
}

test('short concession credits the last attack and repeated connections without claiming lethal or a hidden draw', () => {
  const game = concessionPressure();
  const analyze = () => analyzePostGameReview(game).postGame;
  const p = analyze();
  assert.equal(p.gameShape.tier, 'blowout');
  assert.equal(p.dominance.trackedTurns, 6);
  assert.equal(p.highlights.find(h => h.beforeConcession)?.attackDamage, 8);
  assert.match(p.highlights[0].text, /3, 3 and 4/);
  assert.equal(p.turningPoint.detected, false);
  assert.match(p.variance.opponent.detail, /Mountains.*Study.*2 cards.*turn 8/);
  assert.doesNotMatch(p.variance.opponent.detail, /bad draw|stranded|in hand/i);
  game.damageEvents[1].sourceCard.instanceId = 30;
  assert.ok(!analyze().highlights.some(h => h.text.includes('3, 3 and 4')));
  game.damageEvents[3].combatWindow = 11;
  assert.ok(!analyze().highlights.some(h => h.beforeConcession));
  game.damageEvents[3].combatWindow = 9;
  game.gameTrajectory[7].opponent.life = 15;
  assert.ok(!analyze().highlights.some(h => h.beforeConcession));
  game.gameTrajectory[2].opponent.peakCreatures = 1;
  assert.ok(!analyze().variance.opponent.development);
  game.gameTrajectory[2].opponent.power = 6;
  assert.notEqual(analyze().gameShape.tier, 'blowout');
});

test('four missed land drops survive a late fourth land and do not turn an unaffordable card into an LVP', () => {
  const timeline = [1,2,3,3,3,3,3,4].map((lands, i) => ({ lands, playerTurn: i + 1, gameTurn: 2 * i + 1 }));
  const game = { status: 'complete', won: false, turns: 15, result: { winnerSeatId: 2, reason: 'Concede' },
    deck: { total: 40, cards: [], lands: [{ quantity: 17 }] }, drawnCards: [{ name: 'Court' }],
    stranded: [{ name: 'Court', turns: 4, manaValue: 5, kind: 'curve' }],
    playerMana: { you: { timeline, sample: { complete: true, cards: 14, lands: 4 } } } };
  const p = analyzePostGameReview(game).postGame;
  assert.equal(p.variance.you.level, 'HIGH');
  assert.match(p.variance.summary, /three lands through your turn 7.*fourth land entered on your turn 8/);
  assert.deepEqual(p.contributions.lvp, []);
  assert.equal(p.gameVerdict.label, 'MANA SHORTAGE');
  timeline[5].gameTurn = 13;
  assert.equal(analyzePostGameReview(game).postGame.variance.you.stall, null);
  timeline[5].gameTurn = 11;
  game.playerMana.you.sample.complete = false;
  assert.equal(analyzePostGameReview(game).postGame.variance.you.stall, null);
});

function rakdosReplay(which, edit = () => {}) {
  const fixture = require('../fixtures/review-rakdos.cjs');
  const parser = new ArenaLogParser({ catalog: fixture.catalog });
  const tracker = new GameReviewTracker();
  tracker.arm({ deck: { total: 40, cards: Object.values(fixture.catalog) } });
  parser.on('state', s => tracker.consume(s));
  const updates = structuredClone(fixture[which]);
  edit(updates);
  for (const [i, update] of updates.entries()) {
    parser.feed(JSON.stringify(update.type ? update : { type: 'GREMessageType_GameStateMessage',
      systemSeatIds: [1], gameStateMessage: { gameStateId: i + 1, ...update } }));
  }
  return { ...analyzePostGameReview(tracker.snapshot().latest), state: parser.snapshot() };
}

test('Attack All requires actual attackers, a tapped last creature and enough visible power', () => {
  const replay = rakdosReplay('attack');
  assert.equal(replay.postGame.turningPoint.kind, 'attack-risk');
  assert.match(replay.postGame.turningPoint.summary, /7 life before combat.*8 power/);
  assert.doesNotMatch(replay.postGame.turningPoint.summary, /lethal|would have/);
  for (const edit of [
    s => { delete s[2].gameObjects[0].attackState; },
    s => { s[2].gameObjects[0].isTapped = false; },
    s => { s[0].gameObjects[1].power = 6; },
    s => { s[3].annotations = []; }
  ]) assert.equal(rakdosReplay('attack', edit).postGame.turningPoint.detected, false);
});

test('a borrowed spell uses the stack controller and explicit empty zones clear stale IDs', () => {
  const game = rakdosReplay('borrowed');
  assert.equal(game.state.hand.length, 0);
  assert.equal(game.state.stack.length, 0);
  assert.equal(game.state.graveyard.length, 1);
  assert.equal(game.cardsPlayed.length, 0);
  assert.match(game.state.events.find(e => e.kind === 'cast').detail, /Opponent/);
  assert.match(game.postGame.highlights.find(h => h.borrowed).text, /opponent cast Burn Together/);
  assert.equal(rakdosReplay('borrowed', s => { s[1].gameObjects[0].controllerSeatId = 1; }).cardsPlayed.length, 1);
});

test('scry draws, deathtouch, death counters and mixed lethal require exact matching evidence', () => {
  const game = rakdosReplay('support');
  const text = game.postGame.highlights.map(h => h.text).join(' ');
  assert.match(text, /Crystal Grotto.*Piper on top.*drew it on turn 4/);
  assert.match(text, /Piper gave your Rat deathtouch.*3 damage to Guard/);
  assert.match(text, /Rat died and you sacrificed Piper.*4\/4/);
  assert.equal(game.links.filter(l => l.kind === 'utilityMana').length, 1);
  assert.match(game.postGame.turningPoint.summary, /Crescendo gave Sell-Sword \+2.*6 combat damage/);
  assert.match(game.postGame.turningPoint.action, /Flick dealt the final point/);
  const missing = rakdosReplay('support', s => {
    s[0].gameObjects[2].visibility = 'Visibility_Hidden';
    s[4].persistentAnnotations[0].affectedIds = [46];
    s[7].annotations[1].details[1].valueInt32 = [1];
    s[10].persistentAnnotations = [];
    s[13].players[0].lifeTotal = -1;
  });
  assert.ok(!missing.links.some(l => ['landScry', 'scryDraw', 'deathtouch', 'deathCounters', 'boostHit'].includes(l.kind)));
  assert.equal(missing.postGame.turningPoint.detected, false);
  const different = rakdosReplay('support', s => { s[2].annotations[0].details[0].valueInt32 = [99]; });
  assert.ok(!different.links.some(l => l.kind === 'scryDraw'));
});

test('a spent Treasure only excuses cards held with it, and a filter costs a second mana', () => {
  const grotto = require('../fixtures/review-rakdos.cjs').catalog[204];
  const red = card(1, 'Mountain', '', 'Basic Land');
  const spell = card(2, 'Black spell', '{B}', 'Instant');
  assert.equal(castingProblem(spell, [grotto], {}).kind, 'color');
  assert.equal(castingProblem(spell, [grotto, red], {}), null);
  assert.equal(castingProblem({ ...spell, manaCost: '{1}{B}' }, [grotto, red], {}).kind, 'color');
  assert.equal(castingProblem({ ...spell, manaCost: '{B}{B}' }, [grotto, red, red], {}).kind, 'color');
  const tracker = new GameReviewTracker();
  tracker.arm({ deck: { total: 40, cards: [spell] } });
  const treasure = card(3, 'Treasure', '', 'Token Artifact — Treasure');
  tracker.consume(state({ turn: 1, lands: [red, treasure], hand: [spell] }));
  const hand = [spell, card(4, 'Drawn later', '{B}', 'Instant')];
  tracker.consume(state({ turn: 1, lands: [red], hand }));
  tracker.consume(state({ turn: 3, lands: [red], hand }));
  tracker.consume(state({ turn: 5, lands: [red], hand, complete: true, won: false }));
  const review = tracker.snapshot().latest;
  assert.deepEqual(review.stranded.map(s => s.turns), [3, 2]);
  const pg = analyzePostGameReview({ ...review, result: { reason: 'Game' } }).postGame;
  assert.equal(pg.variance.you.colorShortage.count, 2);
  assert.deepEqual(pg.contributions.lvp, []);
});

test('timeouts keep the record but supply no series, wrap-up or card evidence', () => {
  const game = { ...rakdosReplay('support'), draftId: 'timeout', format: 'Premier Draft' };
  const timed = { ...game, id: 'timed', result: { winnerSeatId: 1, reason: 'Timeout' } };
  const pg = analyzePostGameReview(timed, { relatedReviews: [game] }).postGame;
  assert.equal(pg.series.record, '2–0');
  assert.equal(pg.series.evidenceGames, 1);
  assert.equal(pg.series.verdict, null);
  assert.equal(pg.gameShape.label, 'TIMEOUT');
  assert.equal(pg.verdict.label, 'TIMEOUT');
  assert.deepEqual(pg.contributions.mvp, []);
  assert.deepEqual(pg.contributions.lvp, []);
  const wrap = eventWrapUpVerdict({ eliminated: true, games: [game, { ...timed, postGame: pg }] });
  assert.match(wrap.summary, /1 timeout/);
  assert.doesNotMatch(wrap.summary, /MVP|scried/);
  assert.match(wrap.recap[1].note, /Timeout/);
});

test('the event counts verified Grotto selections, payments and draws separately across games', () => {
  const one = rakdosReplay('support');
  const two = rakdosReplay('support', s => {
    s[1].annotations[0].details[0].key = 'bottomIds';
    s[9].annotations.push(s[9].annotations.at(-1));
  });
  const wrap = eventWrapUpVerdict({ eliminated: true, games: [one, two] });
  assert.match(wrap.summary, /scried 2 times with Crystal Grotto, kept 1 on top and drew 1 of those next.*2 colorless mana/);
  const old = { ...one, playerMana: undefined, drawnCards: [{ name: 'Mountain', quantity: 3 }],
    postGame: { variance: { you: { observedLands: 3, colorShortage: { detail: 'Missing black mana.' } } } } };
  assert.equal(eventWrapUpVerdict({ eliminated: true, games: [old] }).recap[0].note, 'Missing black mana.');
});

test('a Treasure and sacrifice are credited only to the matched cast or activation', () => {
  const source = { instanceId: 1, name: 'Flick' };
  const target = { instanceId: 2, name: 'Treasure' };
  const spell = { instanceId: 3, name: 'Nightmare' };
  const butcher = { instanceId: 4, name: 'Butcher' };
  const links = [
    { kind: 'token', source, target, stateId: 3 },
    { kind: 'draw', source, target: { instanceId: 5, name: 'Nightmare' }, stateId: 3 },
    { kind: 'cast', source: spell, handId: 5 },
    { kind: 'treasureMana', source: target, target: spell },
    { kind: 'sacrifice', source: butcher, target: { instanceId: 7, name: 'Rat' }, activationId: 8, stateId: 6 },
    { kind: 'draw', source: butcher, target: { instanceId: 9, name: 'Swamp' }, activationId: 8, stateId: 7 }
  ].map(l => ({ ...l, turn: 10 }));
  const replay = () => analyzePostGameReview({ links, status: 'complete', won: true, result: { winnerSeatId: 1 } })
    .postGame.highlights.map(h => h.text).join(' ');
  assert.match(replay(), /Flick drew Nightmare and its Treasure helped cast it.*sacrificed Rat to Butcher and drew Swamp/);
  links[2].handId = 55;
  links[5].activationId = 88;
  assert.doesNotMatch(replay(), /drew Nightmare|drew Swamp/);
});

test('a multistep bite and a double trade are one exchange only with proven deaths and a matching resolution', () => {
  const fixture = require('../fixtures/review-dragonstorm.cjs');
  const moments = edit => supportReplay(edit, fixture).postGame.highlights.filter(h => h.text.includes('Appraiser'));
  const exchange = moments();
  assert.equal(exchange.length, 1);
  assert.match(exchange[0].text, /Piercing Exhale.*Tawnyback dealt 4 to Jeskai Shrinekeeper.*traded with 2 copies of Sibsig Appraiser/);
  assert.doesNotMatch(moments(s => s[2].annotations.splice(1,1))[0].text, /Shrinekeeper/);
  assert.doesNotMatch(moments(s => s[2].annotations.splice(2))[0].text, /Shrinekeeper/);
  assert.equal(moments(s => s[4].annotations.splice(-2)).some(h => /2 copies/.test(h.text)), false);
});

test('late missed lands do not outweigh early development with a Globe, and real early stalls still count', () => {
  const timeline = [1,2,3,4,4,5,5,5,5,6,7,7,7].map((lands, i) => ({
    lands, playerTurn: i + 1, gameTurn: 2 * i + 2, rocks: i >= 6 ? ['Dragonstorm Globe'] : []
  }));
  const game = { status: 'complete', won: false, turns: 26, result: { winnerSeatId: 2, reason: 'Concede' },
    deck: { total: 40, cards: [], lands: [{ quantity: 17 }] },
    playerMana: { you: { timeline, sample: { complete: true, cards: 24, lands: 8 } } } };
  const mana = () => analyzePostGameReview(game).postGame.variance.you;
  assert.equal(mana().kind, 'stable');
  assert.equal(mana().permanentSources, 8);
  assert.equal(mana().observedLands, 8);
  assert.match(mana().detail, /10.2 expected.*7 lands \+ Dragonstorm Globe/);
  timeline[2].lands = timeline[3].lands = 2;
  assert.equal(mana().kind, 'starved');
});

test('a usable rock pays for a missing color only while available with the card', () => {
  const run = extra => {
    const tracker = new GameReviewTracker();
    const rock = { ...card(77, 'Globe', '{3}', 'Artifact'), rulesText: '{T}: Add one mana of any color.', ...extra };
    tracker.arm({ deck: { total: 40, cards: [burn] } });
    for (const turn of [1,3,5]) tracker.consume(state({ turn, hand: [burn], lands: [swampOne, swampTwo, rock],
      complete: turn === 5, won: false }));
    return tracker.snapshot().latest;
  };
  assert.deepEqual(run({}).stranded, []);
  assert.equal(run({ tapped: true }).stranded[0].turns, 3);
  assert.equal(run({ rulesText: '{T}: Add one mana of any color. Spend this mana only to cast Dragons.' }).stranded[0].turns, 3);
});

test('opposing MVP follows actual player damage and public triggers across a return to play', () => {
  const { opposingImpact } = require('../src/draft/review-board.cjs');
  const damageEvents = [4,5,5].map((amount, i) => ({
    amount, kind: 'damage', turn: 7 + i * 2, annotationKey: 'hit' + i, stateId: 22 + i * 10,
    affectedIds: [1], combatDamage: true, combatWindow: i,
    sourceCard: { name: 'Jeskai Shrinekeeper', controllerSeatId: 2, stableId: 12, instanceId: i === 2 ? 52 : 12 }
  }));
  const links = damageEvents.flatMap(e => ['opponentDraw','opponentGain'].map(kind => ({
    kind, turn: e.turn, stateId: e.stateId + 1, source: e.sourceCard, amount: 1
  })));
  links.push({ ...links[0], source: { instanceId: 52 } });
  damageEvents.push(damageEvents[0], { ...damageEvents[1], amount: 7, annotationKey: 'other', affectedIds: [44] });
  const review = { status: 'complete', damageEvents, links };
  assert.deepEqual(opposingImpact(review, 1), [{ name: 'Jeskai Shrinekeeper', total: 14, label: '14 TO YOU',
    detail: '4 + 5 + 5 damage across 3 attacks · 3 cards drawn · 3 life gained' }]);
  assert.deepEqual(opposingImpact(review, 2), []);
});

test('projected lethal accounts for a gain land and declines uncertain or survivable positions', () => {
  const { landOptions, nextAttack } = require('../src/draft/review-board.cjs');
  const land = { ...card(10, 'Rugged Highlands', '', 'Land'),
    rulesText: 'This land enters tapped.\nWhen this land enters, you gain 1 life.\n{T}: Add {R} or {G}.' };
  const view = { ...state({ turn: 26, hand: [land], lands: [] }), zones: [{ seatId: 1, hand: 1 }],
    availableActions: [{ type: 'Play', instanceId: 10 }] };
  const creatures = [4,7,6,5,3].map((power, i) => ({ power, controllerSeatId: i < 2 ? 1 : 2, tapped: false }));
  const review = { status: 'complete', won: false, result: { reason: 'Concede' }, turns: 26, yourTurnsObserved: 13,
    gameTrajectory: [{ gameTurn: 26, activeSeatId: 1, you: { life: 2, hand: 1, creatures: 2 }, opponent: { life: 8, creatures: 3 } }],
    endBoard: { phase: 'First main', stack: 0, options: landOptions(view), creatures } };
  assert.deepEqual(nextAttack(review, 1).evidence, { power: [6,5,3], blockers: 2, damage: 3, life: 3 });
  assert.match(nextAttack(review, 1).summary, /Rugged Highlands could have brought you to 3/);
  assert.equal(nextAttack(review, 2), null);
  creatures[4].power = 2;
  assert.equal(nextAttack(review, 1), null);
  creatures[4].power = 3;
  creatures[4].defender = true;
  assert.equal(nextAttack(review, 1), null);
  assert.equal(landOptions({ ...view, availableActions: [...view.availableActions, { type: 'Activate' }] }), null);
  assert.equal(landOptions({ ...view, hand: [land, burn] }), null);
  assert.equal(landOptions({ ...view, battlefield: [{ typeLine: 'Creature', rulesText: 'Landfall — Draw a card.' }] }), null);
});

test('the final sweep counts only distinct deaths in a single damage batch on both sides', () => {
  const { card, zone, annotate, move, turn } = require('../fixtures/review-support.cjs');
  const catalog = {
    110: { name: 'Dragonback Assault', typeLine: 'Enchantment' },
    111: { name: 'Token', typeLine: 'Creature' }
  };
  const victims = [31,32,33,34];
  const states = [
    { gameInfo: { matchID: 'synthetic-sweep', gameNumber: 1 }, turnInfo: turn(16),
      gameObjects: [card(30,110,11), ...victims.map(id => card(id,111,11,id === 31 ? 1 : 2))],
      zones: [zone(11,30,...victims),zone(13),zone(15)] },
    { annotations: [...victims.map(id => annotate('DamageDealt',30,id,{ damage: 3 })),
      ...victims.flatMap(id => move('SBA_Damage',0,id,id+10,11,id === 31 ? 13 : 15))],
      zones: [zone(11,30),zone(13,41),zone(15,42,43,44)] },
    { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 1, reason: 'ResultReason_Concede' }] } }
  ];
  const review = supportReplay(undefined, { catalog, states });
  const links = review.links.filter(l => l.kind === 'sweepDeath');
  assert.equal(links.length, 4);
  const game = { ...review, turns: 16, yourTurnsObserved: 8, links: [...links, links[1]],
    gameTrajectory: [{ gameTurn: 16, opponent: { life: 20, creatures: 0 }, you: { power: 8, creatures: 2 } }] };
  assert.match(turningPointAnalysis(game).summary, /3 opposing creatures and 1 of yours died.*20 life.*8 power/);
  links[2].stateId++;
  assert.notEqual(turningPointAnalysis(game).kind, 'sweep');
});

test('incoming damage shows the full attack separately from the leading attacker', () => {
  const { largestHit } = require('../src/draft/review-sequences.cjs');
  const damageEvents = [6,3,2].map((amount, i) => ({ kind: 'damage', turn: 9, stateId: 90, combatWindow: 1,
    amount, combatDamage: true, step: 'Combat damage', affectedIds: [1],
    sourceCard: { instanceId: 10+i, controllerSeatId: 2, name: i ? 'Warrior' : 'Vanguard' } }));
  const line = () => largestHit({ damageEvents }, 1).text;
  assert.match(line(), /Vanguard dealt 6 damage to you. The full attack dealt 11 damage/);
  damageEvents[1].combatWindow = 2;
  damageEvents[2].affectedIds = [42];
  assert.doesNotMatch(line(), /full attack/);
});

test('opponent draw and life credit requires a public creature trigger, without identifying the drawn card', () => {
  const { card, ability, zone, annotate, move, turn } = require('../fixtures/review-support.cjs');
  const catalog = { 101: { name: 'Jeskai Shrinekeeper', typeLine: 'Creature' } };
  const states = [
    { gameInfo: { matchID: 'synthetic-trigger', gameNumber: 1 }, turnInfo: turn(9, 'Step_CombatDamage'),
      gameObjects: [card(30,101,11,2), { ...ability(31,30), ownerSeatId: 2, controllerSeatId: 2 }],
      zones: [zone(10,31),zone(11,30),{ ...zone(14,45), ownerSeatId: 2 },{ ...zone(12), ownerSeatId: 2 }] },
    { annotations: [annotate('DamageDealt',30,1,{ damage: 4, type: 1 })] },
    { annotations: [annotate('ResolutionStart',31,31),annotate('ModifiedLife',31,2,{ life: 1 }),
      ...move('Draw',31,45,55,14,12),annotate('ResolutionComplete',31,31)] },
    { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 2, reason: 'ResultReason_Concede' }] } }
  ];
  const result = edit => supportReplay(edit, { catalog, states }).postGame.contributions.opponent[0];
  assert.match(result().detail, /1 card drawn · 1 life gained/);
  assert.doesNotMatch(result(s => s[2].annotations.shift()).detail, /drawn|gained/);
  assert.doesNotMatch(result(s => { s[2].annotations[3].affectorId = 88; }).detail, /drawn/);
});

test('Renew and a targeted spell tap two creatures before a lethal attack across both damage steps', () => {
  const { annotate } = require('../fixtures/review-support.cjs');
  const run = edit => supportReplay(edit, require('../fixtures/review-attack-taps.cjs'));
  const game = run();
  const finish = g => g.postGame.highlights.find(h => h.tappedCreatures);
  assert.equal(game.links.filter(l => l.kind === 'attackTap').length, 2);
  assert.match(finish(game).text, /Constrictor Sage’s Renew ability tapped Temur Tawnyback.*Skimming Strike tapped Dragonologist.*7 life.*3 attackers dealt 8 damage.*2 first strike.*6 regular/);
  for (const edit of [
    s => { s[1].gameObjects[0].parentId = 99; },
    s => { s[2].annotations = []; },
    s => { s[4].persistentAnnotations = []; },
    s => { s[5].annotations.pop(); },
    s => { s[6].annotations = [annotate('TappedUntappedPermanent',0,21,{ tapped: 0 })]; },
    s => { s[6].gameObjects = [{ instanceId: 21, isTapped: false }]; },
    s => { s[8].players[0].lifeTotal = 0; }
  ]) assert.equal(finish(run(edit)), undefined);
  const wrap = eventWrapUpVerdict({ eliminated: true, games: [game] });
  assert.match(wrap.recap[0].note, /tapped 2 of your creatures.*8 combat damage.*7 life/);
});

test('a single uncast spell can miss a color repeatedly even with strong IIH and a late mana rock', () => {
  const spell = card(70, 'Dragonback Assault', '{3}{G}{U}{R}', 'Enchantment');
  const rock = { ...card(71, 'Dragonstorm Globe', '{3}', 'Artifact'), rulesText: '{T}: Add one mana of any color.' };
  const mana = Array.from({ length: 6 }, (_, i) => card(i+10, i < 3 ? 'Forest' : 'Island', '', 'Basic Land'));
  const others = [81,82,83].map(i => card(i, 'Card ' + i, '{G}', 'Instant'));
  const deck = { total: 40, cards: [spell,...others], lands: [{ quantity: 17 }] };
  const seventeenLands = deck.cards.map(c => ({ name: c.name, gamesInHand: 5000, improvementInHand: 3 }));
  const run = (taps, first = 1) => {
    const tracker = new GameReviewTracker();
    tracker.arm({ deck, draftId: 'synthetic-mana' });
    const hand = [spell, ...others.slice(0,2)];
    for (let n = 1; n <= 7; n++) {
      tracker.consume(state({ turn: n*2, hand: n >= first ? hand : [], lands: mana.slice(0,n) }));
    }
    const lands = [...mana.map((c,i) => ({ ...c, tapped: i < taps })), rock];
    tracker.consume(state({ turn: 14, hand, lands }));
    tracker.consume(state({ turn: 14, hand, lands, complete: true, won: false }));
    return analyzePostGameReview(tracker.snapshot().latest, { seventeenLands });
  };
  const game = run(3);
  const p = game.postGame;
  assert.equal(p.variance.you.kind, 'stable');
  assert.equal(p.gameVerdict.label, 'COLOR SHORTAGE');
  assert.match(p.variance.summary, /turns 6 and 7.*Dragonback Assault.*red.*Dragonstorm Globe.*4 untapped sources/);
  assert.equal(p.drawQuality.tier, 'exceptional');
  assert.match(p.drawQuality.summary, /Dragonback Assault counts as drawn/);
  assert.deepEqual(p.contributions.lvp, []);
  assert.equal(run(1).postGame.variance.you.colorShortage, undefined);
  assert.equal(run(3,7).postGame.variance.you.colorShortage, undefined);
  const wrap = eventWrapUpVerdict({ eliminated: true, games: [game] });
  assert.match(wrap.recap[0].note, /Dragonback Assault/);
  assert.doesNotMatch(wrap.action, /run it back/i);
});

test('event build counts follow the registered list even if labels drift or stay the same', () => {
  const entries = ['Izzet','Izzet','Izzet','Temur'].map((name,i) => ({
    draftId: 'same-draft', id: 'game' + i, completedAt: String(i), format: 'Quick Draft', won: i === 0,
    deck: { name, total: 40, cards: [{ name: 'Dragon', quantity: 23 }], lands: [{ name: 'Island', quantity: 17 }] },
    cardsPlayed: [{ name: 'Dragonologist', playerDamage: 1 }],
    postGame: { variance: { you: {} }, contributions: { opponent: i < 2 ? [] : [{ name: 'Shrinekeeper', total: i + 12 }] } }
  }));
  const wrap = () => eventWrapUpVerdict(reviewEventGroups(entries)[0]);
  assert.equal(wrap().title, 'Temur · 1-3');
  const displayed = game => analyzePostGameReview({ ...game, status: 'complete' },
    { event: reviewEventGroups(entries)[0] }).postGame.deckName;
  assert.equal(displayed(entries[0]), 'Temur');
  assert.equal(entries[0].deck.name, 'Izzet');
  assert.equal(displayed({ ...entries[0], deck: { ...entries[0].deck, explicitSelection: true } }), 'Izzet');
  assert.match(wrap().summary, /Shrinekeeper dealt 29 damage.*2 losses/);
  assert.match(wrap().recap[3].note, /Shrinekeeper dealt 15/);
  entries[3].deck.name = 'Izzet';
  entries[3].deck.lands = [{ name: 'Island', quantity: 16 }, { name: 'Mountain', quantity: 1 }];
  assert.equal(wrap().title, '1-3 across 2 builds');
});
