'use strict';

const { planetActivation, trekSynergy } = require('./star-trek.cjs');

const { isDragonstorm, supportedClans, dragonSynergy, powerRemoval, monumentFit, splashOption } = require('./dragonstorm.cjs');

const { normalizeCardName } = require('./csv.cjs');
const { buildArchetypeContext, evaluateArchetypeSignal, normalizeFormat } = require('./archetype-corpus.cjs');
const { supportRoles, scryFilterLand, planRoles, planCounts, pressurePlan, pressureFit, celebrationFit } = require('./deck-plan.cjs');

// The single contextual model's fixed weights. These are product tuning, not
// configuration: nothing outside this module may alter them, so blended scores
// stay reproducible from the imported data and the drafted pool alone.
const PHILOSOPHY = Object.freeze({
  sourceBalance: 55,
  powerPriority: 85,
  stayOpen: 65,
  colorDiscipline: 82,
  curveDiscipline: 75,
  signalSensitivity: 65,
  synergyPriority: 85,
  interactionPriority: 85,
  creaturePreference: 55,
  aggressionPriority: 35,
  controlPriority: 35,
  fixingPriority: 30,
  rarityPriority: 10,
  archetypePriority: 75
});

function clamp(value, minimum = 0, maximum = 100) {
  return Math.min(maximum, Math.max(minimum, value));
}

function rounded(value, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

const DRAFT_COLORS = ['W', 'U', 'B', 'R', 'G'];
const DRAFT_COLOR_PAIRS = Object.freeze([
  { colors: ['W', 'U'], name: 'Azorius' },
  { colors: ['U', 'B'], name: 'Dimir' },
  { colors: ['B', 'R'], name: 'Rakdos' },
  { colors: ['R', 'G'], name: 'Gruul' },
  { colors: ['W', 'G'], name: 'Selesnya' },
  { colors: ['W', 'B'], name: 'Orzhov' },
  { colors: ['U', 'R'], name: 'Izzet' },
  { colors: ['B', 'G'], name: 'Golgari' },
  { colors: ['W', 'R'], name: 'Boros' },
  { colors: ['U', 'G'], name: 'Simic' }
]);

function manaProfile(cardOrManaCost) {
  const card = typeof cardOrManaCost === 'object' && cardOrManaCost ? cardOrManaCost : null;
  const manaCost = typeof cardOrManaCost === 'string' ? cardOrManaCost : card?.manaCost;
  const fixedPips = Object.fromEntries(DRAFT_COLORS.map((color) => [color, 0]));
  const hybridGroups = [];
  const genericPips = [];
  if (card && /\bLand\b/i.test(String(card.typeLine || ''))) {
    const colors = manaFixingColors(card);
    if (colors.length) hybridGroups.push(colors);
    return { manaCost: String(manaCost || ''), colors, fixedColors: [], fixedPips, hybridGroups, genericPips, isLandSource: true };
  }
  const symbols = String(manaCost || '').matchAll(/\{([^}]+)\}|\(([^)]+)\)/g);

  for (const match of symbols) {
    const symbol = match[1] || match[2] || '';
    const colors = [...new Set(symbol.match(/[WUBRG]/g) || [])];
    if (/^2\/[WUBRG]$/.test(symbol)) genericPips.push(colors[0]);
    else if (symbol.includes('/') && colors.length > 1) hybridGroups.push(colors);
    else for (const color of colors) fixedPips[color] += 1;
  }

  const fixedColors = DRAFT_COLORS.filter((color) => fixedPips[color] > 0);
  const colors = [...new Set([...fixedColors, ...hybridGroups.flat(), ...genericPips])];
  return { manaCost: String(manaCost || ''), colors, fixedColors, fixedPips, hybridGroups, genericPips, isLandSource: false };
}

function colorsFromMana(manaCost) {
  return manaProfile(manaCost).colors;
}

function manaValue(manaCost) {
  const symbols = String(manaCost || '').match(/\{([^}]+)\}|\(([^)]+)\)/g) || [];
  return symbols.reduce((total, symbol) => {
    if (/^[{(][XYZ0][})]$/i.test(symbol)) return total;
    const number = Number(symbol.replace(/[^0-9]/g, ''));
    return total + (Number.isFinite(number) && number > 0 ? number : 1);
  }, 0);
}

// Printed mana value is unchanged. The curve uses the cheapest payment
// in the chosen colors, assuming one distinct source for each discount.
function castingValue(card, colors) {
  const discounts = manaProfile(card).genericPips.filter(c => colors.includes(c));
  return manaValue(card.manaCost) - discounts.length;
}

function modeEvidence(card, roles, colors) {
  const reasons = [];
  if (roles.omen) {
    const omen = roles.omen;
    const cheap = manaValue(omen.manaCost) <= 3;
    const detail = omen.name + ' ' + omen.manaCost + ' · ' + (colors ? 'on-color Omen' : 'Omen option while open');
    reasons.push({ score: (cheap ? 3 : 1.5) * (colors ? 1 : 0.5), detail });
  }
  if (colors && manaProfile(card).genericPips.length) {
    const cost = castingValue(card, colors);
    reasons.push({ score: Math.max(-6, Math.min(3, (4 - cost) * 3)),
      detail: 'hybrid · as little as ' + cost + ' mana in ' + colors.join('/') + ' · printed value ' + manaValue(card.manaCost) });
  }
  return reasons;
}

function winRateScore(rate) {
  if (rate === null || rate === undefined) return null;
  return clamp(50 + (rate - 55) * 4);
}

function sampleConfidence(games) {
  if (!games || games <= 0) return 0.35;
  return clamp(Math.log10(games + 1) / 4.5, 0.35, 1);
}

function weightedAverage(parts) {
  const present = parts.filter((part) => part.value !== null && part.value !== undefined && part.weight > 0);
  if (!present.length) return null;
  const weight = present.reduce((total, part) => total + part.weight, 0);
  return present.reduce((total, part) => total + part.value * part.weight, 0) / weight;
}

function poolColorWeights(pool) {
  const weights = Object.fromEntries(DRAFT_COLORS.map((color) => [color, 0]));
  const hybridGroups = [];
  for (const card of pool) {
    if (/\bBasic Land\b/i.test(String(card.typeLine || ''))) continue;
    const profile = manaProfile(card);
    if (profile.fixedColors.length === 1) {
      const color = profile.fixedColors[0];
      weights[color] += 1 + Math.min(0.25, Math.max(0, profile.fixedPips[color] - 1) * 0.25);
    } else if (profile.fixedColors.length > 1) {
      for (const color of profile.fixedColors) weights[color] += 0.75;
    }
    hybridGroups.push(...profile.hybridGroups);
  }
  for (const group of hybridGroups) {
    const strongestWeight = Math.max(...group.map((color) => weights[color]));
    const strongestColors = group.filter((color) => weights[color] === strongestWeight);
    for (const color of strongestColors) weights[color] += 1 / strongestColors.length;
  }
  return weights;
}

function inferColorContext(pool, packNumber = 1, pickNumber = 1, format = null) {
  pool = chosenPool(pool, format);
  const weights = poolColorWeights(pool);
  const ranked = Object.entries(weights)
    .filter(([, weight]) => weight > 0)
    .sort((a, b) => b[1] - a[1] || DRAFT_COLORS.indexOf(a[0]) - DRAFT_COLORS.indexOf(b[0]));
  const topWeight = ranked[0]?.[1] || 0;
  const primaryColors = topWeight >= 2.5
    ? ranked.filter(([, weight]) => weight >= topWeight - 0.35).slice(0, 2).map(([color]) => color)
    : [];
  const secondaryThreshold = Math.max(1.25, topWeight * 0.25);
  const secondaryColors = primaryColors.length
    ? ranked.filter(([color, weight]) => !primaryColors.includes(color) && weight >= secondaryThreshold).slice(0, 2).map(([color]) => color)
    : [];
  const acceptedColors = primaryColors.length
    ? [...primaryColors, ...secondaryColors]
    : ranked.map(([color]) => color);
  const pickIndex = draftProgressIndex(format, packNumber, pickNumber);
  const evidenceConfidence = primaryColors.length ? clamp((topWeight - 2) / 2.5, 0, 1) : 0;
  const depthConfidence = primaryColors.length ? clamp((pool.length - 2) / 5, 0, 1) : 0;
  const timingConfidence = primaryColors.length ? clamp((pickIndex - 3) / 8, 0, 1) : 0;
  const confidence = evidenceConfidence * 0.5 + depthConfidence * 0.3 + timingConfidence * 0.2;

  return {
    weights,
    primaryColors,
    secondaryColors,
    acceptedColors,
    confidence,
    established: primaryColors.length > 0
  };
}

function pairKey(colors) {
  const selected = new Set(colors || []);
  return DRAFT_COLORS.filter((color) => selected.has(color)).join('');
}

function draftProgressIndex(format, packNumber = 1, pickNumber = 1) {
  const pack = Math.max(1, Number(packNumber) || 1);
  const pick = Math.max(1, Number(pickNumber) || 1);
  if (normalizeFormat(format) === 'pick-two') {
    // Pick Two reports seven two-card rounds per pack. This is the ordinal of the
    // first card selected in the current round, keeping timing continuous at 1–42.
    return (pack - 1) * 14 + (pick - 1) * 2 + 1;
  }
  return (pack - 1) * 14 + pick;
}

function cardPlayableInLane(card, colors) {
  const laneColors = new Set(colors || []);
  const profile = manaProfile(card);
  const activation = profile.isLandSource && planetActivation(card);
  const fixedFit = profile.fixedColors.every((color) => laneColors.has(color));
  const hybridFit = profile.hybridGroups.every((group) => group.some((color) => laneColors.has(color)));
  return {
    playable: activation ? laneColors.has(activation) : !profile.colors.length || (fixedFit && hybridFit),
    colorless: !profile.colors.length,
    profile
  };
}

function sourceLaneQuality(card, landsByName, untappedByName) {
  const key = normalizeCardName(card.name);
  const lands = landsByName.get(key);
  const tapped = untappedByName.get(key);
  const rate = weightedAverage([
    { value: lands?.gihWinRate ?? null, weight: 0.55 },
    { value: tapped?.inHandWinRate ?? null, weight: 0.45 }
  ]);
  if (rate === null) return 0.82;
  return clamp(0.78 + (rate - 55) * 0.045, 0.4, 1.28);
}

function rulesTextOf(card) {
  return String(card?.rulesText || '');
}

// Themed archetype names belong to the set they were named for: a Dwarf in
// another set is not a Boros Dwarves signal. Every entry carries its set code
// and only drafts of that set may use it; a set with no entries here keeps
// the plain guild names until its archetypes are named. Rules-text patterns
// are checked against Arena's card text, which keeps ability words such as
// "Repartee —" and lists bare keywords such as "Increment".
const LANE_THEMES = Object.freeze([
  { setCode: 'woe', name: 'Rakdos', label: 'Rakdos Rats', test: card =>
    cardPlayableInLane(card, ['B', 'R']).playable && (creatureSubtypes(card).includes('Rat')
      || /\bRats?\b/.test(rulesTextOf(card) + ' ' + supportRoles(card, 'WOE', face => cardPlayableInLane(face, ['B', 'R']).playable).adventureText)) },
  { setCode: 'hob', name: 'Boros', label: 'Boros Dwarves', test: (card) => creatureSubtypes(card).includes('Dwarf') },
  { setCode: 'hob', name: 'Rakdos', label: 'Rakdos Amass', test: (card) => /\bamass/i.test(rulesTextOf(card)) },
  { setCode: 'hob', name: 'Golgari', label: 'Golgari Ferocious', test: (card) => /\bferocious\b/i.test(rulesTextOf(card)) },
  { setCode: 'hob', name: 'Azorius', label: 'Azorius Recruit', test: (card) => /\brecruit/i.test(rulesTextOf(card)) },
  { setCode: 'hob', name: 'Simic', label: 'Simic Elves', test: (card) => creatureSubtypes(card).includes('Elf') },
  // Secrets of Strixhaven drafts along its five colleges, one per enemy
  // pair, each carrying its own ability word or tribe. The college name is
  // the archetype name here, so no guild word is prepended; the corpus color
  // map knows the college names too.
  { setCode: 'sos', name: 'Orzhov', label: 'Silverquill', test: (card) => /\brepartee\b/i.test(rulesTextOf(card)) },
  {
    // Prismari is the spells deck: Opus payoffs, its Elementals, mana that
    // only pays for instants and sorceries, and "cast a spell this turn" gates.
    setCode: 'sos',
    name: 'Izzet',
    label: 'Prismari',
    test: (card) => /\bopus\b/i.test(rulesTextOf(card))
      || /\bElemental\b/.test(rulesTextOf(card))
      || creatureSubtypes(card).includes('Elemental')
      || /\bspend this mana only to cast (?:an )?instant (?:and|or) sorcery spells?\b/i.test(rulesTextOf(card))
      || /\bcast (?:another )?(?:an )?instant or sorcery spell this turn\b/i.test(rulesTextOf(card))
  },
  { setCode: 'sos', name: 'Boros', label: 'Lorehold', test: (card) => /\b(?:leave|left) your graveyard\b|\bflashback\b/i.test(rulesTextOf(card)) },
  {
    // Quandrix grows: Increment, Fractals, and X costs (any X in a mana cost,
    // whichever way the catalog spells the symbol).
    setCode: 'sos',
    name: 'Simic',
    label: 'Quandrix',
    test: (card) => /\bincrement\b/i.test(rulesTextOf(card))
      || /\bFractal\b|\{X\}/.test(rulesTextOf(card))
      || creatureSubtypes(card).includes('Fractal')
      || /X/.test(String(card?.manaCost || ''))
  },
  {
    setCode: 'sos',
    name: 'Golgari',
    label: 'Witherbloom',
    test: (card) => /\binfusion\b|\bwhenever you gain life\b/i.test(rulesTextOf(card)) || /\bPest\b/.test(rulesTextOf(card)) || creatureSubtypes(card).includes('Pest')
  }
]);

