'use strict';

const { counterSupport } = require('./review-tactics.cjs');
const { exchanges } = require('./review-board.cjs');

const { tappedFinish, largestHit, combatBlocks, lateRecovery, opponentPlays } = require('./review-sequences.cjs');

const total = hits => hits.reduce((sum, hit) => sum + hit.amount, 0);
const dealtBy = (event, seat) => Number(event.sourceCard?.controllerSeatId || event.sourceCard?.ownerSeatId) === seat;
const hitsPlayer = (event, seat) => event.amount > 0 && event.affectedIds?.includes(seat);
const join = names => names.length <= 2 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);

function verifiedUntap(links, hit, seat) {
  if (!hit || !dealtBy(hit, seat) || hit.stateId == null) return null;
  const link = links.find(l => l.kind === 'untapHit' && l.turn === hit.turn && l.stateId === hit.stateId
    && l.target.instanceId === hit.sourceCard?.instanceId && l.amount === hit.amount && l.untapState < hit.stateId);
  return link && links.some(l => l.kind === 'cast' && l.turn === hit.turn
    && l.source.instanceId === link.source.instanceId && l.stateId < link.untapState) ? link : null;
}

// A tap ability may finish the game during combat. Require the same
// permanent, the actual triggering spell and the final player damage.
function untapFinish(review, seat, end) {
  const links = review.links || [];
  const hits = (review.damageEvents || []).filter(e => hitsPlayer(e, 3 - seat));
  const hit = hits.at(-1);
  if (!hit || hit.turn !== end.gameTurn) return null;
  const link = verifiedUntap(links, hit, seat);
  if (!link || !(link.lifeBefore > 0) || link.lifeBefore - hit.amount !== end.opponent.life) return null;
  const { source, target, turn } = link;
  const spell = links.filter(l => l.turn === turn && l.source.instanceId === source.instanceId);
  const resolved = spell.filter(l => l.stateId > link.untapState && l.stateId < hit.stateId);
  const returned = resolved.find(l => l.kind === 'return');
  const draw = resolved.filter(l => l.kind === 'draw').length === 1;
  const prior = verifiedUntap(links, hits.at(-2), seat);
  const consecutive = prior?.turn === turn && prior.target.instanceId === target.instanceId
    && prior.stateId < link.untapState && prior.lifeBefore - prior.amount === link.lifeBefore;
  const lines = consecutive
    ? [prior.source.name + ' untapped ' + target.name + ', which put your opponent at ' + link.lifeBefore + ' life.',
      'Casting ' + source.name + ' untapped it again.']
    : ['Casting ' + source.name + ' untapped ' + target.name + '.'];
  if (returned) lines.push('You returned your ' + returned.target.name + ' to hand' + (draw ? ' and drew a card' : '') + '.');
  lines.push(target.name + ' dealt the final ' + (hit.amount === 1 ? 'point.' : hit.amount + ' damage.'));
  const amount = total(hits.filter(e => dealtBy(e, seat) && e.sourceCard.instanceId === target.instanceId));
  return {
    detected: true, label: 'LETHAL ACTIVATION', turn, damage: hit.amount, life: end.you.life,
    title: target.name + ' dealt lethal after ' + source.name + '.',
    confidence: 'TURN ' + turn + ' · UNTAP AND DAMAGE RECORDED',
    summary: lines.join(' '), action: amount > hit.amount
      ? 'It dealt ' + amount + ' damage to your opponent this game.' : 'You finished at ' + end.you.life + ' life.',
    spellId: source.instanceId
  };
}

