'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDraftCompanion } = require('../src/draft-app/companion.cjs');
const { createSourceImportStore } = require('../src/draft-app/source-imports.cjs');
const { createCorpusStore } = require('../src/draft-app/corpus-store.cjs');
const { setDefinition } = require('../src/draft/set-definitions.cjs');

function session(decisions = { read: () => null, write: () => {} }, options = {}) {
  const catalog = structuredClone(require('../fixtures/demo-draft-cards.json'));
  const sourceStore = createSourceImportStore();
  sourceStore.loadSamples({
    seventeenLands: path.join(__dirname, '../fixtures/sample-17lands-hob.csv'),
    untapped: path.join(__dirname, '../fixtures/sample-untapped-hob.csv')
  });
  const corpusStore = createCorpusStore({
    catalog, setCodeExample: 'HOB', manualStoragePath: () => 'memory',
    io: { readText: () => 'null', writeJson: () => {} }
  });
  let saved = {};
  const companion = createDraftCompanion({
    decisions, catalog, demoCatalog: catalog, activeSet: setDefinition('hob'), sourceStore, corpusStore,
    settings: { read: () => saved, write: (patch) => { saved = { ...saved, ...patch }; } },
    reviews: { read: () => [], write: () => {} },
    ...options
  });
  return { companion, sourceStore };
}

const quickPack = (set = 'HOB') => JSON.stringify({
  EventName: `QuickDraft_${set}_20260820`, DraftPack: [103385, 103382, 103444],
  PickedCards: [], PackNumber: 0, PickNumber: 0
}) + '\n';

test('sample ratings and pair advice survive import notifications and setup errors', () => {
  const { companion, sourceStore } = session();
  companion.startDemo('pick-two');
  const before = companion.viewModel();
  // A real import is deliberately very different from the sample ratings.
  sourceStore.remember('seventeenLands', 'new.csv', 'any', 'new.csv', [
    { name: before.recommendations[0].name, gihWinRate: 1, gamesInHand: 10000 }
  ]);
  for (const kind of ['live', 'error', 'loading']) {
    companion.setStatus({ kind, message: 'An operation updated the status' });
    const after = companion.viewModel();
    assert.equal(after.sessionMode, 'demo');
    assert.equal(after.recommendationGate.kind, 'demo');
    assert.equal(after.sources.seventeenLands.kind, 'sample');
    assert.deepEqual(after.recommendations, before.recommendations);
    assert.deepEqual(after.pickPair, before.pickPair);
  }
  companion.advanceDemo();
  assert.equal(companion.draftState().pool.length, 2);
});

test('connecting a real log ends sample mode before its first pack is parsed', () => {
  const { companion } = session();
  companion.startDemo();
  companion.beginLogSession();
  companion.feedLog(quickPack('SOS'));
  const model = companion.viewModel();
  assert.equal(model.sessionMode, 'live');
  assert.equal(model.demo, null);
  assert.equal(model.sources.seventeenLands.kind, 'none');
  assert.doesNotMatch(model.sources.seventeenLands.label, /sample/i);
  assert.equal(model.recommendationGate.ready, false);
  assert.equal(companion.activeSetInfo().code, 'sos');
  // A delayed sample notification or hidden Next button cannot revive sample data.
  companion.setStatus({ kind: 'demo', message: 'Stale sample notification' });
  companion.advanceDemo();
  assert.deepEqual(companion.draftState(), model.draft);
  assert.equal(companion.viewModel().sources.seventeenLands.kind, 'none');
});

test('starting a sample keeps the chosen prep set while using the boot-set fixtures', () => {
  const { companion } = session();
  companion.beginLogSession();
  companion.feedLog(quickPack('SOS'));
  companion.startDemo();
  const model = companion.viewModel();
  assert.equal(companion.activeSetInfo().code, 'sos');
  assert.equal(model.draft.setCode, 'HOB');
  assert.equal(model.recommendationGate.kind, 'demo');
});

