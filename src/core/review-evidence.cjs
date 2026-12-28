'use strict';

const has = (a, kind) => [a.type].flat().includes('AnnotationType_' + kind);
const named = card => card?.name && !/^(Unknown card|Arena card \d+)$/.test(card.name);
const creature = card => named(card) && /\bCreature\b/i.test(card.typeLine);
const compact = card => ({ instanceId: card.instanceId, name: card.name });

// These joins use zone-specific instance IDs. A blink, recast or another
// copy with the same name must never inherit a previous object's trigger.
class ReviewEvidence {
  constructor() {
    this.milled = new Map();
    this.returnedLands = new Map();
    this.lands = new Map();
    this.triggers = new Map();
    this.targets = new Map();
    this.attackers = new Set();
  }

  capture(update, state, { own, origin, zone, number, category, parent, card, battlefield, stack }) {
    const seat = state.localSeatId;
    const turn = state.turn.number;
    if (!seat || !turn) return;
    // The log parser merges object patches. Do not carry an old attack
    // into a later combat when a patch omits its former attack state.
    if (this.combatTurn !== turn || state.turn.phase !== 'Combat' || update.type === 'GameStateType_Full') {
      this.attackers.clear();
    }
    this.combatTurn = turn;
    for (const obj of update.gameObjects || []) {
      if (obj.attackState === 'AttackState_Attacking') this.attackers.add(Number(obj.instanceId));
      else if (obj.attackState) this.attackers.delete(Number(obj.instanceId));
    }
    const annotations = update.annotations || [];
    const priorIds = new Map();
    const deaths = new Set();
    for (const a of annotations) {
      if (has(a, 'ObjectIdChanged')) priorIds.set(number(a, 'new_id'), number(a, 'orig_id'));
    }
    // Arena retires TargetSpec in the same diff that resolves the spell.
    const retired = [];
    for (const id of update.diffDeletedPersistentAnnotationIds || []) {
      if (this.targets.has(id)) retired.push(this.targets.get(id));
      this.targets.delete(id);
    }
    if (update.type === 'GameStateType_Full') this.targets.clear();
    for (const a of update.persistentAnnotations || []) {
      if (has(a, 'TargetSpec') && a.id != null) {
        this.targets.set(a.id, { spell: Number(a.affectorId), ids: (a.affectedIds || []).map(Number) });
      }
      if (has(a, 'TriggeringObject') && a.affectedIds?.length === 1) {
        this.triggers.set(Number(a.affectorId), Number(a.affectedIds[0]));
      }
    }
    const targetsOf = id => [...this.targets.values()].filter(t => t.spell === id).flatMap(t => t.ids);
    const record = (kind, source, target, extra) => {
      if (named(source) && named(target)) state.reviewEvents.push({
        kind, turn, source: compact(source), target: compact(target), stateId: update.gameStateId, ...extra
      });
    };
    for (const a of annotations) {
      if (!has(a, 'ZoneTransfer')) continue;
      const from = zone(number(a, 'zone_src'));
      const to = zone(number(a, 'zone_dest'));
      const move = category(a);
      for (const id of (a.affectedIds || []).map(Number)) {
        const previous = priorIds.get(id);
        if (move === 'SBA_Damage' && from === 'ZoneType_Battlefield' && to === 'ZoneType_Graveyard' && previous) deaths.add(previous);
        const target = own(id);
        if (!target) continue;
        const source = origin(Number(a.affectorId));
        if (move === 'Return' && from === 'ZoneType_Graveyard' && to === 'ZoneType_Hand' && /\bLand\b/.test(card(id)?.typeLine)) {
          record('landReturn', source, target);
          if (source) this.returnedLands.set(id, { source, turn, returned: target.name });
        }
        if (move === 'Mill' && to === 'ZoneType_Graveyard' && source) {
          this.milled.set(id, { source, turn });
        }
        if (move === 'CastSpell' && from === 'ZoneType_Graveyard' && to === 'ZoneType_Stack') {
          const mill = this.milled.get(previous);
          if (mill) record('millCast', mill.source, target, { millTurn: mill.turn });
        }
        if (move === 'Put' && to === 'ZoneType_Battlefield' && source && /\bLand\b/.test(card(id)?.typeLine)) {
          this.lands.set(id, { source, turn });
        }
        if (move === 'PlayLand' && from === 'ZoneType_Hand' && to === 'ZoneType_Battlefield') {
          const returned = this.returnedLands.get(previous);
          if (returned?.turn === turn) this.lands.set(id, returned);
        }
      }
    }

    // A targeted creature can be the damage source while a different
    // spell is resolving. Require both targets and the same damage death.
    let resolving = null;
    for (const a of annotations) {
      const from = Number(a.affectorId);
      if (has(a, 'ResolutionStart')) resolving = from;
      if (has(a, 'ResolutionComplete')) resolving = null;
      if (has(a, 'DamageDealt') && resolving && resolving !== from && a.affectedIds?.length === 1) {
        const victimId = Number(a.affectedIds[0]);
        const targets = targetsOf(resolving);
        if (!targets.length) targets.push(...retired.filter(t => t.spell === resolving).flatMap(t => t.ids));
        const victim = state.battlefield.find(c => c.instanceId === victimId);
        const dealer = state.battlefield.find(c => c.instanceId === from);
        const amount = number(a, 'damage');
        if (amount > 0 && deaths.has(victimId) && targets.includes(from) && targets.includes(victimId)
            && creature(victim) && victim.controllerSeatId === 3 - seat && creature(dealer) && dealer.controllerSeatId === seat) {
          record('assistedDamage', own(resolving), dealer, { victim: compact(victim), amount });
        }
      }
      if (has(a, 'PowerToughnessModCreated') && a.affectedIds?.length === 1) {
        const id = Number(a.affectedIds[0]);
        const landId = this.triggers.get(from);
        const put = this.lands.get(landId);
        const power = number(a, 'power');
        const toughness = number(a, 'toughness');
        if (put?.turn === turn && parent(from) === id && power > 0 && toughness >= 0 && toughness != null) {
          record('landBoost', put.source, own(id), { landId, power, toughness, returned: put.returned });
        }
      }
    }
    if (state.complete && state.result?.reason === 'Concede') {
      const removed = new Set(update.diffDeletedInstanceIds || []);
      const visible = (cards, type) => cards.filter(c => !removed.has(c.instanceId) && zone(c.zoneId) === type);
      state.finalCombat = this.combatSnapshot(state.turn, seat, targetsOf,
        visible(battlefield(), 'ZoneType_Battlefield'), visible(stack(), 'ZoneType_Stack'));
    }
  }