// Require consecutive snapshots and a reconciled life change. A concession,
// a missing combat step or a life adjustment cannot establish this finish.
function winningFinish(review) {
  const unavailable = { detected: false, reason: 'No verified final attack.' };
  if (review.won !== true || review.status !== 'complete' || /concede|timeout/i.test(review.result?.reason || '')) return unavailable;
  const seat = Number(review.result?.winnerSeatId);
  const [before, end] = (review.gameTrajectory || []).slice(-2);
  if (![1, 2].includes(seat) || !end || end.gameTurn !== review.turns) return unavailable;
  if (end.you?.life > 0 && Number.isFinite(end.opponent?.life) && end.opponent.life <= 0) {
    const finish = untapFinish(review, seat, end);
    if (finish) return finish;
  }
  if (!before || before.gameTurn + 1 !== end.gameTurn || end.activeSeatId !== seat) return unavailable;
  const life = end.you?.life;
  const start = before.opponent?.life;
  if (!(life > 0 && start > 0 && Number.isFinite(end.opponent?.life) && end.opponent.life <= 0)) return unavailable;
  const hits = (review.damageEvents || []).filter(e => e.turn === end.gameTurn && dealtBy(e, seat)
    && hitsPlayer(e, 3 - seat) && /^(First-strike damage|Combat damage|Damage)$/.test(e.step));
  const damage = total(hits);
  if (!hits.length) return unavailable;
  if (start - damage !== end.opponent.life) {
    // Combat followed by a spell. Confirm the last point from the actual
    // stack ID and reconcile every point against adjacent life snapshots.
    const all = (review.damageEvents || []).filter(e => e.turn === end.gameTurn && hitsPlayer(e, 3 - seat));
    const last = all.at(-1);
    const cast = (review.links || []).find(l => l.kind === 'cast' && l.turn === end.gameTurn &&
      l.source.instanceId === last?.sourceCard?.instanceId && l.stateId > hits.at(-1).stateId && l.stateId < last.stateId);
    if (!cast || last.combatDamage !== false || !dealtBy(last, seat) || all.length !== hits.length + 1 ||
        !hits.every(h => h.combatDamage && h.stateId < last.stateId) || damage >= start ||
        start - damage - last.amount !== end.opponent.life) return unavailable;
    const boost = review.links.find(l => l.kind === 'boostHit' && l.turn === end.gameTurn &&
      hits.some(h => h.sourceCard.instanceId === l.target.instanceId && h.stateId === l.stateId && h.amount === l.amount));
    const setup = boost ? `${boost.source.name} gave ${boost.target.name} +${boost.bonus} power. ` : '';
    const combat = hits.length === 1 ? hits[0].sourceCard.name + ' dealt ' + damage + ' combat damage' : 'Combat dealt ' + damage;
    const spell = cast.face || cast.source.name;
    return { detected: true, label: 'COMBAT AND SPELL', turn: end.gameTurn, damage: total(all), start, life,
      title: `${damage} combat damage and ${last.amount} from ${spell} against ${start} life`,
      confidence: 'COMBAT AND SPELL DAMAGE RECORDED',
      summary: setup + combat + ', leaving your opponent at ' + (start - damage) + ' life.',
      action: spell + ' dealt the final ' + (last.amount === 1 ? 'point.' : last.amount + ' damage.'),
      boostId: boost?.source.instanceId };
  }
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

function stunInvestments(links) {
  const groups = new Map();
  for (const link of links.filter(l => l.kind === 'paidStun')) {
    const key = link.turn + '/' + link.source.instanceId;
    if (!groups.has(key)) groups.set(key, new Map());
    groups.get(key).set(link.activationId, link);
  }
  return [...groups.values()].map(group => {
    const payments = [...group.values()];
    const { source, turn } = payments[0];
    return { source, turn, count: payments.length, mana: payments.reduce((sum, p) => sum + p.mana, 0) };
  });
}

// Require both physical lineage and the uninterrupted hand instance.
// A second copy or a later trip through the library breaks the sequence.
function drawnAnswer(links, answer) {
  const cast = links.find(l => l.kind === 'cast' && l.turn === answer.turn && l.source.instanceId === answer.source.instanceId &&
    l.stateId <= answer.stateId && l.handId && !l.face);
  return cast && links.find(l => l.kind === 'draw' && l.target.instanceId === cast.handId &&
    l.target.stableId && 'i:' + l.target.stableId === cast.source.stableId && l.stateId < cast.stateId);
}

function answerUntap(links, damage, seat, answer) {
  if (!seat) return null;
  return damage.find(e => e.turn === answer.turn && hitsPlayer(e, 3 - seat) && dealtBy(e, seat) &&
    verifiedUntap(links, e, seat)?.source.instanceId === answer.source.instanceId);
}

function toughnessLoss(link) {
  const signed = value => value > 0 ? '+' + value : String(value);
  return Number.isFinite(link.power) ? signed(link.power) + '/' + signed(link.toughness) : link.toughness + ' toughness';
}

function supportingPlays(links, damage, seat, add) {
  for (const { source, turn, mana, count } of stunInvestments(links)) {
    const hits = damage.filter(e => e.turn > turn && e.sourceCard?.instanceId === source.instanceId &&
      dealtBy(e, seat) && hitsPlayer(e, 3 - seat) && ['First-strike damage', 'Combat damage'].includes(e.step));
    const turns = [...new Set(hits.map(e => e.turn))];
    add(turn, 'You spent ' + mana + ' mana on ' + count + ' activation' + (count === 1 ? '' : 's') +
      ' to remove ' + count + ' stun counter' + (count === 1 ? '' : 's') + ' from ' + source.name + '.' +
      (hits.length ? ' It dealt ' + total(hits) + ' combat damage to your opponent on turn' +
        (turns.length > 1 ? 's ' : ' ') + join(turns) + '.' : ''));
  }
  const boosts = new Map();
  const laterCombat = (link, after) => damage.filter(e => e.turn === link.turn && e.stateId > after
    && e.sourceCard?.instanceId === link.target.instanceId && dealtBy(e, seat) && hitsPlayer(e, 3 - seat)
    && /^(First-strike damage|Combat damage|Damage)$/.test(e.step));
  for (const link of links) {
    const { kind, turn, source, target } = link;
    if (kind === 'recoveredPlay' && !links.some(l => l.kind === 'landBoost' && l.landId === target.instanceId)) {
      add(turn, source.name + ' returned ' + target.name + ' from your graveyard. You played it that turn.');
    }
    if (kind === 'bounce') {
      const lines = [];
      const cost = links.find(l => l.kind === 'bargain' && l.turn === turn && l.source.instanceId === source.instanceId);
      const draw = drawnAnswer(links, link);
      if (draw) lines.push(draw.source.name + ' drew ' + source.name + (draw.turn === turn ? '.' : ' on turn ' + draw.turn + '.'));
      if (cost) lines.push('You sacrificed ' + cost.target.name + (cost.role ? ' Role' : '') + ' to bargain.');
      lines.push(source.name + ' returned ' + target.name + ' to your opponent’s hand.');
      for (const detached of links.filter(l => l.kind === 'bounceAura' && l.stateId === link.stateId &&
          l.source.instanceId === source.instanceId && l.target.instanceId === target.instanceId)) {
        const loss = links.find(l => l.kind === 'bounceLoss' && l.aura.instanceId === detached.aura.instanceId &&
          l.source.instanceId === source.instanceId && l.stateId >= link.stateId);
        lines.push('The ' + detached.aura.name + (detached.role ? ' Role' : '') + ' went to the graveyard' +
          (loss ? ', and its trigger cost you ' + loss.amount + ' life' : '') + '.');
      }
      const found = links.find(l => l.kind === 'draw' && l.source.instanceId === source.instanceId && l.stateId === link.stateId);
      const played = found && links.find(l => l.kind === 'cast' && l.handId === found.target.instanceId &&
        l.source.stableId === 'i:' + found.target.stableId && l.stateId > found.stateId && !l.face);
      if (played && !links.some(l => l.kind === 'answer' && l.source.instanceId === played.source.instanceId)) {
        lines.push('You drew ' + found.target.name + ' and cast it on turn ' + played.turn + '.');
      }
      add(turn, lines.join(' '));
    }
    if (kind === 'assistedDamage') {
      const hits = laterCombat(link, link.stateId);
      const counter = counterSupport(links, link);
      const prefix = counter ? counter.source.name + ' put a +1/+1 counter on ' + target.name + '. ' : '';
      const moment = add(turn, prefix + 'As ' + source.name + ' resolved, ' + target.name + ' dealt ' + link.amount + ' damage to '
        + link.victim.name + ', which died.' + (hits.length ? ' ' + target.name + ' then dealt ' + total(hits)
          + ' combat damage to your opponent.' : ''));
      if (counter) moment.supportCounter = true;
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
function defensivePlays(links, damage, add) {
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
      if (!links.some(l => l.kind === 'trade' && l.turn === turn && l.source.instanceId === source.instanceId &&
          l.target.instanceId === target.instanceId)) add(turn, blocker + ' blocked ' + target.name + stats + '.');
    }
    if (kind === 'trade') {
      const strike = links.find(l => l.kind === 'doubleStrike' && l.turn === turn &&
        l.target.instanceId === source.instanceId && l.stateId < link.stateId);
      const hits = strike && damage.filter(e => e.turn === turn && e.sourceCard?.instanceId === source.instanceId &&
        e.affectedIds?.includes(target.instanceId) && e.stateId > strike.stateId && e.amount > 0);
      const first = hits?.find(e => e.step === 'First-strike damage' && e.stateId < link.stateId);
      const second = hits?.find(e => e.step === 'Combat damage' && e.stateId === link.stateId);
      if (first && second) {
        const blocked = links.some(l => l.kind === 'block' && l.turn === turn && l.source.instanceId === source.instanceId &&
          l.target.instanceId === target.instanceId);
        add(turn, strike.source.name + ' gave ' + source.name + ' double strike' + (blocked ? ' on the block' : '') +
          '. It dealt ' + first.amount +
          ' to ' + target.name + ' in first strike and ' + second.amount + ' in regular combat. Both creatures died.');
      } else add(turn, source.name + ' and ' + target.name + ' dealt damage to each other and both died.');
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
    if (move === 'ZeroToughness') {
      const effect = group[0];
      add(turn, spell + ' gave ' + target.name + ' ' + toughnessLoss(effect) + '. Its toughness fell from ' +
        effect.before + ' to ' + (effect.before + effect.toughness) + ' and it died.');
    } else if (move === 'DamageExile') {
      add(turn, spell + ' dealt ' + total(group) + ' damage to your ' + target.name + ', which went into exile.');
    } else if (move === 'Damage') {
      const dealers = group.map(l => l.dealer?.name).filter(Boolean);
      const agent = dealers.length ? 'As your opponent’s ' + source.name + ' resolved, ' + join(dealers) : spell;
      add(turn, agent + ' dealt ' + total(group) + ' damage to your ' + target.name + ', which died.');
    } else {
      add(turn, spell + (move === 'Destroy' ? ' destroyed ' : ' exiled ') + 'your ' + target.name + '.');
    }
  }
}

function shortfallPlay(link, review, seat, add) {
  const { source, target, turn, amount, toughness, marked, counts, sequence } = link;
  const lines = [source.name + ' dealt ' + amount + ' to ' + target.name +
    (marked === amount ? ', ' + (toughness - marked) + ' short of its ' + toughness + ' toughness.' :
      ' (' + marked + ' total damage against ' + toughness + ' toughness).') + ' It survived the turn.'];
  if (counts?.length) lines.push('The spell counted ' + join(counts) + ' in your graveyard on top of its 2 base damage.');
  const hits = (review.damageEvents || []).filter(e => e.turn > turn && e.sourceCard?.instanceId === target.instanceId
    && hitsPlayer(e, seat) && dealtBy(e, 3 - seat));
  if (hits.length) {
    const first = hits[0];
    const food = review.links.find(l => l.kind === 'createdFood' && l.source.instanceId === target.instanceId &&
      l.turn === first.turn && l.stateId > first.stateId);
    const gain = food && review.links.find(l => l.kind === 'foodGain' && l.source.instanceId === food.target.instanceId &&
      l.stateId > food.stateId);
    lines.push('On turn ' + first.turn + ', ' + target.name + ' dealt ' + total(hits.filter(e => e.turn === first.turn)) +
      ' to you' + (food ? ' and created a Food' : '') + '.');
    if (gain) lines.push('Your opponent sacrificed it for ' + gain.amount + ' life on turn ' + gain.turn + '.');
  }
  const moment = add(turn, lines.join(' '));
  if (!sequence) return;
  const { land, x, mana, rats } = sequence;
  moment.alternative = (land ? 'Playing ' + land + ' first would leave ' : 'You had ') + mana +
    ' mana for Song of Totentanz (X = ' + x + ') followed by ' + source.name +
    '. If both resolved unchanged, Song in the graveyard would bring the damage to ' + (amount + 1) +
    '.' + (rats ? ' You could attack with ' + rats + (rats === 1 ? ' Rat.' : ' Rats.') : '');
}

// Keep each battlefield incarnation separate. A second copy, or the same
// card recast after a zone change, does not inherit earlier targeting.
function targetedPlays(links, damage, seat, add) {
  const groups = new Map();
  for (const link of links.filter(l => ['stun', 'toLibrary'].includes(l.kind))) {
    const id = link.target.instanceId;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(link);
  }
  for (const [id, group] of groups) {
    const target = group[0].target.name;
    const stuns = group.filter(l => l.kind === 'stun');
    const moved = group.find(l => l.kind === 'toLibrary');
    const lines = [];
    if (stuns.length) {
      const names = new Set(stuns.map(l => l.source.name));
      const count = total(stuns);
      const spells = names.size === 1 && stuns.length > 1
        ? stuns.length + ' casts of ' + stuns[0].source.name : join(stuns.map(l => l.source.name));
      lines.push('On turn' + (stuns.length > 1 ? 's ' : ' ') + join(stuns.map(l => l.turn)) + ', ' +
        spells + ' put ' + count + ' stun counter' + (count === 1 ? '' : 's') + ' on ' + target + '.');
    }
    if (moved) {
      const hits = damage.filter(e => e.sourceCard?.instanceId === id && e.stateId < moved.stateId &&
        dealtBy(e, seat) && hitsPlayer(e, 3 - seat));
      lines.push((hits.length ? target + ' dealt ' + total(hits) + ' to your opponent before ' : '') +
        moved.source.name + ' put ' + (hits.length ? 'it' : target) + ' into your library.');
    }
    add(group.at(-1).turn, lines.join(' '));
  }
}

function interactionPlays(review, seat, defense, add) {
  const links = review.links || [];
  const casts = links.filter(l => l.kind === 'cast');
  targetedPlays(links, review.damageEvents || [], seat, add);
  if (defense) {
    const d = defense;
    const lines = ['You had ' + d.blockers + ' legal blocker' + (d.blockers === 1 ? '' : 's') +
      '. You took ' + d.taken + ' unblocked damage (' + d.life + ' → ' + d.remaining +
      ' life) and kept ' + join(d.retained) + ' on the battlefield.'];
    const count = d.answered === d.attackers && d.answered > 1 ? 'all ' + d.answered : d.answered;
    lines.push('Cards already in hand answered ' + count + (d.answered === 1 ? ' attacker' : ' attackers') + ' by turn ' +
      d.answeredBy + '.');
    if (d.instantMana.length) {
      const resources = [];
      if (d.untappedLands) resources.push(d.untappedLands + ' untapped land' + (d.untappedLands === 1 ? '' : 's'));
      if (d.treasures) resources.push(d.treasures + ' Treasure' + (d.treasures === 1 ? '' : 's'));
      lines.push('At blocks, ' + join(resources) + ' covered the printed cost of ' +
        (d.competing ? 'either ' + d.instantMana.join(' or ') : d.instantMana.length === 1 ? d.instantMana[0] : join(d.instantMana) + ' individually') + '.');
    }
    add(d.turn, lines.join(' '));
  }
  for (const link of links) {
    const { source, target, turn, kind } = link;
    if (kind === 'shortfall') shortfallPlay(link, review, seat, add);
    if (kind === 'counter') add(turn, source.name + ' countered ' + target.name + '.');
    if (kind === 'attackCounter') {
      const boost = links.find(l => l.kind === 'castBoost' && l.source.instanceId === source.instanceId &&
        l.target.instanceId === target.instanceId && l.stateId < link.stateId && l.turn === turn && l.after === link.before);
      const hits = links.filter(l => l.kind === 'counterHit' && l.token.instanceId === link.token.instanceId &&
        l.counterTurn === turn && l.target.instanceId === target.instanceId && l.stateId > link.stateId)
        .map(l => review.damageEvents?.find(e => e.sourceCard?.instanceId === target.instanceId &&
          e.stateId === l.stateId && hitsPlayer(e, 3 - seat) && dealtBy(e, seat))).filter(Boolean);
      const start = boost ? 'Casting ' + source.name + ' raised ' + target.name + ' from ' + boost.before +
        ' to ' + boost.after + ' power. The ' : source.name + '’s ';
      const turns = [...new Set(hits.map(h => h.turn))];
      const finish = hits.length ? ' With the counter, ' + target.name + ' dealt ' + total(hits) +
        ' to your opponent on turn' + (turns.length > 1 ? 's ' : ' ') + join(turns) + '.' : '';
      add(turn, start + link.token.name + ' Role added a +1/+1 counter when ' +
        (boost ? 'it' : target.name) + ' attacked, bringing it to ' + link.after + ' power.' + finish);
    }
    if (kind === 'auraReturn') {
      const returned = links.find(l => l.kind === 'return' && l.source.instanceId === source.instanceId &&
        l.target.instanceId === link.handId && l.stateId === link.stateId);
      const recast = returned && casts.find(c => c.source.stableId === 'i:' + returned.target.stableId && c.stateId > link.stateId);
      const draw = links.find(l => l.kind === 'draw' && l.source.instanceId === source.instanceId && l.stateId === link.stateId);
      add(turn, source.name + ' returned ' + target.name + ' to your hand' + (draw ? ' and drew ' + draw.target.name : '') +
        '. ' + link.aura.name + ' went to the graveyard.' + (recast ? ' You recast ' + target.name.split(',')[0] + ' on turn ' + recast.turn + '.' : ''));
    }
    if (kind === 'answer') {
      const pending = link.pending;
      const response = pending ? (pending.onlyTarget
        ? ', leaving ' + pending.name + ' without its target'
        : ' while ' + pending.name + ' was also targeting it') : '';
      const draw = drawnAnswer(links, link);
      const played = draw ? draw.source.name + ' drew ' + draw.target.name + ' on turn ' + draw.turn + '. That copy' : source.name;
      const mirror = links.some(l => l.kind === 'cast' && l.source.name === target.name);
      const lines = [played + ' removed ' + (mirror ? 'your opponent’s ' : '') + target.name +
        (link.move === 'ZeroToughness' ? ' with ' + toughnessLoss(link) : '') + response + '.'];
      if (draw && link.move === 'Damage' && link.amount >= 5) lines[0] = lines[0].slice(0, -1) + ' with ' + link.amount + ' damage.';
      const hit = answerUntap(links, review.damageEvents || [], seat, link);
      if (hit) {
        const earlier = review.damageEvents.filter(e => e.turn === turn && e.stateId < hit.stateId &&
          e.sourceCard?.instanceId === hit.sourceCard.instanceId && hitsPlayer(e, 3 - seat) && dealtBy(e, seat));
        const amount = hit.amount === 1 ? '1 damage' : hit.amount + ' damage';
        lines.push('Casting it untapped ' + hit.sourceCard.name + ', which dealt ' +
          (earlier.length === 1 && hit.amount === 1 && earlier[0].amount === 1 ? 'its second point of damage that turn' :
            amount + ' to your opponent') + '.');
      }
      add(turn, lines.join(' '));
    }
    if (kind === 'tokenBounce') {
      const cost = links.find(l => l.turn === turn && l.kind === 'bargain' && l.source.instanceId === source.instanceId);
      const drew = links.some(l => l.turn === turn && l.kind === 'draw' && l.source.instanceId === source.instanceId);
      const bargain = cost ? 'You sacrificed your ' + cost.target.name + ' to bargain. ' : '';
      add(turn, bargain + source.name + ' removed a ' + target.name + ' token' + (drew ? ' and drew a card' : '') + '.');
    }
    if (kind === 'redraw') {
      const recast = casts.find(c => c.source.stableId === 'i:' + link.stableId && c.stateId > link.stateId);
      add(turn, source.name + ' returned ' + target.name + ' from your graveyard to your library on turn ' +
        link.putTurn + '. You drew that copy' + (recast ? ' and cast it ' +
          (recast.turn === turn ? 'that turn' : 'on turn ' + recast.turn) : '') + '.');
    }
    if (kind === 'castBoost' && casts.some(c => c.turn === turn && c.source.instanceId === source.instanceId)) {
      if (links.some(l => l.kind === 'attackCounter' && l.turn === turn && l.source.instanceId === source.instanceId &&
          l.target.instanceId === target.instanceId && l.stateId > link.stateId && l.before === link.after)) continue;
      const hit = (review.damageEvents || []).find(e => e.turn === turn && e.stateId > link.stateId
        && e.sourceCard?.instanceId === target.instanceId && hitsPlayer(e, 3 - seat) && dealtBy(e, seat)
        && ['First-strike damage', 'Combat damage'].includes(e.step));
      const attacked = review.finalCombat?.turn === turn && review.finalCombat.attacking
        && review.finalCombat.attackers.some(c => c.instanceId === target.instanceId);
      if (hit || attacked) {
        const draws = links.filter(l => l.kind === 'draw' && l.source.instanceId === source.instanceId).length;
        add(turn, 'Casting ' + source.name + ' raised ' + target.name + '’s power from ' +
          link.before + ' to ' + link.after + '.' + (hit ? ' It dealt ' + hit.amount + ' to your opponent.' : '') +
          (draws > 1 ? ' The spell also drew ' + draws + ' cards.' : ''));
      }
    }
  }
}

// Report the final attack only when recorded combat hits reconcile both
// life snapshots. A concession at positive life isn't lethal damage.
function heldTokenFinish(review, seat, group, hits, add) {
  const { source, target, turn } = group[0];
  if (!review.won || review.result?.reason !== 'Concede' || review.turns !== turn + 1 || turn < 6) return false;
  const cast = review.links.find(l => l.kind === 'cast' && l.turn === turn && l.source.instanceId === source.instanceId);
  if (!cast?.fromOpeningHand || cast.face || !hits.every(h => h.turn === turn &&
      h.tokenCreator?.instanceId === source.instanceId && ['Combat damage', 'First-strike damage'].includes(h.step))) return false;
  const before = review.gameTrajectory?.find(t => t.gameTurn === turn - 1)?.opponent?.life;
  const after = review.gameTrajectory?.find(t => t.gameTurn === turn);
  const combat = review.damageEvents.filter(e => e.turn === turn && dealtBy(e, seat) && hitsPlayer(e, 3 - seat)
    && ['Combat damage', 'First-strike damage'].includes(e.step));
  if (after?.activeSeatId !== seat || !(after.opponent?.life > 0) || before - total(combat) !== after.opponent.life ||
      review.gameTrajectory.at(-1)?.opponent?.life !== after.opponent.life) return false;
  const others = combat.filter(h => !hits.includes(h));
  const otherNames = [...new Set(others.map(e => e.sourceCard.name))];
  const count = new Set(hits.map(h => h.sourceCard.instanceId)).size;
  const extra = others.length ? ' and ' + join(otherNames) + ' dealt ' + total(others) : '';
  const play = add(turn, 'You held ' + source.name + ' from your opening hand until turn ' + turn + '. Its ' + count +
    ' ' + target.name + (count === 1 ? ' token' : ' tokens') + ' dealt ' + total(hits) + extra +
    '. The attack took your opponent from ' + before + ' to ' + after.opponent.life +
    ' life. They conceded on turn ' + review.turns + '.');
  play.attackDamage = total(combat);
  return true;
}

// A concession is not a lethal hit. Reconcile the last attack with
// adjacent life totals and keep repeated connections copy-specific.
function pressurePlays(review, seat, add, moments) {
  const turns = review.gameTrajectory || [];
  const hits = (review.damageEvents || []).filter(h => dealtBy(h, seat) && hitsPlayer(h, 3 - seat) &&
    h.combatDamage === true && h.combatWindow != null && h.sourceCard?.instanceId);
  const streaks = new Map();
  for (const point of turns) {
    if (point.activeSeatId !== seat) continue;
    const groups = new Map();
    for (const h of hits.filter(h => h.turn === point.gameTurn)) {
      const id = h.sourceCard.instanceId;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(h);
    }
    for (const [id, group] of groups) {
      const previous = streaks.get(id);
      const streak = previous?.turn === point.gameTurn - 2 ? previous : { amounts: [], name: group[0].sourceCard.name };
      streak.amounts.push(total(group));
      streak.turn = point.gameTurn;
      streaks.set(id, streak);
      if (streak.amounts.length === 3) {
        add(streak.turn, streak.name + ' connected for ' + join(streak.amounts) + ' on three consecutive attacks.');
      }
    }
  }
  if (!review.won || review.result?.reason !== 'Concede' || review.finalCombat?.attackers?.length) return;
  const last = turns.at(-1);
  if (!last || last.gameTurn !== review.turns) return;
  const point = last.activeSeatId === seat ? last : turns.at(-2);
  if (!point || point.activeSeatId !== seat || last.gameTurn - point.gameTurn > 1) return;
  const before = turns.find(t => t.gameTurn === point.gameTurn - 1);
  const attack = hits.filter(h => h.turn === point.gameTurn);
  // A verified token finish already explains this attack. Suppress
  // anonymous token groups, including tokens left after an undone cast.
  if (moments.some(m => m.turn === point.gameTurn && m.attackDamage) ||
      attack.some(h => h.sourceCard.objectType === 'GameObjectType_Token' && !h.tokenCreator)) return;
  const amount = total(attack);
  const life = point.opponent?.life;
  if (!before || amount < 6 || new Set(attack.map(h => h.combatWindow)).size !== 1 ||
      !(life > 0) || before.opponent?.life - amount !== life || last.opponent?.life !== life) return;
  const sources = new Map();
  for (const h of attack) sources.set(h.sourceCard.name, (sources.get(h.sourceCard.name) || 0) + h.amount);
  const split = join([...sources].map(([name, value]) => name + ' (' + value + ')'));
  const moment = add(point.gameTurn, split + ' took your opponent from ' + before.opponent.life + ' to ' + life +
    ' life. They conceded ' + (point === last ? 'later that turn.' : 'on the next turn.'));
  moment.attackDamage = amount;
  moment.beforeConcession = true;
}

function utilityPlays(links, finish, add) {
  const borrowed = new Map();
  for (const link of links) {
    const { kind, source, target, turn } = link;
    if (kind === 'opponentCast') {
      if (!borrowed.has(turn)) borrowed.set(turn, []);
      borrowed.get(turn).push(link.face || source.name);
    }
    if (kind === 'landScry') {
      const draw = links.find(l => l.kind === 'scryDraw' && l.source.instanceId === source.instanceId &&
        l.libraryId === target.instanceId && l.stateId > link.stateId);
      const choice = link.top ? 'kept ' + target.name + ' on top' : 'put ' + target.name + ' on the bottom';
      add(turn, 'You scried with ' + source.name + ' and ' + choice + '.' +
        (draw ? ' You drew it on turn ' + draw.turn + '.' : ''));
    }
    if (kind === 'deathCounters') {
      const deaths = link.deaths.map(c => {
        const name = c.name === 'Rat' ? 'a Rat' : c.name;
        return c.sacrifice ? 'you sacrificed ' + name : name + ' died';
      });
      add(turn, 'After ' + join(deaths) + ', ' + source.name + ' entered as a ' + link.power + '/' + link.toughness +
        ' with ' + deaths.length + ' +1/+1 counter' + (deaths.length === 1 ? '.' : 's.'));
    }
    if (kind === 'sacrifice') {
      const draw = links.find(l => l.kind === 'draw' && l.turn === turn && l.source.instanceId === source.instanceId &&
        l.stateId > link.stateId && l.activationId === link.activationId);
      const token = links.find(l => l.kind === 'token' && l.target.instanceId === target.instanceId);
      if (draw) add(turn, 'You sacrificed ' + (token ? 'the ' + target.name + ' from ' + token.source.name : target.name) +
        ' to ' + source.name + ' and drew ' + draw.target.name + '.').sacrifice = true;
    }
    if (kind === 'treasureMana') {
      const cast = links.find(l => l.kind === 'cast' && l.source.instanceId === target.instanceId && l.turn === turn);
      const creator = links.find(l => l.kind === 'token' && l.target.instanceId === source.instanceId);
      if (!cast || !creator) continue;
      const drew = links.some(l => l.kind === 'draw' && l.source.instanceId === creator.source.instanceId &&
        l.target.instanceId === cast.handId && l.stateId === creator.stateId);
      add(turn, drew ? creator.source.name + ' drew ' + target.name + ' and its Treasure helped cast it.' :
        'A Treasure from ' + creator.source.name + ' helped cast ' + target.name + '.').treasure = true;
    }
    if (kind === 'deathtouch') {
      add(turn, source.name + ' gave your ' + target.name + ' deathtouch. It dealt ' + link.amount +
        ' damage to ' + link.victim.name + ', which died from deathtouch.');
    }
    if (kind === 'boostHit' && finish?.boostId !== source.instanceId) {
      add(turn, source.name + ' gave ' + target.name + ' +' + link.bonus + ' power. It dealt ' +
        link.amount + ' combat damage to your opponent.');
    }
  }
  for (const [turn, spells] of borrowed) {
    add(turn, 'Your opponent cast ' + join(spells) + ' from your cards.').borrowed = true;
  }
}

function reviewHighlights(review, seat, finish = winningFinish(review), defense = null) {
  if (!seat || review.status !== 'complete') return [];
  const allLinks = review.links || [];
  const combined = exchanges(allLinks, seat);
  const grouped = new Set(combined.flatMap(group => group.members));
  const links = allLinks.filter(l => !grouped.has(l));
  const damage = review.damageEvents || [];
  const moments = [];
  const graveCasts = new Map();
  const add = (turn, text, graveCastId) => {
    const moment = { turn, text };
    moments.push(moment);
    if (graveCastId) graveCasts.set(graveCastId, moment);
    return moment;
  };
  for (const play of combined) add(play.turn, play.text).exchange = true;
  utilityPlays(links, finish, add);
  opponentPlays(links, add);
  const casts = links.filter(l => l.kind === 'cast');
  for (const link of links) {
    const { turn, kind, source, target } = link;
    if (kind === 'doubleStrike') {
      const hits = damage.filter(e => e.turn === turn && e.sourceCard?.instanceId === target.instanceId && hitsPlayer(e, 3 - seat)
        && ['First-strike damage', 'Combat damage'].includes(e.step));
      if (hits.some(e => e.step === 'First-strike damage') && hits.some(e => e.step === 'Combat damage')) {
        add(turn, source.name + ' gave ' + target.name + ' double strike. It dealt ' + total(hits) + ' to your opponent across both damage steps.');
      }
    }
    if (kind === 'return' && !(finish?.spellId != null && finish.spellId === source.instanceId)
        && !links.some(l => l.kind === 'auraReturn' && l.handId === target.instanceId)
        && casts.some(c => c.turn === turn && c.source.stableId === 'i:' + target.stableId
          && (link.stateId == null || c.stateId > link.stateId))) {
      const prior = casts.some(c => c.turn < turn && c.source.stableId === 'i:' + target.stableId);
      add(turn, source.name + ' returned ' + target.name + ' to hand. You cast it ' + (prior ? 'again ' : '') + 'that turn.');
    }
    if (kind === 'blinkReturn') {
      const created = links.find(l => l.kind === 'token' && l.source.instanceId === target.instanceId &&
        l.turn === turn && l.stateId > link.stateId);
      add(turn, source.name + ' exiled ' + target.name + ' in response to ' + link.threat.name +
        '. ' + target.name + ' returned' + (created ? ' and created a ' + created.target.name + ' token.' : '.'));
    }
    if (kind === 'celebration') {
      const entries = [source, link.second].map(c => {
        const creator = links.find(l => l.kind === 'token' && l.target.instanceId === c.instanceId && l.turn === turn);
        return creator ? 'the ' + c.name + ' from ' + creator.source.name : c.name;
      });
      const pair = entries[0] === entries[1] && entries[0].startsWith('the Rat from ')
        ? entries[0].replace('the Rat', 'Both Rats') : join(entries);
      add(turn, pair + ' enabled Celebration. ' + target.name + ' became a ' + link.power + '/' + link.toughness + '.');
    }
    if (kind === 'cast' && link.face) {
      const later = casts.find(c => !c.face && c.source.stableId === source.stableId && c.turn >= turn);
      const blink = links.find(l => l.kind === 'blinkReturn' && l.source.instanceId === source.instanceId);
      if (blink) {
        if (later) add(later.turn, 'You cast ' + source.name + ' after its Adventure.');
        continue;
      }
      if (!later && links.some(l => l.kind === 'celebration' && l.turn === turn &&
          links.some(t => t.kind === 'token' && t.source.instanceId === source.instanceId &&
            [l.source.instanceId, l.second.instanceId].includes(t.target.instanceId)))) continue;
      add(turn, 'You cast ' + link.face + (later ? ', then cast ' + source.name + ' on turn ' + later.turn : ' from ' + source.name) + '.');
    }
  }
  for (const play of combatBlocks(review, seat)) add(play.turn, play.text);
  supportingPlays(links, damage, seat, add);
  interactionPlays(review, seat, defense, add);
  defensivePlays(links, damage, add);
  const creators = new Map();
  for (const link of links.filter(l => l.kind === 'token')) {
    const key = [link.source.instanceId, link.target.name, link.turn].join('/');
    if (!creators.has(key)) creators.set(key, []);
    creators.get(key).push(link);
  }
  for (const group of creators.values()) {
    const { turn, source, target } = group[0];
    const ids = new Set(group.map(g => g.target.instanceId));
    const boosted = links.filter(l => l.kind === 'roleHit' && l.source.instanceId === source.instanceId
      && ids.has(l.token.instanceId) && damage.some(e => e.stateId === l.stateId && e.turn === l.turn
        && e.step === l.step && e.sourceCard?.instanceId === l.target.instanceId && hitsPlayer(e, 3 - seat)));
    if (boosted.length) {
      const first = boosted[0];
      const both = boosted.some(l => l.turn === first.turn && l.step !== first.step
        && l.target.instanceId === first.target.instanceId && l.token.instanceId === first.token.instanceId);
      const draws = links.filter(l => l.kind === 'draw' && l.source.instanceId === source.instanceId && l.turn === turn).length;
      const untap = damage.filter(e => e.turn === first.turn && hitsPlayer(e, 3 - seat))
        .map(hit => verifiedUntap(links, hit, seat)).find(l => l?.source.instanceId === source.instanceId);
      add(first.turn, source.name + (draws === 2 && first.turn === turn ? ' drew two cards and' : '') +
        ' created the ' + target.name + ' Role on ' + first.target.name + '. Its +1/+1 contributed ' +
        (both ? '2 damage across both combat steps.' : '1 point of combat damage.') +
        (untap ? ' The spell also untapped ' + untap.target.name + ' for ' + untap.amount + ' damage.' : ''));
    }
    for (const loss of links.filter(l => l.kind === 'roleLoss' && l.source.instanceId === source.instanceId && ids.has(l.target.instanceId))) {
      add(loss.turn, 'When the ' + target.name + ' Role from ' + source.name + ' went to the graveyard, your opponent lost ' + loss.amount + ' life.');
    }
    const hits = damage.filter(e => ids.has(e.sourceCard?.instanceId) && dealtBy(e, seat) && hitsPlayer(e, 3 - seat));
    if (!hits.length) continue;
    if (heldTokenFinish(review, seat, group, hits, add)) continue;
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
  pressurePlays(review, seat, add, moments);
  const finishAttack = tappedFinish(review, seat);
  if (finishAttack) Object.assign(add(finishAttack.turn, finishAttack.text), {
    incomingDamage: finishAttack.damage, tappedCreatures: finishAttack.tapped, lifeBefore: finishAttack.life
  });
  const biggest = largestHit(review, seat);
  if (biggest && biggest.turn !== defense?.turn && biggest.turn !== finishAttack?.turn) add(biggest.turn, biggest.text).incomingDamage = biggest.amount;
  const recovery = lateRecovery(review, seat);
  if (recovery) add(recovery.turn, recovery.text).recovery = true;
  const ending = combatConcession(review);
  if (ending) add(review.turns, ending);
  else if (review.result?.reason === 'Concede' && review.won && !review.finalCombat && !moments.some(h => h.attackDamage)) {
    const end = review.gameTrajectory?.at(-1);
    if (end?.gameTurn === review.turns && end.you?.life > 0 && end.opponent?.life > 0) {
      const board = end.opponent.creatures === 0 && end.you.power > 0 ?
        ' You had ' + end.you.power + ' power and they had no creatures.' : '';
      add(review.turns, 'Your opponent conceded at ' + end.opponent.life + ' life.' + board).concession = true;
    }
  }
  return moments.sort((a, b) => a.turn - b.turn);
}

module.exports = { winningFinish, reviewHighlights, stunInvestments, drawnAnswer, answerUntap };
