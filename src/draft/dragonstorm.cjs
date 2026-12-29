'use strict';

const omens = new Map(require('./synergies/tdm-cards.json').filter(c => c.omen).map(c => [c.name, c.omen]));
const clans = { Temur: 'URG', Abzan: 'WBG', Jeskai: 'WUR', Sultai: 'UBG', Mardu: 'WBR' };
const isDragonstorm = set => String(set).toUpperCase() === 'TDM';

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
      if (card.name === 'Dragonstorm Globe') fixing++;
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
    return { name, colors, fixing, anchors, third, supported, score: score + fixing + third };
  }).filter(c => c.fixing && c.supported >= 2 && ((c.anchors && c.third >= 1) || (c.third >= 3 && c.fixing >= 2)))
    .sort((a, b) => b.score - a.score);
}

function omenFor(card, setCode) {
  return isDragonstorm(setCode) ? omens.get(card.name) : null;
}

function dragonRoles(card, setCode, payable) {
  if (!isDragonstorm(setCode)) return {};
  const omen = omens.get(card.name);
  const dragon = /\bDragon\b/.test(card.typeLine);
  const globe = card.name === 'Dragonstorm Globe';
  return {
    dragon, dragonSource: dragon || /create [^.]*Dragon creature token/i.test(card.rulesText),
    behold: /behold a Dragon/i.test(card.rulesText),
    globe, forecaster: card.name === 'Dragonstorm Forecaster',
    tutorTarget: globe || card.name === 'Boulderborn Dragon',
    dragonologist: card.name === 'Dragonologist',
    omen: omen && payable(omen) ? omen : null
  };
}

function dragonSynergy(r, count, add) {
  if (r.behold) {
    const dragons = count(c => c.dragon);
    if (dragons) add(Math.min(3, dragons * 0.6), dragons + ' Dragon cards to behold');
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

module.exports = { omenFor, isDragonstorm, supportedClans, dragonRoles, dragonSynergy };
