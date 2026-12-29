'use strict';

const has = (a, type) => [a.type].flat().includes('AnnotationType_' + type);
const saga = c => /\bSaga\b/.test(c?.typeLine);

// Only join public permanents and spells. An ID from a return to hand
// is useful again only when that object visibly comes back onto the stack.
class OpponentEvidence {
  constructor() {
    this.renewals = new Map();
    this.taps = new Map();
    this.returned = new Map();
    this.exiles = new Map();
    this.drains = new Map();
    this.pendingDamage = new Map();
    this.blinks = new Map();
  }

  capture(update, state, { number, parent, card, zone, zoneOwner, category, priorIds, resolvedTargets, deaths, record }) {
    const seat = state.localSeatId;
    const turn = state.turn.number;
    const enemy = 3 - seat;
    const annotations = update.annotations || [];
    if (this.turn !== turn || update.update === 'GameStateUpdate_Undo' || update.type === 'GameStateType_Full') {
      this.renewals.clear();
      this.taps.clear();
      this.turn = turn;
    }
    if (update.update === 'GameStateUpdate_Undo' || update.type === 'GameStateType_Full') {
      this.drains.clear();
      this.pendingDamage.clear();
      this.blinks.clear();
    }
    const field = id => state.battlefield.find(c => c.instanceId === id);
    const opposing = id => state.stack.find(c => c.instanceId === id && c.controllerSeatId === enemy &&
      c.objectType === 'GameObjectType_Card');
    const resolved = id => annotations.some(a => has(a, 'ResolutionComplete') && a.affectorId === id);
    // Renew exiles the card as a cost. Keep the public graveyard identity
    // tied to the exact ability until it resolves, even after the ID changes.
    if (state.turn.activeSeatId === enemy) {
      for (const a of annotations) {
        const from = Number(a.affectorId);
        if (a.affectedIds?.length !== 1) continue;
        const id = Number(a.affectedIds[0]);
        if (has(a, 'ZoneTransfer') && category(a) === 'Exile' &&
            zone(number(a, 'zone_src')) === 'ZoneType_Graveyard' && zone(number(a, 'zone_dest')) === 'ZoneType_Exile' &&
            parent(from) && priorIds.get(id) === parent(from)) {
          const source = state.visibleOpponentCards?.find(c => c.instanceId === parent(from) &&
            c.ownerSeatId === enemy && zone(c.zoneId) === 'ZoneType_Graveyard');
          if (source && /\bRenew\b[^\n]*exile this card from your graveyard[^\n]*tap target creature/i.test(source.rulesText)) {
            this.renewals.set(from, { instanceId: source.instanceId, name: source.name });
          }
        }
        if (!has(a, 'TappedUntappedPermanent')) continue;
        this.taps.delete(id);
        const victim = field(id);
        if (state.turn.phase !== 'First main' || victim?.controllerSeatId !== seat || victim.tapped !== false ||
            !/\bCreature\b/.test(victim.typeLine) || number(a, 'tapped') !== 1 ||
            !resolved(from) || !resolvedTargets(from).includes(id)) continue;
        const renewed = this.renewals.get(from);
        const ability = state.stack.some(s => s.instanceId === from && s.controllerSeatId === enemy &&
          s.objectType === 'GameObjectType_Ability');
        const source = renewed && ability ? renewed : opposing(from);
        if (source) this.taps.set(id, { source, renew: !!renewed, activationId: from, tapState: update.gameStateId });
      }
      // Recheck the same battlefield objects when combat damage actually
      // connects. Untaps, replacements and later combats cannot inherit taps.
      if (state.turn.phase === 'Combat' && annotations.some(a => has(a, 'DamageDealt') &&
          a.affectedIds?.includes(seat) && number(a, 'type') === 1 && number(a, 'damage') > 0)) {
        for (const [id, tap] of this.taps) {
          const victim = field(id);
          if (victim?.tapped && victim.controllerSeatId === seat && /\bCreature\b/.test(victim.typeLine)) {
            const { source, ...details } = tap;
            record('attackTap', source, victim, details);
          }
        }
        this.taps.clear();
      }
      if (state.turn.phase === 'Second main' || state.turn.step === 'End combat') this.taps.clear();
    }
    // Draw counts come from public zone transitions. Never inspect the
    // new object in hand. A named opponent spell must still be on the stack.
    const draws = new Map();
    for (const a of annotations) {
      const spell = opposing(a.affectorId);
      if (!spell || !has(a, 'ZoneTransfer') || category(a) !== 'Draw' ||
          zone(number(a, 'zone_src')) !== 'ZoneType_Library' || zone(number(a, 'zone_dest')) !== 'ZoneType_Hand' ||
          zoneOwner?.(number(a, 'zone_dest')) !== enemy || !/^Draw (?:two|three|four|five|six|seven) cards?\b/i.test(spell.rulesText)) continue;
      if (!draws.has(spell)) draws.set(spell, new Set());
      for (const id of a.affectedIds || []) draws.get(spell).add(id);
    }
    for (const [spell, ids] of draws) {
      if (ids.size >= 2 && resolved(spell.instanceId)) record('opposingDraw', spell, spell, { amount: ids.size });
    }
    for (const a of annotations) {
      const from = Number(a.affectorId);
      if (a.affectedIds?.length !== 1) continue;
      const id = Number(a.affectedIds[0]);
      const victim = field(id);
      const permanent = field(parent(from));
      if (has(a, 'DamageDealt') && number(a, 'type') === 1 && deaths.has(id) && !deaths.has(from) &&
          ['First-strike damage', 'Combat damage'].includes(state.turn.step) && victim?.controllerSeatId === seat &&
          field(from)?.controllerSeatId === enemy && victim.blockingIds?.includes(from)) {
        record('blockerDied', victim, field(from));
      }
      if (has(a, 'PowerToughnessModCreated') && number(a, 'power') > 0 && resolved(from) &&
          resolvedTargets(from).includes(id) && victim?.controllerSeatId === enemy) {
        const source = opposing(from) || permanent;
        const after = card(id);
        if (source?.controllerSeatId === enemy && after?.power > victim.power) {
          record('opposingBoost', source, victim, { before: victim.power, after: after.power, toughness: after.toughness });
        }
      }
      // A life-change annotation often accompanies damage. Attribute
      // standalone loss only to the exact public spell or ability.
      if (has(a, 'ModifiedLife') && id === seat && number(a, 'life') < 0 && resolved(from) &&
          !annotations.some(x => has(x, 'DamageDealt') && x.affectedIds?.includes(seat))) {
        const source = opposing(from) || permanent;
        if (source?.controllerSeatId === enemy && !/\bExtort\b/i.test(source.rulesText) &&
            /\bloses? [^.]*life\b/i.test(source.rulesText)) {
          record('lifeLoss', source, source, { activationId: from, amount: -number(a, 'life') });
        }
      }
      // Bargain, scry and similar choices can split damage and the
      // resulting state-based action across multiple Arena updates.
      if (has(a, 'DamageDealt') && opposing(from) && victim?.controllerSeatId === seat &&
          number(a, 'damage') > 0 && resolvedTargets(from).includes(id) && /Creature/.test(victim.typeLine)) {
        this.pendingDamage.set(id, { spell: opposing(from), victim, turn, amount: number(a, 'damage') });
      }
      if (!has(a, 'ZoneTransfer')) continue;
      const old = priorIds.get(id);
      const before = field(old);
      const src = zone(number(a, 'zone_src'));
      const dest = zone(number(a, 'zone_dest'));
      const move = category(a);
      const hit = this.pendingDamage.get(old);
      if (hit && hit.turn === turn && move === 'SBA_Damage' && src === 'ZoneType_Battlefield' &&
          dest === 'ZoneType_Exile' && resolved(hit.spell.instanceId)) {
        record('removal', hit.spell, hit.victim, { move: 'DamageExile', amount: hit.amount });
      }
      // An opposing ability and the blink must target the exact same
      // object. Require the delayed return to point back to this spell.
      if (move === 'Exile' && src === 'ZoneType_Battlefield' && dest === 'ZoneType_Exile' &&
          before?.controllerSeatId === seat && before.ownerSeatId === seat && resolved(from) && resolvedTargets(from).includes(old)) {
        const spell = state.stack.find(c => c.instanceId === from && c.controllerSeatId === seat);
        const ability = state.stack.find(c => c.controllerSeatId === enemy && resolvedTargets(c.instanceId).includes(old));
        const threat = ability && field(parent(ability.instanceId));
        if (spell && threat?.controllerSeatId === enemy && /\bexile target\b/i.test(threat.rulesText)) {
          this.blinks.set(id, { turn, spell, threat, before });
        }
      }
      const blink = this.blinks.get(old);
      if (blink && blink.turn === turn && parent(from) === blink.spell.instanceId && resolved(from) &&
          move === 'Return' && src === 'ZoneType_Exile' && dest === 'ZoneType_Battlefield' &&
          card(id)?.controllerSeatId === seat && card(id).name === blink.before.name) {
        record('blinkReturn', blink.spell, card(id), { threat: { name: blink.threat.name, instanceId: blink.threat.instanceId } });
        this.blinks.delete(old);
      }
      if (move === 'CastSpell' && src === 'ZoneType_Hand' && dest === 'ZoneType_Stack') {
        const returned = this.returned.get(old);
        this.returned.delete(old);
        const cast = card(id);
        if (returned && cast?.controllerSeatId === enemy && cast.name === returned.name && zone(cast.zoneId) === 'ZoneType_Stack') {
          record(saga(returned) ? 'sagaRecast' : 'permanentRecast', returned, cast);
        }
      }
      if (permanent?.controllerSeatId !== enemy) continue;
      if (src === 'ZoneType_Battlefield' && resolvedTargets(from).includes(old)) {
        if (move === 'Exile' && dest === 'ZoneType_Exile' && saga(permanent) && resolved(from) &&
            before?.controllerSeatId === seat && before.ownerSeatId === seat && /Creature/.test(before.typeLine)) {
          record('sagaExile', permanent, before, { exileId: id });
          this.exiles.set(id, { sagaId: permanent.instanceId, name: before.name });
        }
        if (move === 'Return' && dest === 'ZoneType_Hand' && before?.controllerSeatId === enemy &&
            before.ownerSeatId === enemy && permanent.instanceId !== old) {
          record(saga(before) ? 'sagaBounce' : 'permanentBounce', permanent, before, { returnsExiled: /return the exiled card/i.test(before.rulesText) });
          this.returned.set(id, { instanceId: old, name: before.name, typeLine: before.typeLine });
        }
      }
      const exiled = this.exiles.get(old);
      if (exiled && permanent.instanceId === exiled.sagaId && resolved(from) && move === 'Return' &&
          src === 'ZoneType_Exile' && dest === 'ZoneType_Battlefield' && card(id)?.controllerSeatId === seat &&
          card(id).name === exiled.name) {
        record('sagaReturn', permanent, card(id), { exileId: old });
        this.exiles.delete(old);
      }
    }

    for (const [id, hit] of this.pendingDamage) {
      if (hit.turn !== turn || resolved(hit.spell.instanceId) || !field(id)) this.pendingDamage.delete(id);
    }
    for (const [id, blink] of this.blinks) if (blink.turn !== turn) this.blinks.delete(id);
    for (const p of update.persistentAnnotations || []) {
      if (p.affectedIds?.length !== 1) continue;
      const from = Number(p.affectorId);
      const id = Number(p.affectedIds[0]);
      if (has(p, 'AddAbility') && resolved(from) && resolvedTargets(from).includes(id)) {
        const spell = opposing(from);
        if (field(id)?.controllerSeatId === enemy && /\bgains? double strike\b/i.test(spell?.rulesText)) {
          record('opposingStrike', spell, field(id));
        }
      }
      if (!has(p, 'TriggeringObject')) continue;
      const source = field(parent(from));
      const spell = card(id);
      if (!this.drains.has(from) && source?.controllerSeatId === enemy && /\bExtort\b/i.test(source.rulesText) &&
          spell?.controllerSeatId === enemy && spell.objectType === 'GameObjectType_Card' &&
          zone(spell.zoneId) === 'ZoneType_Stack') {
        this.drains.set(from, { turn, source, spell, paid: false });
      }
    }
    for (const [id, trigger] of this.drains) {
      if (trigger.turn !== turn || parent(id) !== trigger.source.instanceId) {
        this.drains.delete(id);
        continue;
      }
      const related = annotations.filter(a => a.affectorId === id);
      if (annotations.some(a => has(a, 'ManaPaid') && a.affectedIds?.includes(id))) trigger.paid = true;
      if (!resolved(id)) continue;
      this.drains.delete(id);
      const changes = related.filter(a => has(a, 'ModifiedLife') && a.affectedIds?.length === 1);
      const delta = who => number(changes.find(a => a.affectedIds[0] === who) || {}, 'life');
      if (trigger.paid && changes.length === 2 && delta(seat) === -1 && delta(enemy) === 1 &&
          !related.some(a => has(a, 'DamageDealt'))) {
        const before = who => state.players.find(p => p.seatId === who)?.life;
        const after = who => update.players?.find(p => p.systemSeatNumber === who)?.lifeTotal;
        const verified = before(seat) - 1 === after(seat) && before(enemy) + 1 === after(enemy);
        record('extort', trigger.source, trigger.spell, { activationId: id,
          ...(verified && { life: after(seat), opponentLife: after(enemy) }) });
      }
    }
  }
}

module.exports = { OpponentEvidence };
