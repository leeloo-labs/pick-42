'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildLimitedDecks, cardRoles } = require('../src/draft/deck-builder.cjs');
const { analyzeCardRole } = require('../src/draft/blend-engine.cjs');
const { catalog, profile } = require('../src/draft/ratings/index.cjs');

const cards = catalog();
const izzet = { colors: ['U', 'R'], label: 'Izzet' };
const quantity = (list, name) => list.find(c => c.name === name)?.quantity || 0;
const body = (i, rulesText = '') => ({ name: 'Body ' + i, typeLine: 'Creature', manaCost: '{1}{R}', printedPower: '2', rulesText });
const rating = (c, rate = 55) => ({ name: c.name, gihWinRate: rate, gamesInHand: 10000 });
const build = (pool, opts = {}) => buildLimitedDecks({ pool, preferredLane: izzet, ...opts })[0];

// Card identities and quantities only. Exercise the ordinary offline path
// with bundled ratings, independent of local Arena and imported CSVs.
test('WOE spells deck compares complete plans and keeps removal, cast triggers and two draw spells', () => {
  const pool = [
    86757, 86852, 86856, 86746, 86856, 86743, 86855, 86762, 86750, 86851, 86859, 86834, 86898, 86840,
    86746, 86855, 86970, 86987, 86857, 86831, 86862, 86828, 86748, 86834, 86747, 86750, 86737, 86859,
    86757, 86830, 86746, 86823, 87053, 86725, 86849, 86729, 86818, 86818, 86737, 86747, 86698, 86763
  ].map(id => cards[id]);
  const deck = build(pool, { setCode: 'WOE', format: 'Player Draft', seventeenLands: profile('woe').slots.premier.data });
  assert.equal(deck.summary.total, 40);
  assert.equal(deck.evidence.kind, 'partial');
  assert.match(deck.gamePlan, /11 instants and sorceries/);
  assert.equal(deck.summary.creatures, 12);
  assert.equal(deck.summary.interaction, 7);
  for (const name of ['Unruly Catapult', 'Into the Fae Court', 'Sleep-Cursed Faerie']) {
    assert.equal(quantity(deck.mainDeck, name), 2, name);
  }
  assert.equal(quantity(deck.mainDeck, 'Twisted Fealty'), 0);
  assert.match(deck.cuts.find(c => c.name === 'Twisted Fealty').reasons.join(), /0 creature sacrifice outlets/);
  const song = deck.mainDeck.find(c => c.name === 'Song of Totentanz');
  assert.ok(song.roles.makesBody && !song.roles.combatTrick);
  assert.match(song.reasons.join(), /celebration/);
  const firebolt = deck.mainDeck.find(c => c.name === 'Frantic Firebolt');
  assert.ok(firebolt.roles.interaction && !firebolt.roles.premiumRemoval);
  assert.match(firebolt.reasons.join(), /15 other cards/);
  const catapult = deck.mainDeck.find(c => c.name === 'Unruly Catapult');
  assert.match(catapult.reasons.join(), /4 on-color Adventures/);
  const prowler = [...deck.mainDeck, ...deck.cuts].find(c => c.name === 'Stormkeld Prowler');
  const bigSpells = deck.mainDeck.filter(c => c.manaValue >= 5).reduce((n, c) => n + c.quantity, 0);
  assert.ok(prowler.construction.plan > 0);
  assert.ok(prowler.reasons.join().includes(bigSpells + ' other cards with mana value 5 or greater'));
  assert.equal(deck.mainDeck.find(c => c.name === 'Twining Twins').roles.playableAdventure, false);
  const inn = deck.lands.find(c => c.name === 'Edgewall Inn');
  assert.match(inn.reasons.join(), /5 Adventure cards/);
  assert.deepEqual(deck.lands.map(c => c.quantity), [8, 8, 1]);
  assert.equal(quantity(deck.excluded, 'Edgewall Inn'), 0);
});

test('variable damage distinguishes creature interaction from face damage and cast triggers from combat tricks', () => {
  assert.equal(analyzeCardRole(cards[86828]).kind, 'damage-removal');
  assert.equal(cardRoles({ rulesText: 'This deals X damage to target player.' }).interaction, false);
  assert.equal(cardRoles(cards[86725]).combatTrick, false);
  assert.equal(cardRoles({ typeLine: 'Instant', rulesText: 'Target creature gets +2/+2 until end of turn.' }).combatTrick, true);
});

