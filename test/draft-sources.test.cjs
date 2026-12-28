'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseSeventeenLandsCsv } = require('../src/draft/sources/seventeenlands.cjs');
const { parseUntappedCsv } = require('../src/draft/sources/untapped.cjs');
const {
  analyzeCardRole,
  analyzePoolSynergy,
  draftProgressIndex,
  evaluateColorFit,
  explicitSubtypeRequirements,
  ferociousEnablerWeight,
  inferColorContext,
  inferDraftLane,
  laneThemeLabel,
  manaProfile,
  plainLaneName,
  recommendPickTwoPair,
  scoreDraftPack
} = require('../src/draft/blend-engine.cjs');

const root = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, 'fixtures', name), 'utf8');
const catalog = JSON.parse(read('demo-draft-cards.json'));
const cards = Object.entries(catalog).map(([grpId, card]) => ({ grpId: Number(grpId), ...card }));

test('normalizes official-style 17Lands and Untapped CSV columns', () => {
  const lands = parseSeventeenLandsCsv(read('sample-17lands-hob.csv'));
  const untapped = parseUntappedCsv(read('sample-untapped-hob.csv'));

  assert.equal(lands.length, 43);
  assert.equal(untapped.length, 43);
  assert.equal(lands.find((card) => card.name === 'Fíli the Pathfinder').gihWinRate, 66);
  assert.equal(untapped.find((card) => card.name === 'Gollum, Riddle Master').inHandWinRate, 61.8);
  assert.equal(lands.find((card) => card.name === 'Gollum, Riddle Master').key, untapped.find((card) => card.name === 'Gollum, Riddle Master').key);
});

test('blends both sources and exposes philosophy adjustments', () => {
  const recommendations = scoreDraftPack({
    cards,
    seventeenLands: parseSeventeenLandsCsv(read('sample-17lands-hob.csv')),
    untapped: parseUntappedCsv(read('sample-untapped-hob.csv')),
    pool: [],
    packNumber: 1,
    pickNumber: 1
  });

  assert.equal(recommendations[0].name, 'Fíli the Pathfinder');
  assert.ok(recommendations[0].metrics.seventeenLands);
  assert.ok(recommendations[0].metrics.untapped);
  assert.ok(recommendations[0].reasons.some((reason) => reason.startsWith('17L')));
  assert.ok(Number.isFinite(recommendations[0].philosophyDelta));
});

test('blended scores ignore injected weights and are reproducible from data and pool', () => {
  const source = {
    seventeenLands: parseSeventeenLandsCsv(read('sample-17lands-hob.csv')),
    untapped: parseUntappedCsv(read('sample-untapped-hob.csv'))
  };
  const pool = [catalog['103382'], catalog['103385'], catalog['103375']];
  const args = { cards: cards.slice(0, 14), ...source, pool, packNumber: 1, pickNumber: 5 };
  const base = scoreDraftPack(args);

  assert.deepEqual(scoreDraftPack(args), base);
  const injected = scoreDraftPack({
    ...args,
    philosophy: { sourceBalance: 0, powerPriority: 0, synergyPriority: 100, cardOverrides: { [base[0].name]: -40 } }
  });
  assert.deepEqual(injected, base);
});

test('aggression and control roles both adjust scores under the contextual model', () => {
  const quickblade = {
    name: 'Quickblade', manaCost: '{1}{R}', typeLine: 'Creature — Warrior',
    rulesText: 'Haste', printedPower: '2', printedToughness: '1'
  };
  const tomekeeper = {
    name: 'Ancient Tomekeeper', manaCost: '{5}{U}', typeLine: 'Creature — Sphinx',
    rulesText: 'Flying\nWhen Ancient Tomekeeper enters, draw two cards.', printedPower: '4', printedToughness: '6'
  };
  const sources = {
    seventeenLands: [quickblade, tomekeeper].map((card) => ({ name: card.name, gihWinRate: 56, gamesInHand: 10000 })),
    untapped: [quickblade, tomekeeper].map((card) => ({ name: card.name, inHandWinRate: 56, games: 10000 }))
  };
  const ranked = scoreDraftPack({ cards: [quickblade, tomekeeper], ...sources });
  const haste = ranked.find((card) => card.name === 'Quickblade');
  const sphinx = ranked.find((card) => card.name === 'Ancient Tomekeeper');

  assert.ok(haste.adjustments.aggression >= 1);
  assert.ok(sphinx.adjustments.control >= 1);
  assert.ok(sphinx.reasons.some((reason) => reason.includes('Contextual:')));
});

test('flexible mana fixing earns a visible bonus without ranking basics', () => {
  const fixing = { name: 'Crossroads', manaCost: '', typeLine: 'Land', rulesText: 'Add {B} or {G}.' };
  const recommendation = scoreDraftPack({
    cards: [fixing],
    seventeenLands: [{ name: fixing.name, gihWinRate: 56, gamesInHand: 10000, rarity: 'uncommon' }],
    untapped: [{ name: fixing.name, inHandWinRate: 56, games: 10000 }]
  })[0];

  assert.ok(recommendation.adjustments.fixing >= 0.6);
  assert.ok(recommendation.reasons.some((reason) => reason.includes('Contextual: flexible mana fixing')));
});

test('color discipline rewards the on-lane card in a focused pool', () => {
  const source = {
    seventeenLands: parseSeventeenLandsCsv(read('sample-17lands-hob.csv')),
    untapped: parseUntappedCsv(read('sample-untapped-hob.csv'))
  };
  const pool = [catalog['103382'], catalog['103385'], catalog['103375']];
  const focusedCards = [catalog['103397'], catalog['103489']];
  const ranked = scoreDraftPack({ cards: focusedCards, ...source, pool, packNumber: 2, pickNumber: 4 });
  const party = ranked.find((card) => card.name === 'An Unexpected Party');

  assert.ok(party.adjustments.color > 0);
});

