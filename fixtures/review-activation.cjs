'use strict';

// Synthetic targeted toughness loss, paid stun replacements, a detached
// opposing Role and a draw leading to a removal spell and an untap.
const { card, ability, zone, turn, target, move, annotate: a } = require('./review-support.cjs');
const catalog = {
  101: { name: 'Reveler', typeLine: 'Creature' },
  102: { name: 'Shrink', typeLine: 'Instant' },
  103: { name: 'Faerie', typeLine: 'Creature', rulesText: '{1}{U}: Untap this creature.' },
  104: { name: 'Catapult', typeLine: 'Artifact Creature' },
  105: { name: 'Bounce', typeLine: 'Sorcery' },
  106: { name: 'Visitor', typeLine: 'Creature' },
  107: { name: 'Wicked', typeLine: 'Enchantment — Aura Role' },
  108: { name: 'Torch', typeLine: 'Instant' }
};
const resolve = (id, ...events) => [a('ResolutionStart', id, id), ...events, a('ResolutionComplete', id, id)];
const stun = id => a('CounterRemoved', id, 21, { counter_type: 172, transaction_amount: 1 });
const pay = id => ({
  gameObjects: [ability(id, 21)], zones: [zone(10, id)],
  annotations: [a('ManaPaid', 90, id, { id: id * 2 }), a('ManaPaid', 91, id, { id: id * 2 + 1 }),
    a('UserActionTaken', 1, id, { actionType: 2 })]
});
const tap = id => a('TappedUntappedPermanent', id, 22, { tapped: 1 });
const ping = () => a('DamageDealt', 22, 2, { damage: 1, type: 2 });
const minus = a('PowerToughnessModCreated', 30, 20, { power: -3, toughness: -3 });
const visitorHand = { zoneId: 16, ownerSeatId: 2, type: 'ZoneType_Hand', objectInstanceIds: [] };
const states = [
  { gameInfo: { matchID: 'synthetic-activation', gameNumber: 1 }, turnInfo: turn(1),
    players: [{ systemSeatNumber: 1, lifeTotal: 20 }, { systemSeatNumber: 2, lifeTotal: 20 }],
    gameObjects: [card(20, 101, 11, 1, { toughness: 3 }), card(21, 103, 11, 1, { isTapped: true }),
      card(22, 104, 11), card(23, 105, 12), card(24, 106, 11, 2), card(25, 107, 11, 2), card(30, 102, 10, 2)],
    zones: [zone(10, 30), zone(11, 20, 21, 22, 24, 25), zone(12, 23), zone(13), zone(14), zone(15), visitorHand],
    persistentAnnotations: [target(1, 30, 20), { ...a('Attachment', 25, 24), id: 2 }] },
  { annotations: [...resolve(30, minus), ...move('SBA_ZeroToughness', 0, 20, 31, 11, 13)],
    zones: [zone(10), zone(11, 21, 22, 24, 25)], diffDeletedPersistentAnnotationIds: [1] },
  { turnInfo: turn(2), annotations: [stun(100)] },
  pay(32),
  { annotations: resolve(32, stun(101)) },
  pay(33),
  { annotations: resolve(33, stun(102)) },
  { turnInfo: turn(4, 'Step_CombatDamage'), gameObjects: [card(21, 103, 11, 1, { isTapped: false })],
    annotations: [a('DamageDealt', 21, 2, { type: 1, damage: 3 })] },
  { turnInfo: turn(4), gameObjects: [card(34, 105, 10)], zones: [zone(10, 34), zone(12)],
    persistentAnnotations: [target(3, 34, 24)], annotations: move('CastSpell', 1, 23, 34, 12, 10) },
  { annotations: [...resolve(34, ...move('Return', 34, 24, 35, 11, 16), ...move('Draw', 34, 36, 37, 14, 12)),
      ...move('SBA_UnattachedAura', 0, 25, 38, 11, 15), a('TokenDeleted', 38, 38)],
    zones: [zone(11, 21, 22), zone(12, 37), zone(10, 39)], diffDeletedPersistentAnnotationIds: [2, 3],
    persistentAnnotations: [a('TriggeringObject', 39, 25)],
    gameObjects: [card(37, 108, 12), card(39, 201, 10, 2, { type: 'GameObjectType_Ability', parentId: 25 })] },
  { annotations: resolve(39, a('ModifiedLife', 39, 1, { life: -1 })) },
  { turnInfo: turn(5), gameObjects: [card(40, 106, 11, 2)], zones: [zone(10), zone(11, 21, 22, 40)],
    annotations: [tap(41), ping()] },
  { gameObjects: [card(42, 108, 10), ability(43, 22)], zones: [zone(10, 42, 43), zone(12)],
    annotations: move('CastSpell', 1, 37, 42, 12, 10), persistentAnnotations: [target(4, 42, 40), a('TriggeringObject', 43, 42)] },
  { annotations: resolve(43, a('TappedUntappedPermanent', 1, 22, { tapped: 0 })) },
  { annotations: [...resolve(42, a('DamageDealt', 42, 40, { type: 2, damage: 2 })), ...move('SBA_Damage', 0, 40, 44, 11, 15)],
    zones: [zone(11, 21, 22)], diffDeletedPersistentAnnotationIds: [4] },
  { gameObjects: [ability(45, 22)], annotations: [tap(45)] },
  { annotations: resolve(45, ping()) },
  { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 1, reason: 'ResultReason_Concede' }] } }
];
module.exports = { catalog, states };
