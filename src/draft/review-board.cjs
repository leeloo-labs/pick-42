'use strict';

const join = names => names.length <= 2 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);

function copies(cards) {
  const counts = new Map();
  for (const c of cards) counts.set(c.name, (counts.get(c.name) || 0) + 1);
  return join([...counts].map(([name, n]) => n > 1 ? n + ' copies of ' + name : name));
}

// Group across zone changes by the displayed card name. Attribute triggers
// only to the public permanent that actually hit the player that turn.
function opposingImpact(review, seat) {
  if (!seat || review.status !== 'complete') return [];
  const sources = new Map();
  const seen = new Set();
  for (const e of review.damageEvents || []) {
    const c = e.sourceCard;
    if (e.kind !== 'damage' || !(e.amount > 0) || !e.affectedIds?.includes(seat) ||
        c?.controllerSeatId !== 3 - seat || !c.name || /^(Unknown card|Arena card \d+)$/.test(c.name) ||
        c.objectType === 'GameObjectType_Ability') continue;
    const id = e.annotationKey || e.id;
    if (id && seen.has(id)) continue;
    seen.add(id);
    if (!sources.has(c.name)) sources.set(c.name, { name: c.name, total: 0, hits: [], ids: new Set() });
    const entry = sources.get(c.name);
    entry.total += e.amount;
    entry.hits.push(e);
    entry.ids.add(c.stableId || c.instanceId);
  }
  const leaders = [...sources.values()].filter(s => s.total >= 4 || s.hits.length >= 2)
    .sort((a, b) => b.total - a.total);
  return leaders.filter(s => s.total === leaders[0].total).map(({ name, total, hits, ids }) => {
    const effects = (review.links || []).filter(l => hits.some(e =>
      l.turn === e.turn && l.source?.instanceId === e.sourceCard.instanceId && l.stateId > e.stateId));
    const sum = kind => effects.filter(l => l.kind === kind).reduce((n, l) => n + l.amount, 0);
    const draws = sum('opponentDraw'), gain = sum('opponentGain');
    const attacks = new Set(hits.map(h => h.turn + '/' + h.combatWindow));
    const repeat = attacks.size > 1 && hits.every(h => h.combatDamage && h.combatWindow != null);
    const detail = [
      ids.size > 1 && ids.size + ' copies',
      hits.length > 1 ? hits.map(e => e.amount).join(' + ') + ' damage' + (repeat ? ' across ' + attacks.size + ' attacks' : '') : 'Turn ' + hits[0].turn,
      draws && draws + (draws === 1 ? ' card drawn' : ' cards drawn'),
      gain && gain + ' life gained'
    ].filter(Boolean).join(' · ');
    return { name, total, label: total + ' TO YOU', detail };
  });
}

// Never collapse identical names alone. Two trades need two distinct
// victims of the same battlefield object on the same turn.
function exchanges(links, seat) {
  const groups = new Map();
  for (const link of links) {
    if (!['trade', 'sweepDeath', 'assistedDamage'].includes(link.kind)) continue;
    const source = link.kind === 'assistedDamage' ? link.target : link.source;
    const target = link.kind === 'assistedDamage' ? link.victim : link.target;
    if (!source?.instanceId || !target?.instanceId) continue;
    const key = [link.turn, source.instanceId, link.kind === 'sweepDeath' ? link.stateId : 'creature'].join('/');
    if (!groups.has(key)) groups.set(key, { turn: link.turn, source, links: [], ids: new Set() });
    const group = groups.get(key);
    if (!group.ids.has(target.instanceId)) group.links.push(link);
    group.ids.add(target.instanceId);
  }
  const result = [];
  for (const { turn, source, links: members } of groups.values()) {
    const deaths = members.filter(l => l.kind === 'sweepDeath');
    const theirs = deaths.filter(l => l.controller === 3 - seat);
    const ours = deaths.filter(l => l.controller === seat);
    if (theirs.length && deaths.length >= 2) {
      const summary = theirs.length + ' opposing creature' + (theirs.length === 1 ? '' : 's') +
        (ours.length ? ' and ' + ours.length + ' of yours' : '');
      result.push({ turn, source, members, opposingDeaths: theirs.length, friendlyDeaths: ours.length, detail: summary + ' died on turn ' + turn,
        text: source.name + ' dealt damage across the board. ' + summary + ' died.' });
      continue;
    }
    const trades = members.filter(l => l.kind === 'trade');
    const assists = members.filter(l => l.kind === 'assistedDamage');
    if (!trades.length || members.length < 2 || assists.some(a => !(a.stateId < trades[0].stateId))) continue;
    const victims = copies(trades.map(l => l.target));
    const prior = assists.map(l => 'With ' + l.source.name + ', ' + source.name + ' dealt ' + l.amount +
      ' to ' + l.victim.name + ', which died.');
    const text = [...prior, (prior.length ? 'It then' : source.name) + ' traded with ' + victims + '.'].join(' ');
    result.push({ turn, source, members, text, detail: 'Turn ' + turn + ' · ' +
      (assists.length ? copies(assists.map(l => l.victim)) + ' via ' + join(assists.map(l => l.source.name)) + ', then ' : '') +
      'traded with ' + victims });
  }
  return result;
}

