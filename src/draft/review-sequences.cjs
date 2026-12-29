'use strict';

const first = 'First-strike damage';
const regular = 'Combat damage';
const from = (hit, seat) => Number(hit.sourceCard?.controllerSeatId || hit.sourceCard?.ownerSeatId) === seat;
const to = (hit, id) => hit.amount > 0 && hit.affectedIds?.includes(id);
const combat = hit => hit.combatDamage !== false && [first, regular].includes(hit.step);
const sum = hits => hits.reduce((n, hit) => n + hit.amount, 0);

// Confirm one lethal combat against the life totals on either side of
// the turn. A double striker contributes both hits but is one attacker.
function tappedFinish(review, seat) {
  const turn = review.turns;
  const [before, end] = (review.gameTrajectory || []).slice(-2);
  if (!seat || review.won !== false || review.status !== 'complete' || before?.gameTurn !== turn - 1 ||
      end?.gameTurn !== turn || end.activeSeatId !== 3 - seat || !(before.you?.life > 0 && end.you?.life <= 0)) return null;
  const hits = (review.damageEvents || []).filter(e => e.turn === turn && e.kind === 'damage' && to(e, seat));
  const hit = hits[0];
  if (hit?.combatWindow == null || !hits.every(e => e.combatDamage === true && combat(e) &&
      e.combatWindow === hit.combatWindow && e.sourceCard?.instanceId && from(e, 3 - seat)) ||
      sum(hits) !== before.you.life - end.you.life) return null;
  const taps = (review.links || []).filter(l => l.kind === 'attackTap' && l.turn === turn &&
    l.stateId === hit.stateId && l.tapState < hit.stateId);
  if (new Set(taps.map(l => l.target.instanceId)).size < 2) return null;
  const attackers = new Set(hits.map(e => e.sourceCard.instanceId)).size;
  const actions = taps.map(l => l.source.name + (l.renew ? '’s Renew ability' : '') + ' tapped ' + l.target.name + '.');
  const damage = sum(hits);
  const split = hits.filter(e => e.step === first);
  const detail = split.length && split.length < hits.length
    ? ' (' + sum(split) + ' first strike + ' + (damage - sum(split)) + ' regular)' : '';
  const text = actions.join(' ') + ' You were at ' + before.you.life + ' life. ' +
    attackers + (attackers === 1 ? ' attacker dealt ' : ' attackers dealt ') + damage + ' damage' + detail + '.';
  return { turn, text, damage, attackers, tapped: taps.length, life: before.you.life };
}

// Join only the two player hits from one attacker in one combat. Keep
// creature damage, repeated abilities and other copies independent.
function largestHit(review, seat) {
  const incoming = (review.damageEvents || []).filter(h => from(h, 3 - seat) && to(h, seat));
  const groups = new Map();
  for (const hit of incoming) {
    const id = hit.sourceCard.instanceId;
    const key = id && combat(hit) ? [hit.turn, hit.combatWindow, id].join('/') : hit;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(hit);
  }
  const candidates = [];
  for (const group of groups.values()) {
    const early = group.find(h => h.step === first);
    const late = group.find(h => h.step === regular);
    if (group.length === 2 && early && late && early.stateId < late.stateId) candidates.push([early, late]);
    else for (const hit of group) candidates.push([hit]);
  }
  const hits = candidates.filter(g => sum(g) >= 5).sort((a, b) => sum(b) - sum(a))[0];
  if (!hits) return null;
  const { turn, sourceCard: attacker, stateId } = hits[0];
  const lines = [];
  if (hits.length === 2) {
    const setup = (review.links || []).filter(l => l.turn === turn && l.stateId < stateId &&
      l.target?.instanceId === attacker.instanceId);
    const boost = setup.find(l => l.kind === 'opposingBoost' && l.after === attacker.power);
    const grant = setup.find(l => l.kind === 'opposingStrike');
    if (boost) lines.push(boost.source.name + ' raised ' + attacker.name + ' from ' + boost.before + ' to ' + boost.after + ' power.');
    if (grant) lines.push('Your opponent’s ' + grant.source.name + ' gave ' + (boost ? 'it' : attacker.name) + ' double strike.');
  }
  const split = hits.length === 2 ? ' (' + hits[0].amount + ' first strike + ' + hits[1].amount + ' regular)' : '';
  lines.push((lines.length ? 'The attacker' : attacker.name) + ' dealt ' + sum(hits) + ' damage to you' + split + '.');
  if (combat(hits[0]) && hits[0].combatWindow != null) {
    const group = incoming.filter(e => combat(e) && e.turn === turn && e.combatWindow === hits[0].combatWindow);
    // A partial view of either damage step can't establish the attack total.
    if (group.every(e => e.combatDamage === true && e.sourceCard.instanceId && hits.some(h => h.stateId === e.stateId)) &&
        new Set(group.map(h => h.sourceCard.instanceId)).size > 1) {
      lines.push('The full attack dealt ' + sum(group) + ' damage.');
    }
  }
  const life = t => review.gameTrajectory?.find(x => x.gameTurn === t)?.you.life;
  if (life(turn - 1) - life(turn) === sum(hits)) lines.push('Your life went from ' + life(turn - 1) + ' to ' + life(turn) + '.');
  return { turn, text: lines.join(' '), amount: sum(hits) };
}

