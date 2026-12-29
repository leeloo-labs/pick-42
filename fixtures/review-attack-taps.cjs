'use strict';

// Synthetic public IDs. Renew pays by exiling its parent before either
// the tap or the stun counter resolves. The second tap is a separate spell.
const { card, zone, turn, move, target, annotate } = require('./review-support.cjs');
const catalog = {
  101: { name: 'Constrictor Sage', typeLine: 'Creature', rulesText: 'Renew — {2}{U}, Exile this card from your graveyard: Tap target creature an opponent controls and put a stun counter on it.' },
  102: { name: 'Skimming Strike', typeLine: 'Instant', rulesText: 'Tap up to one target creature. Draw a card.' },
  103: { name: 'Temur Tawnyback', typeLine: 'Creature' },
  104: { name: 'Dragonologist', typeLine: 'Creature' },
  105: { name: 'Equilibrium Adept', typeLine: 'Creature' },
  106: { name: 'Jeskai Shrinekeeper', typeLine: 'Creature' },
  107: { name: 'Goblin', typeLine: 'Token Creature' }
};
const life = lifeTotal => [{ systemSeatNumber: 1, lifeTotal }, { systemSeatNumber: 2, lifeTotal: 25 }];
const tap = (id, victim) => [annotate('ResolutionStart',id,id),
  annotate('TappedUntappedPermanent',id,victim,{ tapped: 1 }), annotate('ResolutionComplete',id,id)];
const hit = (from, damage) => annotate('DamageDealt',from,1,{ type: 1, damage });
const exile = (...objectInstanceIds) => ({ zoneId: 16, type: 'ZoneType_Exile', ownerSeatId: 2, objectInstanceIds });
const states = [
  { gameInfo: { matchID: 'synthetic-tapped', gameNumber: 1 }, turnInfo: turn(18), players: life(7),
    gameObjects: [card(21,103,11),card(22,104,11),card(23,105,11,2),card(24,106,11,2),
      card(25,107,11,2),card(30,101,15,2)],
    zones: [zone(10),zone(11,21,22,23,24,25),zone(15,30),exile()] },
  { turnInfo: turn(19), gameObjects: [card(31,200,10,2,{ type: 'GameObjectType_Ability', parentId: 30 })],
    zones: [zone(10,31)], persistentAnnotations: [target(1,31,21)] },
  { annotations: move('Exile',31,30,32,15,16), zones: [zone(15),exile(32)], gameObjects: [card(32,101,16,2)] },
  { annotations: tap(31,21), diffDeletedPersistentAnnotationIds: [1], zones: [zone(10)] },
  { gameObjects: [card(33,102,10,2)], zones: [zone(10,33)], persistentAnnotations: [target(2,33,22)] },
  { annotations: tap(33,22), diffDeletedPersistentAnnotationIds: [2], zones: [zone(10)] },
  { turnInfo: turn(19,'Step_DeclareBlock') },
  { turnInfo: turn(19,'Step_FirstStrikeDamage'), annotations: [hit(23,2)], players: life(5) },
  { turnInfo: turn(19,'Step_CombatDamage'), annotations: [hit(23,2),hit(24,3),hit(25,1)], players: life(-1) },
  { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 2, reason: 'ResultReason_LossOfLife' }] } }
];
module.exports = { catalog, states };
