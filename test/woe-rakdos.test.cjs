'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { catalog, profile } = require('../src/draft/ratings/index.cjs');
const { analyzePoolSynergy, inferDraftLane, laneThemeLabel, manaProfile, scoreDraftPack } = require('../src/draft/blend-engine.cjs');
const { createArchetypeDeck } = require('../src/draft/archetype-corpus.cjs');
const { allocateLands, buildLimitedDecks } = require('../src/draft/deck-builder.cjs');
const { recipePlan } = require('../src/draft/recipe-queue.js');

const cards = catalog();
const get = id => cards[id];
const options = { setCode: 'WOE', format: 'Player Draft', seventeenLands: profile('woe').slots.premier.data };
const rakdos = { colors: ['B', 'R'], status: 'committed', confidence: 100, label: 'Rakdos Rats' };
// Card identities only. No player identifiers, logs, ratings or draft history.
const pool = [
  86855, 86845, 86841, 86808, 86823, 86791, 86829, 86802, 86859, 86986, 86828, 86800, 86851, 86711,
  86796, 86783, 86825, 86926, 86810, 86849, 86841, 86828, 86854, 86826, 87079, 86833, 86838, 86706,
  86825, 86799, 86831, 86813, 86826, 86824, 86795, 86932, 86817, 86829, 86801, 86851, 86698, 86772
].map(get);
const rank = (ids, taken, overrides) => scoreDraftPack({ ...options, cards: ids.map(get), pool: pool.slice(0, taken),
  packNumber: 1 + Math.floor(taken / 14), pickNumber: 1 + taken % 14, ...overrides });
const qty = (list, name) => list.find(c => c.name === name)?.quantity || 0;

test('a standalone opening pick beats unsupported draw and an optional Faerie bonus leaves the base counter intact', () => {
  const opening = rank([87058, 86760, 86855, 86713], 0);
  const plans = opening.find(c => c.name === 'Hatching Plans');
  const stutter = opening.find(c => c.name === 'Spell Stutter');
  assert.equal(opening[0].name, 'Torch the Tower');
  assert.equal(stutter.contextualRank, 2);
  assert.equal(stutter.adjustments.synergy, 0);
  assert.ok(stutter.adjustments.impact > 4);
  assert.ok(analyzePoolSynergy(get(86760), [get(86783)]).score > 0);
  assert.match(plans.reasons.join(), /0 cards can put this enchantment/);
  const [supported] = rank([87058], 0, { pool: [get(86855), get(86743), get(86743)] });
  assert.equal(plans.dataScore, supported.dataScore);
  assert.equal(plans.metrics.drawImpact, supported.metrics.drawImpact);
  assert.ok(plans.adjustments.impact < supported.adjustments.impact);
  assert.equal(supported.adjustments.impact, supported.metrics.drawImpactScore);
  assert.ok(supported.adjustments.synergy >= 0);
  const [grouped] = rank([87058], 0, { pool: [{ ...get(86743), quantity: 3 }] });
  assert.equal(grouped.adjustments.impact, supported.adjustments.impact);
  assert.equal(grouped.adjustments.synergy, supported.adjustments.synergy);
  const destroy = Object.values(cards).find(c => c.name === 'Break the Spell' && c.rulesText);
  assert.ok(analyzePoolSynergy(destroy, [get(87058)]).score > 0);
  const [offColor] = rank([87058], 0, { pool: [get(86855)], lane: { ...rakdos, colors: ['U', 'B'] } });
  assert.equal(offColor.adjustments.synergy, plans.adjustments.synergy);
});

