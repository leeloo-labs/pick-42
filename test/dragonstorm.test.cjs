'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { catalog, profile } = require('../src/draft/ratings/index.cjs');
const { analyzePoolSynergy, castingValue, inferDraftLane, manaProfile, manaValue, scoreDraftPack } = require('../src/draft/blend-engine.cjs');
const { buildLimitedDecks, canPlay, landColors } = require('../src/draft/deck-builder.cjs');
const { castingProblem } = require('../src/draft/game-review.cjs');

const data = Object.values(catalog());
const card = name => {
  const found = data.find(c => c.name === name);
  assert.ok(found, name);
  return found;
};
const opts = { setCode: 'TDM', format: 'Quick Draft', seventeenLands: profile('tdm').slots.premier.data };
const temur = ['U', 'R', 'G'];
const lock = { colors: ['U', 'R'], mode: 'lock-no-splash', label: 'Izzet', status: 'locked', confidence: 100 };
const rank = (names, lane, pool = [], overrides = {}) => scoreDraftPack({
  ...opts, cards: names.map(card), pool, lane, packNumber: 3, pickNumber: 4, ...overrides
});

test('TDM needs real clan colors and fixing, and manual policies remain authoritative', () => {
  for (const [label, key] of Object.entries({ Abzan: 'WBG', Jeskai: 'WUR', Mardu: 'WBR', Sultai: 'UBG', Temur: 'URG' })) {
    const colors = [...key];
    const pool = colors.flatMap(color => Array(4).fill({ name: color, manaCost: '{' + color + '}', typeLine: 'Creature' }));
    pool.push({ name: 'Anchor', manaCost: colors.map(c => '{' + c + '}').join(''), typeLine: 'Instant' });
    assert.equal(inferDraftLane({ ...opts, pool }).colors.length, 2);
    pool.push(card('Dragonstorm Globe'), card('Dragonstorm Globe'));
    const options = { ...opts, pool, packNumber: 2 };
    const lane = inferDraftLane(options);
    assert.equal(lane.label, label);
    assert.equal(lane.status, 'committed');
    assert.deepEqual(lane.colors, colors);
    assert.equal(lane.baseColors.length, 2);
    assert.deepEqual(inferDraftLane({ ...options, preference: lock }).colors, lock.colors);
    assert.equal(inferDraftLane({ ...options, preference: { mode: 'stay-open' } }).status, 'open');
    assert.equal(inferDraftLane({ ...options, setCode: 'WOE' }).colors.length, 2);
  }
});

test('generic hybrid discounts preserve six printed mana and require distinct sources in a game', () => {
  const beast = card('Temur Tawnyback');
  assert.equal(manaValue(beast.manaCost), 6);
  assert.deepEqual(manaProfile(beast).fixedColors, []);
  for (const [i, cost] of [6, 5, 4, 3].entries()) assert.equal(castingValue(beast, temur.slice(0, i)), cost);
  assert.equal(castingValue(card("Rakshasa's Bargain"), temur), 4);
  assert.ok(canPlay(beast, ['U']));
  assert.ok(!canPlay(card('Dragonback Assault'), lock.colors));
  const lands = ['Thornwood Falls', 'Mountain', 'Mountain'].map(card);
  assert.equal(castingProblem(beast, lands, {}).manaValue, 4);
  assert.equal(castingProblem(beast, [...lands, card('Mountain')], {}), null);
  assert.equal(castingProblem(beast, ['Forest', 'Island', 'Mountain'].map(card), {}), null);
  const [bargain] = rank(["Rakshasa's Bargain"], { ...lock, colors: temur });
  assert.equal(bargain.pickOutlook, null);
  assert.match(bargain.reasons.join(), /as little as 4 mana/);
});

test('payable Omen faces adjust context only and remain scoped to Dragonstorm', () => {
  const names = ['Whirlwing Stormbrood'];
  const [off] = rank(names, lock);
  const [on] = rank(names, { ...lock, colors: temur });
  assert.equal(on.dataScore, off.dataScore);
  assert.match(on.reasons.join(), /Dynamic Soar/);
  assert.doesNotMatch(off.reasons.join(), /Dynamic Soar/);
  assert.doesNotMatch(rank(names, { ...lock, colors: temur }, [], { setCode: 'WOE' })[0].reasons.join(), /Dynamic Soar/);
  assert.ok(on.adjustments.modes > 0);
});

