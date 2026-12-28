'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { catalog, profile } = require('../src/draft/ratings/index.cjs');
const { analyzePoolSynergy, scoreDraftPack, manaValue, inferDraftLane } = require('../src/draft/blend-engine.cjs');
const { buildLimitedDecks, cardRoles } = require('../src/draft/deck-builder.cjs');
const { createArchetypeDeck } = require('../src/draft/archetype-corpus.cjs');

const cards = new Map(Object.values(catalog()).map(card => [card.name, card]));
const get = name => cards.get(name);
const seventeenLands = profile('woe').slots.premier.data;

test('Goddric can benefit from its granted Dragon ability without other Dragons', () => {
  const card = get('Goddric, Cloaked Reveler');
  const synergy = analyzePoolSynergy(card, []);
  assert.equal(synergy.score, 0);
  assert.ok(!synergy.reasons.some(reason => /no Dragon/.test(reason.detail)));
  assert.ok(analyzePoolSynergy({ ...card, rulesText: 'Dragons you control get +1/+0.' }, []).score < 0);
  assert.ok(analyzePoolSynergy(card, [{ typeLine: 'Creature — Dragon' }]).score > 0);
});

test('a committed or locked Izzet lane ignores Azorius trophy inclusion for Torch the Tower', () => {
  const pool = ['Sleep-Cursed Faerie', 'Ice Out'].map(get);
  const decks = Array.from({ length: 6 }, (_, i) => createArchetypeDeck({
    id: 'az-' + i, setCode: 'WOE', format: 'PremierDraft', record: '7-1', archetype: 'Azorius',
    cards: { 'Sleep-Cursed Faerie': 1, 'Ice Out': 1, ...(i === 0 ? { 'Torch the Tower': 1 } : {}) }
  }));
  const args = { cards: [get('Torch the Tower')], pool, seventeenLands, setCode: 'WOE', format: 'PremierDraft', archetypeCorpus: { decks } };
  const rank = (status, colors) => scoreDraftPack({ ...args, lane: { colors, status, confidence: 95 } })[0];
  assert.ok(rank('committed', ['W', 'U']).adjustments.archetype < 0);
  for (const status of ['committed', 'locked']) {
    const card = rank(status, ['U', 'R']);
    assert.equal(card.adjustments.archetype, 0);
    assert.equal(card.metrics.archetype.available, false);
    assert.ok(!card.reasons.some(reason => /Azorius/.test(reason)));
  }
});

test('Izzet deck counts both Torches, Ice Out and Cut In as interaction', () => {
  const pool = ['Torch the Tower', 'Torch the Tower', 'Ice Out', 'Cut In',
    ...Array(10).fill('Harried Spearguard'), ...Array(9).fill('Living Lectern')].map(get);
  for (const card of pool.slice(0, 4)) assert.ok(cardRoles(card).interaction, card.name);
  const build = buildLimitedDecks({ pool, seventeenLands }).find(entry => entry.available);
  assert.equal(build.summary.interaction, 4);
  assert.equal(manaValue('{X}{R}'), 1);
});

test('Role token reminder text does not require a Role in the pool', () => {
  for (const name of ['Cut In', 'Living Lectern', 'Twisted Fealty', "Witch's Mark"]) {
    const synergy = analyzePoolSynergy(get(name), []);
    assert.ok(!synergy.requirements.some(r => r.subtype === 'Role'), name);
  }
  const [card] = scoreDraftPack({ cards: [get('Cut In')], seventeenLands, setCode: 'WOE' });
  assert.match(card.highlight, /interaction/);
});

test('an early two-color pool waits for stronger evidence before showing a lean', () => {
  const pool = ['Sleep-Cursed Faerie', 'Twisted Fealty', 'Ice Out', 'Torch the Tower'].map(get);
  const args = { pool, seventeenLands, setCode: 'WOE', format: 'PremierDraft', packNumber: 1, pickNumber: 5 };
  assert.equal(inferDraftLane(args).status, 'open');
  const established = inferDraftLane({ ...args, pool: [...pool, ...pool, ...pool], pickNumber: 13 });
  assert.equal(established.status, 'committed');
  assert.deepEqual([...established.colors].sort(), ['R', 'U']);
});
