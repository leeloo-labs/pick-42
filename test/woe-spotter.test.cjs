'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { gzipSync } = require('node:zlib');
const { File } = require('node:buffer');
const { fileLineSource } = require('../src/web/file-lines.js');
const { createSpotter, spotInteractions } = require('../src/draft/synergies/spotter.cjs');
const { analyze, validReport } = require('../src/draft/synergies/game-data.cjs');
const { analyzeReplays, validReplays } = require('../src/draft/synergies/woe-replays.cjs');

const woe = createSpotter().library('WOE');
const card = id => woe.cards.find(item => item.id === id);
const saga = card(23), bounce = card(32), plans = card('W20'), grapple = card(83);
const steal = card(154), sword = card(221);

test('WOE screens the Premier draft sheet and all Enchanting Tales, distinguishing Adventure spells', () => {
  assert.equal(woe.screened, 52326);
  assert.equal(woe.cards.length, 324);
  assert.equal(woe.cards.filter(c => String(c.id).startsWith('W')).length, 63);
  const ids = woe.cards.flatMap(c => c.adventure ? [c.arenaId, c.adventure.arenaId] : [c.arenaId]);
  assert.equal(new Set(ids).size, 374);
  assert.equal(new Set(woe.entries.map(e => e.key)).size, woe.entries.length);
  assert.ok(woe.entries.some(e => e.caution));
  assert.ok(woe.entries.some(e => e.ids.length === 3));
  for (const entry of woe.entries) {
    assert.equal(woe.cards.filter(c => entry.ids.includes(c.id)).map(c => c.id).join('-'), entry.key);
    if (entry.ids.length === 2) assert.ok(woe.reports.premier.pairs[entry.key]);
    if (entry.spells) assert.ok(woe.replay.pairs[entry.spells.join('-')]);
  }
  assert.deepEqual(woe.entries.find(e => e.key === '154-221').spells, [steal.arenaId, sword.adventure.arenaId]);
});

test('historical replay evidence uses first casts, independent of the game data counts', () => {
  assert.deepEqual(Object.keys(woe.reports), ['premier']);
  assert.ok(validReport(woe.reports.premier, 'premier', 'WOE'));
  assert.ok(validReplays(woe.replay));
  assert.equal(woe.replay.games, 1024028);
  assert.equal(woe.replay.lastDate, '2023-10-15');
  assert.deepEqual(woe.replay.pairs[saga.arenaId + '-' + bounce.arenaId], [8109,451,4488,6458,5505]);
  assert.deepEqual(woe.replay.pairs[steal.arenaId + '-' + sword.adventure.arenaId], [225,1267,355,0,0]);
  assert.deepEqual(woe.replay.pairs[plans.arenaId + '-' + grapple.arenaId], [4938,624,2136,2472,2235]);
  assert.equal(woe.reports.premier.pairs['154-221'][6], 3026);
  assert.equal(createSpotter().library('TRK').replay.format, 'pick-two');
  assert.ok(!validReplays({ ...woe.replay, pairs: { x: [1,1,1,2,3] } }));
  assert.ok(!validReplays({ ...woe.replay, format: 'quick' }));
  assert.throws(() => createSpotter().library('WOT'), /Unsupported/);
});

test('WOE pack, pool, deck, OUT and set boundaries survive Adventure aliases and bonus sheet names', () => {
  const fullName = { name: sword.name + ' // ' + sword.adventure.name };
  const data = {
    draft: { setCode: 'woe', format: 'Player Draft', pack: [fullName, grapple] },
    pool: [steal, plans, saga, bounce],
    builds: [{ id: 'test', mainDeck: [steal, saga], cuts: [bounce], lands: [], available: true }]
  };
  const matches = spotInteractions(data);
  assert.equal(matches.set, 'WOE');
  assert.equal(matches.format, 'premier');
  assert.ok(matches.pack.includes('83-W20') && matches.pack.includes('154-221'));
  assert.ok(matches.pool.includes('23-32'));
  assert.ok(matches.builds.test.cuts.includes('23-32'));
  assert.ok(!spotInteractions({ ...data, excludedNames: [sword.name] }).pack.includes('154-221'));
  assert.deepEqual(spotInteractions({ ...data, draft: { ...data.draft, setCode: 'TRK' } }).pack, []);
  assert.equal(spotInteractions({ draft: {}, prepSet: 'woe' }).live, false);
});

