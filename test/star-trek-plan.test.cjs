'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzePoolSynergy, manaProfile, recommendPickTwoPair, scoreDraftPack } = require('../src/draft/blend-engine.cjs');
const { allocateLands, buildLimitedDecks } = require('../src/draft/deck-builder.cjs');
const { catalog, profile } = require('../src/draft/ratings/index.cjs');
const { planetActivation } = require('../src/draft/star-trek.cjs');

const cards = catalog();
const get = id => cards[id];
const lane = { colors: ['B', 'G'], label: 'Golgari', mode: 'auto', status: 'committed', confidence: 95 };
const options = { format: 'Pick Two Draft', setCode: 'TRK', seventeenLands: profile('trk').slots['pick-two'].data };
const synergy = (id, ids, setCode = 'TRK') => analyzePoolSynergy(get(id), ids.map(get), { setCode, colors: lane.colors });
const quantity = (list, id) => list.find(c => c.name === get(id).name)?.quantity || 0;
// Card identities only. The second source below is flat synthetic data.
const pool = [
  106809, 106701, 106673, 106684, 106802, 106684, 106772, 106793, 106780, 106877, 106766, 106847, 106823, 106903,
  106826, 106806, 106784, 106879, 106790, 106710, 106843, 106780, 106768, 106787, 106619, 106775, 106697, 106658,
  106704, 106832, 106787, 106789, 106776, 106806, 106759, 106700, 106851, 106748, 106836, 106827, 106579, 106663
].map(get);

test('Beam me up links cheap entry effects, graveyard exits and extra landfall in both directions', () => {
  const partners = [106704, 106684, 106684, 106832, 106673, 106802, 106806];
  const fit = synergy(106775, partners);
  const details = fit.reasons.map(r => r.detail).join();
  assert.match(details, /Beam me up can reuse Salt Vampire/);
  assert.match(details, /Vash.*Blastoneuron/);
  assert.match(details, /landfall.*Xindi.*Booker/);
  assert.equal(fit.score, 8);
  assert.equal(synergy(106775, []).score, 0);
  assert.equal(synergy(106775, partners, 'WOE').score, 0);
  for (const id of new Set(partners)) assert.ok(synergy(id, [106775]).score > 0, get(id).name);
  const rank = (pool, colors) => scoreDraftPack({ ...options, lane: { ...lane, colors }, pool, cards: [get(106775)] })[0];
  const supported = rank(partners.map(get), lane.colors);
  const unsupported = rank(partners.map(get), ['B', 'U']);
  assert.ok(supported.adjustments.synergy > 0);
  assert.equal(unsupported.adjustments.synergy, 0);
  assert.equal(supported.dataScore, unsupported.dataScore);
});

test('flash protection needs supported engines and counts each name once', () => {
  assert.equal(synergy(106789, [106832, 106806]).score, 0);
  const engines = [106832, 106826, 106806, 106673, 106701];
  const fit = synergy(106789, engines);
  assert.match(fit.reasons.map(r => r.detail).join(), /protects Vash.*Nog.*Booker.*Blastoneuron/);
  assert.equal(synergy(106789, [...engines, 106806]).score, fit.score);
  assert.ok(synergy(106789, [...engines, 106789]).score < fit.score);
  assert.equal(synergy(106780, engines).score, 0);
  assert.equal(synergy(106789, engines, 'TDM').score, 0);
});

test('an Anomaly needs its activation color and never supplies the quoted Planet mana directly', () => {
  const temporal = get(106879);
  const grouped = { ...temporal, rulesText: temporal.rulesText.replace('{3}{G}', '{3oG}') };
  for (const card of [temporal, grouped]) {
    assert.equal(planetActivation(card), 'G');
    assert.deepEqual(manaProfile(card).colors, []);
  }
  const args = { ...options, pool: pool.slice(0, 16), packNumber: 2, pickNumber: 2, lane,
    cards: [grouped, get(106877), get(106784)] };
  const recommendations = scoreDraftPack(args);
  const [on, off] = args.cards.map(card => recommendations.find(c => c.name === card.name));
  assert.equal(on.adjustments.fixing, 0);
  assert.match(on.reasons.join(), /replay.*Nog/);
  assert.equal(off.adjustments.synergy, 0);
  assert.match(off.reasons.join(), /activation needs W/);
  assert.equal(off.draftLane.classification, 'off-lane');
  const pair = recommendPickTwoPair({ ...args, recommendations });
  assert.deepEqual(new Set([pair.first.name, pair.second.name]), new Set([temporal.name, get(106784).name]));
});

test('the deck plan follows the final 23 and keeps utility separate from green sources', () => {
  const [deck] = buildLimitedDecks({ ...options, preferredLane: lane, pool,
    untapped: pool.map(c => ({ name: c.name, inHandWinRate: 55, games: 2000 })) });
  assert.equal(deck.name, 'Golgari');
  assert.equal(deck.summary.total, 40);
  assert.match(deck.gamePlan, /Graveyard value.*Beam me up.*Landfall/);
  for (const id of [106789, 106775, 106700, 106759, 106832, 106704]) assert.equal(quantity(deck.mainDeck, id), 1, get(id).name);
  assert.equal(quantity(deck.mainDeck, 106806), 2);
  assert.equal(quantity(deck.lands, 106879), 1);
  assert.equal(quantity(deck.lands, 106877), 0);
  assert.equal(quantity(deck.excluded, 106879), 0);
  assert.deepEqual(deck.mana.sources, { B: 8, G: 8 });
  assert.equal(deck.mana.targets.G, 9);
  assert.match(deck.mana.warnings.join(), /8 G sources/);
  const selected = deck.mainDeck.flatMap(c => Array.from({ length: c.quantity }, () => ({ ...c, quantity: 1 })));
  const mana = (spells, colors = ['B', 'G']) => allocateLands(spells, [get(106879), get(106879), get(106877)],
    { colors, splashColors: colors.slice(2) }, 17);
  assert.equal(quantity(mana(selected).lands, 106879), 1);
  const noFrontier = selected.filter(c => c.name !== get(106775).name);
  assert.equal(quantity(mana(noFrontier).lands, 106879), 0);
  assert.equal(quantity(mana([...selected, { ...get(106802), manaCost: '{G}{G}', manaValue: 2, roles: {} }]).lands, 106879), 0);
  assert.equal(quantity(mana(selected, ['B', 'G', 'W']).lands, 106879), 0);
  assert.equal(quantity(mana(selected.filter(c => !c.roles.landfall)).lands, 106879), 0);
});
