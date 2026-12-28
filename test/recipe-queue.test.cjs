'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRecipeTasks, recipePlan, recipeProgress, taskId } = require('../src/draft/recipe-queue.js');

function sampleBuild() {
  return {
    excluded: [
      { name: 'White Card', quantity: 2, manaCost: '{1}{W}', typeLine: 'Creature' },
      { name: 'Off-color Land', quantity: 1, typeLine: 'Land' }
    ],
    mainDeck: [
      { name: 'Three Drop', quantity: 1, manaValue: 3, manaCost: '{2}{B}', typeLine: 'Creature' },
      { name: 'Two Drop', quantity: 22, manaValue: 2, manaCost: '{1}{G}', typeLine: 'Creature' }
    ],
    lands: [
      { name: 'Swamp', quantity: 8, basic: true, typeLine: 'Basic Land — Swamp' },
      { name: 'Mirkwood', quantity: 1, basic: false, typeLine: 'Land', colors: ['B', 'G'] },
      { name: 'Forest', quantity: 8, basic: true, typeLine: 'Basic Land — Forest' }
    ]
  };
}

test('recipe orders removals, spells, drafted lands, then basics', () => {
  const tasks = buildRecipeTasks(sampleBuild());

  assert.deepEqual(tasks.map((task) => task.phase), [
    'REMOVE EXTRAS', 'REMOVE EXTRAS',
    'SET SPELLS', 'SET SPELLS',
    'SET DRAFTED LANDS',
    'SET BASICS', 'SET BASICS'
  ]);
  assert.deepEqual(tasks.map((task) => task.card.name), [
    'Off-color Land', 'White Card', 'Two Drop', 'Three Drop', 'Mirkwood', 'Forest', 'Swamp'
  ]);
  assert.deepEqual(tasks.map((task) => task.target), [0, 0, 22, 1, 1, 8, 8]);
});

test('surplus copies of a kept card never produce a remove-extras task', () => {
  const build = sampleBuild();
  build.excluded.push({ name: 'Two Drop', quantity: 1, manaCost: '{1}{G}', typeLine: 'Creature' });
  const tasks = buildRecipeTasks(build);

  assert.deepEqual(tasks.filter((task) => task.kind === 'cut').map((task) => task.card.name), [
    'Off-color Land', 'White Card'
  ]);
  const kept = tasks.find((task) => task.kind === 'add' && task.card.name === 'Two Drop');
  assert.equal(kept.target, 22);
});

test('surplus copies of a kept drafted land never produce a remove-extras task', () => {
  const build = sampleBuild();
  build.excluded.push({ name: 'Mirkwood', quantity: 1, typeLine: 'Land' });
  const tasks = buildRecipeTasks(build);

  assert.deepEqual(tasks.filter((task) => task.kind === 'cut').map((task) => task.card.name), [
    'Off-color Land', 'White Card'
  ]);
  assert.equal(tasks.find((task) => task.card.name === 'Mirkwood').target, 1);
});

test('progress advances past confirmed and skipped tasks', () => {
  const tasks = buildRecipeTasks(sampleBuild());
  const done = new Set([tasks[0].id]);
  const skipped = new Set([tasks[1].id]);
  const progress = recipeProgress(tasks, done, skipped);

  assert.equal(progress.completed, 2);
  assert.equal(progress.remaining, tasks.length - 2);
  assert.equal(progress.current.id, tasks[2].id);
});

test('task identifiers change when the target quantity changes', () => {
  const original = { name: 'Bilbo’s Deadly Slice', quantity: 3, manaCost: '{1}{B}{B}', typeLine: 'Instant' };
  assert.notEqual(taskId('add', original), taskId('add', { ...original, quantity: 4 }));
});

test('incomplete, oversized, and invalid-quantity decks never generate recipe instructions', () => {
  for (const quantity of [1, 23, -1, 22.5, NaN]) {
    const build = sampleBuild();
    build.mainDeck[1].quantity = quantity;
    assert.deepEqual(buildRecipeTasks(build), []);
  }
  assert.deepEqual(buildRecipeTasks({ ...sampleBuild(), available: false }), []);
});


test('full-pool changes skip unchanged spells and lands and include OUT cards and trims', () => {
  const build = sampleBuild();
  const draft = { pool: [...build.excluded, ...build.mainDeck, build.lands[1],
    { name: 'Marked OUT' }, { ...build.mainDeck[0] }] };
  const plan = recipePlan(build, draft);
  assert.equal(plan.mode, 'pool');
  assert.deepEqual(plan.tasks.map(t => [t.card.name, t.from, t.target]), [
    ['Marked OUT', 1, 0], ['Off-color Land', 1, 0], ['White Card', 2, 0],
    ['Three Drop', 2, 1], ['Forest', undefined, 8], ['Swamp', undefined, 8]
  ]);
  assert.equal(recipePlan(build, draft, 'full').tasks.length, 8);
  assert.equal(recipePlan(build, { ...draft, isSealed: true }).mode, 'full');
});

test('saved Arena deck diff handles basics, additions, identical decks and incomplete snapshots', () => {
  const build = sampleBuild();
  const mainDeck = [...build.mainDeck, ...build.lands];
  const draft = { isSealed: true, pool: [...build.mainDeck, build.lands[1]], arenaDeck: { mainDeck } };
  const same = recipePlan(build, draft);
  assert.equal(same.mode, 'saved');
  assert.equal(same.tasks.length, 0);
  mainDeck.shift();
  mainDeck.push({ name: 'Island', typeLine: 'Basic Land — Island', quantity: 1 });
  const diff = recipePlan(build, draft);
  assert.deepEqual(diff.tasks.map(t => [t.card.name, t.from, t.target]), [['Island', 1, 0], ['Three Drop', 0, 1]]);
  mainDeck.push({ name: 'Unknown spell' });
  assert.equal(recipePlan(build, draft).mode, 'full');
  draft.isSealed = false;
  draft.arenaDeck.mainDeck = [build.lands[1]];
  assert.equal(recipePlan(build, draft).mode, 'full');
  assert.deepEqual(recipePlan({ ...build, available: false }, draft).tasks, []);
});
