'use strict';

// Synthetic public GRE diffs. The cast is sent but the resolution batch,
// including TokenCreated and payment, never arrives. Attacker patches
// still carry both the creating instance and the source group.
const { card, zone, turn, target, move, annotate: a } = require('./review-support.cjs');
const catalog = {
  101: { name: 'Chorus', typeLine: 'Sorcery', rulesText: 'Create X Rat creature tokens.' },
  102: { name: 'Launcher', typeLine: 'Artifact Creature' },
  103: { name: 'Freeze', typeLine: 'Sorcery', rulesText: 'Put three stun counters on target creature.' },
  104: { name: 'Motes', typeLine: 'Instant' },
  105: { name: 'Role maker', typeLine: 'Sorcery' },
  106: { name: 'Mage', typeLine: 'Creature' },
  107: { name: 'Rat', typeLine: 'Creature — Rat' },
  108: { name: 'Young Hero', typeLine: 'Enchantment — Aura Role',
    rulesText: 'Enchanted creature has "Whenever this creature attacks, if its toughness is 3 or less, put a +1/+1 counter on it."' }
};
const mage = (power, extra) => card(21, 106, 11, 1, { power, toughness: power, ...extra });
const attack = { attackState: 'AttackState_Attacking', attackInfo: { targetId: 2 } };
const spell = (id, grp) => ({ gameObjects: [card(id, grp, 10, 2)], zones: [zone(10, id)], persistentAnnotations: [target(id, id, 20)] });
const resolve = (id, ...actions) => [a('ResolutionStart', id, id), ...actions, a('ResolutionComplete', id, id)];
const stun = id => ({ annotations: resolve(id, a('CounterAdded', id, 20, { counter_type: 172, transaction_amount: 3 })),
  diffDeletedPersistentAnnotationIds: [id], zones: [zone(10)] });
const hit = (id, damage) => a('DamageDealt', id, 2, { damage, type: 1 });
const life = lifeTotal => ({ systemSeatNumber: 2, lifeTotal });
const rats = [51, 52, 53];
const states = [
  { gameInfo: { matchID: 'synthetic-held-tokens', gameNumber: 1 }, turnInfo: turn(1),
    players: [{ systemSeatNumber: 1, lifeTotal: 15 }, life(12)],
    gameObjects: [card(20, 102, 11), mage(3), card(22, 101, 12), card(23, 105, 12)],
    zones: [zone(10), zone(11, 20, 21), zone(12, 22, 23), zone(13), zone(14)] },
  spell(24, 103), stun(24),
  { turnInfo: turn(3), ...spell(25, 103) }, stun(25),
  { turnInfo: turn(4), gameObjects: [card(26, 105, 10)], zones: [zone(10, 26), zone(12, 22)],
    annotations: move('CastSpell', 1, 23, 26, 12, 10) },
  { gameObjects: [card(27, 108, 11, 1, { type: 'GameObjectType_Token', parentId: 26 })], zones: [zone(10), zone(11, 20, 21, 27)],
    annotations: resolve(26, a('TokenCreated', 26, 27)),
    persistentAnnotations: [{ ...a('Attachment', 27, 21), id: 70 }, { ...a('AddAbility', 27, 21, { grpid: 200 }), id: 71 }] },
  { turnInfo: turn(4, 'Step_DeclareAttack'), gameObjects: [mage(3, attack), card(28, 200, 10, 1, { type: 'GameObjectType_Ability', parentId: 21 })],
    persistentAnnotations: [a('TriggeringObject', 28, 21)] },
  { gameObjects: [mage(4, attack)], annotations: resolve(28, a('CounterAdded', 28, 21, { counter_type: 1, transaction_amount: 1 })),
    persistentAnnotations: [{ ...a('Counter', 42, 21, { counter_type: 1, count: 1 }), id: 72,
      type: ['AnnotationType_Counter', 'AnnotationType_ModifiedPower', 'AnnotationType_ModifiedToughness'] }] },
  { turnInfo: turn(4, 'Step_CombatDamage'), annotations: [hit(21, 4)], players: [life(8)] },
  { turnInfo: turn(5), ...spell(30, 104) },
  { annotations: resolve(30, ...move('Put', 30, 20, 31, 11, 14)), zones: [zone(10), zone(11, 21, 27)],
    diffDeletedPersistentAnnotationIds: [30] },
  { turnInfo: turn(6), update: 'GameStateUpdate_Send', gameObjects: [card(50, 101, 10)],
    zones: [zone(10, 50), { zoneId: 12, type: 'ZoneType_Hand', ownerSeatId: 1 }], annotations: move('CastSpell', 1, 22, 50, 12, 10) },
  { gameStateId: 23, prevGameStateId: 22, turnInfo: turn(6, 'Step_DeclareAttack'), gameObjects: [
    ...rats.map(id => card(id, 107, 11, 1, { power: 1, toughness: 1, parentId: 50, objectSourceGrpId: 101, ...attack })), mage(4, attack)] },
  { gameStateId: 24, turnInfo: turn(6, 'Step_CombatDamage'), players: [life(1)], annotations: [...rats.map(id => hit(id, 1)), hit(21, 4)] },
  { gameStateId: 25, turnInfo: turn(7), gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 1, reason: 'ResultReason_Concede' }] } }
];
module.exports = { catalog, states };