test('low-coverage packs retain source measurements and pause ranking', () => {
  const { companion, sourceStore } = session();
  const csv = fs.readFileSync(path.join(__dirname, '../fixtures/sample-17lands-hob.csv'), 'utf8');
  sourceStore.remember('seventeenLands', 'one-card.csv', 'quick', 'one-card.csv',
    sourceStore.parse('seventeenLands', csv).filter((row) => row.name === 'Fíli the Pathfinder'));
  companion.beginLogSession();
  companion.feedLog(quickPack());
  const model = companion.viewModel();
  assert.equal(model.recommendationGate.ready, false);
  assert.equal(model.recommendationGate.kind, 'low-coverage');
  assert.ok(model.recommendations.some(card => card.metrics.seventeenLands?.gihWinRate === 66));
  assert.ok(model.recommendations.every(card => !card.eligible && card.score === null && card.dataScore === null));
});

test('live single-source packs retain partial rankings after setup errors', () => {
  const { companion, sourceStore } = session();
  sourceStore.loadCsv('seventeenLands', path.join(__dirname, '../fixtures/sample-17lands-hob.csv'), 'quick');
  companion.beginLogSession();
  companion.feedLog(quickPack());
  companion.setStatus({ kind: 'error', message: 'Unrelated import failed' });
  const model = companion.viewModel();
  assert.equal(model.sessionMode, 'live');
  assert.equal(model.recommendationGate.kind, 'partial');
  assert.equal(model.recommendations[0].name, 'Fíli the Pathfinder');
  assert.ok(Number.isFinite(model.recommendations[0].score));
});


test('preparing another set does not replace the live draft ratings profile', () => {
  const { companion, sourceStore } = session();
  const csv = fs.readFileSync(path.join(__dirname, '../fixtures/sample-17lands-hob.csv'), 'utf8');
  const rows = sourceStore.parse('seventeenLands', csv);
  sourceStore.remember('seventeenLands', 'hob.csv', 'quick', 'hob.csv', rows, 'hob');
  sourceStore.remember('seventeenLands', 'sos.csv', 'quick', 'sos.csv', rows.map((row) => ({ ...row, gihWinRate: 1 })), 'sos');
  companion.beginLogSession(); companion.feedLog(quickPack());
  const before = companion.viewModel();
  companion.setActiveSet('sos');
  const after = companion.viewModel();
  assert.deepEqual(after.recommendations, before.recommendations);
  assert.equal(after.sources.seventeenLands.setCode, 'hob');
  assert.equal(after.setPrep.imports.seventeenLands.quick.label, 'sos.csv');
  companion.setActiveSet('hob');
  assert.equal(companion.viewModel().setPrep.imports.seventeenLands.quick.label, 'hob.csv');
});


test('decision history skips historical scans and captures the current live pack after the scan', () => {
  let stored;
  const { companion } = session({ read: () => null, write: (value) => { stored = value; } });
  companion.beginLogSession(); companion.feedLog(quickPack());
  assert.equal(companion.viewModel().decisionHistory.entries.length, 0);
  companion.completeLogScan();
  const entry = companion.viewModel().decisionHistory.entries[0];
  const record = companion.decisionDetails(entry.id);
  assert.equal(record.gate.ready, false);
  assert.equal(record.recommendations.every((card) => card.score === null && card.adjustments === null), true);
  assert.deepEqual(record.recommended, []);
  assert.equal(stored.records.length, 1);
  companion.feedLog(JSON.stringify({ EventName: 'QuickDraft_HOB_20260820', PickedCards: [103385] }) + '\n');
  assert.equal(companion.decisionDetails(entry.id).actual[0].grpId, 103385);
  companion.logRotated(); companion.feedLog(quickPack('SOS'));
  assert.equal(companion.viewModel().decisionHistory.entries.length, 1);
});

test('sample decision history records the conditional Pick Two pair and remains session-only', () => {
  let writes = 0;
  const { companion } = session({ read: () => null, write: () => writes++ });
  companion.startDemo('pick-two');
  const model = companion.viewModel(), entry = model.decisionHistory.entries[0];
  const record = companion.decisionDetails(entry.id);
  assert.deepEqual(record.recommended, [model.pickPair.first.name, model.pickPair.second.name]);
  assert.deepEqual(record.pair, model.pickPair);
  companion.advanceDemo();
  assert.equal(companion.decisionDetails(entry.id).actual.length, 2);
  assert.equal(writes, 0);
  companion.startDemo(); assert.equal(companion.viewModel().decisionHistory.entries.length, 1);
});

