'use strict';

const cards = require('./woe-cards.json');
// W numbers are Enchanting Tales. A numbers select the Adventure spell
// for replay evidence while keeping the whole card for drafts and games.
const reviewed = [
  [23, 32, 'Keep the first creature exiled', 'After chapter II, return the Saga to your hand with Celebrant before chapter III triggers. The original exile has no return trigger left. Recasting the Saga can exile another creature.', 'gone'],
  ['W20', 58, 'Draw four for two mana', 'Bargain away Hatching Plans for Johann’s Stopgap. The three-card trigger resolves above the bounce spell. If the target is still legal, the Stopgap returns it and draws a fourth card.', 'gone'],
  [154, 'A221', 'Borrow, attack, then sacrifice', 'Take an opposing creature with Twisted Fealty and put the Wicked Role on it. After combat, Burn Together can make it deal its boosted power to another target, then sacrifice it. The Role going to the graveyard costs each opponent another life.'],
  [95, 32, 'A second discard', 'Return Hopeless Nightmare with Celebrant, scry 2, then replay it for one black mana. The opponent loses another 2 life and discards again if they have a card. Returning it skips its graveyard trigger.', 'gone'],
  [17, 32, 'Keep the Knight and replay Vigil', 'Celebrant returns Vigil and scries 2. The first Knight stays on the battlefield. Recasting Vigil creates a second Knight and supplies both permanents for celebration.', 'gone'],
  [156, 'W17', 'Turn each ping into a draw', 'Enchant the Catapult with Curiosity. Its tap ability can draw a card even outside combat. Tap it before casting an instant or sorcery so the untap trigger gives you another activation.'],
  ['W20', 5, 'Four cards for one white mana', 'Destroy your own Hatching Plans. Break the Spell draws one card when it resolves and the graveyard trigger draws three more afterward.', 'gone'],
  [9, 5, 'Remove your own curse', 'Destroy the Cursed Role on your Courtier. Its printed power and toughness return, it keeps lifelink, and destroying the token draws a card.', 'board'],
  [23, 5, 'Break the story before chapter III', 'Destroy your own Saga after its second chapter resolves and before its third triggers. Break the Spell replaces itself and the exiled creature stays away.', 'gone'],
  [23, 209, 'Reuse a spent chapter', 'Sacrifice the Saga before chapter III triggers using a separate outlet. Neva can return it to hand for another exile. A Saga that already triggered chapter III still returns its original target.'],
  [8, 209, 'Recover the removal Aura', 'Activate Cooped Up to exile the enchanted creature. The unattached Aura goes to your graveyard. Neva can recover it on entry, or grow and scry if she was already in play.'],
  [8, 32, 'Exile costs the Aura', 'With Celebrant’s return trigger targeting Cooped Up, activate the Aura. The Aura normally goes to the graveyard before the return trigger resolves, so this sequence cannot both exile the creature and recover the Aura.', 'caution'],
  [9, 26, 'The curse wins the timing race', 'Return Triumphant attaches a Young Hero Role during resolution. The Courtier’s entry trigger resolves afterward and replaces your Young Hero with a Cursed Role.', 'caution'],
  [9, 108, 'Put the second curse on the first', 'Play Courtier first. Hexmage can put its curse on the already cursed Courtier, leaving Hexmage at full size. The old Role goes to the graveyard.', 'board'],
  [9, 142, 'Restore the Courtier mid-combat', 'Monstrous Rage replaces your Cursed Role with a Monster Role. The Courtier regains its printed stats and gets +3/+1 and trample for the turn while keeping lifelink.', 'board'],
  [188, 26, 'Draw on reanimation', 'Return Triumphant can bring back the Lookout itself. The Young Hero Role enters after the Lookout, so it triggers a draw immediately. If the Lookout is already in play, returning another creature with a Role also draws a card.'],
  [188, 167, 'Draw before the fight', 'The Monster Role triggers the Lookout and the fight. Put the draw above the fight to see the card before the creatures deal damage.', 'board'],
  [188, 114, 'Draw once per Rat', 'The Witch makes a Rat first, then creates a Wicked Role for each Rat you control. Each Aura gives the Lookout its own draw trigger.', 'board'],
  [79, 114, 'Turn the Rat army into cards', 'When an enchanted Rat dies, its Wicked Role goes to the graveyard. Each such Role drains the opponent and gives the Reaper a draw trigger.', 'board'],
  [117, 114, 'Replace a fallen Rat', 'When a Rat wearing a Wicked Role dies, the Role goes to your graveyard. Tabby makes another Rat, though the replacement has no Role.', 'board'],
  [117, 95, 'A Rat from a discard spell', 'After the Nightmare has resolved, bargain it away or use its own sacrifice ability. The Tabby makes a Rat and the Nightmare scries 2.'],
  [203, 183, 'Reload a fight ability', 'Give the Troll a Royal Role after spending its Monster Role. The new Aura can pay for a second fight during your main phase. Damage from the first fight remains until cleanup.', 'board'],
  [219, 35, 'A self-copying Saga', 'Copy Three Blind Mice with Yenna. Its token copy is itself a legal target for chapters II and III. Each new Saga starts at chapter I and can later copy another Saga token.'],
  [219, 17, 'An extra Knight and a scry', 'Copy Hopeful Vigil with Yenna to create a second Knight. Sacrificing the token enchantment still scries 2 and clears the duplicate name for Yenna.'],
  [172, 35, 'A fourth Triplet', 'A Saga copy chapter can target one of the Triplet tokens. The new copy is a token, so it skips the two extra bodies but keeps the death trigger.'],
  [172, 'A240', 'Bring back the original Triplet', 'Swift Spiral can exile the nontoken original. Its first two tokens stay. When the original returns at the next end step, it creates two more.', 'board'],
  [172, 101, 'Grow the survivors and rebuild', 'Use Not Dead After All on the nontoken Triplet. Put its return trigger above its death trigger. The returning Triplet creates two tokens before the original death trigger distributes counters.', 'board'],
  [172, 'W43', 'Stack the Triplet deaths', 'Sacrifice one Triplet to Bombardment. Let its death trigger grow the other two before sacrificing a second one. The last Triplet gets counters equal to the second one’s increased power.'],
  ['W50', 172, 'Keep the copies past the end step', 'Put the original Triplets onto the battlefield with Sneak Attack. Only the original gains haste and must be sacrificed. Its death grows both tokens. Putting the card into play skips the cast.','no-cast'],
  [113, 151, 'Turn excess damage into Rats', 'Target your own Colony with a lethal Bolt. Bargaining doubles the damage and the Colony counts all damage dealt this turn, including damage beyond lethal.', 'board'],
  [113, 153, 'Exile prevents the Rat trigger', 'If Torch damage would kill the Colony, the exile replacement keeps it from dying. Even lethal damage produces no Rats this way.', 'caution'],
  [154, 99, 'Feed a borrowed creature to the Butcher', 'After combat choose the Butcher’s sacrifice mode. A borrowed creature that survived combat can pay for the draw before control changes back.'],
  [154, 'W43', 'A stolen attacker becomes damage', 'After attacking with the borrowed creature, sacrifice it to Bombardment before cleanup. If it wore your Wicked Role, the Role drains another life.'],
  [245, 'A221', 'A permanent answer after the Apple', 'Once the Apple takes a creature, it can attack and then deal its power through Burn Together. The Apple stays behind for its own sacrifice ability.'],
  ['A144', 131, 'Ambush with four extra power', 'Cast Pest Problem on the opposing end step. Both Rats can attack on your turn and Crescendo makes them 3/1 each. Their token deaths do not create replacement Rats.'],
  [135, 131, 'Two Rats from one casualty', 'A nontoken Spearguard that dies after Crescendo resolves produces one Rat from its own death trigger and one from Crescendo.', 'board'],
  [216, 131, 'Double up on nontoken deaths', 'With Totentanz in play, each of your nontoken creatures that dies after Crescendo resolves leaves two Rats. That includes Totentanz itself.', 'board'],
  [232, 142, 'Ten trampling damage', 'Cast Rage on the unmodified 2/2 Ruiner before declaring attackers. It attacks as a 5/3 and meets its own four-power condition for double strike. With no blockers that is 10 damage.', 'board'],
  [232, 131, 'Meet your own attack threshold', 'Cast Crescendo before declaring attackers. An unmodified Picnic Ruiner reaches four power and grants itself double strike. Casting it after attackers are declared misses the trigger.', 'board'],
  [137, 159, 'Five damage twice', 'Target a single creature with Frenzy after attacks reduce its cost. If the spell deals 5 to that creature, Imodane deals 5 to each opponent even when the creature had less toughness.', 'board'],
  [137, 151, 'Double the Bolt and the follow-up', 'With a creature as the sole target, a bargained Bolt for X = 3 deals 6. Imodane then deals that much to each opponent.', 'board'],
  [137, 'A221', 'The creature deals the damage', 'Burn Together makes the creature deal damage. The spell itself deals none, so Imodane has no damage event to copy.', 'caution'],
  [228, 159, 'Five life for a discounted removal spell', 'With the Duelist in play a Frenzy that deals 5 damage gains 5 life, even when the target has only 1 toughness.', 'board'],
  [228, 'A221', 'Spell lifelink misses the sacrifice', 'Burn Together makes the creature deal damage. Giving the sorcery lifelink does not give the creature lifelink.', 'caution'],
  [156, 128, 'Pay for another untap', 'Tap the Catapult before casting Flick a Coin. It untaps on cast. The card and Treasure arrive on resolution and can help fund another instant or sorcery.', 'board'],
  ['W44', 150, 'Damage before combat', 'Each Rat token entering triggers Impact Tremors separately. The Rats also gain haste, so the triggers resolve before the attack.', 'board'],
  ['W48', 159, 'Redirect excess burn', 'A Frenzy that deals 5 to a small opposing creature causes Repercussion to deal 5 to that creature’s controller. The enchantment applies to your creatures too.', 'board'],
  [246, 122, 'A cheap celebration attack', 'Cast both permanents before combat to meet celebration. Attach the Battlegarb to Gingerbrute for free and spend one mana to restrict its blockers to creatures with haste.'],
  [178, 246, 'One more green mana immediately', 'Gingerbrute is a Food with haste. It can tap for green the turn it enters with Night in play, or attack instead.', 'board'],
  [178, 205, 'Let the Food pay for its own sacrifice', 'Tap a Food token for green, then sacrifice the tapped token to Greta to put a counter on a creature. Her ability has no tap requirement for the Food.'],
  [178, 111, 'Pay for the last two life', 'Two Food tokens can tap for the two mana the Witch needs. One of those tapped Foods can also pay the sacrifice cost.'],
  [168, 178, 'Trigger both halves of Archivist', 'Night entering triggers a draw. Its Food entering triggers two counters on the Archivist, provided neither ability has triggered this turn.', 'board'],
  [168, 119, 'A draw now and counters next turn', 'The Saga itself triggers the enchantment draw. Chapter II creates an artifact for two counters. Chapter III can supply a new enchantment draw through the Role.', 'board'],
  [168, 198, 'Use both halves across chapters', 'The Saga triggers the enchantment draw when it enters. Its second chapter creates a Food that can put two counters on Archivist before chapter III adds more.', 'board'],
  [195, 173, 'Draw for seven while paying five', 'Bargain reduces the cost of the Glutton to five mana. Its mana value remains seven, so the Beanstalk draw resolves before the creature.', 'board'],
  [195, 136, 'A one-mana six-drop', 'Five qualifying cards in your graveyard let the Elemental cost just one red mana. Its mana value stays six, so it triggers a draw. Stoke Genius alone has mana value two.', 'board'],
  [195, 204, 'Count X on the stack', 'With X at least 3, The Goose Mother has mana value at least five as a spell and triggers a draw. The Food and counters arrive on resolution.', 'board'],
  [195, 150, 'Draw at four Rats', 'X counts toward the Song’s mana value on the stack. X = 4 is enough for a Beanstalk draw before the Rats enter.', 'board'],
  [195, 'A229', 'The Adventure is the expensive half', 'Train Troops costs five and triggers a Beanstalk draw. The three-mana Recruiter can pump the Knights later but does not meet the threshold itself.', 'board'],
  [195, 190, 'One cast, even with two big hits', 'Thunderous Debut triggers the Beanstalk. If you bargain, putting two large creatures directly into play gives no additional cast triggers.', 'caution'],
  [217, 204, 'Both colors for the Goose', 'Troyan’s mana is legal for The Goose Mother at any X because its cost contains X. Both colored requirements can be paid by one tap.', 'board'],
  ['A234', 184, 'Take a second trip', 'After Seek the Beast resolves, leave the Druid in exile. Sentinel’s first mode returns it to hand, allowing you to cast the Adventure again.'],
  [207, 'A234', 'Cast an Adventure from the top', 'Johann can cast Seek the Beast from the top of the library as an instant. The Adventure can exile two more cards, and Questing Druid remains available from exile.', 'board'],
  [45, 'A144', 'Four Rats from one Adventure', 'Chancellor copies Pest Problem for four Rats in total. The copy is a spell only. Just the original Trainee is available to cast later.', 'board'],
  [45, 'A229', 'Four vigilant Knights', 'Chancellor can copy Train Troops to make four Knights. Casting the Recruiter later gives all four an extra point of power and haste.', 'board'],
  [51, 'A144', 'Copy Pest Problem on chapter III', 'After the final chapter resolves, cast Pest Problem as the next qualifying spell that turn. Its mana value is three and the two resolutions make four Rats.'],
  ['W61', 171, 'Draw once for a group attack', 'Target several of your enchanted creatures with Takedown. Season triggers once for that spell, regardless of how many of your creatures are targeted.', 'board'],
  ['W61', 167, 'See a card before the fight', 'Curse targets your creature when you cast it, so Season draws before the Monster Role enters. The later fight is a triggered ability and gives no second draw.', 'board'],
  [105, 167, 'Fight with deathtouch', 'Give Scream Puff the Monster Role and fight an opposing creature. One damage from the Puff is enough for lethal damage. It still takes damage back.', 'board'],
  [105, 171, 'One-sided deathtouch', 'Scream Puff can be the one unenchanted creature you choose. Its deathtouch applies to the damage and the opposing creature deals none back.', 'board'],
  [213, 'A75', 'Draw on the tap', 'Croaking Curse can tap an untapped opposing creature and trigger Sharae, then leave it with a Cursed Role. Sharae only draws once per turn.', 'board'],
  [55, 72, 'Two tap bonuses at once', 'Tap two untapped opposing creatures before blocks. The Sentry gets two separate +2/+1 triggers and both potential blockers are tapped.', 'board'],
  [57, 69, 'Increase the counter payment', 'The Faerie token from Into the Fae Court adds one to the amount an opponent needs to pay for Spell Stutter. With no other Faeries, the tax becomes three.'],
  [57, 74, 'Spend the token to recover the spell', 'The Faerie token can pay the Tomeseeker’s bargain cost. Its entry trigger can then return Into the Fae Court itself to your hand.'],
  [57, 58, 'Turn the Faerie into a discount', 'Use the Faerie token as the Stopgap’s bargain cost. Two mana buys a bounce spell and another draw.'],
  ['W27', 69, 'A growing counter tax', 'Each surviving Faerie from Bitterblossom adds one to Spell Stutter’s payment. The tokens count even when tapped.', 'board'],
  ['W27', 210, 'One more drain each upkeep', 'Once Obyra is in play, each upkeep Faerie makes the opponent lose 1 life. Your own Bitterblossom life payment still happens.'],
  ['W12', 'W20', 'The three cards stay in the library', 'With Rest in Peace in play you may still sacrifice Plans for bargain. Exile replaces the trip to the graveyard, so there is no draw trigger.', 'caution'],
  ['W54', 74, 'A graveyard with no legal target', 'The Tomeseeker can still be bargained. Ground Seal prevents targeting the instant or sorcery you wanted to recover.', 'caution'],
  ['W58', 172, 'Five Triplets', 'Parallel Lives doubles the two token copies created by the nontoken Triplets. The four copies keep the death trigger but do not create additional copies on entry.', 'board'],
  ['W58', 114, 'Two Roles cannot both stay', 'You get extra Rats and extra Wicked Roles. Only your newest Role stays on each Rat, and the excess Wicked Roles trigger life loss as they go to the graveyard.', 'board'],
  ['W5', 243, 'A card and a Griffin', 'Sacrifice Candy Trail on your own turn before the end step. Its 3 life meets the full threshold for a Griffin, and the Trail draws a card.']
];

