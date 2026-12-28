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

// A concession describes the last public position. It never supplies a
// missing damage event or proves that a pending spell would have resolved.
function combatConcession(review) {
  const end = review.finalCombat;
  if (review.result?.reason !== 'Concede' || typeof review.won !== 'boolean'
      || !end?.attackers?.length || end.turn !== review.turns) return null;
  const count = end.attackers.length;
  const attack = count === 1 ? end.attackers[0].name : count + ' creatures';
  const block = end.blockers.length === 1 ? end.blockers[0].name : end.blockers.length + ' creatures';
  const who = end.attacking ? 'You' : 'Your opponent';
  const power = Number.isFinite(end.totalPower) ? ' with ' + end.totalPower + ' total power' : '';
  const lines = [end.declaring
    ? who + ' declared ' + attack + (count === 1 ? ' as an attacker' : ' as attackers') + power + '.'
    : who + ' attacked with ' + attack + '.'];
  if (end.blockers.length) lines.push((end.attacking ? 'Your opponent blocked with ' : 'You blocked with ') + block + '.');
  if (end.unblocked) {
    const { count, power } = end.unblocked;
    lines.push((count === 1 ? 'The unblocked attacker had ' : 'The ' + count + ' unblocked attackers had ')
      + power + (count === 1 ? ' power.' : ' total power.'));
  }
  const last = review.gameTrajectory?.at(-1);
  const score = last?.gameTurn === end.turn && last.you?.life > 0 && last.opponent?.life > 0
    ? ' at ' + (review.won ? last.opponent.life : last.you.life) + ' life' : '';
  const conceded = (review.won ? 'Your opponent conceded' : 'You conceded') + score;
  if (end.spells.length === 1) {
    const { name, target } = end.spells[0];
    const role = target?.role === 'blocker' ? end.blockers : end.attackers;
    const detail = target ? ' targeting ' + (target.yours ? 'your ' : 'the opposing ')
      + (role.length === 1 ? target.role : target.name) : '';
    lines.push(conceded + ' with ' + name + ' still on the stack' + detail + '.');
  } else {
    lines.push(conceded + (end.spells.length ? ' with ' + join(end.spells.map(s => s.name)) + ' still on the stack.' : (end.declaring ? ' before blocks.' : ' during combat.')));
  }
  return lines.join(' ');
}

function supportingPlays(links, damage, seat, add) {
  const boosts = new Map();
  const laterCombat = (link, after) => damage.filter(e => e.turn === link.turn && e.stateId > after
    && e.sourceCard?.instanceId === link.target.instanceId && dealtBy(e, seat) && hitsPlayer(e, 3 - seat)
    && /^(First-strike damage|Combat damage|Damage)$/.test(e.step));
  for (const link of links) {
    const { kind, turn, source, target } = link;
    if (kind === 'recoveredPlay' && !links.some(l => l.kind === 'landBoost' && l.landId === target.instanceId)) {
      add(turn, source.name + ' returned ' + target.name + ' from your graveyard. You played it that turn.');
    }
    if (kind === 'bounce') add(turn, source.name + ' returned ' + target.name + ' to your opponent’s hand.');
    if (kind === 'trade') add(turn, source.name + ' and ' + target.name + ' dealt damage to each other and both died.');
    if (kind === 'assistedDamage') {
      const hits = laterCombat(link, link.stateId);
      add(turn, 'As ' + source.name + ' resolved, ' + target.name + ' dealt ' + link.amount + ' damage to '
        + link.victim.name + ', which died.' + (hits.length ? ' ' + target.name + ' then dealt ' + total(hits)
          + ' combat damage to your opponent.' : ''));
    }
    if (kind === 'landBoost') {
      const key = [turn, source.instanceId, target.instanceId].join('/');
      if (!boosts.has(key)) boosts.set(key, new Map());
      boosts.get(key).set(link.landId, link);
    }
    if (kind === 'millCast') {
      const returned = links.find(l => l.kind === 'landReturn' && l.turn === link.millTurn && l.source.instanceId === source.instanceId);
      add(link.millTurn, source.name + ' milled ' + target.name + (returned ? ' and returned ' + returned.target.name + ' to hand' : '') + '.');
      add(turn, 'You cast ' + target.name + ' from your graveyard.', target.instanceId);
    }
  }
  for (const group of boosts.values()) {
    const items = [...group.values()];
    const { source, target, turn, returned } = items[0];
    const hits = laterCombat(items[0], Math.max(...items.map(l => l.stateId)));
    const sum = key => items.reduce((n, l) => n + l[key], 0);
    const lands = items.length === 1 ? 'one land' : items.length + ' lands';
    const play = returned && items.length === 1
      ? source.name + ' returned ' + returned + ' to hand. You played it that turn. '
      : source.name + ' put ' + lands + ' onto the battlefield. ';
    add(turn, play + target.name + ' got +'
      + sum('power') + '/+' + sum('toughness') + ' from ' + (items.length === 1 ? 'that land' : 'those lands')
      + (hits.length ? ' and dealt ' + total(hits) + ' combat damage to your opponent' : '') + '.');
  }
}

