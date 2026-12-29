'use strict';

// Synthetic public zone changes. No hidden hand or library objects are needed.
const { card, zone, turn, move, target, annotate: a } = require('./review-support.cjs');
const catalog = {
  101: { name: 'Reveler', typeLine: 'Creature', rulesText: 'Celebration — As long as two or more nonland permanents entered this turn, this creature has flying.' },
  102: { name: 'Engine', typeLine: 'Creature' },
  103: { name: 'Flicker', typeLine: 'Instant' },
  104: { name: 'Prison', typeLine: 'Artifact', rulesText: 'Exile target creature.' },
  105: { name: 'Study', typeLine: 'Instant', rulesText: 'Draw two cards.' },
  106: { name: 'Torch', typeLine: 'Instant' },
  107: { name: 'Treasure', typeLine: 'Artifact — Treasure' }
};
const done = id => a('ResolutionComplete', id, id);
const ability = (id, parentId, seat) => card(id, 200, 10, seat, { type: 'GameObjectType_Ability', parentId });
const states = [
  { gameInfo: { matchID: 'public-pressure', gameNumber: 1 }, turnInfo: turn(6),
    gameObjects: [card(20, 101, 11, 1, { power: 3, toughness: 3 }), card(21, 102, 10), card(22, 105, 10, 2)],
    zones: [zone(10, 21, 22), zone(11, 20), zone(12), zone(13),
      { zoneId: 16, type: 'ZoneType_Exile', objectInstanceIds: [] },
      { zoneId: 17, type: 'ZoneType_Hand', ownerSeatId: 2, objectInstanceIds: [] },
      { zoneId: 18, type: 'ZoneType_Library', ownerSeatId: 2, objectInstanceIds: [] }] },
  { annotations: [...move('Draw', 22, 80, 81, 18, 17), ...move('Draw', 22, 82, 83, 18, 17), done(22)] },
  { gameObjects: [card(21, 102, 11)], zones: [zone(11, 20, 21)],
    annotations: [a('ZoneTransfer', 1, 21, { zone_src: 10, zone_dest: 11, category: 'Resolve' })] },
  { gameObjects: [card(20, 101, 11, 1, { power: 4, toughness: 4 }), card(23, 107, 11)],
    zones: [zone(11, 20, 21, 23)], annotations: [a('TokenCreated', 0, 23)], persistentAnnotations: [a('AddAbility', 20, 20)] },
  { turnInfo: turn(7), gameObjects: [card(24, 104, 11, 2), ability(25, 24, 2), card(26, 103, 10)],
    zones: [zone(11, 20, 21, 23, 24), zone(10, 25, 26)], persistentAnnotations: [target(1, 25, 21), target(2, 26, 21)] },
  { annotations: [...move('Exile', 26, 21, 27, 11, 16), done(26)], zones: [zone(11, 20, 23, 24)] },
  { gameObjects: [ability(28, 26, 1)], zones: [zone(10, 28)] },
  { gameObjects: [card(29, 102, 11)], zones: [zone(11, 20, 23, 24, 29)],
    annotations: [...move('Return', 28, 27, 29, 16, 11), done(28)] },
  { turnInfo: turn(9), gameObjects: [card(30, 106, 10, 2)], zones: [zone(10, 30)], persistentAnnotations: [target(3, 30, 29)] },
  { annotations: [a('DamageDealt', 30, 29, { damage: 3 })] },
  { annotations: [done(30), ...move('SBA_Damage', 0, 29, 31, 11, 16)] },
  { gameInfo: { stage: 'GameStage_GameOver', results: [{ winningTeamId: 2, reason: 'ResultReason_Concede' }] } }
];
module.exports = { catalog, states };