test('PREP discovers future sets, keeps offline choices, and restores custom selection', async () => {
  let saved = {};
  let offline = false;
  const options = {
    settings: { read: () => saved, write: (patch) => { saved = { ...saved, ...patch }; } },
    scryfall: {
      listSets: async () => {
        if (offline) throw new Error('Offline');
        return [{ code: 'xyz', name: 'Future draft set', releasedAt: '2027-01-01' }];
      },
      readCache: async () => null,
      load: async () => { throw new Error('No card data yet'); }
    }
  };
  const { companion } = session(undefined, options);
  let model = await companion.refreshSetCatalog();
  assert.ok(model.setPrep.availableSets.some((set) => set.code === 'fra' && set.name === 'Reality Fracture'));
  assert.ok(model.setPrep.availableSets.some((set) => set.code === 'xyz'));
  companion.setActiveSet(' XYZ ');
  companion.setPrepFormat('pick-two');
  await companion.retrySetCards();
  assert.equal(companion.activeSetInfo().name, 'Future draft set');
  assert.equal(companion.viewModel().setPrep.ratingsStatus, 'none');
  offline = true;
  model = await companion.refreshSetCatalog();
  assert.equal(model.setPrep.catalogStatus.kind, 'error');
  assert.ok(model.setPrep.availableSets.some((set) => set.code === 'xyz' && set.active));
  const restored = session(undefined, options).companion;
  restored.hydrate();
  assert.equal(restored.activeSetInfo().name, 'Future draft set');
  assert.equal(restored.viewModel().setPrep.format, 'pick-two');
  restored.setActiveSet('abc');
  restored.setActiveSet('fra');
  assert.ok(restored.viewModel().setPrep.availableSets.some((set) => set.code === 'abc'));
  for (const invalid of ['', '../fra', 'Reality Fracture', 'legacy', 123]) {
    assert.throws(() => restored.setActiveSet(invalid), /set code/);
    assert.equal(restored.activeSetInfo().code, 'fra');
  }
});

test('PREP shows unknown sets from restored imports and rejects mismatched card payloads', async () => {
  const { companion, sourceStore } = session(undefined, {
    scryfall: {
      readCache: async () => ({ setCode: 'hob', cards: [{ name: 'Attercop', imageUris: {} }] }),
      load: async () => ({ setCode: 'hob', cards: [{ name: 'Attercop', imageUris: {} }] })
    }
  });
  sourceStore.remember('seventeenLands', 'xyz.csv', 'premier', 'xyz.csv', [{ name: 'Attercop', gihWinRate: 60 }], 'xyz');
  assert.ok(companion.viewModel().setPrep.availableSets.some((set) => set.code === 'xyz'));
  companion.setActiveSet('xyz');
  await companion.retrySetCards();
  const prep = companion.viewModel().setPrep;
  assert.equal(prep.ratingsStatus, 'none');
  assert.equal(prep.items.find((item) => item.id === 'images').ready, false);
  assert.equal(companion.viewModel().scryfall.kind, 'offline');
});

test('Sealed loads automatically into complete builds, preserves OUT choices, and records no pick decisions', () => {
  const { companion, sourceStore } = session();
  sourceStore.loadCsv('seventeenLands', path.join(__dirname, '../fixtures/sample-17lands-hob.csv'), 'sealed', 'Sealed ratings', 'hob');
  companion.beginLogSession();
  companion.feedLog(fs.readFileSync(path.join(__dirname, '../fixtures/sealed-course.log'), 'utf8'));
  let model = companion.viewModel();
  assert.equal(model.draft.isSealed, true);
  assert.equal(model.sources.seventeenLands.activeFormat, 'sealed');
  assert.equal(model.recommendations.length, 0);
  assert.equal(model.decisionHistory.entries.length, 0);
  assert.ok(model.deckBuilds.some((build) => build.available && build.summary.total === 40));
  const name = model.deckBuilds[0].mainDeck[0].name;
  companion.setPoolCardExcluded(name, true);
  model = companion.viewModel();
  assert.equal(model.draft.pool.length, 84);
  assert.ok(model.poolSummary.excludedTotal > 0);
  assert.ok(model.deckBuilds.every((build) => !build.mainDeck.some((card) => card.name === name)));
  companion.setPrepFormat('traditional-sealed');
  assert.equal(companion.viewModel().setPrep.format, 'traditional-sealed');
  assert.equal(companion.exportBackup().ratings[0].format, 'sealed');
});