test('steers this black-centered P1P8 pool toward Wargling instead of white cards', () => {
  const pool = [
    { name: 'Pinecone Strike', manaCost: '{1}{R}', typeLine: 'Instant' },
    { name: 'Fearsome Goblin Pair', manaCost: '{2}(B/R)', typeLine: 'Creature — Goblin Soldier' },
    { name: "Bilbo's Deadly Slice", manaCost: '{1}{B}{B}', typeLine: 'Instant' },
    { name: 'Nighthowl Pursuer', manaCost: '{B}', typeLine: 'Creature — Wolf' },
    {
      name: 'The Chief Warg', manaCost: '{2}{B}{G}', typeLine: 'Legendary Creature — Wolf',
      rulesText: 'Menace\nFerocious — Whenever you attack while you control a creature with power 4 or greater, you draw a card and lose 1 life.'
    },
    { name: 'Gathering of Darkness', manaCost: '{3}{B}', typeLine: 'Sorcery' },
    { name: 'Nasty Little Rabbit', manaCost: '{G}', typeLine: 'Creature — Rabbit' }
  ];
  const cards = [
    { name: "The Mountain-king's Return", manaCost: '{2}{W}', typeLine: 'Enchantment — Saga' },
    { name: 'Magnificent End', manaCost: '{4}{W}', typeLine: 'Instant' },
    {
      name: 'Wargling', manaCost: '{1}{G}', typeLine: 'Creature — Wolf',
      rulesText: 'Ferocious — Whenever this creature attacks while you control a creature with power 4 or greater, creatures you control gain trample.'
    },
    {
      name: 'Nori, Teller of Tales', manaCost: '{1}(R/W)', typeLine: 'Legendary Creature — Dwarf Bard',
      rulesText: 'Whenever Nori attacks, target attacking creature gains first strike until end of turn.'
    }
  ];
  const sourceRows = [
    [cards[0].name, 59.3, 54.4],
    [cards[1].name, 55.3, 50.8],
    [cards[2].name, 52, 53.2],
    [cards[3].name, 55.4, 50.3]
  ];
  const recommendations = scoreDraftPack({
    cards,
    pool,
    packNumber: 1,
    pickNumber: 8,
    seventeenLands: sourceRows.map(([name, gihWinRate]) => ({ name, gihWinRate, gamesInHand: 10000 })),
    untapped: sourceRows.map(([name, , inHandWinRate]) => ({ name, inHandWinRate, games: 10000 }))
  });

  assert.equal(recommendations[0].name, 'Wargling');
  assert.deepEqual(recommendations[0].colorContext.primaryColors, ['B']);
  assert.deepEqual(recommendations[0].colorContext.secondaryColors, ['G']);
  assert.equal(recommendations[0].colorContext.classification, 'secondary');
  assert.ok(recommendations[0].adjustments.color > 3);
  assert.equal(recommendations.find((card) => card.name === 'Nori, Teller of Tales').colorContext.classification, 'new-color');
  for (const whiteCard of recommendations.filter((card) => card.manaCost.includes('{W}'))) {
    assert.equal(whiteCard.colorContext.classification, 'new-color');
    assert.ok(whiteCard.adjustments.color < -10);
    assert.ok(whiteCard.adjustments.flexibility < 0);
  }
});

test('premium removal beats an equal-data creature in this P2P3 pack and keeps impact metrics visible', () => {
  const pool = [
    { name: 'Pinecone Strike', manaCost: '{1}{R}', typeLine: 'Instant', rulesText: 'Pinecone Strike deals 3 damage to target creature.' },
    { name: 'Mirkwood', manaCost: '', typeLine: 'Land', rulesText: 'Put two +1/+1 counters on target Bear, Spider, or Wolf you control.' },
    { name: "Smaug's Fury", manaCost: '{1}{R}', typeLine: 'Instant', rulesText: 'Target creature gets +3/+0 until end of turn.' },
    { name: 'Fearsome Goblin Pair', manaCost: '{2}(B/R)', typeLine: 'Creature — Goblin Soldier', rulesText: 'When this creature dies, amass Goblins 4.', printedPower: '1' },
    { name: "Bilbo's Deadly Slice", manaCost: '{1}{B}{B}', typeLine: 'Instant', rulesText: 'Destroy target creature.' },
    { name: 'Wilderland Scrounger', manaCost: '{4}{G}', typeLine: 'Creature — Wolf', rulesText: 'Ferocious — Whenever this creature attacks while you control a creature with power 4 or greater, put a +1/+1 counter on each creature you control.', printedPower: '3' },
    { name: 'Lakeshore Apothecary', manaCost: '{1}{U}', typeLine: 'Creature — Human Cleric', printedPower: '1' },
    { name: 'Nighthowl Pursuer', manaCost: '{B}', typeLine: 'Creature — Wolf', rulesText: 'Ferocious — Whenever this creature attacks while you control a creature with power 4 or greater, this creature gets +2/+2 until end of turn.', printedPower: '1' },
    { name: 'Elven Raft-Steerer', manaCost: '{2}{U}', typeLine: 'Creature — Elf Pilot', printedPower: '3' },
    { name: 'The Chief Warg', manaCost: '{2}{B}{G}', typeLine: 'Legendary Creature — Wolf', rulesText: 'Ferocious — Whenever you attack while you control a creature with power 4 or greater, draw a card.', printedPower: '3' },
    { name: 'Gathering of Darkness', manaCost: '{3}{B}', typeLine: 'Sorcery' },
    { name: 'Nasty Little Rabbit', manaCost: '{G}', typeLine: 'Creature — Rabbit', rulesText: 'Ferocious — At the beginning of combat, if you control a creature with power 4 or greater, put a +1/+1 counter on this creature.', printedPower: '1' },
    { name: 'Wargling', manaCost: '{1}{G}', typeLine: 'Creature — Wolf', rulesText: 'Ferocious — Whenever this creature attacks while you control a creature with power 4 or greater, creatures you control gain trample.', printedPower: '2' },
    { name: 'Burn, Burn, Tree and Fern', manaCost: '{3}{R}', typeLine: 'Enchantment — Saga' },
    { name: 'Stir Up Trouble', manaCost: '{B}', typeLine: 'Sorcery', rulesText: 'As an additional cost to cast this spell, sacrifice an artifact or creature or pay {4}. Destroy target creature.' }
  ];
  const cards = [
    { name: 'Ravening Warg', manaCost: '{1}{B}', typeLine: 'Creature — Wolf', rulesText: 'Deathtouch\nFerocious — Whenever this creature attacks while you control a creature with power 4 or greater, you gain 2 life.', printedPower: '2' },
    { name: 'Nasty Little Rabbit', manaCost: '{G}', typeLine: 'Creature — Rabbit', rulesText: 'Ferocious — At the beginning of combat, if you control a creature with power 4 or greater, put a +1/+1 counter on this creature.', printedPower: '1' },
    { name: "Bilbo's Deadly Slice", manaCost: '{1}{B}{B}', typeLine: 'Instant', rulesText: 'Destroy target creature.' }
  ];
  const seventeenLands = [
    { name: cards[0].name, gihWinRate: 60.2, gamesInHand: 7198, alsa: 5.06, improvementWhenDrawn: -0.1 },
    { name: cards[1].name, gihWinRate: 59.2, gamesInHand: 1359, alsa: 3.03, improvementWhenDrawn: 3.1 },
    { name: cards[2].name, gihWinRate: 58.9, gamesInHand: 7911, alsa: 3.47, improvementWhenDrawn: 0.5 }
  ];
  const untapped = [
    { name: cards[0].name, inHandWinRate: 58.1, games: 36000, avgLastOffered: 5.7, inHandWinRateDelta: 2.1 },
    { name: cards[1].name, inHandWinRate: 57.4, games: 9400, avgLastOffered: 3.2, inHandWinRateDelta: 6.7 },
    { name: cards[2].name, inHandWinRate: 57.6, games: 41000, avgLastOffered: 3.7, inHandWinRateDelta: 1.8 }
  ];
  const recommendations = scoreDraftPack({
    cards,
    pool,
    packNumber: 2,
    pickNumber: 3,
    seventeenLands,
    untapped
  });
  const slice = recommendations.find((card) => card.name === "Bilbo's Deadly Slice");
  const warg = recommendations.find((card) => card.name === 'Ravening Warg');
  const rabbit = recommendations.find((card) => card.name === 'Nasty Little Rabbit');

  assert.equal(slice.dataScore, rabbit.dataScore);
  assert.ok(slice.score > rabbit.score, 'equal data — the interaction bonus must lift removal');
  assert.equal(slice.role.kind, 'premium-removal');
  assert.ok(slice.adjustments.interaction >= 4.8);
  assert.ok(warg.adjustments.synergy < 2);
  assert.ok(rabbit.adjustments.impact > warg.adjustments.impact + 1);
  assert.ok(slice.reasons.some((reason) => reason.includes('premium unconditional removal')));
});