// Match the selected card to its cast and token by zone IDs. Damage is
// counted separately, so neither blocking nor finding a card adds damage.
function defensivePlays(links, add) {
  const removals = new Map();
  for (const link of links) {
    const { turn, kind, source, target } = link;
    if (kind === 'toHand') {
      const cast = links.find(l => l.kind === 'selectionCast' && l.handId === target.instanceId);
      const later = cast && cast.turn >= turn ? ' You cast it ' + (cast.turn === turn ? 'that turn' : 'on turn ' + cast.turn) + '.' : '';
      add(turn, source.name + ' put ' + target.name + ' into your hand from your library.' + later);
    }
    if (kind === 'block' && link.power >= 4) {
      const token = links.find(l => l.kind === 'token' && l.target.instanceId === source.instanceId);
      const blocker = token ? token.source.name + '’s ' + source.name + ' token' : source.name;
      const stats = Number.isFinite(link.toughness) ? ' (' + link.power + '/' + link.toughness + ')' : '';
      add(turn, blocker + ' blocked ' + target.name + stats + '.');
    }
    if (kind === 'removal') {
      const key = [turn, source.instanceId, target.instanceId].join('/');
      if (!removals.has(key)) removals.set(key, []);
      removals.get(key).push(link);
    }
  }
  for (const group of removals.values()) {
    const { turn, source, target, move } = group[0];
    const spell = 'Your opponent’s ' + source.name;
    if (move === 'Damage') {
      const dealers = group.map(l => l.dealer?.name).filter(Boolean);
      const agent = dealers.length ? 'As your opponent’s ' + source.name + ' resolved, ' + join(dealers) : spell;
      add(turn, agent + ' dealt ' + total(group) + ' damage to your ' + target.name + ', which died.');
    } else {
      add(turn, spell + (move === 'Destroy' ? ' destroyed ' : ' exiled ') + 'your ' + target.name + '.');
    }
  }
}

function reviewHighlights(review, seat) {
  if (!seat || review.status !== 'complete') return [];
  const links = review.links || [];
  const damage = review.damageEvents || [];
  const moments = [];
  const graveCasts = new Map();
  const add = (turn, text, graveCastId) => {
    const moment = { turn, text };
    moments.push(moment);
    if (graveCastId) graveCasts.set(graveCastId, moment);
  };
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
  supportingPlays(links, damage, seat, add);
  defensivePlays(links, add);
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
    const cast = graveCasts.get(source.instanceId);
    if (cast?.turn === turn && ids.size === 1 && !draws) {
      const when = hits.every(e => e.turn === hits[0].turn) ? ' on turn ' + hits[0].turn : '';
      cast.text += ' Its ' + target.name + ' token dealt ' + total(hits) + ' damage to your opponent' + when + '.';
      continue;
    }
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
  const ending = combatConcession(review);
  if (ending) add(review.turns, ending);
  return moments.sort((a, b) => a.turn - b.turn);
}

module.exports = { winningFinish, reviewHighlights };