test('Star Trek spotter follows visible Arena identities and OUT without enabling unrated picks', () => {
  const { companion } = session();
  const { cards } = companion.synergyLibrary();
  const ghost = cards.find(card => card.id === 20);
  const saga = cards.find(card => card.id === 23);
  companion.augmentCatalog({ 910020: ghost, 910023: saga });
  companion.beginLogSession();
  companion.feedLog(JSON.stringify({
    EventName: 'QuickDraft_TRK_20261218', DraftPack: [910020], PickedCards: [910023], PackNumber: 0, PickNumber: 1
  }) + '\n');
  const before = companion.viewModel();
  assert.deepEqual(before.synergies.pack, ['20-23']);
  assert.equal(before.synergies.format, 'quick');
  assert.equal(before.recommendationGate.ready, false);
  assert.equal(before.recommendations[0].score, null);
  assert.equal(before.recommendations[0].contextualRank, null);
  assert.deepEqual(companion.setPoolCardExcluded(saga.name, true).synergies.pack, []);
  assert.deepEqual(companion.setPoolCardExcluded(saga.name, false).synergies.pack, ['20-23']);
});

test('Premier WOE flashback uses the live set and the Adventure face for replay timing', () => {
  const { companion } = session();
  const woe = companion.synergyLibrary('WOE');
  const fealty = woe.cards.find(card => card.id === 154);
  const sword = woe.cards.find(card => card.id === 221);
  companion.augmentCatalog({ [fealty.arenaId]: fealty, [sword.arenaId]: sword });
  companion.beginLogSession();
  companion.feedLog(JSON.stringify({
    EventName: 'PremierDraft_WOE_20261222', DraftPack: [sword.arenaId], PickedCards: [fealty.arenaId], PackNumber: 0, PickNumber: 1
  }) + '\n');
  const model = companion.viewModel();
  assert.equal(model.synergies.set, 'WOE');
  assert.equal(model.synergies.format, 'premier');
  assert.deepEqual(model.synergies.pack, ['154-221']);
  assert.equal(model.recommendationGate.ready, false);
  assert.deepEqual(companion.setPoolCardExcluded(fealty.name, true).synergies.pack, []);
});

test('TDM Premier follows the live pack and does not enable rankings without ratings', () => {
  const { companion } = session();
  const { cards } = companion.synergyLibrary('TDM');
  const rebuke = cards.find(card => card.id === 114);
  const messenger = cards.find(card => card.id === 208);
  companion.augmentCatalog({ [rebuke.arenaId]: rebuke, [messenger.arenaId]: messenger });
  companion.beginLogSession();
  companion.feedLog(JSON.stringify({
    EventName: 'PremierDraft_TDM_20261226', DraftPack: [messenger.arenaId], PickedCards: [rebuke.arenaId], PackNumber: 0, PickNumber: 1
  }) + '\n');
  const model = companion.viewModel();
  assert.equal(model.synergies.set, 'TDM');
  assert.equal(model.synergies.format, 'premier');
  assert.deepEqual(model.synergies.pack, ['114-208']);
  assert.equal(model.recommendationGate.ready, false);
  assert.deepEqual(companion.setPoolCardExcluded(rebuke.name, true).synergies.pack, []);
});

