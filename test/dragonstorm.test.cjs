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

// Card identities only. Test with the bundled profile so local imports
// and later changes to a player's decision history cannot affect this run.
const sultaiPool = [
  'Surrak, Elusive Hunter', 'Sibsig Appraiser', 'Sultai Devotee', 'Frontier Bivouac',
  'Sibsig Appraiser', 'Gurmag Nightwatch', 'Dirgur Island Dragon', 'Jungle Hollow',
  'Dragonstorm Globe', 'Heritage Reclamation', 'Rite of Renewal', 'Trade Route Envoy',
  'Krotiq Nestguard', 'Swamp', 'Roiling Dragonstorm', 'Fresh Start', 'Rainveil Rejuvenator',
  "Rakshasa's Bargain", 'Caustic Exhale', 'Piercing Exhale', 'Sultai Devotee',
  'Monastery Messenger', 'Abzan Devotee', 'Dispelling Exhale', 'Abzan Devotee',
  'Adorned Crocodile', 'Embermouth Sentinel', 'Unburied Earthcarver', 'Piercing Exhale',
  'Knockout Maneuver', 'Ainok Wayfarer', 'Lie in Wait', 'Armament Dragon', 'Blossoming Sands',
  'Sultai Devotee', 'Sagu Wildling', 'Riverwalk Technique', 'Dirgur Island Dragon',
  'Dragonstorm Globe', 'Kin-Tree Nurturer', 'Rite of Renewal', 'Boulderborn Dragon'
].map(card);
const sultai = { mode: 'auto', status: 'committed', label: 'Sultai', colors: ['U', 'B', 'G'], confidence: 95 };

test('an open base informs hybrid costs and fixing without locking the draft', () => {
  const early = (name, picks) => rank([name], undefined, sultaiPool.slice(0, picks),
    { packNumber: 1, pickNumber: picks + 1 })[0];
  assert.match(early('Sonic Shrieker', 2).reasons.join(), /no overlap/);
  assert.ok(early('Frontier Bivouac', 3).adjustments.fixing > early('Rugged Highlands', 3).adjustments.fixing);
  assert.ok(early('Sibsig Appraiser', 4).adjustments.color >= 0);
  const night = early('Gurmag Nightwatch', 5);
  assert.equal(night.draftLane.status, 'open');
  assert.equal(night.castingValue, 4);
  assert.match(night.reasons.join(), /printed value 6/);
  assert.ok(early('Temur Devotee', 5).adjustments.aggression <= 0);
});

test('a supported black pip opens Sultai without a double penalty or a manual override', () => {
  const before = sultaiPool.slice(0, 18);
  const pick = (pool, lane) => rank(['Caustic Exhale'], lane, pool, { packNumber: 2, pickNumber: 5 })[0];
  const option = pick(before);
  assert.match(option.reasons.join(), /Sultai option.*1 matching land and 2 later fixers/);
  assert.equal(option.adjustments.lane, 0);
  assert.equal(option.adjustments.color, 0);
  assert.equal(option.pickOutlook, null);
  const locked = pick(before, { ...lock, colors: ['U', 'G'], label: 'Simic' });
  assert.equal(locked.dataScore, option.dataScore);
  assert.equal(locked.pickOutlook.kind, 'likely-sideboard');
  const thin = before.filter(c => !['Dragonstorm Globe', 'Jungle Hollow'].includes(c.name));
  thin.push(card('Abzan Devotee'));
  assert.doesNotMatch(pick(thin, { ...sultai, colors: ['U', 'G'], label: 'Simic' }).reasons.join(), /Sultai option/);
  assert.equal(inferDraftLane({ ...opts, pool: before, packNumber: 2 }).label, 'Simic');
  const lane = inferDraftLane({ ...opts, pool: sultaiPool.slice(0, 19), packNumber: 2, pickNumber: 6 });
  assert.equal(lane.label, 'Sultai');
  assert.equal(lane.status, 'leaning');
});

