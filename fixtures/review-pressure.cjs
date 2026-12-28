'use strict';

// Synthetic IDs. A selection from the library, a token block, two creatures
// dealing damage for one spell and a result before the declare-blockers step.
const helpers = require('./review-support.cjs');
const { card, ability, zone, annotate, move, target, turn } = helpers;
const catalog = {
  ...helpers.catalog,
  111: { name: 'Spock, Always Your Friend', typeLine: 'Creature' },
  112: { name: 'Saurian Explorer', typeLine: 'Creature' },
  113: { name: 'Photosynthetic Physician', typeLine: 'Creature' },
  114: { name: 'Silicate Surveyor', typeLine: 'Creature' },
  115: { name: 'Grand Nagus Zek', typeLine: 'Creature' },
  116: { name: 'Xenobotanist', typeLine: 'Creature' }
};
const attacker = (id, grp, power) => card(id, grp, 11, 2, {
  attackState: 'AttackState_Declared', attackInfo: { targetId: 1 }, power: { value: power }
});
const block = (instanceId, grp, n) => ({
  turnInfo: turn(n, 'Step_DeclareBlock'),
  gameObjects: [
    card(instanceId, grp, 11, 1, { blockState: 'BlockState_Blocking', blockInfo: { attackerIds: [31] } }),
    card(31, 112, 11, 2, { attackState: 'AttackState_Attacking', blockState: 'BlockState_Blocked',
      power: { value: 6 }, toughness: { value: 5 } })
  ], zones: [zone(11, 20, instanceId, 31)]
});
const states = [
  {
    gameInfo: { matchID: 'pressure-test', gameNumber: 1 }, turnInfo: turn(4),
    players: [{ systemSeatNumber: 1, lifeTotal: 16 }, { systemSeatNumber: 2, lifeTotal: 21 }],
    gameObjects: [card(20, 111, 11), ability(21, 20), card(22, 102, 12), card(23, 102, 12)],
    zones: [zone(10), zone(11, 20), zone(12, 22, 23), zone(13), zone(14)],
    annotations: move('Put', 21, 16, 22, 14, 12)
  },
  {
    turnInfo: turn(6), gameObjects: [card(24, 102, 10)], zones: [zone(10, 24), zone(12, 23)],
    annotations: move('CastSpell', 0, 22, 24, 12, 10)
  },
  {
    gameObjects: [card(25, 107, 11)], zones: [zone(10), zone(11, 20, 25)],
    annotations: [annotate('TokenCreated', 24, 25)]
  },
  block(25, 107, 7),
  block(26, 101, 9),
  {
    turnInfo: turn(11), gameObjects: [card(30, 104, 10, 2), card(32, 113, 11, 2), card(33, 114, 11)],
    zones: [zone(10, 30), zone(11, 20, 31, 32, 33)],
    persistentAnnotations: [{ ...target(1, 30, 31), affectedIds: [31, 32] }, target(2, 30, 33)]
  },
  {
    diffDeletedPersistentAnnotationIds: [1, 2], zones: [zone(10), zone(11, 20, 31, 32), zone(13, 34)],
    annotations: [annotate('ResolutionStart', 30, 30), annotate('DamageDealt', 31, 33, { damage: 4 }),
      annotate('DamageDealt', 32, 33, { damage: 5 }), annotate('ResolutionComplete', 30, 30),
      ...move('SBA_Damage', 0, 33, 34, 11, 13)]
  },
  {
    turnInfo: turn(11, 'Step_DeclareAttack'), zones: [zone(11, 20, 31, 32, 35, 36)],
    gameObjects: [attacker(31, 112, 6), attacker(32, 113, 5), attacker(35, 115, 3), attacker(36, 116, 1)]
  },
  { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 2, reason: 'ResultReason_Concede' }] } }
];
module.exports = { catalog, states };
