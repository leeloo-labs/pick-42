'use strict';

const { planetOption } = require('./star-trek.cjs');
const { isDragonstorm, supportedClans, monumentFit, usableFilter } = require('./dragonstorm.cjs');

const { buildArchetypeContext, trophyCopies, normalizeFormat } = require('./archetype-corpus.cjs');
const { normalizeCardName } = require('./csv.cjs');
const { planRoles, planCounts, supportsSpells, supportsPressure, pressurePlan, describePlan, planFit, scryFilterLand } = require('./deck-plan.cjs');
const {
  analyzeCardRole,
  analyzePoolSynergy,
  artifactBody,
  artifactPayoff,
  drawSpell,
  curveProfile,
  curvePressure,
  duplicateAdjustment,
  draftThemeTags,
  ferociousEnablerWeight,
  manaProfile,
  castingValue,
  modeEvidence,
  manaValue,
  scoreDraftPack
} = require('./blend-engine.cjs');

const COLOR_NAMES = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
const COLOR_WORDS = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
const COLOR_ORDER = ['W', 'U', 'B', 'R', 'G'];
const COLOR_PAIRS = Object.freeze([
  { id: 'azorius', name: 'Azorius', colors: ['W', 'U'] },
  { id: 'dimir', name: 'Dimir', colors: ['U', 'B'] },
  { id: 'rakdos', name: 'Rakdos', colors: ['B', 'R'] },
  { id: 'gruul', name: 'Gruul', colors: ['R', 'G'] },
  { id: 'selesnya', name: 'Selesnya', colors: ['W', 'G'] },
  { id: 'orzhov', name: 'Orzhov', colors: ['W', 'B'] },
  { id: 'izzet', name: 'Izzet', colors: ['U', 'R'] },
  { id: 'golgari', name: 'Golgari', colors: ['B', 'G'] },
  { id: 'boros', name: 'Boros', colors: ['W', 'R'] },
  { id: 'simic', name: 'Simic', colors: ['U', 'G'] }
]);
const THREE_COLOR_NAMES = Object.freeze({
  WUB: ['esper', 'Esper'], UBR: ['grixis', 'Grixis'], BRG: ['jund', 'Jund'], WRG: ['naya', 'Naya'],
  WUG: ['bant', 'Bant'], WBG: ['abzan', 'Abzan'], WUR: ['jeskai', 'Jeskai'], UBG: ['sultai', 'Sultai'],
  WBR: ['mardu', 'Mardu'], URG: ['temur', 'Temur']
});

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function rounded(value, digits = 1) {
  if (!Number.isFinite(value)) return null;
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function isBasicLand(card) {
  return /\bBasic Land\b/i.test(String(card.typeLine || ''));
}

function isLand(card) {
  return /\bLand\b/i.test(String(card.typeLine || ''));
}

function isCreature(card) {
  return /\bCreature\b/i.test(String(card.typeLine || ''));
}

function landColors(card) {
  // Match all symbols in an Add clause, including the middle of a tri-land.
  const colors = new Set();
  for (const clause of String(card.rulesText || '').match(/\bAdd\b[^.\n]*/gi) || []) {
    for (const match of clause.matchAll(/\{([WUBRG])\}/g)) colors.add(match[1]);
  }
  return [...colors];
}

function canPlay(card, colors) {
  const allowed = new Set(colors);
  const profile = manaProfile(card);
  if (!profile.fixedColors.every((color) => allowed.has(color))) return false;
  return profile.hybridGroups.every((group) => group.some((color) => allowed.has(color)));
}

function cardRoles(card) {
  const rulesText = String(card.rulesText || '');
  const role = analyzeCardRole(card);
  const makesBody = /\bamass\b|\bcreate\b[^.]*\bcreature tokens?\b/i.test(rulesText);
  const sacrificeRemoval = /target opponent sacrifices a creature/i.test(rulesText);
  const bounce = /return target (?:nonland permanent|creature)\b[^.]*to (?:its|their) owner['’]s hand/i.test(rulesText);
  return {
    creature: isCreature(card),
    artifactBody: artifactBody(card),
    artifactPayoff: artifactPayoff(card),
    costlyDraw: manaValue(card.manaCost) >= 4 && drawSpell(card),
    fourPlus: manaValue(card.manaCost) >= 4,
    makesBody,
    interaction: Boolean(role.kind) || sacrificeRemoval || bounce,
    premiumRemoval: role.kind === 'premium-removal',
    equipment: /\bEquipment\b/i.test(String(card.typeLine || '')),
    cardAdvantage: /\bdraw (?:a|one|two|three|\d+) cards?\b|return up to one target creature card from your graveyard to your hand/i.test(rulesText),
    combatTrick: /\bInstant\b/i.test(card.typeLine) && /target creature[^.]*(?:gets? [+-]\d+\/|gains? (?:first strike|double strike|trample|indestructible))[^.]*until end of turn/i.test(rulesText) && !role.kind,
    ferociousPayoff: draftThemeTags(card).includes('Ferocious'),
    ferociousEnabler: ferociousEnablerWeight(card) > 0
  };
}

function splashBurden(card, archetype) {
  if (!archetype.splashColors.length) return 0;
  const profile = manaProfile(card);
  let burden = 0;
  for (const color of archetype.splashColors) burden += profile.fixedPips[color] * 4;
  for (const group of profile.hybridGroups) {
    const playableOptions = group.filter((color) => archetype.colors.includes(color));
    if (playableOptions.length && playableOptions.every((color) => archetype.splashColors.includes(color))) burden += 2.5;
  }
  return burden;
}

function scorePoolCards({ cards, seventeenLands, untapped, archetype, setCode }) {
  const eligible = cards.filter((card) => !isLand(card) && canPlay(card, archetype.colors));
  const sourceScores = scoreDraftPack({
    cards: eligible,
    seventeenLands,
    untapped,
    pool: [],
    packNumber: 1,
    pickNumber: 1
  });
  const byIndex = new Map(sourceScores.map((card) => [card.packIndex, card]));

  return eligible.map((card, poolIndex) => {
    const source = byIndex.get(poolIndex);
    const value = manaValue(card.manaCost);
    const cost = castingValue(card, archetype.colors);
    const roles = { ...cardRoles(card), ...planRoles({ ...card, manaValue: value }, setCode, face => canPlay(face, archetype.colors), archetype.colors) };
    const modes = modeEvidence(card, roles, archetype.colors);
    const monument = isDragonstorm(setCode) && monumentFit(card, archetype.colors);
    if (monument) modes.push(monument);
    if (roles.omen) {
      const omen = cardRoles({ ...roles.omen, rulesText: roles.omen.oracleText });
      roles.interaction ||= omen.interaction;
      roles.cardAdvantage ||= omen.cardAdvantage;
    }
    roles.fourPlus = cost >= 4;
    roles.costlyDraw = roles.fourPlus && drawSpell(card);
    const sourceValue = source?.dataScore ?? 32;
    // The draft's opening-pick hedge disappears once all cards are known.
    const roleValue = (source?.adjustments?.interaction || 0) + (source?.metrics?.drawImpactScore || 0);
    const burden = splashBurden(card, archetype);
    return {
      ...card,
      poolIndex,
      manaValue: value,
      castingValue: cost,
      roles,
      sourceValue: source?.dataScore ?? null,
      deckValue: sourceValue + roleValue - burden + modes.reduce((sum, m) => sum + m.score, 0),
      splashBurden: burden,
      sourceCoverage: source?.sourceCoverage || 0,
      metrics: source?.metrics || { seventeenLands: null, untapped: null },
      reasons: [
        source?.dataScore == null ? 'No usable source rating' : `${rounded(sourceValue)} blended data`,
        ...modes.map(m => (m.score ? m.score + ' · ' : '') + m.detail),
        roles.premiumRemoval ? 'Premium removal' : null,
        roles.graveyardDamage ? 'Variable damage to a creature' : null,
        burden ? `−${rounded(burden)} splash burden` : null
      ].filter(Boolean)
    };
  });
}

function curveBucket(card) {
  const value = card.castingValue ?? card.manaValue ?? manaValue(card.manaCost);
  if (value >= 5) return '5+';
  return String(Math.max(1, value || 1));
}

function selectionCounts(selected) {
  const curve = { '1': 0, '2': 0, '3': 0, '4': 0, '5+': 0 };
  const counts = {
    creatures: 0,
    bodies: 0,
    interaction: 0,
    equipment: 0,
    combatTricks: 0,
    cardAdvantage: 0,
    ferociousPayoffs: 0,
    ferociousEnablers: 0,
    curve
  };
  for (const card of selected) {
    if (card.roles.creature) {
      counts.creatures += 1;
      curve[curveBucket(card)] += 1;
    }
    counts.bodies += card.roles.creature ? 1 : (card.roles.makesBody ? 0.75 : 0);
    counts.interaction += Number(card.roles.interaction);
    counts.equipment += Number(card.roles.equipment);
    counts.combatTricks += Number(card.roles.combatTrick);
    counts.cardAdvantage += Number(card.roles.cardAdvantage);
    counts.ferociousPayoffs += Number(card.roles.ferociousPayoff);
    counts.ferociousEnablers += Number(card.roles.ferociousEnabler);
  }
  return counts;
}

// Apply the same marginal costs to the copies actually selected for this
// build, not to all the copies in the draft pool.
function constructionPlan(card, selected, context, profile = curveProfile(selected)) {
  const premium = card.roles.premiumRemoval;
  const duplicate = duplicateAdjustment(card, selected, { kind: premium ? 'premium-removal' : null });
  const curve = curvePressure(card, profile, card.sourceValue, { premium });
  const trophies = premium || duplicate.candidateCopy < 2 ? null
    : trophyCopies(context, normalizeCardName(card.name), duplicate.candidateCopy);
  const copyScore = duplicate.score + (trophies?.score || 0);
  return { duplicate, curve, trophies, score: copyScore + curve.score };
}

function marginalValue(card, selected, archetype, context, profile, counts, plan, creatureTarget, pressure) {
  const desiredCurve = { '1': 2, '2': 5, '3': 4, '4': 2, '5+': 2 };
  let value = card.deckValue;

  if (card.roles.creature) {
    const bucket = curveBucket(card);
    const need = desiredCurve[bucket] - counts.curve[bucket];
    value += need > 0 ? Math.min(4, need * 1.2) : Math.max(-4, need * 1.5);
    if (counts.creatures < creatureTarget) value += 2.5;
  }
  if (card.roles.makesBody && counts.bodies < 14) value += 2.5;
  if (card.roles.interaction) value += counts.interaction < 6 ? 1.5 : Math.max(-5, (7 - counts.interaction) * 1.5);
  if (card.roles.cardAdvantage && counts.cardAdvantage < 2) value += 1.5;
  if (card.roles.equipment && counts.equipment >= 2) value -= (counts.equipment - 1) * 2.5;
  if (card.roles.combatTrick && counts.combatTricks >= 1) value -= counts.combatTricks * 3;
  if (card.roles.ferociousPayoff) value += Math.min(2, counts.ferociousEnablers * 0.65) - (counts.ferociousEnablers ? 0 : 2);
  if (card.roles.ferociousEnabler && counts.ferociousPayoffs >= 2) value += 1.5;

  value += constructionPlan(card, selected, context, profile).score;
  value += analyzePoolSynergy(card, selected).score;
  value += planFit(card, plan, pressure).score;
  if (archetype.splashColors.length && card.splashBurden) value -= card.splashBurden * 0.5;
  return value;
}

function evaluateDeck(deck, context) {
  const pressure = pressurePlan(planCounts(deck));
  const values = deck.map((card, index) => {
    const rest = deck.filter((_, other) => other !== index);
    const synergy = analyzePoolSynergy(card, rest);
    const fit = planFit(card, planCounts(rest), pressure);
    const value = card.deckValue + synergy.score + fit.score + constructionPlan(card, deck.slice(0, index), context).score;
    return { card, value, unsupported: synergy.hardMissing || fit.score < 0 };
  });
  return { values, total: values.reduce((sum, entry) => sum + entry.value, 0) };
}

function assembleSpells(scoredCards, archetype, context, target, strategy) {
  const selected = [];
  const available = [...scoredCards];
  const eligibleCreatureCount = available.filter((card) => card.roles.creature).length;
  const creatureTarget = Math.min(strategy === 'spells' ? 10 : ['dragons', 'attrition'].includes(strategy) ? 12 : strategy === 'pressure' ? 15 : 14, eligibleCreatureCount);

  // The pool is fixed for one sort. Score each candidate once per pass,
  // preserving the tie-breaks and the order used by the swap search.
  const orderByValue = (cards) => {
    const counts = selectionCounts(selected);
    const profile = curveProfile(selected);
    const plan = planCounts(selected);
    const scores = new Map(cards.map(card => [card, marginalValue(card, selected, archetype, context, profile, counts, plan, creatureTarget, strategy === 'pressure')]));
    cards.sort((a, b) => scores.get(b) - scores.get(a) || a.poolIndex - b.poolIndex);
  };
  function reserve(role, minimum) {
    while (selected.filter(card => card.roles[role]).length < minimum && selected.length < target) {
      const options = available.filter(card => card.roles[role]);
      if (!options.length) break;
      orderByValue(options);
      selected.push(options[0]);
      available.splice(available.indexOf(options[0]), 1);
    }
  }
  // Seed a competing shell with real spells so its creatures have actual
  // support during selection. It must still beat the ordinary build below.
  if (strategy === 'dragons') {
    reserve('dragon', 4);
    reserve('globe', 1);
    reserve('forecaster', 1);
  } else if (strategy === 'attrition') {
    reserve('touch', 2);
    reserve('bite', 2);
    reserve('graveFuel', 3);
    reserve('gravePayoff', 1);
  } else if (strategy === 'spells') {
    reserve('spell', 8);
    reserve('spellPayoff', 2);
  } else if (strategy === 'pressure') {
    reserve('cheapAttacker', 8);
  }
  reserve('creature', creatureTarget);

  while (selected.length < target && available.length) {
    orderByValue(available);
    selected.push(available.shift());
  }

  // Recheck against the actual deck: support in a cut card cannot enable a
  // payoff. Revisit payoffs that may have gained support after the
  // creature slots filled, as well as unsupported cards and costly repeats.
  for (let pass = 0; pass < 4 && available.length; pass += 1) {
    const before = evaluateDeck(selected, context);
    let best = null;
    const support = planCounts(selected);
    const wide = pressurePlan(support);
    const reconsider = new Set(available.filter(c =>
      ((c.roles.trek && (c.roles.beam || c.roles.protection || c.roles.exitPayoff || c.roles.landEngine || c.roles.landReplay))
        || (support.bite >= 2 && c.roles.interaction) || c.roles.touch || c.roles.bite || c.roles.graveFuel || c.roles.gravePayoff
        || c.roles.forecaster || c.roles.tutorTarget || c.roles.dragonSource || c.roles.omen || c.roles.artifactPayoff || c.roles.spellPayoff || c.roles.bigSpellPayoff || c.roles.graveyardDamage || c.roles.temporaryTheft
        || (wide && (c.roles.pressurePayoff || c.roles.creatureToken || (c.roles.cheapAttacker && support.cheapAttacker < 8))))
      && planFit(c, support, wide).score >= 0));
    // Keep the extra search small for Sealed, which evaluates ten pairs.
    const fringe = new Set();
    if (reconsider.size) {
      const values = [...before.values].sort((a, b) => a.value - b.value);
      for (const creature of [true, false]) {
        for (const entry of values.filter(v => v.card.roles.creature === creature).slice(0, 2)) fringe.add(entry.card);
      }
    }
    for (let index = 0; index < selected.length; index += 1) {
      const card = selected[index];
      const rest = selected.filter((_, other) => other !== index);
      const unsupported = before.values[index].unsupported;
      const costlyRepeat = duplicateAdjustment(card, rest, { kind: card.roles.premiumRemoval ? 'premium-removal' : null }).score <= -12;
      if (!unsupported && !costlyRepeat && !fringe.has(card)) continue;
      for (let replacement = 0; replacement < available.length; replacement += 1) {
        const candidate = available[replacement];
        if (!unsupported && !costlyRepeat && !reconsider.has(candidate)) continue;
        if (card.roles.creature && !candidate.roles.creature && selectionCounts(rest).creatures < creatureTarget) continue;
        const next = [...selected];
        next[index] = candidate;
        const gain = evaluateDeck(next, context).total - before.total;
        if (gain > 0.01 && (!best || gain > best.gain)) best = { index, replacement, gain };
      }
    }
    if (!best) break;
    [selected[best.index], available[best.replacement]] = [available[best.replacement], selected[best.index]];
  }
  return { selected, available };
}

function selectSpells(scoredCards, archetype, context, target) {
  const normal = assembleSpells(scoredCards, archetype, context, target, 'balanced');
  if (scoredCards.length <= target) return normal;
  const available = planCounts(scoredCards);
  const options = [normal];
  if (available.dragonSource >= 4 && available.globe) {
    const dragons = assembleSpells(scoredCards, archetype, context, target, 'dragons');
    if (planCounts(dragons.selected).dragonSource >= 4) options.push(dragons);
  }
  if (available.bite >= 2 && available.touch >= 2 && available.graveFuel >= 3 && available.gravePayoff) {
    options.push(assembleSpells(scoredCards, archetype, context, target, 'attrition'));
  }
  if (supportsSpells(available)) {
    const spells = assembleSpells(scoredCards, archetype, context, target, 'spells');
    const counts = selectionCounts(spells.selected);
    if (supportsSpells(planCounts(spells.selected)) && counts.bodies >= 11 && counts.interaction >= 4) options.push(spells);
  }
  if (supportsPressure(available)) {
    const wide = assembleSpells(scoredCards, archetype, context, target, 'pressure');
    const counts = planCounts(wide.selected);
    if (pressurePlan(counts) && counts.cheapAttacker >= 5) options.push(wide);
  }
  // Seeds only propose a list. Compare every complete list with the same
  // evaluator and only the enablers that survived the final cuts.
  if (options.length === 1) return normal;
  return options.map(option => ({ option, score: evaluateDeck(option.selected, context).total }))
    .sort((a, b) => b.score - a.score)[0].option;
}

function constructionEvidence(card, deck, context, index = -1) {
  const rest = deck.filter((_, other) => other !== index);
  const synergy = analyzePoolSynergy(card, rest);
  const fit = planFit(card, planCounts(rest), pressurePlan(planCounts(deck)));
  const plan = constructionPlan(card, index < 0 ? deck : deck.slice(0, index), context);
  const { duplicate, curve, trophies } = plan;
  const legend = /\bLegendary\b/i.test(card.typeLine || '');
  const detail = [
    ...fit.reasons.map(reason => `${reason.score} · ${reason.detail}`),
    duplicate.detail ? `${duplicate.score} · ${duplicate.detail}` : null,
    curve.score ? `${curve.score} · ${curve.detail}` : null,
    trophies ? `${trophies.score} · ${trophies.detail}` : null,
    ...synergy.reasons.map((reason) => `${rounded(reason.score)} · ${reason.detail.replace(/in pool/g, 'in deck')}`)
  ].filter(Boolean);
  return { ...card, construction: { adjustment: plan.score + fit.score, plan: fit.score, synergy: synergy.score, hardMissing: synergy.hardMissing, legend: legend ? duplicate.score : 0 }, reasons: [...detail, ...card.reasons] };
}

function groupedCards(cards) {
  const groups = new Map();
  for (const card of cards) {
    const key = `${normalizeCardName(card.name)}|${card.manaCost}|${card.typeLine}`;
    if (!groups.has(key)) groups.set(key, { ...card, quantity: 0 });
    const group = groups.get(key);
    group.quantity += 1;
    if (group.quantity > 1 && card.construction) group.reasons = [...new Set([...card.reasons, ...group.reasons])];
  }
  return [...groups.values()].sort((a, b) => (a.manaValue || 0) - (b.manaValue || 0) || b.deckValue - a.deckValue || a.name.localeCompare(b.name));
}

function cardGroupKey(card) {
  return `${normalizeCardName(card.name)}|${card.manaCost || ''}|${card.typeLine || ''}`;
}

function excludedCards(pool, selected, lands) {
  const remaining = new Map();
  for (const card of pool.filter((entry) => !isBasicLand(entry))) {
    const key = cardGroupKey(card);
    if (!remaining.has(key)) remaining.set(key, []);
    remaining.get(key).push(card);
  }

  const remove = (card, quantity = 1) => {
    const matches = remaining.get(cardGroupKey(card));
    if (!matches) return;
    matches.splice(0, quantity);
    if (!matches.length) remaining.delete(cardGroupKey(card));
  };
  for (const card of selected) remove(card);
  for (const land of lands.filter((entry) => !entry.basic)) remove(land, land.quantity);

  return groupedCards([...remaining.values()].flat());
}

function lowCurveLandCount(selected) {
  const average = selected.reduce((total, card) => total + (card.castingValue ?? card.manaValue), 0) / Math.max(1, selected.length);
  const expensive = selected.filter((card) => (card.castingValue ?? card.manaValue) >= 5).length;
  const cardAdvantage = selected.filter((card) => card.roles.cardAdvantage).length;
  return average <= 2.25 && expensive <= 1 && cardAdvantage >= 2 ? 16 : 17;
}

function colorDemand(selected, archetype) {
  const demand = Object.fromEntries(archetype.colors.map((color) => [color, 0]));
  const earlyCards = Object.fromEntries(archetype.colors.map((color) => [color, 0]));
  const doublePips = Object.fromEntries(archetype.colors.map((color) => [color, 0]));
  const demanding = new Set();
  const coloredCards = Object.fromEntries(archetype.colors.map((color) => [color, 0]));

  for (const card of selected) {
    const profile = manaProfile(card);
    // When only one half of a hybrid symbol is playable, it is a
    // required pip in this deck. Never count a flexible pip twice.
    const required = { ...profile.fixedPips };
    // Optional discounts and alternative plays influence spare basics,
    // without imposing an extra mandatory source on an early turn.
    for (const color of profile.genericPips) if (color in demand) demand[color] += 0.5;
    if (card.roles?.omen) {
      const omen = manaProfile(card.roles.omen);
      for (const color of omen.fixedColors) if (color in demand) demand[color] += 0.5 * omen.fixedPips[color];
    }
    for (const group of profile.hybridGroups) {
      const available = group.filter(color => color in demand);
      if (available.length === 1) required[available[0]]++;
    }
    for (const color of archetype.colors) {
      const pips = required[color];
      if (!pips) continue;
      // Optional pump and bite spells need a creature in play. They
      // do not put the same turn-two demand on a clan as a two-drop.
      const needsBoard = archetype.clan && /target creature (?:you control deals damage|gets? \+\d+\/)/i.test(card.rulesText);
      const early = card.manaValue <= 2 && !needsBoard;
      const timingWeight = early ? 1.5 : (card.manaValue === 3 ? 1.25 : 1);
      demand[color] += pips * timingWeight;
      coloredCards[color] += 1;
      if (early) earlyCards[color] += 1;
      if (pips >= 2) doublePips[color] += 1;
      if (pips >= 3 || (pips >= 2 && card.manaValue <= 3)) demanding.add(color);
    }
  }
  return { demand, earlyCards, doublePips, coloredCards, demanding };
}

function isBasicFetchLand(card) {
  return isLand(card) && /search your library for a basic land/i.test(String(card.rulesText || ''));
}

// Keep utility lands colorless. Allow a single late double-pip target to
// be short by one with two ways to help, and leave the shortfall visible.
function utilitySlot(colors, basics, sources, targets, demanding, backup) {
  if (colors.length > 2 || colors.some(c => sources[c] < targets[c])) return null;
  const candidates = colors.filter(c => basics[c] && sources[c] > 8)
    .sort((a, b) => sources[b] - targets[b] - (sources[a] - targets[a]) || sources[b] - sources[a]);
  for (const color of candidates) {
    if (colors.length > 1 && demanding.has(color)) continue;
    if (sources[color] > targets[color]) return color;
    if (backup >= 2) return color;
  }
  return null;
}

function allocateLands(selected, draftedLands, archetype, landCount) {
  const duals = draftedLands.filter((card) => {
    const produced = landColors(card).filter((color) => archetype.colors.includes(color));
    return produced.length >= 2;
  }).sort((a, b) => {
    const matches = land => landColors(land).filter(c => archetype.colors.includes(c)).length;
    return matches(b) - matches(a);
  }).slice(0, archetype.clan ? 4 : 2);
  // With no on-color dual, one drafted basic-fetching land is the only fixing
  // available and always starts. A splash build starts one even alongside a
  // dual, since the fetcher also finds the splash basic. It counts as a
  // flexible source of every deck color because it finds whichever basic the
  // hand is missing.
  const wantsFetcher = !duals.length || archetype.clan || archetype.splashColors.length > 0;
  const fetchers = wantsFetcher ? draftedLands.filter(isBasicFetchLand).slice(0, 1) : [];
  // Accept one tapped, choose-on-entry source for recovering
  // Adventure cards only with multiple targets and few other tapped lands.
  const targetsInDeck = selected.filter(card => card.roles?.adventure).length;
  const recovery = targetsInDeck >= 3 && duals.length + fetchers.length < 2
    ? draftedLands.find(card => /choose a color/i.test(card.rulesText)
      && /add one mana of the chosen color/i.test(card.rulesText)
      && /return target card that has an Adventure from your graveyard to your hand/i.test(card.rulesText))
    : null;
  const nonbasics = [...duals, ...fetchers];
  if (recovery) nonbasics.push(recovery);
  const effectiveColors = (land) => (isBasicFetchLand(land) || land === recovery ? archetype.colors : landColors(land));
  const basicSlots = landCount - nonbasics.length;
  const demand = colorDemand(selected, archetype);
  const nonbasicSources = Object.fromEntries(archetype.colors.map((color) => [color, nonbasics.filter((land) => effectiveColors(land).includes(color)).length]));
  const targets = {};
  for (const color of archetype.colors) {
    if (archetype.splashColors.includes(color)) {
      targets[color] = demand.doublePips[color] ? 7 : demand.earlyCards[color] ? 6
        : demand.coloredCards[color] ? clamp(demand.coloredCards[color] + 2, 3, 5) : 0;
    } else if (demand.doublePips[color] >= 2) targets[color] = 9;
    else if (demand.earlyCards[color] >= 4) targets[color] = 8;
    else if (demand.earlyCards[color] >= 2) targets[color] = 7;
    else targets[color] = demand.coloredCards[color] ? 6 : 0;
  }

  const basics = Object.fromEntries(archetype.colors.map((color) => [color, Math.max(0, targets[color] - nonbasicSources[color])]));
  const totalRequested = () => Object.values(basics).reduce((total, count) => total + count, 0);
  // Spread a deficit across colors before repeatedly cutting one color
  // below its target. Break ties by the deck's weighted pip demand.
  const relativeSupply = color => (basics[color] + nonbasicSources[color]) / Math.max(1, targets[color]);
  while (totalRequested() > basicSlots) {
    const reducible = archetype.colors
      .filter((color) => basics[color] > (archetype.clan || archetype.splashColors.includes(color) ? 3 : 5))
      .sort((a, b) => relativeSupply(b) - relativeSupply(a)
        || (targets[b] - demand.demand[b]) - (targets[a] - demand.demand[a]) || basics[b] - basics[a]);
    const color = reducible[0] || archetype.colors.slice().sort((a, b) => basics[b] - basics[a])[0];
    basics[color] -= 1;
  }
  while (totalRequested() < basicSlots) {
    const color = archetype.colors.slice().sort((a, b) => (demand.demand[b] / Math.max(1, basics[b] + nonbasicSources[b])) - (demand.demand[a] / Math.max(1, basics[a] + nonbasicSources[a])))[0];
    basics[color] += 1;
  }

  const sources = Object.fromEntries(archetype.colors.map((color) => [color, basics[color] + nonbasicSources[color]]));
  const canUseUtility = !archetype.splashColors.length && archetype.colors.length <= 2;
  const counts = canUseUtility && selected.some(c => c.roles?.trek) ? planCounts(selected) : null;
  const planet = counts && planetOption(draftedLands, archetype.colors, counts);
  const utility = planet?.card || (canUseUtility && draftedLands.find(scryFilterLand));
  const backup = planet ? counts.landSearch : selected.filter(card => card.roles?.treasure && card.manaValue <= 3).length;
  const replace = utility && utilitySlot(archetype.colors, basics, sources, targets, demand.demanding, backup);
  if (replace) {
    basics[replace]--;
    sources[replace]--;
    nonbasics.push(utility);
  }
  const lands = [
    ...archetype.colors.filter((color) => basics[color] > 0).map((color) => ({ name: COLOR_NAMES[color], quantity: basics[color], colors: [color], basic: true })),
    ...groupedCards(nonbasics.map(land => ({
      ...land, colors: effectiveColors(land), basic: false,
      ...(land === recovery ? { reasons: [targetsInDeck + ' Adventure cards to recover', 'Enters tapped · one color chosen on entry'] } : {}),
      ...(land === utility && planet ? { utility: 'Colorless · Planet ability needs ' + planet.activation,
        reasons: ['Sacrifice for a tapped Planet', ...planet.links,
          ...(sources[replace] < targets[replace] ? [backup + ' cards can find basic lands for later costs'] : [])]
      } : land === utility ? { utility: 'Scry 1 · colorless', reasons: [
        'Enters untapped · scry 1', 'Produces colorless · pay one mana to filter',
        ...(sources[replace] < targets[replace] ? [backup + ' early Treasure makers can help with later costs'] : [])
      ] } : {})
    })))
  ];
  const warnings = archetype.colors
    .filter((color) => sources[color] < targets[color])
    .map((color) => `${sources[color]} ${color} sources · target ${targets[color]}`);
  const utilityBackup = planet && replace && sources[replace] < targets[replace]
    ? { color: replace, searches: backup } : null;
  return { lands, sources, targets, demand: demand.demand, warnings, ...(utilityBackup && { utilityBackup }) };
}

// Late fixing can cover a narrow gap for single-pip spells. Require two
// independently castable helpers per missing source. Allocate each helper
// at most once, even if it can produce all three colors.
function clanBackup(build, short) {
  if (!build.clan || !short.length || short.length > 2 || !build.available || build.score === null) return false;
  const cards = build.mainDeck.flatMap(card => Array.from({ length: card.quantity }, () => ({ card, p: manaProfile(card) })));
  const helpers = new Set();
  for (const color of short) {
    const sources = build.mana.sources[color];
    if (sources < 5 || build.mana.targets[color] - sources !== 1 || cards.some(({ p }) => p.fixedPips[color] > 1)) return false;
    const base = build.colors.filter(c => !short.includes(c));
    const available = cards.filter(entry => usableFilter(entry, base, color));
    if (available.length < 2) return false;
    for (const entry of available) helpers.add(entry);
  }
  return helpers.size >= 2 * short.length;
}

// Compare small changes to the spell mix against the actual 17-land
// allocation. Only trade a marginal spell for a smaller source deficit.
function balanceClanMana(selection, lands, archetype, landCount, context) {
  const { selected, available } = selection;
  const deficit = cards => {
    const { targets, sources } = allocateLands(cards, lands, archetype, landCount);
    return archetype.colors.reduce((sum, color) => sum + Math.max(0, targets[color] - sources[color]), 0);
  };
  for (let pass = 0; pass < 3; pass++) {
    const shortage = deficit(selected);
    if (!shortage) break;
    const before = evaluateDeck(selected, context);
    const creatures = selectionCounts(selected).creatures;
    let best = null;
    for (const { card, value } of before.values) {
      const profile = manaProfile(card);
      if (card.castingValue > 2 && !profile.fixedColors.some(c => profile.fixedPips[c] >= 2)) continue;
      for (const replacement of available) {
        if (card.roles.creature && !replacement.roles.creature && creatures <= 12) continue;
        if (value - replacement.deckValue > 15 || (card.sourceCoverage && !replacement.sourceCoverage)) continue;
        const next = selected.map(c => c === card ? replacement : c);
        const saved = shortage - deficit(next);
        if (saved <= 0) continue;
        // Up to half a construction point per spell for one source.
        const gain = evaluateDeck(next, context).total - before.total + saved * selected.length * 0.5;
        if (gain > 0 && (!best || gain > best.gain)) best = { card, replacement, gain };
      }
    }
    if (!best) break;
    selected[selected.indexOf(best.card)] = best.replacement;
    available[available.indexOf(best.replacement)] = best.card;
  }
}

function buildCurve(selected) {
  const curve = { '1': 0, '2': 0, '3': 0, '4': 0, '5+': 0 };
  for (const card of selected) curve[curveBucket(card)] += 1;
  return curve;
}

function assembleBuild({ pool, seventeenLands, untapped, archetype, archetypeCorpus, format, setCode }) {
  const context = archetypeCorpus && setCode && format ? buildArchetypeContext({
    pool, corpus: archetypeCorpus, setCode, format, requiredColors: archetype.baseColors || archetype.colors
  }) : null;
  const draftedLands = pool.filter((card) => isLand(card) && !isBasicLand(card));
  const scoredCards = scorePoolCards({ cards: pool, seventeenLands, untapped, archetype, setCode });
  // Model the largest possible land-name discount from this mana base.
  // Count distinct names, never copies or off-color lands left in the pool.
  for (const card of scoredCards) {
    if (!card.roles.costlyDraw || !/costs .+ less to cast, where X is the number of differently named lands you control/i.test(card.rulesText)) continue;
    const projected = allocateLands(scoredCards, draftedLands, archetype, 17);
    card.roles.landNames = new Set(projected.lands.map(land => land.name)).size;
  }
  const initial = selectSpells(scoredCards, archetype, context, 23);
  let landCount = lowCurveLandCount(initial.selected);
  let selection = initial;
  if (landCount === 16) {
    const lowCurve = selectSpells(scoredCards, archetype, context, 24);
    if (lowCurve.selected.length === 24) selection = lowCurve;
    else landCount = 17;
  }
  if (archetype.clan && selection.selected.length + landCount === 40) {
    balanceClanMana(selection, draftedLands, archetype, landCount, context);
  }
  const selected = selection.selected;
  const mana = allocateLands(selected, draftedLands, archetype, landCount);
  const counts = selectionCounts(selected);
  const averageManaValue = selected.reduce((total, card) => total + card.manaValue, 0) / Math.max(1, selected.length);
  const sourceCoverage = selected.filter((card) => card.sourceCoverage === 2).length;
  const ratedCount = selected.filter((card) => card.sourceCoverage > 0).length;
  const complete = selected.length + landCount === 40;
  const coverage = selected.length ? ratedCount / selected.length : 0;
  const evidence = {
    kind: !ratedCount ? 'unrated' : coverage < 0.9 ? 'limited' : sourceCoverage === selected.length ? 'full' : 'partial',
    rated: ratedCount, both: sourceCoverage, total: selected.length,
    label: `${!ratedCount ? 'UNRATED BUILD' : coverage < 0.9 ? 'LIMITED DATA' : sourceCoverage === selected.length ? 'BOTH SOURCES' : 'PARTIAL DATA'} · ${ratedCount}/${selected.length} spells rated · ${sourceCoverage}/${selected.length} both sources`
  };
  const annotated = selected.map((card, index) => constructionEvidence(card, selected, context, index));
  const constructionNotes = [...new Set(annotated.flatMap((card) => card.reasons
    .filter((reason) => /legendary|no .*support|no .*required|no .*target|no .*equip/i.test(reason))
    .map((reason) => `${card.name}: ${reason}`)))];
  for (const card of annotated.filter((entry) => entry.construction.hardMissing)) {
    const note = `${card.name}: required subtype support is absent from this deck`;
    if (!constructionNotes.includes(note)) constructionNotes.push(note);
  }
  const stability = mana.warnings.length ? (archetype.colors.length === 3 ? 'GREEDY' : 'TIGHT') : 'STABLE';

  return {
    ...archetype,
    gamePlan: complete ? describePlan(planCounts(selected), selected) : null,
    available: complete,
    shortage: Math.max(0, 40 - selected.length - landCount),
    evidence,
    constructionNotes,
    mainDeck: groupedCards(annotated),
    cuts: groupedCards(selection.available.map((card) => constructionEvidence(card, selected, context))),
    lands: mana.lands,
    excluded: excludedCards(pool, selected, mana.lands),
    curve: buildCurve(selected),
    mana: { ...mana, stability },
    summary: {
      total: selected.length + landCount,
      spells: selected.length,
      lands: landCount,
      creatures: counts.creatures,
      bodies: rounded(counts.bodies),
      interaction: counts.interaction,
      averageManaValue: rounded(averageManaValue, 2),
      sourceCoverage: `${sourceCoverage}/${selected.length}`
    },
    score: complete && coverage >= 0.9 ? rounded(annotated.reduce((total, card) => total + card.deckValue + card.construction.synergy + card.construction.adjustment, 0) / Math.max(1, selected.length)) : null
  };
}

function buildOne(options) {
  const build = assembleBuild(options);
  if (!build.available || build.colors.length !== 2) return build;
  const locked = options.preferredLane?.status === 'locked'
    && build.colors.every(color => options.preferredLane.colors?.includes(color));
  // Rebuild in one color if the pair selected no spells requiring the
  // other color. For a single off-color spell, compare complete rated
  // decks before committing several land slots to that spell.
  for (const color of build.colors) {
    if (!build.mainDeck.some(card => manaProfile(card).fixedPips[color])) continue;
    const offColor = build.mainDeck.reduce((n, card) => n + (canPlay(card, [color]) ? 0 : card.quantity), 0);
    if (offColor > 1 || (offColor && (locked || build.score === null))) continue;
    const name = 'Mono-' + COLOR_WORDS[color];
    const mono = assembleBuild({ ...options, archetype: {
      id: name.toLowerCase(), name, colors: [color], baseColors: [color], splashColors: [],
      label: color + ' · SINGLE COLOR', description: 'All selected spells can be cast with ' + COLOR_WORDS[color].toLowerCase() + ' mana.'
    } });
    if (!mono.available) continue;
    if (!offColor) return mono;
    if (mono.score === null || mono.score < build.score) continue;
    // A marginal increase in average score cannot replace a missing
    // finisher when every other creature is at the low end of the curve.
    const curve = curveProfile(mono.mainDeck);
    if (curve.early >= 6 && !curve.finishers && curveProfile(build.mainDeck).finishers) continue;
    return mono;
  }
  return build;
}

function orderedColors(colors) {
  return [...new Set(colors)].sort((left, right) => COLOR_ORDER.indexOf(left) - COLOR_ORDER.indexOf(right));
}

function colorSupport(card, color) {
  const profile = manaProfile(card);
  let support = profile.fixedPips[color] || 0;
  for (const group of profile.hybridGroups) {
    if (group.includes(color)) support += 1 / group.length;
  }
  return support;
}

function pairDepth(pool, pair) {
  const spells = pool.filter((card) => !isLand(card) && canPlay(card, pair.colors));
  const support = Object.fromEntries(pair.colors.map((color) => [
    color,
    spells.reduce((total, card) => total + colorSupport(card, color), 0)
  ]));
  const landBonus = pool.filter((card) => {
    const produced = landColors(card);
    return pair.colors.every((color) => produced.includes(color));
  }).length * 10;
  const interaction = spells.reduce((total, card) => total + Number(cardRoles(card).interaction), 0);
  const minimumDepth = Math.min(...Object.values(support));
  return {
    ...pair,
    spells,
    support,
    score: minimumDepth * 4 + Object.values(support).reduce((sum, value) => sum + value, 0) * 1.2 + spells.length * 0.2 + interaction * 0.25 + landBonus
  };
}

function pairArchetype(pair, preferredLane, position = 0) {
  const preferred = preferredLane?.colors?.length === 2
    && orderedColors(preferredLane.colors).join('') === orderedColors(pair.colors).join('');
  return {
    id: pair.id,
    name: preferred && preferredLane.label ? preferredLane.label : pair.name,
    colors: [...pair.colors],
    baseColors: [...pair.colors],
    splashColors: [],
    label: `${pair.colors.join('/')} · ${preferred ? 'CURRENT LANE' : (position ? 'ALTERNATIVE' : 'DEEPEST POOL')}`,
    description: preferred
      ? `The current ${preferredLane.label || pair.name} lane, built directly from the newest Arena draft pool.`
      : `${position ? 'An alternative' : 'The deepest'} two-color build detected in the newest Arena draft pool.`
  };
}

function splashArchetype(pool, basePair, requestedColor = null) {
  const candidates = COLOR_ORDER
    .filter((color) => !basePair.colors.includes(color) && (!requestedColor || color === requestedColor))
    .map((color) => {
      const colors = [...basePair.colors, color];
      const additions = pool.filter((card) => !isLand(card) && canPlay(card, colors) && !canPlay(card, basePair.colors));
      const interaction = additions.reduce((total, card) => total + Number(cardRoles(card).interaction), 0);
      return { color, additions, score: additions.length * 3 + interaction };
    })
    .sort((left, right) => right.score - left.score || COLOR_ORDER.indexOf(left.color) - COLOR_ORDER.indexOf(right.color));
  const splash = candidates[0];
  if (!splash || splash.additions.length < 2) return null;
  const colors = orderedColors([...basePair.colors, splash.color]);
  const [id, name] = THREE_COLOR_NAMES[colors.join('')] || [`${basePair.id}-${splash.color.toLowerCase()}`, `${basePair.name} + ${COLOR_WORDS[splash.color]}`];
  return {
    id,
    name,
    colors,
    baseColors: [...basePair.colors],
    splashColors: [splash.color],
    label: `${basePair.colors.join('/')} + ${COLOR_WORDS[splash.color].toUpperCase()} SPLASH`,
    description: `Keeps the ${basePair.name} core and splashes the strongest ${COLOR_WORDS[splash.color].toLowerCase()} cards from the newest pool.`
  };
}

function inferDeckArchetypes(pool, preferredLane = null) {
  const preferredKey = preferredLane?.colors?.length === 2 ? orderedColors(preferredLane.colors).join('') : null;
  const pairs = COLOR_PAIRS
    .map((pair) => pairDepth(pool, pair))
    .sort((left, right) => {
      const leftPreferred = orderedColors(left.colors).join('') === preferredKey;
      const rightPreferred = orderedColors(right.colors).join('') === preferredKey;
      return Number(rightPreferred) - Number(leftPreferred) || right.score - left.score || left.id.localeCompare(right.id);
    });
  if (!pairs.length) return [];
  const base = pairs[0];
  const splash = preferredLane?.mode === 'lock-no-splash' ? null : splashArchetype(pool, base);
  const archetypes = [pairArchetype(base, preferredLane, 0)];
  if (splash) archetypes.push(splash);
  for (const pair of pairs.slice(1)) {
    if (archetypes.length >= 3) break;
    archetypes.push(pairArchetype(pair, preferredLane, archetypes.length));
  }
  return archetypes;
}

function buildSealedDecks(options) {
  const { pool, preferredLane } = options;
  // Sealed opens the entire pool at once. Compare constructed decks for every
  // pair instead of treating an inferred drafting lane as a commitment.
  const pairs = COLOR_PAIRS.map((pair) => ({
    pair,
    depth: pairDepth(pool, pair).score,
    build: buildOne({ ...options, archetype: pairArchetype(pair, preferredLane) })
  })).sort((a, b) => Number(b.build.available) - Number(a.build.available)
    || Number(b.build.score !== null) - Number(a.build.score !== null)
    || (b.build.score ?? 0) - (a.build.score ?? 0)
    || a.build.mana.warnings.length - b.build.mana.warnings.length
    || b.depth - a.depth || a.pair.id.localeCompare(b.pair.id));
  const best = pairs[0];
  if (!best) return [];
  const builds = pairs.map(({ build }, index) => ({
    ...build,
    label: `${build.colors.join('/')} · ${index ? 'ALTERNATIVE' : 'SEALED BUILD'}`,
    description: build.colors.length === 1 ? build.description : `One of ten two-color builds compared from your Sealed pool. ${build.score === null
      ? 'Limited ratings evidence; complete builds are ordered by pool depth and mana requirements.'
      : 'The displayed score combines imported ratings and visible construction adjustments.'}`
  }));
  // Offer a splash only when it actually improves the rated base deck and its
  // source targets are met. A wider pool alone is not evidence for a splash.
  if (best.build.score !== null) {
    const splashes = COLOR_ORDER.filter((color) => !best.pair.colors.includes(color)).map((color) => {
      const colors = orderedColors([...best.pair.colors, color]);
      const [id, name] = THREE_COLOR_NAMES[colors.join('')];
      const archetype = { id, name, colors, baseColors: best.pair.colors, splashColors: [color],
        label: `${best.pair.colors.join('/')} + ${COLOR_WORDS[color].toUpperCase()} SPLASH`,
        description: `A ${best.pair.name} base with a ${COLOR_WORDS[color].toLowerCase()} splash from your Sealed pool. Its modeled source targets are met.` };
      return buildOne({ ...options, archetype });
    }).filter((build) => build.available && build.score !== null && build.score > best.build.score
      && !build.mana.warnings.length && build.mainDeck.some((card) => card.splashBurden > 0))
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    if (splashes.length) builds.splice(1, 0, splashes[0]);
  }
  return builds;
}

function buildPickTwoDecks(options) {
  const { pool, preferredLane } = options;
  const locked = preferredLane?.status === 'locked';
  const preference = preferredLane?.mode === 'stay-open' ? null : preferredLane;
  const plans = inferDeckArchetypes(pool, preference);
  const bases = plans.filter(plan => !plan.splashColors.length);
  if (!bases.length) return [];
  const candidates = [...bases];
  // A deep second color pair may still be two or three spells short.
  // Compare each possible splash for both bases, not just the largest pile.
  if (preferredLane?.mode !== 'lock-no-splash') {
    for (const base of bases.slice(0, locked ? 1 : 2)) {
      for (const color of COLOR_ORDER.filter(color => !base.colors.includes(color))) {
        const splash = splashArchetype(pool, base, color);
        if (splash && !candidates.some(plan => plan.id === splash.id)) candidates.push(splash);
      }
    }
  }
  const builds = candidates.map(archetype => buildOne({ ...options, archetype }));
  const matchesLock = build => locked && build.baseColors.every(color => bases[0].colors.includes(color));
  return orderByMana(builds, matchesLock);
}

function orderByMana(builds, matchesLock = () => false) {
  const shortage = build => Object.entries(build.mana.targets).reduce((total, [color, target]) =>
    total + Math.max(0, target - build.mana.sources[color]), 0);
  // Use the same half-point cost as balanceClanMana for backed gaps.
  // Keep the printed spell score and the actual land warning unchanged.
  const backed = new Set(builds.filter(build => build.mana.utilityBackup || clanBackup(build,
    build.colors.filter(c => build.mana.sources[c] < build.mana.targets[c]))));
  const deficit = b => backed.has(b) ? 0 : shortage(b);
  const adjusted = b => (b.score ?? 0) - (backed.has(b) ? 0.5 * shortage(b) : 0);
  builds.sort((a, b) => Number(b.available) - Number(a.available)
    || Number(matchesLock(b)) - Number(matchesLock(a))
    || Number(b.score !== null) - Number(a.score !== null)
    || deficit(a) - deficit(b)
    || adjusted(b) - adjusted(a)
    || shortage(a) - shortage(b));
  return builds.filter(build => !build.splashColors.length || (build.score !== null
    && build.mainDeck.some(card => card.splashBurden > 0))).map((build, index) => {
    const short = Object.entries(build.mana.targets).filter(([color, target]) => build.mana.sources[color] < target)
      .map(([color, target]) => color + ' ' + build.mana.sources[color] + '/' + target);
    const manaNote = short.length ? 'Short on sources · ' + short.join(' · ') : 'Mana targets met';
    const label = index === 0 && build.available && !short.length
      ? (matchesLock(build) ? 'LOCKED LANE' : build.clan ? 'THREE-COLOR CLAN · MANA TARGETS MET' : 'MANA TARGETS MET')
      : short.length ? 'SHORT · ' + short.join(' · ') : build.label;
    const constructionNotes = backed.has(build) ? [...build.constructionNotes,
      (build.mana.utilityBackup ? build.mana.utilityBackup.searches + ' cards can find basic lands for ' : 'Later fixing helps with ') + short.join(' and ') + '. The build order deducts ' + (0.5 * shortage(build)).toFixed(1)
        + ' for early mana risk. The score compares spells.'] : build.constructionNotes;
    return { ...build, label, manaNote, constructionNotes };
  });
}

function distinctBuilds(builds) {
  const seen = new Set();
  return builds.filter(build => {
    if (!build.available) return true;
    if (build.splashColors.length && !build.mainDeck.some(card => card.splashBurden > 0)) return false;
    // Compare physical lists including basics, independent of tab label,
    // sort order, and printings. Several pairs can converge on one 40.
    const counts = new Map();
    for (const card of [...build.mainDeck, ...build.lands]) {
      const key = normalizeCardName(card.name);
      counts.set(key, (counts.get(key) || 0) + card.quantity);
    }
    const signature = JSON.stringify([...counts].sort(([a], [b]) => a.localeCompare(b)));
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  }).slice(0, 3);
}

function buildLimitedDecks({ pool = [], seventeenLands = [], untapped = [], preferredLane = null, format = null, setCode = null, archetypeCorpus = null }) {
  const options = { pool, seventeenLands, untapped, preferredLane, format, setCode, archetypeCorpus };
  if (pool.filter((card) => !isBasicLand(card)).length < 23) return [];
  if (/sealed/i.test(String(format || ''))) {
    if (pool.some((card) => /^Arena card \d+$/.test(card.name) || !card.typeLine)) return [];
    return distinctBuilds(buildSealedDecks(options));
  }
  if (normalizeFormat(format) === 'pick-two') return distinctBuilds(buildPickTwoDecks(options));
  const archetypes = inferDeckArchetypes(pool, preferredLane);
  if (!isDragonstorm(setCode) || preferredLane?.status === 'locked' || preferredLane?.mode?.startsWith('lock-')) {
    return distinctBuilds(archetypes.map(archetype => buildOne({ ...options, archetype })));
  }

  const clans = supportedClans(pool, manaProfile).filter(c => c.supported === 3).map(({ name, colors }) => ({
    id: name.toLowerCase(), name, colors, baseColors: colors, splashColors: [], clan: true,
    label: colors.join('/') + ' · THREE-COLOR CLAN',
    description: name + ' with all three colors in the main mana base.'
  }));
  // A genuine splash remains available if the clan loses its third
  // color during cuts. Do not offer two definitions of the same build.
  const candidates = archetypes.filter(a => !clans.some(c => c.id === a.id)).concat(clans);
  const builds = candidates.map(archetype => buildOne({ ...options, archetype }))
    .filter(b => !b.clan || b.colors.every(color => b.mainDeck.some(c => manaProfile(c).fixedPips[color])));
  for (const archetype of archetypes) {
    if (archetype.splashColors.length && !builds.some(b => b.id === archetype.id)) {
      builds.push(buildOne({ ...options, archetype }));
    }
  }
  return distinctBuilds(orderByMana(builds));
}

module.exports = {
  ARCHETYPES: COLOR_PAIRS,
  allocateLands,
  buildLimitedDecks,
  canPlay,
  cardRoles,
  excludedCards,
  inferDeckArchetypes,
  landColors,
  lowCurveLandCount
};
