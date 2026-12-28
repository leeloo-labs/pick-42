'use strict';

const { normalizeCardName } = require('../csv.cjs');
const { sets } = require('./data.json');
const cardRows = require('./cards.json');
const minimum = 100;
const cache = new Map();
const rate = (wins, games) => games >= minimum ? Math.round(1000 * wins / games) / 10 : null;

function measurement([name, hw, hand, nw, unseen, dw, drawn, pw, played]) {
  const gih = rate(hw, hand);
  const gd = rate(dw, drawn);
  const gp = rate(pw, played);
  const gns = rate(nw, unseen);
  const basis = gih != null ? 'GIH' : gd != null ? 'GD' : gp != null ? 'GP' : null;
  const improvement = gih != null && gns != null ? Math.round(1000 * (hw / hand - nw / unseen)) / 10 : null;
  return {
    name, key: normalizeCardName(name), source: '17lands', winRateBasis: basis,
    gihWinRate: gih ?? gd ?? gp, gamesInHand: basis === 'GIH' ? hand : basis === 'GD' ? drawn : basis === 'GP' ? played : null,
    gamesNotSeen: unseen, gamesNotSeenWinRate: gns, improvementInHand: improvement, improvementWhenDrawn: improvement
  };
}

function profile(code) {
  if (!Object.hasOwn(sets, code)) return null;
  if (!cache.has(code)) {
    const names = new Set();
    const slots = {};
    for (const [format, event] of Object.entries(sets[code].events)) {
      const data = event.rows.map(measurement);
      for (const row of data) names.add(row.key);
      const rated = data.filter(r => r.winRateBasis).length;
      if (!rated) continue;
      slots[format] = {
        bundled: true, format, setCode: code, data, count: data.length, rated,
        label: 'Built in · 17Lands · ' + event.games.toLocaleString('en-US') + ' games · through ' + event.last
      };
    }
    cache.set(code, { names, slots });
  }
  return cache.get(code);
}

function catalog(...overrides) {
  const result = Object.fromEntries(Object.entries(cardRows).map(([id, [name, manaCost, typeLine, rulesText, printedPower, printedToughness, rarity]]) =>
    [id, { name, manaCost, typeLine, rulesText, printedPower, printedToughness, rarity }]));
  for (const source of overrides) {
    for (const [id, card] of Object.entries(source || {})) {
      const fallback = result[id];
      result[id] = fallback && normalizeCardName(fallback.name) === normalizeCardName(card.name)
        ? { ...fallback, ...card, rarity: card.rarity || fallback.rarity } : card;
    }
  }
  return result;
}

const available = Object.entries(sets).map(([code, {name, releasedAt, events}]) => ({code, name, releasedAt, formats: Object.keys(events)}));
module.exports = { profile, catalog, available, measurement };
