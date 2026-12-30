'use strict';

const { UtilityEvidence } = require('./review-utility.cjs');
const { OpponentEvidence } = require('./review-opponent.cjs');
const { ShortfallEvidence } = require('./review-shortfall.cjs');

const has = (a, kind) => [a.type].flat().includes('AnnotationType_' + kind);
const named = card => card?.name && !/^(Unknown card|Arena card \d+)$/.test(card.name);
const creature = card => named(card) && /\bCreature\b/i.test(card.typeLine);
const compact = card => ({ instanceId: card.instanceId, name: card.name });

// These joins use zone-specific instance IDs. A blink, recast or another
// copy with the same name must never inherit a previous object's trigger.
class ReviewEvidence {
  constructor() {
    this.pendingDamage = new Map();
    this.milled = new Map();
    this.selected = new Map();
    this.returnedLands = new Map();
    this.lands = new Map();
    this.triggers = new Map();
    this.targets = new Map();
    this.attackers = new Set();
    this.untaps = new Map();
    this.activations = new Map();
    this.roles = new Map();
    this.attackRoles = new Map();
    this.roleCounters = new Map();
    this.recovered = new Map();
    this.attachments = new Map();
    this.bouncedAuras = new Map();
    this.stunPayments = new Map();
    this.shortfalls = new ShortfallEvidence();
    this.opponent = new OpponentEvidence();
    this.utility = new UtilityEvidence();
  }

  // Arena supplies the legal attacker list for each potential blocker.
  // Untapped creatures alone don't establish that a block was available.
  offerBlocks(options, state, stateId) {
    this.defense = null;
    const seat = state.localSeatId;
    if (!seat || state.turn.activeSeatId !== 3 - seat || state.turn.step !== 'Declare blockers'
        || !Array.isArray(options)) return;
    const ours = state.battlefield.filter(c => c.controllerSeatId === seat && !c.tapped);
    const attackers = state.battlefield.filter(c => this.attackers.has(c.instanceId) && c.controllerSeatId === 3 - seat);
    if (!attackers.length || !attackers.every(c => creature(c) && c.attackTargetId === seat)) return;
    const blockers = ours.filter(c => creature(c) && options.some(o => o.blockerInstanceId === c.instanceId
      && o.maxAttackers > 0 && attackers.some(a => o.attackerInstanceIds?.includes(a.instanceId))));
    if (!blockers.length) return;
    const hand = state.hand.filter(c => named(c) && c.ownerSeatId === seat && c.stableId)
      .map(c => ({ stableId: c.stableId, name: c.name, manaCost: c.manaCost, typeLine: c.typeLine }));
    this.defense = {
      turn: state.turn.number, stateId, life: state.players.find(p => p.seatId === seat)?.life,
      attackers: attackers.map(compact), blockers: blockers.map(compact), hand,
      // Preserve actual pairings and untapped sources at the prompt.
      // By damage time, legal assignments can no longer be reconstructed.
      ...(state.stack?.length === 0 && {
        blockWindow: {
          instants: state.hand.filter(c => c.ownerSeatId === seat && named(c) && /\bInstant\b/.test(c.typeLine))
            .map(c => ({ name: c.name, manaCost: c.manaCost, rulesText: c.rulesText })),
          attackers: attackers.map(c => ({ ...compact(c), typeLine: c.typeLine, power: c.power, toughness: c.toughness,
            rulesText: c.effectiveRulesText || c.rulesText })),
          blockers: blockers.map(c => ({ ...compact(c), legal: options.find(o => o.blockerInstanceId === c.instanceId)?.attackerInstanceIds || [] })),
          sources: ours.filter(c => /\b(?:Artifact|Land)\b/.test(c.typeLine) && !creature(c))
            .map(c => ({ name: c.name, typeLine: c.typeLine, rulesText: c.effectiveRulesText || c.rulesText }))
        }
      }),
      lands: ours.filter(c => /\bLand\b/.test(c.typeLine)).map(c => ({ name: c.name, typeLine: c.typeLine, rulesText: c.rulesText })),
      treasures: ours.filter(c => /\bTreasure\b/.test(c.typeLine) && !creature(c)).map(compact)
    };
  }

