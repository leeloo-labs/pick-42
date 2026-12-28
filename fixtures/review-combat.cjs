'use strict';

// Synthetic public Arena transitions. The two Saga chapters refer to
// different exile IDs, even though the same physical Saga is recast.
const { card, zone, turn, move, target, annotate: a } = require('./review-support.cjs');
const catalog = {
  101: { name: 'Blocker', typeLine: 'Creature' },
  102: { name: 'Attacker', typeLine: 'Creature', rulesText: 'First strike' },
  103: { name: 'Boost', typeLine: 'Instant' },
  104: { name: 'Strike', typeLine: 'Instant', rulesText: 'Target creature gains double strike until end of turn.' },
  105: { name: 'Chapters', typeLine: 'Enchantment — Saga', rulesText: 'Return the exiled card to the battlefield.' },
  106: { name: 'Dancer', typeLine: 'Creature' },
  108: { name: 'Toll', typeLine: 'Enchantment', rulesText: 'Extort' },
  109: { name: 'Guard', typeLine: 'Creature' }
};
const hit = (from, to, damage) => a('DamageDealt', from, to, { type: 1, damage });
const ability = (id, parentId) => card(id, 200, 10, 2, { type: 'GameObjectType_Ability', parentId });
const done = id => a('ResolutionComplete', id, id);
const boost = (from, power) => a('PowerToughnessModCreated', from, 20, { power, toughness: 0 });
const attack = power => card(20, 102, 11, 2, { power, toughness: 4, attackState: 'AttackState_Attacking',
  blockState: 'BlockState_Blocked', attackInfo: { targetId: 1 } });
const block = id => card(id, 101, 11, 1, { blockState: 'BlockState_Blocking', blockInfo: { attackerIds: [20] }, power: 3, toughness: 3 });
const life = (us, them) => [{ systemSeatNumber: 1, lifeTotal: us }, { systemSeatNumber: 2, lifeTotal: them }];
const states = [
  { gameInfo: { matchID: 'public-combat', gameNumber: 1 }, turnInfo: turn(3, 'Step_DeclareBlock'), players: life(20, 20),
    gameObjects: [attack(2), block(21), card(22, 103, 10, 2), card(23, 101, 11), card(24, 109, 11)],
    zones: [zone(10, 22), zone(11, 20, 21, 23, 24), zone(12), zone(13),
      { zoneId: 16, type: 'ZoneType_Exile', objectInstanceIds: [] },
      { zoneId: 17, ownerSeatId: 2, type: 'ZoneType_Hand', objectInstanceIds: [] }],
    persistentAnnotations: [target(1, 22, 20)] },
  { gameObjects: [attack(5)], annotations: [boost(22, 3), done(22)] },
  { turnInfo: turn(3, 'Step_FirstStrikeDamage'), players: life(19, 20),
    annotations: [hit(20, 21, 4), hit(20, 1, 1), ...move('SBA_Damage', 0, 21, 31, 11, 13)] },
  { turnInfo: turn(5, 'Step_DeclareBlock'), gameObjects: [attack(3), block(23), card(25, 104, 10)],
    zones: [zone(10, 25), zone(11, 20, 23, 24)] },
  { persistentAnnotations: [a('AddAbility', 25, 23)] },
  { turnInfo: turn(5, 'Step_FirstStrikeDamage'), annotations: [hit(20, 23, 3), hit(23, 20, 3),
    ...move('SBA_Damage', 0, 23, 32, 11, 13)] },
  { turnInfo: turn(6), gameObjects: [card(30, 105, 11, 2), ability(33, 30), card(34, 109, 11)],
    zones: [zone(11, 20, 24, 30, 34), zone(10, 33)], persistentAnnotations: [target(2, 33, 24)] },
  { annotations: [...move('Exile', 33, 24, 35, 11, 16), done(33)] },
  { turnInfo: turn(7), gameObjects: [ability(36, 30), card(37, 106, 11, 2), ability(38, 37), card(39, 104, 10, 2)],
    zones: [zone(11, 20, 30, 34, 37), zone(10, 36, 38, 39)],
    persistentAnnotations: [target(3, 36, 20), target(4, 38, 30), target(5, 39, 20)] },
  { gameObjects: [attack(5)], annotations: [boost(36, 2), done(36)] },
  { annotations: move('Return', 38, 30, 40, 11, 17) },
  { annotations: [done(39)], persistentAnnotations: [a('AddAbility', 39, 20)] },
  { turnInfo: turn(7, 'Step_FirstStrikeDamage'), annotations: [hit(20, 1, 5)], players: life(14, 20) },
  { turnInfo: turn(7, 'Step_CombatDamage'), annotations: [hit(20, 1, 5)], players: life(9, 20) },
  { turnInfo: turn(9), gameObjects: [card(41, 105, 10, 2)], zones: [zone(10, 41)],
    annotations: move('CastSpell', 0, 40, 41, 17, 10) },
  { gameObjects: [card(41, 105, 11, 2), ability(42, 41)], zones: [zone(11, 20, 34, 37, 41), zone(10, 42)],
    persistentAnnotations: [target(6, 42, 34)] },
  { annotations: [...move('Exile', 42, 34, 43, 11, 16), done(42)] },
  { turnInfo: turn(13), gameObjects: [ability(44, 41)] },
  { gameObjects: [card(45, 109, 11), card(46, 108, 11, 2)], zones: [zone(11, 20, 37, 45, 46)], annotations: [...move('Return', 44, 43, 45, 16, 11), done(44)] },
  { turnInfo: turn(15), gameObjects: [card(47, 106, 10, 2), ability(48, 46)],
    zones: [zone(11, 20, 37, 45, 46), zone(10, 47, 48)], persistentAnnotations: [a('TriggeringObject', 48, 47)] },
  { annotations: [a('ManaPaid', 80, 48), a('ModifiedLife', 48, 1, { life: -1 }),
    a('ModifiedLife', 48, 2, { life: 1 }), done(48)], players: life(8, 21) },
  { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 2, reason: 'ResultReason_Concede' }] } }
];
module.exports = { catalog, states };