function normalizeSetCode(setCode) {
  return String(setCode || '').trim().toLowerCase();
}

// A lane earns its themed name only when the draft is in the theme's set and
// the drafted pool actually shows the theme: at least two cards carrying the
// tribe or mechanic. A missing or unknown set gets the plain guild name.
function laneThemeLabel(name, colors, pool, setCode = null) {
  const code = normalizeSetCode(setCode);
  const theme = LANE_THEMES.find((entry) => entry.setCode === code && entry.name === name);
  if (theme && (pool || []).filter(theme.test).length >= 2) return theme.label;
  return name || pairKey(colors);
}

// The guild name behind a themed label that belongs to a different set than
// the one given. Anything that is not another set's theme passes through
// unchanged, as does every label when the set is unknown.
function plainLaneName(label, setCode) {
  const code = normalizeSetCode(setCode);
  if (!code) return label;
  const theme = LANE_THEMES.find((entry) => entry.label === label);
  return theme && theme.setCode !== code ? theme.name : label;
}

// Compulsory picks are playable cards, but say nothing about the drafter's
// color choices. Trophy comparisons gain weight as real choices accumulate.
function chosenPool(pool, format) {
  return normalizeFormat(format) === 'pick-two' ? pool.filter(c => !c.forcedPick) : pool;
}

function trophyWeight(format, count) {
  return normalizeFormat(format) === 'pick-two' ? clamp((count - 4) / 20, 0, 1) : 1;
}

// A dual land or a payable hybrid half alone does not commit a second color.
function supportedColors(pool) {
  return new Set(pool.flatMap(card => manaProfile(card).fixedColors));
}

function inferDraftLane({
  pool = [],
  seventeenLands = [],
  untapped = [],
  archetypeCorpus = null,
  setCode = null,
  format = null,
  packNumber = 1,
  pickNumber = 1,
  draftId = null,
  preference = null
} = {}) {
  const fullPool = pool;
  pool = chosenPool(pool, format);
  const weight = trophyWeight(format, pool.length);
  const landsByName = new Map(seventeenLands.map((card) => [card.key || normalizeCardName(card.name), card]));
  const untappedByName = new Map(untapped.map((card) => [card.key || normalizeCardName(card.name), card]));
  const colorDepth = Object.fromEntries(DRAFT_COLORS.map((color) => [color, 0]));
  const pairScores = DRAFT_COLOR_PAIRS.map((pair) => ({ ...pair, score: 0, cards: 0 }));

  for (const card of pool) {
    if (/\bBasic Land\b/i.test(String(card.typeLine || ''))) continue;
    const profile = manaProfile(card);
    if (!profile.colors.length) continue;
    const quality = sourceLaneQuality(card, landsByName, untappedByName);
    const isLand = /\bLand\b/i.test(String(card.typeLine || ''));
    const isHybridOnly = !profile.fixedColors.length && (profile.hybridGroups.length || profile.genericPips.length);
    const identityWeight = isLand ? 0.25 : isHybridOnly ? 0.48 : profile.fixedColors.length > 1 ? 1.55 : 1;

    for (const color of profile.fixedColors) colorDepth[color] += quality * (profile.fixedColors.length > 1 ? 1.2 : 1);
    for (const group of profile.hybridGroups) {
      for (const color of group) colorDepth[color] += quality * (isLand ? 0.12 : 0.22);
    }
    for (const pair of pairScores) {
      if (!cardPlayableInLane(card, pair.colors).playable) continue;
      const discounts = profile.genericPips.filter(c => pair.colors.includes(c)).length;
      pair.score += identityWeight * quality * (profile.genericPips.length ? discounts / profile.genericPips.length : 1);
      pair.cards += 1;
    }
  }

  const pickTwo = normalizeFormat(format) === 'pick-two';
  // Keep the actual pool margin separate. Trophy matches alone should not
  // turn a small lead into a committed Pick Two lane.
  for (const pair of pairScores) pair.poolScore = pair.score;
  // A Pick Two trophy pattern can reinforce a pool leader or break a
  // tie, but cannot displace a stronger pair on its own.
  const lead = Math.max(...pairScores.map(pair => pair.poolScore));
  const corpusContext = weight ? buildArchetypeContext({ pool, corpus: archetypeCorpus, setCode, format, supportedColors: supportedColors(pool) }) : null;
  if (corpusContext?.best?.colors?.length === 2) {
    const corpusKey = pairKey(corpusContext.best.colors);
    const match = pairScores.find((pair) => pairKey(pair.colors) === corpusKey);
    const corpusConfidence = clamp((corpusContext.best.laneStrength - 0.35) / 1.65, 0, 1);
    if (match && (!pickTwo || match.poolScore === lead)) {
      const bonus = pickTwo ? weight * corpusConfidence : 2.4 + corpusConfidence * 1.8;
      match.score += bonus * (corpusContext.influence || 1);
    }
  }

  pairScores.sort((left, right) => right.score - left.score || DRAFT_COLOR_PAIRS.indexOf(left) - DRAFT_COLOR_PAIRS.indexOf(right));
  const top = pairScores[0] || { colors: [], name: 'Open', score: 0, cards: 0 };
  const runnerUp = pairScores[1] || { score: 0 };
  const margin = Math.max(0, top.score - runnerUp.score);
  const pickIndex = draftProgressIndex(format, packNumber, pickNumber);
  const secondColorDepth = Math.min(...top.colors.map((color) => colorDepth[color] || 0));
  const corpusMatches = corpusContext?.best?.colors?.length === 2
    && pairKey(corpusContext.best.colors) === pairKey(top.colors);
  const evidenceConfidence = clamp((pool.length - 2) / 10, 0, 1);
  const marginConfidence = clamp(margin / 2.8, 0, 1);
  const colorConfidence = clamp(secondColorDepth / 2.5, 0, 1);
  const timingConfidence = clamp((pickIndex - 3) / 18, 0, 1);
  const poolMargin = top.poolScore - Math.max(...pairScores.filter(pair => pair !== top).map(pair => pair.poolScore));
  // Require roughly two quality cards of separation. A dominant shared
  // color should not make the second color harder to establish.
  const established = !pickTwo || (pool.length >= 16 && top.cards >= pool.length / 2 && poolMargin >= 2);
  const confidence = clamp(
    evidenceConfidence * 0.27
      + marginConfidence * 0.32
      + colorConfidence * 0.25
      + timingConfidence * 0.16
      + (corpusMatches ? 0.12 * weight : 0),
    0,
    pickTwo ? Math.min(0.95, 0.35 + pool.length / 50, 0.58 + Math.max(0, poolMargin) / 10) : 1
  );
  // Do not let a handful of shared cards turn an early corpus match into
  // a lane (and off-lane penalties) before the pool supports both colors.
  const supported = (!pickTwo || poolMargin >= 0.6) && pool.length >= 6 && secondColorDepth > 0 && confidence >= 0.55;
  const automaticStatus = supported && established && pool.length >= 9 && top.score >= 5 && confidence >= 0.6
    ? 'committed'
    : (supported && top.score >= 2.25 ? 'leaning' : 'open');
  const automatic = {
    status: automaticStatus,
    label: laneThemeLabel(top.name, top.colors, pool, setCode),
    archetype: top.name,
    colors: top.colors,
    confidence: rounded(confidence * 100, 0),
    score: rounded(top.score),
    margin: rounded(margin),
    evidence: {
      colorDepth: Object.fromEntries(Object.entries(colorDepth).map(([color, value]) => [color, rounded(value)])),
      ...(pickTwo && { forcedCards: fullPool.length - pool.length, trophyWeight: rounded(weight, 2) }),
      corpusMatch: corpusMatches ? corpusContext.best.name : null,
      runnerUp: pairScores[1]?.name || null
    }
  };

  if (isDragonstorm(setCode) && !pickTwo && pool.length >= 6) {
    const [clan, next] = supportedClans(pool, manaProfile, card => sourceLaneQuality(card, landsByName, untappedByName));
    if (clan && clan.supported === 3 && clan.score >= top.poolScore && (!next || clan.score - next.score >= 1)) {
      const base = pairScores.find(pair => pair.colors.every(c => clan.colors.includes(c)));
      const committed = pool.length >= 10 && clan.fixing >= 2 && clan.third >= 2;
      Object.assign(automatic, {
        baseColors: base.colors, baseLabel: base.name, colors: clan.colors, label: clan.name, archetype: clan.name,
        status: committed ? 'committed' : 'leaning', score: rounded(clan.score),
        margin: rounded(clan.score - (next?.score ?? top.poolScore)),
        confidence: Math.min(committed ? 95 : 68, 40 + clan.fixing * 8 + clan.third * 6 + clan.anchors * 4),
        evidence: { colorDepth: automatic.evidence.colorDepth, fixing: clan.fixing, anchors: clan.anchors, runnerUp: next?.name || top.name }
      });
    }
  }

  const activePreference = preference
    && (!preference.draftId || !draftId || String(preference.draftId) === String(draftId))
    ? preference
    : null;
  const mode = ['lock-no-splash', 'lock-splash', 'stay-open'].includes(activePreference?.mode)
    ? activePreference.mode
    : 'auto';
  if (mode === 'stay-open') {
    return { ...automatic, status: 'open', mode, manual: true, splashPolicy: 'open', automatic };
  }
  if (mode === 'lock-no-splash' || mode === 'lock-splash') {
    const colors = activePreference.colors?.length === 2 ? activePreference.colors : automatic.baseColors || automatic.colors;
    const archetype = DRAFT_COLOR_PAIRS.find((pair) => pairKey(pair.colors) === pairKey(colors))?.name || automatic.archetype;
    return {
      ...automatic,
      baseLabel: null, baseColors: null,
      status: 'locked',
      mode,
      manual: true,
      colors,
      archetype,
      label: plainLaneName(activePreference.label, setCode) || laneThemeLabel(archetype, colors, pool, setCode),
      splashPolicy: mode === 'lock-splash' ? 'open' : 'none',
      automatic
    };
  }
  return { ...automatic, mode: 'auto', manual: false, splashPolicy: 'automatic', automatic };
}

