'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { aggregate } = require('../scripts/aggregate-ratings.cjs');
const manifest = require('../scripts/ratings-sets.json');
const library = require('../src/draft/ratings/index.cjs');
const { createSourceImportStore } = require('../src/draft-app/source-imports.cjs');
const { normalizeCardName } = require('../src/draft/csv.cjs');

const source = (...rows) => ({
  openLines: () => [
    'expansion,event_type,ignored,id,game_time,won,' + ['Card', 'Island'].flatMap(name =>
      ['opening_hand_', 'drawn_', 'tutored_', 'deck_', 'sideboard_'].map(prefix => prefix + name)).join(','),
    ...rows.map(row => row.replace('@', ',ignored,example,2026-11-15 10:00:00,'))
  ]
});

test('game aggregates count copies, exclude tutors from GNS, and isolate combined events', async () => {
  const input = source(
    'TRK,PremierDraft@True,1,2,1,5,0,0,0,0,35,0',
    'TRK,PremierDraft@False,0,0,0,2,1,0,0,0,38,0',
    'TRK,PremierDraft@True,1,1,0,2,0,0,0,0,37,0',
    'TRK,Contender@True,1,1,0,2,0,0,0,0,38,0'
  );
  const result = await aggregate(input, 'TRK', 'PremierDraftCombined');
  assert.equal(result.games, 2);
  assert.equal(result.skipped, 1);
  assert.deepEqual(result.excluded, { Contender: 1 });
  assert.deepEqual(result.cards[0], ['Card', 3,3, 1,3, 2,2, 5,7]);
  assert.doesNotMatch(JSON.stringify(result), /example/);
  await assert.rejects(aggregate(input, 'TRK', 'PremierDraft'), /Unexpected event/);
  await assert.rejects(aggregate(input, 'FRA', 'PremierDraftCombined'), /Unexpected set/);
  await assert.rejects(aggregate(source('TRK,PremierDraft@True,1'), 'TRK', 'PremierDraft'), /width/);
});

test('minimum sample applies separately to each basis and IIH requires both genuine rates', () => {
  const m = library.measurement;
  const first = m(['A', 60,100, 51,100, 10,20, 111,200]);
  assert.equal(first.winRateBasis, 'GIH');
  assert.equal(first.improvementInHand, 9);
  const sparse = m(['B', 50,99, 51,100, 30,60, 105,210]);
  assert.equal(sparse.winRateBasis, 'GP');
  assert.equal(sparse.gamesInHand, 210);
  assert.equal(sparse.gihWinRate, 50);
  assert.equal(sparse.improvementInHand, null);
  assert.equal(m(['C', 50,100, 25,50, 30,60, 75,150]).improvementInHand, null);
  assert.equal(m(['D', 0,0, 0,0, 0,0, 0,99]).gihWinRate, null);
});

test('each manifest event is usable offline with identity mappings and distinct ratings slots', () => {
  const names = new Set(Object.values(library.catalog()).map(c => normalizeCardName(c.name)));
  const store = createSourceImportStore(library);
  assert.equal(library.available.length, manifest.length);
  for (const {code, events} of manifest) {
    const data = require('../src/draft/ratings/data.json').sets[code];
    assert.deepEqual(Object.values(data.events).map(entry => entry.event).sort(), [...events].sort());
    for (const format of Object.keys(data.events)) {
      const slot = store.resolve('seventeenLands', format, code.toUpperCase());
      assert.equal(slot.format, format);
      assert.equal(slot.setCode, code);
      assert.ok(slot.rated > 0 && slot.bundled);
      assert.ok(slot.data.every(r => names.has(r.key)), code);
      assert.equal(store.resolve('untapped', format, code), null);
    }
    assert.equal(store.resolve('seventeenLands', 'quick', code), null);
  }
  assert.deepEqual(store.backupEntries(), []);
});

test('a personal exact slot wins, a broken one blocks substitution and shared files stay explicit', () => {
  const store = createSourceImportStore(library);
  const source = 'seventeenLands';
  const row = library.profile('trk').slots.premier.data.find(r => r.gihWinRate);
  store.remember(source, 'shared.csv', 'any', null, [row], 'trk');
  assert.ok(store.resolve(source, 'premier', 'trk').bundled);
  assert.equal(store.resolve(source, 'quick', 'trk').format, 'any');
  store.remember(source, 'mine.csv', 'premier', null, [row], 'trk');
  const wrong = [{ name: 'Unknown', key: 'unknown', gihWinRate: 50 }];
  assert.throws(() => store.validateImport(wrong, 'trk'), /do not match/);
  assert.throws(() => store.validateImport([{ ...row, gihWinRate: null }], 'trk'), /usable win rate/);
  assert.equal(store.resolve(source, 'premier', 'trk').label, 'mine.csv');
  store.remember(source, 'old.csv', 'premier', null, wrong, 'trk');
  assert.equal(store.resolve(source, 'premier', 'trk').mismatch, true);
  assert.deepEqual(store.activeData({format: 'premier', setCode: 'TRK'}).seventeenLands, []);
  assert.equal(store.backupEntries().length, 2);
});

test('a newly discovered set rejects a conflicting exact profile when its names arrive', () => {
  const store = createSourceImportStore(library);
  const one = { name: 'One', key: 'one', gihWinRate: 51 };
  const two = { name: 'Two', key: 'two', gihWinRate: 52 };
  store.remember('seventeenLands', 'exact.csv', 'premier', null, [one, two], 'xyz');
  store.remember('seventeenLands', 'shared.csv', 'any', null, [one], 'xyz');
  store.registerNames('xyz', new Set(['one', 'three']));
  const exact = store.resolve('seventeenLands', 'premier', 'XYZ');
  assert.equal(exact.mismatch, true);
  assert.deepEqual(exact.data, []);
  assert.equal(store.backupEntries()[0].data.length, 2);
});