function replayFile(changes, items = woe.cards) {
  const fields = ['expansion','event_type','draft_id','game_time','on_play','num_turns'];
  for (let n = 1; n <= 30; n++) {
    for (const side of ['user','oppo']) {
      for (const suffix of ['creatures_cast','non_creatures_cast','user_instants_sorceries_cast','oppo_instants_sorceries_cast',
        'eot_user_creatures_in_play','eot_user_non_creatures_in_play','eot_user_life','eot_oppo_life']) {
        fields.push(side + '_turn_' + n + '_' + suffix);
      }
    }
  }
  for (const item of items) fields.push('deck_' + item.name);
  const defaults = { expansion: 'WOE', event_type: 'PremierDraft', draft_id: 'private-event', game_time: '2023-09-12', on_play: 'True', num_turns: 5,
    ...Object.fromEntries(items.map(c => ['deck_' + c.name, '1'])) };
  const lines = [fields.map(field => JSON.stringify(field)).join(',')];
  for (const data of changes) lines.push(fields.map(key => data[key] ?? defaults[key] ?? '').join(','));
  return { openLines: () => lines };
}

const played = {
  user_turn_2_non_creatures_cast: plans.arenaId,
  user_turn_2_eot_user_non_creatures_in_play: plans.arenaId, user_turn_2_eot_user_life: 20,
  oppo_turn_2_user_instants_sorceries_cast: grapple.arenaId, oppo_turn_2_eot_user_life: 19
};

test('replays respect play/draw chronology and the player casting instants during an opposing turn', async () => {
  const source = replayFile([
    played, { ...played, on_play: 'False' }, { ...played, user_turn_2_user_instants_sorceries_cast: grapple.arenaId },
    { ...played, oppo_turn_2_user_instants_sorceries_cast: '', oppo_turn_2_oppo_instants_sorceries_cast: grapple.arenaId },
    { ...played, ['deck_' + plans.name]: 0 }, { ...played, oppo_turn_2_eot_user_non_creatures_in_play: plans.arenaId },
    { ...played, oppo_turn_2_eot_user_life: '0.0' },
    { user_turn_1_user_instants_sorceries_cast: [steal.arenaId, sword.adventure.arenaId, steal.arenaId].join('|') }
  ]);
  const result = await analyzeReplays(source);
  assert.deepEqual(result.pairs[plans.arenaId + '-' + grapple.arenaId], [3,1,1,2,1]);
  assert.deepEqual(result.pairs[steal.arenaId + '-' + sword.adventure.arenaId], [0,1,0,0,0]);
  assert.equal(result.pairs[steal.arenaId + '-' + sword.arenaId], undefined);
  assert.ok(!JSON.stringify(result).includes('private-event'));
});

test('web replay import is local, isolated from games and TRK, and survives failed imports', async () => {
  const saved = {};
  const store = { read: set => saved[set], write: (value, set) => { saved[set] = value; } };
  const spotter = createSpotter(store);
  const input = new File([gzipSync(replayFile([played]).openLines().join('\r\n'))], 'woe.csv.gz');
  await spotter.importGames(fileLineSource(input), 'WOE', 'replay');
  assert.deepEqual(Object.keys(saved), ['WOE']);
  assert.deepEqual(Object.keys(saved.WOE), ['replay']);
  for (const changes of [{ expansion: 'TRK' }, { event_type: 'TradDraft' }, { user_turn_2_non_creatures_cast: 'bad' }]) {
    await assert.rejects(spotter.importGames(replayFile([played, { ...played, ...changes }]), 'WOE', 'replay'));
  }
  await assert.rejects(spotter.importGames(replayFile([played]), 'TRK', 'replay'));
  await assert.rejects(spotter.importGames(replayFile([played]), 'WOE', 'games'));
  await assert.rejects(spotter.importGames(replayFile([played], [plans]), 'WOE', 'replay'));
  const restored = createSpotter(store).library('WOE');
  assert.equal(restored.replay.games, 1);
  assert.equal(restored.reports.premier.games, 1024028);
  assert.deepEqual(restored.imported, ['replay']);
  assert.deepEqual(createSpotter(store).library('TRK').imported, []);
  assert.ok(!JSON.stringify(saved).includes('private-event'));
});

test('WOE accepts the historical integral decimals but rejects fractional and incomplete data', async () => {
  const header = 'expansion,event_type,draft_id,game_time,main_colors,num_turns,on_play,user_game_win_rate_bucket,won,deck_Hatching Plans,opening_hand_Hatching Plans,drawn_Hatching Plans,deck_Candy Grapple,opening_hand_Candy Grapple,drawn_Candy Grapple';
  const games = (count, type = 'PremierDraft') => analyze({
    openLines: () => [header, ['WOE',type,'draft','2023-10-04','UB',9,'False','0.5','True',count,0,'1.0',1,1,0].join(',')]
  }, [plans, grapple], { set: 'WOE', research: false });
  assert.deepEqual((await games('1.0')).pairs['W20-83'], [0,0,0,0,0,0,1,1]);
  await assert.rejects(games('0.2'));
  await assert.rejects(games(''));
  await assert.rejects(games('1', 'PickTwoDraft'));
});