test('Ferocious payoffs require enablers rather than more Ferocious payoffs', () => {
  const payoff = {
    name: 'Ravening Warg', manaCost: '{1}{B}', typeLine: 'Creature — Wolf', printedPower: '2',
    rulesText: 'Ferocious — Whenever this creature attacks while you control a creature with power 4 or greater, you gain 2 life.'
  };
  const repeatedPayoffs = Array.from({ length: 5 }, (_, index) => ({ ...payoff, name: `Payoff ${index}` }));
  const enabler = { name: 'Hill Giant', manaCost: '{3}{R}', typeLine: 'Creature — Giant', printedPower: '4', rulesText: '' };
  const circular = { name: 'Nighthowl Pursuer', typeLine: 'Creature — Wolf', printedPower: '1', rulesText: 'Ferocious — Whenever this creature attacks while you control a creature with power 4 or greater, this creature gets +2/+2 until end of turn.' };

  assert.equal(analyzePoolSynergy(payoff, repeatedPayoffs).score, 0);
  assert.equal(ferociousEnablerWeight(circular), 0);
  assert.ok(analyzePoolSynergy(payoff, [enabler]).score > 0);
  assert.equal(analyzeCardRole({ rulesText: 'Destroy target creature.' }).kind, 'premium-removal');
});

test('treats hybrid mana as playable through either established color', () => {
  const pool = Array.from({ length: 5 }, (_, index) => ({ name: `Black ${index}`, manaCost: '{B}', typeLine: 'Creature' }));
  const context = inferColorContext(pool, 1, 6);
  const profile = manaProfile('{2}(B/R)');
  const fit = evaluateColorFit({ manaCost: '{2}(B/R)' }, context);

  assert.deepEqual(profile.fixedColors, []);
  assert.deepEqual(profile.hybridGroups, [['B', 'R']]);
  assert.equal(fit.classification, 'hybrid-fit');
  assert.deepEqual(fit.newColors, []);
});

test('an early off-color bomb can still overcome weak lane evidence', () => {
  const black = { name: 'Solid Black Card', manaCost: '{2}{B}', typeLine: 'Creature' };
  const bomb = { name: 'White Bomb', manaCost: '{3}{W}', typeLine: 'Creature' };
  const recommendations = scoreDraftPack({
    cards: [black, bomb],
    pool: [{ name: 'First Pick', manaCost: '{B}', typeLine: 'Creature' }],
    packNumber: 1,
    pickNumber: 2,
    seventeenLands: [
      { name: black.name, gihWinRate: 55, gamesInHand: 10000 },
      { name: bomb.name, gihWinRate: 66, gamesInHand: 10000 }
    ],
    untapped: [
      { name: black.name, inHandWinRate: 55, games: 10000 },
      { name: bomb.name, inHandWinRate: 66, games: 10000 }
    ]
  });

  assert.equal(recommendations[0].name, 'White Bomb');
});

test('does not manufacture rankings when source rows are missing', () => {
  const missing = scoreDraftPack({
    cards: [catalog['103554'] || { name: 'Dwarven Mattock', manaCost: '{2}', typeLine: 'Artifact — Equipment' }, catalog['103568']],
    seventeenLands: [],
    untapped: [],
    pool: [],
    packNumber: 1,
    pickNumber: 2
  });

  assert.equal(missing[0].score, null);
  assert.equal(missing[0].eligible, false);
  assert.ok(missing[0].reasons.some((reason) => reason.includes('unranked')));
  assert.equal(missing.at(-1).name, 'Hobbit Hole');
  assert.equal(missing.at(-1).isBasicLand, false);
});

test('basic lands are never promoted by the colorless flexibility rule', () => {
  const plains = { name: 'Plains', manaCost: '', typeLine: 'Basic Land — Plains' };
  const recommendation = scoreDraftPack({
    cards: [plains],
    seventeenLands: [{ key: 'plains', name: 'Plains', gihWinRate: 70, gamesInHand: 10000 }],
    untapped: [{ key: 'plains', name: 'Plains', inHandWinRate: 70, games: 10000 }]
  })[0];

  assert.equal(recommendation.score, null);
  assert.equal(recommendation.eligible, false);
  assert.equal(recommendation.isBasicLand, true);
  assert.deepEqual(recommendation.reasons, ['17L 70% GIH', 'Untapped 70% in-hand', 'Basic land · not ranked']);
});

test('parses percentage-point suffixes from current source exports', () => {
  const lands = parseSeventeenLandsCsv('Name,# GIH,GIH WR,# GNS,GNS WR,IIH\nDwarven Mattock,738,54.3%,910,54.0%,0.3pp');
  const untapped = parseUntappedCsv('Card,In Hand WR,In Hand WR Difference,Total Games\nDwarven Mattock,55.7%,+6.3% pts,"6,700"');

  assert.equal(lands[0].gamesNotSeen, 910);
  assert.equal(lands[0].gamesNotSeenWinRate, 54);
  assert.equal(lands[0].improvementInHand, 0.3);
  assert.equal(lands[0].improvementWhenDrawn, 0.3);
  assert.equal(untapped[0].improvementInHand, 6.3);
  assert.equal(untapped[0].inHandWinRateDelta, 6.3);
  assert.equal(untapped[0].games, 6700);
});