function combatBlocks(review, seat) {
  const links = review.links || [];
  const plays = [];
  for (const death of links.filter(l => l.kind === 'blockerDied')) {
    const { source: blocker, target: attacker, turn, stateId } = death;
    const earlier = links.filter(l => l.turn === turn && l.stateId < stateId);
    const block = earlier.find(l => l.kind === 'block' && l.source.instanceId === blocker.instanceId &&
      l.target.instanceId === attacker.instanceId);
    if (!block) continue;
    const hits = (review.damageEvents || []).filter(h => h.turn === turn && h.stateId === stateId && combat(h));
    const incoming = hits.filter(h => from(h, 3 - seat) && h.sourceCard.instanceId === attacker.instanceId);
    const taken = incoming.find(h => to(h, blocker.instanceId));
    if (!taken) continue;
    const strike = earlier.find(l => l.kind === 'doubleStrike' && l.target.instanceId === blocker.instanceId);
    const hit = hits.find(h => from(h, seat) && h.sourceCard.instanceId === blocker.instanceId && to(h, attacker.instanceId));
    const toughness = taken.sourceCard.toughness;
    if (strike && taken.step === first && hit?.step === first && hit.amount < toughness) {
      const exchange = hit.amount === taken.amount
        ? 'Both creatures dealt ' + hit.amount + ' in the first-strike step.'
        : 'In the first-strike step, ' + blocker.name + ' dealt ' + hit.amount + ' and took ' + taken.amount + '.';
      const text = strike.source.name + ' gave ' + blocker.name + ' double strike against ' + attacker.name +
        '. ' + exchange + ' The attacker had ' + toughness + ' toughness. Your blocker died before regular damage.';
      plays.push({ turn, text, title: blocker.name + ' died before its second hit' });
      continue;
    }
    const boost = earlier.find(l => l.kind === 'opposingBoost' && l.target.instanceId === attacker.instanceId &&
      l.stateId > block.stateId && l.before === block.power && l.after === taken.sourceCard.power);
    if (!boost) continue;
    const spill = sum(incoming.filter(h => to(h, seat)));
    const detail = 'Took ' + taken.amount + ' from ' + attacker.name + ' after ' + boost.source.name + ' on turn ' + turn;
    plays.push({ turn, blocker, detail, text: blocker.name + ' blocked ' + attacker.name + ' at ' + block.power + ' power. After ' +
      boost.source.name + ' resolved, the attacker had ' + boost.after + ' power. It dealt ' + taken.amount +
      ' to ' + blocker.name + (spill ? ' and ' + spill + ' to you' : '') +
      (taken.step === first ? ' in the first-strike step.' : ' in combat.') });
  }
  return plays;
}