  capture(update, state, { own, origin, zone, zoneOwner, number, category, parent, card, battlefield, stack, visibleToOwner }) {
    const seat = state.localSeatId;
    const turn = state.turn.number;
    if (!seat || !turn) return;
    // The log parser merges object patches. Do not carry an old attack
    // into a later combat when a patch omits its former attack state.
    if (this.combatTurn !== turn || state.turn.phase !== 'Combat' || update.type === 'GameStateType_Full') {
      this.attackers.clear();
      this.defense = null;
    }
    this.combatTurn = turn;
    for (const obj of update.gameObjects || []) {
      if (obj.attackState === 'AttackState_Attacking' ||
          (state.turn.step === 'Declare attackers' && obj.attackState === 'AttackState_Declared')) {
        this.attackers.add(Number(obj.instanceId));
      }
      else if (obj.attackState) this.attackers.delete(Number(obj.instanceId));
    }
    const annotations = update.annotations || [];
    if (this.defense && annotations.some(a => has(a, 'DamageDealt') && a.affectedIds?.includes(seat)
        && number(a, 'type') === 1 && number(a, 'damage') > 0)) {
      const window = this.defense;
      this.defense = null;
      if (window.turn === turn && window.attackers.every(a => state.battlefield.some(c =>
        c.instanceId === a.instanceId && c.blockState === 'BlockState_Unblocked' && c.attackTargetId === seat))
          && window.blockers.every(b => state.battlefield.some(c => c.instanceId === b.instanceId
            && c.controllerSeatId === seat && c.blockState !== 'BlockState_Blocking'))) {
        state.reviewEvents.push({ kind: 'unblocked', ...window });
      }
    }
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
    if (update.type === 'GameStateType_Full') {
      this.targets.clear();
      this.attachments.clear();
    }
    for (const a of update.persistentAnnotations || []) {
      if (has(a, 'Attachment') && a.id != null && a.affectedIds?.length === 1) {
        this.attachments.set(a.id, { aura: Number(a.affectorId), host: Number(a.affectedIds[0]) });
      }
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
    this.utility.capture(update, state, { priorIds, card, parent, zone, number, category, record, visibleToOwner });
    this.captureSpellSupport(update, state, { own, parent, card, number, zone, priorIds, record });
    this.captureStunPayments(update, state, { parent, card, number, record });
    this.shortfalls.capture(update, state, { battlefield, priorIds, parent, card, number, category, zone,
      triggers: this.triggers, record });
    // Only confirmed assignments count. A tentative block can be undone
    // and an attacker may still deal damage through a block.
    if (state.turn.step === 'Declare blockers' && state.turn.activeSeatId === 3 - seat) {
      for (const patch of update.gameObjects || []) {
        if (patch.blockState !== 'BlockState_Blocking') continue;
        const blocker = card(Number(patch.instanceId));
        if (!creature(blocker) || blocker.controllerSeatId !== seat || zone(blocker.zoneId) !== 'ZoneType_Battlefield') continue;
        for (const id of blocker.blockingIds || []) {
          const attacker = card(id);
          if (!this.attackers.has(id) || !creature(attacker) || attacker.controllerSeatId !== 3 - seat
              || attacker.attackState !== 'AttackState_Attacking' || attacker.blockState !== 'BlockState_Blocked'
              || zone(attacker.zoneId) !== 'ZoneType_Battlefield') continue;
          record('block', blocker, attacker, { power: attacker.power, toughness: attacker.toughness });
        }
      }
    }
    const opposingSpell = id => state.stack.find(c => c.instanceId === id &&
      c.controllerSeatId === 3 - seat && c.objectType === 'GameObjectType_Card');
    const resolvedTargets = id => {
      const current = targetsOf(id);
      return current.length ? current : retired.filter(t => t.spell === id).flatMap(t => t.ids);
    };
    const pendingTarget = victim => {
      const other = state.stack.find(c => opposingSpell(c.instanceId) && targetsOf(c.instanceId).includes(victim));
      if (!other) return null;
      return { ...compact(other), onlyTarget: new Set(targetsOf(other.instanceId)).size === 1 };
    };
    for (const a of annotations) {
      if (!has(a, 'ZoneTransfer')) continue;
      const from = zone(number(a, 'zone_src'));
      const to = zone(number(a, 'zone_dest'));
      const move = category(a);
      for (const id of (a.affectedIds || []).map(Number)) {
        const previous = priorIds.get(id);
        const caster = Number(a.affectorId);
        if (move === 'Put' && from === 'ZoneType_Battlefield' && to === 'ZoneType_Library' &&
            resolvedTargets(caster).includes(previous)) {
          const victim = state.battlefield.find(c => c.instanceId === previous && c.controllerSeatId === seat &&
            c.ownerSeatId === seat && c.objectType === 'GameObjectType_Card');
          if (creature(victim)) record('toLibrary', opposingSpell(caster), victim);
        }
        if (move === 'Countered' && from === 'ZoneType_Stack' && to && to !== from &&
            resolvedTargets(caster).includes(previous) &&
            annotations.some(x => has(x, 'ResolutionStart') && x.affectorId === caster)) {
          record('counter', own(caster), opposingSpell(previous));
        }
        // Only the local hand and public lands supply mana evidence. A
        // transfer into hand isn't necessarily a draw (e.g. recursion).
        if (to === 'ZoneType_Hand' && own(id)) {
          state.reviewEvents.push({ kind: 'handEntry', turn, id, from, move });
        }
        if (to === 'ZoneType_Battlefield' && /\bLand\b/.test(card(id)?.typeLine)) {
          state.reviewEvents.push({ kind: 'landEntry', turn, id, from, move });
        }
        if (move === 'Return' && from === 'ZoneType_Battlefield' && to === 'ZoneType_Hand' && previous) {
          // Identify the public permanent before it leaves, never the new
          // object in the opponent's hand.
          const victim = state.battlefield.find(c => c.instanceId === previous);
          const spell = Number(a.affectorId);
          const returningOwn = victim?.controllerSeatId === seat && victim.ownerSeatId === seat &&
            own(id)?.stableId === victim.stableId;
          const returningEnemy = victim?.controllerSeatId === 3 - seat && victim.ownerSeatId === 3 - seat;
          if (creature(victim) && (returningOwn || returningEnemy) && resolvedTargets(spell).includes(previous)) {
            for (const [key, attachment] of this.attachments) {
              if (attachment.host !== previous || !update.diffDeletedPersistentAnnotationIds?.includes(key)) continue;
              const aura = state.battlefield.find(c => c.instanceId === attachment.aura && c.controllerSeatId === 3 - seat);
              if (!named(aura) || !/\bAura\b/.test(aura.typeLine)) continue;
              if (annotations.some(x => has(x, 'ZoneTransfer') && category(x) === 'SBA_UnattachedAura' &&
                  zone(number(x, 'zone_src')) === 'ZoneType_Battlefield' && zone(number(x, 'zone_dest')) === 'ZoneType_Graveyard' &&
                  x.affectedIds?.some(next => priorIds.get(next) === aura.instanceId))) {
                if (returningOwn) record('auraReturn', own(spell), victim, { aura: compact(aura), handId: id });
                else if (origin(spell) && victim.objectType === 'GameObjectType_Card') {
                  const detail = { aura: compact(aura), role: /\bRole\b/.test(aura.typeLine) };
                  record('bounceAura', origin(spell), victim, detail);
                  this.bouncedAuras.set(aura.instanceId, { source: origin(spell), victim, turn, ...detail });
                }
              }
            }
          }
          if (creature(victim) && returningEnemy && resolvedTargets(spell).includes(previous)) {
            if (victim.objectType === 'GameObjectType_Card') record('bounce', origin(spell), victim);
            if (victim.objectType === 'GameObjectType_Token' && annotations.some(x =>
              has(x, 'TokenDeleted') && x.affectedIds?.includes(id))) record('tokenBounce', origin(spell), victim);
          }
        }
        if (move === 'Sacrifice' && from === 'ZoneType_Battlefield' && to === 'ZoneType_Graveyard') {
          const cost = state.battlefield.find(c => c.instanceId === previous && c.controllerSeatId === seat);
          const spell = card(Number(a.affectorId));
          if (cost && /\bBargain\b/i.test(spell?.rulesText)) record('bargain', own(spell.instanceId), cost, { role: /\bRole\b/.test(cost.typeLine) });
        }
        // The public graveyard object, its zone changes and the local draw
        // must all match. Never inspect the contents of either library.
        if (move === 'Put' && from === 'ZoneType_Graveyard' && to === 'ZoneType_Library') {
          const spell = own(Number(a.affectorId));
          const returned = state.graveyard.find(c => c.instanceId === previous && c.ownerSeatId === seat);
          if (spell && named(returned) && resolvedTargets(spell.instanceId).includes(previous)) {
            this.recovered.set(id, { spell, stableId: returned.stableId, turn });
          }
        }
        if (move === 'SBA_Damage' && from === 'ZoneType_Battlefield' && to === 'ZoneType_Graveyard' && previous) deaths.add(previous);
        if (from === 'ZoneType_Battlefield' && previous &&
            ((move === 'Destroy' && to === 'ZoneType_Graveyard') || (move === 'Exile' && to === 'ZoneType_Exile'))) {
          const victim = state.battlefield.find(c => c.instanceId === previous && c.controllerSeatId === seat);
          const spell = opposingSpell(Number(a.affectorId));
          if (creature(victim) && spell && resolvedTargets(spell.instanceId).includes(previous)) {
            record('removal', spell, victim, { move });
          }
          const enemy = state.battlefield.find(c => c.instanceId === previous && c.controllerSeatId === 3 - seat);
          const id = Number(a.affectorId);
          if (creature(enemy) && resolvedTargets(id).includes(previous)) {
            record('answer', own(id), enemy, { move, pending: pendingTarget(previous) });
          }
        }
        const target = own(id);
        if (!target) continue;
        const source = origin(Number(a.affectorId));
        if (move === 'Draw' && from === 'ZoneType_Library' && to === 'ZoneType_Hand') {
          const recovery = this.recovered.get(previous);
          if (recovery && recovery.stableId === target.stableId) {
            record('redraw', recovery.spell, target, { stableId: target.stableId, putTurn: recovery.turn });
          }
        }
        if (move === 'Return' && from === 'ZoneType_Graveyard' && to === 'ZoneType_Hand' && /\bLand\b/.test(card(id)?.typeLine)) {
          record('landReturn', source, target);
          if (source) this.returnedLands.set(id, { source, turn, returned: target.name });
        }
        if (move === 'Put' && from === 'ZoneType_Library' && to === 'ZoneType_Hand' && source) {
          this.selected.set(id, { source, turn });
          record('toHand', source, target);
        }
        if (move === 'CastSpell' && from === 'ZoneType_Hand' && to === 'ZoneType_Stack') {
          this.shortfalls.cast(state, update, previous, id);
          const selection = this.selected.get(previous);
          if (selection) record('selectionCast', selection.source, target, { handId: previous, selectedTurn: selection.turn });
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
          if (returned?.turn === turn) {
            this.lands.set(id, returned);
            record('recoveredPlay', returned.source, target, { handId: previous });
          }
        }
      }
    }

    for (const id of update.diffDeletedPersistentAnnotationIds || []) this.attachments.delete(id);

    // Two verified entries and the same permanent's self-applied
    // Celebration ability are stronger evidence than an incidental buff.
    if (this.entryTurn !== turn || update.type === 'GameStateType_Full' || update.update === 'GameStateUpdate_Undo') {
      this.entryTurn = turn;
      this.entries = new Map();
    }
    for (const obj of update.gameObjects || []) {
      const c = card(obj.instanceId);
      if (c?.controllerSeatId !== seat || !named(c) || !c.typeLine || /\bLand\b/.test(c.typeLine) ||
          zone(c.zoneId) !== 'ZoneType_Battlefield' || state.battlefield.some(b => b.instanceId === c.instanceId)) continue;
      if (annotations.some(a => a.affectedIds?.includes(c.instanceId) && (has(a, 'TokenCreated') ||
          (has(a, 'ZoneTransfer') && zone(number(a, 'zone_dest')) === 'ZoneType_Battlefield')))) {
        this.entries.set(c.instanceId, compact(c));
      }
    }
    for (const a of update.persistentAnnotations || []) {
      if (!has(a, 'AddAbility') || !a.affectedIds?.includes(a.affectorId) || this.entries.size !== 2) continue;
      const before = state.battlefield.find(c => c.instanceId === a.affectorId && c.controllerSeatId === seat);
      const after = card(a.affectorId);
      if (before && /\bCelebration\b.*two or more nonland permanents entered/i.test(before.rulesText) &&
          after?.power > before.power && after.controllerSeatId === seat) {
        const [first, second] = this.entries.values();
        record('celebration', first, after, { second, power: after.power, toughness: after.toughness });
      }
    }
    this.opponent.capture(update, state, { number, parent, card, zone, zoneOwner, category, priorIds, resolvedTargets, deaths, record });

    // A surveil or similar choice can split damage and state-based
    // deaths across updates. Keep only the same resolving spell and IDs.
    if (update.type === 'GameStateType_Full' || update.update === 'GameStateUpdate_Undo') this.pendingDamage.clear();
    for (const [id, hit] of this.pendingDamage) {
      if (turn !== hit.turn || !state.stack.some(c => c.instanceId === id)
          || annotations.some(a => has(a, 'DamageDealt') && a.affectedIds?.includes(hit.victim.instanceId))) {
        this.pendingDamage.delete(id);
      } else if (annotations.some(a => has(a, 'ResolutionComplete') && Number(a.affectorId) === id)) {
        if (deaths.has(hit.victim.instanceId)) {
          record('assistedDamage', hit.spell, hit.dealer, { victim: hit.victim, amount: hit.amount, toughness: hit.toughness });
        }
        this.pendingDamage.delete(id);
      }
    }

    // Link only visible casualties of the same damage batch. Keep both
    // sides separate even if the source also hit surviving creatures.
    const batches = new Map();
    for (const a of annotations) {
      const id = Number(a.affectorId);
      if (!has(a, 'DamageDealt') || !(number(a, 'damage') > 0) || !own(id)) continue;
      const source = state.battlefield.find(c => c.instanceId === id) || state.stack.find(c => c.instanceId === id);
      if (!named(source) || creature(source) || source.controllerSeatId !== seat) continue;
      for (const target of a.affectedIds || []) {
        const victim = state.battlefield.find(c => c.instanceId === Number(target));
        if (!creature(victim)) continue;
        if (!batches.has(id)) batches.set(id, { source, victims: new Map() });
        batches.get(id).victims.set(victim.instanceId, victim);
      }
    }
    for (const { source, victims } of batches.values()) {
      if (victims.size < 2) continue;
      for (const victim of victims.values()) {
        if (deaths.has(victim.instanceId)) record('sweepDeath', source, victim, { controller: victim.controllerSeatId });
      }
    }

    // Both public creatures must exchange damage and die in this combat
    // update. A block or a trip to the graveyard alone isn't a trade.
    if (deaths.size >= 2 && state.turn.phase === 'Combat') {
      const hits = annotations.filter(a => has(a, 'DamageDealt') && number(a, 'damage') > 0);
      for (const hit of hits) {
        const source = state.battlefield.find(c => c.instanceId === Number(hit.affectorId));
        if (!creature(source) || source.controllerSeatId !== seat || !deaths.has(source.instanceId)) continue;
        for (const id of hit.affectedIds || []) {
          const victim = state.battlefield.find(c => c.instanceId === Number(id));
          if (!creature(victim) || victim.controllerSeatId !== 3 - seat || !deaths.has(victim.instanceId)) continue;
          if (hits.some(h => Number(h.affectorId) === victim.instanceId && h.affectedIds?.includes(source.instanceId))) {
            record('trade', source, victim);
          }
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
      // Public trigger outcomes only. A draw contributes a count, never
      // the identity of a card drawn by the opponent.
      if (resolving && from === resolving && (has(a, 'ModifiedLife') || has(a, 'ZoneTransfer'))) {
        const permanent = state.battlefield.find(c => c.instanceId === parent(from) && c.controllerSeatId === 3 - seat);
        if (creature(permanent)) {
          if (has(a, 'ModifiedLife') && a.affectedIds?.includes(3 - seat) && number(a, 'life') > 0) {
            record('opponentGain', permanent, permanent, { activationId: from, amount: number(a, 'life') });
          }
          if (has(a, 'ZoneTransfer') && category(a) === 'Draw' && zone(number(a, 'zone_src')) === 'ZoneType_Library' &&
              zone(number(a, 'zone_dest')) === 'ZoneType_Hand' && zoneOwner(number(a, 'zone_dest')) === 3 - seat) {
            record('opponentDraw', permanent, permanent, { activationId: from, amount: a.affectedIds.length });
          }
        }
      }
      if (has(a, 'ModifiedLife') && from === resolving && a.affectedIds?.length === 1 &&
          a.affectedIds[0] === seat && number(a, 'life') < 0) {
        const lost = this.bouncedAuras.get(parent(from));
        if (lost?.turn === turn && this.triggers.get(from) === lost.aura.instanceId &&
            !annotations.some(x => has(x, 'DamageDealt') && x.affectedIds?.includes(seat))) {
          record('bounceLoss', lost.source, lost.victim, { aura: lost.aura, amount: -number(a, 'life') });
        }
      }
      if (has(a, 'CounterAdded') && from === resolving && number(a, 'counter_type') === 172 &&
          number(a, 'transaction_amount') > 0 && a.affectedIds?.length === 1) {
        const id = Number(a.affectedIds[0]);
        const victim = state.battlefield.find(c => c.instanceId === id && c.controllerSeatId === seat && c.ownerSeatId === seat);
        const spell = opposingSpell(from);
        if (creature(victim) && resolvedTargets(from).includes(id) && /\bstun counters?\b/i.test(spell?.rulesText)) {
          record('stun', spell, victim, { amount: number(a, 'transaction_amount') });
        }
      }
      if (has(a, 'DamageDealt') && resolving && a.affectedIds?.length === 1) {
        const victimId = Number(a.affectedIds[0]);
        const targets = resolvedTargets(resolving);
        const victim = state.battlefield.find(c => c.instanceId === victimId);
        const dealer = state.battlefield.find(c => c.instanceId === from);
        const amount = number(a, 'damage');
        if (!(amount > 0 && targets.includes(victimId) && creature(victim))) continue;
        // Lethal damage can send the creature to exile instead of the graveyard.
        const lethal = annotations.some(x => has(x, 'ZoneTransfer') && category(x) === 'SBA_Damage'
          && zone(number(x, 'zone_src')) === 'ZoneType_Battlefield'
          && ['ZoneType_Graveyard', 'ZoneType_Exile'].includes(zone(number(x, 'zone_dest')))
          && x.affectedIds?.some(id => priorIds.get(id) === victimId));
        if (lethal && from === resolving && victim.controllerSeatId === 3 - seat) {
          record('answer', own(resolving), victim, { move: 'Damage', amount, pending: pendingTarget(victimId) });
        }
        if (!lethal && from === resolving && victim.controllerSeatId === 3 - seat &&
            state.stack.some(c => c.instanceId === from && c.controllerSeatId === seat && /\b(Instant|Sorcery)\b/.test(c.typeLine))) {
          this.shortfalls.hit(update, turn, own(from), victim, amount);
        }
        const targetedDealer = targets.includes(from) && creature(dealer);
        if (!deaths.has(victimId)) {
          if (targetedDealer && dealer.controllerSeatId === seat && victim.controllerSeatId === 3 - seat &&
              own(resolving) && annotations.some(x => has(x, 'MultistepEffectStarted')) &&
              !annotations.some(x => has(x, 'ResolutionComplete') && Number(x.affectorId) === resolving)) {
            this.pendingDamage.set(resolving, { turn, spell: own(resolving), dealer: compact(dealer), victim: compact(victim), amount,
              toughness: victim.toughness });
          }
          continue;
        }
        const spell = opposingSpell(resolving);
        if (spell && victim.controllerSeatId === seat &&
            (from === resolving || (targetedDealer && dealer.controllerSeatId === 3 - seat))) {
          record('removal', spell, victim, { move: 'Damage', amount,
            dealer: from === resolving ? null : compact(dealer) });
        }
        if (victim.controllerSeatId === 3 - seat && targetedDealer && dealer.controllerSeatId === seat) {
          record('assistedDamage', own(resolving), dealer, { victim: compact(victim), amount, toughness: victim.toughness });
        }
      }
      if (has(a, 'PowerToughnessModCreated') && a.affectedIds?.length === 1) {
        const id = Number(a.affectedIds[0]);
        const landId = this.triggers.get(from);
        const put = this.lands.get(landId);
        const power = number(a, 'power');
        const toughness = number(a, 'toughness');
        // Zero toughness is a state-based action, distinct from damage
        // and destruction. Require the targeted modifier and exact exit.
        if (from === resolving && toughness < 0 && resolvedTargets(from).includes(id)) {
          const victim = state.battlefield.find(c => c.instanceId === id);
          const died = annotations.some(x => has(x, 'ZoneTransfer') && category(x) === 'SBA_ZeroToughness' &&
            zone(number(x, 'zone_src')) === 'ZoneType_Battlefield' && zone(number(x, 'zone_dest')) === 'ZoneType_Graveyard' &&
            x.affectedIds?.some(next => priorIds.get(next) === id));
          if (died && creature(victim) && victim.toughness > 0 && victim.toughness + toughness <= 0) {
            const detail = { move: 'ZeroToughness', power, toughness, before: victim.toughness };
            if (victim.controllerSeatId === seat) record('removal', opposingSpell(from), victim, detail);
            else if (victim.controllerSeatId === 3 - seat) record('answer', own(from), victim, { ...detail, pending: pendingTarget(id) });
          }
        }
        const trigger = own(this.triggers.get(from));
        const prior = state.battlefield.find(c => c.instanceId === id && c.controllerSeatId === seat);
        if (trigger?.objectType === 'GameObjectType_Card' && resolving === from && parent(from) === id
            && creature(prior) && power > 0 && Number.isFinite(prior.power) && card(id)?.power === prior.power + power) {
          record('castBoost', trigger, prior, { power, before: prior.power, after: card(id).power });
        }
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

  // A stun replacement has its own affector, so follow the enclosing
  // ability resolution. ManaPaid IDs count actual units, not untap attempts.
  captureStunPayments(update, state, { parent, card, number, record }) {
    const seat = state.localSeatId;
    const turn = state.turn.number;
    const annotations = update.annotations || [];
    if (this.paymentTurn !== turn || update.type === 'GameStateType_Full' || update.update === 'GameStateUpdate_Undo') {
      this.stunPayments.clear();
      this.paymentTurn = turn;
    }
    for (const a of annotations) {
      if (!has(a, 'UserActionTaken') || a.affectorId !== seat || number(a, 'actiontype') !== 2) continue;
      for (const id of a.affectedIds || []) {
        const ability = card(id);
        const source = state.battlefield.find(c => c.instanceId === parent(id) && c.controllerSeatId === seat);
        if (!creature(source) || !source.tapped || !/untap this creature/i.test(source.rulesText) ||
            ability?.objectType !== 'GameObjectType_Ability' || ability.controllerSeatId !== seat) continue;
        const payments = annotations.filter(p => has(p, 'ManaPaid') && p.affectedIds?.includes(id));
        const units = new Set(payments.map(p => number({ details: p.details?.filter(d => d.key === 'id') }, 'id')));
        if (units.size && !units.has(null)) this.stunPayments.set(id, { turn, source: compact(source), mana: units.size });
      }
    }
    let resolving = null;
    for (const a of annotations) {
      if (has(a, 'ResolutionStart')) resolving = Number(a.affectorId);
      if (has(a, 'ResolutionComplete')) {
        this.stunPayments.delete(resolving);
        resolving = null;
      }
      if (!has(a, 'CounterRemoved') || number(a, 'counter_type') !== 172 || number(a, 'transaction_amount') !== 1) continue;
      const paid = this.stunPayments.get(resolving);
      if (paid?.turn !== turn || a.affectedIds?.length !== 1 || a.affectedIds[0] !== paid.source.instanceId ||
          parent(resolving) !== paid.source.instanceId || !state.battlefield.some(c =>
            c.instanceId === paid.source.instanceId && c.controllerSeatId === seat && c.tapped)) continue;
      record('paidStun', paid.source, paid.source, { activationId: resolving, mana: paid.mana });
    }
  }

  captureSpellSupport(update, state, { own, parent, card, number, zone, priorIds, record }) {
    const seat = state.localSeatId;
    const turn = state.turn.number;
    const annotations = update.annotations || [];
    const persistent = update.persistentAnnotations || [];
    const before = id => state.battlefield.find(c => c.instanceId === id && c.controllerSeatId === seat);
    if (update.type === 'GameStateType_Full') {
      this.untaps.clear();
      this.activations.clear();
    }
    const expired = id => update.diffDeletedPersistentAnnotationIds?.includes(id) ||
      (update.type === 'GameStateType_Full' && !persistent.some(p => p.id === id));
    for (const [id, role] of this.attackRoles) {
      if (expired(role.effect) || expired(role.attachment)) this.attackRoles.delete(id);
    }
    // The counter outlives the Aura. Follow its own modifier until it
    // disappears, independently of the temporary spell boost.
    for (const [id, counter] of this.roleCounters) {
      if (expired(counter.effect)) this.roleCounters.delete(id);
    }
    // Attribute a power change only when creation, attachment, a continuous
    // modifier and the observed stat change all agree on the same objects.
    for (const a of annotations) {
      if (!has(a, 'TokenCreated')) continue;
      const spell = own(Number(a.affectorId));
      for (const id of a.affectedIds || []) {
        const token = card(id);
        const attached = persistent.find(p => has(p, 'Attachment') && p.affectorId === id);
        const target = attached?.affectedIds?.[0];
        const effect = persistent.find(p => has(p, 'ModifiedPower') && p.affectorId === id && p.affectedIds?.includes(target));
        const old = before(target);
        const grant = persistent.find(p => has(p, 'AddAbility') && p.affectorId === id && p.affectedIds?.includes(target));
        if (spell && own(id) && creature(old) && own(target) && attached?.id != null && grant?.id != null &&
            token.objectType === 'GameObjectType_Token' && /\bRole\b/.test(token.typeLine) &&
            /Whenever this creature attacks.*put a \+1\/\+1 counter on it/i.test(token.rulesText) && number(grant, 'grpid')) {
          this.attackRoles.set(target, { source: compact(spell), token: compact(token), ability: number(grant, 'grpid'),
            effect: grant.id, attachment: attached.id });
        }
        if (!spell || !own(id) || !creature(old) || !own(target) || !effect || effect.id == null
            || !/\bRole\b/i.test(token.typeLine) || token.objectType !== 'GameObjectType_Token'
            || !/Enchanted creature gets \+1\/\+1/i.test(token.rulesText)
            || !Number.isFinite(old.power) || card(target)?.power !== old.power + 1) continue;
        this.roles.set(id, { source: compact(spell), token: compact(token), creature: compact(old), effect: effect.id, active: true });
      }
    }
    for (const role of this.roles.values()) {
      if (update.diffDeletedPersistentAnnotationIds?.includes(role.effect)
          || (update.type === 'GameStateType_Full' && !persistent.some(p => p.id === role.effect))) role.active = false;
    }

    let resolving = null;
    for (const a of annotations) {
      const from = Number(a.affectorId);
      if (has(a, 'ResolutionStart')) resolving = from;
      if (has(a, 'ResolutionComplete')) resolving = null;
      if (a.affectedIds?.length !== 1) continue;
      const id = Number(a.affectedIds[0]);
      if (has(a, 'CounterAdded') && from === resolving && number(a, 'counter_type') === 1 &&
          number(a, 'transaction_amount') === 1 && parent(from) === id && this.triggers.get(from) === id) {
        const role = this.attackRoles.get(id);
        const old = before(id);
        const current = card(id);
        const effect = persistent.find(p => has(p, 'Counter') && has(p, 'ModifiedPower') && has(p, 'ModifiedToughness') &&
          p.affectedIds?.includes(id) && number(p, 'counter_type') === 1);
        if (role && before(role.token.instanceId) && role.ability === card(from)?.grpId && effect?.id != null &&
            this.attackers.has(id) && Number.isFinite(old?.power) && Number.isFinite(old?.toughness) &&
            current?.power === old.power + 1 && current.toughness === old.toughness + 1) {
          this.roleCounters.set(id, { ...role, effect: effect.id, turn });
          record('attackCounter', role.source, old, { token: role.token, before: old.power, after: current.power });
        }
      }
      if (has(a, 'ZoneTransfer') && zone(number(a, 'zone_src')) === 'ZoneType_Battlefield') {
        const role = this.roles.get(priorIds.get(id));
        if (role) {
          role.active = false;
          role.graveyard = zone(number(a, 'zone_dest')) === 'ZoneType_Graveyard';
        }
      }
      if (has(a, 'ModifiedLife') && id === 3 - seat && from === resolving && number(a, 'life') < 0) {
        const role = this.roles.get(parent(from));
        if (role?.graveyard && this.triggers.get(from) === role.token.instanceId
            && !annotations.some(hit => has(hit, 'DamageDealt') && hit.affectedIds?.includes(id))) {
          record('roleLoss', role.source, role.token, { amount: -number(a, 'life') });
        }
      }
      // Follow the spell -> triggered ability -> untap -> tap ability
      // chain. A normal untap or another tap consumes the earlier link.
      if (has(a, 'TappedUntappedPermanent')) {
        const ready = this.untaps.get(id);
        this.untaps.delete(id);
        if (number(a, 'tapped') === 0 && resolving && parent(resolving) === id && before(id)?.tapped) {
          const spell = own(this.triggers.get(resolving));
          if (spell?.objectType === 'GameObjectType_Card' && own(id)) {
            this.untaps.set(id, { source: compact(spell), turn, untapState: update.gameStateId });
          }
        } else if (number(a, 'tapped') === 1 && ready?.turn === turn && parent(from) === id) {
          this.activations.set(from, ready);
        }
      }
      if (!has(a, 'DamageDealt') || id !== 3 - seat || !(number(a, 'damage') > 0) || !before(from)) continue;
      const activation = this.activations.get(resolving);
      if (activation?.turn === turn && parent(resolving) === from) {
        record('untapHit', activation.source, before(from), { untapState: activation.untapState,
          amount: number(a, 'damage'), lifeBefore: state.players.find(p => p.seatId === id)?.life });
        this.activations.delete(resolving);
      }
      if (!['First-strike damage', 'Combat damage'].includes(state.turn.step) || number(a, 'type') !== 1) continue;
      const counter = this.roleCounters.get(from);
      if (counter && before(from).power === number(a, 'damage')) {
        record('counterHit', counter.source, before(from), { token: counter.token, step: state.turn.step, counterTurn: counter.turn });
      }
      for (const role of this.roles.values()) {
        if (role.active && role.creature.instanceId === from && before(role.token.instanceId)
            && before(from).power === number(a, 'damage')) {
          record('roleHit', role.source, role.creature, { token: role.token, step: state.turn.step });
        }
      }
    }
  }

  combatSnapshot(turn, seat, targetsOf, board, stack) {
    if (turn.phase !== 'Combat' || !['Declare blockers', 'Declare attackers'].includes(turn.step)) return null;
    const attackingSeat = turn.activeSeatId;
    if (![1, 2].includes(attackingSeat)) return null;
    const attackers = board.filter(c => c.controllerSeatId === attackingSeat && this.attackers.has(c.instanceId));
    if (!attackers.length || !attackers.every(creature)) return null;
    const declaring = turn.step === 'Declare attackers';
    if (!declaring && attackers.some(c => c.attackState !== 'AttackState_Attacking')) return null;
    const totalPower = attackers.every(c => Number.isFinite(c.power) && c.attackTargetId === 3 - attackingSeat)
      ? attackers.reduce((sum, c) => sum + c.power, 0) : null;
    const blockers = declaring ? [] : board.filter(c => c.controllerSeatId === 3 - attackingSeat && c.blockState === 'BlockState_Blocking'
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
      declaring, totalPower, blockers: blockers.map(compact), spells,
      unblocked: verified ? { count: unblocked.length, power: unblocked.reduce((sum, c) => sum + c.power, 0) } : null
    };
  }
}

module.exports = { ReviewEvidence };