test('fresh offline session follows an Arena pack without prep and isolates an unknown set and Quick Draft', () => {
  const library = require('../src/draft/ratings/index.cjs');
  const sourceStore = createSourceImportStore(library);
  const catalog = library.catalog();
  const { companion } = session(undefined, { sourceStore, catalog });
  companion.hydrate();
  const idle = companion.viewModel();
  assert.equal(idle.sessionMode, 'idle');
  assert.equal(idle.setPrep.setCode, library.available[0].code);
  assert.equal(idle.setPrep.format, 'premier');
  assert.equal(idle.setPrep.ratingsStatus, 'partial');
  for (const [code, format, event] of [['HOB', 'premier', 'PremierDraft'], ['TRK', 'pick-two', 'PickTwoDraft']]) {
    const ids = new Map(Object.entries(catalog).map(([id, card]) => [card.name, id]));
    const pack = library.profile(code.toLowerCase()).slots[format].data.filter(row => row.winRateBasis).slice(0,14).map(row => ids.get(row.name));
    assert.ok(pack.every(Boolean));
    const message = { PackCards: pack.join(','), SelfPack: 1, SelfPick: 1 };
    companion.beginLogSession();
    companion.feedLog(JSON.stringify({ ...message, EventName: event + '_' + code + '_20261101' }) + '\n');
    companion.completeLogScan();
    const model = companion.viewModel();
    assert.equal(model.setPrep.format, format);
    assert.equal(model.draftFormat, format);
    assert.equal(model.setPrep.setCode, code.toLowerCase());
    assert.equal(model.recommendationGate.kind, 'partial');
    assert.equal(model.sources.seventeenLands.kind, 'bundled');
    assert.equal(model.recommendationGate.bySource.seventeenLands, 14);
    assert.equal(Boolean(model.pickPair), format === 'pick-two');
    assert.equal(model.recommendations[0].contextualRank, 1);
    companion.beginLogSession();
    companion.feedLog(JSON.stringify(message) + '\n');
    assert.equal(companion.viewModel().recommendationGate.kind, 'identity');
    assert.ok(companion.viewModel().recommendations.every(card => card.score === null));
  }
  companion.beginLogSession();
  companion.feedLog(quickPack());
  const quick = companion.viewModel();
  assert.equal(quick.setPrep.format, 'quick');
  assert.equal(quick.recommendationGate.kind, 'missing-sources');
  assert.equal(quick.setPrep.ratingsStatus, 'none');
});

test('sample deals the next pack immediately, skips to a complete build and exits cleanly', () => {
  for (const mode of ['premier', 'pick-two']) {
    const { companion } = session();
    companion.startDemo(mode);
    companion.advanceDemo();
    const next = companion.viewModel();
    assert.equal(next.draft.pickNumber, 2);
    assert.equal(next.draft.pack.length, mode === 'premier' ? 13 : 12);
    companion.advanceDemo(true);
    const final = companion.viewModel();
    assert.equal(final.demo.done, true);
    assert.equal(final.draft.pool.length, 42);
    assert.ok(final.deckBuilds.some(build => build.available));
    assert.equal(companion.viewModel().deckBuilds, final.deckBuilds);
    companion.exitDemo();
    assert.equal(companion.viewModel().sessionMode, 'idle');
    assert.equal(companion.draftState().pool.length, 0);
    assert.equal(companion.viewModel().decisionHistory.entries.length, 0);
  }
});

test('snapshots never arm reviews, and losing the log removes the previous live recommendation', () => {
  const { companion, sourceStore } = session();
  sourceStore.loadCsv('seventeenLands', path.join(__dirname, '../fixtures/sample-17lands-hob.csv'), 'quick');
  companion.beginLogSession();
  companion.feedLog(quickPack());
  companion.completeLogScan({ snapshot: true });
  assert.equal(companion.viewModel().review.armed, false);
  assert.match(companion.ratingsUrl(), /expansion=HOB&format=QuickDraft/);
  companion.beginLogSession();
  companion.feedLog(quickPack());
  companion.completeLogScan();
  assert.equal(companion.viewModel().review.armed, true);
  companion.disconnectLog('disconnected');
  const model = companion.viewModel();
  assert.equal(model.review.armed, false);
  assert.equal(model.recommendations.length, 0);
  assert.equal(model.sessionMode, 'idle');
});

test('pool curve excludes Edgewall Inn and counts X as zero for Song of Totentanz', () => {
  const catalog = require('../src/draft/ratings/index.cjs').catalog();
  const ids = ['Edgewall Inn', 'Song of Totentanz', 'Torch the Tower'].map(name =>
    Number(Object.keys(catalog).find(id => catalog[id].name === name)));
  const { companion } = session(undefined, { catalog });
  companion.beginLogSession();
  companion.feedLog(JSON.stringify({ EventName: 'QuickDraft_WOE_20231001', DraftPack: [ids[2]], PickedCards: ids.slice(0, 2), PackNumber: 0, PickNumber: 2 }) + '\n');
  const summary = companion.viewModel().poolSummary;
  assert.equal(summary.total, 2);
  assert.deepEqual(summary.curve, { 1: 1, 2: 0, 3: 0, 4: 0, '5+': 0 });
});

