'use strict';

const omens = new Map(require('./synergies/tdm-cards.json').filter(c => c.omen).map(c => [c.name, c.omen]));
const clans = { Temur: 'URG', Abzan: 'WBG', Jeskai: 'WUR', Sultai: 'UBG', Mardu: 'WBR' };
const isDragonstorm = set => String(set).toUpperCase() === 'TDM';

const basics = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };

// The fetch and the sacrifice ability have separate requirements. Arena
// groups the activation as {2oRoWoB}, while Oracle uses {2}{R}{W}{B}.
function monumentFit(card, colors) {
  if (!colors?.length || !/ Monument$/.test(card.name)) return null;
  const text = card.rulesText || '';
  const types = text.match(/search your library for a basic ([^.]+?) card/i)?.[1].match(/Plains|Island|Swamp|Mountain|Forest/g);
  const cost = text.match(/([{}0-9oWUBRG]+), \{T\}, Sacrifice this artifact:/)?.[1];
  if (types?.length !== 3 || !cost) return null;
  const targets = types.filter(t => colors.includes(basics[t]));
  const missing = [...cost].filter(c => /[WUBRG]/.test(c) && !colors.includes(c));
  const score = [-24, -14, -4, 3][targets.length];
  return { score, detail: 'basic options · ' + (targets.join('/') || 'none')
    + (missing.length ? ' · activation needs ' + missing.join('/') : ' · activation on color') };
}

// Count paths available *before* finding the missing color. A filter
// requiring that same color cannot help. These are not land sources.
function usableFilter({ card, p }, base, color) {
  return p.fixedColors.every(c => base.includes(c)) && p.hybridGroups.every(g => g.some(c => base.includes(c)))
    && (card.name === 'Dragonstorm Globe' || filterColors(card).includes(color));
}

function colorAccess(cards, base, color) {
  let lands = 0, filters = 0;
  for (const { card, p } of cards) {
    if (p.isLandSource) {
      if ((p.colors.includes(color) && p.colors.some(c => base.includes(c)))
          || /search your library for a basic land/i.test(card.rulesText)) lands++;
    } else if (usableFilter({ card, p }, base, color)) filters++;
  }
  return { lands, filters, total: lands + filters };
}

function filterColors(card) {
  const output = card.rulesText?.match(/\{1\}: Add ([^.]+)\. Activate only once each turn/i)?.[1];
  return output?.match(/[WUBRG]/g) || [];
}

function splashOption(card, colors, cards, profileOf) {
  const p = profileOf(card);
  const missing = p.fixedColors.filter(c => !colors.includes(c));
  if (missing.length !== 1 || p.fixedPips[missing[0]] !== 1 || p.fixedColors.length < 2) return null;
  const color = missing[0];
  const access = colorAccess(cards, colors, color);
  return access.total >= 2 ? { color, ...access } : null;
}

// A third color needs both a reason and a path. Flexible symbols and
// off-color Omens provide context, never mandatory color commitments.
function supportedClans(pool, profileOf, quality = () => 1) {
  const cards = pool.map(card => ({ card, p: profileOf(card), weight: quality(card) }));
  return Object.entries(clans).map(([name, key]) => {
    const colors = [...key];
    const depth = Object.fromEntries(colors.map(c => [c, 0]));
    const flexible = { ...depth };
    let anchors = 0, fixing = 0, score = 0;
    for (const { card, p, weight } of cards) {
      if (/\bBasic Land\b/.test(card.typeLine)) continue;
      if (p.isLandSource) {
        if (p.colors.filter(c => colors.includes(c)).length >= 2 || /search your library for a basic land/i.test(card.rulesText)) fixing++;
        continue;
      }
      if (!p.fixedColors.every(c => colors.includes(c)) || !p.hybridGroups.every(group => group.some(c => colors.includes(c)))) continue;
      if (card.name === 'Dragonstorm Globe' || filterColors(card).filter(c => colors.includes(c)).length >= 2) fixing++;
      if (p.fixedColors.length === 3) anchors++;
      for (const c of p.fixedColors) depth[c]++;
      if (p.fixedColors.length) score += weight * (p.fixedColors.length === 3 ? 3 : 1);
      for (const c of p.genericPips) if (colors.includes(c)) {
        flexible[c]++;
        score += 0.35;
      }
      const omen = omens.get(card.name);
      if (omen && profileOf(omen).fixedColors.every(c => colors.includes(c))) {
        for (const c of profileOf(omen).fixedColors) flexible[c]++;
        score += 0.5;
      }
    }
    const third = Math.min(...Object.values(depth));
    const supported = colors.filter(c => depth[c] >= 2 || flexible[c]).length;
    const light = colors.find(c => depth[c] === third);
    const access = colorAccess(cards, colors.filter(c => c !== light), light);
    const emerging = third >= 1 && flexible[light] >= 2 && access.total >= 2
      && colors.every(c => c === light || depth[c] >= 2);
    return { name, colors, fixing, anchors, third, supported, access, light, emerging, score: score + fixing + third };
  }).filter(c => c.fixing && c.supported >= 2 && (c.emerging || (c.anchors && c.third >= 1) || (c.third >= 3 && c.fixing >= 2)))
    .sort((a, b) => b.score - a.score);
}