test('imports adjusted Untapped exports and keeps missing in-hand rates unrated', () => {
  const untapped = parseUntappedCsv([
    'id,name,Untapped.gg Rating,Avg Pick Taken (comparable to ATA),Avg Last Offered (comparable to ALSA),In Hand WR (adjusted),Not In Hand WR (adjusted),In Hand WR Δ (adjusted),In Opening Hand WR (adjusted),Played WR (adjusted),Included WR (adjusted),Popularity,In Main Deck,Games',
    '1,"Test Captain, Explorer",–,1.5,1.6,60.1%,45.6%,+8.1% pts,57.2%,62.5%,53.1%,5.3%,5.3%,102',
    '2,Test Scout,–,–,–,–,48.4%,-0.8% pts,–,65.5%,54.6%,2.8%,2.8%,54'
  ].join('\n'));
  const [captain, scout] = untapped;

  assert.equal(captain.name, 'Test Captain, Explorer');
  assert.equal(captain.sampleSizeAdjusted, true);
  assert.equal(captain.inHandWinRate, 60.1);
  assert.equal(captain.inHandWinRateDelta, 8.1);
  assert.equal(captain.openingHandWinRate, 57.2);
  assert.equal(captain.playedWinRate, 62.5);
  assert.equal(captain.includedWinRate, 53.1);
  assert.equal(captain.avgLastOffered, 1.6);
  assert.equal(captain.games, 102);
  assert.equal(scout.inHandWinRate, null);
  assert.equal(scout.improvementInHand, -0.8);
  assert.equal(scout.avgLastOffered, null);

  const cards = untapped.map(({ name }) => ({ name, manaCost: '{1}{U}', typeLine: 'Creature' }));
  const [rated, unrated] = scoreDraftPack({ cards, untapped });
  assert.equal(rated.sourceCoverage, 1);
  assert.ok(rated.reasons.includes('Untapped 60.1% in-hand (adjusted)'));
  assert.equal(rated.metrics.impactFlag.label, 'LOW-SAMPLE IIH');
  assert.equal(unrated.sourceCoverage, 0);
  assert.equal(unrated.dataScore, null);
});

test('imports current unadjusted Untapped headers and the earlier delta spelling', () => {
  const [card] = parseUntappedCsv([
    'id,name,Avg Last Offered (comparable to ALSA),In Hand WR (comparable to GIH WR),In Hand WR Δ (comparable to IIH),In Opening Hand WR (comparable to OH WR),Played WR,Included WR,Games',
    '1,Test Scout,5.7,54.9%,-3.4% pts,56.1%,55.7%,52.5%,"1,400"'
  ].join('\n'));
  assert.equal(card.sampleSizeAdjusted, undefined);
  assert.equal(card.inHandWinRate, 54.9);
  assert.equal(card.inHandWinRateDelta, -3.4);
  assert.equal(card.openingHandWinRate, 56.1);
  assert.equal(card.avgLastOffered, 5.7);
  assert.equal(card.games, 1400);

  const [earlier] = parseUntappedCsv('name,In Hand WR,In Hand WR Delta,Total Games\nTest Scout,54.9%,-3.4% pts,1400');
  assert.equal(earlier.inHandWinRateDelta, -3.4);
});

test('adjusted Untapped exports keep the adjusted basis when both columns are present', () => {
  const header = 'name,In Hand WR,In Hand WR (adjusted),In Hand WR Δ (adjusted)';
  const [unrated, rated] = parseUntappedCsv(`${header}\nTest Scout,59%,,\nTest Captain,67%,60%,+1.2% pts`);
  assert.equal(unrated.inHandWinRate, null);
  assert.equal(rated.inHandWinRate, 60);
  assert.equal(rated.inHandWinRateDelta, 1.2);
  assert.throws(() => parseUntappedCsv(`${header}\nTest Scout,59%,–,`), /no usable In Hand WR/);
});

test('turns reliable extreme IIH into visible positive and negative draft flags', () => {
  const cards = [
    { name: 'Desert Were-Worm', manaCost: '{4}{R}{R}', typeLine: 'Creature — Dragon Wurm' },
    { name: 'Reliable Bomb', manaCost: '{4}{R}', typeLine: 'Creature — Dragon' }
  ];
  const recommendations = scoreDraftPack({
    cards,
    seventeenLands: [
      { name: cards[0].name, gihWinRate: 52, gamesInHand: 1100, gamesNotSeen: 1800, improvementInHand: -6.2 },
      { name: cards[1].name, gihWinRate: 60, gamesInHand: 2400, gamesNotSeen: 3100, improvementInHand: 5.8 }
    ],
    untapped: [
      { name: cards[0].name, inHandWinRate: 45.3, games: 970, improvementInHand: -7.8 },
      { name: cards[1].name, inHandWinRate: 61, games: 4200, improvementInHand: 6.1 }
    ]
  });
  const liability = recommendations.find((card) => card.name === 'Desert Were-Worm');
  const bomb = recommendations.find((card) => card.name === 'Reliable Bomb');

  assert.equal(liability.metrics.impactFlag.kind, 'negative');
  assert.equal(liability.metrics.impactFlag.severity, 'strong');
  assert.ok(liability.adjustments.impact <= -4);
  assert.ok(liability.reasons[0].includes('IIH'));
  assert.equal(bomb.metrics.impactFlag.kind, 'positive');
  assert.ok(bomb.adjustments.impact >= 4);
});

test('labels extreme IIH from tiny samples as uncertain and requires usable ratings for source coverage', () => {
  const card = { name: 'Suspicious Rare', manaCost: '{5}{R}', typeLine: 'Creature' };
  const result = scoreDraftPack({
    cards: [card],
    seventeenLands: [{ name: card.name, gihWinRate: null, gamesInHand: 30, gamesNotSeen: 45, improvementInHand: -8 }],
    untapped: [{ name: card.name, inHandWinRate: 53, games: 35, improvementInHand: -8 }]
  })[0];

  assert.equal(result.sourceCoverage, 1);
  assert.equal(result.metrics.impactFlag.kind, 'uncertain');
  assert.ok(Math.abs(result.adjustments.impact) < 3);
  assert.ok(result.reasons.includes('Only one source matched'));
});

test('detects hard subtype requirements in rules text', () => {
  const mattock = {
    name: 'Dwarven Mattock',
    manaCost: '{2}',
    typeLine: 'Artifact — Equipment',
    rulesText: 'When this Equipment enters, attach it to target Dwarf you control.\nEquipped creature gets +2/+2 and has ward {1}.\nEquip {3}'
  };
  assert.deepEqual(explicitSubtypeRequirements(mattock.rulesText), [{ subtype: 'Dwarf', kind: 'hard', detail: 'for its attach trigger' }]);
  const unsupported = analyzePoolSynergy(mattock, [{ name: 'Wolf', typeLine: 'Creature — Wolf' }]);
  const supported = analyzePoolSynergy(mattock, [{ name: 'Dwarf', typeLine: 'Creature — Dwarf Scout' }]);

  assert.equal(unsupported.score, -20);
  assert.equal(unsupported.hardMissing, true);
  assert.ok(supported.score > 0);
  assert.equal(supported.hardMissing, false);
});

test('recognizes Stalwart synergies without misreading Reach as each', () => {
  const stalwart = {
    name: 'Iron Hills Stalwart', manaCost: '{4}{R}', typeLine: 'Creature — Dwarf Warrior',
    rulesText: 'Reach\nTrample\nWhen this creature enters, attach target Equipment you control to up to one target creature you control.'
  };
  const pool = [{
    name: 'Dwarven Mattock', manaCost: '{2}', typeLine: 'Artifact — Equipment',
    rulesText: 'When this Equipment enters, attach it to target Dwarf you control.'
  }];
  const requirements = explicitSubtypeRequirements(stalwart.rulesText);
  const synergy = analyzePoolSynergy(stalwart, pool);

  assert.deepEqual(requirements, [{ subtype: 'Equipment', kind: 'hard', detail: 'for its attach trigger' }]);
  assert.ok(!requirements.some((requirement) => requirement.subtype === 'Trample'));
  assert.ok(synergy.score >= 5);
  assert.ok(synergy.reasons.some((reason) => reason.detail.includes('1 Equipment')));
  assert.ok(synergy.reasons.some((reason) => reason.detail.includes('supports 1 Dwarf payoff')));
});

