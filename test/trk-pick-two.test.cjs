'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { File } = require('node:buffer');
const { gzipSync } = require('node:zlib');
const { fileLineSource } = require('../src/web/file-lines.js');
const { createSpotter } = require('../src/draft/synergies/spotter.cjs');
const { analyzeDrafts, validDrafts } = require('../src/draft/synergies/draft-data.cjs');
const { analyzeReplays, validReplays } = require('../src/draft/synergies/replay-data.cjs');

const trk = createSpotter().library('TRK');
const card = id => trk.cards.find(c => c.id === id);
const a = card(68), b = card(78), c = card(226);
const duo = a.arenaId + '-' + b.arenaId;
const name = card => card.id === 226 ? 'All Good Things . . .' : card.name;
const base = { expansion: 'TRK', event_type: 'PickTwoDraft', draft_id: 'private-pick-two', draft_time: '2026-12-12', game_time: '2026-12-12' };

test('TRK bundles Pick Two timing and both directions of draft choices separately from game outcomes', () => {
  const { reports, replay, draft, entries } = trk;
  assert.equal(reports['pick-two'].drafts, 32294);
  assert.equal(reports['pick-two'].games, 111815);
  assert.equal(reports.traditional.games, 20795);
  assert.equal(replay.games, 111815);
  assert.equal(replay.lastDate, '2026-12-25');
  assert.ok(validReplays(replay, 'TRK'));
  assert.ok(validDrafts(draft, 'TRK'));
  assert.equal(draft.rows, 686096);
  assert.equal(draft.decisions, 588092);
  assert.equal(draft.excludedDuplicates, 3);
  assert.deepEqual(draft.pairs['68-78'], [123,62]);
  assert.deepEqual(draft.pairs['78-68'], [54,24]);
  assert.deepEqual(draft.together['68-78'], [73,9]);
  assert.deepEqual(draft.together['190-207'], [920,146]);
  assert.deepEqual(replay.pairs[duo], [39,0,1,39,35,35]);
  for (const e of entries) {
    if (e.ids.length !== 2) {
      assert.equal(e.spells, null);
      assert.equal(draft.together[e.key], undefined);
      continue;
    }
    assert.ok(draft.together[e.key]);
    assert.ok(draft.pairs[e.ids.join('-')]);
    assert.ok(draft.pairs[[...e.ids].reverse().join('-')]);
    if (e.ids.some(id => /\bLand\b/.test(card(id).typeLine))) assert.equal(e.spells, null);
    if (e.spells) assert.ok(replay.pairs[e.spells.join('-')]);
  }
  assert.ok(!validDrafts({ ...draft, format: 'traditional' }, 'TRK'));
  assert.ok(!validDrafts({ ...draft, together: {} }, 'TRK'));
  assert.ok(!validReplays({ ...replay, format: 'premier' }, 'TRK'));
  assert.ok(!validReplays({ ...replay, pairs: { [duo]: [1,0,0,1,0,1] } }, 'TRK'));
});

function table(fields, rows) {
  const lines = [fields.map(name => '"' + name.replaceAll('"', '""') + '"').join(',')];
  for (const row of rows) lines.push(fields.map(key => row[key] ?? '0').join(','));
  return { openLines: () => lines };
}
function draftSource(changes, cards = [a,b,c]) {
  const fields = ['expansion','event_type','draft_id','draft_time','pick','pick_2',
    ...cards.flatMap(x => ['pack_card_' + name(x), 'pool_' + name(x)])];
  return table(fields, changes.map(change => ({ ...base, pick: b.name, pick_2: a.name,
    ['pack_card_' + a.name]: 1, ['pack_card_' + b.name]: 1, ['pack_card_' + name(c)]: 1, ...change })));
}

test('both pick slots count equally, pool copies count once, and simultaneous picks never enter the prior pool', async () => {
  const rows = [{}, { pick: a.name, pick_2: b.name }, { pick: name(c), pick_2: b.name, ['pool_' + a.name]: 2 },
    { ['pack_card_' + name(c)]: 0 }, { pick: a.name }, { pick: a.name, ['pack_card_' + a.name]: 2 }];
  const report = await analyzeDrafts(draftSource(rows), [a,b,c], 'TRK');
  assert.equal(report.rows, 6);
  assert.equal(report.decisions, 4);
  assert.equal(report.excludedDuplicates, 1);
  assert.deepEqual(report.pairs['68-78'], [1,1]);
  assert.deepEqual(report.pairs['78-68'], [0,0]);
  assert.deepEqual(report.together['68-78'], [4,2]);
  assert.deepEqual(report.together['78-226'], [4,1]);
  for (const change of [{ pick_2: '' }, { pick_2: 'Plains' }, { event_type: 'TradDraft' }, { expansion: 'TDM' }]) {
    await assert.rejects(analyzeDrafts(draftSource([{}, change]), [a,b,c], 'TRK'));
  }
  await assert.rejects(analyzeDrafts(draftSource([{ ['pack_card_' + name(c)]: 0 }]), [a,b,c], 'TRK'));
});

