'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreDraftPack, recommendPickTwoPair, curveProfile, curvePressure, duplicateAdjustment } = require('../src/draft/blend-engine.cjs');
const { buildLimitedDecks } = require('../src/draft/deck-builder.cjs');
const { createArchetypeDeck, evaluateArchetypeSignal } = require('../src/draft/archetype-corpus.cjs');
const { catalog } = require('../src/draft/ratings/index.cjs');

const byName = new Map(Object.values(catalog()).map(c => [c.name, c]));
const court = byName.get('Into the Fae Court');
const study = byName.get('Quick Study');
const alchemist = byName.get('Aquatic Alchemist');
const lane = { status: 'locked', mode: 'lock-no-splash', confidence: 100, colors: ['U', 'R'], label: 'Izzet' };
const body = (name, manaCost = '{1}{U}') => ({ name, manaCost, typeLine: 'Creature — Wizard' });
const early = Array.from({ length: 10 }, (_, i) => body('Early ' + i));
const giant = body('Giant', '{4}{R}');
const rating = (card, gihWinRate) => ({ name: card.name, gihWinRate, gamesInHand: 10000 });
const late = { lane, setCode: 'WOE', format: 'PremierDraft', packNumber: 3, pickNumber: 6 };

test('a first or second playable finisher gains value late, then the bonus disappears and reverses', () => {
  const small = body('Small');
  const args = { ...late, cards: [small, giant], seventeenLands: [rating(small, 56), rating(giant, 54)] };
  const rank = (n, overrides) => scoreDraftPack({ ...args, pool: [...early, ...Array.from({ length: n }, (_, i) => body('Other ' + i, '{5}{U}'))], ...overrides });
  const topEnd = n => rank(n).find(c => c.name === giant.name);
  assert.equal(rank(0)[0].name, giant.name);
  assert.equal(topEnd(0).rawRank, 2);
  assert.match(topEnd(0).highlight, /fills the top end/);
  assert.ok(topEnd(0).adjustments.curve > topEnd(1).adjustments.curve);
  assert.ok(topEnd(1).adjustments.curve > topEnd(2).adjustments.curve);
  assert.equal(rank(2)[0].name, small.name);
  assert.ok(topEnd(4).adjustments.curve < 0);
  assert.equal(topEnd(0).dataScore, topEnd(4).dataScore);
  assert.ok(rank(0, { packNumber: 1, pickNumber: 7 }).every(c => !c.reasons.join().includes('fills the top end')));
});

test('curve gaps use payable cards, including hybrids, and ignore off-lane gold and lands', () => {
  const pool = [...early, ...Array(4).fill(body('Gold', '{3}{U}{G}')), { name: 'Land', typeLine: 'Land' }];
  const cards = [giant, body('Hybrid', '{4}{U/G}'), body('Green', '{4}{G}'), body('Weak', '{4}{R}'),
    { ...giant, name: 'Wall', rulesText: 'Defender' }, body('Missing', '{4}{R}')];
  const ranked = scoreDraftPack({ ...late, cards, pool, seventeenLands: cards.slice(0, -1).map(c => rating(c, c.name === 'Weak' ? 47 : 54)) });
  assert.deepEqual(ranked.filter(c => c.reasons.join().includes('fills the top end')).map(c => c.name).sort(), ['Giant', 'Hybrid']);
  assert.equal(ranked.find(c => c.name === 'Missing').score, null);
  const heavy = curveProfile([...early, ...Array(5).fill(court)]);
  assert.ok(curvePressure(giant, heavy, 55).score < 0);
  assert.equal(curvePressure(giant, curveProfile([{ ...early[0], quantity: 6 }]), 50).score, 7);
});

test('fourth Into the Fae Court is a sideboard fallback and Quick Study shares draw pressure', () => {
  const cards = [court, study, alchemist];
  const args = { ...late, cards, seventeenLands: [rating(court, 58), rating(study, 55), rating(alchemist, 54.6)] };
  const results = [0, 1, 2, 3].map(n => scoreDraftPack({ ...args, pool: Array(n).fill(court) }));
  const copies = results.map(rows => rows.find(c => c.name === court.name));
  assert.deepEqual(copies.map(c => c.adjustments.duplicate), [0, -5, -14, -25]);
  assert.equal(copies[3].rawRank, 1);
  assert.equal(copies[3].pickOutlook.label, 'LIKELY SIDEBOARD');
  assert.equal(results[3][0].name, alchemist.name);
  const quick = results[3].find(c => c.name === study.name);
  assert.equal(quick.adjustments.duplicate, 0);
  assert.ok(quick.adjustments.curve < 0);
  assert.match(quick.highlight, /3 multi-card draw/);
  const [only] = scoreDraftPack({ ...args, cards: [court], pool: [{ ...court, quantity: 3 }] });
  assert.equal(only.pickOutlook.fallback, true);
  assert.equal(only.duplicate.candidateCopy, 4);
});

