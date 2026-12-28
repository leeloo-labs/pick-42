'use strict';

// Synthetic public stack, attachment retirement, local actions, damage and Food.
const { card, zone, turn, move, target, annotate: a } = require('./review-support.cjs');
const catalog = {
  101: { name: 'Frantic Firebolt', typeLine: 'Instant', manaCost: '{2}{R}',
    rulesText: 'Deals X damage, where X is 2 plus the number of cards in your graveyard that are instant cards, sorcery cards, and/or have an Adventure.' },
  102: { name: 'Song of Totentanz', typeLine: 'Sorcery', manaCost: '{X}{R}',
    rulesText: 'Create X 1/1 black Rat creature tokens. Creatures you control gain haste until end of turn.' },
  103: { name: 'Mountain', typeLine: 'Basic Land — Mountain' },
  104: { name: 'Island', typeLine: 'Basic Land — Island' },
  105: { name: 'Puff', typeLine: 'Creature' },
  106: { name: 'Counter', typeLine: 'Instant' },
  107: { name: 'Food', typeLine: 'Artifact — Food' },
  108: { name: 'Bounce', typeLine: 'Sorcery' },
  109: { name: 'Wound', typeLine: 'Enchantment — Aura' },
  110: { name: 'Hero', typeLine: 'Creature' },
  111: { name: 'Savior', typeLine: 'Creature' },
  112: { name: 'Rat', typeLine: 'Creature — Rat' }
};
const action = (type, instanceId) => ({ seatId: 1, action: { actionType: 'ActionType_' + type, instanceId } });
const resolve = (id, ...events) => [a('ResolutionStart', id, id), ...events, a('ResolutionComplete', id, id)];
const enemyAbility = (id, parentId) => card(id, 200, 10, 2, { parentId, type: 'GameObjectType_Ability' });
const lands = [20, 21, 22, 23, 24];
const board = [...lands, 25, 26];
const puff = extra => card(25, 105, 11, 2, { power: 4, toughness: 5, ...extra });
const states = [
  { gameInfo: { matchID: 'synthetic-sequencing', gameNumber: 1 }, turnInfo: turn(1),
    players: [{ systemSeatNumber: 1, lifeTotal: 14 }, { systemSeatNumber: 2, lifeTotal: 11 }],
    gameObjects: [...lands.map(id => card(id, id < 23 ? 103 : 104, 11)), puff(),
      card(26, 112, 11, 1, { type: 'GameObjectType_Token', power: 1 }), card(27, 110, 11), card(28, 109, 11, 2),
      card(29, 111, 10, 2), card(30, 106, 10), card(31, 101, 12), card(32, 104, 12), card(33, 108, 12)],
    zones: [zone(10, 30, 29), zone(11, ...board, 27, 28), zone(12, 31, 32, 33), zone(13), zone(14), zone(15)],
    persistentAnnotations: [target(1, 30, 29), { ...a('Attachment', 28, 27), id: 2 }] },
  { annotations: resolve(30, ...move('Countered', 30, 29, 34, 10, 15), ...move('Resolve', 1, 30, 35, 10, 13)),
    gameObjects: [card(35, 106, 13)], zones: [zone(10), zone(13, 35)], diffDeletedPersistentAnnotationIds: [1] },
  { turnInfo: turn(2), gameObjects: [card(36, 108, 10)], zones: [zone(10, 36), zone(12, 31, 32)],
    annotations: move('CastSpell', 1, 33, 36, 12, 10), persistentAnnotations: [target(3, 36, 27)] },
  { annotations: [...resolve(36, ...move('Return', 36, 27, 37, 11, 12), ...move('Draw', 36, 38, 39, 14, 12)),
      ...move('Resolve', 1, 36, 40, 10, 13), ...move('SBA_UnattachedAura', 0, 28, 41, 11, 15)],
    diffDeletedPersistentAnnotationIds: [2, 3], gameObjects: [card(37, 110, 12), card(39, 102, 12), card(40, 108, 13)],
    zones: [zone(10), zone(11, ...board), zone(12, 31, 32, 37, 39), zone(13, 35, 40)] },
  { turnInfo: turn(4), gameObjects: [card(42, 101, 10)], zones: [zone(10, 42), zone(12, 32, 37, 39)],
    annotations: move('CastSpell', 1, 31, 42, 12, 10), persistentAnnotations: [target(4, 42, 25)],
    actions: [action('Play', 32), action('Cast', 39), ...lands.map(id => action('Activate_Mana', id))] },
  { annotations: resolve(42, a('DamageDealt', 42, 25, { damage: 4, type: 2, markDamage: 1 })),
    gameObjects: [puff({ damage: 4 })], zones: [zone(10)], diffDeletedPersistentAnnotationIds: [4] },
  { turnInfo: turn(5, 'Step_CombatDamage'), annotations: [a('DamageDealt', 25, 1, { damage: 4, type: 1 })],
    gameObjects: [enemyAbility(43, 25)], persistentAnnotations: [a('TriggeringObject', 43, 25)] },
  { annotations: resolve(43, a('TokenCreated', 43, 44)), gameObjects: [card(44, 107, 11, 2)], zones: [zone(11, ...board, 44)] },
  { turnInfo: turn(6), gameObjects: [enemyAbility(45, 44)], annotations: move('Sacrifice', 45, 44, 46, 11, 15), zones: [zone(11, ...board)] },
  { annotations: resolve(45, a('ModifiedLife', 45, 2, { life: 3 })) },
  { gameObjects: [card(47, 110, 10)], zones: [zone(10, 47)], annotations: move('CastSpell', 1, 37, 47, 12, 10) },
  { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 2, reason: 'ResultReason_Concede' }] } }
];
module.exports = { catalog, states };