test('forced Pick Two rounds record the actual two cards without inventing a recommendation', () => {
  const { companion } = session();
  companion.startDemo('pick-two');
  for (let n = 0; n < 6; n++) companion.advanceDemo();
  const model = companion.viewModel();
  assert.equal(model.draft.pack.length, 2);
  assert.deepEqual(model.pickPairs, []);
  assert.equal(model.pickPair, null);
  const id = model.decisionHistory.entries.find(entry => entry.pickNumber === 7).id;
  companion.advanceDemo();
  const forced = companion.decisionDetails(id);
  assert.equal(forced.forced, true);
  assert.deepEqual(forced.recommended, []);
  assert.equal(forced.actual.length, 2);
  assert.equal(companion.viewModel().draft.packNumber, 2);
});

test('a build choice survives a restart, empty scan and intervening courses without leaking into another event', () => {
  const saved = {};
  const settings = { read: () => saved, write: patch => Object.assign(saved, patch) };
  const open = () => {
    const { companion } = session(undefined, { settings });
    companion.hydrate();
    companion.beginLogSession();
    return companion;
  };
  const course = fs.readFileSync(path.join(__dirname, '../fixtures/sealed-course.log'), 'utf8');
  const first = open();
  first.feedLog(course);
  first.completeLogScan();
  const choice = first.viewModel().deckBuilds.filter(b => b.available).at(-1);
  first.selectBuild(choice.id);
  assert.equal(saved.selectedBuildDraftId, first.draftState().draftId);
  const next = open();
  next.completeLogScan();
  assert.equal(next.selectedBuildId(), null);
  next.beginLogSession();
  next.feedLog(course.replaceAll('sealed-fixture-course', 'other-course'));
  assert.equal(next.selectedBuildId(), null);
  next.feedLog(course);
  next.completeLogScan();
  assert.equal(next.selectedBuildId(), choice.id);
  assert.equal(next.viewModel().review.pendingDeck.modeledBuild.id, choice.id);
  assert.equal(next.viewModel().review.pendingDeck.explicitSelection, true);
});

test('a manual Pick Two loss changes the live verdict without adding evidence, and the second loss closes the event', () => {
  const draftId = 'pick-two-manual';
  const game = { id: 'real-game', draftId, format: 'Pick Two Draft', status: 'complete', won: true,
    completedAt: '2026-12-28T10:00:00Z', deck: { name: 'Temur', total: 40, fingerprint: 'temur' } };
  const { companion } = session(undefined, { reviews: { read: () => [game], write: () => {} } });
  companion.hydrate();
  const setLosses = losses => companion.setManualRecord({ draftId, format: game.format, losses }).review;
  const live = setLosses(1);
  assert.equal(live.latest.postGame.series.record, '1–0');
  assert.equal(live.latest.postGame.verdict.action, 'At 1–1, the next loss ends this Pick Two draft.');
  assert.deepEqual(live.reviews[0].postGame.verdict, live.latest.postGame.verdict);
  assert.deepEqual(live.eventGroups[0].games[0].postGame.verdict, live.latest.postGame.verdict);
  const ended = setLosses(2);
  assert.equal(ended.latest.postGame.verdict.scope, 'event');
  assert.equal(ended.latest.postGame.verdict.label, 'DRAFT COMPLETE');
  assert.doesNotMatch(ended.latest.postGame.verdict.action, /next loss|another game|run it back/i);
  assert.doesNotMatch(setLosses(0).latest.postGame.verdict.action, /next loss/);
});

