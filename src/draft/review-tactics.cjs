'use strict';

const { powerRemoval } = require('./dragonstorm.cjs');

const known = c => c.name && !/^(Unknown card|Arena card \d+)$/.test(c.name);
const text = c => c.effectiveRulesText || c.rulesText || '';
const unsafeTarget = c => /\b(?:ward|hexproof|protection|indestructible|shroud)\b|can't be (?:the )?target/i.test(text(c));
const creature = c => /\bCreature\b/.test(c.typeLine) && known(c) && c.instanceId && c.toughness > 0;
const compact = c => ({ name: c.name, instanceId: c.instanceId, power: c.power });

// End-of-turn snapshots let us distinguish new bodies from a pump on
// an existing board. A second copy has its own battlefield instance.
function boardBodies(cards) {
  if (!cards.every(c => creature(c) && Number.isFinite(c.power))) return null;
  return cards.map(compact);
}

function opponentSwing(review, seat) {
  if (!seat) return null;
  const timeline = review.gameTrajectory || [];
  let best = null;
  for (let i = 1; i < timeline.length; i++) {
    const prev = timeline[i - 1], now = timeline[i], turn = now.gameTurn;
    if (prev.gameTurn !== turn - 1 || now.activeSeatId !== 3 - seat || prev.activeSeatId !== seat ||
        !prev.you?.bodies || !prev.opponent?.bodies || !now.opponent?.bodies || !now.you?.bodies) continue;
    const before = prev.opponent.power - prev.you.power;
    const after = now.opponent.power - now.you.power;
    if (before > 0 || after < 5 || after - before < 8 || after - before <= (best?.swing || 0)) continue;
    const fresh = now.opponent.bodies.filter(c => c.power > 0 && !prev.opponent.bodies.some(b => b.instanceId === c.instanceId));
    const added = fresh.reduce((n, c) => n + c.power, 0);
    if (fresh.length < 2 || added < 5) continue;
    const removal = review.links?.find(l => l.turn === turn && l.kind === 'removal'
      && prev.you.bodies.some(b => b.instanceId === l.target.instanceId && b.power > 0)
      && !now.you.bodies.some(b => b.instanceId === l.target.instanceId));
    if (!removal) continue;
    const names = [...new Set(fresh.map(c => c.name))].map(name => {
      const n = fresh.filter(c => c.name === name).length;
      return (n > 1 ? n + '× ' : '') + name;
    });
    best = {
      detected: true, kind: 'opponent-swing', turn, swing: after - before, label: 'BOARD SWING',
      title: 'Turn ' + turn + ' · ' + names.join(' and ') + ' added ' + added + ' power',
      summary: removal.source.name + ' removed your ' + removal.target.name + '. You went from '
        + (before === 0 ? 'even on creature power' : -before + ' power ahead') + ' to ' + after + ' behind.',
      confidence: 'OBSERVED BOARD CHANGE', action: 'This sequence alone gives no reason to change the deck.'
    };
  }
  return best;
}

// Only consider a spell and a damage source that were simultaneously
// available at main-phase priority. No speculative land drops or draws.
function biteWindow(state, canPay) {
  const { turn, localSeatId: seat, battlefield, hand } = state;
  if (!seat || !turn || turn.activeSeatId !== seat || turn.prioritySeatId !== seat || !/^(First|Second) main$/.test(turn.phase)
      || state.stack?.length !== 0 || !battlefield || !hand) return null;
  const sources = battlefield.filter(c => c.controllerSeatId === seat && !c.tapped);
  const spell = hand.find(c => c.ownerSeatId === seat && known(c) && powerRemoval(c.rulesText)
    && /\b(?:Instant|Sorcery)\b/.test(c.typeLine) && c.manaCost && !/[XYZ]/.test(c.manaCost)
    && (/^(?:Target creature you control deals damage|Put a \+1\/\+1 counter on target creature you control, then it deals damage)/i.test(c.rulesText)
      || c.name === 'Piercing Exhale')
    && state.availableActions?.some(a => a.type === 'Cast' && a.instanceId === c.instanceId)
    && canPay(c, sources));
  if (!spell) return null;
  const dealer = battlefield.find(c => creature(c) && c.controllerSeatId === seat && c.power > 0
    && /(?:^|\n)Deathtouch\b/i.test(text(c)) && !/loses? (?:all abilities|deathtouch)|shroud|protection/i.test(text(c)));
  if (!dealer) return null;
  const amount = dealer.power + Number(/^Put a \+1\/\+1 counter/i.test(spell.rulesText));
  const victim = battlefield.filter(c => creature(c) && c.controllerSeatId === 3 - seat && c.toughness > amount
    && c.power > 0 && !unsafeTarget(c) && !/prevent .*damage/i.test(text(c))).sort((a, b) => b.power - a.power)[0];
  return victim && { spell: spell.name, dealer: dealer.name, victim: victim.name, toughness: victim.toughness, amount };
}

