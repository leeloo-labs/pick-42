'use strict';

const {
  inferDraftLane,
  manaValue,
  rankPickTwoPairs,
  recommendPickTwoPair,
  scoreDraftPack
} = require('../draft/blend-engine.cjs');
const { ratingsCsv, portableSettings, validateBackup, validateRecipes, planRestore, clone } = require('../draft/local-backup.cjs');
const { createDecisionHistory, contentId } = require('../draft/decision-history.cjs');
const { createSpotter, spotInteractions } = require('../draft/synergies/spotter.cjs');
const { normalizeCardName } = require('../draft/csv.cjs');
const { exclusionKeysForDraft, filterActivePool, updatePoolExclusion } = require('../draft/pool-plan.cjs');
const { evaluateRecommendationGate, presentDraftRecommendations } = require('../draft/coverage-gate.cjs');
const { buildLimitedDecks, landColors } = require('../draft/deck-builder.cjs');
const { normalizeFormat, summarizeArchetypeCorpus } = require('../draft/archetype-corpus.cjs');
const { DraftLogParser } = require('../draft/draft-log-parser.cjs');
const {
  GameReviewTracker,
  CAPTURE_VERSION,
  analyzePostGameReview,
  clampManualRecord,
  deckFingerprint,
  draftDeckMatchDecision,
  eventWrapUpVerdict,
  replaceRebuiltReviewInPlace,
  reviewDeckIdentity,
  registeredBuild,
  replayDeck,
  reviewEventGroups
} = require('../draft/game-review.cjs');
const { buildScryfallIndex, findScryfallCard } = require('../draft/scryfall.cjs');
const { computeSetReadiness } = require('../draft/set-readiness.cjs');
const { knownSetDefinitions, normalizeSetCatalog, setDefinition, untappedCardDataUrl, validSetCode } = require('../draft/set-definitions.cjs');
const { SOURCE_FORMATS, SOURCE_FORMAT_LABELS } = require('./source-imports.cjs');
const { ArenaLogParser } = require('../core/arena-log-parser.cjs');
const { ArenaSceneTracker } = require('../core/arena-scene-tracker.cjs');
const { SAMPLE_COURSE_ID, createDemoDriver } = require('./demo-driver.cjs');

