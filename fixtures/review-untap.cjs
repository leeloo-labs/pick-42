'use strict';

// Synthetic local seat 1. A cancelled spell, an attached Role, and a
// self-bounce that triggers an untap before the spell resolves.
const { card, ability, zone, annotate: a, move, turn } = require('./review-support.cjs');
const catalog = {
  101: { name: 'Unruly Catapult', typeLine: 'Creature' },
  102: { name: 'Harried Spearguard', typeLine: 'Creature' },
  103: { name: "Johann's Stopgap", typeLine: 'Sorcery' },
  104: { name: 'Torch the Tower', typeLine: 'Instant' },
  105: { name: "Witch's Mark", typeLine: 'Sorcery' },
  106: { name: 'Sleep-Cursed Faerie', typeLine: 'Creature' },
  107: { name: 'Wicked', typeLine: 'Enchantment — Aura Role', rulesText: 'Enchanted creature gets +1/+1.' }
};
const board = [card(20, 101, 11, 1, { isTapped: true }), card(21, 102, 11), card(22, 106, 11, 1, { power: { value: 3 } })];
const setup = {
  gameInfo: { matchID: 'trigger-test', gameNumber: 1 }, turnInfo: turn(6),
  players: [{ systemSeatNumber: 1, lifeTotal: 19 }, { systemSeatNumber: 2, lifeTotal: 10 }],
  gameObjects: [...board, card(23, 103, 12), card(24, 104, 12)],
  zones: [zone(10), zone(11, 20, 21, 22), zone(12, 23, 24), zone(13)]
};
const resolution = (id, ...actions) => [a('ResolutionStart', id, id), ...actions, a('ResolutionComplete', id, id)];
const hit = (step, lifeTotal) => ({
  turnInfo: turn(8, step), players: [{ systemSeatNumber: 2, lifeTotal }],
  annotations: [a('DamageDealt', 22, 2, { damage: 4, type: 1 })]
});
const states = [
  setup,
  {
    update: 'GameStateUpdate_Send', gameObjects: [card(30, 104, 10)], zones: [zone(10, 30), zone(12, 23)],
    annotations: move('CastSpell', 1, 24, 30, 12, 10)
  },
  { ...setup, type: 'GameStateType_Full', update: 'GameStateUpdate_Undo', prevGameStateId: 1 },
  {
    turnInfo: turn(8), gameObjects: [card(30, 105, 10), card(31, 107, 11), card(22, 106, 11, 1, { power: { value: 4 } })],
    zones: [zone(11, 20, 21, 22, 31)],
    annotations: [a('TokenCreated', 30, 31), a('AttachmentCreated', 31, 22)],
    persistentAnnotations: [{ ...a('ModifiedPower', 31, 22), id: 90 }, { ...a('Attachment', 31, 22), id: 91 }]
  },
  hit('Step_FirstStrikeDamage', 6),
  hit('Step_CombatDamage', 2),
  {
    turnInfo: turn(10), gameObjects: [ability(33, 31)], zones: [zone(11, 20, 21), zone(10, 33)],
    diffDeletedPersistentAnnotationIds: [90, 91],
    annotations: move('SBA_UnattachedAura', 0, 31, 32, 11, 13),
    persistentAnnotations: [a('TriggeringObject', 33, 31)]
  },
  { annotations: resolution(33, a('ModifiedLife', 33, 2, { life: -1 })), players: [{ systemSeatNumber: 2, lifeTotal: 1 }] },
  {
    update: 'GameStateUpdate_Send', gameObjects: [card(34, 103, 10)], zones: [zone(10, 34), zone(12, 24)],
    annotations: move('CastSpell', 1, 23, 34, 12, 10)
  },
  {
    gameObjects: [ability(35, 20)], zones: [zone(10, 34, 35)],
    annotations: [a('UserActionTaken', 1, 34, { actionType: 1 })], persistentAnnotations: [a('TriggeringObject', 35, 34)]
  },
  { annotations: resolution(35, a('TappedUntappedPermanent', 1, 20, { tapped: 0 })) },
  {
    gameObjects: [card(36, 102, 12)], zones: [zone(10), zone(11, 20), zone(12, 24, 36)],
    annotations: resolution(34, ...move('Return', 34, 21, 36, 11, 12))
  },
  { gameObjects: [ability(37, 20)], annotations: [a('TappedUntappedPermanent', 37, 20, { tapped: 1 })] },
  {
    gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 1, reason: 'ResultReason_Game' }] },
    players: [{ systemSeatNumber: 2 }], persistentAnnotations: [a('LossOfGame', 0, 2, { reason: 'SBA_LifeTotal' })],
    annotations: resolution(37, a('DamageDealt', 20, 2, { damage: 1, type: 2 }), a('ModifiedLife', 20, 2, { life: -1 }))
  }
];

module.exports = { states, catalog };