// One literal two-mana payment for Caustic Exhale, even without a
// Dragon. Use Arena's legal blocker pairs, never inferred evasion.
function defenseWindow(window, canPay) {
  if (!window?.instants?.length) return null;
  const { attackers, blockers } = window;
  let spell, reduction = 0;
  for (const instant of window.instants) {
    const caustic = instant.name === 'Caustic Exhale' && instant.manaCost === '{B}';
    const amount = caustic ? 3 : Number(instant.rulesText?.match(/^Target creature gets -\d+\/-(\d+) until end of turn\.$/i)?.[1]);
    if (amount > reduction && instant.manaCost && !/[XYZ]/.test(instant.manaCost) && canPay(caustic ? { manaCost: '{1}{B}' } : instant, window.sources)) {
      spell = instant;
      reduction = amount;
    }
  }
  if (!spell) return null;
  if (attackers.length < 3 || attackers.length > 8 || blockers.length < 2 || blockers.length > 8
      || !attackers.every(c => creature(c) && c.power > 0)
      || attackers.some(c => /\b(?:menace|trample|double strike|first strike|toxic|infect)\b|when(?:ever)? .*blocks|can't be blocked except/i.test(text(c)))) return null;
  return {
    spell: spell.name,
    attackers: attackers.map(c => ({ ...compact(c), removable: c.toughness <= reduction && !unsafeTarget(c),
      pump: /gets? \+\d+\//i.test(text(c)) })),
    blockers
  };
}

function lastDefense(review, seat) {
  const turn = review.turns;
  const windows = review.defenses?.filter(d => d.turn === turn) || [];
  if (windows.length !== 1 || !windows[0].option || !(windows[0].life > 0) || review.result?.reason !== 'Game') return null;
  const defense = windows[0];
  const { attackers, blockers, spell } = defense.option;
  const hits = (review.damageEvents || []).filter(e => e.turn === turn && e.combatDamage && e.affectedIds?.includes(seat));
  if (hits.length !== attackers.length || !attackers.every(c => hits.some(h =>
    h.sourceCard?.instanceId === c.instanceId && h.amount === c.power))) return null;
  const total = hits.reduce((n, e) => n + e.amount, 0);
  if (total < defense.life || review.links?.some(l => l.turn === turn && l.kind === 'cast' && l.source.name === spell)) return null;
  let best;
  for (const victim of attackers.filter(c => c.removable).sort((a, b) => b.power - a.power)) {
    const others = attackers.filter(c => c !== victim);
    for (const a of blockers) for (const b of blockers) {
      if (a === b) continue;
      for (const x of others) for (const y of others) {
        if (x === y || !a.legal.includes(x.instanceId) || !b.legal.includes(y.instanceId)) continue;
        const damage = total - victim.power - x.power - y.power;
        if (damage >= defense.life) continue;
        // Cover pump abilities first, then minimize unblocked damage.
        const exposed = others.filter(c => c !== x && c !== y && c.pump).length;
        if (!best || exposed < best.exposed || (exposed === best.exposed && damage < best.damage)) {
          best = { exposed, damage, victim, x, y, a, b };
        }
      }
    }
  }
  if (!best) return null;
  const { victim, x, y, a, b, damage } = best;
  return { turn, text: 'At ' + defense.life + ' life you took ' + total + ' unblocked combat damage.',
    alternative: spell + ' on ' + victim.name + ', ' + a.name + ' blocking ' + x.name + ' and ' + b.name + ' blocking '
      + y.name + ' would leave ' + damage + ' damage and ' + (defense.life - damage) + ' life if the spell resolved and nothing else changed.' };
}

function tacticalOptions(review, seat) {
  if (review.status !== 'complete' || review.won !== false || !seat) return [];
  const options = [];
  for (const row of review.gameTrajectory || []) {
    const bite = row.bite;
    if (!bite || row.activeSeatId !== seat || review.links?.some(l => l.turn === row.gameTurn &&
      l.kind === 'cast' && l.source.name === bite.spell)) continue;
    options.push({ turn: row.gameTurn, text: 'You had mana for ' + bite.spell + ' with ' + bite.dealer + ' in play.',
      alternative: bite.spell + ' could have let ' + bite.dealer + ' deal ' + bite.amount + ' damage to ' + bite.victim
        + '. With deathtouch, that would kill it despite its ' + bite.toughness + ' toughness.' });
    break;
  }
  const defense = lastDefense(review, seat);
  if (defense) options.push(defense);
  return options;
}

function counterSupport(links, hit) {
  if (hit.kind !== 'assistedDamage' || !(hit.amount > 0) || hit.toughness !== hit.amount) return null;
  const counters = links.filter(l => l.kind === 'entryCounter' && l.target.instanceId === hit.target.instanceId
    && l.turn === hit.turn && l.stateId < hit.stateId && l.power === hit.amount);
  return counters.length === 1 ? counters[0] : null;
}

module.exports = { counterSupport, boardBodies, opponentSwing, biteWindow, defenseWindow, tacticalOptions };
