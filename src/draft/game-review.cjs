'use strict';

const { EventEmitter } = require('node:events');
const { manaProfile, manaValue, plainLaneName } = require('./blend-engine.cjs');
const { normalizeFormat, trophyThreshold } = require('./archetype-corpus.cjs');
const { normalizeCardName } = require('./csv.cjs');
const { combatBlocks, lateRecovery } = require('./review-sequences.cjs');
const { winningFinish, reviewHighlights, stunInvestments, drawnAnswer, answerUntap } = require('./review-highlights.cjs');

const { isManaFilter } = require('../core/review-utility.cjs');
const COLORS = ['W', 'U', 'B', 'R', 'G'];
const COLOR_NAMES = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
const ANALYSIS_VERSION = 5;
const CAPTURE_VERSION = 20;
const { boardBodies, opponentSwing, biteWindow, defenseWindow, tacticalOptions, counterSupport } = require('./review-tactics.cjs');
const { opposingImpact, exchanges, landOptions, nextAttack } = require('./review-board.cjs');
const { omenFor } = require('./dragonstorm.cjs');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function cardKey(card) {
  return card?.stableId || card?.instanceId
    ? `i:${card.stableId || card.instanceId}`
    : `g:${card?.grpId || card?.name || 'unknown'}`;
}

// Count only a repeatable, unrestricted tap ability. A Treasure is
// handled separately from permanent sources and a filter needs payment.
function rockColors(card) {
  if (!/\bArtifact\b/.test(card?.typeLine) || /\b(?:Land|Creature|Treasure)\b/.test(card.typeLine)) return [];
  const text = card.effectiveRulesText || card.rulesText || '';
  if (/spend (?:this|that) mana|activate only|activate this ability only|doesn.t untap|can.t activate/i.test(text)) return [];
  const ability = text.match(/(?:^|\n)\{T\}: Add (one mana of any color|\{[WUBRGC]\}(?:(?:,? or |, )\{[WUBRGC]\})*)\.(?:\n|$)/i);
  if (!ability) return [];
  return /any color/i.test(ability[1]) ? COLORS : ability[1].match(/[WUBRGC]/g);
}

function cardColors(card) {
  const colorsFromRock = rockColors(card);
  if (colorsFromRock.length) return colorsFromRock;
  const colors = new Set(String(card?.manaCost || '').match(/[WUBRG]/g) || []);
  if (/\bLand\b/i.test(String(card?.typeLine || ''))) {
    const basic = Object.entries(COLOR_NAMES).find(([, name]) => name === card?.name)?.[0];
    if (basic) colors.add(basic);
    const addText = String(card?.rulesText || '').match(/\bAdd\b[^.\n]*/gi) || [];
    for (const sentence of addText) {
      for (const color of sentence.match(/[WUBRG]/g) || []) colors.add(color);
    }
  }
  return [...colors];
}

function isLand(card) {
  return /\bLand\b/i.test(String(card?.typeLine || ''));
}

function hasConditionalCostReduction(card) {
  return /\bcosts?\b[^.\n]{0,80}\bless to cast\b/i.test(String(card?.rulesText || ''));
}

// Match each colored pip to a distinct source. Reassign flexible sources
// when a later pip has fewer options. Deck estimates have only color totals,
// while a recorded board identifies each individual dual land.
function matchPayment(card, sources, lands, treasures = 0) {
  const profile = manaProfile(card);
  const costs = profile.fixedColors.flatMap(color => Array(profile.fixedPips[color]).fill([color]))
    .concat(profile.hybridGroups);
  const options = lands ? lands.map(cardColors)
    : COLORS.flatMap(color => Array.from({ length: Math.min(costs.length, Number(sources[color]) || 0) }, () => [color]));
  // A filter taps itself and needs another mana. Each activation reduces
  // the pool by one, even for a spell with a generic component.
  let spare = options.length + treasures - manaValue(card.manaCost);
  lands?.forEach((land, i) => {
    if (spare > 0 && isManaFilter(land)) {
      options[i] = COLORS;
      spare--;
    }
  });
  for (let i = 0; i < treasures; i++) options.push(COLORS);
  const paid = new Map();
  function assign(pip, visited) {
    for (const [index, colors] of options.entries()) {
      if (visited.has(index) || !colors.some(color => pip.includes(color))) continue;
      visited.add(index);
      if (!paid.has(index) || assign(paid.get(index), visited)) {
        paid.set(index, pip);
        return true;
      }
    }
    return false;
  }
  const missing = [...new Set(costs.filter(pip => !assign(pip, new Set())).flat())];
  // Spend a distinct source for each optional discount. A single dual
  // cannot pay both halves. Unmatched symbols still accept two generic.
  const discounts = profile.genericPips.filter(color => assign([color], new Set())).length;
  return { missing, cost: manaValue(card.manaCost) - discounts };
}

// Count only direct, unconditional sources in a hypothetical line.
function canPayNow(spell, permanents) {
  const sources = permanents.filter(c => !c.tapped && (rockColors(c).length || (isLand(c) && !isManaFilter(c) &&
    (BASIC_LAND_NAMES.has(c.name) || /(?:^|\n)\{T\}: Add \{[WUBRG]\}[^.]*\.(?:\n|$)/.test(c.rulesText)))));
  return !castingProblem(spell, sources, {});
}

function missingPips(card, sources, lands, treasures) {
  return matchPayment(card, sources, lands, treasures).missing;
}

function castableByManaBase(card, sources = {}) {
  return Boolean(card && !isLand(card) && !missingPips(card, sources).length);
}

function sourceCounts(lands) {
  const counts = Object.fromEntries(COLORS.map((color) => [color, 0]));
  for (const land of lands) {
    for (const color of cardColors(land)) if (COLORS.includes(color)) counts[color] += 1;
  }
  return counts;
}

function castingProblem(card, lands, sources, treasures = 0) {
  if (!card || isLand(card)) return null;
  const { cost: value, missing: missingColors } = matchPayment(card, sources, lands, treasures);
  if (lands.length + treasures < value && hasConditionalCostReduction(card)) return null;
  if (lands.length + treasures < value) return { kind: 'curve', missingColors: [], manaValue: value };

  return missingColors.length
    ? { kind: 'color', missingColors, manaValue: value }
    : null;
}

