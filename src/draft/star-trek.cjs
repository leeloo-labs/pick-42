'use strict';

// The quoted mana ability belongs to the Planet, not the original land.
// Accept both Arena's grouped activation and the separate Oracle symbols.
function planetActivation(card) {
  if (!/\bLand\b/i.test(card.typeLine) || !/\{T\}: Add \{C\}/.test(card.rulesText)) return null;
  return card.rulesText.match(/\{\d+(?:o|\}\{)([WUBRG])\}, \{T\}, Sacrifice this land:[^\n]*create a tapped Planet land token/i)?.[1] || null;
}

function fillsGraveyard(text) {
  return /\bsurveil \d+|(?:^|, |: )mill (?:two|three|four|\d+) cards|the other into your graveyard/i.test(text);
}

// Spend at most one utility slot. A Planet is worth considering when it
// supplies multiple parts of the selected deck's plan.
function planetOption(lands, colors, counts) {
  if (!counts.landfall) return null;
  let best = null;
  for (const card of lands) {
    const activation = planetActivation(card);
    if (!colors.includes(activation)) continue;
    const links = ['Landfall'];
    if (counts.landReplay) links.push('Replay from the graveyard');
    if (fillsGraveyard(card.rulesText) && counts.exitSource >= 2) links.push('Mill for graveyard value');
    if (links.length > (best?.links.length || 1)) best = { card, activation, links };
  }
  return best;
}

function trekRoles(card, setCode, colors) {
  if (String(setCode).toUpperCase() !== 'TRK') return {};
  const text = card.rulesText || '';
  const creature = /\bCreature\b/i.test(card.typeLine);
  const beam = /(?:^|\n)Beam me up \{/i.test(text);
  const landReplay = /play lands from your graveyard/i.test(text);
  const landfall = /whenever a land you control enters/i.test(text);
  const exitPayoff = /whenever (?:a card leaves|one or more cards leave) your graveyard/i.test(text);
  const activation = planetActivation(card);
  const protection = (/\bInstant\b/i.test(card.typeLine) || /(?:^|\n)Flash\b/i.test(text))
    && /target (?:artifact or )?creature you control gains (?:hexproof|indestructible)/i.test(text);
  return {
    twoColorManaArtifact: colors?.length === 2 && /Artifact/.test(card.typeLine) && !creature && card.manaValue >= 3
      && /\{T\}: Add one mana of any color/i.test(text),
    earlyBody: creature && card.manaValue <= 2 && !/can['’]t block/i.test(text),
    trek: true, creature, beam, landReplay, landfall, exitPayoff, protection, activation,
    // Favor entry effects that cost little to replay after a return.
    reentry: creature && card.manaValue <= 3 && /\bwhen [^,.\n]+ enters,/i.test(text),
    exitSource: beam || landReplay || /(?:exile|return|put) (?:this card|target (?:creature|permanent) card[^.\n]*) from your graveyard/i.test(text),
    selfMill: fillsGraveyard(text),
    extraLand: landReplay || /search your library for a basic land[^.]*onto the battlefield|create a tapped Planet land token/i.test(text),
    landEngine: creature && landfall && /whenever a land you control enters, create [^.]*creature token/i.test(text),
    landSearch: (/search your library for a basic land/i.test(text) && card.manaValue <= 3)
      || /basic landcycling \{2\}/i.test(text)
  };
}

function trekPlan(c) {
  if (c.exitPayoff && c.exitSource >= 3 && c.selfMill >= 2) {
    return ['Graveyard value', c.beam && c.reentry >= 2 && 'Beam me up reuses entry effects',
      c.landfall >= 2 && c.extraLand && 'Landfall'].filter(Boolean).join(' · ');
  }
  if (c.beam >= 3 && c.reentry >= 3) return 'Beam me up · ' + c.reentry + ' low-cost creatures with entry effects';
  if (c.landfall >= 3 && c.extraLand >= 2) return 'Landfall · ' + c.landfall + ' payoffs';
  return null;
}

// Each count describes other physical cards in the active lane or proposed
// main deck. The caller caps the combined bonus across all mechanics.
function trekSynergy(r, pool, count, add) {
  if (!r.trek) return;
  const totals = {};
  const n = key => totals[key] ??= count(other => other[key]);
  const partners = (key, label) => {
    const names = [...new Set(pool.filter(c => c.roles[key]).map(c => c.name.split(',')[0]))];
    return label + names.slice(0, 2).join(' / ');
  };
  if (r.exitSource && n('exitPayoff')) add(Math.min(3, 1.5 * n('exitPayoff')), partners('exitPayoff', 'leaving the graveyard triggers '));
  if (r.exitPayoff && n('exitSource')) add(Math.min(4, n('exitSource')), partners('exitSource', 'graveyard triggers with '));
  if (r.selfMill && n('exitSource') >= 2) add(1, 'fills the graveyard for reuse');
  if (r.beam && n('reentry')) add(Math.min(3, n('reentry')), partners('reentry', 'Beam me up can reuse '));
  if (r.reentry && n('beam')) add(Math.min(2, n('beam')), 'entry effect can repeat with Beam me up');
  if (r.twoColorManaArtifact && n('extraLand') && n('landfall') >= 2) {
    add(-Math.min(4, n('extraLand') * 2), partners('extraLand', 'mana artifact competes with landfall from '));
  }
  // A land that leaves behind another attacker has lasting value.
  if (r.extraLand && n('landfall')) {
    const value = n('landfall') + (n('landEngine') ? 1 : 0);
    add(Math.min(3, value), partners('landfall', 'extra landfall for '));
  }
  if (r.landfall && n('extraLand')) add(Math.min(3, n('extraLand') * (r.landEngine ? 2 : 1)), partners('extraLand', 'extra landfall from '));
  if (r.activation && n('landReplay')) add(2, partners('landReplay', 'replay the sacrificed land with '));
  if (r.protection || r.exitPayoff || r.landReplay || r.landEngine) {
    const supported = (p, other = false) => p.creature && ((p.exitPayoff && n('exitSource') > Number(other && p.exitSource)) ||
      (p.landReplay && (n('landfall') || n('selfMill') > Number(other && p.selfMill))) ||
      (p.landEngine && n('extraLand') > Number(other && p.extraLand)));
    if (!r.protection) {
      if (n('protection') && supported(r)) add(1, partners('protection', 'can be protected by '));
      return;
    }
    // Protect distinct, supported repeatable effects. Multiple copies of a
    // legend do not create multiple independent reasons to add protection.
    const engines = pool.filter(c => supported(c.roles, true));
    const names = [...new Set(engines.map(c => c.name.split(',')[0]))];
    if (names.length) add(Math.min(8, names.length * 2) / (1 + n('protection')), 'protects ' + names.slice(0, 4).join(' / '));
  }
}

module.exports = { planetActivation, planetOption, trekRoles, trekPlan, trekSynergy };