test('Forecaster and Globe use actual targets, and Dragonologist can find spells without Dragons', () => {
  const synergy = (name, pool) => analyzePoolSynergy(card(name), pool.map(card), opts);
  const tutor = 'Dragonstorm Forecaster';
  const globe = 'Dragonstorm Globe';
  assert.equal(synergy('Dragonologist', []).score, 0);
  assert.ok(synergy('Dragonologist', ['Dispelling Exhale']).score > 0);
  assert.equal(synergy(tutor, ['Dirgur Island Dragon']).score, 0);
  assert.ok(synergy(tutor, [globe, 'Boulderborn Dragon']).score > synergy(tutor, [globe]).score);
  assert.ok(synergy('Boulderborn Dragon', [tutor]).score > 0);
  assert.ok(synergy(globe, ['Dragonback Assault']).score > 0);
  assert.ok(synergy('Dragonback Assault', [globe]).score > 0);
  assert.ok(synergy(globe, Array(8).fill('Dirgur Island Dragon').concat(tutor)).score <= 8);
});

// Card identities only, with a two-color alternative and three drafted duals.
const pool = [
  'Dragonologist', 'Whirlwing Stormbrood', 'Dragonstorm Globe', 'Lie in Wait', 'Dispelling Exhale',
  'Dispelling Exhale', 'Thornwood Falls', 'Dirgur Island Dragon', 'Temur Tawnyback', 'Humbling Elder',
  'Dirgur Island Dragon', 'Focus the Mind', 'Monastery Messenger', 'Heritage Reclamation',
  'Dragonback Assault', 'Glacial Dragonhunt', 'Temur Tawnyback', 'Runescale Stormbrood', 'Dragonstorm Forecaster',
  'Swiftwater Cliffs', 'Veteran Ice Climber', 'Spectral Denial', 'Shock Brigade', 'Agent of Kotis',
  'Snowmelt Stag', 'Humbling Elder', 'Ringing Strike Mastery', 'Unending Whisper',
  'Meticulous Artisan', 'Rugged Highlands', 'Equilibrium Adept', 'Dragonstorm Globe', "Sarkhan's Resolve",
  'Rescue Leopard', 'Piercing Exhale', 'Boulderborn Dragon', "Roamer's Routine", "Rakshasa's Bargain",
  'Agent of Kotis', 'Dragonstorm Forecaster', 'Seize Opportunity', "Sarkhan's Resolve"
].map(card);

test('supported Temur pivot, dual and hybrid picks stop receiving off-lane penalties', () => {
  const [assault] = rank(['Dragonback Assault'], undefined, pool.slice(0, 14), { packNumber: 2, pickNumber: 1 });
  assert.equal(assault.pickOutlook, null);
  assert.match(assault.reasons.join(), /Temur option/);
  const choices = rank(['Temur Tawnyback', 'Rugged Highlands', "Rakshasa's Bargain"], undefined, pool.slice(0, 29));
  for (const pick of choices) {
    assert.equal(pick.draftLane.label, 'Temur');
    assert.equal(pick.pickOutlook, null);
    assert.ok(pick.adjustments.color >= 0);
  }
  assert.ok(choices.find(c => c.name === 'Rugged Highlands').adjustments.fixing > 1);
});

test('the top rated stable TDM list is first with actual land sources, payable faces and no fourth color', () => {
  const [best, second] = buildLimitedDecks({ ...opts, pool, preferredLane: inferDraftLane({ ...opts, pool }) });
  assert.equal(best.name, 'Temur');
  assert.ok(best.score > second.score);
  assert.deepEqual(best.splashColors, []);
  assert.equal(best.summary.total, 40);
  assert.match(best.gamePlan, /Dragons/);
  assert.deepEqual(best.mana.warnings, []);
  assert.equal(best.lands.filter(c => !c.basic).length, 3);
  assert.equal(Object.values(best.mana.sources).reduce((a, b) => a + b), 20);
  assert.ok(best.mainDeck.some(c => c.name === 'Dragonback Assault'));
  assert.equal(best.mainDeck.find(c => c.name === 'Temur Tawnyback').castingValue, 3);
  assert.ok(best.mainDeck.every(c => canPlay(c, temur)));
  assert.deepEqual(landColors({ typeLine: 'Land', rulesText: '{T}: Add {G}, {U}, or {R}.' }), ['G', 'U', 'R']);
  const locked = buildLimitedDecks({ ...opts, pool, preferredLane: lock });
  assert.equal(locked[0].name, 'Izzet');
  assert.ok(locked.every(b => b.colors.length <= 2));
});