// A recovery requires sustained low life, an observed answer and damage
// across separate turns. The endpoint is a public board, not a win forecast.
function lateRecovery(review, seat) {
  if (review.won !== false) return null;
  const turns = review.gameTrajectory || [];
  for (const start of turns) {
    const life = start.you?.life;
    if (!(life > 0 && life <= 4 && start.opponent?.life - life >= 8 && start.opponent.creatures > 0)) continue;
    for (const end of turns.filter(t => t.gameTurn >= start.gameTurn + 3 && t.gameTurn <= start.gameTurn + 6)) {
      const inside = t => t > start.gameTurn && t <= end.gameTurn;
      const span = turns.filter(t => inside(t.gameTurn));
      if (span.some((t, i) => t.you.life !== life || t.gameTurn !== start.gameTurn + i + 1)) break;
      if (end.opponent.creatures !== 0 || !(end.you.creatures > 0) || end.opponent.life > 8) continue;
      const hits = (review.damageEvents || []).filter(h => inside(h.turn) && from(h, seat) && to(h, 3 - seat));
      const hitTurns = [...new Set(hits.map(h => h.turn))].sort((a, b) => a - b);
      if (hitTurns.length < 2 || sum(hits) < 8 ||
          sum(hits) !== start.opponent.life - end.opponent.life) continue;
      if (!review.links?.some(l => inside(l.turn) && ['answer', 'bounce', 'trade'].includes(l.kind))) continue;
      const when = hitTurns.slice(0, -1).join(', ') + ' and ' + hitTurns.at(-1);
      return { turn: end.gameTurn, text: 'At ' + life + ' life, you dealt ' + sum(hits) + ' damage on turns ' + when +
        ', taking your opponent from ' + start.opponent.life + ' to ' + end.opponent.life + '. By the end of turn ' +
        end.gameTurn + ', you had ' + end.you.creatures + (end.you.creatures === 1 ? ' creature' : ' creatures') +
        ' and your opponent had none.' };
    }
  }
  return null;
}

function opponentPlays(links, add) {
  for (const link of links) {
    const { kind, source, target, turn } = link;
    if (kind === 'permanentRecast') {
      const bounce = links.find(l => l.kind === 'permanentBounce' && l.target.instanceId === source.instanceId && l.stateId < link.stateId);
      if (bounce) add(turn, 'Your opponent recast ' + target.name + ' after ' + bounce.source.name + ' returned it to hand on turn ' + bounce.turn + '.');
    }
    if (kind === 'sagaExile') {
      const replay = links.find(l => l.kind === 'sagaRecast' && l.target.instanceId === source.instanceId && l.stateId < link.stateId);
      add(turn, replay ? 'Your opponent recast ' + source.name + ' and exiled your ' + target.name + '.' :
        source.name + ' exiled your ' + target.name + '.');
    }
    if (kind === 'sagaBounce') {
      const exile = links.find(l => l.kind === 'sagaExile' && l.source.instanceId === target.instanceId && l.stateId < link.stateId);
      if (exile && link.returnsExiled && !links.some(l => l.kind === 'sagaReturn' && l.exileId === exile.exileId)) {
        add(turn, source.name + ' returned ' + target.name + ' to hand before it could return your ' + exile.target.name + '.');
      }
    }
    if (kind === 'sagaReturn') add(turn, source.name + ' returned your ' + target.name + ' from exile.');
    if (kind === 'lifeLoss') add(turn, source.name + ' caused you to lose ' + link.amount + ' life.');
    if (kind === 'extort') {
      const change = link.life != null ? ' You went from ' + (link.life + 1) + ' to ' + link.life +
        ' life and your opponent from ' + (link.opponentLife - 1) + ' to ' + link.opponentLife + '.' :
        ' You lost 1 life and your opponent gained 1.';
      add(turn, 'Your opponent paid for ' + source.name + '’s extort trigger when they cast ' + target.name + '.' + change);
    }
  }
}

module.exports = { tappedFinish, largestHit, combatBlocks, lateRecovery, opponentPlays };