// Capture only a visible main-phase decision. Incomplete action lists,
// spells, utility lands and other activated abilities are outside this model.
function landOptions(state, rules = c => c.effectiveRulesText || c.rulesText || '') {
  const seat = state.localSeatId;
  if (!seat || !Array.isArray(state.battlefield) || state.turn?.phase !== 'First main' || state.turn.activeSeatId !== seat || state.stack?.length ||
      !state.availableActions?.length || !Array.isArray(state.hand) ||
      state.zones?.find(z => z.seatId === seat)?.hand !== state.hand.length) return null;
  const actions = state.availableActions.filter(a => a.type !== 'Activate Mana');
  const lands = [];
  for (const a of actions) {
    const c = state.hand.find(c => c.instanceId === a.instanceId);
    if (a.type !== 'Play' || !c || !/\bLand\b/.test(c.typeLine)) return null;
    if (/\bBasic Land\b/.test(c.typeLine)) lands.push({ name: c.name, life: 0 });
    else if (/^This land enters tapped\.\nWhen this land enters, you gain 1 life\.\n\{T\}: Add \{[WUBRG]\} or \{[WUBRG]\}\.$/.test(c.rulesText)) {
      lands.push({ name: c.name, life: 1 });
    } else return null;
  }
  if (lands.length !== state.hand.length || new Set(actions.map(a => a.instanceId)).size !== lands.length) return null;
  // Landfall, extra blocks, damage prevention and life effects can all
  // change this lower bound. Err on the side of leaving the finish open.
  const changesCombat = /landfall|(?:a|another) land enters|block (?:an additional|any number|up to)|prevent |can['’]t lose|damage .* instead|whenever .*gain life|whenever .*attacks?, .*gain .*life/i;
  if (state.battlefield.some(c => !c.typeLine || changesCombat.test(rules(c)) ||
      (c.controllerSeatId === seat && /lifelink|whenever .*blocks|whenever .*dies, .*gain .*life/i.test(rules(c))))) return null;
  return { turn: state.turn.number, lands };
}

function nextAttack(review, seat) {
  const end = review.endBoard;
  const last = review.gameTrajectory?.at(-1);
  if (!seat || review.status !== 'complete' || review.won !== false || review.result?.reason !== 'Concede' ||
      !(review.yourTurnsObserved > 4) || end?.phase !== 'First main' || end.stack !== 0 ||
      !Array.isArray(end.creatures) || !Array.isArray(end.options?.lands) || end.options.turn !== review.turns || last?.gameTurn !== review.turns ||
      last.activeSeatId !== seat || !(last.you?.life > 0 && last.opponent?.life > 0) ||
      last.you.hand !== end.options.lands.length) return null;
  const ours = end.creatures.filter(c => c.controllerSeatId === seat);
  const theirs = end.creatures.filter(c => c.controllerSeatId === 3 - seat);
  if (ours.length !== last.you.creatures || theirs.length !== last.opponent.creatures ||
      ours.length + theirs.length !== end.creatures.length || last.you.power >= last.opponent.life) return null;
  // Give every blocker the most generous ordinary assignment regardless
  // of evasion. Count only untapped threats and ignore trample and buffs.
  const blockers = ours.filter(c => !c.tapped).length;
  if (end.creatures.some(c => !Number.isFinite(c.power) || typeof c.tapped !== 'boolean')) return null;
  const power = theirs.filter(c => !c.tapped && !c.defender && Number.isFinite(c.power) && c.power > 0)
    .map(c => c.power).sort((a, b) => b - a);
  const damage = power.slice(blockers).reduce((n, p) => n + p, 0);
  const gain = end.options.lands.find(c => c.life === 1);
  const life = last.you.life + (gain ? 1 : 0);
  if (damage < life) return null;
  return {
    detected: true, kind: 'next-attack', label: 'LETHAL ON BOARD', confidence: 'VISIBLE BOARD · BEFORE COMBAT',
    title: 'Lethal on the next attack with the board unchanged',
    summary: 'You conceded at ' + last.you.life + ' life. ' +
      (gain ? gain.name + ' could have brought you to ' + life + '. ' : '') +
      'Against ' + power.length + ' attacker' + (power.length === 1 ? '' : 's') + ' (' + power.join(' + ') +
      ' power), ' + (blockers ? 'your ' + blockers + ' blocker' + (blockers === 1 ? '' : 's') +
        ' would leave at least ' + damage + ' damage unblocked.' : 'you had no blockers for ' + damage + ' damage.'),
    action: 'This assumes all listed creatures attack, each blocker can block one creature, and neither player makes another play.',
    evidence: { power, blockers, damage, life }
  };
}

module.exports = { opposingImpact, exchanges, landOptions, nextAttack };
