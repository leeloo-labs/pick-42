'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { gzipSync } = require('node:zlib');
const { File } = require('node:buffer');
const { fileLineSource } = require('../src/web/file-lines.js');
const { normalizeCardName } = require('../src/draft/csv.cjs');
const { createSpotter, spotInteractions } = require('../src/draft/synergies/spotter.cjs');
const { analyze, validReport, screen } = require('../src/draft/synergies/game-data.cjs');
const { cards, entries, reports, screened } = createSpotter().library();
const card = id => cards.find(item => item.id === id);

test('TRK and Stardates cover all 336 nonbasic cards with a single canonical key per play', () => {
  assert.equal(cards.length, 336);
  assert.equal(cards.filter(item => String(item.id).startsWith('S')).length, 30);
  assert.equal(new Set(cards.map(item => item.id)).size, 336);
  assert.equal(new Set(cards.map(item => item.arenaId).filter(Number.isSafeInteger)).size, 336);
  assert.equal(new Set(cards.map(item => normalizeCardName(item.name))).size, 336);
  assert.ok(cards.every(item => item.oracleText && item.typeLine && item.name));
  assert.equal(screened, 56280);
  assert.equal(new Set(entries.map(item => item.key)).size, entries.length);
  assert.ok(entries.some(item => item.caution));
  assert.ok(entries.some(item => item.origin === 'pattern'));
  assert.ok(entries.some(item => item.ids.length === 3));
  for (const { key, ids, title, detail } of entries) {
    assert.ok([2, 3].includes(ids.length) && title && detail);
    assert.deepEqual(cards.filter(item => ids.includes(item.id)).map(item => String(item.id)), key.split('-'));
    assert.equal(new Set(ids).size, ids.length);
  }
});

test('bundled samples only cover pairs in the library and never mix events', () => {
  const keys = entries.filter(item => item.ids.length === 2).map(item => item.key).sort();
  for (const format of ['premier', 'pick-two', 'traditional']) {
    assert.ok(validReport(reports[format], format));
    assert.deepEqual(Object.keys(reports[format].pairs).sort(), keys);
    assert.equal(validReport(reports[format], 'quick'), false);
  }
  assert.equal(reports.premier.games, 194362);
  assert.equal(reports.premier.excludedContender, 6417);
  assert.equal(reports['pick-two'].games, 111815);
  assert.deepEqual(reports.premier.pairs['68-78'].slice(6), [153, 108]);
  assert.deepEqual(reports['pick-two'].pairs['68-78'].slice(6), [45, 41]);
});

function spot({ setCode = 'TRK', format = 'Player Draft', pool = [], pack = [], excluded = [], builds = [], isSealed = false }) {
  return spotInteractions({
    draft: { setCode, format, pack: pack.map(card), isSealed },
    pool: pool.map(card), excludedNames: excluded.map(id => normalizeCardName(card(id).name)), builds, prepFormat: 'quick'
  });
}

test('pack links work both ways, respect OUT, avoid duplicate alerts and never cross sets', () => {
  for (const [a, b] of [[23, 20], [20, 23]]) {
    const hit = spot({ pool: [a], pack: [b, b] });
    assert.equal(hit.format, 'premier');
    assert.deepEqual(hit.pack, ['20-23']);
    assert.equal(hit.byCard[card(b).name].length, 1);
    assert.deepEqual(spot({ pool: [a], pack: [b], excluded: [b] }).pack, []);
    assert.deepEqual(spot({ pool: [a], pack: [b], excluded: [a] }).pack, []);
    assert.deepEqual(spot({ pool: [a], pack: [b], setCode: 'SOS' }).pack, []);
  }
  const complete = spot({ pool: [23, 20], pack: [20] });
  assert.deepEqual(complete.pool, ['20-23']);
  assert.deepEqual(complete.pack, []);
});

test('two cards from one pack only complete a line in Pick Two', () => {
  const format = 'Pick Two Draft';
  assert.deepEqual(spot({ pack: [68, 78] }).pack, []);
  const pair = spot({ pack: [68, 78], format });
  assert.deepEqual(pair.pack, ['68-78']);
  assert.equal(pair.format, 'pick-two');
  for (const id of [68, 78]) assert.equal(pair.byCard[card(id).name][0].picks, 2);
  const triple = { pack: [70, 83], pool: [5] };
  assert.ok(!spot(triple).pack.includes('5-70-83'));
  assert.ok(spot({ ...triple, format }).pack.includes('5-70-83'));
  assert.ok(!spot({ pack: [5, 70, 83], format }).pack.includes('5-70-83'));
});