test('draw pressure excludes cycling through cards, cantrips, and incidental creature draw', () => {
  const pool = [byName.get("Witch's Mark"), { ...study, rulesText: 'Draw a card.' },
    { ...giant, rulesText: 'When this enters, draw two cards.' }, { ...study, rulesText: 'Each opponent draws two cards.' }];
  assert.equal(curveProfile(pool).draw, 0);
  assert.equal(curveProfile([court, study]).draw, 2);
  const removal = { name: 'Answer', manaCost: '{3}{R}{R}', typeLine: 'Sorcery', rulesText: 'Destroy target creature.' };
  const [fourth] = scoreDraftPack({ ...late, cards: [removal], pool: Array(3).fill(removal), seventeenLands: [rating(removal, 56)] });
  assert.equal(fourth.adjustments.duplicate, 0);
  assert.equal(fourth.adjustments.curve, 0);
  assert.ok(duplicateAdjustment(giant, [giant, giant]).score < duplicateAdjustment(alchemist, [alchemist, alchemist]).score);
});

test('Pick Two rechecks draw saturation after adding the first card', () => {
  const args = { ...late, format: 'Pick Two Draft', cards: [court, study, alchemist], pool: [court],
    seventeenLands: [rating(court, 60), rating(study, 56.6), rating(alchemist, 55.5)] };
  const recommendations = scoreDraftPack(args);
  assert.equal(recommendations[1].name, study.name);
  const pair = recommendPickTwoPair({ ...args, recommendations });
  assert.equal(pair.first.name, court.name);
  assert.equal(pair.second.name, alchemist.name);
});

test('matching trophies compare actual quantities and preserve cross-format damping', () => {
  const pool = [study, alchemist, { ...court, quantity: 2 }];
  const signal = (counts, format = 'PremierDraft') => evaluateArchetypeSignal({
    card: court, setCode: 'WOE', pool, format,
    corpus: { decks: counts.map((n, i) => createArchetypeDeck({
      id: 'deck-' + i, archetype: 'Izzet', record: '7-1', setCode: 'WOE', format: 'PremierDraft',
      cards: { [study.name]: 1, [alchemist.name]: 1, ...(n ? { [court.name]: n } : {}) }
    })) }
  });
  const few = signal([1, 1, 1, 2, 2, 0]);
  const many = signal([3, 3, 3, 3, 3, 0]);
  assert.deepEqual(few.copies.distribution, { 0: 1, 1: 3, 2: 2 });
  assert.equal(few.copies.repeated, 0);
  assert.equal(many.copies.repeated, 5);
  assert.ok(few.score < 0 && many.score > 0);
  assert.ok(!few.poolMatches.includes(court.name));
  assert.match(few.detail, /0\/6 ran 3\+ copies/);
  const fallback = signal([3, 3, 3, 3, 3, 0], 'QuickDraft');
  assert.match(fallback.detail, /cross-format/);
  assert.ok(fallback.score < many.score);
});

test('deck selection fills the high end and trims costly draw before comparable alternatives', () => {
  const cheap = Array.from({ length: 24 }, (_, i) => body('Two ' + i));
  const pool = [...cheap, giant, ...Array(4).fill(court)];
  const seventeenLands = [...cheap.map(c => rating(c, 55)), rating(giant, 53), rating(court, 58)];
  const [build] = buildLimitedDecks({ ...late, pool, preferredLane: lane, seventeenLands });
  assert.equal(build.summary.total, 40);
  assert.ok(build.mainDeck.some(c => c.name === giant.name));
  const [auto] = buildLimitedDecks({ ...late, pool, preferredLane: { ...lane, status: 'committed', mode: 'auto' }, seventeenLands });
  assert.ok(auto.mainDeck.some(c => c.name === giant.name));
  assert.equal(build.mainDeck.find(c => c.name === court.name).quantity, 2);
  assert.match(build.cuts.find(c => c.name === court.name).reasons.join(), /copy 3/);
});

test('modal token and draw spells share costly slots, while ordinary looting stays separate', () => {
  const make = byName.get('Make It So');
  const cloak = byName.get('Cloak and Phaser');
  const loot = { typeLine: 'Sorcery', manaCost: '{3}{R}', rulesText: 'Draw two cards, then discard a card.' };
  const profile = curveProfile([make, cloak, loot, study]);
  assert.equal(profile.draw, 3);
  assert.equal(profile.costlyDraw, 2);
  assert.ok(curvePressure(make, profile, 58).score < curvePressure(study, profile, 58).score);
  assert.ok(duplicateAdjustment(make, [make, make]).score < duplicateAdjustment(make, [make]).score);
});
