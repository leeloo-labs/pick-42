'use strict';

const cards = require('./trk-cards.json');
const reviewed = require('./trk-reviewed.cjs');

// Compare in both directions. Restrict each pattern to a specific play, so
// sharing a type, color or theme alone never creates an interaction.
function interaction(a, b) {
  const text = b.oracleText;
  if (a.id === 5 && b.id === 170) {
    return ['Four charges on the first tap', 'Sarcophagus gives Boimler an extra point of power. When he taps to station, his trigger resolves first and turns the three charges into four.'];
  }
  if (a.id === 5 && /\bSpacecraft\b/.test(b.typeLine) && /\bStation\b/.test(text)) {
    return ['An extra charge on the first tap', 'Boimler taps as the station cost. His trigger resolves before the station ability, so his base two power adds three charges. Later counter placements get the bonus for the rest of the turn.'];
  }
  if (a.id === 37 && /\bSpacecraft\b/.test(b.typeLine) && /\bStation\b/.test(text)) {
    return ['Draw before takeoff', 'On the turn this ship enters under your control, tapping Sulu to station it draws a card. This works even if Sulu just entered and the ship stays below its station threshold.'];
  }
  if (a.id === 233 && b.id !== 228 && /\bSaga\b/.test(b.typeLine)) {
    return ['Two chapters in one turn', 'Casting the Saga with Dathon in play draws a card and deals 2 to each opponent. After chapter I resolves, two mana at sorcery speed adds another lore counter and triggers chapter II.'];
  }
  if (a.id === 223 && /When this land enters untapped, choose/.test(text)) {
    return ['An early dilemma', 'Warp Speed lets this land enter untapped even with fewer than two other lands. The entry trigger gives you a choice of modes and counts as a dilemma.'];
  }
  if (/Whenever you face a dilemma,/.test(a.oracleText) && /When this land enters untapped, choose/.test(text)) {
    const payoff = {
      67: 'Jett gets a counter before she attacks or stations a ship.',
      73: 'The Adjudicator gets a counter before combat.',
      106: 'Garak drains 2 life from each opponent.',
      108: 'With Lorca in your graveyard, paying one black mana returns him to hand.',
      120: 'The Operative drains 1 life from each opponent.',
      132: 'You can return the enchantment to hand and cast it again for another choice.',
      252: 'Seven draws before the land’s chosen effect resolves.'
    }[a.id];
    if (payoff) return ['A dilemma from a land drop', 'When this land enters untapped, choosing its mode counts as facing a dilemma. ' + payoff];
  }
  if (/Whenever .*cards? leaves? your graveyard/.test(a.oracleText) && /\bBeam me up \{/.test(text)) {
    const payoff = {
      96: 'Blastoneuron drains 1 life from each opponent.',
      128: 'Sela creates a tapped 2/2 Romulan.',
      202: 'The Stalker makes a 3/3 Illusion on the first such event each turn.',
      255: 'Vash draws a card on the first such event each turn.'
    }[a.id];
    if (payoff) return ['Trigger on the way to the stack', 'Casting the spell from your graveyard with beam me up moves it to the stack. If you return a different creature to pay the cost, the payoff stays in play. ' + payoff];
  }
  if (a.id === 262 && /Whenever .*cards? leaves? your graveyard/.test(text)) {
    return ['A trigger on each turn', 'For one mana and a tap, the Specialist puts a card from your graveyard under your library. Using it on the opponent’s turn can trigger the payoff again after your own turn.'];
  }
  if (a.id === 174 && /\bBeam me up \{/.test(text)) {
    return ['Three pings from one spell', 'With the Analyst ready, tap it before casting the spell, then again after it untaps. Casting the spell a second time through beam me up untaps the Analyst for a third ping. The second cast needs another creature to return.'];
  }
  if (a.id === 74 && /draw (?:a card|two cards), then discard/i.test(text) && !/target player/i.test(text)) {
    return ['Double the draw, keep the discard', 'Spock doubles the number of cards you draw. The following discard stays the same size, turning card selection into extra cards in hand.'];
  }
  if (a.id === 201 && /\binvestigate\b/i.test(text)) {
    return ['An Illusion in place of a Clue', 'Each investigation with Holo-Engineer in play creates a 3/3 Illusion artifact creature. The token has no Clue ability to draw a card.'];
  }
  if (a.id === 201 && /create a tapped Planet land token/i.test(text) && /Sacrifice this land/.test(text)) {
    return ['An anomaly costs a land', 'The activation still sacrifices the land. Holo-Engineer replaces the new Planet with a tapped 3/3 Illusion, leaving you down a mana source.', 'caution'];
  }
  if (a.id === 267 && /create a tapped Planet land token/i.test(text)) {
    return ['Copy a mana source', 'Once the Planet token exists, Replicator can make a tapped copy for two mana and a tap. It produces any color after untapping. The copies share a name for strange new worlds.'];
  }
  if (a.id === 249 && /Sacrifice this land:/.test(text)) {
    return ['Replay a sacrificed land', 'After both of Nog’s upgrades, you may play lands from your graveyard and have an extra land play each turn. The sacrificed land can come back during your main phase if a land play remains.'];
  }
  if (a.id === 205 && /create a tapped Planet land token/i.test(text) && /Sacrifice this land/.test(text)) {
    return ['An extra landfall at instant speed', 'With Jake in play, a normal land drop and the Planet created by the activation give two life and a Clue across two landfall triggers. The second trigger needs to resolve on the same turn.'];
  }
  if (a.id === 119 && /exile a card from your hand/i.test(text)) {
    return ['Cast the card you exiled', 'Exiling Vengeful Heart from your hand leaves him available to cast for his normal cost. His permission still follows ordinary creature timing.'];
  }
  if (a.id === 'S19' && /whenever (?:you attack|[^.\n]*attacks,)/i.test(text) && !/only once each turn/.test(text)) {
    return ['Two triggers from one attack', 'Isshin adds a second trigger when the attack condition is met. Both triggers go on the stack separately, with any targets and modes chosen for each.'];
  }
  if (a.id === 'S10' && /When (?:this creature dies|The Duras Sisters die|Tasha Yar dies)/.test(text)) {
    return ['Two death triggers', 'If this creature dies while Drivnod is on the battlefield, its death ability triggers twice. Any timing condition still applies to both triggers.'];
  }
  if (a.id === 'S24' && /[Yy]ou may play (?:it|that card|those cards|the chosen cards)/.test(text) && /exile/i.test(text) && !/owner may play/.test(text)) {
    return ['Treasure from exile', 'Playing a land or casting a spell from exile triggers Prosper once per card played. Exiling the card alone gives no Treasure, and normal land limits still apply.'];
  }
  if (a.id === 44 && /tap (?:up to one )?target creature an opponent controls/i.test(text) && !/untap target/i.test(text)) {
    return ['Set up Excelsior’s removal', 'With the opposing creature already tapped by the first effect, Excelsior can destroy it on entry. The target must still be tapped when that ability resolves.'];
  }
  return null;
}

function createLibrary() {
  const order = new Map(cards.map((card, index) => [card.id, index]));
  const entries = new Map();
  function add(ids, [title, detail, kind], origin) {
    if (ids.some(id => !order.has(id)) || new Set(ids).size !== ids.length) throw new Error(`Invalid TRK cards ${ids}`);
    const key = [...ids].sort((a, b) => order.get(a) - order.get(b)).join('-');
    if (entries.has(key)) {
      if (origin === 'reviewed') throw new Error(`Duplicate interaction ${key}`);
      return;
    }
    const group = ids.map(id => cards[order.get(id)]);
    const spells = ids.length === 2 && kind !== 'no-cast' && !group.some(c => /\bLand\b/.test(c.typeLine))
      ? group.map(c => c.arenaId) : null;
    const trace = kind || (spells && /Creature|Artifact|Enchantment|Planeswalker/.test(group[0].typeLine) ? 'board' : undefined);
    entries.set(key, { key, ids, title, detail, caution: kind === 'caution', origin, spells, trace });
  }
  for (const [ids, ...line] of reviewed) add(ids, line, 'reviewed');
  let screened = 0;
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i], b = cards[j];
      const forward = interaction(a, b);
      const reverse = interaction(b, a);
      if (forward) add([a.id, b.id], forward, 'pattern');
      if (reverse) add([b.id, a.id], reverse, 'pattern');
      screened++;
    }
  }
  return { set: 'TRK', cards, screened, entries: [...entries.values()] };
}

module.exports = { createLibrary, interaction };