test('opening draw bonuses account for cost and color continuity without changing raw strength or the late curve', () => {
  const opening = rank([86845, 86727, 86743, 86880], 1);
  const dragon = opening.find(c => c.name === 'Archive Dragon');
  const [later] = rank([86727], 1, { packNumber: 2, pickNumber: 2 });
  assert.equal(opening[0].name, 'Ratcatcher Trainee');
  assert.ok(opening[0].adjustments.color > 0);
  assert.ok(dragon.adjustments.impact < later.adjustments.impact);
  assert.match(dragon.reasons.join(), /reduced early at 6 mana/);
  assert.equal(dragon.dataScore, later.dataScore);
  assert.equal(dragon.metrics.drawImpactAdjusted, later.metrics.drawImpactAdjusted);
  assert.equal(later.adjustments.impact, later.metrics.drawImpactScore);
  assert.equal(rank([86845], 1, { lane: { mode: 'stay-open', status: 'open' } })[0].adjustments.color, 0);
  const [bomb] = rank([86727], 1, { seventeenLands: [{ name: dragon.name, gihWinRate: 69, gamesInHand: 9000, improvementInHand: 6 }] });
  assert.ok(bomb.score > opening[0].score);
});

test('red cards, lands and payable hybrid halves cannot choose Gruul trophies or change lane confidence', () => {
  const decks = Array.from({ length: 8 }, (_, i) => createArchetypeDeck({
    id: 'g' + i, setCode: 'WOE', format: 'PremierDraft', record: '7-1', archetype: 'Gruul',
    cards: { 'Torch the Tower': 1, 'Minecart Daredevil': 1, 'Ratcatcher Trainee': 1 }
  }));
  const args = { ...options, packNumber: 1, pickNumber: 6, archetypeCorpus: { decks } };
  const red = [...pool.slice(0, 3), get(86990), { name: 'Flexible', typeLine: 'Creature', manaCost: '{R/G}' }];
  const lane = inferDraftLane({ ...args, pool: red });
  assert.equal(lane.evidence.corpusMatch, null);
  assert.deepEqual(lane, inferDraftLane({ ...args, pool: red, archetypeCorpus: null }));
  const score = (pool, overrides = {}) => scoreDraftPack({ ...args, pool, cards: [get(86823)], ...overrides })[0];
  for (const list of [red, pool.slice(0, 3), pool.slice(0, 6)]) {
    const candidate = score(list);
    assert.equal(candidate.adjustments.archetype, 0);
    assert.equal(candidate.metrics.archetype.available, false);
  }
  assert.equal(score([...red, get(86880)]).metrics.archetype.archetype, 'Gruul');
  assert.equal(inferDraftLane({ ...args, pool: [...red, get(86880)] }).evidence.corpusMatch, 'Gruul');
  const gruul = { ...rakdos, colors: ['R', 'G'], label: 'Gruul' };
  assert.equal(score(red, { lane: { ...gruul, mode: 'auto' } }).metrics.archetype.available, false);
  assert.equal(score(red, { lane: { ...gruul, status: 'locked', mode: 'lock-no-splash' } }).metrics.archetype.archetype, 'Gruul');
  assert.equal(score([...red, get(86880)], { lane: rakdos }).adjustments.archetype, 0);
});

test('Rat sources include a payable Adventure exactly once and support reciprocal combat and token death payoffs', () => {
  const ratter = get(86854), trainee = get(86845), witch = get(86810);
  const context = { setCode: 'WOE', colors: ['B', 'R'] };
  assert.ok(analyzePoolSynergy(trainee, [ratter], context).score > 0);
  assert.ok(analyzePoolSynergy(ratter, [trainee], context).score > 0);
  assert.ok(analyzePoolSynergy(ratter, [trainee], { ...context, setCode: 'OTHER' }).score < 0);
  assert.ok(analyzePoolSynergy(ratter, [trainee], { ...context, colors: ['B', 'U'] }).score < 0);
  assert.equal(laneThemeLabel('Rakdos', context.colors, [trainee, witch], 'WOE'), 'Rakdos Rats');
  assert.equal(laneThemeLabel('Rakdos', context.colors, [trainee, witch], 'TRK'), 'Rakdos');
  const sources = [trainee, get(86813), get(86829), get(86926), { ...get(86813), typeLine: 'Sorcery', rulesText: 'Each opponent creates a 1/1 Rat creature token.' }];
  const synergy = analyzePoolSynergy(ratter, sources, context);
  assert.match(synergy.reasons[0].detail, /4 Rat sources/);
  assert.match(rank([86810], 18)[0].reasons.join(), /3 Rat sources/);
  assert.match(rank([86932], 35)[0].reasons.join(), /token deaths count/);
  assert.doesNotMatch(rank([86926], 17)[0].reasons.join(), /token deaths count/);
  assert.match(rank([86829], 6)[0].reasons.join(), /extra attackers/);
});

