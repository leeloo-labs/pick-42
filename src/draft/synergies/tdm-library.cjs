'use strict';

const cards = require('./tdm-cards.json');
const reviewed = require('./tdm-reviewed.cjs');

// A rule supplies one concrete play for a known payoff and verified rules
// text. Run both directions, with individual reviews taking precedence.
function pattern(a, b, add) {
  const spell = (title, detail, trace) => add([a.id, b.id], title, detail, trace, 'pattern');
  const after = (title, detail) => add([b.id, a.id], title, detail, 'board', 'pattern');
  const mobilize = b.oracleText.match(/^Mobilize (\d+)/m);
  if (mobilize) {
    const n = Number(mobilize[1]);
    const cost = amount => amount ? '{' + amount + '}{W}' : '{W}';
    const warriors = n + (n === 1 ? ' Warrior' : ' Warriors');
    if (a.id === 26) after('Snare before blockers for ' + cost(3 - n), 'Attack with ' + b.name + ' alone. Once mobilize adds ' + warriors + ', all ' + (n + 1) + ' attackers count toward the discount. Flash in Static Snare before blockers are declared.');
    if (a.id === 23) after('A second main phase discount', 'If ' + b.name + ' and its ' + warriors + ' survive combat, those creatures alone bring Salt Road Packbeast down to ' + cost(4 - n) + '. Cast it and draw before the end step sacrifice.');
    if (a.id === 29) after('A card from a departing Warrior', 'Flash in Sunpearl Kirin while the mobilize sacrifice is on the stack. Returning a surviving Warrior draws a card even though the token then ceases to exist.');
    if (a.id === 78) after('Trade a Warrior for two cards', 'Target an unboosted 1/1 Warrior from mobilize. It becomes 2/0 and dies, triggering the draw immediately. A surviving token can also pay this off after combat.');
    if (a.id === 191) spell('Draw before the sacrifice resolves', 'With the mobilize sacrifice on the stack, pay {1} and sacrifice a surviving Warrior to draw. Repeat for each remaining token you can afford.', 'board');
    if (a.id === 235) spell('Mobilize twice for ' + (2 * n) + ' Warriors', 'Choose Mardu. Attacking with ' + b.name + ' triggers mobilize twice, adding ' + (2 * n) + ' tapped and attacking Warriors. Both groups have an end step sacrifice.', 'board');
    if (a.id === 237) spell('Keep the mobilized Warriors', 'With Zurgo still in play during your end step, the delayed sacrifice cannot take surviving Warrior tokens. It does not try again next turn.', 'board');
    if (a.id === 207) spell('Resolve mobilize before the pump', 'Attack with just ' + b.name + '. Target it with Marshal and stack mobilize above that trigger. With all attackers still present, Marshal gives +' + (n + 1) + '/+' + (n + 1) + ' when the trigger resolves.', 'board');
    if (a.id === 173) spell('Deathtouch on the extra attackers', 'While the Butcher is in play, mobilize on ' + b.name + ' adds ' + warriors + ' with deathtouch for the duration of the attack. The Butcher can stay out of combat.', 'board');
  }

  const harmonize = /^Harmonize \{/m.test(b.oracleText);
  const renew = /^Renew —/m.test(b.oracleText);
  if (harmonize && a.id === 116) spell('Loot before the spell resolves', 'Tap Rescue Leopard to reduce the harmonize cost of ' + b.name + '. Its tap trigger lets you discard and draw before the spell resolves, even if the Leopard just entered.', 'no-cast');
  if (harmonize && a.id === 164) spell('Check the top card before resolution', 'Tap Traveling Botanist while paying for harmonize. Its trigger lets you take a land or put the top card into your graveyard before ' + b.name + ' resolves.', 'no-cast');
  if (harmonize || renew) {
    const leaves = renew ? 'Activating renew exiles ' + b.name + ' as a cost.' : 'Casting ' + b.name + ' with harmonize moves it from your graveyard to the stack.';
    const before = renew ? ' before the renew ability resolves.' : ' before the spell resolves.';
    if (a.id === 44) spell('Make a Zombie while the stack is busy', leaves + ' On your turn, an untapped Essence Anchor can now tap for a Zombie Druid' + before, 'no-cast');
    if (a.id === 135) spell('Grow the Hunter before resolution', leaves + ' On your turn, Attuned Hunter gets a +1/+1 counter' + before, 'no-cast');
    if (a.id === 199) spell('A Treasure before resolution', leaves + ' On your turn, Goldkeeper creates a Treasure' + before + ' The original cost is already paid.', 'no-cast');
    if (a.id === 201) spell('Draw on leaving the graveyard', leaves + ' If this is the first card to leave your graveyard on your turn with Skimmer in play, draw' + before, 'no-cast');
  }

  if (b.id === 255 || /^G1(?:09|1[0-3])$/.test(b.id)) {
    if (a.id === 189) spell('Reuse the same land search', 'Choose Sultai. Play ' + b.name + ' from your graveyard on a later turn and sacrifice it again. Each replay uses a land play and still requires paying the activation cost.', 'no-cast');
    if (a.id === 179) spell('Two Dragons from one land play', 'With Dragonback Assault in play, play ' + b.name + ' for one 4/4 Dragon. Sacrifice it to find a land. The fetched land entering triggers a second Dragon.', 'no-cast');
    if (a.id === 149) spell('One more counter from the land search', 'Sacrifice ' + b.name + ' before Lasyd Prowler’s renew ability resolves. The sacrificed land counts toward X as long as it stays in your graveyard.', 'no-cast');
  }
  if (a.id === 101 && /^G10[4-8]$/.test(b.id)) spell('Bypass seven colored mana symbols', 'If ' + b.name + ' is the first nonland card exiled, its mana value of seven is within Breaching Dragonstorm’s limit. You can cast it for free if you have any required targets, or take it into hand.');
  if ([238, 244, 245, 247, 248].includes(b.id)) {
    if (a.id === 5) spell('The Monument can only find a land', 'The basic land search triggers when ' + b.name + ' enters. Clarion Conqueror prevents activating its token ability, even on your own turn.', 'caution');
    if (a.id === 34) spell('Recover the Monument and trigger flurry', 'After sacrificing ' + b.name + ', cast Wayspeaker Bodyguard as your first spell. The Monument costs two, so you can return it, cast it as your second spell, tap a creature and search again.');
  }
}

function createTdmLibrary() {
  const lookup = new Map(cards.map((card, index) => [card.id, { ...card, index }]));
  const entries = new Map();
  function add(ids, title, detail, trace, origin = 'reviewed') {
    const group = ids.map(id => lookup.get(String(id).startsWith('O') ? Number(id.slice(1)) : id));
    if (group.some(card => !card) || new Set(group).size !== ids.length) throw new Error('Invalid TDM interaction ' + ids);
    const key = [...group].sort((a, b) => a.index - b.index).map(c => c.id).join('-');
    if (entries.has(key)) {
      if (origin === 'reviewed') throw new Error('Duplicate TDM interaction ' + key);
      return;
    }
    const spells = ids.length === 2 && trace !== 'no-cast' && !group.some(c => /\bLand\b/.test(c.typeLine))
      ? group.map((card, i) => String(ids[i]).startsWith('O') ? card.omen.arenaId : card.arenaId) : null;
    entries.set(key, { key, title, detail, ids: group.map(c => c.id), spells, trace, origin, caution: trace === 'caution' });
  }
  for (const [ids, title, detail, trace] of reviewed) add(ids, title, detail, trace);
  let screened = 0;
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      pattern(cards[i], cards[j], add);
      pattern(cards[j], cards[i], add);
      screened++;
    }
  }
  return { set: 'TDM', cards, screened, entries: [...entries.values()] };
}
module.exports = { createTdmLibrary };
