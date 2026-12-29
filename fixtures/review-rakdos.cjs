'use strict';

// Synthetic, reduced Arena diffs. The last card leaves hand, Attack All
// omits selectedAttackers, and the opponent gets priority before combat.
const { card, turn, zone, move, annotate, ability } = require('./review-support.cjs');
const catalog = {
  201: { name: 'Mintstrosity', typeLine: 'Creature' },
  202: { name: 'Guard', typeLine: 'Creature' },
  203: { name: 'Burn Together', typeLine: 'Sorcery' },
  204: { name: 'Crystal Grotto', typeLine: 'Land',
    rulesText: 'When this land enters, scry 1.\n{T}: Add {C}.\n{1}, {T}: Add one mana of any color.' },
  205: { name: 'Piper', typeLine: 'Creature', rulesText: 'Target Rat gains deathtouch until end of turn.' },
  206: { name: 'Rat', typeLine: 'Token Creature' },
  207: { name: 'Sell-Sword', typeLine: 'Creature',
    rulesText: 'This creature enters with a +1/+1 counter on it for each creature that died under your control this turn.' },
  208: { name: 'Crescendo', typeLine: 'Instant' },
  209: { name: 'Flick', typeLine: 'Instant' }
};
const gameInfo = { matchID: 'synthetic-rakdos', gameNumber: 1 };
const attack = [
  { gameInfo, turnInfo: turn(14, 'Step_DeclareAttack'),
    players: [{ systemSeatNumber: 1, lifeTotal: 7 }, { systemSeatNumber: 2, lifeTotal: 16 }],
    gameObjects: [card(20, 201, 11, 1, { power: 4 }), card(21, 202, 11, 2, { power: 8 })],
    zones: [zone(11, 20, 21)] },
  { type: 'ClientMessageType_DeclareAttackersResp', declareAttackersResp: { autoDeclare: true } },
  { gameObjects: [{ instanceId: 20, attackState: 'AttackState_Attacking', isTapped: true }] },
  { turnInfo: turn(14, 'Step_CombatDamage'), players: [{ systemSeatNumber: 2, lifeTotal: 12 }],
    annotations: [annotate('DamageDealt', 20, 2, { damage: 4, type: 1 })] },
  { turnInfo: turn(15), gameInfo: { results: [{ winningTeamId: 2, reason: 'ResultReason_Concede' }] } }
];
const borrowed = [
  { gameInfo, turnInfo: turn(8), gameObjects: [card(30, 203, 12)], zones: [zone(12, 30), zone(10)] },
  { turnInfo: turn(9), gameObjects: [card(31, 203, 10, 1, { controllerSeatId: 2 })],
    zones: [{ zoneId: 12, type: 'ZoneType_Hand', ownerSeatId: 1 }, zone(10, 31)],
    annotations: move('CastSpell', 2, 30, 31, 12, 10) },
  { gameObjects: [card(32, 203, 13)], zones: [{ type: 'ZoneType_Stack', zoneId: 10 }, zone(13, 32)],
    annotations: move('Resolve', 2, 31, 32, 10, 13), gameInfo: { results: [{ winningTeamId: 2 }] } }
];
const support = [
  { gameInfo, turnInfo: turn(2), zones: [zone(10, 41), zone(11, 40), zone(12), zone(14, 42), zone(13), zone(15)],
    gameObjects: [card(40, 204, 11), ability(41, 40), card(42, 205, 14, 1, { visibility: 'Visibility_Private' })] },
  { annotations: [annotate('Scry', 41, 42, { topIds: 42 })], zones: [zone(10)] },
  { turnInfo: turn(4), gameObjects: [card(43, 205, 12)], zones: [zone(12, 43), zone(14)],
    annotations: move('Draw', 0, 42, 43, 14, 12) },
  { turnInfo: turn(8), gameObjects: [card(44, 205, 11), card(45, 206, 11), card(46, 202, 11, 2)],
    zones: [zone(11, 40, 44, 45, 46), zone(12)] },
  { persistentAnnotations: [{ ...annotate('AddAbility', 44, 45, { sourceAbilityGRPID: 301 }), id: 71 }] },
  { turnInfo: turn(8, 'Step_CombatDamage'), diffDeletedPersistentAnnotationIds: [71],
    annotations: [annotate('DamageDealt', 45, 46, { damage: 3, type: 1 }),
      ...move('SBA_Damage', 0, 45, 47, 11, 13), ...move('SBA_Deathtouch', 0, 46, 48, 11, 15)],
    zones: [zone(11, 40, 44), zone(13, 47), zone(15, 48)] },
  { annotations: [...move('Sacrifice', 50, 44, 51, 11, 13)], zones: [zone(11, 40), zone(13, 47, 51)] },
  { gameObjects: [card(52, 207, 11, 1, { power: 4, toughness: 4 })], zones: [zone(11, 40, 52)],
    annotations: [annotate('ZoneTransfer', 1, 52, { zone_src: 10, zone_dest: 11, category: 'Resolve' }),
      annotate('CounterAdded', 52, 52, { counter_type: 1, transaction_amount: 2 })] },
  { turnInfo: turn(9), players: [{ systemSeatNumber: 1, lifeTotal: 19 }, { systemSeatNumber: 2, lifeTotal: 7 }] },
  { turnInfo: turn(10), gameObjects: [card(53, 208, 10)], zones: [zone(10, 53)],
    annotations: [...move('CastSpell', 1, 54, 53, 12, 10), annotate('ManaPaid', 40, 53, { color: 12, id: 90 })] },
  { gameObjects: [{ instanceId: 52, power: 6 }], zones: [zone(10)],
    annotations: [annotate('PowerToughnessModCreated', 53, 52, { power: 2 })],
    persistentAnnotations: [{ ...annotate('ModifiedPower', 53, 52), id: 72 }] },
  { turnInfo: turn(10, 'Step_CombatDamage'), annotations: [annotate('DamageDealt', 52, 2, { damage: 6, type: 1 })] },
  { turnInfo: turn(10), gameObjects: [card(55, 209, 10)], zones: [zone(10, 55)],
    annotations: move('CastSpell', 1, 56, 55, 12, 10) },
  { annotations: [annotate('DamageDealt', 55, 2, { damage: 1, type: 2 })],
    players: [{ systemSeatNumber: 2, lifeTotal: 0 }], gameInfo: { results: [{ winningTeamId: 1, reason: 'ResultReason_Game' }] } }
];

module.exports = { catalog, attack, borrowed, support };
