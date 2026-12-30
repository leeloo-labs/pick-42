'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredBuild, replayDeck, modelSnapshot, analyzePostGameReview, turningPointAnalysis,
  canPayNow: canPay, deckFingerprint } = require('../src/draft/game-review.cjs');
const { biteWindow, defenseWindow, tacticalOptions, counterSupport } = require('../src/draft/review-tactics.cjs');
const { UtilityEvidence } = require('../src/core/review-utility.cjs');
const { catalog } = require('../src/draft/ratings/index.cjs');

const cards = Object.values(catalog());
const card = (name, instanceId, ownerSeatId = 1) => {
  const entry = cards.find(c => c.name === name);
  assert.ok(entry, name);
  return { ...entry, instanceId, ownerSeatId, controllerSeatId: ownerSeatId,
    power: Number(entry.printedPower), toughness: Number(entry.printedToughness) };
};
const loss = { status: 'complete', won: false, result: { winnerSeatId: 2, reason: 'Game' }, turns: 18 };
const tiger = card('Iridescent Tiger', 10, 2);
const other = { ...tiger, instanceId: 11 };
const bird = { name: 'Bird', typeLine: 'Creature', instanceId: 12, controllerSeatId: 2, power: 1, toughness: 1 };
const dragon = { ...card('Sagu Wildling', 13), power: 4, toughness: 4, zoneId: 28 };
const globe = card('Dragonstorm Globe', 14);
const devotee = card('Sultai Devotee', 15);
const spell = card('Knockout Maneuver', 16);