test('penalizes Mattock without Dwarfs and restores it when supported', () => {
  const mattock = {
    name: 'Dwarven Mattock', manaCost: '{2}', typeLine: 'Artifact — Equipment',
    rulesText: 'When this Equipment enters, attach it to target Dwarf you control. Equipped creature gets +2/+2 and has ward {1}. Equip {3}'
  };
  const source = {
    seventeenLands: [{ key: 'dwarven mattock', name: mattock.name, gihWinRate: 54.3, gamesInHand: 738, alsa: 4.59 }],
    untapped: [{ key: 'dwarven mattock', name: mattock.name, inHandWinRate: 55.7, games: 6700, avgLastOffered: 4.8 }]
  };
  const withoutDwarf = scoreDraftPack({ cards: [mattock], ...source, pool: [{ typeLine: 'Creature — Wolf', manaCost: '{B}' }], packNumber: 1, pickNumber: 5 })[0];
  const withDwarf = scoreDraftPack({ cards: [mattock], ...source, pool: [{ typeLine: 'Creature — Dwarf Scout', manaCost: '{R}' }], packNumber: 1, pickNumber: 5 })[0];

  assert.ok(withoutDwarf.adjustments.synergy <= -16);
  assert.ok(withoutDwarf.adjustments.flexibility < 0);
  assert.ok(withoutDwarf.reasons[0].includes('no Dwarf'));
  assert.ok(withDwarf.score > withoutDwarf.score + 15);
});

function borosDraftPool() {
  return [
    { name: 'Misty Mountains Raider', manaCost: '{4}{R}', typeLine: 'Creature — Goblin Soldier' },
    { name: 'Stone by Sunlight', manaCost: '{1}{W}', typeLine: 'Instant' },
    { name: 'Pinecone Strike', manaCost: '{1}{R}', typeLine: 'Instant' },
    { name: 'Patient Instructor', manaCost: '{2}(W/U)', typeLine: 'Creature — Human Citizen' },
    { name: 'Dori, Bearer of Friends', manaCost: '{2}{R}', typeLine: 'Legendary Creature — Dwarf Warrior' },
    { name: 'Lake-town Toymaker', manaCost: '{3}{W}', typeLine: 'Creature — Human Artificer' },
    { name: 'Pinecone Strike', manaCost: '{1}{R}', typeLine: 'Instant' },
    { name: 'Old Thrush', manaCost: '{2}', typeLine: 'Creature — Bird' },
    { name: 'Dori, Bearer of Friends', manaCost: '{2}{R}', typeLine: 'Legendary Creature — Dwarf Warrior' },
    { name: 'Mirkwood Nurturer', manaCost: '{2}(G/U)', typeLine: 'Creature — Elf Druid' },
    { name: 'Dwarven Mattock', manaCost: '{2}', typeLine: 'Artifact — Equipment' },
    { name: 'Dwarven Mauler', manaCost: '{R}', typeLine: 'Creature — Dwarf Warrior' },
    { name: 'Iron Hills Stalwart', manaCost: '{4}{R}', typeLine: 'Creature — Dwarf Warrior' },
    { name: 'The Misty Mountains Cold', manaCost: '{2}{R}', typeLine: 'Enchantment — Saga' },
    { name: 'Lakeshore Apothecary', manaCost: '{1}{U}', typeLine: 'Creature — Elf Druid' }
  ];
}

test('every HOB guild lane earns its themed name when the pool shows the theme', () => {
  const amass = { rulesText: 'You draw a card and lose 1 life.\nAmass Goblins 2.' };
  const amasses = { rulesText: 'When Azog enters, destroy up to one other target creature. Its controller amasses Goblins X.' };
  const ferocious = { rulesText: 'Ferocious — Whenever this creature attacks while you control a creature with power 4 or greater, it gets +1/+0.' };
  const recruit = { rulesText: 'When this creature dies, recruit.' };
  const elf = { typeLine: 'Creature — Elf Druid' };
  const dwarf = { typeLine: 'Creature — Dwarf Warrior' };

  assert.equal(laneThemeLabel('Rakdos', ['B', 'R'], [amass, amasses], 'HOB'), 'Rakdos Amass');
  assert.equal(laneThemeLabel('Golgari', ['B', 'G'], [ferocious, ferocious], 'HOB'), 'Golgari Ferocious');
  assert.equal(laneThemeLabel('Azorius', ['W', 'U'], [recruit, recruit], 'HOB'), 'Azorius Recruit');
  assert.equal(laneThemeLabel('Simic', ['U', 'G'], [elf, elf], 'HOB'), 'Simic Elves');
  assert.equal(laneThemeLabel('Boros', ['W', 'R'], [dwarf, dwarf], 'hob'), 'Boros Dwarves');

  // One themed card is coincidence, not an archetype; other guilds stay plain.
  assert.equal(laneThemeLabel('Rakdos', ['B', 'R'], [amass], 'HOB'), 'Rakdos');
  assert.equal(laneThemeLabel('Dimir', ['U', 'B'], [amass, amasses], 'HOB'), 'Dimir');
});

test('themed names never leave their set, even when another set shows the same tribe', () => {
  const dwarf = { typeLine: 'Creature — Dwarf Warrior' };
  const elf = { typeLine: 'Creature — Elf Druid' };

  // SOS prints Dwarves and Elves too, but they are not the HOB archetypes.
  assert.equal(laneThemeLabel('Boros', ['W', 'R'], [dwarf, dwarf], 'SOS'), 'Boros');
  assert.equal(laneThemeLabel('Simic', ['U', 'G'], [elf, elf], 'SOS'), 'Simic');
  assert.equal(laneThemeLabel('Boros', ['W', 'R'], [dwarf, dwarf], null), 'Boros');
  assert.equal(laneThemeLabel('Boros', ['W', 'R'], [dwarf, dwarf]), 'Boros');

  // A label recorded under another set's theme resolves back to its guild.
  assert.equal(plainLaneName('Boros Dwarves', 'SOS'), 'Boros');
  assert.equal(plainLaneName('Simic Elves', 'sos'), 'Simic');
  assert.equal(plainLaneName('Boros Dwarves', 'HOB'), 'Boros Dwarves');
  assert.equal(plainLaneName('Boros Dwarves', null), 'Boros Dwarves');
  assert.equal(plainLaneName('Golgari', 'SOS'), 'Golgari');
});

