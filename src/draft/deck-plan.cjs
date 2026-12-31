'use strict';

const { trekRoles, trekPlan } = require('./star-trek.cjs');
const { dragonRoles } = require('./dragonstorm.cjs');

// Arena's front face often omits the Adventure. Reuse the bundled face data
// only within its set. The back half may require a different color.
const adventures = new Map(require('./synergies/woe-cards.json')
  .filter(c => c.adventure).map(c => [c.name, c.adventure]));

function scryFilterLand(card) {
  const text = card.rulesText || '';
  return /\bLand\b/i.test(card.typeLine) && !/\benters[^.]*\btapped\b/i.test(text)
    && /\bwhen [^.]*enters[^.]*, scry 1\b/i.test(text) && /\{T\}: Add \{C\}/i.test(text)
    && /\{1\},? \{T\}: Add one mana of any color/i.test(text);
}

// Use the same payable faces for draft and construction. Keep the original
// front face intact for mana, creature slots, and all source measurements.
function supportRoles(card, setCode, payable) {
  const adventure = card.adventure || card.cardFaces?.find(f => /\bAdventure\b/i.test(f.typeLine))
    || (String(setCode).toUpperCase() === 'WOE' && adventures.get(card.name));
  const playableAdventure = Boolean(adventure?.manaCost && payable(adventure));
  const adventureText = playableAdventure ? adventure.oracleText || adventure.rulesText || '' : '';
  const front = card.rulesText || '';
  const text = (front + '\n' + adventureText).replace(/\b(?:each |target |an? )?opponents? creates? [^.\n]*/gi, '');
  const creature = /\bCreature\b/i.test(card.typeLine);
  const creatureToken = /\bcreate\b[^.\n]*\bcreature tokens?\b/i.test(text);
  const tokenBurst = /\bcreate (?:two|three|four|five|X|\d{2,}|[2-9])\b[^.\n]*\bcreature tokens?/i.test(text);
  const dies = /\b(?:nontoken )?creature you control dies\b|creature that died under your control this turn/i.test(front);
  const selfSacrifice = creature && /sacrifice this creature\s*[:,]/i.test(front);
  const teamAttack = /\bcreatures you control (?:get \+\d+\/|gain (?:menace|trample))/i.test(front);
  const celebration = /\bcelebration\b|two or more nonland permanents entered the battlefield under your control this turn/i.test(front);
  const outlet = /(?:^|[.,:\n—]\s*|you may )sacrifice (?:another |an? )(?:creature|permanent)\s*[:,.]|target creature you control [^.]+\. Then sacrifice it\b/i;
  return {
    adventure: Boolean(adventure), playableAdventure, adventureText,
    creatureToken, dies, selfSacrifice,
    tokenDeaths: dies && !/\bnontoken creature you control dies\b/i.test(front),
    ratMaker: creatureToken && /\bcreate\b[^.\n]*\bRat creature tokens?\b/i.test(text),
    teamAttack, celebration, pressurePayoff: teamAttack || celebration || dies,
    teamTrick: !creature && /\bcreatures you control get \+\d+\/[^.]*until end of turn/i.test(front),
    outlet: outlet.test(text),
    treasure: /\bcreate\b[^.\n]*\bTreasure tokens?\b/i.test(text),
    needsOutlet: /\bEnchantment\b/i.test(card.typeLine)
      && /^when (?:this enchantment|[^.\n]+) is put into a graveyard from the battlefield, draw (?:two|three|four|\d+) cards\.?$/i.test(front.trim()),
    enchantmentOutlet: /(?:^|\n)bargain\b|\bsacrifice (?:another |an? )(?:enchantment|permanent)\b|\bdestroy target enchantment\. If [^.]*you controlled\b/i.test(text),
    upkeepCost: /beginning of your upkeep[^.]*sacrifice an artifact, enchantment, or token\. If you don['’]t, tap/i.test(front),
    fodder: /\b(?:Artifact|Enchantment)\b/.test(card.typeLine) || /\bcreate\b[^.\n]*\btokens?\b/i.test(text),
    multiplePermanents: tokenBurst || (creature && /\bwhen [^.]*enters[^.]*create [^.]*token/i.test(front)
      && !/\bopponents? creates?\b/i.test(front))
  };
}

function planRoles(card, setCode, payable, colors) {
  const text = card.rulesText || '';
  const creature = /\bCreature\b/i.test(card.typeLine);
  const spell = !creature && /\b(?:Instant|Sorcery)\b/i.test(card.typeLine);
  const attackReady = creature && !/\bdefender\b|enters[^.]*stun counter|can['’]t attack/i.test(text);
  return {
    ...supportRoles(card, setCode, payable),
    ...dragonRoles(card, setCode, payable),
    ...trekRoles(card, setCode, colors),
    spell,
    noncreature: !creature && !/\bLand\b/i.test(card.typeLine),
    noncreaturePayoff: /whenever you cast a noncreature spell|reveal a noncreature,? nonland card/i.test(text),
    spellPayoff: /\bwhenever you cast (?:an? |your (?:first|second) )?instant or sorcery spell\b/i.test(text),
    bigSpellPayoff: /\bwhenever you cast a spell with mana value (?:5|five) or greater\b/i.test(text),
    bigSpell: card.manaValue >= 5,
    graveyardDamage: /deals? X damage to (?:target creature|any target).*cards in your graveyard.*instant.*sorcery/is.test(text),
    countsAdventures: /\bhave an Adventure\b/i.test(text),
    earlyAttacker: attackReady && card.manaValue <= 3 && (Number(card.printedPower) >= 2 || /\bhaste\b/i.test(text)),
    cheapAttacker: attackReady && card.manaValue > 0 && card.manaValue <= 2 && (Number(card.printedPower) >= 2 || /\b(?:flying|menace|haste)\b/i.test(text)),
    defender: creature && /\bdefender\b/i.test(text),
    temporaryTheft: /\bgain control of target (?:\w+ )?creature until end of turn\b/i.test(text)
  };
}

// One entry per physical card. An Adventure contributes an optional cast,
// never an extra spell slot, and a payoff cannot provide its own support.
function planCounts(cards) {
  const counts = { bite: 0, touch: 0, biteBody: 0, graveFuel: 0, gravePayoff: 0,
    dragonSource: 0, omen: 0, forecaster: 0, tutorTarget: 0, globe: 0, noncreature: 0, noncreaturePayoff: 0, spell: 0, adventure: 0, playableAdventure: 0, spellPayoff: 0, bigSpellPayoff: 0, bigSpell: 0, earlyAttacker: 0,
    artifactBody: 0, artifactPayoff: 0, fourPlus: 0,
    outlet: 0, temporaryTheft: 0, celebration: 0, multiplePermanents: 0,
    cheapAttacker: 0, creatureToken: 0, ratMaker: 0, teamAttack: 0, teamTrick: 0, pressurePayoff: 0 };
  if (cards.some(c => c.roles.trek)) {
    Object.assign(counts, { beam: 0, reentry: 0, exitPayoff: 0, exitSource: 0, selfMill: 0,
      landfall: 0, extraLand: 0, landReplay: 0, landSearch: 0, earlyBody: 0 });
  }
  for (const { roles, quantity } of cards) {
    for (const key of Object.keys(counts)) if (roles[key]) counts[key] += Number(quantity) || 1;
  }
  return counts;
}

function supportsSpells(counts) {
  return counts.spellPayoff >= 2 && counts.spell >= 8 && counts.spell + counts.playableAdventure >= 10;
}

// Require a way to turn extra bodies into damage. Tokens alone also occur
// in slower decks. Only distinct card slots count toward the payoff floor.
function supportsPressure(counts) {
  return counts.creatureToken >= 4 && counts.cheapAttacker >= 3 && counts.pressurePayoff >= 2
    && (counts.teamAttack > 0 || counts.celebration > 0);
}

function pressurePlan(counts) {
  return supportsPressure(counts) && !trekPlan(counts) && !supportsSpells(counts)
    && !(counts.artifactBody >= 6 && counts.artifactPayoff >= 2)
    && !(counts.noncreaturePayoff >= 2 && counts.noncreature >= 7);
}

function pressureFit(card, counts) {
  const r = card.roles;
  if (r.cheapAttacker) {
    // Bound the total value of the early curve. Adding a ninth attacker
    // should never erase the credit on the first eight.
    const bonus = Math.min(3, 24 / (counts.cheapAttacker + 1));
    return { score: Math.round(bonus * 10) / 10, detail: counts.cheapAttacker
      + (counts.cheapAttacker === 1 ? ' other attacker' : ' other attackers') + ' at one or two mana' };
  }
  if (r.teamTrick && counts.teamTrick) {
    return { score: -4, detail: 'another team pump already needs attackers' };
  }
  if (r.defender) return { score: -5, detail: 'defender cannot join the attack' };
  if (r.celebration && counts.multiplePermanents >= 3) {
    return { score: 2, detail: 'celebration rewards a wide attack' };
  }
  return null;
}

function celebrationFit(roles, counts) {
  if (roles.celebration && counts.multiplePermanents) {
    const n = counts.multiplePermanents;
    return { score: Math.min(3, n), detail: n + (n === 1 ? ' card' : ' cards') + ' can enable celebration' };
  }
  if (roles.multiplePermanents && counts.celebration) return { score: 2, detail: 'can supply two permanents for celebration' };
  return null;
}

function describePlan(counts, cards = []) {
  const trek = trekPlan(counts);
  if (trek) return trek;
  const tactics = [];
  if (counts.bite >= 2 && counts.touch >= 2) {
    tactics.push(counts.touch + ' deathtouch creatures pair with ' + counts.bite + ' damage spells');
  }
  if (counts.graveFuel >= 3 && (counts.gravePayoff >= 2 || (tactics.length && counts.gravePayoff))) {
    const payoff = counts.gravePayoff === 1 && cards.find(c => c.roles.gravePayoff);
    tactics.push(counts.graveFuel + ' cards fill the graveyard for ' + (payoff ? payoff.name : counts.gravePayoff + ' payoffs'));
  }
  if (tactics.length) {
    if (counts.dragonSource >= 3) tactics.push('Dragons for the late game');
    return tactics.join(' · ');
  }
  if (counts.dragonSource >= 4 && (counts.globe || counts.omen)) {
    return ['Dragons · ' + counts.dragonSource + ' sources', counts.omen && counts.omen + ' castable Omen faces',
      counts.forecaster && counts.tutorTarget && counts.tutorTarget + ' Forecaster targets'].filter(Boolean).join(' · ');
  }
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
  if (supportsPressure(counts)) {
    const makers = counts.ratMaker >= 4 ? counts.ratMaker + ' Rat makers' : counts.creatureToken + ' creature token makers';
    return 'Go wide · ' + counts.cheapAttacker + ' early attackers at one or two mana · ' + makers;
  }
  if (counts.temporaryTheft && counts.outlet) return 'Temporary control · ' + counts.outlet + ' creature sacrifice outlet' + (counts.outlet === 1 ? '' : 's');
  if (counts.earlyAttacker >= 8) return 'Early pressure · ' + counts.earlyAttacker + ' potential attackers at three mana or less';
  return null;
}

// Construction points are bounded heuristics. They never change source
// ratings. Counts describe the other cards in this proposed main deck.
function planFit(card, counts, pressure = false) {
  const r = card.roles;
  const reasons = [];
  const add = (score, detail) => reasons.push({ score, detail });
  if (r.earlyBody && trekPlan(counts)) {
    const bonus = Math.min(4, 20 / (counts.earlyBody + 1));
    add(Math.round(bonus * 10) / 10, counts.earlyBody + ' other potential blockers at one or two mana');
  }
  if (pressure) {
    const fit = pressureFit(card, counts);
    if (fit) add(fit.score, fit.detail);
  }
  // Creature-dependent removal competes for slots with the bodies it
  // needs. Re-evaluate this balance after every proposed cut.
  if (r.bite && counts.bite >= 2) {
    const short = Math.min(5, 10 + counts.bite - counts.biteBody);
    if (short > 0) add(-short, counts.biteBody + ' creatures with power for ' + (counts.bite + 1) + ' damage spells');
  }
  if (r.biteBody && counts.bite >= 2 && counts.biteBody < 13) {
    add(1, 'can deal damage through ' + counts.bite + ' spells');
  }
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
    const bonus = Math.min(pressure && !counts.spellPayoff ? 2 : 10, Math.max(-4, Math.round((density - 5) * 1.5)));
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
  if (counts.spellPayoff && (!pressure || counts.spellPayoff >= 2) && (r.spell || r.playableAdventure) && !r.temporaryTheft) {
    add(Math.min(3, counts.spellPayoff) * (r.spell ? 1 : 0.5),
      (r.spell ? 'cast' : 'Adventure') + ' supports ' + counts.spellPayoff + ' spell payoff' + (counts.spellPayoff === 1 ? '' : 's'));
  }
  const celebration = celebrationFit(r, counts);
  if (celebration) add(celebration.score, celebration.detail);
  return { score: reasons.reduce((sum, reason) => sum + reason.score, 0), reasons };
}

module.exports = { supportRoles, scryFilterLand, planRoles, planCounts, supportsSpells, supportsPressure, pressurePlan, pressureFit, celebrationFit, describePlan, planFit };