test('a large opponent turn needs distinct new bodies and a linked removal of a prior creature', () => {
  const before = { gameTurn: 13, activeSeatId: 1, you: { bodies: [dragon], power: 4 }, opponent: { bodies: [bird], power: 1 } };
  const after = { gameTurn: 14, activeSeatId: 2, you: { bodies: [], power: 0 }, opponent: { bodies: [bird, tiger, other], power: 7 } };
  const links = [{ kind: 'removal', turn: 14, source: { name: "Narset's Rebuke" }, target: dragon }];
  const review = { ...loss, gameTrajectory: [before, after], links };
  const swing = turningPointAnalysis(review);
  assert.equal(swing.kind, 'opponent-swing');
  assert.equal(swing.swing, 10);
  assert.match(swing.title, /2× Iridescent Tiger/);
  assert.match(swing.summary, /Narset's Rebuke.*Sagu Wildling/);
  for (const change of [{ links: [] }, { gameTrajectory: [before, { ...after, gameTurn: 15 }] },
    { gameTrajectory: [{ ...before, opponent: { bodies: [bird, tiger], power: 4 } }, after] },
    { result: { reason: 'Timeout' } }, { status: 'recording' }]) {
    assert.equal(turningPointAnalysis({ ...review, ...change }).detected, false);
  }
});

test('Globe credit uses the counter annotation, the specific Dragon and exact damage', () => {
  const links = [];
  const utility = new UtilityEvidence();
  const state = { localSeatId: 1, turn: { number: 13 }, battlefield: [globe], stack: [] };
  utility.capture({ annotations: [{ type: ['AnnotationType_CounterAdded'], affectorId: 14,
    affectedIds: [13], counter_type: 1, transaction_amount: 1 }] }, state, {
    priorIds: new Map(), card: () => dragon, zone: () => 'ZoneType_Battlefield', number: (a, k) => a[k],
    record: (kind, source, target, extra) => links.push({ kind, source, target, turn: 13, stateId: 1, ...extra })
  });
  const hit = { kind: 'assistedDamage', turn: 13, stateId: 2, source: card('Piercing Exhale', 20),
    target: dragon, victim: card('Jeskai Brushmaster', 21, 2), amount: 4, toughness: 4 };
  assert.equal(counterSupport(links, hit).source.name, 'Dragonstorm Globe');
  for (const change of [{ toughness: 3 }, { target: { ...dragon, instanceId: 22 } }, { turn: 12 }, { stateId: 1 }]) {
    assert.equal(counterSupport(links, { ...hit, ...change }), null);
  }
  const pg = analyzePostGameReview({ ...loss, links: [...links, hit], deck: { cards: [globe, dragon] } }).postGame;
  assert.ok(pg.highlights.some(h => h.supportCounter && /Globe.*Wildling.*4 damage/.test(h.text)));
  assert.ok(pg.contributions.mvp.some(c => c.name === globe.name && c.label === 'SUPPORT'));
  assert.equal(pg.contributions.damage.length, 0);
});

test('a possible bite needs main-phase priority, a legal target, an available spell and simultaneous mana', () => {
  const board = [devotee, tiger, globe, card('Island', 31), card('Frontier Bivouac', 32)];
  const state = { turn: { number: 15, prioritySeatId: 1, activeSeatId: 1, phase: 'Second main' },
    localSeatId: 1, stack: [], availableActions: [{ type: 'Cast', instanceId: 16 }], hand: [spell], battlefield: board };
  const bite = biteWindow(state, canPay);
  assert.equal(bite.amount, 3);
  const review = { ...loss, gameTrajectory: [{ gameTurn: 15, activeSeatId: 1, bite }] };
  assert.match(tacticalOptions(review, 1)[0].alternative, /Knockout.*Devotee.*3 damage.*Tiger.*deathtouch/i);
  assert.deepEqual(tacticalOptions({ ...review, links: [{ turn: 15, kind: 'cast', source: spell }] }, 1), []);
  for (const change of [{ stack: [spell] }, { availableActions: [] }, { turn: { ...state.turn, prioritySeatId: 2 } },
    { battlefield: board.map(c => c === globe ? { ...c, tapped: true } : c) },
    { battlefield: board.map(c => c === tiger ? { ...c, rulesText: 'Ward {2}' } : c) },
    { battlefield: board.map(c => c === devotee ? { ...c, rulesText: '' } : c) }]) {
    assert.ok(!biteWindow({ ...state, ...change }, canPay));
  }
});

test('a survival option must match actual unblocked damage and two distinct legal assignments', () => {
  const attackers = [card('Fleeting Effigy', 40, 2), card('Iceridge Serpent', 41, 2), tiger, other, bird];
  const blockers = ['Ainok Wayfarer', 'Sibsig Appraiser'].map(name => ({ name, legal: [40, 41, 10, 11] }));
  const window = { attackers, blockers, instants: [card('Caustic Exhale', 42)], sources: [globe, card('Swamp', 43)] };
  const damageEvents = attackers.map(c => ({ turn: 18, sourceCard: c, amount: c.power, combatDamage: true, affectedIds: [1] }));
  const review = (w, hits = damageEvents) => ({ ...loss, damageEvents: hits, defenses: [{ turn: 18, life: 5, option: defenseWindow(w, canPay) }] });
  const [moment] = tacticalOptions(review(window), 1);
  assert.match(moment.text, /12 unblocked/);
  assert.match(moment.alternative, /Exhale on Iceridge Serpent.*Fleeting Effigy.*Iridescent Tiger.*4 damage and 1 life/);
  assert.deepEqual(tacticalOptions(review(window, damageEvents.slice(1)), 1), []);
  for (const patch of [{ sources: [globe] }, { instants: [] }, { blockers: blockers.map(b => ({ ...b, legal: [10] })) },
    { attackers: attackers.map(c => c === other ? { ...c, rulesText: 'Trample' } : c) }]) {
    assert.deepEqual(tacticalOptions(review({ ...window, ...patch }), 1), []);
  }
});

test('a near match repairs a stale default while preserving explicit choices and the registered list', () => {
  const shared = [{ name: 'Shared', quantity: 19 }];
  const lands = [{ name: 'Island', quantity: 6 }, { name: 'Forest', quantity: 6 }, { name: 'Swamp', quantity: 5 }];
  const sultai = { available: true, id: 'sultai', name: 'Sultai', mainDeck: [...shared, { name: 'Sultai Devotee', quantity: 3 },
    { name: 'Embermouth Sentinel' }], lands };
  const simic = { ...sultai, id: 'simic', name: 'Simic', lands: [{ name: 'Island', quantity: 9 }, { name: 'Forest', quantity: 8 }] };
  const deck = { total: 40, source: 'Arena course deck', name: 'Simic', cards: [...sultai.mainDeck.slice(0, 2), { name: 'Boulderborn Dragon' }],
    lands: [{ name: 'Island', quantity: 7 }, { name: 'Forest', quantity: 5 }, lands[2]], modeledBuild: modelSnapshot(simic) };
  const main = [...deck.cards, ...deck.lands];
  assert.equal(registeredBuild(main, [simic, sultai]), sultai);
  assert.equal(registeredBuild(main, [simic]), null);
  assert.equal(registeredBuild(main, [sultai, { ...sultai, id: 'tie' }]), null);
  assert.equal(registeredBuild(main, [simic, sultai], 'simic'), simic);
  const review = { ...loss, draftId: 'test', captureVersion: 19, deck };
  const repaired = replayDeck(review, [], [simic, sultai]);
  assert.equal(repaired.name, 'Sultai');
  assert.equal(deckFingerprint(repaired), deckFingerprint(deck));
  assert.equal(replayDeck({ ...review, deck: { ...deck, explicitSelection: true } }, [], [sultai]).name, 'Simic');
  const pg = analyzePostGameReview({ ...review, deck: repaired }).postGame;
  assert.equal(pg.buildDeviation.added[0].name, 'Boulderborn Dragon');
  assert.doesNotMatch(pg.verdict.action, /Boulderborn Dragon|Embermouth Sentinel/);
});