test('the historical refresh rebuilds matching games together and preserves incomplete or unrelated reviews', () => {
  const { card, zone, turn, catalog } = require('../fixtures/review-support.cjs');
  const game = (matchId, draftId = 'temur') => ({
    id: matchId + ':1', matchId, gameNumber: 1, status: 'complete', draftId, format: 'Pick Two Draft',
    captureVersion: 8, completedAt: '2026-12-28T10:00:00Z', won: false, turns: 2,
    deck: { name: 'Temur', total: 40, cards: [], lands: [] }
  });
  const original = [game('last'), game('first'), game('partial'), game('other', 'older')];
  const log = ['other', 'unrecorded', 'first', 'partial', 'last'].flatMap(matchID => [
    { gameInfo: { matchID, gameNumber: 1 }, turnInfo: turn(1),
      players: [{ systemSeatNumber: 1, lifeTotal: 20 }, { systemSeatNumber: 2, lifeTotal: 20 }],
      gameObjects: [card(21, 103, 12)], zones: [zone(12, 21)] },
    { gameInfo: { matchID, gameNumber: 1, stage: 'GameStage_GameOver', results: [{ winningTeamId: 2 }] },
      turnInfo: turn(matchID === 'partial' ? 1 : 2) }
  ]).map(gameStateMessage => JSON.stringify({ type: 'GREMessageType_GameStateMessage', systemSeatIds: [1], gameStateMessage })).join('\n');
  const writes = [];
  const { companion } = session(undefined, { catalog, readLogText: () => log,
    reviews: { read: () => original, write: data => writes.push(data) } });
  companion.hydrate();
  writes.length = 0;
  companion.beginLogSession();
  companion.completeLogScan({ snapshot: true });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].reviews.map(r => [r.matchId, r.captureVersion]), [
    ['last', 15], ['first', 15], ['partial', 8], ['other', 8]
  ]);
  assert.deepEqual(writes[0].reviews.map(r => r.completedAt), original.map(r => r.completedAt));
  assert.equal(companion.viewModel().review.armed, false);
});

test('old review images use the correct set, faces, tokens and bonus sheet without switching PREP', async () => {
  const requests = [];
  const { companion } = session(undefined, {
    reviews: { read: () => [{ id: 'game', setCode: 'WOE', deck: { cards: [] } }], write: () => {} },
    scryfall: {
      readCache: set => set.code === 'woe' ? { setCode: 'woe', cards: [
        { name: "Beluna's Gatekeeper // Entry Denied", image_uris: { normal: 'adventure' },
          card_faces: [{ name: "Beluna's Gatekeeper" }, { name: 'Entry Denied' }] },
        { name: 'Front // Back', card_faces: [
          { name: 'Front', image_uris: { normal: 'front' } }, { name: 'Back', image_uris: { normal: 'back' } }
        ] }
      ] } : null,
      load: async (set, options) => {
        requests.push([set.code, options.reviewOnly]);
        const card = set.code === 'twoe' ? { name: 'Wicked // Cursed', image_uris: { normal: 'role' },
          card_faces: [{ name: 'Wicked' }, { name: 'Cursed' }] } : { name: 'Stab Wound', image_uris: { normal: 'bonus' } };
        return { setCode: set.code, cards: [card] };
      }
    }
  });
  companion.hydrate();
  const preview = name => companion.reviewCard('game', name);
  assert.equal(await companion.reviewCard('missing', 'Wicked'), null);
  assert.equal((await preview('Entry Denied')).image, 'adventure');
  assert.equal((await preview('Back')).image, 'back');
  assert.equal((await preview('Front // Back')).image, 'front');
  assert.deepEqual(requests, []);
  const cards = await Promise.all(['Wicked', 'Cursed', 'Stab Wound'].map(preview));
  assert.deepEqual(cards.map(card => card.image), ['role', 'role', 'bonus']);
  assert.deepEqual(requests, [['twoe', true], ['wot', true]]);
  assert.equal(companion.activeSetInfo().code, 'hob');
});

test('review rejects unrelated cached art and falls back to local rules when offline', async () => {
  const { companion } = session(undefined, {
    catalog: { 42: { name: 'Example', typeLine: 'Instant', rulesText: 'Draw a card.' } },
    reviews: { read: () => [{ id: 'old', setCode: 'WOE', deck: { cards: [] } }], write: () => {} },
    scryfall: {
      readCache: () => ({ setCode: 'hob', cards: [{ name: 'Example', image_uris: { normal: 'wrong' } }] }),
      load: async () => { throw Error('Offline'); }
    }
  });
  companion.hydrate();
  const preview = await companion.reviewCard('old', 'Example');
  assert.equal(preview.image, null);
  assert.equal(preview.rules, 'Draw a card.');
});