test('a supported wide attack raises a cheap Rat payoff and recognizes celebration and redundant pumps', () => {
  const choices = rank([86862, 86854], 22);
  assert.equal(choices[0].name, 'Tattered Ratter');
  assert.equal(choices[0].rawRank, 2);
  assert.match(choices[0].highlight, /4 Rat sources/);
  assert.match(choices[0].reasons.join(), /go wide/);
  const late = rank([86833, 86829], 25);
  const guest = late.find(c => c.name === 'Grand Ball Guest');
  const second = late.find(c => c.name === 'Gnawing Crescendo');
  assert.match(guest.reasons.join(), /enable celebration/);
  assert.match(second.reasons.join(), /another team pump/);
  assert.ok(guest.adjustments.curve > 0 && second.adjustments.curve < 0);
  const decks = Array.from({ length: 6 }, (_, i) => createArchetypeDeck({
    id: 'rats' + i, setCode: 'WOE', format: 'PremierDraft', record: '7-2', archetype: 'Rakdos',
    cards: { 'Ratcatcher Trainee': 1, 'Tattered Ratter': 1, 'Grand Ball Guest': 1, 'Gnawing Crescendo': 1 }
  }));
  const [supported] = rank([86833, 86829], 25, { archetypeCorpus: { decks } });
  assert.equal(supported.name, guest.name);
  assert.equal(supported.dataScore, guest.dataScore);
  const [unsupported] = rank([86854], 22, { pool: pool.slice(0, 1), lane: rakdos });
  assert.ok(unsupported.adjustments.synergy < 0);
  assert.doesNotMatch(unsupported.reasons.join(), /go wide/);
});

test('the final Rakdos list competes on actual attackers and includes one scry land with a visible black shortfall', () => {
  const preferredLane = inferDraftLane({ ...options, pool, packNumber: 3, pickNumber: 14 });
  const builds = buildLimitedDecks({ ...options, pool, preferredLane });
  assert.deepEqual(builds.map(b => b.name), ['Rakdos Rats', 'Mono-Red']);
  const [deck, other] = builds;
  assert.match(deck.gamePlan, /Go wide · 8 early attackers.*8 Rat makers/);
  assert.equal(deck.summary.total, 40);
  assert.equal(deck.summary.creatures, 15);
  assert.equal(deck.summary.averageManaValue, 2.48);
  assert.equal(qty(deck.mainDeck, 'Embereth Veteran'), 2);
  assert.equal(qty(deck.mainDeck, 'Gnawing Crescendo'), 1);
  for (const name of ['Grand Ball Guest', 'Tattered Ratter', 'Belligerent of the Ball']) assert.equal(qty(deck.mainDeck, name), 1);
  for (const name of ['Grabby Giant', 'Shatter the Oath', 'Unruly Catapult']) assert.equal(qty(deck.mainDeck, name), 0);
  assert.match(deck.cuts.find(c => c.name === 'Unruly Catapult').reasons.join(), /defender/);
  assert.equal(qty(deck.lands, 'Crystal Grotto'), 1);
  assert.deepEqual(deck.mana.sources, { B: 8, R: 8 });
  assert.equal(deck.mana.targets.B, 9);
  assert.equal(deck.mana.warnings.length, 1);
  assert.deepEqual(other.colors, ['R']);
  assert.deepEqual(other.baseColors, ['R']);
  assert.equal(qty(other.lands, 'Plains'), 0);
  assert.ok(other.mainDeck.every(c => !/[WUBG]/.test(c.manaCost)));
  const recipe = recipePlan(deck, { pool }, 'pool');
  assert.ok(!recipe.tasks.some(t => ['Crystal Grotto', 'Embereth Veteran', 'Tattered Ratter'].includes(t.card.name)));
  assert.ok(recipe.tasks.some(t => t.card.name === 'Unruly Catapult' && t.target === 0));
});