test('every SOS college lane earns its name when the pool shows the college', () => {
  const repartee = { rulesText: 'Repartee — Whenever you cast an instant or sorcery spell that targets a creature, each opponent loses 1 life and you gain 1 life.' };
  const opus = { rulesText: 'Flying\nVigilance\nOpus — Whenever you cast an instant or sorcery spell, this creature gets +1/+0 until end of turn.' };
  const leaves = { rulesText: 'Whenever one or more cards leave your graveyard, put a +1/+1 counter on this creature.' };
  const flashback = { rulesText: 'You gain 2 life. You may discard a card. If you do, draw two cards.\nFlashback {2oRoW}' };
  const increment = { typeLine: 'Creature — Insect', rulesText: 'Flash\nFlying\nTrample\nIncrement' };
  const fractal = { typeLine: 'Creature — Fractal Elk', rulesText: 'Trample' };
  const infusion = { rulesText: 'Menace\nInfusion — This creature gets +2/+0 as long as you gained life this turn.' };
  const pest = { typeLine: 'Creature — Skeleton Pest', rulesText: 'Menace\nWhenever this creature attacks, you gain 1 life.' };

  assert.equal(laneThemeLabel('Orzhov', ['W', 'B'], [repartee, repartee], 'SOS'), 'Silverquill');
  assert.equal(laneThemeLabel('Izzet', ['U', 'R'], [opus, opus], 'SOS'), 'Prismari');
  assert.equal(laneThemeLabel('Boros', ['W', 'R'], [leaves, flashback], 'SOS'), 'Lorehold');
  assert.equal(laneThemeLabel('Simic', ['U', 'G'], [increment, fractal], 'SOS'), 'Quandrix');
  const xCost = { manaCost: '{X}{G}{U}', typeLine: 'Creature — Dinosaur Fractal', rulesText: 'Flying\nThis creature enters with X +1/+1 counters on it.' };
  assert.equal(laneThemeLabel('Simic', ['U', 'G'], [xCost, { manaCost: '{X}{U}', typeLine: 'Sorcery', rulesText: 'Draw X cards.' }], 'SOS'), 'Quandrix');
  const spellMana = { typeLine: 'Creature — Merfolk Wizard', rulesText: '{T}: Add {U}. Spend this mana only to cast an instant or sorcery spell.' };
  const spellGate = { typeLine: 'Artifact', rulesText: "{T}: You gain 2 life. Activate only if you've cast an instant or sorcery spell this turn." };
  assert.equal(laneThemeLabel('Izzet', ['U', 'R'], [spellMana, spellGate], 'SOS'), 'Prismari');
  assert.equal(laneThemeLabel('Izzet', ['U', 'R'], [repartee, repartee], 'SOS'), 'Izzet');
  assert.equal(laneThemeLabel('Golgari', ['B', 'G'], [infusion, pest], 'SOS'), 'Witherbloom');

  // The two-card gate and the set scope hold for SOS exactly as for HOB.
  assert.equal(laneThemeLabel('Orzhov', ['W', 'B'], [repartee], 'SOS'), 'Orzhov');
  assert.equal(laneThemeLabel('Rakdos', ['B', 'R'], [repartee, repartee], 'SOS'), 'Rakdos');
  assert.equal(laneThemeLabel('Orzhov', ['W', 'B'], [repartee, repartee], 'HOB'), 'Orzhov');
  assert.equal(plainLaneName('Silverquill', 'HOB'), 'Orzhov');
  assert.equal(plainLaneName('Silverquill', 'SOS'), 'Silverquill');
});

test('an SOS pool built around Repartee infers a Silverquill lane', () => {
  const pool = [
    { name: 'Inkling Mascot', manaCost: '{W}{B}', typeLine: 'Creature — Inkling Cat', rulesText: 'Repartee — Whenever you cast an instant or sorcery spell that targets a creature, this creature gains flying until end of turn. Surveil 1.' },
    { name: 'Scolding Administrator', manaCost: '{W}{B}', typeLine: 'Creature — Dwarf Cleric', rulesText: 'Menace\nRepartee — Whenever you cast an instant or sorcery spell that targets a creature, put a +1/+1 counter on this creature.' },
    { name: 'Melancholic Poet', manaCost: '{1}{B}', typeLine: 'Creature — Elf Bard', rulesText: 'Repartee — Whenever you cast an instant or sorcery spell that targets a creature, each opponent loses 1 life and you gain 1 life.' },
    { name: 'Imperious Inkmage', manaCost: '{1}{W}{B}', typeLine: 'Creature — Orc Warlock', rulesText: 'Vigilance\nWhen this creature enters, surveil 2.' },
    { name: 'Render Speechless', manaCost: '{2}{W}{B}', typeLine: 'Sorcery', rulesText: 'Target opponent reveals their hand. You choose a nonland card from it. That player discards that card.\nPut two +1/+1 counters on up to one target creature.' },
    { name: 'Elite Interceptor', manaCost: '{2}{W}', typeLine: 'Creature — Human Cleric', rulesText: 'Flying' },
    { name: 'Last Gasp', manaCost: '{1}{B}', typeLine: 'Instant', rulesText: 'Target creature gets -3/-3 until end of turn.' },
    { name: 'Silverquill Charm', manaCost: '{W}{B}', typeLine: 'Instant', rulesText: 'Choose one —\n• Put two +1/+1 counters on target creature.\n• Exile target creature with power 2 or less.\n• Each opponent loses 3 life and you gain 3 life.' }
  ];
  const lane = inferDraftLane({ pool, setCode: 'SOS', packNumber: 2, pickNumber: 3, draftId: 'sos-orzhov' });

  assert.deepEqual(new Set(lane.colors), new Set(['W', 'B']));
  assert.equal(lane.label, 'Silverquill');
  assert.equal(inferDraftLane({ pool, setCode: 'HOB', packNumber: 2, pickNumber: 3, draftId: 'hob-orzhov' }).label, 'Orzhov');
});

test('infers a committed Boros Dwarves lane instead of accepting every drafted color', () => {
  const lane = inferDraftLane({
    pool: borosDraftPool(),
    setCode: 'HOB',
    packNumber: 2,
    pickNumber: 2,
    draftId: 'draft-42'
  });

  assert.equal(lane.status, 'committed');
  assert.equal(lane.label, 'Boros Dwarves');
  assert.deepEqual(new Set(lane.colors), new Set(['W', 'R']));
  assert.ok(lane.confidence >= 62);
  assert.notEqual(lane.evidence.runnerUp, 'Boros');
});

test('the same Dwarf-heavy pool in another set is a plain Boros lane', () => {
  const common = { pool: borosDraftPool(), setCode: 'SOS', packNumber: 2, pickNumber: 2, draftId: 'draft-sos' };
  const lane = inferDraftLane(common);

  assert.equal(lane.status, 'committed');
  assert.equal(lane.label, 'Boros');
  assert.deepEqual(new Set(lane.colors), new Set(['W', 'R']));

  // A lock saved before themes were set-scoped still shows the plain guild.
  const locked = inferDraftLane({
    ...common,
    preference: { mode: 'lock-no-splash', draftId: 'draft-sos', colors: ['W', 'R'], label: 'Boros Dwarves' }
  });
  assert.equal(locked.status, 'locked');
  assert.equal(locked.label, 'Boros');
});