function replaySource(changes, cards = [a,b,c]) {
  const fields = ['expansion','event_type','draft_id','game_time','num_turns','on_play', ...cards.map(card => 'deck_' + name(card))];
  for (let n = 1; n <= 30; n++) {
    for (const side of ['user','oppo']) {
      for (const suffix of ['creatures_cast','non_creatures_cast','user_instants_sorceries_cast',
        'eot_user_creatures_in_play','eot_user_non_creatures_in_play','eot_oppo_non_creatures_in_play','eot_user_life','eot_oppo_life']) {
        fields.push(side + '_turn_' + n + '_' + suffix);
      }
    }
  }
  return table(fields, changes.map(change => ({ ...base, num_turns: 6, on_play: 'True',
    ['deck_' + a.name]: 1, ['deck_' + b.name]: 1,
    user_turn_2_non_creatures_cast: a.arenaId, user_turn_4_user_instants_sorceries_cast: b.arenaId,
    oppo_turn_3_eot_user_non_creatures_in_play: a.arenaId, oppo_turn_3_eot_user_life: 18,
    user_turn_4_eot_oppo_non_creatures_in_play: a.arenaId, user_turn_4_eot_user_life: 18, ...change })));
}

test('the control comparison needs both snapshots, a disappearance and a newly visible opponent permanent', async () => {
  const rows = [{}, { oppo_turn_3_eot_oppo_non_creatures_in_play: a.arenaId },
    { user_turn_4_eot_user_non_creatures_in_play: a.arenaId }, { user_turn_4_eot_user_life: 0 },
    { user_turn_4_eot_oppo_non_creatures_in_play: 0 }, { ['deck_' + a.name]: 0 }];
  const result = await analyzeReplays(replaySource(rows), [a,b,c], 'TRK');
  assert.deepEqual(result.pairs[duo], [5,0,0,4,3,1]);
  await assert.rejects(analyzeReplays(replaySource([{}, { event_type: 'PremierDraft' }]), [a,b,c], 'TRK'));
});

test('Pick Two draft and replay imports round-trip gzip, isolate reports and reject mixed files without losing the previous import', async () => {
  const saved = {};
  const store = { read: set => saved[set], write: (report,set) => { saved[set] = report; } };
  const spotter = createSpotter(store);
  for (const [kind, fixture] of [['draft',draftSource],['replay',replaySource]]) {
    const lines = fixture([{}], trk.cards).openLines().join('\r\n');
    const result = await spotter.importGames(fileLineSource(new File([gzipSync(lines)], 'test.csv.gz')), 'TRK', kind);
    assert.equal(result.format, 'pick-two');
    await assert.rejects(spotter.importGames(fixture([{}, { event_type: 'TradDraft' }], trk.cards), 'TRK', kind));
    await assert.rejects(spotter.importGames(fixture([{}], trk.cards), 'TDM', kind));
  }
  const restored = createSpotter(store).library('TRK');
  assert.deepEqual(restored.draft.together['68-78'], [1,1]);
  assert.deepEqual(restored.replay.pairs[duo], [1,0,0,1,1,1]);
  assert.equal(restored.reports['pick-two'].games, 111815);
  assert.deepEqual(Object.keys(saved), ['TRK']);
  assert.ok(!JSON.stringify(saved).includes('private-pick-two'));
});

test('the renderer shows the control comparison, co-picks and low sample labels only in Pick Two', async () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  function element(tag, style, text = '') {
    return {
      children: [], append(...items) { this.children.push(...items); }, addEventListener() {},
      get textContent() { return [text, ...this.children.map(item => item.textContent)].join(' ').trim(); }
    };
  }
  const nodes = {};
  const byId = id => nodes[id] ||= element('div');
  const view = vm.createContext({
    byId, element, setText() {}, percent: value => value.toFixed(1) + '%',
    window: { draftCompanion: { synergyLibrary: async set => createSpotter().library(set) } }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/draft-renderer/views/synergies.js'), 'utf8'), view);
  await view.loadSynergyData('TRK');
  const show = (format, key) => {
    byId('synergy-format').value = format;
    const panel = element('section');
    const entry = trk.entries.find(item => item.key === key);
    view.showReplayEvidence(entry, panel);
    view.showDraftEvidence(entry, panel);
    return panel.textContent;
  };
  for (const format of ['traditional', 'premier', 'quick', 'sealed', 'any']) {
    assert.equal(show(format, '68-78'), '');
  }
  const text = show('pick-two', '68-78');
  assert.match(text, /Replay timing · Pick Two/);
  assert.match(text, /LIMITED EVIDENCE/);
  assert.match(text, /In 35 of those games.*opponent’s side/);
  assert.match(text, /together in 9 of 73 packs/);
  assert.match(text, /62 of 123 offers/);
  assert.match(text, /24 of 54 offers/);
  assert.match(text, /3 invalid duplicate selections excluded/);
  assert.match(show('pick-two', '190-207'), /together in 146 of 920 packs/);
  assert.doesNotMatch(show('pick-two', '5-70-83'), /took both|took .* in/);
});