function omenFor(card, setCode) {
  return isDragonstorm(setCode) ? omens.get(card.name) : null;
}

function powerRemoval(text) {
  return /target creature you control(?:, then it)? deals damage equal to its power to target creature/i.test(text);
}

function dragonRoles(card, setCode, payable) {
  if (!isDragonstorm(setCode)) return {};
  const omen = omens.get(card.name);
  const text = card.rulesText || '';
  const creature = /\bCreature\b/i.test(card.typeLine);
  const recursion = /return [^.]*target (?:permanent|creature) cards? from your graveyard to your hand/i.test(text);
  const dragon = /\bDragon\b/.test(card.typeLine);
  // The five-color activation is separate from the Relic's fixing.
  const fiveColorToken = card.name === "Dragonbroods' Relic";
  const globe = card.name === 'Dragonstorm Globe';
  return {
    bite: powerRemoval(text),
    touch: creature && /(?:^|\n)Deathtouch\b/i.test(text) && Number(card.printedPower) > 0,
    biteBody: creature && Number(card.printedPower) > 0,
    graveFuel: /(?:^|, |you may )mill (?:two|three|four|\d+) cards|(?:the rest|the other) into your graveyard|then discard a card/i.test(text),
    gravePayoff: recursion || /\bharmonize\b|exile this card from your graveyard|return this card from your graveyard|from your graveyard on top of your library/i.test(text),
    slowRecovery: recursion && card.manaValue >= 4 && !creature && !/deals damage/i.test(text),
    fiveColorToken,
    dragon, dragonSource: dragon || (!fiveColorToken && /create [^.]*Dragon creature token/i.test(text)),
    behold: /behold a Dragon/i.test(card.rulesText),
    globe, forecaster: card.name === 'Dragonstorm Forecaster',
    tutorTarget: globe || card.name === 'Boulderborn Dragon',
    dragonologist: card.name === 'Dragonologist',
    omen: omen && payable(omen) ? omen : null
  };
}

function dragonSynergy(r, count, add) {
  if (r.fiveColorToken) add(-3, 'fixing taps a creature · Dragon activation needs all five colors');
  if (r.touch || r.bite) {
    const partners = count(c => r.touch ? c.bite : c.touch);
    const copies = count(c => r.touch ? c.touch : c.bite);
    if (partners) add(Math.min(5, 2 * partners) / (copies >= partners ? 2 : 1),
      r.touch ? 'deathtouch works with ' + partners + ' creature-damage spell' + (partners === 1 ? '' : 's')
        : partners + (partners === 1 ? ' creature has' : ' creatures have') + ' deathtouch');
  }
  if (r.gravePayoff) {
    const fuel = count(c => c.graveFuel);
    if (fuel) add(Math.min(3, fuel * 0.6), fuel + (fuel === 1 ? ' card' : ' cards') + ' can fill the graveyard');
  }
  if (r.graveFuel) {
    const payoffs = count(c => c.gravePayoff);
    const fuel = 1 + count(c => c.graveFuel);
    if (payoffs) add(Math.min(1.5, Math.round(30 * payoffs / fuel) / 10), 'fills the graveyard for other cards');
  }
  if (r.slowRecovery && count(c => c.slowRecovery)) add(-8, 'another expensive recovery spell needs graveyard targets');
  if (r.behold) {
    const dragons = count(c => c.dragon);
    if (dragons) add(Math.min(3, dragons * 0.6), dragons + (dragons === 1 ? ' Dragon card' : ' Dragon cards') + ' to behold');
  }
  if (r.dragon) {
    const spells = count(c => c.behold);
    if (spells) add(Math.min(2, spells * 0.5), 'supports ' + spells + ' behold spell' + (spells === 1 ? '' : 's'));
  }
  if (r.forecaster) {
    const targets = count(c => c.tutorTarget);
    const others = count(c => c.forecaster);
    if (targets) add(Math.min(7, 3 + 2 * targets) / (others >= targets ? 2 : 1),
      targets + ' Forecaster search target' + (targets === 1 ? '' : 's') + ' in pool');
    else if (count(() => true) >= 10) add(-5, 'no Forecaster search targets in pool');
  }
  if (r.tutorTarget) {
    const tutors = count(c => c.forecaster);
    if (tutors) add(Math.min(5, 3 + tutors), 'searchable by Dragonstorm Forecaster');
  }
  if (r.globe) {
    const dragons = count(c => c.dragonSource);
    if (dragons) add(Math.min(5, dragons), dragons + ' Dragon sources for Globe counters');
  }
  if (r.dragonSource && count(c => c.globe)) add(2, 'Dragonstorm Globe adds a counter on entry');
  if (r.dragonologist) {
    const hits = count(c => c.dragon || c.spell);
    if (hits) add(Math.min(5, hits / 2), hits + ' instant, sorcery or Dragon cards in pool');
  }
}

module.exports = { monumentFit, splashOption, usableFilter, powerRemoval, omenFor, isDragonstorm, supportedClans, dragonRoles, dragonSynergy };