test('sealed builds distinguish a complete line from one cut, including lands', () => {
  const base = { available: true, mainDeck: [card(205)], cuts: [], lands: [card(293)] };
  const result = spot({
    isSealed: true, format: 'Sealed', pool: [205, 293, 20], pack: [23],
    builds: [{ ...base, id: 'main' }, { ...base, id: 'cut', lands: [], cuts: [card(293)] },
      { ...base, id: 'both-cut', mainDeck: [], lands: [], cuts: [card(205), card(293)] }, { id: 'missing', available: false }]
  });
  assert.equal(result.format, 'sealed');
  assert.deepEqual(result.pack, []);
  assert.ok(result.builds.main.deck.includes('205-293'));
  assert.ok(result.builds.cut.cuts.includes('205-293'));
  assert.deepEqual(result.builds['both-cut'].cuts, []);
  assert.equal(result.builds.missing, undefined);
  assert.equal(reports.sealed, undefined);
});

const sample = [card(1), card(2)];
const header = items => ['expansion,event_type,draft_id,game_time,main_colors,num_turns,on_play,user_game_win_rate_bucket,won',
  ...items.flatMap(item => ['deck_', 'opening_hand_', 'drawn_', 'tutored_'].map(prefix => JSON.stringify(prefix + item.name)))].join(',');
const row = (data, event = 'PremierDraft', won = 'True') =>
  ['TRK', event, 'private-draft-id', '2026-11-30 01:02:03', 'WU', '9', 'True', '0.55', won, ...data].join(',');
const source = (...lines) => ({ openLines: () => lines });

test('game data counts each game once by kept opener or draws, ignores tutors, sideboards and Contender', async () => {
  const input = source(header(sample),
    row([1,1,0,0, 1,1,0,0], 'ContenderDraft'),
    row([1,0,0,1, 1,0,0,0]),
    row([2,1,1,0, 1,0,0,1], 'PremierDraft', 'False'),
    row([1,0,0,0, 1,0,1,0]),
    row([1,1,0,0, 2,0,2,0]),
    row([0,0,0,0, 1,0,1,0]));
  const result = await analyze(input, sample);
  assert.deepEqual(result.pairs['1-2'], [1,1, 1,0, 1,1, 1,1]);
  assert.equal(result.games, 5);
  assert.equal(result.drafts, 1);
  assert.equal(result.excludedContender, 1);
  assert.deepEqual(result.candidates, []);
  assert.ok(!JSON.stringify(result).includes('private-draft-id'));
  assert.deepEqual(await analyze(input, sample, { research: false }), result);
  assert.equal(screen([50,0,50,0,50,0,49,0], [0,0,0,5]), null);
  assert.ok(screen([50,0,50,0,50,0,50,0], [0,0,0,5]) > 0);
});

test('incomplete, mixed-format and mismatched set data fail closed', async () => {
  const cells = [1,0,0,0, 1,0,0,0];
  const first = header(sample);
  for (const lines of [
    [header([sample[0]]), row(cells)], [first, row(cells).replace('TRK', 'SOS')],
    [first, row(cells), row(cells, 'PickTwoDraft')], [first, row(cells, 'ContenderDraft'), row(cells, 'TradDraft')],
    [first, row(cells, 'QuickDraft')], [first, row(cells, 'PremierDraft', '')], [first, row([1,'',0,0, 1,0,0,0])],
    [first, row(cells.slice(1))], [first]
  ]) await assert.rejects(analyze(source(...lines), sample));
  for (const other of [{ set: 'SOS' }, { events: ['TradDraft'] }, { pairs: { '1-2': [0,1,0,0,0,0,0,0] } },
    { pairs: {} }, { wins: -1 }, { lastDate: 'invalid' }]) {
    assert.equal(validReport({ ...reports.premier, ...other }, 'premier'), false);
  }
});

test('web gzip import replaces one local format only and persists aggregate counts across sessions', async () => {
  let saved;
  const storage = { read: () => saved, write: data => { saved = data; } };
  const session = createSpotter(storage);
  const game = row(cards.flatMap(item => [68, 78].includes(item.id) ? [1,0,1,0] : [0,0,0,0]), 'PickTwoDraft');
  const file = new File([gzipSync(header(cards) + '\r\n' + game)], 'data.csv.gz');
  assert.deepEqual(await session.importGames(fileLineSource(file)), { games: 1, format: 'pick-two' });
  assert.deepEqual(Object.keys(saved), ['pick-two']);
  assert.ok(!JSON.stringify(saved).includes('private-draft-id'));
  await assert.rejects(session.importGames(source(header(cards), game.replace('TRK', 'SOS'))));
  const restored = createSpotter(storage).library();
  assert.deepEqual(restored.imported, ['pick-two']);
  assert.equal(restored.reports.premier.games, reports.premier.games);
  assert.deepEqual(restored.reports['pick-two'].pairs['68-78'], [0,0,0,0,0,0,1,1]);
  assert.deepEqual(restored.reports['pick-two'].pairs['20-23'], [0,0,0,0,0,0,0,0]);
});