test('manual lane choices are scoped to the current draft', () => {
  const common = { pool: borosDraftPool(), setCode: 'HOB', packNumber: 2, pickNumber: 2, draftId: 'draft-42' };
  const noSplash = inferDraftLane({
    ...common,
    preference: { mode: 'lock-no-splash', draftId: 'draft-42', colors: ['W', 'R'], label: 'Boros Dwarves' }
  });
  const splash = inferDraftLane({
    ...common,
    preference: { mode: 'lock-splash', draftId: 'draft-42', colors: ['W', 'R'], label: 'Boros Dwarves' }
  });
  const open = inferDraftLane({ ...common, preference: { mode: 'stay-open', draftId: 'draft-42' } });
  const stale = inferDraftLane({ ...common, preference: { mode: 'stay-open', draftId: 'older-draft' } });

  assert.equal(noSplash.status, 'locked');
  assert.equal(noSplash.splashPolicy, 'none');
  assert.equal(splash.status, 'locked');
  assert.equal(splash.splashPolicy, 'open');
  assert.equal(open.status, 'open');
  assert.equal(open.manual, true);
  assert.equal(stale.status, 'committed');
  assert.equal(stale.manual, false);
});

test('a committed lane gates ordinary off-color cards', () => {
  const candidates = [
    { name: 'Desolation Prowler', manaCost: '{1}{B}', typeLine: 'Creature — Wolf', rarity: 'uncommon' },
    { name: 'Long Lake Nuisance', manaCost: '{3}{U}', typeLine: 'Creature — Bird', rarity: 'uncommon' },
    { name: 'Misty Mountains Raider', manaCost: '{4}{R}', typeLine: 'Creature — Goblin Soldier', rarity: 'common' }
  ];
  const seventeenLands = [
    { name: candidates[0].name, gihWinRate: 61.5, gamesInHand: 34000, rarity: 'uncommon' },
    { name: candidates[1].name, gihWinRate: 57.7, gamesInHand: 61000, rarity: 'uncommon' },
    { name: candidates[2].name, gihWinRate: 56.2, gamesInHand: 39000, rarity: 'common' }
  ];
  const untapped = [
    { name: candidates[0].name, inHandWinRate: 58.7, games: 52000, rarity: 'uncommon' },
    { name: candidates[1].name, inHandWinRate: 54.6, games: 50000, rarity: 'uncommon' },
    { name: candidates[2].name, inHandWinRate: 54.8, games: 48000, rarity: 'common' }
  ];
  const common = {
    cards: candidates,
    pool: borosDraftPool(),
    seventeenLands,
    untapped,
    packNumber: 2,
    pickNumber: 2,
    draftId: 'draft-42'
  };

  const ranked = scoreDraftPack({ ...common });
  assert.equal(ranked[0].name, 'Misty Mountains Raider', 'the committed lane must rank first');
  assert.equal(ranked.find((card) => card.name === 'Misty Mountains Raider').contextualRank, 1);
  assert.equal(ranked.find((card) => card.name === 'Desolation Prowler').rawRank, 1);
  assert.equal(ranked.find((card) => card.name === 'Desolation Prowler').draftLane.tier, 2);
  assert.equal(ranked.find((card) => card.name === 'Long Lake Nuisance').draftLane.tier, 2);
});

test('labels the best pick as a likely sideboard fallback when the locked lane has no fit', () => {
  const cards = [
    { name: 'Long Lake Nuisance', manaCost: '{3}{U}', typeLine: 'Creature — Bird', rarity: 'uncommon' },
    { name: 'Old Fat Spider', manaCost: '{4}{G}{G}', typeLine: 'Creature — Spider', rarity: 'common' }
  ];
  const seventeenLands = cards.map((card, index) => ({
    name: card.name,
    gihWinRate: index ? 53.1 : 56.4,
    gamesInHand: 42000,
    rarity: card.rarity
  }));
  const untapped = cards.map((card, index) => ({
    name: card.name,
    inHandWinRate: index ? 51.2 : 54.3,
    games: 38000,
    rarity: card.rarity
  }));
  const lane = {
    status: 'locked',
    mode: 'lock-no-splash',
    splashPolicy: 'none',
    colors: ['W', 'R'],
    label: 'Boros Dwarves',
    confidence: 100
  };
  const common = { cards, seventeenLands, untapped, lane, pool: borosDraftPool(), packNumber: 3, pickNumber: 8 };
  const ranked = scoreDraftPack(common);

  assert.equal(ranked[0].name, 'Long Lake Nuisance');
  assert.equal(ranked[0].pickOutlook.kind, 'likely-sideboard');
  assert.equal(ranked[0].pickOutlook.fallback, true);
  assert.equal(ranked[0].pickOutlook.likelyToPlay, false);
  assert.match(ranked[0].pickOutlook.detail, /does not expect it to make the deck/);
  assert.equal(ranked[1].pickOutlook.fallback, false);

  const onLane = { name: 'Misty Mountains Raider', manaCost: '{4}{R}', typeLine: 'Creature — Goblin Soldier', rarity: 'common' };
  const withFit = scoreDraftPack({
    ...common,
    cards: [...cards, onLane],
    seventeenLands: [...seventeenLands, { name: onLane.name, gihWinRate: 49.5, gamesInHand: 42000, rarity: 'common' }],
    untapped: [...untapped, { name: onLane.name, inHandWinRate: 48.8, games: 38000, rarity: 'common' }]
  });
  assert.equal(withFit[0].name, onLane.name);
  assert.equal(withFit[0].pickOutlook, null);
});

