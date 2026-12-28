'use strict';

const total = hits => hits.reduce((sum, hit) => sum + hit.amount, 0);
const dealtBy = (event, seat) => Number(event.sourceCard?.controllerSeatId || event.sourceCard?.ownerSeatId) === seat;
const hitsPlayer = (event, seat) => event.amount > 0 && event.affectedIds?.includes(seat);
const join = names => names.length <= 2 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);

// Require consecutive snapshots and a reconciled life change. A concession,
// a missing combat step or a life adjustment cannot establish this finish.
function winningFinish(review) {
  const unavailable = { detected: false, reason: 'No verified final attack.' };
  if (review.won !== true || review.status !== 'complete' || /concede/i.test(review.result?.reason || '')) return unavailable;
  const seat = Number(review.result?.winnerSeatId);
  const [before, end] = (review.gameTrajectory || []).slice(-2);
  if (![1, 2].includes(seat) || !before || before.gameTurn + 1 !== end.gameTurn || end.activeSeatId !== seat) return unavailable;
  const life = end.you?.life;
  const start = before.opponent?.life;
  if (!(life > 0 && start > 0 && Number.isFinite(end.opponent?.life) && end.opponent.life <= 0)) return unavailable;
  const hits = (review.damageEvents || []).filter(e => e.turn === end.gameTurn && dealtBy(e, seat)
    && hitsPlayer(e, 3 - seat) && /^(First-strike damage|Combat damage|Damage)$/.test(e.step));
  const damage = total(hits);
  if (!hits.length || start - damage !== end.opponent.life) return unavailable;
  const sources = new Map();
  for (const hit of hits) {
    const name = hit.tokenCreator ? hit.tokenCreator.name + '’s ' + hit.sourceCard.name : hit.sourceCard.name;
    sources.set(name, (sources.get(name) || 0) + hit.amount);
  }
  const split = join([...sources].sort((a, b) => b[1] - a[1]).map(([name, amount]) => name + ' (' + amount + ')'));
  const comeback = before.you?.life > 0 && start - before.you.life >= 5 && before.you.life <= 5;
  const narrow = life <= 3;
  const label = comeback ? 'COMEBACK WIN' : narrow ? 'NARROW WIN' : 'FINAL ATTACK';
  return {
    detected: true, label, comeback, narrow, life, damage, start, turn: end.gameTurn,
    confidence: 'TURN ' + end.gameTurn + ' · COMBAT DAMAGE RECORDED',
    title: damage + ' damage against ' + start + ' life',
    summary: split + ' dealt the final ' + damage + ' combat damage.',
    action: 'You finished at ' + life + ' life.'
  };
}

function reviewHighlights(review, seat) {
  if (!seat || review.status !== 'complete') return [];
  const links = review.links || [];
  const damage = review.damageEvents || [];
  const moments = [];
  const add = (turn, text) => moments.push({ turn, text });
  const casts = links.filter(l => l.kind === 'cast');
  for (const link of links) {
    const { turn, kind, source, target } = link;
    if (kind === 'doubleStrike') {
      const hits = damage.filter(e => e.turn === turn && e.sourceCard?.instanceId === target.instanceId && hitsPlayer(e, 3 - seat));
      if (hits.some(e => e.step === 'First-strike damage') && hits.some(e => e.step === 'Combat damage')) {
        add(turn, source.name + ' gave ' + target.name + ' double strike. It dealt ' + total(hits) + ' to your opponent across both damage steps.');
      }
    }
    if (kind === 'return' && casts.some(c => c.turn === turn && c.source.stableId === 'i:' + target.stableId)) {
      const prior = casts.some(c => c.turn < turn && c.source.stableId === 'i:' + target.stableId);
      add(turn, source.name + ' returned ' + target.name + ' to hand. You cast it ' + (prior ? 'again ' : '') + 'that turn.');
    }
    if (kind === 'cast' && link.face) {
      const later = casts.find(c => !c.face && c.source.stableId === source.stableId && c.turn >= turn);
      add(turn, 'You cast ' + link.face + (later ? ', then cast ' + source.name + ' on turn ' + later.turn : ' from ' + source.name) + '.');
    }
  }
  const creators = new Map();
  for (const link of links.filter(l => l.kind === 'token')) {
    const key = [link.source.instanceId, link.target.name, link.turn].join('/');
    if (!creators.has(key)) creators.set(key, []);
    creators.get(key).push(link);
  }
  for (const group of creators.values()) {
    const { turn, source, target } = group[0];
    const ids = new Set(group.map(g => g.target.instanceId));
    const hits = damage.filter(e => ids.has(e.sourceCard?.instanceId) && dealtBy(e, seat) && hitsPlayer(e, 3 - seat));
    if (!hits.length) continue;
    const draws = links.filter(l => l.kind === 'draw' && l.source.instanceId === source.instanceId && l.turn === turn).length;
    add(turn, source.name + (draws ? ' drew ' + draws + (draws === 1 ? ' card' : ' cards') + ' and' : '') +
      ' created ' + ids.size + ' ' + target.name + ' token' + (ids.size === 1 ? '' : 's') +
      ' that dealt ' + total(hits) + ' damage to your opponent.');
  }
  const biggest = damage.filter(e => hitsPlayer(e, seat) && dealtBy(e, 3 - seat) && e.amount >= 5)
    .sort((a, b) => b.amount - a.amount)[0];
  if (biggest) {
    const before = review.gameTrajectory?.find(t => t.gameTurn === biggest.turn - 1)?.you?.life;
    const after = review.gameTrajectory?.find(t => t.gameTurn === biggest.turn)?.you?.life;
    const swing = before - after === biggest.amount ? ' Your life went from ' + before + ' to ' + after + '.' : '';
    add(biggest.turn, biggest.sourceCard.name + ' dealt ' + biggest.amount + ' damage to you.' + swing);
  }
  return moments.sort((a, b) => a.turn - b.turn);
}

module.exports = { winningFinish, reviewHighlights };
