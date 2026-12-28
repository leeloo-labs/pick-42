'use strict';

// Arena's front face often omits the Adventure. Reuse the bundled face data
// only within its set. The back half may require a different color.
const adventures = new Map(require('./synergies/woe-cards.json')
  .filter(c => c.adventure).map(c => [c.name, c.adventure]));

function planRoles(card, setCode, payable) {
  const text = card.rulesText || '';
  const creature = /\bCreature\b/i.test(card.typeLine);
  const spell = !creature && /\b(?:Instant|Sorcery)\b/i.test(card.typeLine);
  const adventure = card.adventure || card.cardFaces?.find(f => /\bAdventure\b/i.test(f.typeLine))
    || (String(setCode).toUpperCase() === 'WOE' && adventures.get(card.name));
  const playableAdventure = Boolean(adventure?.manaCost && payable(adventure));
  const attackReady = creature && !/\bdefender\b|enters[^.]*stun counter|can['’]t attack/i.test(text);
  const tokenBurst = /\bcreate (?:two|three|four|five|X|\d{2,}|[2-9])\b[^.]*creature tokens/i.test(text);
  const outlet = /(?:^|[.,:\n—]\s*|you may )sacrifice (?:another |an? )(?:creature|permanent)\s*[:,.]|target creature you control [^.]+\. Then sacrifice it\b/i;
  return {
    spell,
    noncreature: !creature && !/\bLand\b/i.test(card.typeLine),
    noncreaturePayoff: /whenever you cast a noncreature spell|reveal a noncreature,? nonland card/i.test(text),
    adventure: Boolean(adventure),
    playableAdventure,
    spellPayoff: /\bwhenever you cast (?:an? |your (?:first|second) )?instant or sorcery spell\b/i.test(text),
    bigSpellPayoff: /\bwhenever you cast a spell with mana value (?:5|five) or greater\b/i.test(text),
    bigSpell: card.manaValue >= 5,
    graveyardDamage: /deals? X damage to (?:target creature|any target).*cards in your graveyard.*instant.*sorcery/is.test(text),
    countsAdventures: /\bhave an Adventure\b/i.test(text),
    earlyAttacker: attackReady && card.manaValue <= 3 && (Number(card.printedPower) >= 2 || /\bhaste\b/i.test(text)),
    temporaryTheft: /\bgain control of target (?:\w+ )?creature until end of turn\b/i.test(text),
    outlet: outlet.test(text) || (playableAdventure && outlet.test(adventure.oracleText || adventure.rulesText || '')),
    celebration: /\bcelebration\b|two or more nonland permanents entered the battlefield under your control this turn/i.test(text),
    multiplePermanents: tokenBurst || (creature && /\bwhen [^.]*enters[^.]*create [^.]*token/i.test(text))
  };
}

// One entry per physical card. An Adventure contributes an optional cast,
// never an extra spell slot, and a payoff cannot provide its own support.
function planCounts(cards) {
  const counts = { noncreature: 0, noncreaturePayoff: 0, spell: 0, adventure: 0, playableAdventure: 0, spellPayoff: 0, bigSpellPayoff: 0, bigSpell: 0, earlyAttacker: 0,
    artifactBody: 0, artifactPayoff: 0, fourPlus: 0,
    outlet: 0, temporaryTheft: 0, celebration: 0, multiplePermanents: 0 };
  for (const { roles } of cards) {
    for (const key of Object.keys(counts)) if (roles[key]) counts[key]++;
  }
  return counts;
}

function supportsSpells(counts) {
  return counts.spellPayoff >= 2 && counts.spell >= 8 && counts.spell + counts.playableAdventure >= 10;
}

function describePlan(counts) {
  if (counts.artifactBody >= 6 && counts.artifactPayoff >= 2) {
    return 'Artifact creatures · ' + counts.artifactBody + ' sources · ' + counts.artifactPayoff + ' team bonuses';
  }
  if (supportsSpells(counts)) {
    const extra = counts.playableAdventure ? ' plus ' + counts.playableAdventure + ' on-color Adventure' + (counts.playableAdventure === 1 ? '' : 's') : '';
    return 'Spells · ' + counts.spell + ' instants and sorceries' + extra + ' support ' + counts.spellPayoff + ' cast triggers.';
  }
  if (counts.noncreaturePayoff >= 2 && counts.noncreature >= 7) {
    return 'Spells · ' + counts.noncreature + ' noncreature spells support ' + counts.noncreaturePayoff + ' payoffs.';
  }
  if (counts.temporaryTheft && counts.outlet) return 'Temporary control · ' + counts.outlet + ' creature sacrifice outlet' + (counts.outlet === 1 ? '' : 's');
  if (counts.earlyAttacker >= 8) return 'Early pressure · ' + counts.earlyAttacker + ' potential attackers at three mana or less';
  return null;
}

// Construction points are bounded heuristics. They never change source
// ratings. Counts describe the other cards in this proposed main deck.
function planFit(card, counts) {
  const r = card.roles;
  const reasons = [];
  const add = (score, detail) => reasons.push({ score, detail });
  if (r.costlyDraw && counts.fourPlus >= 10) {
    add(-Math.min(8, 2 * (counts.fourPlus - 9)), counts.fourPlus + ' other spells at four mana or more');
  }
  if (r.landNames && counts.fourPlus >= 8) {
    const floor = card.manaValue - r.landNames;
    if (floor >= 6) add(-Math.min(18, (floor - 5) * 8),
      'at least ' + floor + ' mana with ' + r.landNames + ' projected land names');
  }
  if (r.temporaryTheft) {
    // Borrowing a blocker matters most when attacking or sacrificing it.
    // Separate a single outlet from a deck that can reliably draw one.
    const pressure = Math.min(1, Math.max(0, counts.earlyAttacker - 3) / 5);
    const support = Math.max(pressure, Math.min(1, counts.outlet * 0.7));
    const penalty = Math.round((1 - support) * (16 + Math.min(5, counts.temporaryTheft * 5)));
    add(-penalty, 'temporary control · ' + counts.earlyAttacker + ' early attacker' + (counts.earlyAttacker === 1 ? '' : 's')
      + ' · ' + counts.outlet + ' creature sacrifice outlet' + (counts.outlet === 1 ? '' : 's'));
  } else if (r.outlet && counts.temporaryTheft) {
    add(2, 'can sacrifice a borrowed creature');
  }
  if (r.noncreaturePayoff) add(Math.max(-3, Math.min(5, counts.noncreature - 5)),
    counts.noncreature + ' other noncreature spells');
  if (r.noncreature && counts.noncreaturePayoff) add(Math.min(2, counts.noncreaturePayoff),
    'supports ' + counts.noncreaturePayoff + ' noncreature spell payoff' + (counts.noncreaturePayoff === 1 ? '' : 's'));
  if (r.spellPayoff) {
    const density = counts.spell + 0.5 * counts.playableAdventure;
    const bonus = Math.min(10, Math.max(-4, Math.round((density - 5) * 1.5)));
    if (bonus) add(bonus, counts.spell + ' instants and sorceries · ' + counts.playableAdventure + ' on-color Adventures');
  }
  if (r.graveyardDamage) {
    const fuel = counts.spell + (r.countsAdventures ? counts.adventure : 0);
    if (fuel >= 5) add(Math.min(6, Math.floor(fuel / 2)), fuel + ' other cards can increase graveyard damage');
  }
  // Count only printed mana values. An X spell may also qualify during play.
  if (r.bigSpellPayoff) {
    add(Math.min(6, counts.bigSpell * 2 - 3), counts.bigSpell + ' other cards with mana value 5 or greater');
  }
  if (r.bigSpell && counts.bigSpellPayoff) add(Math.min(2, counts.bigSpellPayoff), 'supports a mana value 5+ cast trigger');
  if (counts.spellPayoff && (r.spell || r.playableAdventure) && !r.temporaryTheft) {
    add(Math.min(3, counts.spellPayoff) * (r.spell ? 1 : 0.5),
      (r.spell ? 'cast' : 'Adventure') + ' supports ' + counts.spellPayoff + ' spell payoff' + (counts.spellPayoff === 1 ? '' : 's'));
  }
  if (r.multiplePermanents && counts.celebration) add(2, 'can supply two permanents for celebration');
  if (r.celebration && counts.multiplePermanents) add(Math.min(3, counts.multiplePermanents), counts.multiplePermanents + ' cards can enable celebration');
  return { score: reasons.reduce((sum, reason) => sum + reason.score, 0), reasons };
}

module.exports = { planRoles, planCounts, supportsSpells, describePlan, planFit };