function deckFingerprint(deck) {
  const cards = [...(deck?.cards || []), ...(deck?.lands || [])]
    .map((card) => `${card.grpId || card.name}:${card.quantity || 1}`)
    .sort()
    .join('|');
  let hash = 2166136261;
  for (let index = 0; index < cards.length; index += 1) {
    hash ^= cards.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

// Compare quantities, including basics. Recipe basics have no Arena ID.
// A matching list can recover an unselected build without guessing colors.
function registeredBuild(main, builds, selectedId) {
  const selected = builds.find(b => b.available && b.id === selectedId);
  if (selected) return selected;
  if (!main?.length || main.reduce((sum, c) => sum + Number(c.quantity || 1), 0) !== 40) return null;
  const counts = cards => {
    const out = new Map();
    for (const c of cards) out.set(c.name, (out.get(c.name) || 0) + Number(c.quantity || 1));
    return out;
  };
  const actual = counts(main);
  if ([...actual].some(([name, n]) => !name || /^Arena card \d+$/.test(name) || !Number.isInteger(n) || n < 1)) return null;
  const matches = [];
  for (const build of builds) {
    if (!build.available) continue;
    const recipe = counts([...build.mainDeck, ...build.lands]);
    if ([...recipe.values()].reduce((n, copies) => n + copies, 0) !== 40) continue;
    let shared = 0;
    for (const [name, copies] of actual) shared += Math.min(copies, recipe.get(name) || 0);
    if (shared >= 37) matches.push({ build, shared });
  }
  matches.sort((a, b) => b.shared - a.shared);
  // Never let the order of the suggestion tabs resolve a tie.
  return matches.length && matches[0].shared !== matches[1]?.shared ? matches[0].build : null;
}

function modelSnapshot(build) {
  if (!build) return null;
  const cards = {};
  for (const c of [...build.mainDeck, ...build.lands]) cards[c.name] = (cards[c.name] || 0) + Number(c.quantity || 1);
  return { id: build.id, name: build.name, label: build.label, score: build.score, cards };
}

// Keep the registered cards, source data and timestamps of the replay.
function replayDeck(review, history, sameCourseBuilds = []) {
  const deck = review.deck;
  // Repair an automatic first-tab fallback only within the same course.
  // Keep a valid near match even if a newer recipe scores higher.
  if (review.draftId && !deck?.explicitSelection && deck?.source === 'Arena course deck' && deck.total === 40 &&
      sameCourseBuilds.length && deck.modeledBuild?.cards && Array.isArray(deck.cards) && Array.isArray(deck.lands)) {
    const main = [...deck.cards, ...deck.lands];
    const match = registeredBuild(main, sameCourseBuilds, null);
    const old = buildDeviationAnalysis(deck);
    const changes = old.added.reduce((n, c) => n + c.quantity, 0)
      + old.basics.reduce((n, c) => n + Math.max(0, c.delta), 0);
    if (match && match.id !== deck.modeledBuild.id && changes > 3) {
      return { ...deck, buildId: match.id, name: match.name,
        modeledBuild: { ...modelSnapshot(match), recovered: true },
        mana: { ...deck.mana, targets: clone(match.mana?.targets || {}) } };
    }
  }
  if (!review.draftId || deck?.total !== 40 || !buildDeviationAnalysis(deck)?.differs
      || deck.explicitSelection || review.captureVersion >= 8) return deck;
  const prior = history.filter(r => r.draftId === review.draftId && r.id !== review.id &&
    r.completedAt < review.completedAt && r.deck?.total === deck.total && r.deck?.modeledBuild?.id &&
    deckFingerprint(r.deck) === deckFingerprint(deck) && buildDeviationAnalysis(r.deck)?.comparable &&
    !buildDeviationAnalysis({ ...deck, modeledBuild: r.deck.modeledBuild }).differs);
  if (!prior.length || new Set(prior.map(r => r.deck.modeledBuild.id)).size !== 1) return deck;
  const match = prior[0].deck;
  return { ...deck, buildId: match.modeledBuild.id, name: match.modeledBuild.name,
    modeledBuild: clone(match.modeledBuild), mana: { ...deck.mana, targets: clone(match.mana?.targets || {}) } };
}

function reviewDeckIdentity({ selectedBuild, selectedBuildId }) {
  // Arena's exact list determines the version fingerprint, but archetype identity is an
  // explicit user choice. Inferring it from mana symbols misclassifies hybrid cards.
  return {
    buildId: selectedBuild?.id || selectedBuildId || 'limited',
    name: selectedBuild?.name || 'Limited deck'
  };
}

function draftDeckMatchDecision(state, deck) {
  const expectedTotal = Number(deck?.total || 0);
  if (!state?.matchId || state.gameNumber === null || state.gameNumber === undefined || expectedTotal < 35) {
    return { status: 'pending', reason: 'Waiting for a registered limited deck.' };
  }

  const localSeatId = Number(state.localSeatId || 0);
  const localZone = (state.zones || []).find((zone) => Number(zone.seatId) === localSeatId);
  if (localZone && Number(localZone.library || 0) > 0) {
    const publicZoneTotal = ['hand', 'library', 'graveyard', 'exile']
      .reduce((total, key) => total + Number(localZone[key] || 0), 0);
    const localCardsInPlay = [...(state.battlefield || []), ...(state.stack || [])]
      .filter((card) => Number(card.ownerSeatId) === localSeatId)
      .filter((card) => !card.objectType || card.objectType === 'GameObjectType_Card')
      .filter((card) => card.objectType !== 'GameObjectType_Token')
      .length;
    const observedTotal = publicZoneTotal + localCardsInPlay;
    if (observedTotal !== expectedTotal) {
      return {
        status: 'rejected',
        reason: `Arena reported a ${observedTotal}-card game deck, not the registered ${expectedTotal}-card draft deck.`,
        observedTotal,
        expectedTotal
      };
    }
  } else {
    return { status: 'pending', reason: 'Waiting for Arena to report the game deck size.' };
  }

  const expectedById = new Map();
  for (const card of [...(deck?.cards || []), ...(deck?.lands || [])]) {
    const grpId = Number(card.grpId || 0);
    if (!grpId) continue;
    expectedById.set(grpId, (expectedById.get(grpId) || 0) + Number(card.quantity || 1));
  }
  const openingCards = state.hand || [];
  if (!openingCards.length) return { status: 'pending', reason: 'Waiting for Arena to reveal the opening hand.' };
  const observedById = new Map();
  for (const card of openingCards) {
    const grpId = Number(card.grpId || 0);
    if (!grpId) continue;
    observedById.set(grpId, (observedById.get(grpId) || 0) + 1);
  }
  if (expectedById.size && observedById.size) {
    const mismatch = [...observedById.entries()].find(([grpId, quantity]) => !expectedById.has(grpId) || quantity > expectedById.get(grpId));
    if (mismatch) {
      return {
        status: 'rejected',
        reason: 'The opening hand contains cards that are not in the registered draft deck.',
        grpId: mismatch[0]
      };
    }
  }

  return {
    status: 'accepted',
    reason: `Arena's ${expectedTotal}-card game deck and opening hand match the registered draft deck.`,
    expectedTotal
  };
}

function reviewClearlyMismatchesDeck(review) {
  const deckNames = new Set([...(review?.deck?.cards || []), ...(review?.deck?.lands || [])]
    .map((card) => normalizeCardName(card.name))
    .filter(Boolean));
  if (!deckNames.size) return false;
  const observed = (review?.drawnCards || review?.cardsSeen || [])
    .filter((card) => card?.name && !String(card.name).startsWith('Arena card '));
  const totals = observed.reduce((result, card) => {
    const quantity = Number(card.quantity || 1);
    if (deckNames.has(normalizeCardName(card.name))) result.matches += quantity;
    else result.mismatches += quantity;
    return result;
  }, { matches: 0, mismatches: 0 });
  return totals.mismatches >= 3 && totals.mismatches > totals.matches;
}

function groupedSeenCards(cards) {
  const grouped = new Map();
  for (const card of cards.values()) {
    if (!card?.name || card.name === 'Unknown card' || card.name.startsWith('Arena card ')) continue;
    const current = grouped.get(card.name) || { name: card.name, quantity: 0, manaCost: card.manaCost || '', typeLine: card.typeLine || '' };
    current.quantity += 1;
    grouped.set(card.name, current);
  }
  return [...grouped.values()].sort((a, b) => manaValue(a.manaCost) - manaValue(b.manaCost) || a.name.localeCompare(b.name));
}

function groupedPlayedCards(cards) {
  const grouped = new Map();
  for (const entry of cards.values()) {
    const card = entry.card;
    if (!card?.name || isLand(card)) continue;
    const current = grouped.get(card.name) || {
      name: card.name,
      quantity: 0,
      manaCost: card.manaCost || '',
      typeLine: card.typeLine || '',
      damage: 0,
      playerDamage: 0,
      turnsInPlay: new Set(),
      survived: 0
    };
    current.quantity += 1;
    current.damage += Number(entry.damage || 0);
    current.playerDamage += Number(entry.playerDamage || 0);
    current.tokenPlayerDamage = (current.tokenPlayerDamage || 0) + (entry.tokenPlayerDamage || 0);
    current.creatureDamage = (current.creatureDamage || 0) + (entry.creatureDamage || 0);
    for (const turn of entry.turnsInPlay || []) current.turnsInPlay.add(turn);
    current.survived += Number(entry.endedOnBattlefield || 0);
    current.castObserved = Boolean(current.castObserved || entry.castObserved);
    if (entry.castFaceName) current.castFaceName = entry.castFaceName;
    // "Cast but never resolved" is only meaningful for permanents cast as
    // themselves: instants and sorceries never reach the battlefield, and a
    // card cast by its spell face did exactly what it was played to do.
    const isPermanent = /Creature|Artifact|Enchantment|Planeswalker|Battle/i.test(String(card.typeLine || ''));
    if (entry.castObserved && !entry.castFaceName && isPermanent && !entry.turnsInPlay?.size && !entry.endedOnBattlefield && !Number(entry.damage || 0)) {
      current.neverResolved = (current.neverResolved || 0) + 1;
    }
    grouped.set(card.name, current);
  }
  return [...grouped.values()].map((entry) => ({
    ...entry,
    turnsInPlay: entry.turnsInPlay.size
  })).sort((left, right) => right.playerDamage - left.playerDamage || right.damage - left.damage || right.turnsInPlay - left.turnsInPlay || left.name.localeCompare(right.name));
}

function severityValue(level) {
  return ({ LOW: 0, MODERATE: 1, HIGH: 2 })[level] || 0;
}

function manaSample(record) {
  if (!record.openingHandFrozen || !record.openingHand.every(c => c.typeLine)) return null;
  const draws = record.drawSequence;
  const tail = [];
  for (let i = draws.length - 1; i >= 0 && draws[i]?.land && !draws[i].ambiguous && draws[i].lands >= 5; i--) tail.unshift(draws[i]);
  // Require a sustained dry spell across turns, not a single draw spell.
  const lateFlood = tail.length >= 4 && new Set(tail.map(d => d.turn)).size >= 3;
  return {
    complete: !draws.includes(null),
    cards: record.openingHand.length + draws.filter(Boolean).length,
    lands: record.openingHand.filter(isLand).length + draws.filter(d => d?.land).length,
    lateDraws: lateFlood ? tail.map(d => d.name) : []
  };
}

// Only consecutive, fully observed turns count. The last land count
// alone can hide an early stall when the next land arrived at the end.
function landStall(timeline, sample) {
  if (!sample?.complete || timeline.length < 6) return null;
  const count = timeline[2]?.lands;
  if (count !== 3 || !timeline.slice(0, 3).every((t, i) => t.lands === i + 1)) return null;
  let i = 3;
  while (i < timeline.length && timeline[i].lands === count && !timeline[i].landPlayed) i++;
  const next = timeline[i];
  if (i < 6 || (next && next.lands !== 4) || !timeline.slice(0, i + 1).every((t, j) =>
      t.playerTurn === j + 1 && t.gameTurn === timeline[0].gameTurn + 2 * j && t.gameTurn <= 2 * (j + 1))) return null;
  if (sample.lands > (next ? 4 : 3) && (!next || next === timeline.at(-1))) return null;
  const detail = 'You stayed on three lands through your turn ' + i + '.' +
    (next ? ' Your fourth land entered on your turn ' + next.playerTurn + '.' : '');
  return { missed: i - 3, detail };
}

function opponentDevelopment(review, timeline) {
  if (!review.won || review.status !== 'complete' || timeline.length < 4 || timeline.length > 6 ||
      !timeline.every((t, i) => t.playerTurn === i + 1 && t.gameTurn === timeline[0].gameTurn + 2 * i &&
        t.gameTurn <= (i + 1) * 2 && t.lands === i + 1)) return null;
  const turns = review.gameTrajectory || [];
  const seat = inferredLocalSeatId(review);
  if (!seat || turns.length !== review.turns || !turns.every((t, i) =>
      t.gameTurn === i + 1 && Number.isInteger(t.opponent?.peakCreatures) && t.opponent.peakCreatures <= 1)) return null;
  const first = turns.find(t => t.opponent.peakCreatures);
  if (first && first.gameTurn <= timeline[2].gameTurn) return null;
  const hits = (review.damageEvents || []).filter(h => h.combatDamage && h.amount > 0 &&
    h.sourceCard?.controllerSeatId === seat && h.affectedIds?.includes(3 - seat));
  const rounds = new Set(hits.map(h => h.turn)).size;
  if (rounds < 3 || (review.links || []).some(l => ['removal', 'toLibrary', 'stun', 'sagaExile', 'blinkReturn'].includes(l.kind))) return null;
  const basic = timeline[2].sameBasic;
  const delayed = basic && timeline.slice(0, 3).every(t => t.sameBasic === basic) && timeline.some(t => t.basicNames?.some(n => n !== basic));
  const draw = review.links?.find(l => l.kind === 'opposingDraw' && (!first || l.turn < first.gameTurn));
  const text = ['Limited early development. Your opponent made their first ' + timeline.length + ' land drops.' +
    (delayed ? ' Their first three lands were ' + (basic === 'Plains' ? basic : basic + 's') + '.' : '')];
  if (draw) text.push(draw.source.name + ' drew them ' + draw.amount + ' cards.');
  text.push(first ? 'Their first creature appeared on turn ' + first.gameTurn + '.' : 'No opposing creature entered play.');
  text.push('You connected in combat on ' + rounds + ' turns.');
  return text.join(' ');
}

function playerVariance(player, review, local) {
  const timeline = player?.timeline || [];
  const final = timeline.at(-1) || { lands: 0, playerTurn: 0, visibleNonlands: 0 };
  const missed = timeline.filter((turn, index) => index > 0 && !turn.landPlayed && turn.lands <= timeline[index - 1].lands);
  const earlyMisses = missed.filter((turn) => turn.playerTurn <= 4);
  const manaAt = t => t.lands + (t.rocks?.length || 0);
  // Keep the raw land sample independent of the board. A low count
  // late in a game need not indicate an early development problem.
  const developed = timeline.length >= 8 && timeline.slice(0, 8).every((t, i) =>
    t.playerTurn === i + 1 && t.gameTurn === timeline[0].gameTurn + 2 * i && t.gameTurn <= 2 * (i + 1) &&
    (i >= 4 || t.landPlayed || t.lands > (timeline[i - 1]?.lands || 0))) &&
    timeline.some(t => t.playerTurn <= 8 && manaAt(t) >= 6) && manaAt(final) >= 6;
  const rockNames = final.rocks || [];
  let level = 'LOW';
  let kind = 'stable';
  let delta = null;
  let expectedLands = null;
  let observedLands = null;

  const stall = local && review.status === 'complete' ? landStall(timeline, player?.sample) : null;
  const origins = final.origins || {};
  const ordinaryLands = final.lands - (origins.fromLibrary || 0) - (origins.otherOwner || 0) - (origins.other || 0);
  const sample = player?.sample;
  const lateDraws = local && review.status === 'complete' && Array.isArray(sample?.lateDraws) ? sample.lateDraws : [];
  if (local) {
    const drawn = review.drawnCards || review.cardsSeen || [];
    const deckLands = (review.deck?.lands || []).reduce((total, card) => total + Number(card.quantity || 1), 0);
    const deckTotal = Number(review.deck?.total || 40);
    const legacy = !sample && !(review.captureVersion >= 9);
    const count = cards => cards.reduce((total, card) => total + Number(card.quantity || 1), 0);
    const observed = legacy ? count(drawn) : (sample?.complete ? sample.cards : 0);
    observedLands = legacy ? count(drawn.filter(isLand)) : (sample?.complete ? sample.lands : null);
    if (observed && deckLands) {
      expectedLands = observed * deckLands / deckTotal;
      delta = observedLands - expectedLands;
    }
    const fourthTurn = timeline.find((turn) => turn.playerTurn === 4);
    if (stall && !developed && delta !== null && delta <= -1.75 && stall.missed >= 4) {
      level = 'HIGH';
      kind = 'starved';
    } else if (lateDraws.length) {
      level = lateDraws.length >= 5 || delta >= 3 ? 'HIGH' : 'MODERATE';
      kind = 'flooded';
    } else if ((fourthTurn && manaAt(fourthTurn) <= 2) || (!developed && delta !== null && delta <= -3)) {
      level = 'HIGH';
      kind = 'starved';
    } else if (delta !== null && delta >= 3) {
      level = 'HIGH';
      kind = 'flooded';
    } else if (earlyMisses.filter(t => manaAt(t) < t.playerTurn).length >= 2 || (!developed && delta !== null && delta <= -1.75)) {
      level = 'MODERATE';
      kind = 'starved';
    } else if (delta !== null && delta >= 2) {
      level = 'MODERATE';
      kind = 'flooded';
    }
  } else {
    const fourthTurn = timeline.find((turn) => turn.playerTurn === 4);
    if (fourthTurn && manaAt(fourthTurn) <= 2) {
      level = 'HIGH';
      kind = 'starved';
    } else if (ordinaryLands >= 9 && ordinaryLands >= Number(final.visibleNonlands || 0) + 3) {
      level = 'HIGH';
      kind = 'flooded';
    } else if (earlyMisses.filter(t => manaAt(t) < t.playerTurn).length >= 2 || (timeline.length >= 5 && manaAt(final) <= 3)) {
      level = 'MODERATE';
      kind = 'starved';
    } else if (ordinaryLands >= 7 && ordinaryLands > Number(final.visibleNonlands || 0)) {
      level = 'MODERATE';
      kind = 'flooded';
    }
  }

  const expectedText = expectedLands === null
    ? null
    : `${observedLands} lands${sample ? ` in ${sample.cards} cards from the kept hand and draws` : ' observed'} versus ${expectedLands.toFixed(1)} expected from the registered ${review.deck?.lands?.reduce((total, card) => total + Number(card.quantity || 1), 0) || 0}/${review.deck?.total || 40} mana base`;
  const provenance = [
    origins.fromLibrary && `${origins.fromLibrary} directly from the library`,
    origins.otherOwner && `${origins.otherOwner} from ${local ? 'your opponent’s' : 'your'} deck`,
    origins.other && `${origins.other} from other sources`
  ].filter(Boolean);
  const development = timeline.length
    ? `${final.lands} lands after ${final.playerTurn} turns · ${missed.length} turn${missed.length === 1 ? '' : 's'} without an observed land increase or play${local ? '' : ` · ${Number(final.visibleNonlands || 0)} nonland card${Number(final.visibleNonlands) === 1 ? '' : 's'} visible in public zones`}`
    : 'No reliable turn-by-turn mana record';
  return {
    level,
    kind,
    finalLands: final.lands,
    manaRocks: rockNames,
    permanentSources: manaAt(final),
    turns: final.playerTurn,
    stall,
    missedLandDrops: missed.map((turn) => turn.playerTurn),
    expectedLands: expectedLands === null ? null : Math.round(expectedLands * 10) / 10,
    observedLands,
    lateDraws,
    detail: [lateDraws.length && lateDraws.join(' → '), expectedText, development,
      rockNames.length && [final.lands + ' lands', ...rockNames].join(' + ') + ' · ' + manaAt(final) + ' permanent mana sources',
      developed && delta <= -1.75 && 'Land drops on each of the first four turns, with six mana sources by turn eight',
      provenance.length && `Lands outside the draw estimate · ${provenance.join(', ')}`
    ].filter(Boolean).join('. ') + '.'
  };
}

function colorShortage(review) {
  const held = (review.stranded || []).filter(c => c.kind === 'color' && c.turns >= 2 && c.missingColors?.length === 1 &&
    !review.cardsPlayed?.some(p => p.name === c.name));
  const names = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
  for (const [color, name] of Object.entries(names)) {
    const group = held.filter(c => c.missingColors[0] === color);
    const count = new Set(group.map(c => c.name)).size;
    const turns = new Set(group.flatMap(c => c.turnNumbers || [])).size;
    if (count === 1 && turns >= 2) {
      // A single spell can be stranded despite normal land development.
      // Require distinct observed turns without a source of its fixed color.
      const spell = group[0];
      const affected = [...new Set(spell.turnNumbers)].filter(n => {
        const t = review.manaTimeline?.find(row => row.turn === n);
        return t?.lands >= spell.manaValue && t.sources?.[color] === 0 &&
          (!review.playerMana?.you?.timeline?.[n - 1]?.rocks?.length || spell.lateFix?.turn === n);
      });
      if (affected.length < 2 || !manaProfile(spell.manaCost).fixedColors.includes(color)) continue;
      const fix = spell.lateFix;
      const late = fix && affected.includes(fix.turn) && fix.available < spell.manaValue;
      const when = affected.length === 2 ? 'your turns ' + affected.join(' and ') : affected.length + ' of your turns';
      const detail = 'On ' + when + ', you had enough lands for ' + spell.name + ' but lacked ' + name + '.' +
        (late ? ' On your turn ' + fix.turn + ', ' + fix.name + ' gave you ' + name + ' with ' +
          fix.available + ' untapped sources for a ' + spell.manaValue + '-mana spell.' : '');
      return { color, name, count, turns: affected.length, spell: spell.name, detail, lateFix: late ? fix : null };
    }
    if (count < 2) continue;
    const detail = `Missing ${name} mana affected ${count} different spells` +
      (turns ? ` across ${turns} of your turns.` : '.');
    return { color, name, count, turns, detail };
  }
  return null;
}

function varianceAnalysis(review) {
  const you = playerVariance(review.playerMana?.you, review, true);
  const opponent = playerVariance(review.playerMana?.opponent, review, false);
  const development = opponentDevelopment(review, review.playerMana?.opponent?.timeline || []);
  if (development) {
    opponent.development = true;
    opponent.detail = development;
  }
  const level = severityValue(you.level) >= severityValue(opponent.level) ? you.level : opponent.level;
  const shortage = colorShortage(review);
  if (shortage) {
    you.colorShortage = shortage;
    return { level, you, opponent, headline: 'Short on ' + shortage.name + ' mana', summary: shortage.detail };
  }
  if (you.stall && you.kind === 'starved') {
    const treasures = new Set((review.links || []).filter(l => l.kind === 'token' && l.target.name === 'Treasure').map(l => l.target.instanceId));
    const held = review.stranded?.find(c => c.kind === 'curve' && c.turns >= 2 && c.manaValue > you.finalLands &&
      !review.cardsPlayed?.some(p => p.name === c.name));
    return { level, you, opponent, headline: 'Early mana shortage',
      summary: you.stall.detail + (treasures.size ? ' You created ' + treasures.size + ' Treasure token' + (treasures.size === 1 ? '.' : 's.') : '') +
        (held ? ' ' + held.name + ' stayed in hand.' : '') };
  }
  if (you.lateDraws.length) {
    const hand = review.playerMana.you.handLands;
    return {
      level, you, opponent, headline: 'Late flood',
      summary: `Your last ${you.lateDraws.length} draws were lands. You finished with ${you.finalLands} lands in play${Number.isInteger(hand) ? ` and ${hand} in hand` : ''}.`
    };
  }
  const subjects = [you.level !== 'LOW' ? `your mana was ${you.kind}` : null, opponent.level !== 'LOW' ? `the opponent was ${opponent.kind}` : null].filter(Boolean);
  return {
    level,
    headline: level === 'LOW' ? 'No strong mana-variance signal' : `${level.charAt(0)}${level.slice(1).toLowerCase()} mana variance`,
    summary: subjects.length
      ? `${subjects.join(' and ')} by Pick 42’s factual thresholds. This is evidence about draw shape, not proof that luck decided the result.`
      : 'Neither player crossed Pick 42’s flood or mana-starvation threshold.',
    you,
    opponent
  };
}

// Chance of seeing at least one of `copies` in `seen` draws from a `deckSize`
// deck (hypergeometric, as the running product of consecutive misses).
function topSeenProbability(copies, deckSize, seen) {
  if (!copies || !deckSize || seen <= 0) return 0;
  let missedAll = 1;
  for (let draw = 0; draw < Math.min(seen, deckSize); draw += 1) {
    const nonCopies = deckSize - copies - draw;
    if (nonCopies <= 0) return 1;
    missedAll *= nonCopies / (deckSize - draw);
  }
  return 1 - missedAll;
}

// Inclusion-exclusion over the four named cards, sampling without replacement.
// Each subset contributes the chance of missing every copy in that subset.
function probabilityOfAll(top, deckSize, seen) {
  if (top.length !== 4 || !seen || seen > deckSize || top.reduce((n, c) => n + c.copies, 0) > deckSize) return null;
  let probability = 1;
  for (let mask = 1; mask < 16; mask++) {
    let copies = 0;
    let sign = 1;
    top.forEach((card, index) => {
      if (mask & (1 << index)) { copies += card.copies; sign *= -1; }
    });
    probability += sign * (1 - topSeenProbability(copies, deckSize, seen));
  }
  return Math.min(1, Math.max(0, probability));
}

function drawQualityAnalysis(review, seventeenLands = []) {
  const rows = new Map(seventeenLands.map((row) => [normalizeCardName(row.name), row]));
  const deckCards = (review.deck?.cards || []).filter((card) => !isLand(card));
  const ratedDeck = deckCards.map((card) => {
    const row = rows.get(normalizeCardName(card.name));
    const rawIih = row?.improvementInHand ?? row?.improvementWhenDrawn;
    const iih = rawIih === null || rawIih === undefined || rawIih === '' ? NaN : Number(rawIih);
    return Number.isFinite(iih) ? { name: card.name, iih, gamesInHand: Number(row.gamesInHand || 0), copies: Number(card.quantity) || 1 } : null;
  }).filter(Boolean).sort((left, right) => right.iih - left.iih || left.name.localeCompare(right.name));
  const drawn = new Map((review.drawnCards || review.cardsSeen || []).filter((card) => !isLand(card)).map((card) => [normalizeCardName(card.name), card]));
  const reliable = ratedDeck.filter((card) => card.gamesInHand >= 1000);
  const ranked = reliable.length >= 4 ? reliable : ratedDeck;
  const top = ranked.slice(0, Math.min(4, ranked.length));
  const topDrawn = top.filter((card) => drawn.has(normalizeCardName(card.name)));
  const displayCard = (card, category) => ({
    ...card,
    category,
    quantity: review.captureVersion >= 2 ? Number(drawn.get(normalizeCardName(card.name))?.quantity || 1) : null
  });
  const topCards = top.map((card) => drawn.has(normalizeCardName(card.name))
    ? displayCard(card, 'TOP-4 · DRAWN')
    : { ...card, category: 'TOP-4 · NOT DRAWN', quantity: 0 });
  const topNames = new Set(topCards.map((card) => normalizeCardName(card.name)));
  const liabilities = ratedDeck
    .filter((card) => drawn.has(normalizeCardName(card.name)) && card.iih <= -2 && card.gamesInHand >= 1000 && !topNames.has(normalizeCardName(card.name)))
    .sort((left, right) => left.iih - right.iih || right.gamesInHand - left.gamesInHand)
    .map((card) => displayCard(card, 'NOTABLE LIABILITY'));
  // A tripled card is expected in hand far more often than a singleton, so
  // "strong" and "exceptional" must beat a copy-aware baseline: the summed
  // hypergeometric chance of seeing each top card in the cards actually seen.
  const deckSize = Number(review.deck?.total)
    || [...(review.deck?.cards || []), ...(review.deck?.lands || [])].reduce((total, card) => total + (Number(card.quantity) || 1), 0);
  const seenCount = review.captureVersion >= 2
    ? (review.drawnCards || review.cardsSeen || []).reduce((total, card) => total + (Number(card.quantity) || 1), 0)
    : 0;
  const expected = seenCount && deckSize
    ? Number(top.reduce((total, card) => total + topSeenProbability(card.copies, deckSize, seenCount), 0).toFixed(2))
    : null;
  const beatsBaseline = (margin) => expected === null || topDrawn.length - expected >= margin;
  let tier = 'unrated';
  const allProbability = probabilityOfAll(top, deckSize, seenCount);
  if (top.length === 4 && topDrawn.length === 4 && (allProbability === null || allProbability <= 0.05)) tier = 'near-ceiling';
  else if (top.length >= 4 && topDrawn.length >= 3 && beatsBaseline(1.5)) tier = 'exceptional';
  else if (topDrawn.length >= 2 && beatsBaseline(0.75)) tier = 'strong';
  else if (topDrawn.length >= 1) tier = 'average';
  else if (top.length && liabilities.length) tier = 'rough';
  else if (top.length) tier = 'average';
  const odds = allProbability === null ? '' : ' A random sample of this size includes all four ' +
    (allProbability < 0.001 ? 'under 0.1' : (100 * allProbability).toFixed(1)) + '% of the time.';
  const baseline = expected === null
    ? ''
    : ` Copy counts put the expected baseline near ${expected.toFixed(1)} of ${top.length} for the ${seenCount} cards you saw.`;
  return {
    available: ratedDeck.length > 0,
    tier,
    topCount: top.length,
    topDrawnCount: topDrawn.length,
    expectedTopDrawn: expected,
    allProbability,
    seenCount: seenCount || null,
    summary: ratedDeck.length
      ? `You saw ${topDrawn.length} of the ${top.length} highest-IIH cards in this deck.${baseline}${odds}`
      : 'No matching 17Lands IIH rows were available for the registered deck.',
    note: 'The full top four is marked drawn or not drawn; beyond that, only reliable draws at or below −2.0pp IIH are shown. The baseline weighs each card’s copy count against the cards seen. IIH is historical correlation, not causal credit.',
    cards: [...topCards, ...liabilities]
  };
}

function contributionAnalysis(review, variance) {
  if (timeout(review)) {
    const reason = 'Limited evidence from a timeout.';
    return { mvp: [], lvp: [], damage: [], mvpEmpty: reason, lvpEmpty: reason };
  }
  const deckNames = new Set((review.deck?.cards || []).map((card) => normalizeCardName(card.name)));
  const played = (review.cardsPlayed || []).filter((card) => deckNames.has(normalizeCardName(card.name)));
  const damage = played.filter(card => card.damage > 0)
    .sort((a, b) => (b.playerDamage || 0) - (a.playerDamage || 0) || b.damage - a.damage)
    .map(card => {
      const opponent = card.playerDamage || 0;
      const other = card.damage - opponent - (card.creatureDamage || 0);
      const detail = [
        card.tokenPlayerDamage ? card.tokenPlayerDamage + ' to opponent from tokens' : null,
        opponent > (card.tokenPlayerDamage || 0) ? (opponent - (card.tokenPlayerDamage || 0)) + ' to opponent directly' : null,
        card.creatureDamage ? card.creatureDamage + ' to creatures' : null,
        other ? other + ' other damage' : null
      ].filter(Boolean).join(' · ');
      return { name: card.name, label: opponent ? opponent + ' TO OPPONENT' : card.damage + ' DAMAGE', detail };
    });
  const mvp = damage.slice(0, 3).map(row => ({ ...row }));
  // Attach defensive evidence to the actual card (or token creator).
  // Never convert power blocked into hypothetical damage prevented.
  const links = review.links || [];
  const support = new Map();
  const seat = inferredLocalSeatId(review);
  const combined = exchanges(links, seat);
  const grouped = new Set(combined.flatMap(group => group.members));
  const credit = (source, label, detail) => {
    if (!deckNames.has(normalizeCardName(source.name))) return;
    const row = support.get(source.name) || { name: source.name, label, details: new Set() };
    row.details.add(detail);
    support.set(source.name, row);
  };
  for (const hit of links) {
    const counter = counterSupport(links, hit);
    if (!counter) continue;
    credit(counter.source, 'SUPPORT', '+1/+1 on ' + hit.target.name + ' · ' + hit.amount + ' damage matched ' + hit.victim.name + '’s toughness');
  }
  for (const play of combined) credit(play.source, 'EXCHANGE', play.detail);
  const blockers = new Map();
  for (const block of links.filter(l => l.kind === 'block')) {
    if (!review.damageEvents?.some(e => e.turn === block.turn && e.combatDamage && e.amount > 0 &&
        e.sourceCard?.instanceId === block.target.instanceId && e.affectedIds?.includes(block.source.instanceId))) continue;
    if (!blockers.has(block.source.instanceId)) blockers.set(block.source.instanceId, new Set());
    blockers.get(block.source.instanceId).add(block.turn);
  }
  for (const [id, turns] of blockers) {
    if (turns.size >= 2) credit(links.find(l => l.kind === 'block' && l.source.instanceId === id).source,
      'BLOCK', 'Blocked on ' + turns.size + ' turns');
  }
  for (const play of combatBlocks(review, inferredLocalSeatId(review))) {
    if (play.blocker) credit(play.blocker, 'BLOCK', play.detail);
  }
  for (const link of links) {
    const { kind, source, target, turn } = link;
    if (kind === 'block' && link.power >= 4) {
      const token = links.find(l => l.kind === 'token' && l.target.instanceId === source.instanceId);
      credit(token?.source || source, 'BLOCK', (token ? 'Token blocked ' : 'Blocked ') + target.name + ' on turn ' + turn);
    }
    if (kind === 'deathtouch') credit(source, 'DEATHTOUCH', target.name + ' dealt ' + link.amount + ' to ' + link.victim.name + ', which died from deathtouch');
    if (kind === 'deathCounters') credit(source, 'COUNTERS', 'Entered as a ' + link.power + '/' + link.toughness + ' after ' + link.deaths.length + ' creature deaths');
    if (kind === 'boostHit') credit(source, 'COMBAT', '+' + link.bonus + ' power when ' + target.name + ' dealt ' + link.amount + ' damage');
    if (kind === 'selectionCast') credit(source, 'CARD SELECTION', `Found ${target.name} on turn ${link.selectedTurn}, cast on turn ${turn}`);
    if (kind === 'landReturn') {
      const played = links.some(l => l.kind === 'recoveredPlay' && l.handId === target.instanceId);
      credit(source, 'LAND RECOVERY', `Recovered ${target.name} on turn ${turn}` + (played ? ', played that turn' : ''));
    }
    if (kind === 'bounce') credit(source, 'BOUNCE', `Returned ${target.name} to hand on turn ${turn}`);
    if (kind === 'bounceAura') credit(source, 'BOUNCE', 'Removed ' + link.aura.name + (link.role ? ' Role' : ''));
    if (kind === 'answer') {
      const draw = drawnAnswer(links, link);
      if (draw) credit(draw.source, 'DRAW', 'Drew ' + draw.target.name + ', which removed ' + target.name + ' on turn ' + turn);
      const hit = answerUntap(links, review.damageEvents || [], inferredLocalSeatId(review), link);
      if (hit) credit(hit.sourceCard, 'UNTAP', 'Dealt ' + hit.amount + ' after ' + source.name + ' untapped it on turn ' + turn);
    }
    if (kind === 'celebration') {
      for (const entry of [source, link.second]) {
        const creator = links.find(l => l.kind === 'token' && l.target.instanceId === entry.instanceId && l.turn === turn);
        const cast = creator && links.find(l => l.kind === 'cast' && l.source.instanceId === creator.source.instanceId);
        credit(cast?.source || creator?.source || entry, 'CELEBRATION', 'Enabled Celebration for ' + target.name + ' on turn ' + turn);
      }
    }
    if (kind === 'blinkReturn') {
      const cast = links.find(l => l.kind === 'cast' && l.source.instanceId === source.instanceId);
      credit(cast?.source || source, 'RESPONSE', source.name + ' returned ' + target.name + ' after ' + link.threat.name + ' targeted it');
    }
    if (kind === 'counter') credit(source, 'COUNTER', `Countered ${target.name} on turn ${turn}`);
    if (kind === 'auraReturn') {
      credit(source, 'BOUNCE', `Returned ${target.name} to hand and removed ${link.aura.name} on turn ${turn}`);
      const draw = links.find(l => l.kind === 'draw' && l.source.instanceId === source.instanceId && l.stateId === link.stateId);
      if (draw) credit(source, 'DRAW', 'Drew ' + draw.target.name);
    }
    if (kind === 'tokenBounce') credit(source, 'TOKEN REMOVAL', 'Removed a ' + target.name + ' token on turn ' + turn);
    if (kind === 'answer' && link.pending) credit(source, 'RESPONSE', 'Removed ' + target.name + ' in response to ' + link.pending.name);
    if (kind === 'roleHit') credit(source, 'ROLE', '+1/+1 on ' + target.name + ' during combat on turn ' + turn);
    if (kind === 'attackCounter') {
      credit(source, 'ROLE', link.token.name + ' put a +1/+1 counter on ' + target.name + ' on turn ' + turn);
      credit(target, 'COUNTER', 'Received a +1/+1 counter from ' + source.name + '’s ' + link.token.name + ' Role');
    }
    if (kind === 'counterHit') credit(source, 'ROLE', 'Counter in place when ' + target.name + ' hit on turn ' + turn);
    if (kind === 'stun') credit(target, 'TARGETED', source.name + ' added ' + link.amount +
      ' stun counter' + (link.amount === 1 ? '' : 's') + ' on turn ' + turn);
    if (kind === 'toLibrary') credit(target, 'TARGETED', source.name + ' put it into your library on turn ' + turn);
    if (kind === 'roleLoss') credit(source, 'ROLE', target.name + ' caused ' + link.amount + ' life loss on turn ' + turn);
    if (kind === 'trade' && !grouped.has(link)) credit(source, 'TRADE', `Traded with ${target.name} on turn ${turn}`);
  }
  for (const { source, mana, count, turn } of stunInvestments(links)) {
    if (mvp.some(row => row.name === source.name)) {
      credit(source, 'ACTIVATION', mana + ' mana spent removing ' + count + ' stun counter' +
        (count === 1 ? '' : 's') + ' on turn ' + turn);
    }
  }
  // Preserve the damage leaders, with room for one additional card that
  // provided an exact damage bonus or multiple support effects.
  for (const { name, label, details } of support.values()) {
    const detail = [...details].join(' · ');
    const existing = mvp.find(row => row.name === name);
    if (existing) existing.detail += ' · ' + detail;
    else if (mvp.length < 3 || (mvp.length === 3 && (details.size >= 2 || label === 'SUPPORT'))) {
      const damageRow = damage.find(row => row.name === name);
      mvp.push({ name, label: details.size > 1 ? 'SUPPORT' : label, detail: damageRow ? damageRow.detail + ' · ' + detail : detail });
    }
  }
  const playedNames = new Set(played.map((card) => normalizeCardName(card.name)));
  const drawnNames = new Set((review.drawnCards || review.cardsSeen || []).map((card) => normalizeCardName(card.name)));
  const lvp = (review.stranded || [])
    .filter(card => card.kind !== 'color' && !review.stranded.some(other => other.name === card.name && other.kind === 'color'))
    .filter(card => !limitedResult(review) && !(variance.you.kind === 'starved' && card.kind === 'curve'))
    .filter((card) => card.turns >= 2 && drawnNames.has(normalizeCardName(card.name)) && !playedNames.has(normalizeCardName(card.name)))
    .slice(0, 2)
    .map((card) => ({
      name: card.name,
      label: 'NEVER DEPLOYED',
      detail: `${card.name} remained uncast across ${card.turns} recorded turn${card.turns === 1 ? '' : 's'}.`
    }));
  return {
    mvp,
    opponent: opposingImpact(review, seat),
    damage,
    lvp,
    mvpEmpty: 'No card had enough recorded evidence for an MVP.',
    lvpEmpty: 'No defensible LVP: Pick 42 will not call a card bad merely because it was drawn or died.'
  };
}

function controlScore(snapshot) {
  if (!snapshot?.you || !snapshot?.opponent) return 0;
  const lifeLead = Number(snapshot.you.life || 0) - Number(snapshot.opponent.life || 0);
  const powerLead = Number(snapshot.you.power || 0) - Number(snapshot.opponent.power || 0);
  const creatureLead = Number(snapshot.you.creatures || 0) - Number(snapshot.opponent.creatures || 0);
  const boardLead = Number(snapshot.you.nonlands || 0) - Number(snapshot.opponent.nonlands || 0);
  const handLead = Number(snapshot.you.hand || 0) - Number(snapshot.opponent.hand || 0);
  return lifeLead * 0.4 + powerLead + creatureLead * 1.5 + boardLead * 0.5 + handLead * 0.25;
}

function effectiveRulesText(card) {
  return [
    card?.effectiveRulesText,
    card?.rulesText,
    ...(card?.abilitySourceCards || []).map((source) => source?.rulesText)
  ].filter(Boolean).join('\n');
}

function hasKeyword(card, keyword) {
  return new RegExp(`\\b${keyword}\\b`, 'i').test(effectiveRulesText(card));
}

function canBlockFlying(card) {
  return /\bCreature\b/i.test(String(card?.typeLine || ''))
    && !card?.tapped
    && (hasKeyword(card, 'flying') || hasKeyword(card, 'reach'));
}

// A precombat concession can establish exposure, never damage or a forced loss.
function attackExposure(review, choices) {
  const end = review.endBoard;
  if (review.result?.reason !== 'Concede' || end?.phase !== 'First main' || end.stack !== 0) return null;
  const choice = choices.filter(c => c.turn === review.turns - 1).at(-1);
  const final = review.gameTrajectory?.at(-1);
  if (!choice || final?.gameTurn !== review.turns || final.activeSeatId !== choice.opponentSeatId ||
      !(final.you.life > 0 && final.opponent.life > 0) || final.you.life !== choice.board.you.life) return null;
  const ours = end.creatures.filter(c => c.controllerSeatId === choice.localSeatId);
  if (ours.length !== 1 || !ours[0].tapped || choice.board.you.creatures?.length !== 1) return null;
  const attacker = choice.board.you.creatures[0];
  if (attacker.tapped || attacker.instanceId !== ours[0].instanceId || /can't block|vigilance/i.test(attacker.rulesText) ||
      !choice.attackers.some(a => a.instanceId === attacker.instanceId)) return null;
  const hit = review.damageEvents?.find(e => e.turn === choice.turn && e.combatDamage && e.amount > 0 &&
    e.sourceCard?.instanceId === attacker.instanceId && e.affectedIds?.includes(choice.opponentSeatId));
  if (!hit) return null;
  const threats = end.creatures.filter(c => c.controllerSeatId === choice.opponentSeatId && !c.tapped && !c.defender &&
    c.power > 0 && choice.board.opponent?.creatures?.some(old => old.instanceId === c.instanceId));
  const power = threats.reduce((n, c) => n + c.power, 0);
  if (power < final.you.life) return null;
  return {
    detected: true, kind: 'attack-risk', label: 'ATTACK RISK', confidence: 'VISIBLE BOARD · BEFORE COMBAT',
    title: `Turn ${choice.turn} · ${attacker.name} attacked for ${hit.amount} and left no untapped creature.`,
    summary: `You conceded at ${final.you.life} life before combat. Your opponent had ${power} power in untapped creatures.`,
    action: `Holding ${attacker.name} back was an alternative to compare.`,
    evidence: { power, life: final.you.life, choiceTurn: choice.turn }
  };
}

function turningPointAnalysis(review) {
  const unavailable = (reason) => ({ detected: false, reason });
  if (!review || review.status === 'recording') return unavailable('Waiting for the game to finish.');
  if (timeout(review)) return unavailable('Game ended by timeout.');
  if (review.won === true) {
    const final = review.gameTrajectory?.at(-1);
    if (review.result?.reason === 'Concede' && !limitedResult(review) && final?.gameTurn === review.turns &&
        final.opponent.creatures === 0 && final.opponent.life > 0 && final.you.creatures > 0 && Number.isFinite(final.you.power)) {
      const play = exchanges(review.links || [], inferredLocalSeatId(review)).find(p =>
        p.turn === review.turns && p.opposingDeaths >= p.friendlyDeaths + 2);
      if (play) return {
        detected: true, kind: 'sweep', turn: play.turn, label: 'BOARD WIPE',
        title: play.source.name + ' cleared the opposing board',
        summary: play.text + ' Your opponent conceded at ' + final.opponent.life + ' life with ' +
          final.you.power + ' power on your side.', action: ''
      };
    }
    return winningFinish(review);
  }
  if (review.won !== false) return unavailable('Waiting for a recorded result.');

  const choices = (review.combatChoices || []).filter((choice) => choice?.attackers?.length && choice?.board?.you);
  const damageEvents = (review.damageEvents || [])
    .filter((event) => event?.kind === 'damage' && Number(event.amount || 0) > 0 && event.sourceCard)
    .sort((left, right) => Number(right.turn || 0) - Number(left.turn || 0));
  const risk = attackExposure(review, choices);
  if (risk) return risk;
  const projected = nextAttack(review, inferredLocalSeatId(review));
  if (projected) return projected;
  const swing = !limitedResult(review) && opponentSwing(review, inferredLocalSeatId(review));
  if (!choices.length || !damageEvents.length) return swing || unavailable('No complete attacker-choice and lethal-damage pair was recorded.');

  const trajectory = review.gameTrajectory || [];
  const localSeatId = Number(choices[0]?.localSeatId || 0);
  for (const lethal of damageEvents) {
    const lethalTurn = Number(lethal.turn || 0);
    const source = lethal.sourceCard;
    const hitYou = (lethal.affectedIds || []).some((id) => Number(id) === localSeatId);
    if (!hitYou || Number(source.controllerSeatId || source.ownerSeatId || 0) === localSeatId) continue;
    if (!hasKeyword(source, 'flying') || !hasKeyword(source, 'menace')) continue;

    const choice = choices
      .filter((entry) => Number(entry.turn || 0) === lethalTurn - 1)
      .sort((left, right) => String(right.id || '').localeCompare(String(left.id || '')))[0];
    if (!choice) continue;

    const postAttack = trajectory.find((snapshot) => Number(snapshot.gameTurn || 0) === Number(choice.turn));
    const yourLife = Number(choice.board.you.life ?? postAttack?.you?.life);
    const opponentLifeBefore = Number(choice.board.opponent?.life);
    const opponentLifeAfter = Number(postAttack?.opponent?.life);
    if (!Number.isFinite(yourLife) || yourLife <= 0 || Number(lethal.amount || 0) < yourLife) continue;
    if (!Number.isFinite(opponentLifeBefore) || !Number.isFinite(opponentLifeAfter)) continue;
    if (opponentLifeAfter <= 0 || opponentLifeAfter >= opponentLifeBefore) continue;

    const committedAerial = (choice.attackers || []).filter((card) => hasKeyword(card, 'flying') && !hasKeyword(card, 'vigilance'));
    const committedIds = new Set(committedAerial.map((card) => Number(card.stableId || card.instanceId || 0)).filter(Boolean));
    const aerialHeldBack = (choice.board.you.creatures || [])
      .filter(canBlockFlying)
      .filter((card) => !committedIds.has(Number(card.stableId || card.instanceId || 0)));
    const aerialBlockerIds = new Set([
      ...aerialHeldBack.map((card) => Number(card.stableId || card.instanceId || 0)),
      ...committedAerial.map((card) => Number(card.stableId || card.instanceId || 0))
    ].filter(Boolean));
    if (aerialBlockerIds.size < 2 || !committedAerial.length || aerialHeldBack.length >= 2) continue;

    const boardAhead = postAttack
      && Number(postAttack.you?.power || 0) >= Number(postAttack.opponent?.power || 0) + 4
      && Number(postAttack.you?.creatures || 0) >= Number(postAttack.opponent?.creatures || 0) + 1;
    if (!boardAhead) continue;

    const menaceSource = (source.abilitySourceCards || []).find((card) => hasKeyword(card, 'menace'));
    const attackerNames = [...new Set(committedAerial.map((card) => card.name).filter(Boolean))];
    const heldName = attackerNames.length === 1 ? attackerNames[0] : `${attackerNames.slice(0, -1).join(', ')} and ${attackerNames.at(-1)}`;
    const sourceName = source.name || 'the opposing flyer';
    const sourceSetup = menaceSource?.name ? `${menaceSource.name} gave ${sourceName} menace` : `${sourceName} gained menace`;
    return {
      detected: true,
      kind: 'tactical-exposure',
      confidence: 'HIGH · ACTION AND LETHAL LINE CONFIRMED',
      label: 'TACTICAL EXPOSURE',
      title: `Turn ${choice.turn}: the nonlethal attack opened the lethal lane`,
      summary: `At ${yourLife} life, attacking with ${heldName} reduced your available flying or reach blockers from ${aerialBlockerIds.size} to ${aerialHeldBack.length} and left the opponent at ${opponentLifeAfter}. On turn ${lethalTurn}, ${sourceSetup}; it dealt ${Number(lethal.amount)} unblocked damage for lethal.`,
      action: `Holding ${heldName} would have covered the opponent’s actual menace attack. This confirms the tactical exposure, not the eventual result of every possible future draw.`,
      evidence: {
        choiceTurn: Number(choice.turn),
        lethalTurn,
        yourLife,
        opponentLifeBefore,
        opponentLifeAfter,
        aerialBlockersBefore: aerialBlockerIds.size,
        aerialBlockersAfterAttack: aerialHeldBack.length,
        lethalDamage: Number(lethal.amount),
        attackerNames,
        lethalSource: sourceName,
        menaceSource: menaceSource?.name || null
      }
    };
  }

  return swing || unavailable('No combat sequence crossed every conservative tactical threshold.');
}

function dominanceAnalysis(review) {
  const trajectory = (review.gameTrajectory || []).filter((snapshot) => snapshot?.you && snapshot?.opponent);
  if (!review.won || timeout(review) || trajectory.length < 6) {
    return {
      available: trajectory.length >= 6,
      tier: 'none',
      headline: review.won ? 'Not enough trajectory evidence for a blowout call' : 'Blowout celebration applies only to wins'
    };
  }

  const first = trajectory[0];
  const final = trajectory.at(-1);
  const eligible = trajectory.filter((snapshot) => Number(snapshot.gameTurn || 0) >= 2);
  // In a short concession, measure control from the first board or
  // life change. Require a sustained attack and preserve any earlier deficit.
  const pressure = new Set((review.damageEvents || []).filter(h => h.combatDamage && h.amount > 0 &&
    h.sourceCard?.controllerSeatId === review.result?.winnerSeatId &&
    h.affectedIds?.includes(3 - review.result?.winnerSeatId)).map(h => h.turn));
  const start = eligible.findIndex(t => t.you.creatures || t.opponent.creatures ||
    t.you.life !== first.you.life || t.opponent.life !== first.opponent.life);
  const short = review.result?.reason === 'Concede' && pressure.size >= 3 && final.gameTurn <= 12 &&
    start > 0 && eligible.length - start >= 5 && trajectory.every((t, i) => t.gameTurn === i + 1);
  const window = short ? eligible.slice(start) : eligible;
  const scores = window.map(controlScore);
  const controlled = scores.filter((score) => score >= 2).length;
  const controlRate = window.length ? controlled / window.length : 0;
  const neverBehind = eligible.every(t => controlScore(t) >= -2.5);
  const minimumLife = Math.min(...trajectory.map((snapshot) => Number(snapshot.you.life ?? first.you.life ?? 0)));
  const yourLifeLost = Math.max(0, Number(first.you.life || 0) - Number(final.you.life || 0));
  const opponentLifeLost = Math.max(0, Number(first.opponent.life || 0) - Number(final.opponent.life || 0));
  const finalLifeLead = Number(final.you.life || 0) - Number(final.opponent.life || 0);
  const finalPowerLead = Number(final.you.power || 0) - Number(final.opponent.power || 0);
  const finalBoardLead = Number(final.you.nonlands || 0) - Number(final.opponent.nonlands || 0);
  const early = trajectory.filter((snapshot) => Number(snapshot.gameTurn || 0) <= 6).at(-1) || first;
  const earlyDamage = Math.max(0, Number(first.opponent.life || 0) - Number(early.opponent.life || 0));
  const concession = /concede/i.test(String(review.result?.reason || ''));
  const signals = [
    opponentLifeLost >= 12,
    finalLifeLead >= 8,
    finalPowerLead >= 4 || finalBoardLead >= 3,
    earlyDamage >= 6,
    yourLifeLost <= 4,
    concession
  ].filter(Boolean).length;
  const blowout = neverBehind
    && controlRate >= 0.75
    && minimumLife >= 10
    && signals >= 4
    && (finalPowerLead >= 4 || finalBoardLead >= 3);
  const decisive = !blowout && neverBehind && controlRate >= 0.6 && signals >= 3;

  return {
    available: true,
    tier: blowout ? 'blowout' : (decisive ? 'decisive' : 'competitive'),
    headline: blowout ? 'Wire-to-wire blowout' : (decisive ? 'Decisive win' : 'Competitive win'),
    neverBehind,
    controlRate: Math.round(controlRate * 100),
    trackedTurns: window.length,
    minimumLife,
    yourLifeLost,
    opponentLifeLost,
    earlyDamage,
    final: {
      yourLife: Number(final.you.life || 0),
      opponentLife: Number(final.opponent.life || 0),
      yourPower: Number(final.you.power || 0),
      opponentPower: Number(final.opponent.power || 0),
      yourNonlands: Number(final.you.nonlands || 0),
      opponentNonlands: Number(final.opponent.nonlands || 0),
      lifeLead: finalLifeLead,
      powerLead: finalPowerLead,
      boardLead: finalBoardLead
    },
    concession,
    detail: blowout && short
      ? `You led on ${controlled} of ${window.length} turns from turn ${window[0].gameTurn} and ended ahead ${final.you.life}–${final.opponent.life}.`
      : blowout
      ? `You never fell behind by Pick 42’s combined life, board, power, and hand-pressure measure; controlled ${Math.round(controlRate * 100)}% of tracked turns; and finished at ${Number(final.you.life || 0)} life to ${Number(final.opponent.life || 0)} with ${Number(final.you.nonlands || 0)} nonland permanents to ${Number(final.opponent.nonlands || 0)}.`
      : 'The win did not cross every conservative wire-to-wire threshold.'
  };
}

function inferredLocalSeatId(review) {
  const winnerSeatId = Number(review?.result?.winnerSeatId || 0);
  if (!winnerSeatId || typeof review?.won !== 'boolean') return 0;
  if (review.won) return winnerSeatId;
  return winnerSeatId === 1 ? 2 : 1;
}

function largestMultiBlock(review) {
  const localSeatId = inferredLocalSeatId(review);
  if (!localSeatId) return null;
  const groups = new Map();
  for (const event of review?.damageEvents || []) {
    const source = event?.sourceCard;
    if (event?.kind !== 'damage'
      || !/Blocking/i.test(String(source?.blockState || ''))
      || Number(source?.ownerSeatId || source?.controllerSeatId || 0) !== localSeatId) continue;
    for (const affectedId of event.affectedIds || []) {
      const key = `${Number(event.turn || 0)}:${affectedId}`;
      const current = groups.get(key) || { turn: Number(event.turn || 0), targetId: affectedId, blockers: new Map() };
      const blockerId = Number(source.stableId || source.instanceId || 0) || source.name;
      current.blockers.set(blockerId, source.name || 'a creature');
      groups.set(key, current);
    }
  }
  const best = [...groups.values()]
    .map((entry) => ({ ...entry, blockerNames: [...entry.blockers.values()], count: entry.blockers.size }))
    .sort((left, right) => right.count - left.count || right.turn - left.turn)[0];
  return best?.count >= 2 ? best : null;
}

// Retrospective evidence only. A card held at blocks earns credit when that
// physical copy subsequently answered one of those exact attackers.
function defenseAnalysis(review) {
  const seat = inferredLocalSeatId(review);
  if (!seat || review.status !== 'complete') return null;
  const links = review.links || [];
  const damage = review.damageEvents || [];
  const timeline = review.gameTrajectory || [];
  const candidates = [];
  for (const window of review.defenses || []) {
    const { turn, life, attackers, blockers, retained, hand, lands, treasures } = window;
    if (!attackers?.length || !blockers?.length || !retained?.length || !hand || !lands || !treasures) continue;
    const end = timeline.find(t => t.gameTurn === turn);
    if (end?.activeSeatId !== 3 - seat || !(end.you?.life > 0)) continue;
    const hits = damage.filter(e => e.turn === turn && e.stateId > window.stateId && e.amount > 0
      && e.affectedIds?.includes(seat) && ['First-strike damage', 'Combat damage'].includes(e.step)
      && e.sourceCard?.blockState === 'BlockState_Unblocked'
      && attackers.some(a => a.instanceId === e.sourceCard.instanceId));
    const taken = hits.reduce((n, e) => n + e.amount, 0);
    if (taken < 5 || life - taken !== end.you.life || new Set(hits.map(h => h.sourceCard.instanceId)).size !== attackers.length) continue;
    // Restrict the estimate to basics and explicit, unconditional tap abilities.
    // A fetch land or an unrecognized utility land isn't free generic mana.
    const sources = lands.flatMap(land => {
      if (Object.values(COLOR_NAMES).includes(land.name) || isManaFilter(land)) return [land];
      const lines = (land.rulesText || '').split('\n').filter(line =>
        /^\{T\}: Add \{[WUBRGC]\}(?:(?:,? (?:or )?)\{[WUBRGC]\})*\.$/.test(line));
      return lines.length ? [{ ...land, rulesText: lines.join('\n') }] : [];
    });
    const answers = [];
    for (const link of links) {
      if (!['answer', 'tokenBounce', 'bounce'].includes(link.kind) || link.turn <= turn || link.turn > turn + 2
          || !attackers.some(a => a.instanceId === link.target.instanceId)) continue;
      const cast = links.find(l => l.kind === 'cast' && l.turn === link.turn && l.source.instanceId === link.source.instanceId);
      const held = cast && hand.find(c => cardKey(c) === cast.source.stableId);
      if (!held || answers.some(a => a.victim === link.target.instanceId)) continue;
      const instant = !cast.face && /\bInstant\b/.test(held.typeLine)
        && /^(?:\{(?:\d+|[WUBRG](?:\/[WUBRG])?)\})+$/.test(held.manaCost);
      const cost = instant && manaValue(held.manaCost);
      answers.push({ name: link.source.name, victim: link.target.instanceId, turn: link.turn,
        instantMana: Boolean(cost && sources.length + treasures.length >= cost && !missingPips(held, {}, sources, treasures.length).length),
        manaCost: held.manaCost, stableId: held.stableId });
    }
    if (!answers.length) continue;
    const distinct = [...new Map(answers.map(a => [a.stableId, a])).values()];
    const instants = distinct.filter(a => a.instantMana);
    const combined = { manaCost: instants.map(a => a.manaCost).join('') };
    const competing = instants.length === 2 && (manaValue(combined.manaCost) > sources.length + treasures.length
      || missingPips(combined, {}, sources, treasures.length).length > 0);
    const hitBack = damage.find(e => e.turn === turn + 1 && e.amount > 0 && e.affectedIds?.includes(3 - seat)
      && e.sourceCard?.controllerSeatId === seat && retained.some(c => c.instanceId === e.sourceCard.instanceId));
    candidates.push({
      turn, life, remaining: end.you.life, taken, attackers: attackers.length, blockers: blockers.length,
      retained: retained.map(c => c.name), answered: answers.length, answeredBy: Math.max(...answers.map(a => a.turn)), spells: distinct.map(a => a.name),
      untappedLands: sources.length, treasures: treasures.length, instantMana: instants.map(a => a.name), competing,
      hitBack: hitBack ? { name: hitBack.sourceCard.name, amount: hitBack.amount } : null
    });
  }
  return candidates.sort((a, b) => b.answered - a.answered || b.taken - a.taken)[0] || null;
}

function gameShapeAnalysis(review, dominance = dominanceAnalysis(review), defense = defenseAnalysis(review)) {
  if (timeout(review)) {
    return { available: false, tier: 'unrated', label: 'TIMEOUT',
      headline: 'Limited evidence', detail: 'Only the result counts toward the event record.' };
  }
  const shortage = review?.status === 'complete' && colorShortage(review);
  if (shortage && (shortage.lateFix || (shortage.count >= 3 && shortage.turns >= 3))) {
    return { available: true, tier: 'color-shortage', label: 'COLOR SHORTAGE',
      headline: 'Short on ' + shortage.name + ' mana', detail: shortage.detail };
  }
  const trajectory = (review?.gameTrajectory || []).filter((snapshot) => snapshot?.you && snapshot?.opponent);
  if (review?.status === 'recording' || trajectory.length < 10) {
    return {
      available: false,
      tier: 'unrated',
      label: 'UNRATED',
      headline: review?.status === 'recording' ? 'Game in progress' : 'Not enough trajectory evidence',
      detail: 'Pick 42 needs a longer board-state timeline before labeling the shape of a game.'
    };
  }

  const eligible = trajectory.filter((snapshot) => Number(snapshot.gameTurn || 0) >= 2);
  const start = Math.floor(eligible.length * 0.45);
  const end = Math.max(start + 1, eligible.length - 2);
  const pressureWindow = eligible.slice(start, end);
  const scores = pressureWindow.map(controlScore);
  const contested = scores.filter((score) => Math.abs(score) <= 4).length;
  const contestedRate = scores.length ? contested / scores.length : 0;
  const meaningfulSides = scores
    .map((score) => score >= 1.5 ? 1 : (score <= -1.5 ? -1 : 0))
    .filter(Boolean);
  const leadChanges = meaningfulSides.reduce((changes, side, index) => (
    index && side !== meaningfulSides[index - 1] ? changes + 1 : changes
  ), 0);
  const minimumScore = scores.length ? Math.min(...scores) : 0;
  const maximumScore = scores.length ? Math.max(...scores) : 0;
  const bothUnderPressure = pressureWindow.some((snapshot) => (
    Number(snapshot.you.life || 0) <= 8 && Number(snapshot.opponent.life || 0) <= 8
  ));
  const close = dominance?.tier !== 'blowout'
    && pressureWindow.length >= 4
    && ((contestedRate >= 0.5 && leadChanges >= 2 && minimumScore <= -2.5 && maximumScore >= 2.5)
      || (contestedRate >= 0.4 && bothUnderPressure && leadChanges >= 1));
  const multiBlock = largestMultiBlock(review);
  const recovery = lateRecovery(review, inferredLocalSeatId(review));
  if (recovery) return {
    available: true, tier: 'recovery', label: 'LATE RECOVERY', headline: 'Late recovery at low life',
    detail: recovery.text, leadChanges, contestedRate: Math.round(contestedRate * 100)
  };

  // Distinguish a low life total from a reversal. Require sustained earlier
  // control, a demonstrated answer sequence and a retained threat. A win,
  // a hand full of spells or a single unblocked hit alone is insufficient.
  const before = defense ? trajectory.filter(t => t.gameTurn >= 2 && t.gameTurn < defense.turn) : [];
  if (review.won && defense?.remaining <= 8 && defense.hitBack && defense.spells.length >= 2
      && defense.answered === defense.attackers && defense.retained.length === defense.blockers
      && defense.instantMana.length && before.length >= 4 && before.filter(t => controlScore(t) >= 2).length >= before.length * 0.6
      && dominance.final?.powerLead > 0
      && trajectory.at(-1).opponent.creatures === 0
      && review.turns - defense.turn <= 4 && trajectory.every(t => t.gameTurn <= defense.turn || t.you.life >= defense.remaining)) {
    return {
      available: true, tier: 'controlled', label: 'CONTROLLED', headline: 'Controlled win under life pressure',
      detail: 'You went from ' + defense.life + ' to ' + defense.remaining + ' life on turn ' + defense.turn +
        '. Cards already in hand answered all ' + defense.answered + ' attackers over the next two turns. ' +
        defense.hitBack.name + ' dealt ' + defense.hitBack.amount + ' on your next turn.'
    };
  }

  if (close) {
    const combatDetail = multiBlock?.count >= 3
      ? ` A ${multiBlock.count}-creature block was recorded on turn ${multiBlock.turn} during that contested stretch.`
      : '';
    return {
      available: true,
      tier: 'close',
      label: 'CLOSE',
      headline: 'Close game before the final swing',
      detail: `Pick 42’s combined life, board, power, and hand-pressure edge changed sides ${leadChanges} times in the middle-to-late game, with ${Math.round(contestedRate * 100)}% of that window staying near even.${combatDetail}`,
      leadChanges,
      contestedRate: Math.round(contestedRate * 100),
      multiBlock: multiBlock ? { turn: multiBlock.turn, count: multiBlock.count, blockerNames: multiBlock.blockerNames } : null
    };
  }

  // Require sustained board pressure, not a single combat trick, a
  // missing turn, an early exit, or a close race that ended in a swing.
  const tail = trajectory.slice(-5);
  const last = tail.at(-1);
  const complete = tail.every((t, i) => t.gameTurn === last.gameTurn - 4 + i &&
    [t.you, t.opponent].every(p => [p.life, p.creatures, p.power].every(Number.isFinite)));
  const behind = tail.filter(t => t.opponent.power - t.you.power >= 5 && t.opponent.creatures > t.you.creatures);
  const powerGap = last.opponent.power - last.you.power;
  const underPressure = powerGap >= 8 || (powerGap >= 5 && last.you.life <= 3 && last.you.power === 0);
  if (review.won === false && !isEarlyConcession(review) && complete && behind.length >= 4
      && underPressure && last.opponent.creatures - last.you.creatures >= 2
      && last.opponent.life >= 10 && !tail.some(t => t.you.life > t.opponent.life + 4)
      && maximumScore < 2.5) {
    return {
      available: true, tier: 'one-sided', label: 'ONE-SIDED', headline: 'Sustained board pressure',
      detail: 'Your opponent led by at least 5 creature power on ' + (behind.length === 5
        ? 'each of the last 5 turns.' : '4 of the last 5 turns.') +
        ' The final board had ' + last.opponent.power + ' power to your ' + last.you.power + '.',
      leadChanges, contestedRate: Math.round(contestedRate * 100)
    };
  }

  const tier = dominance?.tier === 'blowout'
    ? 'blowout'
    : (dominance?.tier === 'decisive' ? 'decisive' : 'competitive');
  return {
    available: true,
    tier,
    label: tier === 'blowout' ? 'BLOWOUT' : (tier === 'decisive' ? 'DECISIVE' : 'COMPETITIVE'),
    headline: tier === 'blowout' ? 'The victory was never in doubt' : (tier === 'decisive' ? 'A controlled win' : 'No conservative close-game flag'),
    detail: tier === 'blowout'
      ? dominance.detail
      : `The middle-to-late pressure window changed sides ${leadChanges} time${leadChanges === 1 ? '' : 's'}, with ${Math.round(contestedRate * 100)}% of snapshots near even; that did not cross every close-game threshold.`,
    leadChanges,
    contestedRate: Math.round(contestedRate * 100),
    multiBlock: multiBlock ? { turn: multiBlock.turn, count: multiBlock.count, blockerNames: multiBlock.blockerNames } : null
  };
}

function celebrateBlowout(review, dominance, baseVerdict, series) {
  if (dominance?.tier !== 'blowout') return baseVerdict;
  if (review.result?.reason === 'Concede' && review.turns <= 12) {
    return { scope: 'game', tone: 'positive', label: 'BLOWOUT', title: 'Sustained pressure',
      summary: dominance.detail, action: series?.record ? 'This build is ' + series.record + '.' : '' };
  }
  const seriesScope = Boolean(series?.verdict);
  const context = seriesScope ? `${series.record}, and this one was never close.` : 'That one was never close.';
  const analyticalAction = baseVerdict?.tone === 'change' || baseVerdict?.tone === 'caution'
    ? `Take the victory lap. ${baseVerdict.action}`
    : `Take the victory lap. Keep running this exact build.`;
  const setup = review.onPlay === false
    ? `You did it on the draw${Number(review.mulligans || 0) ? ` after ${review.mulligans} mulligan${review.mulligans === 1 ? '' : 's'}` : ''}. `
    : (Number(review.mulligans || 0) ? `You did it after ${review.mulligans} mulligan${review.mulligans === 1 ? '' : 's'}. ` : '');
  return {
    scope: seriesScope ? 'series' : 'game',
    tone: 'celebration',
    label: 'ABSOLUTE DESTRUCTION',
    title: context,
    summary: `${setup}${dominance.detail} ${review.result?.reason === 'Concede' ? 'The opponent conceded before the final blow.' : 'The game ended with that control intact.'}`,
    action: analyticalAction
  };
}

// Never infer intent from a client timeout or an early concession.
function timeout(review) {
  return review?.result?.reason === 'Timeout';
}

function limitedResult(review) {
  return timeout(review) || isEarlyConcession(review) ||
    (review?.won === true && review.result?.reason === 'Concede' && review.yourTurnsObserved <= 4);
}

function isEarlyConcession(review) {
  if (review?.won !== false) return false;
  if (!/concede/i.test(String(review.result?.reason || ''))) return false;
  return Number(review.yourTurnsObserved ?? Number.POSITIVE_INFINITY) <= 4;
}

function verdictAnalysis(review, { variance, drawQuality, contributions, gameShape }) {
  if (review.status === 'recording' || review.won === null || review.won === undefined) {
    return {
      tone: 'neutral',
      label: 'IN PROGRESS',
      title: 'Verdict pending',
      summary: 'Pick 42 will weigh the result, mana variance, IIH draw quality, and observable card contribution when the game ends.',
      action: 'Keep playing.'
    };
  }

  if (timeout(review)) {
    return { tone: 'neutral', label: 'TIMEOUT', title: review.won ? 'Win by timeout' : 'Loss by timeout',
      summary: 'Arena recorded a timeout. The result counts toward the event record.',
      action: 'This game is excluded from deck and card assessments.' };
  }
  if (limitedResult(review) && review.won) {
    return { tone: 'neutral', label: 'LIMITED EVIDENCE', title: 'Your opponent conceded early.',
      summary: 'The win counts toward the event record.', action: 'This game is excluded from deck trends.' };
  }
  if (isEarlyConcession(review)) {
    return {
      tone: 'retry',
      label: 'LIMITED EVIDENCE',
      title: 'Early concession.',
      summary: 'You conceded within your first few turns, so this game says almost nothing about the deck. The loss still counts toward the event record.',
      action: 'Run it back when you can play a full game.'
    };
  }

  const won = review.won === true;
  const yourVariance = variance?.you || { level: 'LOW', kind: 'stable' };
  const opponentVariance = variance?.opponent || { level: 'LOW', kind: 'stable' };
  const tier = drawQuality?.tier || 'unrated';
  const topEvidence = drawQuality?.topCount
    ? `${drawQuality.topDrawnCount} of ${drawQuality.topCount} top-IIH cards${Number.isFinite(drawQuality.expectedTopDrawn) ? `, about ${drawQuality.expectedTopDrawn.toFixed(1)} expected` : ''}`
    : 'insufficient IIH coverage';
  const drawPhrase = ({
    'near-ceiling': `a near-ceiling draw (${topEvidence})`,
    exceptional: `an exceptional draw (${topEvidence})`,
    strong: `a strong draw (${topEvidence})`,
    average: `an average draw (${topEvidence})`,
    rough: `a rough draw (${topEvidence})`,
    unrated: 'a draw that could not be fully rated'
  })[tier] || 'a draw that could not be fully rated';
  const lvp = contributions?.lvp?.[0] || null;
  const suggestion = review.suggestion;
  const changeAction = suggestion && suggestion.kind !== 'hold'
    ? `${suggestion.title}. Treat it as a one-game test, not a permanent cut.`
    : (lvp ? `Review ${lvp.name}, but collect another game before making a permanent cut.` : 'Run it back before changing the list.');

  const turningPoint = turningPointAnalysis(review);
  if (won && turningPoint.detected && (turningPoint.comeback || turningPoint.narrow)) {
    return {
      tone: 'celebration', label: turningPoint.label,
      title: 'Win at ' + turningPoint.life + ' life',
      summary: 'Turn ' + turningPoint.turn + ' · Your opponent started the turn at ' + turningPoint.start + ' life. ' + turningPoint.summary,
      action: lvp ? 'One game offers limited evidence for a change.' : 'No clear reason to change the build from this game.'
    };
  }
  if (turningPoint.kind === 'sweep') {
    const { label, title, summary, action } = turningPoint;
    return { tone: 'positive', label, title, summary, action };
  }
  if (['attack-risk', 'next-attack', 'opponent-swing'].includes(turningPoint.kind)) {
    const { label, title, summary, action } = turningPoint;
    return { tone: 'caution', label, title, summary, action };
  }
  if (!won && turningPoint.detected) {
    return {
      tone: 'retry',
      label: 'RUN IT BACK',
      title: 'Loss with a confirmed tactical turning point.',
      summary: `${turningPoint.title}. The recorded action and immediately following lethal line are a stronger explanation for this result than a deck-level conclusion.`,
      action: 'Keep the current build. Treat this game as tactical evidence, not a reason to cut a card.'
    };
  }

  if (!won && yourVariance.colorShortage) {
    return { tone: 'caution', label: 'COLOR SHORTAGE', title: variance.headline, summary: variance.summary,
      action: yourVariance.colorShortage.spell ? '' : 'The missing color limits what this game says about those cards.' };
  }
  if (!won && gameShape?.tier === 'one-sided') {
    return {
      tone: 'neutral', label: 'BOARD PRESSURE', title: gameShape.headline, summary: gameShape.detail,
      action: 'This game alone provides limited evidence for a deck change.'
    };
  }

  if (!won && yourVariance.lateDraws?.length) {
    return {
      tone: 'neutral', label: 'LATE FLOOD', title: 'Loss after a run of land draws.',
      summary: variance.summary, action: 'This sequence alone gives little reason to change the land count.'
    };
  }

  if (!won && yourVariance.stall && yourVariance.kind === 'starved') {
    return { tone: 'caution', label: 'MANA SHORTAGE', title: 'Stalled on three lands',
      summary: variance.summary, action: 'One shortage alone gives little evidence for changing the mana base.' };
  }
  if (!won && ['HIGH', 'MODERATE'].includes(yourVariance.level) && ['flooded', 'starved'].includes(yourVariance.kind)) {
    return {
      tone: 'retry',
      label: 'RUN IT BACK',
      title: `Loss, but your mana was ${yourVariance.kind}.`,
      summary: `You lost with ${drawPhrase}, but your mana crossed Pick 42’s ${yourVariance.level.toLowerCase()} ${yourVariance.kind === 'flooded' ? 'flood' : 'starvation'} threshold. That is the clearest factual distortion in this game.`,
      action: 'Keep the current build and run it back.'
    };
  }

  if (won && opponentVariance.level === 'HIGH' && ['flooded', 'starved'].includes(opponentVariance.kind)) {
    return {
      tone: 'caution',
      label: 'TEMPER EXPECTATIONS',
      title: `Win, but the opponent was ${opponentVariance.kind}.`,
      summary: `You won with ${drawPhrase}. The opponent also crossed Pick 42’s high ${opponentVariance.kind === 'flooded' ? 'flood' : 'mana-starvation'} threshold, so this result likely says less about the build than a normal game would.`,
      action: 'Bank the win, then run it back before changing or celebrating the list.'
    };
  }

  if (won && ['near-ceiling', 'exceptional'].includes(tier)) {
    return {
      tone: 'caution',
      label: 'TEMPER EXPECTATIONS',
      title: `Win with ${tier === 'near-ceiling' ? 'a near-ceiling' : 'an exceptional'} draw.`,
      summary: `You won and saw ${topEvidence}. That is an unusually favorable draw for this deck, so do not assume the same card quality will show up next game.`,
      action: 'Proceed, but run it back before drawing conclusions about the build.'
    };
  }

  if (won && ['HIGH', 'MODERATE'].includes(yourVariance.level) && ['flooded', 'starved'].includes(yourVariance.kind)) {
    return {
      tone: 'positive',
      label: 'RESILIENT WIN',
      title: `Win despite being ${yourVariance.kind}.`,
      summary: `You won with ${drawPhrase} even though your mana crossed Pick 42’s ${yourVariance.level.toLowerCase()} variance threshold.`,
      action: 'Keep the current build and run it back.'
    };
  }

  if (won) {
    return {
      tone: 'positive',
      label: 'RUN IT BACK',
      title: `Win with ${drawPhrase}.`,
      summary: 'No major mana-variance signal undermined the result, and this game did not produce a strong reason to change the deck.',
      action: 'Nice. Keep the current build and run it back.'
    };
  }

  if (['near-ceiling', 'exceptional', 'strong'].includes(tier) && lvp) {
    return {
      tone: 'change',
      label: 'TEST A CHANGE',
      title: `Loss despite ${drawPhrase}.`,
      summary: `${lvp.name} was the clearest supported underperformance signal: ${lvp.detail}`,
      action: changeAction
    };
  }

  if (lvp) {
    return {
      tone: 'change',
      label: 'TEST A CHANGE',
      title: 'Loss with no major variance excuse.',
      summary: `The draw was ${tier === 'unrated' ? 'not fully rated' : tier}, and ${lvp.name} was the clearest supported underperformance signal: ${lvp.detail}`,
      action: changeAction
    };
  }

  return {
    tone: 'retry',
    label: 'RUN IT BACK',
    title: `Loss with ${drawPhrase}.`,
    summary: 'No single card or mana pattern produced enough negative evidence to justify a change after one game.',
    action: 'Keep the current build and run it back once more.'
  };
}

function reviewVersionKey(review) {
  if (!review?.draftId || Number(review.deck?.total || 0) < 35) return null;
  const fingerprint = review.deck?.fingerprint || deckFingerprint(review.deck);
  return `${review.draftId}:${fingerprint}`;
}

function seriesVerdictAnalysis(series) {
  const { games, wins, losses, record } = series;
  const repeatedLvp = series.repeatedLvp;

  if (losses >= 2 && series.varianceLosses >= Math.ceil(losses * 0.67)) {
    return {
      scope: 'series',
      tone: 'retry',
      label: 'RUN IT BACK',
      title: `${record}: the losses were variance-heavy.`,
      summary: `Your mana crossed a flood or starvation threshold in ${series.varianceLosses} of ${losses} losses. Across this deck version, mana variance remains a stronger explanation than any individual card.`,
      action: 'Keep the current build for another game before making a cut.'
    };
  }

  if (repeatedLvp?.count >= 2) {
    return {
      scope: 'series',
      tone: 'change',
      label: 'TEST A CHANGE',
      title: `${repeatedLvp.name} underperformed repeatedly.`,
      summary: `${repeatedLvp.name} was an evidence-backed LVP in ${repeatedLvp.count} of ${games} games without a major mana-variance excuse. That repeat is more actionable than a one-game miss.`,
      action: series.changeSuggestion
        ? `${series.changeSuggestion.title}. This is now a multi-game test, but still reversible.`
        : `Try one game with ${repeatedLvp.name} out of the deck and compare the result.`
    };
  }

  if (wins / games >= 0.67) {
    const favorableWins = series.exceptionalWins + series.opponentVarianceWins;
    if (favorableWins >= Math.max(1, Math.ceil(wins * 0.67))) {
      return {
        scope: 'series',
        tone: 'caution',
        label: 'TEMPER EXPECTATIONS',
        title: `${record}, with unusually favorable conditions.`,
        summary: `${favorableWins} of ${wins} wins included either an exceptional top-IIH draw or high opponent mana variance. The record is good, but the conditions have been friendlier than normal.`,
        action: 'Keep playing this version, but expect the record to normalize.'
      };
    }
    return {
      scope: 'series',
      tone: 'positive',
      label: 'KEEP RUNNING IT',
      title: `${record} with no repeated warning sign.`,
      summary: `This exact deck version has won ${wins} of ${games} games, and no card has produced repeatable negative evidence.`,
      action: 'Stay with the current build.'
    };
  }

  if (losses / games >= 0.67) {
    if (series.strongDrawLosses >= Math.max(1, Math.ceil(losses * 0.67))) {
      return {
        scope: 'series',
        tone: 'caution',
        label: 'DECK UNDER REVIEW',
        title: `${record} despite generally strong draws.`,
        summary: `${series.strongDrawLosses} of ${losses} losses came with strong-or-better IIH draws, but no single card has underperformed repeatedly enough to prescribe a clean swap.`,
        action: 'Play one more game before changing the list; another clean loss would be meaningful.'
      };
    }
    return {
      scope: 'series',
      tone: 'retry',
      label: 'COLLECT ONE MORE',
      title: `${record}, but no clean cause yet.`,
      summary: 'The losses are accumulating, but they do not share a strong mana, draw-quality, or card-specific signal yet.',
      action: 'Run it back once more instead of making a blind cut.'
    };
  }

  return {
    scope: 'series',
    tone: 'neutral',
    label: 'STAY THE COURSE',
    title: `${record} with mixed evidence.`,
    summary: `Across ${games} games, neither the results nor the repeated card signals justify changing this exact deck version yet.`,
    action: 'Keep the current build and collect another game.'
  };
}

function reviewSeriesAnalysis(review, relatedReviews, seventeenLands) {
  const versionKey = reviewVersionKey(review);
  if (!versionKey) return null;
  const unique = new Map();
  for (const candidate of [review, ...(relatedReviews || [])]) {
    if (candidate?.id && reviewVersionKey(candidate) === versionKey) unique.set(candidate.id, candidate);
  }
  const completed = [...unique.values()]
    .filter((candidate) => candidate.status === 'complete' && typeof candidate.won === 'boolean')
    .sort((left, right) => String(left.completedAt || '').localeCompare(String(right.completedAt || '')));
  if (!completed.length) {
    return {
      games: 0,
      wins: 0,
      losses: 0,
      record: '0–0',
      versionKey,
      sameDeckVersion: true,
      verdict: null
    };
  }

  // Early concessions keep their place in the record but contribute no card-level
  // evidence: an abandoned game must not feed repeated-signal conclusions.
  const eligible = completed.filter(candidate => !limitedResult(candidate));
  const entries = eligible.map(candidate => {
    const variance = varianceAnalysis(candidate);
    return {
      review: candidate, variance,
      drawQuality: drawQualityAnalysis(candidate, seventeenLands),
      contributions: contributionAnalysis(candidate, variance),
      turningPoint: turningPointAnalysis(candidate)
    };
  });
  const wins = completed.filter((candidate) => candidate.won).length;
  const losses = completed.length - wins;
  const lvpCounts = new Map();
  for (const entry of entries) {
    if (entry.variance.you.level !== 'LOW' || (!entry.review.won && entry.turningPoint.detected)) continue;
    for (const card of entry.contributions.lvp) {
      const key = normalizeCardName(card.name);
      const current = lvpCounts.get(key) || { name: card.name, count: 0 };
      current.count += 1;
      lvpCounts.set(key, current);
    }
  }
  const repeatedLvp = [...lvpCounts.values()].sort((left, right) => right.count - left.count || left.name.localeCompare(right.name))[0] || null;
  const relevantSuggestion = repeatedLvp
    ? eligible.slice().reverse().find((candidate) => candidate.suggestion?.kind !== 'hold' && normalizeCardName(candidate.suggestion?.title).includes(normalizeCardName(repeatedLvp.name)))?.suggestion
    : null;
  const summary = {
    games: completed.length,
    wins,
    losses,
    record: `${wins}–${losses}`,
    versionKey,
    sameDeckVersion: true,
    yourManaVarianceGames: entries.filter((entry) => entry.variance.you.level !== 'LOW').length,
    opponentManaVarianceGames: entries.filter((entry) => entry.variance.opponent.level !== 'LOW').length,
    varianceLosses: entries.filter((entry) => !entry.review.won && entry.variance.you.level !== 'LOW').length,
    exceptionalWins: entries.filter((entry) => entry.review.won && ['near-ceiling', 'exceptional'].includes(entry.drawQuality.tier)).length,
    opponentVarianceWins: entries.filter((entry) => entry.review.won && entry.variance.opponent.level === 'HIGH').length,
    tacticalLosses: entries.filter((entry) => !entry.review.won && entry.turningPoint.detected &&
      entry.turningPoint.kind !== 'opponent-swing').length,
    strongDrawLosses: entries.filter((entry) => !entry.review.won && !entry.turningPoint.detected &&
      !entry.variance.you.colorShortage && ['near-ceiling', 'exceptional', 'strong'].includes(entry.drawQuality.tier)).length,
    drawTiers: entries.reduce((counts, entry) => ({ ...counts, [entry.drawQuality.tier]: (counts[entry.drawQuality.tier] || 0) + 1 }), {}),
    repeatedLvp: repeatedLvp?.count >= 2 ? repeatedLvp : null,
    evidenceGames: eligible.length,
    timeouts: completed.filter(timeout).length,
    abandonedLosses: completed.filter((candidate) => isEarlyConcession(candidate)).length,
    changeSuggestion: relevantSuggestion || null
  };
  return {
    ...summary,
    verdict: eligible.length >= 2 ? seriesVerdictAnalysis({ ...summary, games: eligible.length,
      wins: eligible.filter(g => g.won).length, losses: eligible.filter(g => !g.won).length }) : null
  };
}

const BASIC_LAND_NAMES = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']);

// Factual diff between the deck Arena registered and the Pick 42 build that was
// recommended when the review was armed. Reported for context only: a result never
// turns a deviation into evidence by itself.
function buildDeviationAnalysis(deck) {
  const modeled = deck?.modeledBuild;
  if (!modeled?.cards || !Array.isArray(deck?.cards)) return null;
  if (deck.source !== 'Arena course deck') {
    return { comparable: false, differs: false, modeledName: modeled.name, added: [], cut: [], basics: [] };
  }
  const played = {};
  for (const card of [...(deck.cards || []), ...(deck.lands || [])]) {
    played[card.name] = (played[card.name] || 0) + Number(card.quantity || 1);
  }
  const names = new Set([...Object.keys(played), ...Object.keys(modeled.cards)]);
  const added = [];
  const cut = [];
  const basics = [];
  for (const name of names) {
    const delta = (played[name] || 0) - (Number(modeled.cards[name]) || 0);
    if (!delta) continue;
    if (BASIC_LAND_NAMES.has(name)) {
      basics.push({ name, delta });
    } else if (delta > 0) {
      added.push({ name, quantity: delta });
    } else {
      cut.push({ name, quantity: -delta });
    }
  }
  const differs = added.length > 0 || cut.length > 0 || basics.length > 0;
  return { comparable: true, differs, ...(modeled.recovered && { recovered: true }), modeledName: modeled.name, modeledScore: modeled.score ?? null, added, cut, basics };
}

function deviationPhrase(deviation) {
  const parts = [];
  if (deviation.added.length) parts.push(`+${deviation.added.map((entry) => `${entry.quantity > 1 ? `${entry.quantity}× ` : ''}${entry.name}`).join(', +')}`);
  if (deviation.cut.length) parts.push(`−${deviation.cut.map((entry) => `${entry.quantity > 1 ? `${entry.quantity}× ` : ''}${entry.name}`).join(', −')}`);
  if (deviation.basics.length) parts.push(deviation.basics.map((entry) => `${entry.delta > 0 ? '+' : ''}${entry.delta} ${entry.name}`).join(', '));
  return parts.join(' · ');
}

function applyDeviationToVerdict(verdict, review, deviation, contributions) {
  if (!deviation?.comparable || !deviation.differs || !verdict) return verdict;
  const next = { ...verdict, deviation: { ...deviation, phrase: deviationPhrase(deviation) } };
  if (review.won !== false || limitedResult(review) || ['COLOR SHORTAGE', 'ATTACK RISK', 'LETHAL ON BOARD'].includes(verdict.label)) return next;
  const addedNames = new Set(deviation.added.map((entry) => entry.name));
  const lvp = contributions?.lvp?.find(c => addedNames.has(c.name)) || null;
  const restore = deviation.cut[0]?.name || null;
  if (lvp) {
    // The clearest negative evidence points at a card the player added over the model.
    next.action = `One option is to test ${lvp.name} out${restore ? ` and ${restore} back in` : ''} for one game, closer to the modeled ${deviation.modeledName} build.`;
    next.summary = `${next.summary} ${lvp.name} was also one of your changes to the modeled build.`;
  }
  return next;
}

// Losses that end an Arena limited event, by normalized format.
const EVENT_LOSS_CAPS = { premier: 3, quick: 3, 'pick-two': 2, traditional: null, sealed: 3, 'traditional-sealed': 2 };

// Groups completed reviews into their drafts, numbers games per draft, and derives
// the event record with format-aware trophy and elimination states. Records count
// recorded games only, so a game played while Pick 42 was closed is not invented.
// Games played away from this machine (Arena on a phone) never reach the log.
// A manually entered record keeps the event math honest — it counts toward the
// win/loss caps but carries no game evidence. Entries clamp to the format's
// own caps so an impossible record cannot be stored.
function clampManualRecord(formatText, record = {}) {
  const format = formatText ? normalizeFormat(formatText) : null;
  const winsTarget = format ? trophyThreshold(format) : null;
  const lossCap = format ? EVENT_LOSS_CAPS[format] ?? null : null;
  const toCount = (value, cap) => {
    const count = Math.max(0, Math.floor(Number(value) || 0));
    return cap === null || cap === undefined ? count : Math.min(count, cap);
  };
  return { wins: toCount(record.wins, winsTarget), losses: toCount(record.losses, lossCap) };
}

function reviewEventGroups(reviews, { currentDraftId = null, currentFormat = null, manualRecords = {} } = {}) {
  const groups = new Map();
  for (const review of reviews || []) {
    const key = String(review?.draftId || 'unknown-draft');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(review);
  }
  // A draft whose games were all played elsewhere still needs an event entry,
  // and the current draft always gets one so its record can be adjusted
  // before the first logged game.
  for (const [draftId, manual] of Object.entries(manualRecords || {})) {
    if (groups.has(draftId)) continue;
    if ((Number(manual?.wins) || 0) + (Number(manual?.losses) || 0) > 0) groups.set(draftId, []);
  }
  if (currentDraftId && !groups.has(String(currentDraftId))) groups.set(String(currentDraftId), []);

  const result = [];
  for (const [draftId, games] of groups.entries()) {
    const ordered = [...games].sort((left, right) => String(left.completedAt || '').localeCompare(String(right.completedAt || '')));
    const isCurrent = Boolean(currentDraftId) && draftId === String(currentDraftId);
    const manualEntry = manualRecords?.[draftId] || null;
    const formatText = ordered.find((game) => game.format)?.format || (isCurrent ? currentFormat : null) || manualEntry?.format || null;
    const format = formatText ? normalizeFormat(formatText) : null;
    const winsTarget = format ? trophyThreshold(format) : null;
    const lossCap = format ? EVENT_LOSS_CAPS[format] ?? null : null;
    const manual = clampManualRecord(formatText, manualEntry || {});

    let wins;
    let losses;
    if (format === 'traditional' || format === 'traditional-sealed') {
      const matches = new Map();
      for (const game of ordered) {
        const matchKey = String(game.matchId || game.id);
        if (!matches.has(matchKey)) matches.set(matchKey, { wins: 0, losses: 0 });
        if (game.won === true) matches.get(matchKey).wins += 1;
        else if (game.won === false) matches.get(matchKey).losses += 1;
      }
      if (format === 'traditional-sealed') {
        wins = [...matches.values()].filter((match) => match.wins >= 2).length;
        losses = [...matches.values()].filter((match) => match.losses >= 2).length;
      } else {
        wins = [...matches.values()].filter((match) => match.wins > match.losses).length;
        losses = matches.size - wins;
      }
    } else {
      wins = ordered.filter((game) => game.won === true).length;
      losses = ordered.filter((game) => game.won === false).length;
    }

    wins += manual.wins;
    losses += manual.losses;

    const trophy = winsTarget !== null && wins >= winsTarget;
    const eliminated = !trophy && lossCap !== null && losses >= lossCap;
    result.push({
      draftId,
      name: [...ordered].reverse().find((game) => game.deck?.name)?.deck?.name || manualEntry?.deckName || 'Limited deck',
      format,
      formatLabel: formatText || null,
      setCode: ordered.find((game) => game.setCode)?.setCode || manualEntry?.setCode || null,
      wins,
      losses,
      record: `${wins}-${losses}`,
      manualWins: manual.wins,
      manualLosses: manual.losses,
      manualRecord: manual.wins + manual.losses > 0 ? `${manual.wins}-${manual.losses}` : null,
      trophy,
      eliminated,
      status: trophy ? 'trophy' : (eliminated ? 'eliminated' : (isCurrent ? 'live' : 'ended')),
      isCurrent,
      latestAt: ordered.length ? String(ordered[ordered.length - 1].completedAt || '') : String(manualEntry?.updatedAt || ''),
      games: ordered.map((game, index) => ({ ...game, draftGameNumber: index + 1, earlyConcession: !timeout(game) && limitedResult(game) }))
    });
  }

  return result.sort((left, right) => right.latestAt.localeCompare(left.latestAt));
}

function eventGameNote(game) {
  const { variance, gameShape, turningPoint } = game.postGame;
  const mana = variance?.you;
  if (timeout(game)) return 'Timeout · result only';
  if (game.earlyConcession) return 'Early concession · limited evidence';
  const finish = game.postGame.highlights?.find(h => h.tappedCreatures);
  if (finish) {
    const shortage = mana?.colorShortage;
    const lead = shortage?.spell ? 'You lacked ' + shortage.name + ' for ' + shortage.spell + '. ' : '';
    return lead + 'Your opponent tapped ' + finish.tappedCreatures + ' of your creatures and dealt ' +
      finish.incomingDamage + ' combat damage while you were at ' + finish.lifeBefore + ' life.';
  }
  if (turningPoint?.kind === 'attack-risk') return turningPoint.title + ' ' + turningPoint.summary;
  if (turningPoint?.detected) return turningPoint.title;
  if (mana?.colorShortage) {
    const basics = (game.drawnCards || []).filter(c => BASIC_LAND_NAMES.has(c.name));
    const count = basics.reduce((sum, c) => sum + c.quantity, 0);
    if (basics.length === 1 && count > 0 && count === mana.observedLands && game.playerMana?.you?.sample?.complete) {
      return `${count} × ${basics[0].name} in ${game.playerMana.you.sample.cards} cards · short on ${mana.colorShortage.name} mana`;
    }
    return mana.colorShortage.detail;
  }
  const borrowed = game.postGame.highlights?.find(h => h.borrowed);
  if (borrowed) return borrowed.text;
  const sacrifice = game.postGame.highlights?.find(h => h.sacrifice);
  if (sacrifice && mana?.kind === 'starved') return 'Mana shortage · ' + sacrifice.text;
  const concession = game.postGame.highlights?.find(h => h.concession);
  if (concession && !game.postGame.highlights.some(h => h.beforeConcession)) return concession.text;
  if (game.postGame.gameVerdict?.combatLesson) return game.postGame.gameVerdict.title;
  if (gameShape?.tier === 'recovery') return gameShape.detail;
  if (mana?.stall && mana.kind === 'starved') return mana.stall.detail;
  const attack = game.postGame.highlights?.find(h => h.beforeConcession);
  if (attack) return attack.text;
  if (gameShape?.tier === 'one-sided') {
    const final = game.gameTrajectory?.at(-1);
    return final ? `Sustained pressure. Creature power ended at ${final.opponent.power} to your ${final.you.power}.` : gameShape.headline;
  }
  if (mana?.lateDraws?.length) return `Late flood. Your last ${mana.lateDraws.length} draws were lands.`;
  if (mana?.level && mana.level !== 'LOW') {
    const issue = mana.kind === 'starved' ? 'Mana shortage' : 'Flood';
    if (Number.isFinite(mana.expectedLands)) return `${issue} · ${mana.observedLands} lands observed, ${mana.expectedLands} expected.`;
    return `${issue} · ${mana.finalLands} lands after ${mana.turns} turns.`;
  }
  const threat = game.postGame.contributions?.opponent?.[0];
  if (game.won === false && threat?.total > 0) return threat.name + ' dealt ' + threat.total + ' damage to you.';
  const leader = (game.cardsPlayed || []).filter(c => c.playerDamage > 0).sort((a, b) => b.playerDamage - a.playerDamage)[0];
  if (leader) return `${leader.name} dealt ${leader.playerDamage} damage to your opponent.`;
  if (gameShape?.available) return gameShape.label;
  return 'Limited game evidence';
}

// Count each card at most once per recorded game, across all deck versions.
function repeatedCard(games, pick) {
  const counts = new Map();
  for (const game of games) {
    const seen = new Set();
    for (const card of pick(game) || []) {
      const key = normalizeCardName(card.name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const row = counts.get(key) || { name: card.name, count: 0 };
      row.count++;
      counts.set(key, row);
    }
  }
  return [...counts.values()].filter(c => c.count >= 2).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))[0];
}

function eventTakeaway(games) {
  const shortage = games.find(g => g.postGame.variance?.you?.colorShortage?.lateFix) ||
    games.find(g => g.postGame.variance?.you?.colorShortage);
  if (shortage) {
    const mana = shortage.postGame.variance.you;
    const treasure = shortage.postGame.highlights?.find(h => h.treasure);
    return `Game ${shortage.draftGameNumber} · ${mana.colorShortage.detail}` + (treasure ? ' ' + treasure.text : '');
  }
  const color = games.flatMap(game => (game.stranded || [])
    .filter(c => c.kind === 'color' && c.turns >= 2)
    .map(c => ({ ...c, game: game.draftGameNumber, sources: game.deck?.mana?.sources }))).sort((a, b) => b.turns - a.turns)[0];
  if (color) {
    const { hybridGroups, fixedColors } = manaProfile(color.manaCost);
    const doubleHybrid = !fixedColors.length && hybridGroups.length === 2 && hybridGroups[0].length === 2
      && hybridGroups[0].join() === hybridGroups[1].join();
    if (doubleHybrid && hybridGroups[0].every(c => Number.isFinite(color.sources?.[c]))) {
      const available = hybridGroups[0].filter(c => color.sources[c] > 0);
      if (available.length === 1) {
        const names = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
        const key = available[0];
        const other = hybridGroups[0].find(c => c !== key);
        const count = color.sources[key];
        return `With ${count} ${names[key]} source${count === 1 ? '' : 's'} and no ${names[other]}, ${color.name} effectively required double ${names[key]}. In game ${color.game}, you had enough lands but too little ${names[key]} mana on ${color.turns} turns.`;
      }
    }
    const lesson = doubleHybrid
      ? 'In similar drafts, check for two sources that can each pay a hybrid symbol.'
      : 'In similar drafts, compare colored costs with the sources available on curve.';
    return `In game ${color.game}, you had enough lands for ${color.name} but lacked the colors on ${color.turns} turns. ${lesson}`;
  }
  const repeatedLvp = repeatedCard(games, g => g.postGame.contributions?.lvp);
  if (repeatedLvp) return `${repeatedLvp.name} stayed uncast in ${repeatedLvp.count} games. Its casting cost is worth comparing with alternatives in the next draft.`;
  const losses = games.filter(g => g.won === false);
  if (losses.filter(g => g.postGame.gameShape?.tier === 'one-sided').length >= 2) {
    return 'Multiple losses ended under sustained pressure. Early blockers and cheap interaction are worth comparing in the next draft.';
  }
  if (losses.some(g => g.postGame.variance?.you?.lateDraws?.length)) {
    return 'A late run of lands alone gives little reason to lower the land count in a similar deck.';
  }
  return '';
}

function eventWrapUpVerdict(group) {
  if (!group || (!group.trophy && !group.eliminated)) return null;
  const games = (group.games || []).filter(game => game.postGame);
  const evidence = games.filter(game => !game.earlyConcession && !limitedResult(game));
  const recovery = repeatedCard(evidence, g => (g.links || []).filter(l => l.kind === 'landReturn').map(l => l.source));
  const mvp = repeatedCard(evidence, g => g.postGame.contributions?.mvp);
  const summary = [];
  if (recovery) summary.push(`${recovery.name} recovered a land in ${recovery.count} games.`);
  else if (mvp) summary.push(`${mvp.name} was an MVP candidate in ${mvp.count} games.`);
  const losses = evidence.filter(g => g.won === false);
  const threat = repeatedCard(losses, g => g.postGame.contributions?.opponent);
  if (threat) {
    const damage = losses.reduce((sum, g) => sum + (g.postGame.contributions?.opponent
      ?.find(c => c.name === threat.name)?.total || 0), 0);
    if (damage) summary.push(threat.name + ' dealt ' + damage + ' damage to you across ' + threat.count + ' losses.');
  }
  const issues = losses.map(g => g.postGame.variance?.you).filter(m => ['HIGH', 'MODERATE'].includes(m?.level)).map(m => m.kind);
  if (issues.length && losses.length > 1) {
    const issue = new Set(issues).size > 1 ? 'Flood or mana shortage' : issues.includes('flooded') ? 'Flood' : 'Mana shortage';
    summary.push(`${issue} showed up in ${issues.length} of ${losses.length} reviewed losses.`);
  }
  const land = repeatedCard(evidence, g => (g.links || []).filter(l => l.kind === 'landScry').map(l => l.source));
  if (land) {
    const events = evidence.flatMap(g => g.links || []).filter(l => l.source?.name === land.name);
    const scrys = events.filter(l => l.kind === 'landScry');
    const kept = scrys.filter(l => l.top).length;
    const draws = events.filter(l => l.kind === 'scryDraw').length;
    const payments = events.filter(l => l.kind === 'utilityMana');
    const colorless = payments.filter(l => l.color === 12).length;
    summary.push(`You scried ${scrys.length} times with ${land.name}, kept ${kept} on top and drew ${draws} of those next.` +
      (payments.length ? ` It supplied ${colorless === payments.length ? colorless + ' colorless' : payments.length} mana.` : ''));
  }
  const timeouts = games.filter(timeout).length;
  if (timeouts) summary.push(`${timeouts} timeout${timeouts === 1 ? '' : 's'} counted toward the record only.`);
  const manual = (group.manualWins || 0) + (group.manualLosses || 0);
  if (manual) summary.push(`${manual} game${manual === 1 ? ' was' : 's were'} recorded manually and carried no game evidence.`);
  // The same registered list can acquire a new archetype label between
  // captures. Unversioned games supply no evidence for additional builds.
  const versions = new Set(games.map(reviewVersionKey).filter(Boolean));
  return {
    scope: 'event',
    tone: group.trophy ? 'celebration' : 'wrap',
    label: group.trophy ? 'TROPHY' : 'DRAFT COMPLETE',
    title: versions.size > 1 ? `${group.record} across ${versions.size} builds` : `${group.name} · ${group.record}`,
    evidence: `${games.length + manual} GAMES · ${group.record} · ${group.trophy ? 'TROPHY' : 'EVENT COMPLETE'}`,
    summary: summary.join(' '),
    recap: games.map(g => ({
      number: g.draftGameNumber, result: g.won === true ? 'Win' : g.won === false ? 'Loss' : 'Draw',
      turns: g.turns, note: eventGameNote(g)
    })),
    action: eventTakeaway(evidence)
  };
}

// Deck evidence resets when the list changes. Elimination risk follows
// the whole event, including losses entered under Played Elsewhere.
function pickTwoVerdict(verdict, event, review, series, gameVerdict) {
  if (timeout(review) || event?.format !== 'pick-two' || review.status !== 'complete') return verdict;
  if (event.trophy || event.eliminated) {
    // The companion adds the full wrap-up to the final game. Earlier
    // games should not invite another test with a finished deck either.
    return { ...gameVerdict, scope: 'game', deviation: verdict.deviation, label: event.trophy ? 'TROPHY' : 'DRAFT COMPLETE',
      action: `This Pick Two draft finished at ${event.wins}–${event.losses}.` };
  }
  if (event.losses !== EVENT_LOSS_CAPS[event.format] - 1) return verdict;
  const record = `${event.wins}–${event.losses}`;
  const stakes = event.wins === trophyThreshold(event.format) - 1
    ? `At ${record}, the next win earns a trophy and the next loss ends this Pick Two draft.`
    : `At ${record}, the next loss ends this Pick Two draft.`;
  const swap = series?.verdict ? series.changeSuggestion : review.suggestion;
  const option = verdict.tone === 'change' && swap?.title && swap.kind !== 'hold'
    ? ` One option is ${swap.title.replace(/^Test /, '')}.` : '';
  return { ...verdict, label: verdict.label === 'RUN IT BACK' ? 'ONE LOSS' : verdict.label, action: stakes + option };
}

function analyzePostGameReview(review, { seventeenLands = [], relatedReviews = [], event = null } = {}) {
  if (!review) return null;
  // Standalone replays can supply the same draft history without a session.
  if (!event && normalizeFormat(review.format) === 'pick-two') {
    const games = new Map(relatedReviews.filter(r => review.draftId && r.draftId === review.draftId).map(r => [r.id, r]));
    games.set(review.id, review);
    [event] = reviewEventGroups([...games.values()]);
  }
  // A newer automatic label can clarify earlier games of the exact
  // same version. Preserve explicit selections and the captured deck.
  const version = reviewVersionKey(review);
  const label = version && !review.deck.explicitSelection && review.status === 'complete'
    ? event?.games?.findLast(g => !g.deck?.explicitSelection && g.deck?.name && reviewVersionKey(g) === version)?.deck.name
    : null;
  const variance = varianceAnalysis(review);
  const drawQuality = drawQualityAnalysis(review, seventeenLands);
  const shortage = variance.you.colorShortage;
  if (shortage?.spell && drawQuality.cards.some(c => c.name === shortage.spell && c.category === 'TOP-4 · DRAWN')) {
    drawQuality.summary += ' ' + shortage.spell + ' counts as drawn. You lacked ' + shortage.name +
      ' for it on ' + shortage.turns + ' turns.';
  }
  const contributions = contributionAnalysis(review, variance);
  const dominance = dominanceAnalysis(review);
  const defense = defenseAnalysis(review);
  const gameShape = gameShapeAnalysis(review, dominance, defense);
  const turningPoint = turningPointAnalysis(review);
  const buildDeviation = buildDeviationAnalysis(review.deck);
  const series = reviewSeriesAnalysis(review, relatedReviews, seventeenLands);
  const lesson = !timeout(review) && review.status === 'complete' && review.won === false && !turningPoint.detected
    ? combatBlocks(review, inferredLocalSeatId(review)).find(play => play.title) : null;
  const gameVerdict = lesson ? {
    combatLesson: true, label: 'FIRST STRIKE', tone: 'caution', title: 'Turn ' + lesson.turn + ' · ' + lesson.title,
    summary: lesson.text,
    action: gameShape.tier === 'recovery' ? gameShape.detail : 'The second damage step requires the creature to survive the first.'
  } : verdictAnalysis(review, { variance, drawQuality, contributions, gameShape });
  const useSeries = !lesson && !limitedResult(review) && !variance.you.colorShortage &&
    !['attack-risk', 'next-attack', 'sweep', 'opponent-swing'].includes(turningPoint.kind) && series?.verdict;
  const baseVerdict = useSeries ? { ...series.verdict } : {
    ...gameVerdict,
    scope: 'game'
  };
  if (useSeries && gameShape.tier === 'one-sided') {
    baseVerdict.summary = gameShape.detail + ' ' + baseVerdict.summary;
  }
  const verdict = applyDeviationToVerdict(limitedResult(review) ? baseVerdict :
    celebrateBlowout(review, dominance, baseVerdict, series), review, buildDeviation, contributions);
  const highlights = reviewHighlights(review, inferredLocalSeatId(review), turningPoint, defense);
  if (!limitedResult(review)) {
    highlights.push(...tacticalOptions(review, inferredLocalSeatId(review)));
    highlights.sort((a, b) => a.turn - b.turn);
  }
  // A finished event has no next game. Individual replays retain their
  // specific evidence while the final review carries the event recap.
  if ((event?.eliminated || event?.trophy) && event.format !== 'pick-two' && !timeout(review)) {
    const ending = !turningPoint.detected && !limitedResult(review) && highlights.find(h => h.concession || h.borrowed);
    const specific = turningPoint.detected ? turningPoint : gameVerdict;
    Object.assign(verdict, { scope: 'game', tone: gameVerdict.tone,
      label: specific.label === 'RUN IT BACK' ? 'GAME COMPLETE' : specific.label,
      title: specific.title, summary: ending?.text || specific.summary,
      action: turningPoint.detected || lesson ? specific.action : '' });
  }
  return {
    ...review,
    postGame: {
      deckName: label || review.deck?.name,
      variance,
      drawQuality,
      contributions,
      defense,
      highlights,
      dominance,
      gameShape,
      turningPoint,
      buildDeviation,
      gameVerdict,
      series,
      verdict: pickTwoVerdict(verdict, event, review, series, gameVerdict)
    }
  };
}

function reviewSuggestion(record, stranded) {
  const colorIssue = stranded.find((entry) => entry.kind === 'color' && entry.turns >= 2 && entry.missingColors.length === 1);
  if (colorIssue && record.deck?.mana?.sources) {
    const missing = colorIssue.missingColors[0];
    const sources = record.deck.mana.sources;
    const targets = record.deck.mana.targets || {};
    const donor = Object.keys(sources)
      .filter((color) => color !== missing && Number(sources[color]) > Number(targets[color] || 0))
      .sort((a, b) => (sources[b] - (targets[b] || 0)) - (sources[a] - (targets[a] || 0)))[0];
    if (donor && COLOR_NAMES[missing] && COLOR_NAMES[donor]) {
      return {
        kind: 'land-swap',
        confidence: 'LOW · ONE GAME',
        title: `Test +1 ${COLOR_NAMES[missing]} / −1 ${COLOR_NAMES[donor]}`,
        detail: `${colorIssue.name} was observed without ${missing} mana across ${colorIssue.turns} of your turns despite enough total mana. The modeled ${donor} base has one source above target.`,
        evidence: `${colorIssue.turns} color-stranded turns · ${sources[missing] || 0} modeled ${missing} sources`
      };
    }
  }

  const curveIssue = stranded.find((entry) => entry.kind === 'curve' && entry.turns >= 3 && entry.manaValue >= 4);
  if (curveIssue) {
    const sources = record.deck?.mana?.sources || {};
    const replacement = [...(record.deck?.cuts || [])]
      .filter((card) => (
        !isLand(card)
        && manaValue(card.manaCost) <= curveIssue.manaValue - 2
        && castableByManaBase(card, sources)
        && Number.isFinite(Number(card.deckValue))
      ))
      .sort((a, b) => Number(b.deckValue) - Number(a.deckValue) || manaValue(a.manaCost) - manaValue(b.manaCost))[0];
    if (replacement) {
      const colors = Object.entries(sources).filter(([, count]) => Number(count) > 0).map(([color]) => color).join('/');
      return {
        kind: 'card-swap',
        confidence: 'LOW · ONE GAME',
        title: `Test ${replacement.name} over ${curveIssue.name}`,
        detail: `${curveIssue.name} remained uncast for ${curveIssue.turns} of your turns while the deck developed mana. ${replacement.name} lowers the curve and is castable from the registered ${colors || 'colorless'} mana base.`,
        evidence: `${curveIssue.turns} curve-stranded turns · ${curveIssue.manaValue} mana value · ${Number(replacement.deckValue).toFixed(1)} deck score`
      };
    }
  }

  return {
    kind: 'hold',
    confidence: 'LOW · ONE GAME',
    title: 'Hold the current build',
    detail: 'This game did not produce a strong, repeatable mana or curve signal. One result is useful evidence, but not enough reason to force a card change.',
    evidence: 'No card was reliably stranded across multiple turns'
  };
}

function reanalyzePersistedReview(review) {
  const next = clone(review);
  if (Number(next.analysisVersion || 0) >= ANALYSIS_VERSION) return next;
  const conditionalNames = new Set((next.deck?.cards || [])
    .filter(hasConditionalCostReduction)
    .map((card) => card.name));
  const excluded = (next.stranded || []).filter((entry) => entry.kind === 'curve' && conditionalNames.has(entry.name));
  const changed = new Set(excluded.map(entry => entry.name));
  next.stranded = (next.stranded || []).filter(entry => !excluded.includes(entry)).flatMap(entry => {
    if (entry.kind !== 'curve' || !entry.manaValue || !Array.isArray(entry.turnNumbers)) return [entry];
    const turnNumbers = entry.turnNumbers.filter(turn => turn >= entry.manaValue);
    if (turnNumbers.length !== entry.turns) changed.add(entry.name);
    return turnNumbers.length ? [{ ...entry, turnNumbers, turns: turnNumbers.length }] : [];
  }).sort((a, b) => b.turns - a.turns);
  next.observations = (next.observations || []).filter(fact => ![...changed].some(name => fact.includes(name) && /stranded/i.test(fact)));
  for (const entry of excluded) {
    next.observations.push(`${entry.name} was excluded from curve evidence because its conditional cost reduction could not be verified from the recorded state.`);
  }
  if (changed.size || Number(next.analysisVersion || 0) < 4) next.suggestion = reviewSuggestion({ deck: next.deck }, next.stranded);
  next.analysisVersion = ANALYSIS_VERSION;
  return next;
}

// Deck names recorded before themed lane names were scoped to their set can
// carry another set's archetype, such as an SOS deck saved as Boros Dwarves.
// The set on the review is authoritative, so such a name falls back to its
// guild; a review without a set is left alone.
function repairPersistedDeckName(review) {
  const setCode = review?.setCode;
  if (!setCode || !review?.deck?.name) return review;
  const deck = { ...review.deck, name: plainLaneName(review.deck.name, setCode) };
  if (deck.modeledBuild?.name) deck.modeledBuild = { ...deck.modeledBuild, name: plainLaneName(deck.modeledBuild.name, setCode) };
  return { ...review, deck };
}

function replaceRebuiltReviewInPlace(reviews, legacy, rebuilt) {
  if (!Array.isArray(reviews) || !legacy?.id || !rebuilt || rebuilt.id !== legacy.id) return reviews;
  return reviews.map((review) => review.id === legacy.id
    ? {
        ...rebuilt,
        startedAt: legacy.startedAt || rebuilt.startedAt,
        completedAt: legacy.completedAt || rebuilt.completedAt
      }
    : review);
}

// Keep complete draft events intact. A raw game-count slice can turn an old 7-2
// run into a misleading 3-0 history entry after enough newer games are recorded.
function trimReviewHistory(reviews, preferredLimit) {
  const ordered = [...(reviews || [])]
    .sort((left, right) => String(right.completedAt || right.startedAt || '').localeCompare(String(left.completedAt || left.startedAt || '')));
  const groups = new Map();
  for (const review of ordered) {
    const key = review.draftId ? `draft:${review.draftId}` : `review:${review.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(review);
  }
  const retained = [];
  for (const group of groups.values()) {
    if (retained.length && retained.length + group.length > preferredLimit) break;
    retained.push(...group);
  }
  return retained;
}

class GameReviewTracker extends EventEmitter {
  constructor({ maxReviews = 60 } = {}) {
    super();
    this.maxReviews = maxReviews;
    this.reviews = [];
    this.completedKeys = new Set();
    this.armed = false;
    this.context = null;
    this.current = null;
    this.lastIgnored = null;
  }

  hydrate(reviews) {
    this.reviews = Array.isArray(reviews)
      ? trimReviewHistory(
          reviews
            .filter((review) => !reviewClearlyMismatchesDeck(review))
            .map((review) => repairPersistedDeckName(reanalyzePersistedReview(review))),
          this.maxReviews
        )
      : [];
    this.completedKeys = new Set(this.reviews.map((review) => review.id));
    this.#emit();
  }

  arm(context = {}) {
    this.armed = true;
    this.context = clone(context);
    this.current = null;
    this.lastIgnored = null;
    this.#emit();
  }

  disarm() {
    this.armed = false;
    this.current = null;
    this.lastIgnored = null;
    this.#emit();
  }

  ignore(state, context = null, reason = 'This game does not match the registered draft deck.') {
    if (!this.armed || !state?.matchId) return;
    const nextContext = context || this.context || {};
    this.lastIgnored = {
      id: `${state.matchId}:${state.gameNumber ?? 1}`,
      matchId: state.matchId,
      gameNumber: state.gameNumber ?? 1,
      deckName: nextContext.deck?.name || 'Limited deck',
      reason
    };
    this.#emit();
  }

  consume(state, context = null) {
    if (!this.armed || !state?.matchId || state.gameNumber === null || state.gameNumber === undefined) return;
    const nextContext = context || this.context || {};
    if (!this.current && Number(nextContext.deck?.total || 0) < 35) return;
    const id = `${state.matchId}:${state.gameNumber}`;
    if (this.completedKeys.has(id)) return;

    if (!this.current || this.current.id !== id) {
      this.lastIgnored = null;
      this.current = this.#startRecord(state, nextContext);
    }
    this.#updateRecord(this.current, state);
    if (state.complete) this.#completeCurrent();
    else this.#emit();
  }

  snapshot() {
    const active = this.current ? this.#summarize(this.current, false) : null;
    const latest = active || this.reviews[0] || null;
    return {
      armed: this.armed,
      status: active ? 'recording' : (this.reviews.length ? 'ready' : (this.armed ? 'waiting' : 'off')),
      message: active
        ? `Recording game ${active.gameNumber} · turn ${active.turns || 0}`
        : (this.lastIgnored
          ? `Ignored a game that did not match ${this.lastIgnored.deckName}`
          : (this.armed ? 'Ready for your next Arena game' : 'Game review is off while sample data is active')),
      lastIgnored: clone(this.lastIgnored),
      active,
      latest,
      reviews: clone(this.reviews)
    };
  }

  #startRecord(state, context) {
    const localPlayer = state.players?.find((player) => player.seatId === state.localSeatId);
    return {
      id: `${state.matchId}:${state.gameNumber}`,
      matchId: state.matchId,
      gameNumber: state.gameNumber,
      localSeatId: state.localSeatId,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      draftId: context.draftId || null,
      setCode: context.setCode || null,
      format: context.format || null,
      sourceEvidence: context.sourceEvidence ? clone(context.sourceEvidence) : null,
      deck: context.deck ? { ...clone(context.deck), fingerprint: deckFingerprint(context.deck) } : null,
      openingHand: [],
      openingHandFrozen: false,
      mulligans: localPlayer?.mulligans ?? null,
      onPlay: null,
      maxTurn: 0,
      cardsSeen: new Map(),
      drawnCards: new Map(),
      handEntries: new Map(),
      landEntries: new Map(),
      drawSequence: [],
      handLandCount: null,
      playedCards: new Map(),
      opponentCardsSeen: new Map(),
      opponentPlayedCards: new Map(),
      combatChoices: new Map(),
      damageEvents: new Map(),
      links: new Map(),
      defenses: new Map(),
      landTurns: new Set(),
      processedEventIds: new Set(),
      opponentColors: new Set(),
      turnObservations: new Map(),
      seatTurnObservations: new Map(),
      gameTimeline: new Map(),
      result: null
    };
  }

  #updateRecord(record, state) {
    record.updatedAt = new Date().toISOString();
    record.maxTurn = Math.max(record.maxTurn, Number(state.turn?.number || 0));
    record.result = state.result || record.result;
    if (state.complete && state.finalCombat) record.finalCombat = clone(state.finalCombat);
    if (!state.complete) record.options = landOptions(state, effectiveRulesText);
    if (state.complete && state.result?.reason === 'Concede' && state.turn?.phase === 'First main') {
      record.endBoard = {
        phase: state.turn?.phase, stack: state.stack?.length || 0, options: record.options,
        creatures: (state.battlefield || []).filter(c => /\bCreature\b/.test(c.typeLine)).map(c => ({
          instanceId: c.instanceId, controllerSeatId: c.controllerSeatId, power: c.power,
          tapped: c.tapped, defender: /\bdefender\b|can['’]t attack|can't be declared as an attacker/i.test(effectiveRulesText(c))
        }))
      };
    }
    const localPlayer = state.players?.find((player) => player.seatId === state.localSeatId);
    if (localPlayer?.mulligans !== null && localPlayer?.mulligans !== undefined) record.mulligans = localPlayer.mulligans;

    if (record.onPlay === null && Number(state.turn?.number) === 1 && state.turn?.activeSeatId) {
      record.onPlay = Number(state.turn.activeSeatId) === Number(state.localSeatId);
    }

    const gameTurn = Number(state.turn?.number || 0);
    if (gameTurn > 0) {
      const opponentSeatId = (state.players || []).find((player) => Number(player.seatId) !== Number(state.localSeatId))?.seatId
        || (Number(state.localSeatId) === 1 ? 2 : 1);
      const boardSnapshot = (seatId) => {
        const cards = (state.battlefield || []).filter((card) => Number(card.controllerSeatId) === Number(seatId));
        const creatures = cards.filter((card) => /\bCreature\b/i.test(String(card.typeLine || '')));
        const zone = (state.zones || []).find((entry) => Number(entry.seatId) === Number(seatId)) || {};
        const player = (state.players || []).find((entry) => Number(entry.seatId) === Number(seatId)) || {};
        return {
          life: player.life ?? null,
          hand: Number(zone.hand || 0),
          lands: cards.filter(isLand).length,
          nonlands: cards.filter((card) => !isLand(card)).length,
          creatures: creatures.length,
          bodies: boardBodies(creatures),
          power: creatures.reduce((total, card) => total + Math.max(0, Number(card.power || 0)), 0)
        };
      };
      const opponent = boardSnapshot(opponentSeatId);
      const bite = biteWindow(state, canPayNow) || record.gameTimeline.get(gameTurn)?.bite;
      record.gameTimeline.set(gameTurn, {
        ...(bite && { bite }),
        gameTurn,
        activeSeatId: Number(state.turn?.activeSeatId || 0) || null,
        you: boardSnapshot(state.localSeatId),
        opponent: { ...opponent, peakCreatures: Math.max(
          record.gameTimeline.get(gameTurn)?.opponent.peakCreatures || 0, opponent.creatures) }
      });
    }

    const earlyGame = Number(state.turn?.number || 0) <= 1;
    if (!record.openingHandFrozen && earlyGame && state.hand?.length) {
      record.openingHand = clone(state.hand);
      if (!/Mulligan/i.test(String(state.stage || '')) && Number(state.turn?.number || 0) >= 1) record.openingHandFrozen = true;
    }

    // A hand returned during a London mulligan is not part of the kept hand.
    if (gameTurn === 0 && state.hand?.length) record.drawnCards.clear();
    if (gameTurn === 1 && !record.gameStarted && state.hand?.length) {
      record.drawnCards.clear();
      record.gameStarted = true;
    }
    for (const link of state.reviewEvents || []) {
      if (link.kind === 'unblocked') {
        const { blockWindow, ...defense } = link;
        const option = defenseWindow(blockWindow, canPayNow);
        if (option) defense.option = option;
        record.defenses.set(link.stateId, defense);
      } else if (link.kind === 'handEntry') record.handEntries.set(link.id, link);
      else if (link.kind === 'landEntry') record.landEntries.set(link.id, link);
      else if (link.kind === 'land') record.landTurns.add(link.turn);
      else {
        const identity = [link.turn, link.kind, link.source.instanceId, link.target.instanceId,
          link.aura?.instanceId, link.landId, link.victim?.instanceId, link.dealer?.instanceId, link.step, link.activationId];
        record.links.set(identity.join('/'), link);
      }
    }
    for (const defense of record.defenses.values()) {
      if (defense.turn !== gameTurn) continue;
      defense.retained = defense.blockers.filter(b => state.battlefield?.some(c =>
        c.instanceId === b.instanceId && c.controllerSeatId === state.localSeatId));
    }
    // Keep all cards seen in hand for IIH. Only the kept hand and explicit
    // library draws belong in the random mana sample. Unknown arrivals
    // break a run rather than silently extending it across missing evidence.
    if (Array.isArray(state.hand)) record.handLandCount = state.hand.filter(isLand).length;
    const newCards = [];
    for (const card of state.hand || []) {
      const key = cardKey(card);
      if (gameTurn && !record.drawnCards.has(key) && !record.openingHand.some(c => cardKey(c) === key)) {
        const entry = record.handEntries.get(card.instanceId);
        if (!entry || !card.typeLine) newCards.push(null);
        else if (entry.move === 'Draw' && entry.from === 'ZoneType_Library') {
          const lands = (state.battlefield || []).filter(c => isLand(c) && c.controllerSeatId === state.localSeatId).length;
          newCards.push({ turn: entry.turn, land: isLand(card), lands, name: card.name });
        }
      }
      record.drawnCards.set(key, clone(card));
    }
    // A hand snapshot can reorder cards drawn together. A mixed batch
    // cannot establish the order of the last spell and the last land.
    if (newCards.some(c => c?.land) && newCards.some(c => c && !c.land)) {
      for (const draw of newCards) if (draw) draw.ambiguous = true;
    }
    record.drawSequence.push(...newCards);

    const localCards = [
      ...(state.hand || []),
      ...(state.graveyard || []),
      ...(state.exile || []),
      ...(state.stack || []).filter((card) => !card.pendingCast && Number(card.ownerSeatId) === Number(state.localSeatId)),
      ...(state.battlefield || []).filter((card) => Number(card.ownerSeatId) === Number(state.localSeatId))
    ];
    for (const card of localCards) record.cardsSeen.set(cardKey(card), clone(card));

    const controlled = card => Number(card.controllerSeatId || card.ownerSeatId) === Number(state.localSeatId);
    const playedNow = [
      ...(state.stack || []).filter((card) => !card.pendingCast && Number(card.ownerSeatId) === Number(state.localSeatId)),
      ...(state.battlefield || []).filter((card) => Number(card.ownerSeatId) === Number(state.localSeatId))
    ].filter((card) => controlled(card) && !isLand(card) && (!card.objectType || card.objectType === 'GameObjectType_Card'));
    const battlefieldKeys = new Set((state.battlefield || [])
      .filter((card) => Number(card.ownerSeatId) === Number(state.localSeatId))
      .map(cardKey));
    for (const [key, entry] of record.playedCards) entry.endedOnBattlefield = battlefieldKeys.has(key);
    for (const card of playedNow) {
      const key = cardKey(card);
      const current = record.playedCards.get(key) || {
        card: clone(card),
        firstTurn: Number(state.turn?.number || 0),
        turnsInPlay: new Set(),
        damage: 0,
        playerDamage: 0,
        endedOnBattlefield: false
      };
      if (!current.identityLocked) current.card = clone(card);
      if (battlefieldKeys.has(key)) current.turnsInPlay.add(Number(state.turn?.number || 0));
      current.endedOnBattlefield = battlefieldKeys.has(key);
      record.playedCards.set(key, current);
    }

    for (const event of state.events || []) {
      if (!event?.id || record.processedEventIds.has(event.id)) continue;
      record.processedEventIds.add(event.id);
      if (event.kind === 'damage') record.damageEvents.set(event.id, clone(event));
      // A cast observed via annotation counts as played even when the spell is
      // countered inside one log batch and never shows up in a stack snapshot.
      if (event.kind === 'cast') {
        const castSource = event.sourceCard;
        if (castSource && !controlled(castSource) && castSource.ownerSeatId === state.localSeatId) {
          record.links.set('borrowed/' + event.stackId, {
            kind: 'opponentCast', turn: event.turn, stateId: event.stateId,
            source: { name: castSource.name, instanceId: event.stackId }, face: event.faceCard?.name
          });
        }
        const isOwnCastCard = castSource && controlled(castSource)
          && Number(castSource.ownerSeatId) === Number(state.localSeatId)
          && !isLand(castSource)
          && (!castSource.objectType || castSource.objectType === 'GameObjectType_Card');
        if (isOwnCastCard) {
          const key = cardKey(castSource);
          record.links.set('cast/' + key + '/' + event.turn + '/' + (event.stackId ?? event.faceCard?.name ?? castSource.name), {
            kind: 'cast', turn: event.turn, stateId: event.stateId, source: { name: castSource.name, stableId: key, instanceId: event.stackId },
            face: event.faceCard?.name || null,
            handId: event.handId || null,
            fromOpeningHand: Boolean(record.openingHandFrozen && event.handId &&
              record.openingHand.some(c => c.instanceId === event.handId && cardKey(c) === key))
          });
          const current = record.playedCards.get(key) || {
            card: clone(castSource),
            firstTurn: Number(event.turn || state.turn?.number || 0),
            turnsInPlay: new Set(),
            damage: 0,
            playerDamage: 0,
            endedOnBattlefield: false
          };
          current.castObserved = true;
          if (event.faceCard?.name && event.faceCard.name !== castSource.name) current.castFaceName = event.faceCard.name;
          // The cast event carries the printed identity via the id lineage;
          // lock it so stack snapshots of an alternate face cannot rename the
          // entry away from the name the hand and deck evidence use.
          current.card = clone(castSource);
          current.identityLocked = true;
          record.playedCards.set(key, current);
        }
        continue;
      }
      const hit = event.sourceCard;
      if (event.kind !== 'damage' || !hit || Number(hit.controllerSeatId || hit.ownerSeatId) !== Number(state.localSeatId)) continue;
      const token = hit.objectType === 'GameObjectType_Token';
      const source = token ? event.tokenCreator : hit;
      if (!source || source.objectType === 'GameObjectType_Ability' || Number(source.ownerSeatId) !== Number(state.localSeatId)) continue;
      const key = cardKey(source);
      const current = record.playedCards.get(key) || {
        card: clone(source),
        firstTurn: Number(event.turn || state.turn?.number || 0),
        turnsInPlay: new Set(),
        damage: 0,
        playerDamage: 0,
        endedOnBattlefield: false
      };
      current.damage += Number(event.amount || 0);
      const opponentSeats = (state.players || []).map((player) => Number(player.seatId)).filter((seatId) => seatId && seatId !== Number(state.localSeatId));
      const toOpponent = (event.affectedIds || []).some((id) => opponentSeats.includes(Number(id)));
      if (toOpponent) current.playerDamage += Number(event.amount || 0);
      if (event.hitCreature) current.creatureDamage = (current.creatureDamage || 0) + Number(event.amount || 0);
      if (token && toOpponent) current.tokenPlayerDamage = (current.tokenPlayerDamage || 0) + Number(event.amount || 0);
      record.playedCards.set(key, current);
    }

    for (const choice of state.combatChoices || []) {
      if (choice?.id) record.combatChoices.set(choice.id, clone(choice));
    }

    for (const card of state.visibleOpponentCards || state.knownOpponentCards || []) {
      for (const color of cardColors(card)) record.opponentColors.add(color);
      record.opponentCardsSeen.set(cardKey(card), clone(card));
    }
    for (const card of [
      ...(state.stack || []),
      ...(state.battlefield || [])
    ]) {
      if (controlled(card) || isLand(card)) continue;
      if (card.objectType && card.objectType !== 'GameObjectType_Card') continue;
      record.opponentPlayedCards.set(cardKey(card), clone(card));
    }

    const activeSeatId = Number(state.turn?.activeSeatId || 0);
    if (activeSeatId && gameTurn > 0) {
      if (!record.seatTurnObservations.has(activeSeatId)) record.seatTurnObservations.set(activeSeatId, new Map());
      const seatTurns = record.seatTurnObservations.get(activeSeatId);
      const lands = (state.battlefield || []).filter((card) => Number(card.controllerSeatId) === activeSeatId && isLand(card));
      const zone = (state.zones || []).find((entry) => Number(entry.seatId) === activeSeatId) || {};
      const visibleNonlands = activeSeatId === Number(state.localSeatId)
        ? record.playedCards.size
        : (state.visibleOpponentCards || []).filter((card) => !isLand(card)).length;
      const previousSeatTurn = seatTurns.get(gameTurn);
      const origins = { otherOwner: 0, fromLibrary: 0, other: 0 };
      for (const land of lands) {
        const entry = record.landEntries.get(land.instanceId);
        if (land.ownerSeatId && land.ownerSeatId !== activeSeatId) origins.otherOwner++;
        else if (entry?.from === 'ZoneType_Library') origins.fromLibrary++;
        else if (land.objectType === 'GameObjectType_Token' || (entry && entry.from !== 'ZoneType_Hand')) origins.other++;
      }
      const basics = lands.filter(c => Object.values(COLOR_NAMES).includes(c.name)).map(c => c.name);
      const observation = {
        rocks: (state.battlefield || []).filter(c => c.controllerSeatId === activeSeatId && rockColors(c).length).map(c => c.name),
        ...(activeSeatId !== Number(state.localSeatId) && { sameBasic: basics.length === lands.length && new Set(basics).size === 1 ? basics[0] : null,
          basicNames: [...new Set(basics)] }),
        gameTurn,
        lands: lands.length,
        origins,
        visibleNonlands,
        hand: Number(zone.hand ?? 0),
        library: Number(zone.library ?? 0),
        graveyard: Number(zone.graveyard ?? 0)
      };
      if (!previousSeatTurn || observation.lands >= previousSeatTurn.lands || observation.visibleNonlands >= previousSeatTurn.visibleNonlands) {
        seatTurns.set(gameTurn, observation);
      }
    }

    const isLocalTurn = Number(state.turn?.number || 0) > 0 && Number(state.turn?.activeSeatId) === Number(state.localSeatId);
    if (!isLocalTurn) return;
    const lands = (state.battlefield || []).filter((card) => Number(card.controllerSeatId) === Number(state.localSeatId) && isLand(card));
    const turn = Number(state.turn.number);
    const previous = record.turnObservations.get(turn);
    const treasures = (state.battlefield || []).filter(c => controlled(c) && !c.tapped &&
      /\bTreasure\b/.test(c.typeLine) && !/\bCreature\b/.test(c.typeLine)).length;
    // A spent Treasure may disappear by end of turn. Only excuse cards
    // that actually shared a snapshot with the required mana.
    const accessible = previous?.accessible || new Set();
    const lateFixes = previous?.lateFixes || new Map();
    const rocks = (state.battlefield || []).filter(c => controlled(c) && rockColors(c).length);
    if (treasures || rocks.length || lands.some(isManaFilter)) {
      const available = [...lands, ...rocks].filter(c => !c.tapped);
      for (const card of state.hand || []) {
        const omen = omenFor(card, record.setCode);
        if (!castingProblem(card, available, {}, treasures) || (omen && !castingProblem(omen, available, {}, treasures))) {
          accessible.add(cardKey(card));
        } else if (rocks.length && previous && !treasures) {
          // A just-deployed rock can cover a color without leaving enough
          // mana for the spell. Keep the largest simultaneous source count.
          const key = cardKey(card);
          const prior = previous.hand.some(c => cardKey(c) === key) && castingProblem(card, previous.lands);
          const color = prior?.kind === 'color' && prior.missingColors.length === 1 && prior.missingColors[0];
          const rock = color && rocks.find(r => rockColors(r).includes(color) && !r.tapped && !previous.rockIds.has(r.instanceId));
          if (rock && available.length < prior.manaValue && !lateFixes.has(key)) {
            lateFixes.set(key, { name: rock.name, available: available.length });
          }
          const fix = lateFixes.get(key);
          if (fix) fix.available = Math.max(fix.available, available.length);
        }
      }
    }
    const observation = {
      turn,
      accessible,
      lateFixes,
      rockIds: new Set(rocks.map(r => r.instanceId)),
      hand: clone(state.hand || []),
      lands: clone(lands),
      landCount: lands.length,
      sources: sourceCounts(lands)
    };
    if (!previous || observation.landCount >= previous.landCount) record.turnObservations.set(turn, observation);
  }

  #completeCurrent() {
    const review = this.#summarize(this.current, true);
    this.completedKeys.add(review.id);
    this.reviews.unshift(review);
    this.reviews = trimReviewHistory(this.reviews, this.maxReviews);
    this.current = null;
    this.emit('complete', clone(review));
    this.#emit();
  }

  #summarize(record, complete) {
    const observations = [...record.turnObservations.values()].sort((a, b) => a.turn - b.turn);
    const strandedByName = new Map();
    const conditionalNames = new Set();
    observations.forEach((observation, index) => {
      const problemsThisTurn = new Set();
      for (const card of observation.hand) {
        if (observation.accessible.has(cardKey(card))) continue;
        if (hasConditionalCostReduction(card) && observation.lands.length < manaValue(card.manaCost)) {
          conditionalNames.add(card.name);
          continue;
        }
        const omen = omenFor(card, record.setCode);
        if (omen && !castingProblem(omen, observation.lands, observation.sources)) continue;
        const problem = castingProblem(card, observation.lands, observation.sources);
        if (!problem || (problem.kind === 'curve' && index + 1 < problem.manaValue)) continue;
        const key = `${card.name}|${problem.kind}|${problem.missingColors.join('')}`;
        if (problemsThisTurn.has(key)) continue;
        problemsThisTurn.add(key);
        const current = strandedByName.get(key) || {
          name: card.name,
          manaCost: card.manaCost || '',
          manaValue: problem.manaValue,
          kind: problem.kind,
          missingColors: problem.missingColors,
          turns: 0,
          turnNumbers: []
        };
        const fix = observation.lateFixes.get(cardKey(card));
        if (fix && problem.kind === 'color') current.lateFix = { ...fix, turn: index + 1 };
        current.turns += 1;
        current.turnNumbers.push(index + 1);
        strandedByName.set(key, current);
      }
    });
    const stranded = [...strandedByName.values()].sort((a, b) => b.turns - a.turns || b.manaValue - a.manaValue);
    const drawn = groupedSeenCards(record.drawnCards);
    const seen = drawn.length ? drawn : groupedSeenCards(record.cardsSeen);
    const played = groupedPlayedCards(record.playedCards);
    const opponentColors = [...record.opponentColors];
    const latestMana = observations.at(-1) || { landCount: 0, sources: {} };
    const facts = [];
    if (record.onPlay !== null) facts.push(`You were ${record.onPlay ? 'on the play' : 'on the draw'}.`);
    if (record.openingHand.length) facts.push(`Pick 42 observed ${record.openingHand.length} cards in the starting hand${record.mulligans ? ` after ${record.mulligans} mulligan${record.mulligans === 1 ? '' : 's'}` : ''}.`);
    if (observations.length) facts.push(`Mana developed to ${latestMana.landCount} lands across ${observations.length} of your turns observed.`);
    if (stranded[0]?.turns >= 2) {
      const reason = stranded[0].kind === 'color' ? `missing ${stranded[0].missingColors.join('/')} mana` : 'waiting for enough total mana';
      facts.push(`${stranded[0].name} was stranded across ${stranded[0].turns} of your turns (${reason}).`);
    } else {
      facts.push('No card was repeatedly stranded by the observed mana base.');
    }
    for (const entry of played) {
      if (entry.castFaceName) facts.push(`${entry.name} was cast as ${entry.castFaceName}.`);
      if (entry.neverResolved) facts.push(`${entry.name} was cast but never reached the battlefield.`);
    }
    for (const name of conditionalNames) facts.push(`${name} was excluded from curve evidence because its conditional cost reduction could not be verified from the recorded state.`);
    if (opponentColors.length) facts.push(`The opponent revealed ${opponentColors.join('/')} cards.`);

    const seatTimeline = (seatId) => [...(record.seatTurnObservations.get(Number(seatId)) || new Map()).values()]
      .sort((left, right) => left.gameTurn - right.gameTurn)
      .map((entry, index) => ({ ...entry, playerTurn: index + 1, landPlayed: record.landTurns.has(entry.gameTurn) }));
    const opponentSeatId = [...record.seatTurnObservations.keys()].find((seatId) => Number(seatId) !== Number(record.localSeatId))
      || (Number(record.localSeatId) === 1 ? 2 : 1);

    return {
      id: record.id,
      analysisVersion: ANALYSIS_VERSION,
      captureVersion: CAPTURE_VERSION,
      matchId: record.matchId,
      gameNumber: record.gameNumber,
      status: complete ? 'complete' : 'recording',
      startedAt: record.startedAt,
      completedAt: complete ? record.updatedAt : null,
      draftId: record.draftId,
      setCode: record.setCode,
      format: record.format,
      sourceEvidence: record.sourceEvidence,
      deck: record.deck,
      result: record.result,
      won: record.result?.won ?? null,
      turns: record.maxTurn,
      yourTurnsObserved: observations.length,
      onPlay: record.onPlay,
      mulligans: record.mulligans,
      openingHand: record.openingHand.map((card) => ({ name: card.name, manaCost: card.manaCost || '' })),
      drawnCards: seen,
      cardsSeen: seen,
      cardsSeenCount: seen.reduce((total, card) => total + card.quantity, 0),
      cardsPlayed: played,
      opponentColors,
      manaTimeline: observations.map((observation, index) => ({
        turn: index + 1,
        gameTurn: observation.turn,
        lands: observation.landCount,
        sources: observation.sources
      })),
      stranded,
      playerMana: {
        you: {
          timeline: seatTimeline(record.localSeatId),
          sample: manaSample(record),
          handLands: record.handLandCount
        },
        opponent: { timeline: seatTimeline(opponentSeatId) }
      },
      gameTrajectory: [...record.gameTimeline.values()].sort((left, right) => left.gameTurn - right.gameTurn),
      combatChoices: [...record.combatChoices.values()].sort((left, right) => Number(left.turn || 0) - Number(right.turn || 0)),
      damageEvents: [...record.damageEvents.values()].sort((left, right) => Number(left.turn || 0) - Number(right.turn || 0)),
      links: [...record.links.values()],
      defenses: [...record.defenses.values()],
      finalCombat: record.finalCombat || null,
      endBoard: record.endBoard,
      observations: facts,
      suggestion: timeout(record) ? null : reviewSuggestion(record, stranded),
      disclaimer: 'One game can identify a hypothesis, not prove a deck change. Pick 42 never treats the win or loss alone as evidence.'
    };
  }

  #emit() {
    this.emit('state', this.snapshot());
  }
}

module.exports = {
  CAPTURE_VERSION,
  GameReviewTracker,
  analyzePostGameReview,
  buildDeviationAnalysis,
  castableByManaBase,
  clampManualRecord,
  castingProblem,
  canPayNow,
  deckFingerprint,
  dominanceAnalysis,
  draftDeckMatchDecision,
  gameShapeAnalysis,
  eventWrapUpVerdict,
  hasConditionalCostReduction,
  isEarlyConcession,
  reanalyzePersistedReview,
  replaceRebuiltReviewInPlace,
  reviewClearlyMismatchesDeck,
  reviewEventGroups,
  reviewDeckIdentity,
  registeredBuild,
  modelSnapshot,
  replayDeck,
  reviewSeriesAnalysis,
  reviewVersionKey,
  seriesVerdictAnalysis,
  sourceCounts,
  turningPointAnalysis,
  verdictAnalysis
};
