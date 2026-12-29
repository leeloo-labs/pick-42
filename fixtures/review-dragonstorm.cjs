'use strict';

// Synthetic GRE sequence. A choice separates the damage from the
// state-based death. The same dealer trades with two different copies.
const { card, zone, annotate, move, target, turn } = require('./review-support.cjs');
const catalog = {
  101: { name: 'Piercing Exhale', typeLine: 'Sorcery' },
  102: { name: 'Temur Tawnyback', typeLine: 'Creature' },
  103: { name: 'Jeskai Shrinekeeper', typeLine: 'Creature' },
  104: { name: 'Sibsig Appraiser', typeLine: 'Creature' }
};
const states = [
  {
    gameInfo: { matchID: 'synthetic-dragonstorm', gameNumber: 1 }, turnInfo: turn(12),
    players: [{ systemSeatNumber: 1, lifeTotal: 16 }, { systemSeatNumber: 2, lifeTotal: 18 }],
    gameObjects: [card(30,101,10), card(31,102,11), card(32,103,11,2), card(33,104,11,2), card(34,104,11,2)],
    zones: [zone(10,30), zone(11,31,32,33,34), zone(13), zone(15)],
    persistentAnnotations: [target(1,30,31), target(2,30,32)]
  },
  { annotations: [
    annotate('ResolutionStart',30,30), annotate('DamageDealt',31,32,{ damage: 4 }),
    annotate('MultistepEffectStarted',30,30)
  ] },
  {
    zones: [zone(10), zone(11,31,33,34), zone(15,42)], diffDeletedPersistentAnnotationIds: [1,2],
    annotations: [annotate('MultistepEffectComplete',30,30), annotate('ResolutionComplete',30,30),
      ...move('SBA_Damage',0,32,42,11,15)]
  },
  { turnInfo: turn(12,'Step_CombatDamage') },
  {
    zones: [zone(11), zone(13,41), zone(15,42,43,44)],
    annotations: [
      ...[33,34].flatMap(id => [annotate('DamageDealt',31,id,{ damage: 2, type: 1 }),
        annotate('DamageDealt',id,31,{ damage: 2, type: 1 })]),
      ...move('SBA_Damage',0,31,41,11,13), ...move('SBA_Damage',0,33,43,11,15), ...move('SBA_Damage',0,34,44,11,15)
    ]
  },
  { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 1, reason: 'ResultReason_Concede' }] } }
];

module.exports = { catalog, states };