test('temporary control competes on attack pressure or actual outlets and excludes defenders and off-color cards', () => {
  const theft = cards[86856];
  function scenario(attackers, outlets) {
    const creatures = Array.from({ length: 14 }, (_, i) => body(i, i < attackers ? '' :
      i < attackers + outlets ? 'Defender\nSacrifice another creature: Draw a card.' :
      'Defender\nSacrifice an artifact or land: Draw a card.'));
    const pool = [...creatures, theft, { ...body('off', 'Sacrifice a creature: Draw a card.'), manaCost: '{B}' },
      ...Array.from({ length: 9 }, (_, i) => ({ name: 'Spell ' + i, manaCost: '{2}{U}', typeLine: 'Sorcery' }))];
    return build(pool, { seventeenLands: pool.map(c => rating(c, c === theft ? 57 : 55)) });
  }
  const slow = scenario(0, 0);
  const pressure = scenario(8, 0);
  const sacrifice = scenario(0, 2);
  const cut = slow.cuts.find(c => c.name === theft.name);
  assert.ok(cut.construction.plan < 0);
  assert.match(cut.reasons.join(), /0 early attackers · 0 creature sacrifice outlets/);
  for (const deck of [pressure, sacrifice]) {
    const played = deck.mainDeck.find(c => c.name === theft.name);
    assert.equal(played.sourceValue, cut.sourceValue);
    assert.equal(played.construction.plan, 0);
  }
  assert.match(pressure.gamePlan, /Early pressure/);
  assert.match(sacrifice.gamePlan, /Temporary control/);
});

test('a lone payoff cannot lower the creature floor and cut Adventures cannot justify a tapped land', () => {
  const pool = [cards[86859], cards[86987], cards[86818], cards[86831], cards[86857], ...Array.from({ length: 14 }, (_, i) => body(i)),
    ...Array.from({ length: 12 }, (_, i) => ({ name: 'Bolt ' + i, typeLine: 'Instant', manaCost: '{R}', rulesText: 'Deal 3 damage to target creature.' }))];
  const deck = build(pool, { setCode: 'WOE', seventeenLands: pool.map(c => rating(c, /Giant/.test(c.typeLine) ? 43 : 55)) });
  assert.equal(deck.summary.creatures, 14);
  assert.ok(deck.cuts.some(c => c.roles.adventure));
  assert.doesNotMatch(deck.gamePlan || '', /Spells/);
  assert.equal(quantity(deck.lands, 'Edgewall Inn'), 0);
  assert.equal(quantity(deck.excluded, 'Edgewall Inn'), 1);
});

test('the spell plan must beat a stronger creature build even with enough triggers in the pool', () => {
  const creatures = Array.from({ length: 16 }, (_, i) => body(i));
  const pool = [...creatures, cards[86859], cards[86725],
    ...Array.from({ length: 12 }, (_, i) => ({ name: 'Bolt ' + i, typeLine: 'Instant', manaCost: '{R}', rulesText: 'Deal 3 damage to target creature.' }))];
  const deck = build(pool, { setCode: 'WOE', seventeenLands: pool.map(c => rating(c, creatures.includes(c) ? 62 : 51)) });
  assert.ok(deck.summary.creatures >= 14);
  assert.doesNotMatch(deck.gamePlan || '', /Spells/);
});

test('Adventure spells count only with matching face evidence and colors, including creature sacrifice', () => {
  const pool = [cards[86932], cards[86970], cards[86725], ...Array.from({ length: 21 }, (_, i) => body(i))];
  const rakdos = build(pool, { setCode: 'woe', preferredLane: { colors: ['B', 'R'] } });
  assert.ok(rakdos.mainDeck.find(c => c.name === 'Callous Sell-Sword').roles.outlet);
  const other = build(pool, { setCode: 'OTHER' });
  assert.equal(other.mainDeck.find(c => c.name === 'Aquatic Alchemist').roles.adventure, false);
});