// The platform-agnostic draft session. Everything Pick 42 computes — draft
// state, rankings, deck builds, reviews, the full renderer view model — lives
// here; shells (Electron, web) supply persistence, file access, the log
// transport, and window concerns through the adapters below, and expose the
// companion's methods to the renderer as window.draftCompanion.
function createDraftCompanion({
  catalog,
  demoCatalog,
  catalogInfo = { count: 0, source: null },
  activeSet,
  sourceStore,
  corpusStore,
  settings,
  reviews,
  decisions = { read: () => null, write: () => {} },
  backupStorage = null,
  synergyStorage = null,
  persistence = { labels: () => [], retry: async () => {} },
  scryfall = null,
  describeLog = () => ({ path: null, source: 'none', lastActivityAt: null, standardAvailable: false }),
  readLogText = () => null,
  arenaExtras = () => ({ compactBuildMode: false, buildModeSource: null }),
  visualGuideView = () => ({ enabled: false, status: 'off', message: 'Visual guide off', permission: 'not-determined', annotationCount: 0 }),
  onState = () => {},
  onScene = () => {},
  onContextChanged = () => {},
  onDemoStart = () => {}
}) {
  const parser = new DraftLogParser({ catalog });
  const matchParser = new ArenaLogParser({ catalog });
  const reviewTracker = new GameReviewTracker();
  const sceneTracker = new ArenaSceneTracker();

  const decisionHistory = createDecisionHistory({ write: decisions.write });
  const spotter = createSpotter(synergyStorage);
  let decisionRecording = false;
  const fingerprintCache = new WeakMap();
  let pendingRestore = null;
  let restoreToken = 0;
  let draftState = parser.snapshot();
  let reviewState = reviewTracker.snapshot();
  // The set whose Scryfall images, external links, and readiness checks are
  // active. It follows live drafts and the SET PREP picker; the demo sample
  // universe stays pinned to the boot set, which ships fixtures.
  let currentSet = activeSet;
  let prepFormat = 'premier';
  let setCatalog = [...sourceStore.available];
  let setCatalogStatus = { kind: 'idle', message: '' };
  let scryfallLoadToken = 0;
  // Wins and losses entered by hand for games played away from this machine
  // (Arena on a phone writes no log here). Keyed by draftId, persisted with
  // the reviews, counted in event records, never used as game evidence.
  let manualRecords = {};
  const persistReviews = () => reviews.write({ reviews: reviewTracker.snapshot().reviews, manualRecords });
  let reviewArmed = false;
  const reviewMatchDecisions = new Map();
  // Session identity changes only through the log/demo lifecycle. Import
  // progress and errors are notifications, never a choice of ratings data.
  let sessionMode = 'idle';
  let status = { kind: 'idle', message: 'Waiting for Arena' };
  let lanePreference = null;
  let poolExclusionPreference = null;
  let selectedBuildId = null;
  let selectedBuildDraftId = null;
  let sampleBuildId = null;

  function explicitBuildId() {
    if (sessionMode === 'demo') return sampleBuildId;
    return selectedBuildDraftId === draftState.draftId ? selectedBuildId : null;
  }

  function activeBuildId(builds = currentDeckBuilds()) {
    return registeredBuild(draftState.arenaDeck?.mainDeck, builds, explicitBuildId())?.id || null;
  }
  let scryfallIndex = {};
  // Reviews can belong to another event. Read its set on demand, without
  // changing PREP, registering rating names or sending game data to Scryfall.
  const reviewIndexes = new Map();
  async function reviewIndex(code) {
    if (!scryfall || !validSetCode(code)) return null;
    if (code === currentSet.code && scryfallState.kind === 'ready') return scryfallIndex;
    if (reviewIndexes.has(code)) return reviewIndexes.get(code);
    const set = setDefinition(code);
    const matches = data => data?.cards?.length && data.setCode?.toLowerCase() === code;
    const pending = (async () => {
      const cache = await scryfall.readCache(set);
      const data = matches(cache) ? cache : await scryfall.load(set, { reviewOnly: true });
      return matches(data) ? buildScryfallIndex(data.cards) : null;
    })().catch(() => null);
    reviewIndexes.set(code, pending);
    if (reviewIndexes.size > 8) reviewIndexes.delete(reviewIndexes.keys().next().value);
    const index = await pending;
    if (!index && reviewIndexes.get(code) === pending) reviewIndexes.delete(code);
    return index;
  }

  async function reviewCard(id, name) {
    const review = reviewState.active?.id === id ? reviewState.active : reviewState.reviews.find(game => game.id === id);
    if (!review || typeof name !== 'string' || !name.trim()) return null;
    const code = validSetCode(review.setCode) ? review.setCode.trim().toLowerCase() : null;
    const key = normalizeCardName(name);
    const base = await reviewIndex(code);
    let card = findScryfallCard(base, name);
    if (base && !card) {
      // Tokens (including the two halves of a Role token) and bonus
      // sheets are separate Scryfall sets, outside the draft set index.
      const bonus = { woe: 'wot', bro: 'brr', mom: 'mul', otj: 'otp', stx: 'sta' }[code];
      card = findScryfallCard(await reviewIndex('t' + code), name);
      if (!card && bonus) card = findScryfallCard(await reviewIndex(bonus), name);
    }
    if (!card?.imageUris?.normal && card?.cardFaces?.[0]?.imageUris?.normal) card = card.cardFaces[0];
    const local = !card?.oracleText && Object.values(catalog).find(entry => normalizeCardName(entry.name) === key);
    return {
      image: card?.imageUris?.normal || null, artist: card?.artist || '',
      type: card?.typeLine || local?.typeLine || '', rules: card?.oracleText || local?.rulesText || ''
    };
  }
  let scryfallState = {
    kind: 'loading',
    setCode: currentSet.code,
    setName: currentSet.name,
    count: 0,
    fetchedAt: null,
    source: null,
    message: 'Loading Scryfall card images'
  };

  let dealingSample = false;
  const notify = () => { captureDecision(); if (!dealingSample) onState(); };

  function setStatus(next) {
    status = next;
    notify();
  }

  function applySetChange(setCode, { persist = true } = {}) {
    if (!validSetCode(setCode)) throw new Error('Enter a set code using 2–12 letters or numbers, such as FRA.');
    const next = prepSetDefinition(setCode);
    if (!next.code || next.code === currentSet.code) return false;
    currentSet = next;
    if (persist) settings.write({ activeSetCode: next.code });
    scryfallIndex = {};
    scryfallState = {
      kind: 'loading',
      setCode: next.code,
      setName: next.name,
      count: 0,
      fetchedAt: null,
      source: null,
      message: `Loading ${next.name} card images`
    };
    void initializeScryfall();
    onContextChanged();
    return true;
  }

  function prepSetDefinition(code) {
    const definition = setDefinition(code);
    const discovered = setCatalog.find((entry) => entry.code === definition.code);
    return discovered ? { ...definition, name: discovered.name } : definition;
  }

  function rememberPrepSet(set) {
    setCatalog = normalizeSetCatalog([...setCatalog, { ...setCatalog.find((entry) => entry.code === set.code), code: set.code, name: set.name }]);
    settings.write({ setCatalog });
  }

  async function refreshSetCatalog() {
    if (setCatalogStatus.kind === 'loading') return viewModel();
    setCatalogStatus = { kind: 'loading', message: 'Checking Scryfall for new sets…' };
    notify();
    try {
      if (!scryfall?.listSets) throw new Error('Set lookup is unavailable.');
      const discovered = normalizeSetCatalog(await scryfall.listSets());
      if (!discovered.length) throw new Error('No sets returned.');
      setCatalog = normalizeSetCatalog([...setCatalog, ...discovered]);
      settings.write({ setCatalog });
      currentSet = prepSetDefinition(currentSet.code);
      setCatalogStatus = { kind: 'ready', message: 'Set list updated from Scryfall.' };
    } catch (error) {
      setCatalogStatus = { kind: 'error', message: `Set list unavailable · ${error.message} Saved sets and set-code entry remain available.` };
    }
    notify();
    return viewModel();
  }

  function poolSummary(pool) {
    const curve = { '1': 0, '2': 0, '3': 0, '4': 0, '5+': 0 };
    const colors = { W: 0, U: 0, B: 0, R: 0, G: 0 };
    let creatures = 0;
    for (const card of pool) {
      const symbols = String(card.manaCost || '').match(/[WUBRG]/g) || [];
      for (const color of new Set(symbols)) colors[color] += 1;
      if (/\bLand\b/i.test(card.typeLine || '')) continue;
      const value = manaValue(card.manaCost);
      const bucket = value >= 5 ? '5+' : String(value);
      curve[bucket] = (curve[bucket] || 0) + 1;
      if (/Creature/i.test(card.typeLine || '')) creatures += 1;
    }
    return { curve, colors, creatures, total: pool.length };
  }

  // Settings describe the user's import target. They never identify a live pack.
  const sourceContext = () => ({
    demo: sessionMode === 'demo', format: draftState.format, setCode: draftState.setCode
  });
  const activeSourceData = () => sourceStore.activeData(sourceContext());
  const resolveSourceImport = (source, format = draftState.format, setCode = draftState.setCode) => setCode ? sourceStore.resolve(source, format, setCode) : null;

  function draftScopeId() {
    return String(draftState.draftId || (sessionMode === 'demo' ? `demo-${activeSet.code}` : 'unidentified-draft'));
  }

  function activePoolExclusions() {
    return exclusionKeysForDraft(poolExclusionPreference, draftScopeId());
  }

  function pickTwoRead() {
    return normalizeFormat(draftState.format) === 'pick-two'
      ? decisionHistory.pickTwoRead(draftState, sessionMode === 'demo', activePoolExclusions())
      : null;
  }

  function activeDraftPool() {
    return filterActivePool(pickTwoRead()?.pool || draftState.pool, poolExclusionPreference, draftScopeId());
  }

  function currentDraftLane(preference = lanePreference) {
    const activeSources = activeSourceData();
    return inferDraftLane({
      pool: activeDraftPool(),
      seventeenLands: activeSources.seventeenLands,
      untapped: activeSources.untapped,
      archetypeCorpus: corpusStore.corpus(),
      setCode: draftState.setCode,
      format: draftState.format,
      packNumber: draftState.packNumber,
      pickNumber: draftState.pickNumber,
      draftId: draftScopeId(),
      preference
    });
  }

  let buildCache = null;
  function currentDeckBuilds(preferredLane = currentDraftLane()) {
    const activeSources = activeSourceData();
    const pool = activeDraftPool();
    // Rating arrays are replaced on import. A repeated render can therefore
    // skip deck construction without serializing several hundred ratings.
    const archetypeCorpus = corpusStore.corpus();
    const cacheKey = JSON.stringify([draftScopeId(), pool, draftState.setCode, draftState.format, preferredLane?.colors, preferredLane?.label, preferredLane?.mode]);
    if (buildCache?.key === cacheKey && buildCache.archetypeCorpus === archetypeCorpus && buildCache.seventeenLands === activeSources.seventeenLands
      && buildCache.untapped === activeSources.untapped) return buildCache.builds;
    const builds = buildLimitedDecks({
      pool, archetypeCorpus, setCode: draftState.setCode,
      seventeenLands: activeSources.seventeenLands,
      untapped: activeSources.untapped,
      preferredLane,
      format: draftState.format
    });
    buildCache = { key: cacheKey, ...activeSources, archetypeCorpus, builds };
    return builds;
  }

  function colorsForLand(card) {
    const basics = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
    return basics[card.name] ? [basics[card.name]] : landColors(card);
  }

  function reviewDeckSnapshot() {
    const builds = currentDeckBuilds().filter((entry) => entry.available);
    const arenaMain = draftState.arenaDeck?.mainDeck || [];
    const build = registeredBuild(arenaMain, builds, explicitBuildId()) || builds[0] || null;
    const arenaSideboard = draftState.arenaDeck?.sideboard || [];
    const arenaTotal = arenaMain.reduce((total, card) => total + Number(card.quantity || 1), 0);
    const exact = arenaTotal >= 35;
    const main = exact
      ? arenaMain
      : [...(build?.mainDeck || []), ...(build?.lands || [])];
    const identity = reviewDeckIdentity({ selectedBuild: build, selectedBuildId: explicitBuildId() });
    const scoredCandidates = [...(build?.mainDeck || []), ...(build?.cuts || []), ...(build?.excluded || [])];
    const candidateById = new Map(scoredCandidates.filter((card) => card.grpId).map((card) => [Number(card.grpId), card]));
    const candidateByName = new Map(scoredCandidates.map((card) => [String(card.name || '').toLowerCase(), card]));
    const enrichCandidate = (card) => {
      const scored = candidateById.get(Number(card.grpId)) || candidateByName.get(String(card.name || '').toLowerCase());
      return scored ? { ...scored, ...card, deckValue: scored.deckValue } : card;
    };
    const cards = main.filter((card) => !/\bLand\b/i.test(String(card.typeLine || ''))).map(enrichCandidate);
    const lands = main.filter((card) => /\bLand\b/i.test(String(card.typeLine || '')))
      .map((card) => ({ ...enrichCandidate(card), colors: card.colors?.length ? card.colors : colorsForLand(card) }));
    const sources = { W: 0, U: 0, B: 0, R: 0, G: 0 };
    for (const land of lands) {
      for (const color of land.colors || []) sources[color] += Number(land.quantity || 1);
    }
    const modeledCards = {};
    for (const card of [...(build?.mainDeck || []), ...(build?.lands || [])]) {
      modeledCards[card.name] = (modeledCards[card.name] || 0) + Number(card.quantity || 1);
    }
    return {
      source: exact ? 'Arena course deck' : 'Selected Pick 42 recipe',
      buildId: identity.buildId,
      explicitSelection: Boolean(build && build.id === explicitBuildId()),
      name: identity.name,
      cards,
      lands,
      cuts: arenaSideboard.length ? arenaSideboard.map(enrichCandidate) : [...(build?.cuts || []), ...(build?.excluded || [])],
      total: main.reduce((total, card) => total + Number(card.quantity || 1), 0),
      mana: {
        sources,
        targets: build?.mana?.targets || {}
      },
      // Snapshot of the recommendation at review time, so the report can note how the
      // registered deck deviated from the modeled build.
      modeledBuild: build ? { id: build.id, name: build.name, label: build.label, score: build.score, cards: modeledCards } : null
    };
  }

  function reviewSourceEvidence(deck) {
    const activeSources = activeSourceData();
    const deckNames = new Set([...(deck?.cards || []), ...(deck?.lands || [])]
      .map((card) => normalizeCardName(card.name))
      .filter(Boolean));
    const resolved = sessionMode === 'demo' ? null : resolveSourceImport('seventeenLands');
    return {
      setCode: draftState.setCode || null,
      format: draftState.format || null,
      sourceLabel: resolved?.label || (sessionMode === 'demo' ? '17Lands sample' : null),
      seventeenLands: activeSources.seventeenLands
        .filter((row) => deckNames.has(row.key || normalizeCardName(row.name)))
        .map((row) => ({ ...row }))
    };
  }

  function reviewContext() {
    const deck = reviewDeckSnapshot();
    return {
      draftId: draftState.draftId,
      setCode: draftState.setCode,
      format: draftState.format,
      deck,
      // Preserve the exact rows that informed IIH analysis. Historical reviews must
      // not change when the user later imports a different set or event format.
      sourceEvidence: reviewSourceEvidence(deck)
    };
  }

  function seventeenLandsForReview(review) {
    if (Array.isArray(review?.sourceEvidence?.seventeenLands)) return review.sourceEvidence.seventeenLands;
    if (review?.format) return resolveSourceImport('seventeenLands', review.format, review.setCode || 'legacy')?.data || [];
    // Legacy reviews did not retain their format. Preserve their old best-effort
    // behavior until a future migration can recover it from Arena history.
    return activeSourceData().seventeenLands;
  }

  function presentedReviewState() {
    const completed = reviewState.reviews || [];
    const activeRelated = reviewState.active ? [reviewState.active, ...completed] : completed;
    const liveDraftId = draftState.draftId === SAMPLE_COURSE_ID ? null : draftState.draftId;
    const eventGroups = reviewEventGroups(completed, { currentDraftId: liveDraftId, currentFormat: draftState.format, manualRecords });
    const events = new Map(eventGroups.map(group => [group.draftId, group]));
    const analyze = (review, relatedReviews) => analyzePostGameReview(review, {
      seventeenLands: seventeenLandsForReview(review),
      relatedReviews,
      event: events.get(String(review?.draftId))
    });
    const analyzed = completed.map((review) => analyze(review, completed));
    const byId = new Map(analyzed.map(review => [review.id, review]));
    const active = analyze(reviewState.active, activeRelated);
    const latest = active || byId.get(reviewState.latest?.id) || null;
    // The final game of a decided event carries the draft wrap-up instead of advice
    // about a deck that has no next game.
    for (const group of eventGroups) {
      for (const game of group.games) game.postGame = byId.get(game.id)?.postGame;
      const wrapUp = eventWrapUpVerdict(group);
      const final = group.games.at(-1)?.postGame;
      if (wrapUp && final) final.verdict = { ...wrapUp, deviation: final.verdict?.deviation };
    }
    return {
      ...reviewState,
      active,
      latest,
      reviews: analyzed,
      eventGroups
    };
  }

  function rebuildLatestLegacyEvent() {
    const stored = reviewTracker.snapshot().reviews || [];
    const candidates = stored.filter(review => Number(review.captureVersion || 0) < CAPTURE_VERSION && review.matchId && review.deck?.total >= 35);
    if (!candidates.length) return false;
    const logText = readLogText();
    if (!logText) return false;
    const latest = candidates.find(review => logText.includes(review.matchId));
    if (!latest) return false;
    // Refresh the event in one pass so its recap doesn't mix old and new
    // mana counts. Never import an unrecorded match from the historical scan.
    const event = candidates.filter(r => r === latest || (latest.draftId && r.draftId === latest.draftId));
    const contexts = new Map(event.map(r => [r.id, {
      draftId: r.draftId, setCode: r.setCode, format: r.format,
      deck: replayDeck(r, stored), sourceEvidence: r.sourceEvidence
    }]));
    const replayParser = new ArenaLogParser({ catalog, maxEvents: 240 });
    const replayTracker = new GameReviewTracker({ maxReviews: event.length });
    replayTracker.arm();
    replayParser.on('state', state => {
      const context = contexts.get(`${state.matchId}:${state.gameNumber}`);
      if (context) replayTracker.consume(state, context);
    });
    try {
      replayParser.feed(logText);
    } catch {
      return false;
    }
    let next = stored;
    for (const rebuilt of replayTracker.snapshot().reviews) {
      const legacy = event.find(r => r.id === rebuilt.id);
      if (!legacy || rebuilt.won !== legacy.won || rebuilt.turns < legacy.turns ||
          rebuilt.cardsSeenCount < legacy.cardsSeenCount || !rebuilt.openingHand?.length) continue;
      next = replaceRebuiltReviewInPlace(next, legacy, rebuilt);
    }
    if (next === stored) return false;
    reviewTracker.hydrate(next);
    persistReviews();
    return true;
  }

  function recommendationGate(recommendations) {
    const gate = evaluateRecommendationGate({
      recommendations,
      demo: sessionMode === 'demo',
      hasSeventeenLands: Boolean(resolveSourceImport('seventeenLands')),
      hasUntapped: Boolean(resolveSourceImport('untapped')),
      contextLabel: [draftState.setCode, draftState.format].filter(Boolean).join(' ') || 'this set'
    });
    if (gate.total && sessionMode !== 'demo' && !draftState.setCode) {
      return { ...gate, ready: false, kind: 'identity', message: 'Waiting for Arena to identify the set. Open the event in Arena.' };
    }
    if (gate.kind === 'missing-sources') {
      const setCode = draftState.setCode || currentSet.code;
      const alternatives = ['seventeenLands', 'untapped'].filter((source) => !resolveSourceImport(source))
        .flatMap((source) => sourceStore.slotEntries(source, setCode).filter((slot) => !slot.legacy && !slot.bundled && !slot.mismatch && slot.count > 0).map((slot) => SOURCE_FORMAT_LABELS[slot.format]));
      if (alternatives.length) gate.message += ` ${[...new Set(alternatives)].join(', ')} ratings are stored for ${String(setCode).toUpperCase()}. In Settings, share those ratings as fallback to reuse them for this event.`;
    }
    return gate;
  }

  function applyScryfallPayload(payload, source = payload?.source || 'cache') {
    if (!payload?.cards?.length || String(payload.setCode || '').toLowerCase() !== currentSet.code) return;
    if (payload.setName && payload.setName !== currentSet.name) {
      currentSet = { ...currentSet, name: payload.setName };
      rememberPrepSet(currentSet);
    }
    scryfallIndex = buildScryfallIndex(payload.cards);
    sourceStore.registerNames(currentSet.code, new Set(Object.keys(scryfallIndex)));
    scryfallState = {
      kind: 'ready',
      setCode: payload.setCode || currentSet.code,
      setName: payload.setName || currentSet.name,
      count: payload.cards.length,
      fetchedAt: payload.fetchedAt || null,
      source,
      message: `${payload.cards.length} Scryfall cards · ${source}`
    };
  }

  async function initializeScryfall() {
    if (!scryfall) return;
    const token = ++scryfallLoadToken;
    const forSet = currentSet;
    let cached = null;
    try {
      const candidate = await scryfall.readCache(forSet);
      if (token !== scryfallLoadToken) return;
      if (candidate?.cards?.length && String(candidate.setCode).toLowerCase() === forSet.code) {
        cached = candidate;
        applyScryfallPayload(cached, 'cache');
        notify();
      }
      if (!cached) {
        scryfallState = { ...scryfallState, kind: 'loading', message: `Downloading ${forSet.name} card images from Scryfall` };
        notify();
      }
      const payload = await scryfall.load(forSet);
      if (token !== scryfallLoadToken) return;
      if (!payload?.cards?.length || String(payload.setCode).toLowerCase() !== forSet.code) throw new Error('No matching card data returned for this set.');
      applyScryfallPayload(payload, payload.source);
    } catch (error) {
      if (token !== scryfallLoadToken) return;
      scryfallState = {
        ...scryfallState,
        kind: cached ? 'ready' : 'offline',
        message: cached ? 'Using cached Scryfall images' : `Scryfall unavailable · ${error.message}`
      };
    }
    notify();
  }

  function scryfallCardsForView(recommendations, deckBuilds) {
    const names = new Set([
      ...draftState.pack.map((card) => card.name),
      ...draftState.pool.map((card) => card.name),
      ...recommendations.map((card) => card.name),
      ...deckBuilds.flatMap((build) => [...build.mainDeck, ...build.lands, ...build.cuts].map((card) => card.name))
    ].filter(Boolean));
    const cards = {};
    for (const name of names) {
      const matched = findScryfallCard(scryfallIndex, name);
      if (matched) cards[name] = matched;
    }
    return cards;
  }

  function pickPairScoringArgs() {
    const activeSources = activeSourceData();
    return {
      seventeenLands: activeSources.seventeenLands,
      untapped: activeSources.untapped,
      archetypeCorpus: corpusStore.corpus(),
      pool: activeDraftPool(),
      excludedPoolNames: [...activePoolExclusions()],
      packNumber: draftState.packNumber,
      pickNumber: draftState.pickNumber,
      draftId: draftScopeId(),
      setCode: draftState.setCode,
      format: draftState.format,
      lane: currentDraftLane()
    };
  }

  const compactCard = (card) => ({ grpId: card.grpId, name: card.name, manaCost: card.manaCost || '', typeLine: card.typeLine || '', quantity: card.quantity || 1 });
  function fingerprint(value) {
    if (!value || typeof value !== 'object') return null;
    if (!fingerprintCache.has(value)) fingerprintCache.set(value, contentId(value));
    return fingerprintCache.get(value);
  }
  function captureDecision() {
    if (!decisionRecording || !draftState.pack.length) return;
    const args = pickPairScoringArgs();
    const ranked = scoreDraftPack({ cards: draftState.pack, ...args });
    const gate = recommendationGate(ranked);
    const recommendations = presentDraftRecommendations(ranked, gate).map((card) => ({
      ...compactCard(card), score: card.score, dataScore: card.dataScore,
      contextualRank: card.contextualRank, rawRank: card.rawRank, sourceCoverage: card.sourceCoverage,
      reasons: card.reasons, adjustments: gate.ready ? card.adjustments : null,
      metrics: { seventeenLands: card.metrics.seventeenLands, untapped: card.metrics.untapped, confidence: card.metrics.confidence },
      outlook: card.pickOutlook
    }));
    const pickCount = normalizeFormat(draftState.format) === 'pick-two' ? 2 : 1;
    const forced = pickCount === 2 && draftState.pack.length === 2;
    const pair = gate.ready && pickCount === 2 && !forced ? recommendPickTwoPair({ recommendations: ranked, cards: draftState.pack, ...args }) : null;
    decisionHistory.capture({
      draftId: draftState.draftId, setCode: draftState.setCode, format: draftState.format,
      packNumber: draftState.packNumber, pickNumber: draftState.pickNumber, demo: sessionMode === 'demo', pickCount,
      pack: draftState.pack.map(compactCard), pool: draftState.pool.map(compactCard), excluded: args.excludedPoolNames,
      lane: args.lane, gate, recommendations, pair,
      forced,
      recommended: !gate.ready || forced ? [] : pair ? [pair.first.name, pair.second.name] : ranked.filter((card) => card.eligible).slice(0, 1).map((card) => card.name),
      sources: { seventeenLands: fingerprint(args.seventeenLands), untapped: fingerprint(args.untapped), corpus: fingerprint(args.archetypeCorpus) }
    });
  }

  function exportBackup(recipes = {}) {
    validateRecipes(recipes);
    const backup = clone({ product: 'Pick 42', version: 1, createdAt: new Date().toISOString(),
      settings: portableSettings(settings.read()),
      ratings: sourceStore.backupEntries().map(({ data, ...entry }) => ({ ...entry, text: ratingsCsv(entry.source, data) })),
      corpus: corpusStore.backupData(), reviews: { reviews: reviewTracker.snapshot().reviews, manualRecords },
      decisions: decisionHistory.export(), recipes
    });
    if (new TextEncoder().encode(JSON.stringify(backup)).length > 50 * 1024 * 1024) throw new Error('Backup exceeds the 50 MB limit');
    return backup;
  }
  function previewBackup(text, recipes = {}) {
    pendingRestore = null;
    if (typeof text !== 'string' || text.length > 50 * 1024 * 1024) throw new Error('Backup exceeds the 50 MB limit');
    const incoming = validateBackup(JSON.parse(text));
    if (incoming.reviews.manualRecords[SAMPLE_COURSE_ID]) throw new Error('Sample drafts cannot have manual game records');
    const plan = planRestore(exportBackup(recipes), incoming);
    pendingRestore = { token: ++restoreToken, incoming };
    return { token: restoreToken, createdAt: incoming.createdAt, summary: plan.summary };
  }
  function restoreBackup(token, recipes = {}) {
    if (!backupStorage || token !== pendingRestore?.token) throw new Error('Choose and preview the backup again');
    const plan = planRestore(exportBackup(recipes), pendingRestore.incoming);
    // Normalize the complete corpus before any persistence adapter runs.
    const corpus = plan.summary.corpus ? corpusStore.prepareBackup(plan.corpus) : null;
    for (const entry of plan.ratings) backupStorage.rating(entry);
    if (corpus) corpusStore.restoreBackup(corpus, backupStorage.corpus);
    settings.write(plan.settings);
    reviewTracker.hydrate(plan.reviews.reviews);
    manualRecords = plan.reviews.manualRecords;
    persistReviews();
    decisionHistory.hydrate(plan.decisions);
    decisions.write(decisionHistory.export());
    // Apply portable preferences to the current session as well as its saved state.
    const saved = settings.read();
    lanePreference = saved.lanePreference || null;
    poolExclusionPreference = saved.poolExclusions || null;
    selectedBuildId = saved.selectedBuildId || null;
    selectedBuildDraftId = saved.selectedBuildDraftId || null;
    if (saved.activeSetCode && !draftState.pack.length) applySetChange(saved.activeSetCode);
    prepFormat = saved.prepFormat || prepFormat;
    pendingRestore = null;
    setStatus({ kind: 'live', message: 'Backup merged locally · existing entries kept' });
    return { recipes: plan.recipes, summary: plan.summary, model: viewModel() };
  }

  // Answers "if I take this card first, what pairs with it?" for the live Pick Two pack.
  function pickPairFor(firstName) {
    if (!draftState.setCode || normalizeFormat(draftState.format) !== 'pick-two') return null;
    const args = pickPairScoringArgs();
    const recommendations = scoreDraftPack({ cards: draftState.pack, ...args });
    if (!recommendationGate(recommendations).ready) return null;
    return recommendPickTwoPair({ recommendations, cards: draftState.pack, firstName, ...args });
  }

  function viewModel() {
    const activeSources = activeSourceData();
    const modelingPool = activeDraftPool();
    const excludedNames = [...activePoolExclusions()];
    const draftLane = currentDraftLane();
    const scoring = {
      cards: draftState.pack,
      seventeenLands: activeSources.seventeenLands,
      untapped: activeSources.untapped,
      archetypeCorpus: corpusStore.corpus(),
      pool: modelingPool,
      excludedPoolNames: excludedNames,
      packNumber: draftState.packNumber,
      pickNumber: draftState.pickNumber,
      draftId: draftScopeId(),
      setCode: draftState.setCode,
      format: draftState.format,
      lane: draftLane
    };
    const recommendations = scoreDraftPack(scoring);
    const deckBuilds = currentDeckBuilds(draftLane);
    const activeCorpus = corpusStore.corpus();
    const corpusMatch = activeCorpus
      ? summarizeArchetypeCorpus(activeCorpus, { setCode: draftState.setCode, format: draftState.format })
      : { deckCount: 0, trophyCount: 0, archetypeCount: 0, archetypes: [], setCodes: [], formats: [] };
    const gate = recommendationGate(recommendations);
    const pickPairs = gate.ready && normalizeFormat(draftState.format) === 'pick-two'
      ? rankPickTwoPairs({ recommendations, ...scoring })
      : [];
    const pickPair = pickPairs[0] || null;
    return {
      decisionHistory: { entries: decisionHistory.list(), maxDrafts: decisionHistory.maxDrafts },
      synergies: spotInteractions({ draft: draftState, pool: modelingPool, excludedNames, builds: deckBuilds, prepFormat, prepSet: currentSet.code }),
      draft: draftState,
      draftFormat: normalizeFormat(draftState.format),
      recommendations: presentDraftRecommendations(recommendations, gate),
      deckBuilds,
      selectedBuildId: activeBuildId(deckBuilds),
      pickPair,
      pickPairs,
      passedOffers: gate.ready ? pickTwoRead()?.offers || [] : [],
      recommendationGate: gate,
      poolSummary: {
        ...poolSummary(modelingPool),
        draftedTotal: draftState.pool.length,
        excludedTotal: draftState.pool.length - modelingPool.length
      },
      poolPlan: { excludedNames },
      sources: {
        seventeenLands: sourceStore.viewState('seventeenLands', sourceContext()),
        untapped: sourceStore.viewState('untapped', sourceContext())
      },
      archetypeCorpus: {
        source: corpusStore.sourceInfo(),
        match: corpusMatch,
        defaults: {
          setCode: draftState.setCode || currentSet.displayCode,
          format: draftState.format || 'Player Draft',
          eventDate: new Date().toISOString().slice(0, 10)
        },
        manualDecks: corpusStore.manualDecks().map((deck) => ({
          id: deck.id,
          setCode: deck.setCode,
          format: deck.formatLabel,
          record: deck.wins === null ? 'Trophy · record not entered' : `${deck.wins}-${deck.losses ?? 0}`,
          archetype: deck.archetype,
          colors: deck.colors,
          splashColors: deck.splashColors,
          eventDate: deck.eventDate,
          rank: deck.rank,
          total: deck.cards.reduce((sum, card) => sum + card.quantity, 0)
        }))
      },
      draftLane,
      sessionMode,
      status,
      arenaLog: describeLog(),
      arena: {
        ...sceneTracker.snapshot(),
        ...arenaExtras()
      },
      persistence: { unsaved: persistence.labels() },
      visualGuide: visualGuideView(),
      review: {
        ...presentedReviewState(),
        pendingDeck: (() => {
          const deck = reviewDeckSnapshot();
          return { ...deck, fingerprint: deckFingerprint(deck) };
        })()
      },
      scryfall: {
        ...scryfallState,
        cards: scryfallCardsForView(recommendations, deckBuilds)
      },
      catalog: catalogInfo,
      setPrep: buildSetPrep(),
      demo: sessionMode === 'demo' ? demoDriver.state() : null
    };
  }

  function buildSetPrep() {
    const scryfallReady = scryfallState.kind === 'ready'
      && String(scryfallState.setCode || '').toLowerCase() === currentSet.code;
    const available = new Map(knownSetDefinitions().map((entry) => [entry.code, entry]));
    for (const entry of setCatalog) available.set(entry.code, { ...prepSetDefinition(entry.code), releasedAt: entry.releasedAt });
    const savedCodes = [...sourceStore.backupEntries().map((entry) => entry.setCode), ...(corpusStore.corpus()?.decks || []).map((deck) => deck.setCode)];
    for (const code of savedCodes) {
      if (validSetCode(code) && !available.has(String(code).toLowerCase())) available.set(String(code).toLowerCase(), prepSetDefinition(code));
    }
    available.set(currentSet.code, { ...available.get(currentSet.code), ...currentSet });
    return {
      ...computeSetReadiness({
        set: currentSet,
        format: prepFormat,
        cardNames: sourceStore.bundled(currentSet.code)?.names || (scryfallReady ? new Set(Object.keys(scryfallIndex)) : new Set()),
        sources: {
          seventeenLands: sourceStore.slotEntries('seventeenLands', currentSet.code),
          untapped: sourceStore.slotEntries('untapped', currentSet.code)
        },
        corpusDecks: corpusStore.corpus()?.decks || [],
        images: { ready: scryfallReady, detail: scryfallState.message }
      }),
      builtIns: sourceStore.available,
      availableSets: [...available.values()].sort((a, b) => (b.releasedAt || '').localeCompare(a.releasedAt || '') || a.name.localeCompare(b.name)).map((entry) => ({
        code: entry.code,
        displayCode: entry.displayCode,
        name: entry.name,
        active: entry.code === currentSet.code
      })),
      catalogStatus: setCatalogStatus,
      untappedAvailable: Boolean(untappedCardDataUrl(currentSet.code)),
      imports: { seventeenLands: sourceStore.inventory('seventeenLands', currentSet.code), untapped: sourceStore.inventory('untapped', currentSet.code) },
      log: describeLog(),
      cardNames: { total: draftState.pool.length, resolved: draftState.pool.filter((card) => !/^Arena card \d+$/.test(card.name)).length },
      formats: SOURCE_FORMATS
    };
  }

  const demoDriver = createDemoDriver({
    parser,
    catalog: demoCatalog,
    setDisplayCode: activeSet.displayCode,
    onStatus: (next) => setStatus(next),
    onBeforeStart: () => {
      decisionHistory.resetSample();
      decisionRecording = false;
      sessionMode = 'demo';
      sampleBuildId = null;
      onDemoStart();
      reviewArmed = false;
      matchParser.reset();
      reviewMatchDecisions.clear();
      reviewTracker.disarm();
      decisionRecording = true;
    },
    choosePickNames: (count) => {
      if (count === 2) {
        if (draftState.pack.length === 2) return draftState.pack.map(card => card.name);
        const pair = pickPairFor(null);
        return pair ? [pair.first.name, pair.second.name] : [];
      }
      const recommendations = scoreDraftPack({ cards: draftState.pack, ...pickPairScoringArgs() });
      const top = recommendations.find((card) => card.eligible) || recommendations[0];
      return top ? [top.name] : [];
    }
  });

  function migrateLegacyDraftPreferences(nextState) {
    if (!nextState.courseId || !nextState.eventName || nextState.courseId === nextState.eventName) return;
    const patch = {};
    if (lanePreference?.draftId === nextState.eventName) {
      lanePreference = { ...lanePreference, draftId: nextState.courseId };
      patch.lanePreference = lanePreference;
    }
    if (poolExclusionPreference?.draftId === nextState.eventName) {
      poolExclusionPreference = { ...poolExclusionPreference, draftId: nextState.courseId };
      patch.poolExclusions = poolExclusionPreference;
    }
    if (Object.keys(patch).length) settings.write(patch);
  }

  parser.on('state', (nextState) => {
    if (decisionRecording) decisionHistory.observePool(nextState, sessionMode === 'demo', draftState);
    draftState = nextState;
    // A live draft names its own set; follow it so images, links, and
    // readiness all point at what is actually being drafted.
    const liveSetCode = String(nextState.setCode || '').trim().toLowerCase();
    if (liveSetCode && sessionMode === 'live') {
      if (liveSetCode !== currentSet.code) applySetChange(liveSetCode);
      const format = normalizeFormat(nextState.format);
      if (format !== 'any' && SOURCE_FORMATS.includes(format)) prepFormat = format;
    }
    onContextChanged();
    notify();
  });
  matchParser.on('state', (nextState) => {
    if (!reviewArmed || !nextState?.matchId || nextState.gameNumber === null || nextState.gameNumber === undefined) return;
    const context = reviewContext();
    const matchKey = `${nextState.matchId}:${nextState.gameNumber}`;
    let decision = reviewMatchDecisions.get(matchKey);
    if (!decision || decision.status === 'pending') {
      decision = draftDeckMatchDecision(nextState, context.deck);
      reviewMatchDecisions.set(matchKey, decision);
    }
    if (decision.status === 'accepted') reviewTracker.consume(nextState, context);
    else if (decision.status === 'rejected' && !decision.reported) {
      reviewTracker.ignore(nextState, context, decision.reason);
      reviewMatchDecisions.set(matchKey, { ...decision, reported: true });
    }
  });
  reviewTracker.on('state', (nextState) => {
    reviewState = nextState;
    notify();
  });
  reviewTracker.on('complete', () => persistReviews());
  sceneTracker.on('scene', (nextScene) => {
    onScene(nextScene);
    onContextChanged();
    notify();
  });

  // Log-session lifecycle. The shell owns the transport (fs tailer, browser
  // file polling); the companion owns what the bytes mean.
  function beginLogSession() {
    decisionRecording = false;
    sessionMode = 'live';
    reviewArmed = false;
    matchParser.reset();
    reviewMatchDecisions.clear();
    parser.reset();
    sceneTracker.reset();
    draftState = parser.snapshot();
  }

  function feedLog(chunk) {
    parser.feed(chunk);
    sceneTracker.feed(chunk);
    if (reviewArmed) matchParser.feed(chunk);
  }

  // Called once the transport finishes its initial historical scan: only games
  // played from here on count, so an old match is never mistaken for a new one.
  function completeLogScan({ snapshot = false } = {}) {
    migrateLegacyDraftPreferences(draftState);
    // Wait for the whole historical scan before binding an old unscoped
    // choice. Empty logs and unrelated courses never clear a saved choice.
    if (selectedBuildId && !selectedBuildDraftId && draftState.draftId &&
        currentDeckBuilds().some(b => b.available && b.id === selectedBuildId)) {
      selectedBuildDraftId = draftState.draftId;
      settings.write({ selectedBuildDraftId });
    }
    rebuildLatestLegacyEvent();
    matchParser.reset();
    reviewMatchDecisions.clear();
    if (snapshot) { reviewTracker.disarm(); return; }
    reviewTracker.arm(reviewContext());
    reviewArmed = true;
    decisionRecording = true;
    captureDecision();
  }

  function logRotated() {
    beginLogSession();
    setStatus({ kind: 'loading', message: 'Arena started a new log session' });
  }

  // Restore persisted preferences and completed reviews.
  function hydrate() {
    decisionHistory.hydrate(decisions.read());
    // The store was once the bare reviews array; both shapes stay readable.
    const stored = reviews.read();
    reviewTracker.hydrate(Array.isArray(stored) ? stored : stored?.reviews || []);
    manualRecords = (stored && !Array.isArray(stored) && typeof stored.manualRecords === 'object' && stored.manualRecords) || {};
    delete manualRecords[SAMPLE_COURSE_ID];
    persistReviews();
    const saved = settings.read();
    setCatalog = normalizeSetCatalog([...sourceStore.available, ...normalizeSetCatalog(saved.setCatalog)]);
    lanePreference = saved.lanePreference && ['lock-no-splash', 'lock-splash', 'stay-open'].includes(saved.lanePreference.mode)
      ? saved.lanePreference
      : null;
    poolExclusionPreference = saved.poolExclusions && Array.isArray(saved.poolExclusions.names)
      ? saved.poolExclusions
      : null;
    selectedBuildId = String(saved.selectedBuildId || '').trim() || null;
    selectedBuildDraftId = saved.selectedBuildDraftId || null;
    if (validSetCode(saved.activeSetCode) || sourceStore.available.length) {
      const restored = prepSetDefinition(validSetCode(saved.activeSetCode) ? saved.activeSetCode : sourceStore.available[0].code);
      if (restored.code !== currentSet.code) {
        currentSet = restored;
        scryfallState = { ...scryfallState, setCode: restored.code, setName: restored.name };
      }
    }
    prepFormat = SOURCE_FORMATS.includes(saved.prepFormat) ? saved.prepFormat : 'premier';
    return saved;
  }

  // Cards discovered at runtime (e.g., built from Scryfall arena ids on the
  // web) fill catalog gaps in place so the live parsers see them immediately.
  function augmentCatalog(entries, info = null) {
    let added = 0;
    for (const [grpId, card] of Object.entries(entries || {})) {
      if (!catalog[grpId]) {
        catalog[grpId] = card;
        added += 1;
      }
    }
    if (info) Object.assign(catalogInfo, info);
    return added;
  }

  return {
    viewModel,
    exportBackup, previewBackup, restoreBackup,
    synergyLibrary: spotter.library,
    importSynergyGames: spotter.importGames,
    hydrate,
    hydrateDecisionHistory: (value) => decisionHistory.hydrate(value),
    decisionDetails: (id) => decisionHistory.details(id),
    bookmarkDecision(id, marked) { decisionHistory.bookmark(id, marked); notify(); return viewModel(); },
    notify,
    async retryLocalSaves() { await persistence.retry(); notify(); return viewModel(); },
    setStatus,
    status: () => status,
    draftState: () => draftState,
    draftScopeId,
    currentDraftLane,
    beginLogSession,
    disconnectLog(message) {
      beginLogSession();
      sessionMode = 'idle';
      reviewTracker.disarm();
      setStatus({ kind: 'error', message });
    },
    feedLog,
    completeLogScan,
    logRotated,
    initializeScryfall,
    reviewCard,
    refreshSetCatalog,
    async retrySetCards() { await initializeScryfall(); return viewModel(); },
    augmentCatalog,
    startDemo: (mode) => demoDriver.start(mode),
    advanceDemo(finish = false) {
      if (sessionMode !== 'demo' || demoDriver.state()?.done) return;
      dealingSample = true;
      try {
        const steps = finish ? 42 : 1;
        for (let i = 0; i < steps && !demoDriver.state().done; i++) demoDriver.advance();
      } finally {
        dealingSample = false;
        onState();
      }
    },
    exitDemo() {
      if (sessionMode !== 'demo') return;
      sessionMode = 'idle';
      decisionRecording = false;
      decisionHistory.resetSample();
      parser.reset();
      draftState = parser.snapshot();
      setStatus({ kind: 'idle', message: 'Waiting for Arena' });
    },
    sceneSnapshot: () => sceneTracker.snapshot(),
    setLanePreference(requestedMode) {
      const mode = String(requestedMode || 'auto');
      if (mode === 'auto') {
        lanePreference = null;
      } else if (['lock-no-splash', 'lock-splash', 'stay-open'].includes(mode)) {
        const automatic = currentDraftLane(null);
        lanePreference = {
          mode,
          draftId: draftScopeId(),
          colors: automatic.baseColors || automatic.colors,
          label: automatic.baseLabel || automatic.label
        };
      } else {
        return viewModel();
      }
      settings.write({ lanePreference });
      onContextChanged();
      notify();
      return viewModel();
    },
    setActiveSet(setCode) {
      applySetChange(setCode);
      rememberPrepSet(currentSet);
      notify();
      return viewModel();
    },
    setPrepFormat(format) {
      const key = String(format || 'any');
      prepFormat = SOURCE_FORMATS.includes(key) ? key : 'any';
      settings.write({ prepFormat });
      notify();
      return viewModel();
    },
    shareSourceRatings(source, format, setCode) {
      if (!['seventeenLands', 'untapped'].includes(source) || !SOURCE_FORMATS.includes(format) || format === 'any') throw new Error('Choose an imported event type to share.');
      if (setCode !== currentSet.code) throw new Error('The selected set changed. Choose the ratings again.');
      const slots = sourceStore.slotEntries(source, setCode);
      if (slots.some((slot) => slot.format === 'any')) throw new Error('Shared ratings already exist. Import a replacement CSV to change them.');
      const entry = slots.find((slot) => slot.format === format && !slot.legacy && !slot.bundled && !slot.mismatch && slot.count > 0);
      if (!entry) throw new Error('No ratings imported for this set and event type.');
      if (!backupStorage) throw new Error('Ratings storage is unavailable.');
      // Persist an independent snapshot through the same adapters as portable
      // ratings restores. Replacing the original import cannot change it later.
      backupStorage.rating({ source, setCode, format: 'any', label: `${entry.label} · shared from ${SOURCE_FORMAT_LABELS[format]}`, text: ratingsCsv(source, entry.data) });
      onContextChanged();
      setStatus({ kind: 'live', message: `${source === 'seventeenLands' ? '17Lands' : 'Untapped'} · ${currentSet.displayCode} · ${SOURCE_FORMAT_LABELS[format]} ratings shared as fallback. Event-specific imports still take priority.` });
      return viewModel();
    },
    validateImport(data, code) {
      if (code !== currentSet.code) throw new Error('The event changed. Check the set before importing.');
      sourceStore.validateImport(data, code, new Set(Object.keys(scryfallIndex)));
    },
    activeSetInfo: () => currentSet,
    ratingsUrl() {
      const key = { premier: 'PremierDraft', quick: 'QuickDraft', traditional: 'TradDraft',
        'pick-two': 'PickTwoDraft', sealed: 'Sealed', 'traditional-sealed': 'TradSealed' }[prepFormat];
      return 'https://www.17lands.com/card_data?expansion=' + currentSet.displayCode + (key ? '&format=' + key : '');
    },
    setManualRecord(record = {}) {
      const draftId = String(record.draftId || draftState.draftId || '');
      if (!draftId || draftId === SAMPLE_COURSE_ID) return viewModel();
      const isCurrent = draftId === String(draftState.draftId || '');
      const format = record.format
        || (isCurrent ? draftState.format : null)
        || reviewTracker.snapshot().reviews.find((review) => String(review.draftId) === draftId)?.format
        || manualRecords[draftId]?.format
        || null;
      const clamped = clampManualRecord(format, record);
      if (!clamped.wins && !clamped.losses) {
        delete manualRecords[draftId];
      } else {
        const deckName = manualRecords[draftId]?.deckName || record.deckName
          || (isCurrent ? reviewDeckSnapshot()?.name : null) || null;
        // The set lets the Play view file an elsewhere-only event under the right divider.
        const setCode = manualRecords[draftId]?.setCode
          || (isCurrent ? draftState.setCode : null)
          || reviewTracker.snapshot().reviews.find((review) => String(review.draftId) === draftId)?.setCode
          || null;
        manualRecords[draftId] = { ...clamped, format: format || null, deckName, setCode, updatedAt: new Date().toISOString() };
      }
      persistReviews();
      notify();
      return viewModel();
    },
    setPoolCardExcluded(cardName, excluded) {
      const key = normalizeCardName(cardName);
      if (!key || !draftState.pool.some((card) => normalizeCardName(card.name) === key)) return viewModel();
      poolExclusionPreference = updatePoolExclusion(poolExclusionPreference, draftScopeId(), key, Boolean(excluded));
      settings.write({ poolExclusions: poolExclusionPreference });
      onContextChanged();
      notify();
      return viewModel();
    },
    selectBuild(buildId) {
      const available = new Set(currentDeckBuilds().filter((build) => build.available).map((build) => build.id));
      if (available.has(buildId)) {
        if (sessionMode === 'demo') sampleBuildId = buildId;
        else if (draftState.draftId) {
          selectedBuildId = buildId;
          selectedBuildDraftId = draftState.draftId;
          settings.write({ selectedBuildId, selectedBuildDraftId });
        }
        onContextChanged();
        notify();
      }
      return viewModel();
    },
    selectedBuildId: () => activeBuildId(),
    pickPairFor: (cardName) => pickPairFor(String(cardName || '')),
    addTrophyDeck(payload) {
      const value = payload && typeof payload === 'object' ? payload : {};
      const deck = corpusStore.addManual(value, { setCode: draftState.setCode, format: draftState.format });
      const recordLabel = deck.wins === null ? ' · record not entered' : ` · ${deck.wins}-${deck.losses ?? 0}`;
      setStatus({ kind: 'live', message: `${deck.archetype} trophy deck saved locally${recordLabel}` });
      return deck;
    },
    removeTrophyDeck(deckId) {
      corpusStore.removeManual(String(deckId || ''));
      setStatus({ kind: 'live', message: `${corpusStore.manualDecks().length} manually pasted trophy decks saved` });
    }
  };
}

module.exports = { createDraftCompanion };
