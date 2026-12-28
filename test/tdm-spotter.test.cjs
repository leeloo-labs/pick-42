'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { gzipSync } = require('node:zlib');
const { File } = require('node:buffer');
const { fileLineSource } = require('../src/web/file-lines.js');
const { createLocalStore } = require('../src/draft-app/local-store.cjs');
const { createSpotter, spotInteractions } = require('../src/draft/synergies/spotter.cjs');
const { validReport, analyze } = require('../src/draft/synergies/game-data.cjs');
const { validReplays, analyzeReplays } = require('../src/draft/synergies/replay-data.cjs');
const { validDrafts, analyzeDrafts } = require('../src/draft/synergies/tdm-drafts.cjs');

const tdm = createSpotter().library('TDM');
const card = id => tdm.cards.find(c => c.id === id);
const entry = key => tdm.entries.find(e => e.key === key);
const dragon = card(40), focus = card(45), rebuke = card(114), messenger = card(208);

test('TDM covers 271 main cards, ten Special Guests and 13 separate Omen spell IDs', () => {
  assert.equal(tdm.screened, 39340);
  assert.equal(tdm.cards.length, 281);
  assert.equal(tdm.cards.filter(c => /^G/.test(c.id)).length, 10);
  assert.equal(tdm.cards.filter(c => c.omen).length, 13);
  const ids = tdm.cards.flatMap(c => c.omen ? [c.arenaId, c.omen.arenaId] : [c.arenaId]);
  assert.ok(ids.every(id => Number.isSafeInteger(id) && id > 0));
  assert.equal(new Set(ids).size, 294);
  assert.equal(new Set(tdm.entries.map(e => e.key)).size, tdm.entries.length);
  for (const e of tdm.entries) {
    const group = tdm.cards.filter(c => e.ids.includes(c.id));
    assert.equal(group.map(c => c.id).join('-'), e.key);
    if (e.ids.length === 3) {
      assert.equal(e.spells, null);
      assert.equal(tdm.reports.premier.pairs[e.key], undefined);
      continue;
    }
    assert.ok(tdm.reports.premier.pairs[e.key]);
    assert.ok(tdm.draft.pairs[e.ids.join('-')]);
    assert.ok(tdm.draft.pairs[[...e.ids].reverse().join('-')]);
    if (e.spells) {
      assert.ok(e.spells.every((id, i) => [card(e.ids[i]).arenaId, card(e.ids[i]).omen?.arenaId].includes(id)));
      assert.ok(tdm.replay.pairs[e.spells.join('-')]);
    }
  }
  assert.deepEqual(entry('40-45').spells, [dragon.omen.arenaId, focus.arenaId]);
  assert.equal(entry('179-G109').spells, null);
  assert.equal(entry('69-201').spells, null);
  assert.equal(entry('191-237').caution, true);
  assert.match(entry('9-26').title, /\{2\}\{W\}/);
  assert.match(entry('26-33').title, /\{1\}\{W\}/);
  assert.match(entry('7-27-235').detail, /Six attacking Warriors/);
});

test('TDM reports preserve distinct game, first-cast and pick denominators', () => {
  assert.deepEqual(Object.keys(tdm.reports), ['premier']);
  assert.ok(validReport(tdm.reports.premier, 'premier', 'TDM'));
  assert.ok(validReplays(tdm.replay, 'TDM'));
  assert.ok(validDrafts(tdm.draft));
  assert.equal(tdm.reports.premier.games, 552428);
  assert.equal(tdm.replay.games, 552428);
  assert.equal(tdm.draft.rows, 4255566);
  assert.equal(tdm.draft.decisions, 3951589);
  assert.deepEqual(tdm.reports.premier.pairs['114-208'].slice(6), [5872,3369]);
  assert.deepEqual(tdm.replay.pairs[rebuke.arenaId + '-' + messenger.arenaId], [1569,1347,1878,0,0]);
  assert.deepEqual(tdm.draft.pairs['114-208'], [36363,6589]);
  assert.deepEqual(tdm.draft.pairs['208-114'], [21689,4788]);
  assert.ok(!validDrafts({ ...tdm.draft, pairs: { a: [2,3] } }));
  assert.ok(!validDrafts({ ...tdm.draft, format: 'quick' }));
  assert.ok(!validReport(tdm.reports.premier, 'premier', 'WOE'));
  assert.ok(!validReplays(tdm.replay, 'WOE'));
});

test('TDM live matches understand double names, deck cuts and OUT without leaking to WOE', () => {
  const alias = { name: dragon.name + ' // ' + dragon.omen.name };
  const data = { draft: { setCode: 'tdm', format: 'Player Draft', pack: [alias] }, pool: [focus, rebuke, messenger],
    builds: [{ available: true, id: 'a', mainDeck: [rebuke, focus], lands: [], cuts: [messenger] }] };
  const result = spotInteractions(data);
  assert.ok(result.pack.includes('40-45'));
  assert.ok(result.pool.includes('114-208'));
  assert.ok(result.builds.a.cuts.includes('114-208'));
  assert.deepEqual(spotInteractions({ ...data, excludedNames: [dragon.name] }).pack, []);
  assert.deepEqual(spotInteractions({ ...data, draft: { ...data.draft, setCode: 'WOE' } }).pack, []);
  assert.equal(spotInteractions({ draft: {}, prepSet: 'tdm' }).set, 'TDM');
  assert.equal(spotInteractions({ ...data, draft: { ...data.draft, format: 'Quick Draft' } }).format, 'quick');
  assert.equal(createSpotter().library('WOE').draft, null);
});