  combatSnapshot(turn, seat, targetsOf, board, stack) {
    if (turn.phase !== 'Combat' || !['Declare blockers', 'Declare attackers'].includes(turn.step)) return null;
    const attackingSeat = turn.activeSeatId;
    if (![1, 2].includes(attackingSeat)) return null;
    const attackers = board.filter(c => c.controllerSeatId === attackingSeat && this.attackers.has(c.instanceId));
    if (!attackers.length || !attackers.every(creature)) return null;
    const blockers = board.filter(c => c.controllerSeatId === 3 - attackingSeat && c.blockState === 'BlockState_Blocking'
      && creature(c) && c.blockingIds?.some(id => attackers.some(a => a.instanceId === id)));
    const unblocked = attackers.filter(c => c.blockState === 'BlockState_Unblocked');
    const verified = turn.step === 'Declare blockers' && unblocked.length
      && attackers.every(c => ['BlockState_Blocked', 'BlockState_Unblocked'].includes(c.blockState))
      && unblocked.every(c => c.attackTargetId === 3 - attackingSeat && Number.isFinite(c.power));
    const spells = [];
    for (const spell of stack) {
      if (spell.objectType !== 'GameObjectType_Card' || !named(spell)) continue;
      const targets = targetsOf(spell.instanceId);
      const target = targets.length === 1 && [...blockers, ...attackers].find(c => c.instanceId === targets[0]);
      spells.push({ name: spell.name, target: target ? {
        name: target.name, yours: target.controllerSeatId === seat, role: blockers.includes(target) ? 'blocker' : 'attacker'
      } : null });
    }
    return {
      turn: turn.number, attacking: attackingSeat === seat, attackers: attackers.map(compact),
      blockers: blockers.map(compact), spells,
      unblocked: verified ? { count: unblocked.length, power: unblocked.reduce((sum, c) => sum + c.power, 0) } : null
    };
  }
}

module.exports = { ReviewEvidence };