// Each rule names a concrete play and any timing restriction. Avoid links
// for simply sharing a color, subtype or archetype.
function pattern(a, b) {
  if (/^Bargain\b/m.test(b.oracleText)) {
    const reward = {
      2: 'The creature also gains flying and lifelink.',
      18: 'Lightblades destroys the attacker or blocker instead of dealing 3 damage.',
      46: 'The Witch can put a Cursed Role on an opposing creature, setting its base stats to 1/1.',
      49: 'The Ritual looks at eight cards and keeps two.',
      54: 'Two blue mana now counters the spell.',
      58: 'The bounce and draw cost just two mana.',
      74: 'The Tomeseeker can recover an instant or sorcery from your graveyard.',
      80: 'One of the returned creatures can go directly into play if its mana value is four or less.',
      82: 'You can cast the card you find for free if the spell has mana value four or less.',
      83: 'Grapple gives a creature −5/−5 for two mana.',
      94: 'The Negotiator drains each opponent for 3 and gains you 3 life.',
      104: 'The Search can put two of the top four cards in your graveyard before you draw.',
      145: 'The Hellkite adds four mana on entry, enough for two damage activations with the right colors.',
      151: 'The Bolt deals twice X damage.',
      153: 'Torch deals 3 and scries 1 on resolution.',
      160: 'The Champion can fight an opposing creature on entry.',
      165: 'A land you control becomes a hasty 3/3 and you can still find a basic land.',
      173: 'The Glutton costs five mana, gains 3 life on entry and keeps trample.',
      190: 'Up to two creatures found among the top twenty cards can enter directly.',
      194: 'The Ouphe can exile an opposing artifact or enchantment on entry.'
    }[b.id];
    const payment = {
      W20: ['Draw three as part of bargain', 'Sacrifice Hatching Plans to pay for bargain. The draw-three trigger goes above the spell and survives even if the spell is countered.'],
      17: ['Keep the Knight and scry', 'Sacrifice the Vigil enchantment to bargain. The Knight stays and the scry 2 trigger resolves before the spell.'],
      95: ['Scry before the spell resolves', 'After the discard and life loss, use Nightmare itself to bargain. This saves its activation cost and puts scry 2 above the spell.'],
      23: ['Spend the Saga before the return', 'After chapter I exiles a creature, sacrifice the Saga for bargain before chapter III triggers. The original creature stays exiled.'],
      108: ['Remove the Hexmage’s curse', 'Bargain away the Cursed Role you put on your own Hexmage. The creature immediately returns to its printed size.'],
      9: ['Restore a lifelinker', 'Sacrifice the Cursed Role on Courtier to bargain. The creature immediately regains its printed stats and keeps lifelink.']
    }[a.id];
    if (payment && reward) return [payment[0], payment[1] + ' ' + reward, [9, 108].includes(a.id) ? 'board' : 'gone'];
  }
  if (a.id === 188 && /create (?:a|an) \w+ Role token/i.test(b.oracleText) && !/opponent controls/i.test(b.oracleText)) {
    return ['A draw from a Role', 'With Lookout in play, creating the Role triggers a draw. Even replacing a Role you already control on that creature counts as a new Aura entering.', 'board'];
  }
  if (a.id === 188 && /create a \w+ Role token/i.test(b.adventure?.oracleText || '')) {
    return ['Draw from the Adventure', b.adventure.name + ' can create a Role and trigger a Lookout draw. When the Adventure resolves, the creature half is still available to cast from exile.', 'board', true];
  }
  if (a.id === 195 && b.adventure && /^\{[45]\}\{[WUBRG]\}$/.test(b.adventure.manaCost)) {
    return ['Count the Adventure’s mana value', b.adventure.name + ' has mana value five or more. The Beanstalk draw goes on the stack above the Adventure, even if the permanent half has a smaller mana value.', 'board', true];
  }
  if (a.id === 'W12' && [17, 19, 79, 95, 117, 118, 209].includes(b.id)) {
    return ['Exile skips graveyard triggers', 'Rest in Peace sends enchantments and Role tokens to exile. An ability that needs an enchantment to reach the graveyard from play will not trigger, even when the enchantment is sacrificed for bargain.', 'caution'];
  }
  if (a.id === 'W5' && /create a Food token/i.test(b.oracleText) && b.id !== 258) {
    return ['Turn a Food into a Griffin', 'Once the Food token exists, spend two mana, tap and sacrifice it for 3 life during your turn. Doing this before your end step meets the Aerie’s entire threshold.', 'board'];
  }
  if (a.id === 'W61' && [142, 177, 183, 191, 138, 110, 101].includes(b.id)) {
    return ['A card before the trick resolves', 'Target your own creature with the spell. Season draws a card before the spell resolves, even if removal makes the target illegal afterward.', 'board'];
  }
  return null;
}