function fixture(fields, rows) {
  const lines = [fields.map(name => JSON.stringify(name)).join(',')];
  for (const values of rows) lines.push(fields.map(key => values[key] ?? '0').join(','));
  return { openLines: () => lines };
}
const base = { expansion: 'TDM', event_type: 'PremierDraft', draft_id: 'synthetic', draft_time: '2025-04-15', game_time: '2025-04-15' };
function picks(changes, cards = tdm.cards) {
  const fields = ['expansion','event_type','draft_id','draft_time','pick', ...cards.flatMap(c => ['pack_card_' + c.name, 'pool_' + c.name])];
  return fixture(fields, changes.map(change => ({ ...base, ['pool_' + rebuke.name]: 2,
    ['pack_card_' + messenger.name]: 1, ['pack_card_' + dragon.name]: 1, pick: messenger.name, ...change })));
}

test('draft evidence counts distinct choices with copies, wheels and forced picks', async () => {
  const cards = [rebuke, messenger, dragon];
  const data = picks([{}, { pick: dragon.name }, { ['pack_card_' + dragon.name]: 0, ['pack_card_' + messenger.name]: 2 }], cards);
  const result = await analyzeDrafts(data, cards);
  assert.equal(result.rows, 3);
  assert.equal(result.decisions, 2);
  assert.deepEqual(result.pairs['114-208'], [2,1]);
  assert.deepEqual(result.pairs['208-114'], [0,0]);
  for (const change of [{ event_type: 'PickTwoDraft' }, { expansion: 'WOE' }, { pick: rebuke.name }, { ['pool_' + rebuke.name]: '0.5' }]) {
    await assert.rejects(analyzeDrafts(picks([{}, change], cards), cards));
  }
  await assert.rejects(analyzeDrafts(data));
});

test('Omen timing uses the printed deck slot but keeps the spell separate from its Dragon', async () => {
  const cards = [dragon, focus];
  const fields = ['expansion','event_type','draft_id','game_time','on_play','num_turns', ...cards.map(c => 'deck_' + c.name)];
  for (let n = 1; n <= 30; n++) {
    for (const side of ['user','oppo']) {
      for (const suffix of ['creatures_cast','non_creatures_cast','user_instants_sorceries_cast',
        'eot_user_creatures_in_play','eot_user_non_creatures_in_play','eot_user_life','eot_oppo_life']) {
        fields.push(side + '_turn_' + n + '_' + suffix);
      }
    }
  }
  const data = { ...base, on_play: 'True', num_turns: 7, ['deck_' + dragon.name]: 1, ['deck_' + focus.name]: 1,
    oppo_turn_2_user_instants_sorceries_cast: dragon.omen.arenaId, user_turn_5_non_creatures_cast: focus.arenaId,
    user_turn_6_creatures_cast: dragon.arenaId };
  const replay = changes => analyzeReplays(fixture(fields, [data, { ...data, ...changes }]), cards, 'TDM');
  const report = await replay({ oppo_turn_2_user_instants_sorceries_cast: 0 });
  assert.deepEqual(report.pairs[dragon.omen.arenaId + '-' + focus.arenaId], [1,0,0,0,0]);
  assert.deepEqual(report.pairs[dragon.arenaId + '-' + focus.arenaId], [0,0,2,0,0]);
  await assert.rejects(replay({ expansion: 'WOE' }));
  await assert.rejects(replay({ event_type: 'TradDraft' }));
});

test('TDM game imports reject wrong events and mixed sets', async () => {
  const cards = [rebuke, messenger];
  const fields = ['expansion','event_type','draft_id','game_time','main_colors','num_turns','on_play','user_game_win_rate_bucket','won',
    ...cards.flatMap(c => ['deck_' + c.name, 'opening_hand_' + c.name, 'drawn_' + c.name])];
  const data = { ...base, won: 'True', ['deck_' + rebuke.name]: 1, ['deck_' + messenger.name]: 1, ['drawn_' + rebuke.name]: 1 };
  const games = changes => analyze(fixture(fields, [data, { ...data, ...changes }]), cards, { research: false, set: 'TDM' });
  assert.deepEqual((await games({})).pairs['114-208'], [0,0,2,2,0,0,0,0]);
  await assert.rejects(games({ expansion: 'TRK' }));
  await assert.rejects(games({ event_type: 'ContenderDraft' }));
});

test('web gzip picks survive restart and failed imports in their own desktop storage slot', async () => {
  const saved = new Map();
  const storage = createLocalStore('/test', { writeJson: (path, data) => saved.set(path, data) }).synergyStorage;
  const spotter = createSpotter(storage);
  const input = new File([gzipSync(picks([{}]).openLines().join('\r\n'))], 'picks.csv.gz');
  await spotter.importGames(fileLineSource(input), 'TDM', 'draft');
  assert.equal(saved.size, 1);
  assert.ok([...saved.keys()][0].endsWith('synergy-tdm.json'));
  assert.ok(!JSON.stringify([...saved.values()]).includes('synthetic'));
  await assert.rejects(spotter.importGames(picks([{ expansion: 'WOE' }]), 'TDM', 'draft'));
  await assert.rejects(spotter.importGames(picks([{}]), 'WOE', 'draft'));
  const restored = createSpotter(storage);
  assert.deepEqual(restored.library('TDM').imported, ['draft']);
  assert.deepEqual(restored.library('TDM').draft.pairs['114-208'], [1,1]);
  assert.equal(restored.library('TDM').replay.games, 552428);
  assert.deepEqual(restored.library('WOE').imported, []);
  assert.deepEqual(restored.library('TRK').imported, []);
});
