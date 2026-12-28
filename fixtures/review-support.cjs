'use strict';

// Synthetic Arena messages. Instance IDs differ from group IDs, including
// two copies of the same spell and a new ID after every zone transfer.
const catalog = {
  101: { name: 'Temporal Conqueror', typeLine: 'Creature' },
  102: { name: 'Boarding Action', typeLine: 'Sorcery' },
  103: { name: 'Mountain', typeLine: 'Basic Land' },
  104: { name: 'Common Goal', typeLine: 'Sorcery' },
  105: { name: 'Interstellar Effigy', typeLine: 'Creature' },
  106: { name: "L'Rell, Fierce Visionary", typeLine: 'Creature' },
  107: { name: 'Klingon Warrior', typeLine: 'Token Creature' },
  108: { name: 'U.S.S. Voyager, Lone Wanderer', typeLine: 'Artifact' },
  109: { name: 'Planetary Patrol', typeLine: 'Creature' },
  110: { name: "Captain's Tutelage", typeLine: 'Enchantment' }
};
const card = (instanceId, grpId, zoneId, seat = 1, extra = {}) => ({
  instanceId, grpId, zoneId, ownerSeatId: seat, controllerSeatId: seat,
  type: grpId === 107 ? 'GameObjectType_Token' : 'GameObjectType_Card', ...extra
});
const ability = (id, parentId) => card(id, 200, 10, 1, { type: 'GameObjectType_Ability', parentId });
const zone = (zoneId, ...objectInstanceIds) => ({
  zoneId, type: 'ZoneType_' + ['Stack', 'Battlefield', 'Hand', 'Graveyard', 'Library', 'Graveyard'][zoneId - 10],
  ownerSeatId: zoneId === 15 ? 2 : 1, objectInstanceIds
});
const annotate = (kind, affectorId, affected, details = {}) => ({
  type: ['AnnotationType_' + kind], affectorId, affectedIds: [affected],
  details: Object.entries(details).map(([key, value]) =>
    typeof value === 'number' ? { key, valueInt32: [value] } : { key, valueString: [value] })
});
const move = (category, source, orig_id, new_id, zone_src, zone_dest) => [
  annotate('ObjectIdChanged', source, orig_id, { orig_id, new_id }),
  annotate('ZoneTransfer', source, new_id, { category, zone_src, zone_dest })
];
const target = (id, spell, creature) => ({ ...annotate('TargetSpec', spell, creature), id });
const turn = (turnNumber, step) => ({
  turnNumber, activePlayer: turnNumber % 2 ? 2 : 1, phase: step ? 'Phase_Combat' : 'Phase_Main1', step
});
const attacker = (id, blocked) => card(id, 107, 11, 2, {
  attackState: 'AttackState_Attacking', blockState: blocked ? 'BlockState_Blocked' : 'BlockState_Unblocked',
  attackInfo: { targetId: 1 }, power: { value: 2 }
});
const boost = (id, attacker) => annotate('PowerToughnessModCreated', id, attacker, { power: 1, toughness: 1 });
const states = [
  {
    gameInfo: { matchID: 'synthetic', gameNumber: 1 }, turnInfo: turn(6),
    players: [{ systemSeatNumber: 1, lifeTotal: 9 }, { systemSeatNumber: 2, lifeTotal: 20 }],
    gameObjects: [card(20, 101, 11), ability(21, 20), card(22, 102, 13), card(23, 103, 12), card(24, 102, 13)],
    zones: [zone(10), zone(11, 20), zone(12, 23), zone(13, 22, 24), zone(14), zone(15)],
    annotations: [...move('Mill', 21, 16, 22, 14, 13), ...move('Return', 21, 17, 23, 13, 12)]
  },
  {
    turnInfo: turn(12), gameObjects: [card(30, 104, 10), card(31, 105, 11), card(32, 106, 11, 2)],
    zones: [zone(10, 30), zone(11, 31, 32)],
    persistentAnnotations: [target(1, 30, 31), target(2, 30, 32)]
  },
  {
    diffDeletedPersistentAnnotationIds: [1, 2], zones: [zone(10), zone(11, 31), zone(15, 33)],
    annotations: [annotate('ResolutionStart', 30, 30), annotate('DamageDealt', 31, 32, { damage: 4 }),
      annotate('ResolutionComplete', 30, 30), ...move('SBA_Damage', 0, 32, 33, 11, 15)]
  },
  { turnInfo: turn(12, 'Step_CombatDamage'), annotations: [annotate('DamageDealt', 31, 2, { damage: 4 })] },
  {
    turnInfo: turn(14), gameObjects: [card(40, 102, 10)], zones: [zone(10, 40), zone(13, 24)],
    annotations: move('CastSpell', 0, 22, 40, 13, 10)
  },
  {
    gameObjects: [card(41, 107, 11)], zones: [zone(10), zone(11, 41)],
    annotations: [annotate('TokenCreated', 40, 41)]
  },
  {
    turnInfo: turn(16), gameObjects: [card(50, 108, 11), card(51, 109, 11), ability(52, 50),
      card(53, 103, 11), card(54, 103, 11)], zones: [zone(11, 41, 50, 51, 53, 54)],
    annotations: [...move('Put', 52, 18, 53, 14, 11), ...move('Put', 52, 19, 54, 14, 11)]
  },
  {
    gameObjects: [ability(55, 51), ability(56, 51)],
    persistentAnnotations: [annotate('TriggeringObject', 55, 53), annotate('TriggeringObject', 56, 54)]
  },
  { annotations: [boost(55, 51)] },
  { annotations: [boost(56, 51)] },
  { turnInfo: turn(16, 'Step_CombatDamage'), annotations: [annotate('DamageDealt', 41, 2, { damage: 2 }), annotate('DamageDealt', 51, 2, { damage: 4 })] },
  {
    turnInfo: turn(18), gameObjects: [card(60, 101, 11), ability(61, 60), card(62, 103, 12)],
    annotations: move('Return', 61, 57, 62, 13, 12)
  },
  {
    gameObjects: [card(63, 103, 11), ability(64, 51)], annotations: move('PlayLand', 0, 62, 63, 12, 11),
    persistentAnnotations: [annotate('TriggeringObject', 64, 63)]
  },
  { annotations: [boost(64, 51)] },
  { turnInfo: turn(18, 'Step_CombatDamage'), annotations: [annotate('DamageDealt', 51, 2, { damage: 3 })] },
  {
    type: 'GameStateType_Full', turnInfo: turn(19, 'Step_DeclareBlock'),
    players: [{ systemSeatNumber: 1, lifeTotal: 9 }, { systemSeatNumber: 2, lifeTotal: 5 }],
    gameObjects: [attacker(71, true), attacker(72), attacker(73), card(41, 107, 11, 1, {
      blockState: 'BlockState_Blocking', blockInfo: { attackerIds: [71] }
    }), card(74, 110, 10)],
    zones: [zone(11, 41, 71, 72, 73), zone(10, 74)], persistentAnnotations: [target(3, 74, 41)]
  },
  { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 1, reason: 'ResultReason_Concede' }] } }
];

module.exports = { catalog, states, card, ability, zone, annotate, move, target, turn };