function createWoeLibrary() {
  const lookup = new Map(cards.map((card, index) => [card.id, { ...card, index }]));
  const entries = new Map();
  function add(ids, title, detail, trace, origin = 'reviewed') {
    const group = ids.map(id => lookup.get(String(id).startsWith('A') ? Number(id.slice(1)) : id));
    if (group.some(card => !card) || new Set(group).size !== ids.length) throw new Error('Invalid WOE interaction ' + ids);
    const key = [...group].sort((a, b) => a.index - b.index).map(c => c.id).join('-');
    if (entries.has(key)) {
      if (origin === 'reviewed') throw new Error('Duplicate WOE interaction ' + key);
      return;
    }
    const spells = ids.length === 2 && trace !== 'no-cast' ?
      group.map((card, i) => String(ids[i]).startsWith('A') ? card.adventure.arenaId : card.arenaId) : null;
    entries.set(key, { key, title, detail, ids: group.map(c => c.id), spells, trace, origin, caution: trace === 'caution' });
  }
  for (const [a, b, title, detail, trace] of reviewed) add([a, b], title, detail, trace);
  add([23, 32, 26], 'Reset the Saga from the graveyard', 'If Celebrant is in your graveyard, Return Triumphant can bring it back before chapter III. Bounce your Saga with Celebrant’s entry trigger, scry 2 and keep the first creature exiled.');
  add(['W20', 58, 74], 'Recast the four-card bounce', 'Bargain Plans to cast Stopgap and return your own Tomeseeker. Cast the Tomeseeker again with a separate bargain payment to return Stopgap from your graveyard.');
  add([154, 'A221', 216], 'An extra Rat from the borrowed attacker', 'Take a nontoken creature with Fealty. After combat Burn Together can sacrifice it under your control. Totentanz makes a Rat even though the creature belonged to your opponent.');
  add([127, 134, 216], 'Two permanents before combat', 'With Totentanz in play, sacrificing Veteran for one mana can put a Young Hero Role on Guest and create a Rat. Both count for celebration. A 3/3 Guest with trample can still get the Role’s +1/+1 counter when it attacks.');
  add([117, 114, 'W43'], 'Two shots from a Rat', 'With Tabby and Bombardment in play, sacrifice a Rat wearing a Wicked Role from the Sewer-Witch. The Role drains 1 and triggers Tabby to make another Rat, which can pay for a second shot.');
  let screened = 0;
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      for (const [a, b] of [[cards[i], cards[j]], [cards[j], cards[i]]]) {
        const line = pattern(a, b);
        if (line) add([a.id, line[3] ? 'A' + b.id : b.id], line[0], line[1], line[2], 'pattern');
      }
      screened++;
    }
  }
  return { set: 'WOE', cards, screened, entries: [...entries.values()] };
}

module.exports = { createWoeLibrary };