test('Monuments check fetch types and activation, and tapped lands can support a drafted splash', () => {
  const choices = rank(['Mardu Monument', 'Abzan Monument', 'Dirgur Island Dragon'], sultai, sultaiPool.slice(0, 37));
  const mardu = choices.find(c => c.name === 'Mardu Monument');
  assert.ok(mardu.contextualRank > choices.find(c => c.name === 'Dirgur Island Dragon').contextualRank);
  assert.ok(mardu.adjustments.fixing < choices.find(c => c.name === 'Abzan Monument').adjustments.fixing);
  assert.match(mardu.reasons.join(), /Swamp.*activation needs R\/W/);
  const compact = { ...card('Mardu Monument'), rulesText: mardu.rulesText.replace('{2}{R}{W}{B}', '{2oRoWoB}') };
  const [arena] = scoreDraftPack({ ...opts, cards: [compact], lane: sultai });
  assert.equal(arena.adjustments.fixing, mardu.adjustments.fixing);
  const sands = picks => rank(['Blossoming Sands'], sultai, sultaiPool.slice(0, picks))[0];
  assert.ok(sands(33).adjustments.fixing > sands(32).adjustments.fixing);
  assert.equal(rank(['Armament Dragon'], sultai, sultaiPool.slice(0, 32))[0].pickOutlook.kind, 'speculative');
});

test('power removal, graveyard damage and a disabling aura have distinct requirements', () => {
  const picks = rank(['Knockout Maneuver', 'Piercing Exhale', 'Lie in Wait', 'Fresh Start'], sultai,
    ['Sultai Devotee', 'Sibsig Appraiser'].map(card));
  assert.ok(picks.every(c => c.adjustments.interaction > 0));
  assert.deepEqual(picks.filter(c => /deathtouch/.test(c.reasons.join())).map(c => c.name).sort(),
    ['Knockout Maneuver', 'Piercing Exhale']);
  assert.match(picks.find(c => c.name === 'Lie in Wait').reasons.join(), /graveyard/);
  const synergy = (name, others) => analyzePoolSynergy(card(name), others.map(card), opts);
  assert.ok(synergy('Sultai Devotee', ['Piercing Exhale']).score > 0);
  assert.ok(synergy('Sibsig Appraiser', ['Lie in Wait']).score > 0);
  assert.ok(synergy('Rite of Renewal', ['Rite of Renewal']).score < 0);
  assert.ok(synergy("Dragonbroods' Relic", ['Dragonstorm Globe']).score < 0);
});

test('Sultai uses the selected damage package, keeps land deficits visible and stays at 40', () => {
  const [best, second] = buildLimitedDecks({ ...opts, pool: sultaiPool, preferredLane: sultai });
  assert.equal(best.name, 'Sultai');
  assert.equal(second.name, 'Simic');
  assert.equal(best.summary.total, 40);
  assert.equal(best.summary.lands, 17);
  assert.equal(best.mainDeck.find(c => c.name === 'Sultai Devotee').quantity, 3);
  assert.match(best.gamePlan, /3 deathtouch.*3 damage spells.*graveyard for Lie in Wait/);
  assert.ok(best.summary.interaction >= 7);
  assert.equal(best.mana.sources.B, 5);
  assert.match(best.manaNote, /B 5\/6/);
  assert.match(best.constructionNotes.join(), /early mana risk/);
  assert.ok(best.mainDeck.every(c => canPlay(c, sultai.colors)));
  assert.ok(!best.mainDeck.some(c => c.name === 'Rite of Renewal' && c.quantity > 1));
});

test('a single flexible helper cannot cover both colors in the build order', () => {
  const noFilters = sultaiPool.map(c => c.name === 'Sultai Devotee' ? { ...c, rulesText: 'Deathtouch' } : c);
  const builds = buildLimitedDecks({ ...opts, pool: noFilters, preferredLane: sultai });
  const risky = builds.find(b => b.name === 'Sultai');
  assert.ok(risky.score > builds[0].score);
  assert.equal(risky.mana.warnings.length, 2);
  assert.equal(builds[0].name, 'Simic');
  assert.deepEqual(builds[0].mana.warnings, []);
});
