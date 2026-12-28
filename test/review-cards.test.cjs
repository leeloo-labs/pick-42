'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const view = vm.createContext({});
vm.runInContext(fs.readFileSync(__dirname + '/../src/draft-renderer/views/review-cards.js', 'utf8'), view);

test('review references preserve punctuation, full names, overlapping tokens and repeated mentions', () => {
  const match = view.reviewCardMatcher({
    setCode: 'WOE',
    links: [
      { kind: 'cast', source: { name: "Beluna's Gatekeeper" }, face: 'Entry Denied' },
      { kind: 'bounceAura', target: { name: 'Wicked Visitor' }, aura: { name: 'Wicked' } },
      { kind: 'auraReturn', target: { name: 'Goddric, Cloaked Reveler' } }
    ],
    damageEvents: [{ sourceCard: { name: 'Red Alert!' } }]
  });
  const text = 'Entry Denied returned Wicked Visitor. The Wicked Role from Beluna’s Gatekeeper. ' +
    'Goddric, Cloaked Reveler’s turn. You recast Goddric. Wickedness. Entry Denied. Red Alert!';
  assert.deepEqual(Array.from(match(text), m => [text.slice(m.start, m.end), m.name]), [
    ['Entry Denied', 'Entry Denied'], ['Wicked Visitor', 'Wicked Visitor'], ['Wicked Role', 'Wicked'],
    ['Beluna’s Gatekeeper', "Beluna's Gatekeeper"], ['Goddric, Cloaked Reveler', 'Goddric, Cloaked Reveler'],
    ['Goddric', 'Goddric, Cloaked Reveler'], ['Entry Denied', 'Entry Denied'], ['Red Alert!', 'Red Alert!']
  ]);
});

test('review alternatives, draw tables and deck changes include cards without an observed cast', () => {
  const match = view.reviewCardMatcher({
    setCode: 'WOE', deck: { cards: [{ name: 'Song of Totentanz' }] },
    links: [{ kind: 'shortfall', counts: ['Ice Out'], sequence: { land: 'Island' } }],
    postGame: { drawQuality: { cards: [{ name: 'Twining Twins' }] }, buildDeviation: { cut: [{ name: 'Cut In' }] } }
  });
  const text = 'Island Song of Totentanz Song 3 Rats Ice Out Twining Twins −2× Cut In';
  assert.deepEqual(Array.from(match(text), m => m.name),
    ['Island', 'Song of Totentanz', 'Song of Totentanz', 'Rat', 'Ice Out', 'Twining Twins', 'Cut In']);
});

test('recaps include previous games in the event and exclude unrelated games and ratings', () => {
  const review = { draftId: 'a', id: 'last', postGame: { verdict: { scope: 'event' } },
    sourceEvidence: { seventeenLands: [{ name: 'Draw' }] } };
  const games = [
    { draftId: 'a', id: 'first', finalCombat: { attackers: [{ name: 'Unruly Catapult' }] } },
    { draftId: 'b', id: 'other', cardsPlayed: [{ name: 'Spock' }] }
  ];
  const text = 'Draw · Spock · Unruly Catapult';
  assert.deepEqual(Array.from(view.reviewCardMatcher(review, games)(text), m => m.name), ['Unruly Catapult']);
  assert.equal(view.reviewCardMatcher({ ...review, postGame: {} }, games)(text).length, 0);
});