function evaluateDraftLaneFit(card, lane, dataScore = null, rarity = null) {
  if (!lane || lane.status === 'open' || !lane.colors?.length) {
    return { classification: 'open', score: 0, tier: 0, playable: true, splashable: false, bombOverride: false, detail: null };
  }
  const fit = cardPlayableInLane(card, lane.colors);
  const strength = clamp((lane.confidence || 0) / 100, 0.35, 1);
  const activation = fit.profile.isLandSource && planetActivation(card);
  if (activation) {
    const penalty = lane.status === 'leaning' ? -5 : -18;
    return { classification: fit.playable ? 'on-lane' : 'off-lane', score: fit.playable ? 0 : penalty,
      tier: fit.playable || lane.status === 'leaning' ? 0 : 2, playable: fit.playable,
      splashable: false, bombOverride: false, detail: 'colorless land · activation needs ' + activation };
  }
  if (fit.colorless) {
    return { classification: 'colorless', score: 0, tier: 0, playable: true, splashable: false, bombOverride: false, detail: null };
  }
  if (fit.profile.isLandSource) {
    const laneColors = fit.profile.colors.filter((color) => lane.colors.includes(color));
    const extraColors = fit.profile.colors.filter((color) => !lane.colors.includes(color));
    if (laneColors.length && extraColors.length) {
      const noSplash = lane.mode === 'lock-no-splash';
      return {
        classification: 'partial-land',
        score: noSplash ? -6 : -2,
        tier: noSplash ? 1 : 0,
        playable: true,
        splashable: !noSplash,
        bombOverride: false,
        detail: noSplash
          ? `only the ${laneColors.join('/')} half supports ${lane.label} · ${extraColors.join('/')} is outside the no-splash plan`
          : `only the ${laneColors.join('/')} half supports ${lane.label}`
      };
    }
  }
  if (fit.playable) {
    const score = lane.status === 'locked' ? 4 : lane.status === 'committed' ? 3 * strength : 1.5 * strength;
    return {
      classification: 'on-lane', score, tier: 0, playable: true, splashable: false, bombOverride: false,
      detail: 'fits the current lane'
    };
  }

  const offLanePips = fit.profile.fixedColors
    .filter((color) => !lane.colors.includes(color))
    .reduce((total, color) => total + fit.profile.fixedPips[color], 0);
  const splashable = fit.profile.fixedColors.length === 1 && offLanePips === 1 && fit.profile.hybridGroups.length === 0;
  const normalizedRarity = String(rarity || '').toLowerCase();
  const bombOverride = (['rare', 'mythic', 'mythic rare'].includes(normalizedRarity) && dataScore >= 76) || dataScore >= 84;
  if (bombOverride) {
    return {
      classification: 'bomb-exception', score: -6 * strength, tier: 0, playable: false, splashable, bombOverride: true,
      detail: `off-lane bomb exception for ${lane.label}`
    };
  }
  if (lane.status === 'leaning') {
    return {
      classification: 'off-lane', score: -3 * strength, tier: 0, playable: false, splashable, bombOverride: false,
      detail: `outside the emerging ${lane.label} lane`
    };
  }
  if (lane.mode === 'lock-splash' && splashable && dataScore >= 60) {
    return {
      classification: 'splash', score: -12, tier: 0, playable: false, splashable: true, bombOverride: false,
      detail: `possible ${lane.label} splash`
    };
  }
  const penalty = lane.mode === 'lock-no-splash' ? -28 : lane.mode === 'lock-splash' ? -24 : -20 * strength;
  return {
    classification: 'off-lane', score: penalty, tier: 2, playable: false, splashable, bombOverride: false,
    detail: lane.mode === 'lock-no-splash' ? `excluded by ${lane.label} · no splash` : `outside committed ${lane.label}`
  };
}

function evaluateColorFit(card, context) {
  const profile = manaProfile(card);
  if (!profile.colors.length) {
    return { score: 72, classification: 'colorless', reason: 'colorless', colors: [], newColors: [] };
  }
  if (!context.established) {
    const isHybrid = profile.hybridGroups.length > 0 || profile.genericPips.length > 0;
    const score = profile.fixedColors.length <= 1 && (profile.colors.length === 1 || isHybrid) ? 64 : 34;
    return { score, classification: 'open', reason: 'draft still open', colors: profile.colors, newColors: [] };
  }

  const accepted = new Set(context.acceptedColors);
  const newFixedColors = profile.fixedColors.filter((color) => !accepted.has(color));
  const unsupportedHybridGroups = profile.hybridGroups.filter((group) => !group.some((color) => accepted.has(color)));
  const newHybridColors = unsupportedHybridGroups.flat();
  const newColors = [...new Set([...newFixedColors, ...newHybridColors])];
  const matchedColors = profile.colors.filter((color) => accepted.has(color));

  if (newColors.length) {
    const partial = matchedColors.length > 0;
    return {
      score: partial ? 28 : (profile.colors.length === 1 ? 10 : 8),
      classification: partial ? 'splash' : 'new-color',
      reason: partial ? `adds ${newColors.join('/')} to the current plan`
        : newColors.some(color => context.weights?.[color] > 0) ? `${newColors.join('/')} outside current colors`
        : `new color ${newColors.join('/')}`,
      colors: profile.colors,
      newColors
    };
  }

  if (profile.genericPips.length) {
    return { score: 68 + 7 * matchedColors.length, classification: 'hybrid-fit',
      reason: 'hybrid · remaining symbols payable with generic mana', colors: profile.colors, newColors: [] };
  }
  if (profile.hybridGroups.length) {
    const matchedPrimary = matchedColors.some((color) => context.primaryColors.includes(color));
    return {
      score: matchedPrimary ? 90 : 86,
      classification: 'hybrid-fit',
      reason: `hybrid fits ${matchedColors.join('/')} plan`,
      colors: profile.colors,
      newColors: []
    };
  }
  if (profile.fixedColors.length === 1 && context.primaryColors.includes(profile.fixedColors[0])) {
    return {
      score: 94,
      classification: 'primary',
      reason: `fits primary ${profile.fixedColors[0]}`,
      colors: profile.colors,
      newColors: []
    };
  }
  if (profile.fixedColors.length === 1 && context.secondaryColors.includes(profile.fixedColors[0])) {
    return {
      score: 86,
      classification: 'secondary',
      reason: `fits ${profile.fixedColors[0]} secondary`,
      colors: profile.colors,
      newColors: []
    };
  }
  return {
    score: 82,
    classification: 'plan-fit',
    reason: `fits ${profile.fixedColors.join('/')} plan`,
    colors: profile.colors,
    newColors: []
  };
}

function flexibilityScore(card, colorFit = null, context = null) {
  if (/\bBasic Land\b/i.test(String(card.typeLine || ''))) return 0;
  const profile = manaProfile(card);
  const colors = profile.colors;
  if (!colors.length) return 96;
  if (profile.genericPips.length && !profile.fixedColors.length) return 78;
  if (context?.confidence >= 0.35 && colorFit?.classification === 'new-color') return 24;
  if (context?.confidence >= 0.35 && colorFit?.classification === 'splash') return 38;
  if (profile.hybridGroups.length && colorFit?.classification === 'hybrid-fit') {
    const accepted = new Set(context?.acceptedColors || []);
    return profile.colors.every((color) => accepted.has(color)) ? 88 : 76;
  }
  if (colors.length === 1) {
    const pips = profile.fixedPips[colors[0]] || 1;
    return pips <= 1 ? 76 : 57;
  }
  return 24;
}

function singularSubtype(value) {
  const irregular = { Dwarves: 'Dwarf', Elves: 'Elf', Wolves: 'Wolf' };
  if (irregular[value]) return irregular[value];
  if (/ies$/.test(value)) return `${value.slice(0, -3)}y`;
  if (/s$/.test(value)) return value.slice(0, -1);
  return value;
}

