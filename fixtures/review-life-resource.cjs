'use strict';

// Public board and local hand only. Split damage steps, a legal block
// prompt, a bargained token bounce and two targeted damage spells.
const { card, ability, zone, annotate: a, move, target, turn } = require('./review-support.cjs');
const catalog = {
  101: { name: 'Alchemist', typeLine: 'Creature' },
  102: { name: 'Thief', typeLine: 'Creature' },
  103: { name: 'Bounce', manaCost: '{3}{U}', typeLine: 'Sorcery', rulesText: 'Bargain' },
  104: { name: 'Torch', manaCost: '{R}', typeLine: 'Instant' },
  105: { name: 'Firebolt', manaCost: '{2}{R}', typeLine: 'Instant' },
  106: { name: 'First striker', typeLine: 'Creature' },
  107: { name: 'Knight', typeLine: 'Token Creature' },
  108: { name: 'Recruiter', typeLine: 'Creature' },
  109: { name: 'Treasure', typeLine: 'Token Artifact — Treasure' },
  110: { name: 'Island', typeLine: 'Basic Land — Island' },
  111: { name: 'Cut In', typeLine: 'Sorcery' },
  112: { name: 'Recovery', typeLine: 'Sorcery' }
};
const creature = (id, grp, power) => card(id, grp, 11, 1, { power });
const attack = (id, grp) => card(id, grp, 11, 2, {
  attackState: 'AttackState_Attacking', attackInfo: { targetId: 1 }, power: 3
});
const life = lifeTotal => ({ systemSeatNumber: 1, lifeTotal });
const untap = id => a('TappedUntappedPermanent', 0, id, { tapped: 0 });
const resolution = (id, ...events) => [a('ResolutionStart', id, id), ...events, a('ResolutionComplete', id, id)];
const hit = (id, seat) => a('DamageDealt', id, seat, { damage: 3, type: 1 });
const prompt = {
  type: 'GREMessageType_DeclareBlockersReq', gameStateId: 10, systemSeatIds: [1],
  declareBlockersReq: { blockers: [20, 21].map(blockerInstanceId => ({
    blockerInstanceId, attackerInstanceIds: [30, 31, 32], maxAttackers: 1
  })) }
};
const states = [
  {
    gameInfo: { matchID: 'synthetic-pressure', gameNumber: 1 }, turnInfo: turn(1),
    players: [life(14), { systemSeatNumber: 2, lifeTotal: 6 }],
    gameObjects: [creature(20, 101, 1), creature(21, 102, 2), card(22, 109, 11),
      card(23, 110, 11, 1, { isTapped: true }), card(24, 110, 11, 1, { isTapped: true }),
      card(25, 103, 12), card(26, 104, 12), card(27, 105, 12)],
    zones: [zone(10), zone(11, 20, 21, 22, 23, 24), zone(12, 25, 26, 27), zone(13), zone(14), zone(15)]
  },
  ...Array.from({ length: 7 }, (_, i) => ({ turnInfo: turn(i + 2) })),
  { turnInfo: turn(9, 'Step_DeclareAttack'), gameObjects: [attack(30, 106), attack(31, 107), attack(32, 108)],
    zones: [zone(11, 20, 21, 22, 23, 24, 30, 31, 32)], annotations: [untap(23), untap(24)] },
  { turnInfo: turn(9, 'Step_DeclareBlock') },
  { gameObjects: [30, 31, 32].map(instanceId => ({ instanceId, blockState: 'BlockState_Unblocked' })) },
  { turnInfo: turn(9, 'Step_FirstStrikeDamage'), annotations: [hit(30, 1)], players: [life(11)] },
  { turnInfo: turn(9, 'Step_CombatDamage'), annotations: [hit(31, 1), hit(32, 1)], players: [life(5)] },
  { turnInfo: turn(10), gameObjects: [card(40, 103, 10), ability(41, 20)], zones: [zone(10, 40, 41), zone(12, 26, 27)],
    annotations: [...move('CastSpell', 1, 25, 40, 12, 10), ...move('Sacrifice', 40, 22, 42, 11, 13)],
    persistentAnnotations: [target(70, 40, 31), a('TriggeringObject', 41, 40)] },
  { gameObjects: [creature(20, 101, 3)], annotations: resolution(41, a('PowerToughnessModCreated', 41, 20, { power: 2, toughness: 0 })) },
  { zones: [zone(11, 20, 21, 23, 24, 30, 32)], diffDeletedPersistentAnnotationIds: [70],
    annotations: resolution(40, ...move('Return', 40, 31, 43, 11, 12), a('TokenDeleted', 43, 43)) },
  { gameObjects: [card(44, 104, 10)], annotations: move('CastSpell', 1, 26, 44, 12, 10),
    zones: [zone(10, 44), zone(12, 27)], persistentAnnotations: [target(71, 44, 32)] },
  { zones: [zone(11, 20, 21, 23, 24, 30)], diffDeletedPersistentAnnotationIds: [71],
    annotations: resolution(44, a('DamageDealt', 44, 32, { damage: 2 }), ...move('SBA_Damage', 0, 32, 45, 11, 15)) },
  { turnInfo: turn(10, 'Step_CombatDamage'), annotations: [hit(20, 2)], players: [{ systemSeatNumber: 2, lifeTotal: 3 }] },
  { turnInfo: turn(11), gameObjects: [card(46, 111, 10, 2), card(47, 105, 10)], zones: [zone(10, 46, 47), zone(12)],
    annotations: move('CastSpell', 1, 27, 47, 12, 10),
    persistentAnnotations: [target(72, 46, 30), target(73, 46, 21), target(74, 47, 30)] },
  { zones: [zone(11, 20, 21, 23, 24)], diffDeletedPersistentAnnotationIds: [74],
    annotations: resolution(47, a('DamageDealt', 47, 30, { damage: 5 }), ...move('SBA_Damage', 0, 30, 48, 11, 15)) },
  { turnInfo: turn(12), gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 1, reason: 'ResultReason_Concede' }] } }
];
const messages = states.map((s, i) => ({ type: 'GREMessageType_GameStateMessage', systemSeatIds: [1],
  gameStateMessage: { gameStateId: i + 1, ...s } }));
messages.splice(10, 0, prompt);
module.exports = { catalog, messages };
