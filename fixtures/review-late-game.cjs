'use strict';

// Synthetic public transfers. The bounced creature loses its battlefield
// identity, and two other creatures exchange damage in the same update.
const { catalog, card, zone, turn, ability, target, move, annotate } = require('./review-support.cjs');
const opposingHand = { ...zone(12), zoneId: 16, ownerSeatId: 2 };
const states = [
  {
    gameInfo: { matchID: 'late-game', gameNumber: 1 }, turnInfo: turn(10),
    players: [{ systemSeatNumber: 1, lifeTotal: 20 }, { systemSeatNumber: 2, lifeTotal: 15 }],
    gameObjects: [card(20, 101, 11), ability(21, 20), card(22, 103, 12)],
    zones: [zone(10), zone(11, 20), zone(12, 22), zone(13), zone(14), zone(15), opposingHand],
    annotations: move('Return', 21, 17, 22, 13, 12)
  },
  {
    gameObjects: [card(23, 103, 11)], zones: [zone(12), zone(11, 20, 23)],
    annotations: move('PlayLand', 0, 22, 23, 12, 11)
  },
  {
    turnInfo: turn(12), gameObjects: [card(30, 105, 11), card(31, 120, 11, 2), ability(32, 30), card(33, 121, 11, 2)],
    zones: [zone(11, 20, 23, 30, 31, 33)], persistentAnnotations: [target(1, 32, 31)]
  },
  {
    diffDeletedPersistentAnnotationIds: [1], zones: [zone(11, 20, 23, 30, 33)],
    annotations: move('Return', 32, 31, 34, 11, 16)
  },
  {
    turnInfo: turn(14, 'Step_CombatDamage'), zones: [zone(11, 20, 23), zone(13, 35), zone(15, 36)],
    annotations: [annotate('DamageDealt', 30, 33, { damage: 4 }), annotate('DamageDealt', 33, 30, { damage: 4 }),
      ...move('SBA_Damage', 0, 30, 35, 11, 13), ...move('SBA_Damage', 0, 33, 36, 11, 15)]
  },
  { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 2, reason: 'ResultReason_Concede' }] } }
];
module.exports = { catalog: { ...catalog,
  120: { name: 'Una Chin-Riley, Number One', typeLine: 'Legendary Creature' },
  121: { name: 'Dominion Assault Force', typeLine: 'Creature' }
}, states };