test('carries an OUT decision forward when another copy appears in a later pack', () => {
  const thrush = {
    name: 'Old Thrush',
    manaCost: '{2}',
    typeLine: 'Creature — Bird',
    rulesText: 'Flying\nWhen this creature enters, you gain 2 life.',
    rarity: 'common'
  };
  const nuisance = { name: 'Long Lake Nuisance', manaCost: '{3}{U}', typeLine: 'Creature — Bird', rarity: 'uncommon' };
  const lane = {
    status: 'locked',
    mode: 'lock-no-splash',
    splashPolicy: 'none',
    colors: ['W', 'R'],
    label: 'Boros Dwarves',
    confidence: 100
  };
  const common = {
    cards: [thrush, nuisance],
    pool: borosDraftPool(),
    excludedPoolNames: ['old thrush'],
    lane,
    packNumber: 3,
    pickNumber: 9,
    seventeenLands: [
      { name: thrush.name, gihWinRate: 55, gamesInHand: 48000, rarity: 'common' },
      { name: nuisance.name, gihWinRate: 59, gamesInHand: 48000, rarity: 'uncommon' }
    ],
    untapped: [
      { name: thrush.name, inHandWinRate: 53.5, games: 43000, rarity: 'common' },
      { name: nuisance.name, inHandWinRate: 57, games: 43000, rarity: 'uncommon' }
    ]
  };
  const ranked = scoreDraftPack(common);
  const recommendation = ranked.find((card) => card.name === thrush.name);

  assert.equal(ranked[0].name, thrush.name);
  assert.equal(recommendation.poolPlan.previouslyExcluded, true);
  assert.equal(recommendation.poolPlan.reconsidered, false);
  assert.equal(recommendation.adjustments.poolPlan, -16);
  assert.equal(recommendation.pickOutlook.kind, 'likely-sideboard');
  assert.equal(recommendation.pickOutlook.source, 'pool-choice');
  assert.match(recommendation.reasons[0], /earlier Old Thrush is marked OUT/);

  const exceptional = scoreDraftPack({
    ...common,
    cards: [thrush],
    seventeenLands: [{ name: thrush.name, gihWinRate: 63, gamesInHand: 48000, rarity: 'common' }],
    untapped: [{ name: thrush.name, inHandWinRate: 63, games: 43000, rarity: 'common' }]
  })[0];
  assert.equal(exceptional.poolPlan.reconsidered, true);
  assert.equal(exceptional.adjustments.poolPlan, -2);
  assert.equal(exceptional.pickOutlook, null);
  assert.match(exceptional.reasons[0], /reconsider the earlier OUT mark/);
});

test('recommends a Pick Two pair with the pool updated between picks', () => {
  const seventeenLands = parseSeventeenLandsCsv(read('sample-17lands-hob.csv'));
  const untapped = parseUntappedCsv(read('sample-untapped-hob.csv'));
  const args = { seventeenLands, untapped, pool: [], packNumber: 1, pickNumber: 1, format: 'Pick Two Draft' };
  const recommendations = scoreDraftPack({ cards, ...args });

  const pair = recommendPickTwoPair({ recommendations, cards, ...args });
  assert.ok(pair);
  assert.equal(pair.first.name, recommendations[0].name);
  assert.notEqual(pair.second.name, pair.first.name);
  assert.ok(Number.isFinite(pair.second.score));
  assert.equal(typeof pair.secondDiffersFromList, 'boolean');
});

test('Pick Two timing advances by two cards per round without pack-boundary jumps', () => {
  assert.equal(draftProgressIndex('Pick Two Draft', 1, 1), 1);
  assert.equal(draftProgressIndex('Pick Two Draft', 1, 7), 13);
  assert.equal(draftProgressIndex('Pick Two Draft', 2, 1), 15);
  assert.equal(draftProgressIndex('Pick Two Draft', 3, 7), 41);
  assert.equal(draftProgressIndex('Premier Draft', 2, 1), 15);
});

test('a Pick Two pair may take the second copy of the best card', () => {
  const fili = cards.find((card) => card.name === 'Fíli the Pathfinder');
  const twoCopies = [fili, { ...fili }, cards.find((card) => card.name === 'Gollum, Riddle Master')];
  const seventeenLands = parseSeventeenLandsCsv(read('sample-17lands-hob.csv'));
  const untapped = parseUntappedCsv(read('sample-untapped-hob.csv'));
  const args = { seventeenLands, untapped, pool: [], packNumber: 1, pickNumber: 1 };
  const recommendations = scoreDraftPack({ cards: twoCopies, ...args });

  const pair = recommendPickTwoPair({ recommendations, cards: twoCopies, ...args });
  assert.ok(pair);
  assert.equal(pair.first.name, 'Fíli the Pathfinder');
  // Only one physical copy leaves the pack; the second selection is scored over the rest.
  assert.ok(['Fíli the Pathfinder', 'Gollum, Riddle Master'].includes(pair.second.name));
});

test('falls back to GP win rate when 17Lands blanks low-sample GIH cells', () => {
  const csv = [
    '"Name","Color","Rarity","# GP","% GP","GP WR","# GIH","GIH WR","# GNS","GNS WR","IIH"',
    '"Covered Common","W","C","1000","70%","61.5%","400","","600","58.0%",""',
    '"Popular Card","U","C","900","65%","64.0%","800","65.2%","700","57.0%","8.2"'
  ].join('\n');
  const cards = parseSeventeenLandsCsv(csv);
  const fallback = cards.find((card) => card.name === 'Covered Common');
  assert.equal(fallback.gihWinRate, 61.5);
  assert.equal(fallback.winRateBasis, 'GP');
  assert.equal(fallback.gamesInHand, 1000);
  assert.equal(fallback.improvementInHand, null);
  const direct = cards.find((card) => card.name === 'Popular Card');
  assert.equal(direct.winRateBasis, 'GIH');
  assert.equal(direct.gihWinRate, 65.2);
  assert.equal(direct.gamesInHand, 800);
  assert.equal(direct.improvementInHand, 8.2);
});

test('inspecting a card recomputes its companion and never self-pairs a single copy', () => {
  const seventeenLands = parseSeventeenLandsCsv(read('sample-17lands-hob.csv'));
  const untapped = parseUntappedCsv(read('sample-untapped-hob.csv'));
  const args = { seventeenLands, untapped, pool: [], packNumber: 1, pickNumber: 1, format: 'Pick Two Draft' };
  const recommendations = scoreDraftPack({ cards, ...args });
  const inspected = recommendations[3].name;

  const pair = recommendPickTwoPair({ recommendations, cards, firstName: inspected, ...args });
  assert.ok(pair);
  assert.equal(pair.first.name, inspected);
  assert.notEqual(pair.second.name, inspected);

  assert.equal(recommendPickTwoPair({ recommendations, cards, firstName: 'Not In This Pack', ...args }), null);
});

test('sample boosters honor rarity slots and never duplicate a card in a pack', () => {
  const demoCatalog = JSON.parse(read('demo-draft-cards.json'));
  const { generateSamplePack } = require('../src/draft/sample-draft.cjs');
  let seed = 42;
  const rng = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };

  for (let trial = 0; trial < 20; trial += 1) {
    const fresh = generateSamplePack({ catalog: demoCatalog, round: 1, picksPerRound: 2, rng });
    assert.equal(fresh.length, 14);
    assert.equal(new Set(fresh).size, 14);
    const rarities = fresh.map((id) => demoCatalog[String(id)].rarity);
    assert.equal(rarities.filter((rarity) => rarity === 'R' || rarity === 'M').length, 1);
    assert.equal(rarities.filter((rarity) => rarity === 'U').length, 3);
    assert.equal(rarities.filter((rarity) => rarity === 'C').length, 10);
  }

  const wheeled = generateSamplePack({ catalog: demoCatalog, round: 4, picksPerRound: 2, rng });
  assert.equal(wheeled.length, 8);
  assert.equal(new Set(wheeled).size, 8);
  assert.equal(generateSamplePack({ catalog: demoCatalog, round: 7, picksPerRound: 2, rng }).length, 2);
  assert.equal(generateSamplePack({ catalog: demoCatalog, round: 14, picksPerRound: 1, rng }).length, 1);
});