test('the celebration line in the recommended deck needs Veteran, Guest and Totentanz together', () => {
  const { spotInteractions } = require('../src/draft/synergies/spotter.cjs');
  const builds = buildLimitedDecks({ ...options, pool, preferredLane: rakdos });
  const observe = (excludedNames = []) => spotInteractions({ draft: options, pool, builds, excludedNames });
  const key = '127-134-216';
  assert.ok(observe().builds.rakdos.deck.includes(key));
  assert.ok(!observe(['Grand Ball Guest']).pool.includes(key));
});

test('a scry filter stays colorless and needs room in the mana base', () => {
  const grotto = get(86986);
  assert.deepEqual(manaProfile(grotto).colors, []);
  const [pick] = rank([86986], 9);
  assert.match(pick.reasons.join(), /untapped scry/);
  assert.doesNotMatch(pick.reasons.join(), /partial|half supports|flexible mana fixing/);
  assert.equal(rank([86990], 30)[0].adjustments.fixing, 0);
  const pair = { colors: ['B', 'R'], splashColors: [] };
  const spell = (manaCost, manaValue, treasure = false) => ({ manaCost, manaValue, roles: { treasure } });
  const core = Array.from({ length: 21 }, (_, i) => spell(i % 2 ? '{1}{B}' : '{1}{R}', 2));
  const mana = (spells, lands = [grotto, grotto], base = pair) => allocateLands(spells, lands, base, 17);
  const light = mana([...core, spell('{2}{B}', 3), spell('{1}{R}', 2)]);
  assert.equal(qty(light.lands, 'Crystal Grotto'), 1);
  assert.deepEqual(light.sources, { B: 8, R: 8 });
  const costs = [...core, spell('{2}{B}{B}', 4), spell('{3}{B}{B}', 5)];
  assert.equal(qty(mana(costs).lands, 'Crystal Grotto'), 0);
  costs[0] = costs[2] = spell('{2}{R}', 3, true);
  assert.equal(qty(mana(costs).lands, 'Crystal Grotto'), 1);
  assert.equal(qty(mana(costs, [grotto], { colors: ['B', 'R', 'G'], splashColors: ['G'] }).lands, 'Crystal Grotto'), 0);
  costs[21] = spell('{B}{B}', 2);
  assert.equal(qty(mana(costs).lands, 'Crystal Grotto'), 0);
  costs[21] = spell('{B/U}{B/U}', 2);
  assert.equal(qty(mana(costs).lands, 'Crystal Grotto'), 0);
  assert.equal(qty(mana(core, [{ ...grotto, rulesText: 'This land enters tapped.\n' + grotto.rulesText }]).lands, 'Crystal Grotto'), 0);
  assert.deepEqual(manaProfile({ ...grotto, rulesText: 'This land enters tapped.\n' + grotto.rulesText }).colors, []);
});

test('mono lists collapse across pair searches, hybrid halves do not add a color, and gold still requires both', () => {
  const mono = Array.from({ length: 22 }, (_, i) => ({ name: 'Red ' + i, typeLine: 'Creature', manaCost: '{2}{R}' }));
  const hybrid = { name: 'Hybrid', typeLine: 'Creature', manaCost: '{B/R}' };
  const gold = { name: 'Gold', typeLine: 'Creature', manaCost: '{B}{R}' };
  for (const format of ['Player Draft', 'Pick Two Draft', 'Sealed']) {
    const ready = last => buildLimitedDecks({ pool: [...mono, last], format, preferredLane: rakdos }).filter(b => b.available);
    const only = ready(hybrid);
    assert.equal(only.length, 1, format);
    assert.equal(only[0].name, 'Mono-Red');
    assert.equal(qty(only[0].lands, 'Mountain'), 17);
    const two = ready(gold);
    assert.ok(two.some(b => b.id === 'rakdos'));
    assert.ok(two.every(b => b.colors.includes('B') && b.colors.includes('R')));
  }
});