function creatureSubtypes(card) {
  if (!/\bCreature\b/i.test(String(card.typeLine || ''))) return [];
  const subtypeText = String(card.typeLine || '').split(/—|-/).slice(1).join(' ');
  return subtypeText.match(/[A-Za-z][A-Za-z'’-]*/g) || [];
}

function draftThemeTags(card) {
  const tags = [];
  for (const match of String(card.rulesText || '').matchAll(/(?:^|\n)([A-Z][A-Za-z'’ -]{2,24})\s+—/g)) {
    tags.push(match[1].trim());
  }
  return [...new Set(tags)];
}

function ferociousEnablerWeight(card) {
  const rulesText = String(card.rulesText || '');
  const power = Number(card.printedPower);
  const isFerociousPayoff = draftThemeTags(card).includes('Ferocious');
  if (/\bCreature\b/i.test(String(card.typeLine || '')) && Number.isFinite(power) && power >= 4) return 1;
  if (/\bamass\b[^.]*\b(?:4|5|6|7|8|9|\d{2,})\b/i.test(rulesText)) return 0.75;
  if (/\bcreate\b[^.]*\b(?:4|5|6|7|8|9)\/\d+\b/i.test(rulesText)) return 1;
  if (!isFerociousPayoff && /\bput (?:two|three|four|[2-9]) \+1\/\+1 counters\b/i.test(rulesText)) return 0.5;
  if (!isFerociousPayoff && /\bgets? \+(?:2|3|4|5|6|7|8|9)\/\+\d+\b/i.test(rulesText)) return 0.5;
  return 0;
}

function themeSupport(tag, pool) {
  if (tag !== 'Ferocious') return { score: 0, count: 0 };
  const enablers = pool.map((card) => ferociousEnablerWeight(card)).filter((weight) => weight > 0);
  return { score: Math.min(3, enablers.reduce((total, weight) => total + weight, 0) * 1.2), count: enablers.length };
}

function createsEquipmentToken(card) {
  return /\bcreate\b[^.]*\bEquipment artifact token\b/i.test(String(card.rulesText || ''));
}

function explicitSubtypeRequirements(rulesText) {
  // Role replacement reminder text describes a conflict, not a payoff.
  const text = String(rulesText || '').replace(/\(If you control another Role on it,[^)]*\)/gi, '');
  const ignored = new Set(['Artifact', 'Card', 'Creature', 'Land', 'Permanent', 'Spell', 'Token']);
  const found = new Map();
  const add = (subtype, kind, detail) => {
    const normalized = singularSubtype(subtype);
    if (!normalized || ignored.has(normalized)) return;
    const previous = found.get(normalized);
    if (!previous || kind === 'hard') found.set(normalized, { subtype: normalized, kind, detail });
  };

  for (const match of text.matchAll(/attach[^.]*target\s+([A-Z][A-Za-z'’-]+)\s+you control/g)) {
    add(match[1], 'hard', 'for its attach trigger');
  }
  for (const match of text.matchAll(/\b(?:if|while) you control (?:a|an)\s+([A-Z][A-Za-z'’-]+)/g)) {
    add(match[1], 'soft', 'for its control requirement');
  }
  for (const match of text.matchAll(/\b([A-Z][A-Za-z'’-]+(?:s|ves))\s+you control/g)) {
    add(match[1], 'soft', 'for its typal payoff');
  }
  for (const match of text.matchAll(/\b(?:another|each)\s+([A-Z][A-Za-z'’-]+)/g)) {
    // A spell with a base effect and an additional bonus still works at
    // zero. For example, Spell Stutter already taxes the opponent two mana.
    const optional = /an additional [^.\n]* for $/i.test(text.slice(0, match.index));
    add(match[1], optional ? 'bonus' : 'soft', optional ? 'for the extra effect' : 'for its typal payoff');
    if (/^ tokens?\b/.test(text.slice(match.index + match[0].length))) {
      const requirement = found.get(singularSubtype(match[1]));
      if (requirement?.kind === 'soft') requirement.tokenOnly = true;
    }
  }
  for (const match of text.matchAll(/\b(?:[Ww]henever an? |[Tt]arget attacking )([A-Z][A-Za-z'’-]+) you control\b/g)) {
    add(match[1], 'soft', 'for its combat ability');
  }
  for (const match of text.matchAll(/\bif you controlled an? ([A-Z][A-Za-z'’-]+) as you cast this spell/g)) {
    add(match[1], 'bonus', 'for the extra effect');
  }
  if (/\bEquip abilities? you activate\b/i.test(text)) {
    add('Equipment', 'soft', 'for its equip payoff');
  }
  return [...found.values()];
}

// A granted group ability can already apply to the creature granting it
// (e.g. Goddric's Celebration). Do not assume the condition is always met.
function selfSupportsPayoff(card, requirement) {
  if (requirement.kind !== 'soft') return false;
  const text = String(card.rulesText || '');
  const type = requirement.subtype;
  if (!text.includes(`${type}s you control`) || text.includes(`another ${type}`) || text.includes(`Other ${type}s`)) return false;
  const subjects = new Set([card.name, card.name?.split(',')[0], 'this creature']);
  for (const match of text.matchAll(/\b(is|becomes) an? ([A-Z][A-Za-z'’-]+) with\b/g)) {
    if (match[2] !== type) continue;
    const before = text.slice(0, match.index).trimEnd();
    if ([...subjects].some(subject => subject && before.endsWith(subject))) return true;
  }
  return false;
}

// Count producers once per physical card. An Officer creature is not
// itself an Officer token, and an opponent's tokens are not our material.
function tokenSubtypes(card) {
  const tokens = new Set();
  const text = (card.rulesText || '') + '\n' + (card.roles?.adventureText || '');
  for (const match of text.matchAll(/\b[Cc]reate\s+([^.;\n]*?)\bcreature tokens?\b/g)) {
    if (/\bopponents?\s*$/i.test(text.slice(0, match.index))) continue;
    for (const name of match[1].match(/\b[A-Z][a-z][\w'’-]*\b/g) || []) tokens.add(name);
  }
  return tokens;
}

// Count actual artifact creatures and explicit token makers. A Food,
// Equipment or unstationed Spacecraft isn't a creature by default.
function artifactBody(card) {
  return /\bArtifact Creature\b/i.test(card.typeLine || '')
    || /\bcreate\b[^.\n]*\bartifact creature tokens?\b/i.test(card.rulesText || '');
}

function artifactPayoff(card) {
  return /\bartifact creatures you control (?:get \+|have |gain |can't be blocked)/i.test(card.rulesText || '');
}

function withSupport(card, setCode, colors) {
  if (card.roles?.adventureText !== undefined) return card;
  const playable = colors || manaProfile(card).fixedColors;
  const roles = planRoles({ ...card, manaValue: card.castingValue ?? manaValue(card.manaCost) }, setCode, face => (isDragonstorm(setCode) && !colors) || cardPlayableInLane(face, playable).playable, colors);
  return { ...card, roles: { ...roles, artifactBody: artifactBody(card), artifactPayoff: artifactPayoff(card) } };
}

function countSupport(pool, predicate) {
  return pool.reduce((n, c) => n + (predicate(c.roles) ? Number(c.quantity) || 1 : 0), 0);
}

function analyzePoolSynergy(card, pool, { setCode, colors } = {}) {
  card = withSupport(card, setCode, colors);
  if (pool.some(entry => entry.roles?.adventureText === undefined)) pool = pool.map(entry => withSupport(entry, setCode, colors));
  const tokenCounts = new Map();
  const payoff = artifactPayoff(card);
  const body = artifactBody(card);
  let bodies = 0;
  let payoffs = 0;
  const produced = tokenSubtypes(card);
  const counts = new Map();
  for (const poolCard of pool) {
    if (payoff && artifactBody(poolCard)) bodies += Number(poolCard.quantity) || 1;
    if (body && artifactPayoff(poolCard)) payoffs += Number(poolCard.quantity) || 1;
    const tokens = tokenSubtypes(poolCard);
    const copies = Number(poolCard.quantity) || 1;
    for (const type of tokens) tokenCounts.set(type, (tokenCounts.get(type) || 0) + copies);
    for (const subtype of new Set([...creatureSubtypes(poolCard), ...tokens])) counts.set(subtype, (counts.get(subtype) || 0) + copies);
    if (/\bEquipment\b/i.test(String(poolCard.typeLine || '')) || createsEquipmentToken(poolCard)) {
      counts.set('Equipment', (counts.get('Equipment') || 0) + copies);
    }
  }

  const requirements = explicitSubtypeRequirements(card.rulesText);
  const reasons = [];
  let score = 0;
  let hardMissing = false;
  const add = (points, detail) => {
    if (!points) return;
    score += points;
    reasons.push({ score: points, detail });
  };
  const countRole = predicate => countSupport(pool, predicate);
  const cards = n => n + (n === 1 ? ' card' : ' cards');
  const r = card.roles;
  dragonSynergy(r, countRole, add);
  trekSynergy(r, pool, countRole, add);
  if (r.needsOutlet) {
    const outlets = countRole(p => p.enchantmentOutlet);
    add(Math.min(2, 3 * outlets - 9), cards(outlets) + ' can put this enchantment in the graveyard');
  }
  if (r.enchantmentOutlet && countRole(p => p.needsOutlet)) add(2, 'can trigger a drafted draw enchantment');
  if (r.upkeepCost) {
    const fuel = countRole(p => p.fodder) + Number(r.playableAdventure && r.fodder);
    add(Math.min(0, fuel - 5) * 1.5, cards(fuel) + ' can supply the upkeep sacrifice');
  }
  if (r.teamAttack) {
    const makers = countRole(p => p.creatureToken);
    add(Math.min(3, makers), cards(makers) + ' can make extra attackers');
  }
  if (r.creatureToken && countRole(p => p.teamAttack)) add(1, 'adds a body for a team attack bonus');
  if (r.dies) {
    const outlets = countRole(p => p.selfSacrifice || p.outlet);
    add(Math.min(3, outlets), cards(outlets) + ' can sacrifice creatures');
    if (r.tokenDeaths) {
      const makers = countRole(p => p.creatureToken);
      add(Math.min(3, makers * 0.5), makers + ' token maker' + (makers === 1 ? '' : 's') + ' · token deaths count');
    }
  }
  if (r.selfSacrifice || r.outlet) {
    const payoffs = countRole(p => p.dies);
    add(Math.min(3, payoffs), payoffs + ' creature death payoff' + (payoffs === 1 ? '' : 's'));
  }
  if (bodies >= 2) {
    const bonus = Math.min(8, bodies - 1);
    score += bonus;
    reasons.push({ score: bonus, detail: `${bodies} other artifact creature sources in pool` });
  }
  if (payoffs) {
    const bonus = Math.min(3, payoffs);
    score += bonus;
    reasons.push({ score: bonus, detail: `supports ${payoffs} artifact creature payoff${payoffs === 1 ? '' : 's'} in pool` });
  }
  for (const requirement of requirements) {
    if ((r.dragonologist || r.globe) && requirement.subtype === 'Dragon') continue;
    const count = (requirement.tokenOnly ? tokenCounts : counts).get(requirement.subtype) || 0;
    if (requirement.kind === 'soft' && produced.has(requirement.subtype)) {
      score += 1.5;
      reasons.push({ score: 1.5, detail: 'creates its own ' + requirement.subtype + ' tokens' });
      if (!count) continue;
    }
    if (!count) {
      if (requirement.kind === 'bonus' || selfSupportsPayoff(card, requirement)) continue;
      const penalty = requirement.kind === 'hard' ? -20 : -7;
      score += penalty;
      hardMissing ||= requirement.kind === 'hard';
      reasons.push({ score: penalty, detail: `no ${requirement.subtype} ${requirement.detail}` });
    } else {
      const bonus = requirement.kind === 'hard' ? Math.min(4, 1.5 + count)
        : requirement.kind === 'bonus' ? Math.min(3, count) : Math.min(6, count * 1.5);
      score += bonus;
      const material = requirement.subtype + (requirement.tokenOnly ? ' token source' : tokenCounts.has(requirement.subtype) ? ' source' : '');
      reasons.push({ score: bonus, detail: `${count} ${material}${count === 1 ? '' : 's'} ${requirement.detail}` });
    }
  }

  const candidateTraits = new Set(creatureSubtypes(card));
  if (/\bEquipment\b/i.test(String(card.typeLine || ''))) candidateTraits.add('Equipment');
  if (createsEquipmentToken(card)) candidateTraits.add('Equipment');
  const reciprocal = new Map();
  for (const poolCard of pool) {
    for (const requirement of explicitSubtypeRequirements(poolCard.rulesText)) {
      if (!produced.has(requirement.subtype) && (requirement.tokenOnly || !candidateTraits.has(requirement.subtype))) continue;
      const key = `${requirement.subtype}:${requirement.kind}`;
      const previous = reciprocal.get(key) || { ...requirement, count: 0 };
      previous.count += Number(poolCard.quantity) || 1;
      reciprocal.set(key, previous);
    }
  }
  for (const support of reciprocal.values()) {
    const bonus = Math.min(6, support.count * (support.kind === 'hard' ? 2.5 : 1.5));
    score += bonus;
    reasons.push({
      score: bonus,
      detail: `supports ${support.count} ${support.subtype} payoff${support.count === 1 ? '' : 's'} in pool`
    });
  }
  if (createsEquipmentToken(card) && /\bDouble strike\b/i.test(String(card.rulesText || ''))) {
    score += 3;
    reasons.push({ score: 3, detail: 'self-contained double-strike Equipment package' });
  }
  for (const tag of draftThemeTags(card)) {
    const support = themeSupport(tag, pool);
    if (!support.score) continue;
    score += support.score;
    reasons.push({ score: support.score, detail: `${support.count} ${tag} enabler${support.count === 1 ? '' : 's'} in pool` });
  }
  // Team buffs, death triggers and subtype payoffs can all reference the
  // very same tokens. Keep the combined support bounded and inspectable.
  if (score > 8) {
    reasons.push({ score: 8 - score, detail: 'overlapping synergy bonuses', cap: true });
    score = 8;
  }
  return { score, reasons, requirements, hardMissing };
}

function archetypeSignalDetail(archetype) {
  return archetype?.detail || `${archetype?.archetype || 'Supported lane'} corpus signal`;
}

// Count draw spells that replenish the hand. Cantrips, repeatable activated
// abilities and incidental draw on a creature still occupy different slots.
function drawSpell(card) {
  if (!/\b(?:Instant|Sorcery)\b/i.test(card.typeLine || '') || /\bCreature\b/i.test(card.typeLine || '')) return false;
  const text = card.rulesText || '';
  // A rummage spell doesn't replenish the hand. Token makers that
  // draw then discard still occupy a board-development and draw slot.
  if (/\bdiscard (?:a|one|two|three|your hand)\b/i.test(text)
      && !/\bcreate\b[^.]*\bcreature tokens?\b/i.test(text)) return false;
  return /(?:^|[.\n•—,]\s*|\b(?:and|then|you) )draw (?:two|three|four|five|six|seven|[2-9]|\d{2,}) cards\b/i.test(text)
    || /\btarget player draws? (?:two|three|four|five|six|seven|[2-9]) cards\b/i.test(text);
}

function curveProfile(pool) {
  const profile = { spells: 0, mana: 0, early: 0, finishers: 0, expensive: 0, draw: 0, costlyDraw: 0, creatures: {} };
  for (const card of pool) {
    if (/\bLand\b/i.test(card.typeLine || '')) continue;
    const copies = Math.max(1, Number(card.quantity) || 1);
    const value = card.castingValue ?? manaValue(card.manaCost);
    if (drawSpell(card)) {
      profile.draw += copies;
      if (value >= 4) profile.costlyDraw += copies;
    }
    if (!value || /[{(]X[})]/i.test(card.manaCost)) continue;
    profile.mana += value * copies;
    profile.spells += copies;
    if (value >= 5) profile.expensive += copies;
    if (!/\bCreature\b/i.test(card.typeLine || '')) continue;
    const bucket = Math.min(6, value);
    profile.creatures[bucket] = (profile.creatures[bucket] || 0) + copies;
    if (value <= 3) profile.early += copies;
    if (value >= 5 && !/\bdefender\b/i.test(card.rulesText || '')) profile.finishers += copies;
  }
  return profile;
}

// Shared by pack scoring and deck selection. A late curve gap can move a
// playable threat ahead of a slightly better cheap card, never rescue a blank.
function curvePressure(card, profile, dataScore, { timing = 1, playable = true, premium = false } = {}) {
  const value = card.castingValue ?? manaValue(card.manaCost);
  const empty = { score: 0, detail: null };
  if (!playable || premium || !value || /\bLand\b/i.test(card.typeLine || '') || /[{(]X[})]/i.test(card.manaCost)) return empty;
  const { draw, early, finishers, expensive, spells, mana } = profile;
  const creature = /\bCreature\b/i.test(card.typeLine || '');
  const reasons = [];
  let score = 0;
  if (drawSpell(card) && draw >= 2) {
    const crowded = value >= 4 && profile.costlyDraw >= 2;
    score -= Math.min(14, 4 + (draw - 2) * 3 + (crowded ? 5 : 0));
    reasons.push(`${draw} multi-card draw spells already available`);
  }
  if (value >= 5 && (expensive >= 4 || (creature && finishers >= 3))) {
    const cheapOmen = card.roles?.omen && manaValue(card.roles.omen.manaCost) <= 3;
    score -= Math.min(10, Math.max((expensive - 3) * 2, creature ? (finishers - 2) * 2 : 0)) * (cheapOmen ? 0.5 : 1);
    reasons.push(`${expensive} spells already cost 5+ mana`);
  } else if (creature && value >= 5 && value <= 6 && dataScore >= 40 &&
      !/\bdefender\b/i.test(card.rulesText || '') && early >= 6 && finishers <= 1 && mana <= 3.25 * spells) {
    score += (finishers ? 4 : 7) * (expensive >= 3 ? 0.5 : 1);
    reasons.push(`fills the top end · ${early} early creatures · ${finishers} finisher${finishers === 1 ? '' : 's'}`);
  }
  return { score: score * timing, detail: reasons.join(' · ') || null };
}

function curveScore(card, profile) {
  const value = card.castingValue ?? manaValue(card.manaCost);
  if (!value || /[{(]X[})]/i.test(card.manaCost)) return 50;
  const isCreature = /\bCreature\b/i.test(String(card.typeLine || ''));
  if (!isCreature) return 50;
  const target = { 1: 2, 2: 5, 3: 5, 4: 4, 5: 3, 6: 2 };
  const bucket = Math.min(6, value);
  const current = profile.creatures[bucket] || 0;
  const need = target[bucket] ?? 2;
  if (current === 0) return 82;
  return clamp(78 - (current / need) * 48, 22, 78);
}

function creatureCurveReason(card, delta) {
  const value = card.castingValue ?? manaValue(card.manaCost);
  if (!value || !/\bCreature\b/i.test(card.typeLine || '')) return null;
  const cost = value >= 6 ? '6+' : value;
  return delta > 0 ? `room for a ${cost}-mana creature` : `crowded at ${cost} mana`;
}

function duplicateAdjustment(card, pool, role = {}) {
  if (/\bLand\b/i.test(String(card.typeLine || ''))) {
    return { score: 0, existingCopies: 0, candidateCopy: 1, detail: null };
  }
  const key = normalizeCardName(card.name);
  const existingCopies = pool.reduce((total, poolCard) => {
    if (normalizeCardName(poolCard.name) !== key) return total;
    return total + Math.max(1, Number(poolCard.quantity) || 1);
  }, 0);
  const candidateCopy = existingCopies + 1;
  if (!existingCopies) return { score: 0, existingCopies, candidateCopy, detail: null };

  if (/\bLegendary\b/i.test(String(card.typeLine || ''))) {
    const score = existingCopies === 1 ? -3.5 : -22 - (existingCopies - 2) * 8;
    return {
      score,
      existingCopies,
      candidateCopy,
      detail: candidateCopy === 2
        ? 'second legendary copy carries legend-rule risk'
        : candidateCopy === 3
          ? 'third legendary copy is unlikely to make the 40-card deck'
          : `${candidateCopy}th legendary copy is unlikely to make the 40-card deck`
    };
  }

  if (role.kind === 'premium-removal') {
    return { score: 0, existingCopies, candidateCopy, detail: null };
  }
  const value = card.castingValue ?? manaValue(card.manaCost);
  if (value >= 4 && drawSpell(card)) {
    const score = value === 4 ? (candidateCopy === 2 ? -2 : candidateCopy === 3 ? -9 : -20)
      : (candidateCopy === 2 ? -5 : candidateCopy === 3 ? -14 : -25);
    return { score, existingCopies, candidateCopy, sideboard: candidateCopy >= 4,
      detail: `copy ${candidateCopy} of a ${value}-mana draw spell · ${existingCopies} already available` };
  }
  if (value >= 5 && /\bCreature\b/i.test(card.typeLine || '')) {
    return { score: -Math.min(18, 2 + 5 * (existingCopies - 1)), existingCopies, candidateCopy,
      detail: `copy ${candidateCopy} of a ${value}-mana creature` };
  }
  if (existingCopies === 1) {
    return { score: -0.75, existingCopies, candidateCopy, detail: 'second copy slightly reduces deck diversity' };
  }
  const score = -(existingCopies - 1) * 1.5;
  return {
    score,
    existingCopies,
    candidateCopy,
    detail: `${candidateCopy}${candidateCopy === 3 ? 'rd' : 'th'} copy adds diminishing returns`
  };
}

function urgencyScore(seventeenLands, untapped) {
  const lastSeen = weightedAverage([
    { value: seventeenLands?.alsa ?? null, weight: 1 },
    { value: untapped?.avgLastOffered ?? null, weight: 1 }
  ]);
  if (lastSeen === null) return 50;
  return clamp(88 - (lastSeen - 1) * 7.5, 18, 88);
}

function roleAdjustment(card, pool) {
  const type = String(card.typeLine || '');
  if (!/Creature/i.test(type)) return 0;
  const creatureCount = pool.filter((entry) => /Creature/i.test(String(entry.typeLine || ''))).length;
  const need = clamp((15 - creatureCount) / 15, 0, 1);
  return ((PHILOSOPHY.creaturePreference - 50) / 50) * need * 4;
}

function analyzeCardRole(card) {
  const text = String(card.rulesText || '').replace(/\s+/g, ' ').trim();
  const hasAdditionalCost = /as an additional cost|costs? .+ less to cast if/i.test(text);
  if (!hasAdditionalCost && /\b(?:Destroy|Exile) target creature\./i.test(text)) {
    return { score: 6, kind: 'premium-removal', detail: 'premium unconditional removal' };
  }
  if (powerRemoval(text)) {
    return { score: 2, kind: 'conditional-removal', detail: 'needs a creature in play to deal damage' };
  }
  if (/creature card from your graveyard.*deals damage equal to that card['’]s power to target creature/i.test(text)) {
    return { score: 2, kind: 'conditional-removal', detail: 'damage needs a creature card in the graveyard' };
  }
  if (/enchanted creature gets -[4-9]\/-?0 and loses all abilities/i.test(text)) {
    return { score: 2, kind: 'conditional-removal', detail: 'reduces power and removes abilities' };
  }
  const damage = Number(text.match(/\bdeals? (\d+) damage to target creature/i)?.[1]);
  if (Number.isFinite(damage) && damage >= 5) return { score: 3, kind: 'strong-removal', detail: 'high-damage removal' };
  if (!hasAdditionalCost && /\b(?:Destroy|Exile) target (?:tapped |attacking |blocking )?creature\b/i.test(text)) {
    return { score: 2, kind: 'conditional-removal', detail: 'reliable interaction' };
  }
  if (Number.isFinite(damage) && damage >= 3) return { score: 1.5, kind: 'damage-removal', detail: 'efficient interaction' };
  if (/\btarget creature (?:an opponent controls )?gets -\d+\/-[2-9]\b/i.test(text)) {
    return { score: 2, kind: 'conditional-removal', detail: 'reduces toughness by at least two' };
  }
  if (damage === 2) return { score: 1, kind: 'damage-removal', detail: '2 damage to a creature' };
  if (/\bdeals? X damage to (?:target creature|any target)\b/i.test(text)) {
    return { score: 1, kind: 'damage-removal', detail: 'variable damage to a creature' };
  }
  if (/\bcounter target (?:noncreature |creature )?spell\b/i.test(text)) {
    return { score: 1, kind: 'counterspell', detail: 'can counter a spell' };
  }
  return { score: 0, kind: null, detail: null };
}

function strategyRoleScores(card, interactionRole = analyzeCardRole(card)) {
  const type = String(card.typeLine || '');
  const text = String(card.rulesText || '').replace(/\s+/g, ' ').trim();
  const value = card.castingValue ?? manaValue(card.manaCost);
  const power = Number(card.printedPower);
  const toughness = Number(card.printedToughness);
  const creature = /\bCreature\b/i.test(type);
  const combatTrick = /until end of turn/i.test(text) && /(?:gets? [+-]\d+\/|gains? (?:first strike|double strike|trample|menace))/i.test(text);
  const evasion = /\b(?:Flying|Menace|Trample)\b|can(?:not|'t) be blocked/i.test(text);
  const haste = /\bHaste\b/i.test(text);
  const defensiveKeyword = /\b(?:Deathtouch|Lifelink|Reach|Vigilance|Ward)\b/i.test(text);
  const cardAdvantage = /\bdraw (?:a|one|two|three|\d+) cards?\b|return (?:up to )?one target .+ card from your graveyard to your hand/i.test(text);
  const sweeper = /(?:destroy|exile) all creatures|deals? \d+ damage to each creature/i.test(text);
  const tempo = /return target .+ to (?:its|their) owner's hand|tap target creature|target creature can(?:not|'t) block/i.test(text);
  let aggression = 0;
  let control = 0;

  if (creature) {
    if (value <= 2) aggression += 2.5;
    else if (value === 3) aggression += 1.25;
    else if (value >= 5) aggression -= 2;
    if (Number.isFinite(power) && value > 0 && power >= value) aggression += 1;
    if (evasion) aggression += 1.1;
    if (haste) aggression += 1.4;

    if (value <= 3 && Number.isFinite(toughness) && toughness >= Math.max(3, power + 1)) control += 1.7;
    if (/\bDefender\b/i.test(text)) { aggression -= 1.5; control += 2; }
    if (defensiveKeyword) control += 1;
    if (value >= 5 && (evasion || (Number.isFinite(power) && power >= 4))) control += 1.2;
  }

  if (interactionRole.score) {
    control += interactionRole.score * 0.55;
    if (value > 0 && value <= 3) aggression += Math.min(1.2, interactionRole.score * 0.2);
  }
  if (combatTrick) { aggression += 1.7; control -= 1; }
  if (tempo) { aggression += value <= 3 ? 1.4 : 0.5; control += 0.8; }
  if (cardAdvantage) { control += 2.4; if (value >= 4) aggression -= 0.8; }
  if (sweeper) { aggression -= 2; control += 4; }

  if (creature && /\bDefender\b/i.test(text)) aggression = Math.min(0, aggression);
  const aggressionDetail = aggression >= 1.5
    ? (value <= 2 && creature ? 'efficient early pressure' : (combatTrick || tempo ? 'tempo for an aggressive plan' : 'aggressive threat'))
    : (aggression <= -1 ? 'slow for an aggressive plan' : null);
  const controlDetail = control >= 2
    ? (interactionRole.score ? 'interaction for a control plan' : (cardAdvantage ? 'card advantage and inevitability' : 'defense and late-game value'))
    : (control <= -0.8 ? 'low control value' : null);
  return {
    aggression: { score: clamp(aggression, -4, 5), detail: aggressionDetail },
    control: { score: clamp(control, -3, 6), detail: controlDetail }
  };
}

function manaFixingColors(card) {
  const text = String(card.rulesText || '');
  if (/\bLand\b/i.test(card.typeLine) && /\{1\},? \{T\}: Add one mana of any color/i.test(text)) return [];
  if (planetActivation(card)) return [];
  if (/add one mana of any color/i.test(text)) return DRAFT_COLORS;
  const colors = [];
  for (const clause of text.match(/\bAdd\b[^.\n]*/gi) || []) {
    for (const match of clause.matchAll(/\{([WUBRG])\}/g)) colors.push(match[1]);
  }
  return [...new Set(colors)];
}

function fixingAdjustment(card, priority, laneFit = null) {
  if (/\bBasic Land\b/i.test(String(card.typeLine || ''))) return 0;
  if (laneFit?.classification === 'partial-land' || laneFit?.playable === false) return 0;
  if (scryFilterLand(card)) return 2.8 * (clamp(priority) / 100);
  const fixing = manaFixingColors(card);
  if (fixing.length < 2) return 0;
  const base = /\bLand\b/i.test(String(card.typeLine || '')) ? 2.8 : 2;
  return base * (clamp(priority) / 100);
}

function rarityAdjustment(rarity, priority, confidence) {
  const normalized = String(rarity || '').toLowerCase();
  const base = normalized === 'mythic' || normalized === 'm' ? 1.5 : (normalized === 'rare' || normalized === 'r' ? 0.8 : 0);
  if (!base) return 0;
  const priorStrength = 1.05 - clamp(confidence, 0, 1) * 0.45;
  return base * (clamp(priority) / 100) * priorStrength;
}

function impactSampleSize(source, kind) {
  if (!source) return null;
  if (kind === 'seventeenLands') {
    const inHand = Number(source.gamesInHand);
    const notSeen = Number(source.gamesNotSeen);
    if (inHand > 0 && notSeen > 0) return Math.min(inHand, notSeen);
    return inHand > 0 ? inHand : null;
  }
  const games = Number(source.games);
  return games > 0 ? games : null;
}

function impactSampleConfidence(samples) {
  if (!samples || samples <= 0) return 0.2;
  return clamp(Math.sqrt(samples / (samples + 700)), 0.2, 1);
}

function classifyImpact(value, confidence, confidenceAdjustedValue) {
  if (value === null) return null;
  if (confidence < 0.45 && Math.abs(value) >= 5) {
    return {
      kind: 'uncertain',
      severity: 'watch',
      label: 'LOW-SAMPLE IIH',
      detail: `${signed(value)}pp IIH · early signal`
    };
  }
  if (confidenceAdjustedValue <= -5.5) {
    return {
      kind: 'negative',
      severity: 'strong',
      label: 'DRAW LIABILITY',
      detail: `${signed(value)}pp IIH · strong negative impact`
    };
  }
  if (confidenceAdjustedValue <= -5) {
    return {
      kind: 'negative',
      severity: 'strong',
      label: 'NEGATIVE IIH',
      detail: `${signed(value)}pp IIH · negative draw signal`
    };
  }
  if (confidenceAdjustedValue >= 5.5) {
    return {
      kind: 'positive',
      severity: 'strong',
      label: 'HIGH IMPACT',
      detail: `${signed(value)}pp IIH · strong positive impact`
    };
  }
  if (confidenceAdjustedValue >= 5) {
    return {
      kind: 'positive',
      severity: 'strong',
      label: 'POSITIVE IIH',
      detail: `${signed(value)}pp IIH · positive draw signal`
    };
  }
  return null;
}

function cardImpactAdjustment(seventeenLands, untapped, source17Weight, powerPriority) {
  const landsValue = seventeenLands?.improvementInHand ?? seventeenLands?.improvementWhenDrawn ?? null;
  const untappedValue = untapped?.improvementInHand ?? untapped?.inHandWinRateDelta ?? null;
  const landsSamples = impactSampleSize(seventeenLands, 'seventeenLands');
  const untappedSamples = impactSampleSize(untapped, 'untapped');
  const landsConfidence = landsValue === null ? null : impactSampleConfidence(landsSamples);
  const untappedConfidence = untappedValue === null ? null : impactSampleConfidence(untappedSamples);
  const sourceParts = [
    { value: landsValue, confidence: landsConfidence, samples: landsSamples, weight: source17Weight },
    { value: untappedValue, confidence: untappedConfidence, samples: untappedSamples, weight: 1 - source17Weight }
  ];
  const value = weightedAverage(sourceParts.map((part) => ({
    value: part.value,
    weight: part.weight * (part.confidence ?? 0)
  })));
  if (value === null) {
    return { value: null, confidence: 0, confidenceAdjustedValue: null, score: 0, flag: null, sources: {} };
  }
  const confidence = weightedAverage(sourceParts.map((part) => ({ value: part.confidence, weight: part.value === null ? 0 : part.weight }))) ?? 0;
  const confidenceAdjustedValue = value * confidence;
  const powerScale = 0.75 + (clamp(powerPriority) / 100) * 0.25;
  const score = clamp(confidenceAdjustedValue * 0.9, -7, 7) * powerScale;
  return {
    value,
    confidence,
    confidenceAdjustedValue,
    score,
    flag: classifyImpact(value, confidence, confidenceAdjustedValue),
    sources: {
      seventeenLands: { value: landsValue, confidence: landsConfidence, samples: landsSamples },
      untapped: { value: untappedValue, confidence: untappedConfidence, samples: untappedSamples }
    }
  };
}

function signed(value) {
  const result = rounded(value);
  return `${result >= 0 ? '+' : ''}${result}`;
}

// A high historical draw delta is not a promise that a six-drop can be
// cast, or that a build-around has an outlet. Leave the metric, confidence,
// raw ranking and negative evidence intact. Only scale the positive bonus.
function contextualImpact(impact, card, roles, support, pickIndex) {
  const full = { score: impact.score, detail: 'draw impact' };
  if (impact.score <= 0) return full;
  if (roles.needsOutlet) {
    const outlets = countSupport(support, roles => roles.enchantmentOutlet);
    if (outlets < 3) return { score: impact.score * (1 + outlets) / 4, detail: 'draw impact · limited ways to trigger the draw' };
  }
  const value = card.castingValue ?? manaValue(card.manaCost);
  if (value < 6 || pickIndex > 9 || roles.playableAdventure || /cycling\b|\{X\}/i.test(card.rulesText || '')) return full;
  const early = clamp((10 - pickIndex) / 7, 0, 1);
  return { score: impact.score * (1 - early * 0.65), detail: 'draw impact · reduced early at ' + value + ' mana' };
}

function mainPlanFit(card) {
  if (card.duplicate?.sideboard) return false;
  if (card.poolPlan?.previouslyExcluded && !card.poolPlan.reconsidered) return false;
  const lane = card.draftLane || {};
  if (!['committed', 'locked'].includes(lane.status)) return true;
  if (['on-lane', 'colorless', 'open'].includes(lane.classification)) return true;
  return lane.classification === 'partial-land' && lane.mode !== 'lock-no-splash';
}

function pickOutlook(card, fallback) {
  if (!card.eligible || mainPlanFit(card)) return null;
  if (card.duplicate?.sideboard) {
    return { kind: 'likely-sideboard', label: 'LIKELY SIDEBOARD', fallback, likelyToPlay: false, source: 'duplicate',
      detail: `${card.duplicate.existingCopies} copies already in the active pool. Another copy of this draw spell is unlikely to make the deck.` };
  }
  if (card.poolPlan?.previouslyExcluded) {
    return {
      kind: 'likely-sideboard',
      label: 'LIKELY SIDEBOARD',
      detail: fallback
        ? `The best fallback available, but you marked an earlier ${card.name} OUT; Pick 42 does not expect this copy to make the deck unless you restore it to the active pool.`
        : `You marked an earlier ${card.name} OUT; Pick 42 does not expect this copy to make the deck unless you restore it to the active pool.`,
      fallback,
      likelyToPlay: false,
      source: 'pool-choice'
    };
  }
  const lane = card.draftLane || {};
  const speculative = ['splash', 'bomb-exception'].includes(lane.classification);
  const label = lane.classification === 'bomb-exception'
    ? 'SPECULATIVE PICK'
    : (speculative ? 'SPECULATIVE SPLASH' : 'LIKELY SIDEBOARD');
  let detail;
  if (lane.classification === 'bomb-exception') {
    detail = `Powerful enough to take outside ${lane.label}, but it still needs a pivot or mana support to make the deck.`;
  } else if (lane.classification === 'splash') {
    detail = `A possible ${lane.label} splash, but it is not part of the current main-deck plan without more fixing.`;
  } else if (lane.classification === 'partial-land') {
    detail = fallback
      ? `The best fallback available, but only one half supports ${lane.label}; Pick 42 does not expect it to make the no-splash deck.`
      : `Only one half supports ${lane.label}; Pick 42 does not expect it to make the no-splash deck.`;
  } else {
    detail = fallback
      ? `The best fallback available, but it is outside ${lane.label}; Pick 42 does not expect it to make the deck.`
      : `Outside ${lane.label}; Pick 42 does not expect it to make the deck.`;
  }
  return { kind: speculative ? 'speculative' : 'likely-sideboard', label, detail, fallback, likelyToPlay: false };
}

function excludedCardPlan(card, excludedNames, dataScore, synergy, role) {
  if (!excludedNames.has(normalizeCardName(card.name))) {
    return { previouslyExcluded: false, reconsidered: false, adjustment: 0, detail: null };
  }
  let reconsiderReason = null;
  if (dataScore >= 78) reconsiderReason = `elite ${rounded(dataScore)} raw score`;
  else if (role.kind === 'premium-removal' && dataScore >= 68) reconsiderReason = 'premium removal backed by strong source data';
  else if (synergy.score >= 9 && dataScore >= 65) reconsiderReason = 'a newly live synergy package backed by strong source data';
  const reconsidered = Boolean(reconsiderReason);
  return {
    previouslyExcluded: true,
    reconsidered,
    adjustment: reconsidered ? -2 : -16,
    detail: reconsidered
      ? `reconsider the earlier OUT mark: ${reconsiderReason}`
      : `an earlier ${card.name} is marked OUT in the active pool`
  };
}

function scoreDraftPack({
  cards,
  seventeenLands = [],
  untapped = [],
  archetypeCorpus = null,
  pool = [],
  excludedPoolNames = [],
  packNumber = 1,
  pickNumber = 1,
  draftId = null,
  setCode = null,
  format = null,
  lane = null
}) {
  const landsByName = new Map(seventeenLands.map((card) => [card.key || normalizeCardName(card.name), card]));
  const untappedByName = new Map(untapped.map((card) => [card.key || normalizeCardName(card.name), card]));
  const excludedNames = new Set(excludedPoolNames.map(normalizeCardName).filter(Boolean));
  const pickIndex = draftProgressIndex(format, packNumber, pickNumber);
  const commitment = clamp((pickIndex - 3) / 12, 0, 1);
  const source17Weight = clamp(PHILOSOPHY.sourceBalance) / 100;
  const powerScale = 0.72 + clamp(PHILOSOPHY.powerPriority) / 100 * 0.28;
  const draftLane = lane || inferDraftLane({
    pool,
    seventeenLands,
    untapped,
    archetypeCorpus,
    setCode,
    format,
    packNumber,
    pickNumber,
    draftId
  });
  const inferredColorContext = inferColorContext(pool, packNumber, pickNumber, format);
  const laneIsEstablished = ['committed', 'locked'].includes(draftLane.status) && draftLane.colors?.length >= 2;
  const stayOpen = draftLane.mode === 'stay-open';
  const choices = chosenPool(pool, format);
  const pickTwo = normalizeFormat(format) === 'pick-two';
  const weight = trophyWeight(format, choices.length);
  const archetypeContext = stayOpen || !weight ? { available: false } : buildArchetypeContext({
    pool: choices, corpus: archetypeCorpus, setCode, format,
    // A manually supplied lane can ask for a specific comparison. An
    // automatic lean must still have evidence for both colors.
    supportedColors: laneIsEstablished && draftLane.mode !== 'auto' ? null : supportedColors(choices),
    requiredColors: laneIsEstablished || draftLane.status === 'leaning' ? draftLane.colors : null
  });
  const tdm = isDragonstorm(setCode);
  const colorContext = laneIsEstablished || (tdm && draftLane.status === 'leaning')
    ? {
        ...inferredColorContext,
        primaryColors: [...draftLane.colors],
        secondaryColors: [],
        acceptedColors: [...draftLane.colors],
        confidence: Math.max(inferredColorContext.confidence, clamp((draftLane.confidence || 0) / 100, 0, 1)),
        established: true
      }
    : { ...inferredColorContext, confidence: inferredColorContext.confidence *
        (stayOpen ? 0 : pickTwo ? clamp(choices.length / 30, 0.15, 0.65) : 1) };

  // An open pair is useful for cost estimates without imposing a lock.
  const openColors = tdm && draftLane.mode === 'auto' && draftLane.status === 'open' && supportedColors(choices);
  const earlyBase = openColors && draftLane.colors?.length === 2 && draftLane.colors.every(c => openColors.has(c));
  if (earlyBase && colorContext.established) {
    colorContext.acceptedColors = [...draftLane.colors];
    colorContext.primaryColors = [...draftLane.colors];
    colorContext.secondaryColors = [];
  }
  const supportColors = draftLane.status === 'open' && !earlyBase ? null : draftLane.colors;
  const automaticBase = tdm && draftLane.mode === 'auto' ? supportColors : null;
  const paths = automaticBase ? choices.map(card => ({ card, p: manaProfile(card) })) : [];
  const splashTargets = automaticBase?.length === 3
    ? choices.filter(c => manaValue(c.manaCost) >= 4).map(c => splashOption(c, supportColors, paths, manaProfile)).filter(Boolean) : [];
  const forCurve = card => supportColors && /2\/[WUBRG]/.test(card.manaCost)
    ? { ...card, castingValue: castingValue(card, supportColors) } : card;
  const curvePool = draftLane.status !== 'open' && draftLane.colors?.length >= 2
    ? pool.filter(entry => cardPlayableInLane(entry, draftLane.colors).playable) : pool;
  // A Planet can only be made after paying the activation. While the
  // lane is open require evidence of that color before counting it.
  const trek = String(setCode).toUpperCase() === 'TRK';
  const activeColors = trek && (supportColors ? new Set(supportColors) : supportedColors(choices));
  const support = curvePool.map(entry => withSupport(forCurve(entry), setCode, supportColors))
    .filter(c => !trek || !c.roles.activation || activeColors.has(c.roles.activation));
  const profile = curveProfile(support);
  const plan = planCounts(support);
  const goWide = laneIsEstablished && pressurePlan(plan);
  const earlyColors = !stayOpen && !laneIsEstablished && !colorContext.established && pickIndex <= 4
    ? supportedColors(choices) : null;
  const scoredCards = cards.map((original, packIndex) => {
    const card = forCurve(original);
    const key = normalizeCardName(card.name);
    const lands = landsByName.get(key) || null;
    const tapped = untappedByName.get(key) || null;
    const isBasicLand = /\bBasic Land\b/i.test(String(card.typeLine || ''));
    const landsScore = winRateScore(lands?.gihWinRate);
    const untappedScore = winRateScore(tapped?.inHandWinRate);
    const sourceCoverage = Number(landsScore !== null) + Number(untappedScore !== null);
    const rawPower = weightedAverage([
      { value: landsScore, weight: source17Weight },
      { value: untappedScore, weight: 1 - source17Weight }
    ]);
    const confidence = weightedAverage([
      { value: sampleConfidence(lands?.gamesInHand), weight: landsScore === null ? 0 : source17Weight },
      { value: sampleConfidence(tapped?.games), weight: untappedScore === null ? 0 : 1 - source17Weight }
    ]) ?? 0;
    const dataScore = rawPower === null ? null : 50 + (rawPower - 50) * (0.84 + confidence * 0.16);
    const rarity = lands?.rarity ?? tapped?.rarity ?? card.rarity;
    // Evaluate a castable third-color option once, before stacking the
    // usual off-lane and new-color penalties. Never expand a manual lock.
    const p = manaProfile(card);
    const missing = automaticBase ? p.fixedColors.filter(c => !supportColors.includes(c)) : [];
    const extension = automaticBase?.length === 2 && missing.length === 1 && p.fixedPips[missing[0]] === 1
      && dataScore >= 55 && supportedClans([...choices, card], manaProfile).find(c =>
        supportColors.every(color => c.colors.includes(color)) && c.colors.includes(missing[0])
        && cardPlayableInLane(card, c.colors).playable
        && ((p.fixedColors.length === 3 && dataScore >= 65)
          || (c.emerging && c.light === missing[0])));
    const splash = automaticBase?.length === 3 && manaValue(card.manaCost) >= 4
      && splashOption(card, supportColors, paths, manaProfile);
    const pivot = earlyBase && p.fixedColors.length === 3 && missing.length === 3;
    const laneFit = extension
      ? { classification: 'on-lane', score: 0, tier: 0, playable: true, splashable: false, bombOverride: false,
          detail: extension.name + ' option · ' + (extension.emerging && extension.light === missing[0]
            ? missing[0] + ' via ' + extension.access.lands + ' matching land' + (extension.access.lands === 1 ? '' : 's')
              + ' and ' + extension.access.filters + ' later fixer' + (extension.access.filters === 1 ? '' : 's')
            : extension.fixing + ' fixing cards') }
      : evaluateDraftLaneFit(card, draftLane, dataScore, rarity);
    if (splash && laneFit.classification === 'off-lane') {
      Object.assign(laneFit, { classification: 'splash', score: -8, tier: 1, splashable: true,
        detail: 'speculative ' + splash.color + ' · ' + splash.total + ' ways to find the color' });
    }
    if (pivot) Object.assign(laneFit, { score: -9, detail: 'three new colors · no overlap with ' + draftLane.label });
    const evaluatedFit = evaluateColorFit(card, extension || splash ? { ...colorContext,
      acceptedColors: extension ? extension.colors : [...supportColors, splash.color] } : colorContext);
    if (extension || splash || pivot) evaluatedFit.score = 50;
    if (tdm && p.isLandSource && supportColors && evaluatedFit.classification === 'hybrid-fit') {
      evaluatedFit.reason = 'land produces ' + p.colors.filter(c => supportColors.includes(c)).join('/');
    }
    const fit = laneFit.classification === 'partial-land'
      ? {
          ...evaluatedFit,
          score: 50,
          classification: 'partial-land',
          reason: laneFit.detail,
          newColors: laneFit.profile?.colors || evaluatedFit.newColors
        }
      : evaluatedFit;
    const candidate = withSupport(card, setCode, supportColors);
    const unsupported = ((tdm || trek) && !laneFit.playable)
      || (trek && candidate.roles.activation && !activeColors.has(candidate.roles.activation));
    const synergy = analyzePoolSynergy(candidate, unsupported ? [] : support);
    const modes = laneFit.playable ? modeEvidence(card, candidate.roles, supportColors) : [];
    const modeDelta = modes.reduce((sum, m) => sum + m.score, 0);
    if (laneFit.playable && !synergy.hardMissing) {
      const celebration = celebrationFit(candidate.roles, plan);
      if (celebration) {
        synergy.score += celebration.score;
        synergy.reasons.push(celebration);
      }
    }
    const baseFlexibility = candidate.roles.activation ? 50 : flexibilityScore(card, fit, colorContext);
    const flexibility = synergy.hardMissing ? Math.min(30, baseFlexibility) : baseFlexibility;
    const curve = curveScore(card, profile);
    const urgency = urgencyScore(lands, tapped);
    const role = analyzeCardRole(card);
    const strategyRoles = strategyRoleScores(card, role);
    const impact = cardImpactAdjustment(lands, tapped, source17Weight, PHILOSOPHY.powerPriority);
    const drawEffect = contextualImpact(impact, card, candidate.roles, support, pickIndex);
    const archetype = evaluateArchetypeSignal({ card, context: extension ? { available: false } : archetypeContext });
    const duplicate = duplicateAdjustment(card, pool, role);
    const poolPlan = excludedCardPlan(card, excludedNames, dataScore, synergy, role);

    const colorScale = candidate.roles.activation ? 0 : fit.score < 50 ? 0.42 : 0.16;
    // A small tiebreaker for staying in a single color before a pair
    // exists. No cost for exploring a different color.
    const continuity = earlyColors?.size === 1 && !/\bLand\b/i.test(card.typeLine)
      && fit.colors.length && cardPlayableInLane(card, earlyColors).playable;
    const colorDelta = continuity ? 1.75 : (fit.score - 50) * (PHILOSOPHY.colorDiscipline / 100) * colorContext.confidence * colorScale;
    const colorReason = continuity ? 'shares the first color · ' + [...earlyColors][0] : fit.reason;
    const openDelta = (flexibility - 50) * (PHILOSOPHY.stayOpen / 100) * (1 - commitment) * 0.13;
    const pressure = curvePressure(candidate, profile, dataScore, {
      timing: clamp((pickIndex - 8) / 17, 0, 1), playable: laneFit.playable && !synergy.hardMissing && !poolPlan.previouslyExcluded,
      premium: role.kind === 'premium-removal'
    });
    const baseCurve = (curve - 50) * (PHILOSOPHY.curveDiscipline / 100) * commitment * 0.1;
    const attackFit = goWide && laneFit.playable && !synergy.hardMissing && dataScore >= 40
      && (!candidate.roles.cheapAttacker || plan.cheapAttacker < 8) ? pressureFit(candidate, plan) : null;
    const curveDelta = pressure.score + (pressure.score < 0 ? Math.min(0, baseCurve) : baseCurve) + (attackFit?.score || 0);
    const curveDetail = attackFit ? 'go wide · ' + attackFit.detail : pressure.score ? pressure.detail : creatureCurveReason(card, curveDelta);
    const signalDelta = (urgency - 50) * (PHILOSOPHY.signalSensitivity / 100) * 0.08;
    const synergyDelta = synergy.score * (PHILOSOPHY.synergyPriority / 100);
    const interactionDelta = role.score * (PHILOSOPHY.interactionPriority / 100);
    const impactDelta = drawEffect.score;
    const creatureDelta = roleAdjustment(card, pool);
    const aggressionDelta = strategyRoles.aggression.score * (PHILOSOPHY.aggressionPriority / 100);
    const controlDelta = strategyRoles.control.score * (PHILOSOPHY.controlPriority / 100);
    const clanLand = tdm && supportColors?.length === 3 && p.isLandSource
      && p.colors.filter(c => supportColors.includes(c)).length >= 2;
    const dualCount = clanLand && pool.filter(c => manaProfile(c).isLandSource &&
      manaFixingColors(c).filter(color => supportColors.includes(color)).length >= 2).length;
    const monument = tdm && monumentFit(card, supportColors);
    const pairLand = automaticBase?.length === 2 && p.isLandSource && supportColors.every(c => p.colors.includes(c));
    const splashTarget = laneFit.classification === 'partial-land' && splashTargets.find(t => p.colors.includes(t.color));
    const fixingDelta = fixingAdjustment(card, PHILOSOPHY.fixingPriority, laneFit)
      + (monument?.score || 0) + (pairLand ? 3 : 0) + (splashTarget ? 5 : 0)
      + (clanLand ? Math.max(0, 5 - dualCount) : 0);
    const fixingDetail = monument ? monument.detail : pairLand ? 'covers both ' + draftLane.label + ' colors'
      : splashTarget ? 'also supplies ' + splashTarget.color + ' for a drafted splash option'
      : clanLand ? draftLane.label + ' fixing · ' + dualCount + ' matching lands in pool' : scryFilterLand(card) ? 'untapped scry 1 · pay one to filter' : 'mana fixing';
    const rarityDelta = rarityAdjustment(rarity, PHILOSOPHY.rarityPriority, confidence);
    const archetypeDelta = archetype.available ? archetype.score * weight * (clamp(PHILOSOPHY.archetypePriority) / 100) : 0;
    const laneDelta = laneFit.score;
    const duplicateDelta = duplicate.score;
    const poolPlanDelta = poolPlan.adjustment;
    const calculatedDelta = modeDelta + colorDelta + openDelta + curveDelta + signalDelta + synergyDelta + interactionDelta + impactDelta + creatureDelta + aggressionDelta + controlDelta + fixingDelta + rarityDelta + archetypeDelta + laneDelta + duplicateDelta + poolPlanDelta;
    const philosophyDelta = dataScore === null || isBasicLand ? 0 : calculatedDelta;
    const score = dataScore === null || isBasicLand ? null : clamp(50 + (dataScore - 50) * powerScale + philosophyDelta);

    // Keep full evidence in its recorded order. Prefer a concrete pool or
    // card adjustment for the short explanation, without repeating IIH flags.
    const highlights = [
      ...modes.map(m => [m.score, m.detail]),
      [laneDelta, !laneFit.playable && draftLane.status !== 'open' && laneFit.detail],
      ...synergy.reasons.filter(reason => !reason.cap).map(reason => [reason.score * PHILOSOPHY.synergyPriority / 100, reason.detail]),
      [interactionDelta, role.detail], [fixingDelta, fixingDetail],
      [colorDelta, continuity && colorReason],
      [impactDelta, drawEffect.score !== impact.score && drawEffect.detail],
      [curveDelta, curveDetail]
    ].filter(([value, detail]) => detail && Math.abs(value) >= 0.6);
    const highlight = highlights.sort(([a], [b]) => Math.abs(b) - Math.abs(a))[0];
    const reasons = [];
    const poolReason = score !== null && poolPlan.previouslyExcluded && `${signed(poolPlanDelta)} pool choice: ${poolPlan.detail}`;
    const duplicateReason = score !== null && Math.abs(duplicateDelta) >= 0.6 && duplicate.detail && `${signed(duplicateDelta)} duplicate: ${duplicate.detail}`;
    if (extension) reasons.push(laneFit.detail);
    if (score !== null && candidate.roles.activation && laneFit.playable) {
      reasons.push('Colorless land · Planet ability needs ' + candidate.roles.activation);
    }
    if (score !== null) reasons.push(...modes.map(m => (m.score ? signed(m.score) + ' ' : '') + m.detail));
    if (poolReason) reasons.push(poolReason);
    if (score !== null && impact.flag) reasons.push(`${impact.flag.detail} · ${rounded(impact.confidence * 100, 0)}% confidence`);
    if (score !== null) reasons.push(...synergy.reasons.map((reason) => `${signed(reason.score * (PHILOSOPHY.synergyPriority / 100))} ${reason.detail}`));
    const combinePartialLandContext = laneFit.classification === 'partial-land'
      && Math.abs(laneDelta) >= 0.6
      && Math.abs(archetypeDelta) >= 0.6;
    if (score !== null && combinePartialLandContext) {
      const inclusion = Number.isFinite(archetype.inclusionCount) && Number.isFinite(archetype.deckCount)
        ? ` · ${archetype.inclusionCount}/${archetype.deckCount} trophy-deck inclusion`
        : '';
      reasons.push(`${signed(laneDelta + archetypeDelta)} context: ${laneFit.detail}${inclusion}`);
    } else if (score !== null && (archetype.copies || Math.abs(archetypeDelta) >= 0.6)) {
      reasons.push(`${signed(archetypeDelta)} Contextual: ${archetypeSignalDetail(archetype)}${weight < 1 ? ` · ${Math.round(weight * 100)}% early weight` : ''}`);
    }
    if (score !== null && !combinePartialLandContext && Math.abs(laneDelta) >= 0.6 && laneFit.detail) {
      reasons.push(`${signed(laneDelta)} lane: ${laneFit.detail}`);
    }
    if (duplicateReason) reasons.push(duplicateReason);
    if (lands?.gihWinRate !== null && lands?.gihWinRate !== undefined) reasons.push(`17L ${rounded(lands.gihWinRate)}% ${lands.winRateBasis || 'GIH'}`);
    if (Number.isFinite(tapped?.inHandWinRate)) reasons.push(`Untapped ${rounded(tapped.inHandWinRate)}% in-hand${tapped.sampleSizeAdjusted ? ' (adjusted)' : ''}`);
    if (score !== null) {
      if (Math.abs(colorDelta) >= 0.6) reasons.push(`${signed(colorDelta)} ${colorReason}`);
      if (Math.abs(openDelta) >= 0.6) reasons.push(`${signed(openDelta)} flexibility`);
      if (Math.abs(curveDelta) >= 0.6) reasons.push(`${signed(curveDelta)} curve${pressure.score || attackFit ? ' · ' + curveDetail : ''}`);
      if (Math.abs(interactionDelta) >= 0.6) reasons.push(`${signed(interactionDelta)} ${role.detail}`);
      if (Math.abs(impactDelta) >= 0.6 || drawEffect.score !== impact.score) reasons.push(`${signed(impactDelta)} ${drawEffect.detail}`);
      if (Math.abs(aggressionDelta) >= 0.6 && strategyRoles.aggression.detail) reasons.push(`${signed(aggressionDelta)} Contextual: ${strategyRoles.aggression.detail}`);
      if (Math.abs(controlDelta) >= 0.6 && strategyRoles.control.detail) reasons.push(`${signed(controlDelta)} Contextual: ${strategyRoles.control.detail}`);
      if (Math.abs(fixingDelta) >= 0.6) reasons.push(clanLand || pairLand || monument || splashTarget || scryFilterLand(card)
        ? `${signed(fixingDelta)} ${fixingDetail}` : `${signed(fixingDelta)} Contextual: flexible mana fixing`);
      if (Math.abs(rarityDelta) >= 0.6) reasons.push(`${signed(rarityDelta)} Contextual: rarity ceiling prior`);
    }
    if (isBasicLand) reasons.push('Basic land · not ranked');
    else if (sourceCoverage === 0) reasons.push(lands || tapped ? 'Matched row has no usable in-hand win rate · unranked' : 'No imported source row · unranked');
    else if (sourceCoverage === 1) reasons.push('Only one source matched');

    return {
      ...card,
      packIndex,
      highlight: poolReason || duplicateReason || (score !== null && highlight ? `${signed(highlight[0])} ${highlight[1]}` : null),
      score: rounded(score),
      dataScore: rounded(dataScore),
      philosophyDelta: rounded(philosophyDelta),
      sourceCoverage,
      eligible: score !== null,
      isBasicLand,
      sourceScores: {
        seventeenLands: rounded(landsScore),
        untapped: rounded(untappedScore)
      },
      metrics: {
        seventeenLands: lands,
        untapped: tapped,
        confidence: rounded(confidence * 100, 0),
        drawImpact: rounded(impact.value),
        drawImpactConfidence: rounded(impact.confidence * 100, 0),
        drawImpactAdjusted: rounded(impact.confidenceAdjustedValue),
        drawImpactScore: rounded(impact.score),
        impactFlag: impact.flag,
        impactSources: impact.sources,
        archetype
      },
      adjustments: {
        ...(modes.length && { modes: rounded(modeDelta) }),
        lane: rounded(laneDelta),
        duplicate: rounded(duplicateDelta),
        color: rounded(colorDelta),
        flexibility: rounded(openDelta),
        curve: rounded(curveDelta),
        signal: rounded(signalDelta),
        synergy: rounded(synergyDelta),
        interaction: rounded(interactionDelta),
        impact: rounded(impactDelta),
        creature: rounded(creatureDelta),
        aggression: rounded(aggressionDelta),
        control: rounded(controlDelta),
        fixing: rounded(fixingDelta),
        rarity: rounded(rarityDelta),
        archetype: rounded(archetypeDelta),
        poolPlan: rounded(poolPlanDelta)
      },
      colorContext: {
        primaryColors: colorContext.primaryColors,
        secondaryColors: colorContext.secondaryColors,
        acceptedColors: colorContext.acceptedColors,
        confidence: rounded(colorContext.confidence * 100, 0),
        classification: fit.classification,
        reason: colorReason,
        colors: fit.colors,
        newColors: fit.newColors
      },
      draftLane: {
        status: draftLane.status,
        mode: draftLane.mode,
        label: draftLane.label,
        colors: draftLane.colors,
        confidence: draftLane.confidence,
        tier: duplicate.sideboard ? Math.max(1, laneFit.tier) : laneFit.tier,
        classification: laneFit.classification,
        splashable: laneFit.splashable,
        bombOverride: laneFit.bombOverride
      },
      synergy: { requirements: synergy.requirements, hardMissing: synergy.hardMissing },
      duplicate: {
        existingCopies: duplicate.existingCopies,
        candidateCopy: duplicate.candidateCopy,
        sideboard: Boolean(duplicate.sideboard),
        legendary: /\bLegendary\b/i.test(String(card.typeLine || ''))
      },
      poolPlan,
      role: { kind: role.kind, detail: role.detail, strategy: strategyRoles },
      reasons
    };
  }).sort((a, b) => {
    if (a.score === null && b.score === null) return a.packIndex - b.packIndex;
    if (a.score === null) return 1;
    if (b.score === null) return -1;
    if ((a.draftLane?.tier || 0) !== (b.draftLane?.tier || 0)) return (a.draftLane?.tier || 0) - (b.draftLane?.tier || 0);
    return b.score - a.score || a.packIndex - b.packIndex;
  });

  const rawCards = [...scoredCards].sort((a, b) => {
    if (a.dataScore === null && b.dataScore === null) return a.packIndex - b.packIndex;
    if (a.dataScore === null) return 1;
    if (b.dataScore === null) return -1;
    return b.dataScore - a.dataScore || a.packIndex - b.packIndex;
  });
  const rawRanks = new Map(rawCards.map((card, index) => [card.packIndex, index + 1]));
  const hasMainPlanOption = scoredCards.some((card) => card.eligible && mainPlanFit(card));

  return scoredCards.map((card, index) => ({
    ...card,
    contextualRank: index + 1,
    rawRank: rawRanks.get(card.packIndex),
    pickOutlook: pickOutlook(card, index === 0 && (!hasMainPlanOption || !mainPlanFit(card)))
  }));
}

// A pair is unordered. Re-score the rest of the pack once per physical
// first pick, then average the two possible paths. This preserves the
// conditional duplicate, curve and subtype effects without double-counting.
function pairFit(a, b, pool, laneMode, anchors, supportedColors) {
  const both = [a, b];
  const playable = colors => both.every(card => cardPlayableInLane(card, colors).playable);
  const shared = DRAFT_COLORS.find(color => playable([color]));
  const lane = DRAFT_COLOR_PAIRS.find(pair => playable(pair.colors));
  const colored = both.every(card => manaProfile(card).colors.length);
  let score = 0;
  const activation = planetActivation(a) || planetActivation(b);
  let reason = activation ? 'Planet ability needs ' + activation : 'Flexible colors';
  if (!lane) {
    score = -10;
    reason = 'Needs more than two colors';
  } else if (shared && colored) {
    score = 3;
    reason = 'Both fit ' + ({ W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' })[shared];
  } else if (!shared) {
    reason = 'Both fit ' + lane.name;
    // These spells share a two-color base without an additional splash.
    if (both.some(card => manaProfile(card).fixedColors.length === 2)) score = 2;
  }
  const reasons = [reason];
  if (laneMode === 'auto' && supportedColors && lane) {
    // Compare the pair as a package. Two individually flexible picks
    // can still require walking away from the strongest chosen colors.
    const fits = DRAFT_COLOR_PAIRS.filter(p => playable(p.colors));
    const kept = Math.max(...fits.map(p => anchors.filter(c => p.colors.includes(c)).length));
    const lost = anchors.length - kept;
    if (lost) {
      const outside = both.filter(c => !cardPlayableInLane(c, anchors).playable).length;
      score -= Math.min(10, 3 * lost + 2 * outside);
      const names = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
      reasons.push(outside + ' outside ' + anchors.map(c => names[c]).join('/'));
    } else if (pool.length >= 12 && supportedColors.length >= 2 && !playable(supportedColors)) {
      // A close three-way race is still evidence against a fourth color.
      score -= 4;
      reasons.push('Needs another color');
    }
  }
  if (laneMode === 'stay-open' && pool.length >= 14) {
    const colors = new Set(pool.flatMap(card => manaProfile(card).colors));
    const extra = [...new Set(both.flatMap(card => manaProfile(card).fixedColors))].filter(c => !colors.has(c));
    if (extra.length) {
      score -= 4;
      reasons.push('Adds ' + extra.join('/') + ' to the pool');
    }
  }
  const fuels = (payoff, other) => /whenever you cast a noncreature spell|reveal a noncreature,? nonland card/i.test(payoff.rulesText)
    && other.typeLine && !/\b(Creature|Land)\b/i.test(other.typeLine);
  for (const [payoff, spell] of [[a, b], [b, a]]) {
    if (!fuels(payoff, spell)) continue;
    score += 4;
    const name = payoff.name.split(',')[0];
    reasons.push(/whenever you cast a noncreature spell/i.test(payoff.rulesText)
      ? spell.name + ' triggers ' + name
      : name + ' can find ' + spell.name);
    break;
  }
  return { score, reasons };
}

function rankPickTwoPairs({ recommendations, cards, pool = [], firstName = null, ...scoreArgs }) {
  if (!cards?.length || !recommendations?.length || cards.length <= 2) return [];
  const ranked = recommendations.filter(card => card.eligible && !card.isBasicLand);
  if (ranked.length < 2) return [];
  const pinned = firstName && ranked.find(card => normalizeCardName(card.name) === normalizeCardName(firstName));
  if (firstName && !pinned) return [];
  if (pinned) ranked.unshift(...ranked.splice(ranked.indexOf(pinned), 1));
  const after = new Map();
  for (const first of ranked) {
    const remaining = cards.filter((_, index) => index !== first.packIndex);
    const follow = scoreDraftPack({ ...scoreArgs, cards: remaining, pool: [...pool, cards[first.packIndex]] });
    // Translate back to original pack positions, even for identical copies.
    after.set(first, new Map(follow.map(card => [card.packIndex + Number(card.packIndex >= first.packIndex), card])));
  }
  const describe = (card, result) => ({
    name: card.name, manaCost: card.manaCost || null, typeLine: card.typeLine || null,
    packIndex: card.packIndex, individual: card.score, score: result.score,
    reason: result.highlight || null, outlook: result.pickOutlook?.label || null
  });
  const choices = chosenPool(pool, scoreArgs.format);
  const anchors = [];
  let supportedColors;
  if (normalizeFormat(scoreArgs.format) === 'pick-two') {
    const weights = poolColorWeights(choices.filter(c => !/\bLand\b/i.test(c.typeLine)));
    supportedColors = DRAFT_COLORS.filter(c => weights[c] > 0);
    const rankedColors = DRAFT_COLORS.filter(c => weights[c] >= 2).sort((a, b) => weights[b] - weights[a]);
    for (const color of rankedColors.slice(0, 2)) {
      if (weights[color] > (weights[rankedColors[2]] || 0)) anchors.push(color);
    }
  }
  const pairs = [];
  for (let i = 0; i < ranked.length; i++) {
    const a = ranked[i];
    if (pinned && a !== pinned) break;
    for (const b of ranked.slice(i + 1)) {
      const ab = after.get(a).get(b.packIndex);
      const ba = after.get(b).get(a.packIndex);
      if (!ab?.eligible || !ba?.eligible) continue;
      const fit = pairFit(a, b, choices, a.draftLane.mode, anchors, supportedColors);
      const delta = rounded((ab.score - b.score + ba.score - a.score) / 2);
      const reasons = [...fit.reasons];
      const adjustments = ['duplicate', 'synergy', 'curve', 'color', 'archetype', 'lane'];
      const changes = adjustments.map(key => ({
        key, value: (ab.adjustments[key] - b.adjustments[key] + ba.adjustments[key] - a.adjustments[key]) / 2
      })).sort((x, y) => Math.abs(y.value) - Math.abs(x.value));
      const change = changes[0];
      if (Math.abs(change.value) >= 0.5) {
        const label = { duplicate: 'extra copy', synergy: 'synergy', color: 'color fit', curve: 'curve', archetype: 'trophy fit', lane: 'lane fit' };
        reasons.push(signed(rounded(change.value)) + ' ' + label[change.key]);
      }
      // A large off-lane score must never jump an eligible locked pair.
      const tier = Math.max(a.draftLane.tier + ab.draftLane.tier, b.draftLane.tier + ba.draftLane.tier);
      pairs.push({
        first: describe(a, a), second: describe(b, ab), tier,
        score: rounded((a.score + ab.score + b.score + ba.score) / 2 + fit.score),
        adjustment: fit.score, conditionalDelta: delta, reason: reasons.join(' · '),
        secondDiffersFromList: b !== ranked.find(card => card !== a)
      });
    }
  }
  return pairs.sort((a, b) => a.tier - b.tier || b.score - a.score);
}

function recommendPickTwoPair(args) {
  return rankPickTwoPairs(args)[0] || null;
}

module.exports = {
  analyzePoolSynergy,
  artifactBody,
  artifactPayoff,
  drawSpell,
  analyzeCardRole,
  cardImpactAdjustment,
  colorsFromMana,
  creatureSubtypes,
  curvePressure,
  curveProfile,
  draftThemeTags,
  duplicateAdjustment,
  draftProgressIndex,
  evaluateColorFit,
  evaluateDraftLaneFit,
  explicitSubtypeRequirements,
  ferociousEnablerWeight,
  laneThemeLabel,
  plainLaneName,
  inferColorContext,
  inferDraftLane,
  impactSampleConfidence,
  manaProfile,
  castingValue,
  modeEvidence,
  manaValue,
  rankPickTwoPairs,
  recommendPickTwoPair,
  scoreDraftPack,
  strategyRoleScores,
  winRateScore
};
