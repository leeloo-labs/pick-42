'use strict';

const has = (a, type) => [a.type].flat().includes('AnnotationType_' + type);
const compact = c => ({ name: c.name, instanceId: c.instanceId });
const creature = c => /\bCreature\b/.test(c?.typeLine);
const isManaFilter = c => /\{1\},?\s*\{T\}:\s*Add one mana of any color\./i.test(c?.rulesText);

// Keep only local selections and public actions. IDs are specific to a
// single stay in a zone, so a second copy cannot inherit these effects.
class UtilityEvidence {
  capture(update, state, { priorIds, card, parent, zone, number, category, record, visibleToOwner }) {
    const seat = state.localSeatId;
    const turn = state.turn.number;
    const annotations = update.annotations || [];
    const persistent = update.persistentAnnotations || [];
    const before = id => state.battlefield.find(c => c.instanceId === id);
    const ours = c => c?.controllerSeatId === seat && c.ownerSeatId === seat;
    if (update.update === 'GameStateUpdate_Undo' || update.type === 'GameStateType_Full') this.selected = null;
    if (this.turn !== turn || update.type === 'GameStateType_Full' || update.update === 'GameStateUpdate_Undo') {
      this.turn = turn;
      this.deaths = new Map();
      this.effects = new Map();
    }
    for (const a of persistent) {
      const source = before(a.affectorId);
      if (a.id != null && has(a, 'AddAbility') && ours(source) && number(a, 'sourceabilitygrpid') &&
          /\bgains? deathtouch\b/i.test(source.rulesText) && a.affectedIds?.length === 1) {
        this.effects.set(a.id, { kind: 'deathtouch', source, ids: a.affectedIds });
      }
    }
    for (const a of annotations) {
      const from = a.affectorId;
      const [id] = a.affectedIds || [];
      const previous = priorIds.get(id);
      const prior = before(previous);
      const source = before(from);
      if (has(a, 'Scry') && a.affectedIds?.length === 1) {
        const land = before(parent(from));
        const top = number(a, 'topids') === id;
        if (ours(land) && /\bLand\b/.test(land.typeLine) && /\bscry 1\b/i.test(land.rulesText)
            && (top || number(a, 'bottomids') === id) && visibleToOwner(id)) {
          const selected = card(id);
          if (selected?.ownerSeatId === seat) {
            record('landScry', land, selected, { top });
            this.selected = top ? { land, id } : null;
          }
        }
      }
      if (has(a, 'CounterAdded') && ours(source) && number(a, 'counter_type') === 1 &&
          number(a, 'transaction_amount') === 1 && a.affectedIds?.length === 1 &&
          /each Dragon you control enters with an additional \+1\/\+1 counter/i.test(source.rulesText)) {
        const dragon = card(id);
        if (ours(dragon) && creature(dragon) && /\bDragon\b/.test(dragon.typeLine) &&
            zone(dragon.zoneId) === 'ZoneType_Battlefield' && !before(id)) {
          record('entryCounter', source, dragon, { power: dragon.power });
        }
      }
      if (has(a, 'ManaPaid') && ours(source) && number(a, 'id') != null) {
        const spell = card(id);
        if (isManaFilter(source) && /\bLand\b/.test(source.typeLine)) {
          record('utilityMana', source, source, { activationId: number(a, 'id'), color: number(a, 'color') });
        }
        if (/\bTreasure\b/.test(source.typeLine) && ours(spell) && zone(spell.zoneId) === 'ZoneType_Stack') {
          record('treasureMana', source, spell);
        }
      }
      if (has(a, 'ZoneTransfer')) {
        const move = category(a);
        if (move === 'Draw' && zone(number(a, 'zone_src')) === 'ZoneType_Library' &&
            zone(number(a, 'zone_dest')) === 'ZoneType_Hand' && card(id)?.ownerSeatId === seat && this.selected) {
          if (this.selected.id === previous) record('scryDraw', this.selected.land, card(id), { libraryId: previous });
          this.selected = null;
        }
        if (zone(number(a, 'zone_src')) !== 'ZoneType_Battlefield' ||
            zone(number(a, 'zone_dest')) !== 'ZoneType_Graveyard' || !creature(prior)) continue;
        if (ours(prior)) {
          this.deaths.set(previous, { ...compact(prior), sacrifice: move === 'Sacrifice' });
          const ability = before(parent(from));
          if (move === 'Sacrifice' && ours(ability) && ability.instanceId !== previous) {
            record('sacrifice', ability, prior, { activationId: from });
          }
        }
        if (move === 'SBA_Deathtouch' && prior.controllerSeatId === 3 - seat) {
          const hits = annotations.filter(x => has(x, 'DamageDealt') && x.affectedIds?.includes(previous) && number(x, 'damage') > 0);
          if (hits.length !== 1) continue;
          const dealer = before(hits[0].affectorId);
          const grants = [...this.effects.values()].filter(e => e.kind === 'deathtouch' && e.ids.includes(dealer?.instanceId));
          if (grants.length === 1 && ours(dealer) && !/\bdeathtouch\b/i.test(dealer.rulesText)) {
            record('deathtouch', grants[0].source, dealer, { victim: compact(prior), amount: number(hits[0], 'damage') });
          }
        }
      }
      if (has(a, 'CounterAdded') && from === id && number(a, 'counter_type') === 1 &&
          this.deaths.size > 0 && number(a, 'transaction_amount') === this.deaths.size) {
        const entry = card(id);
        if (ours(entry) && zone(entry.zoneId) === 'ZoneType_Battlefield' && entry.power > 0 && entry.toughness > 0 &&
            /enters.*\+1\/\+1 counter.*for each creature that died under your control this turn/i.test(entry.rulesText) &&
            annotations.some(x => has(x, 'ZoneTransfer') && category(x) === 'Resolve' && x.affectedIds?.includes(id))) {
          record('deathCounters', entry, entry, { deaths: [...this.deaths.values()], power: entry.power, toughness: entry.toughness });
        }
      }
      if (has(a, 'PowerToughnessModCreated') && number(a, 'power') > 0 && ours(before(id))) {
        const spell = state.stack.find(c => c.instanceId === from && ours(c));
        const effect = persistent.find(x => x.id != null && has(x, 'ModifiedPower') &&
          x.affectorId === from && x.affectedIds?.includes(id));
        const bonus = number(a, 'power');
        if (spell && effect && card(id)?.power === before(id).power + bonus) {
          this.effects.set(effect.id, { kind: 'boost', source: spell, ids: effect.affectedIds, bonus });
        }
      }
      if (has(a, 'DamageDealt') && id === 3 - seat && number(a, 'type') === 1 &&
          ours(source) && source.power === number(a, 'damage')) {
        for (const effect of this.effects.values()) {
          if (effect.kind === 'boost' && effect.ids.includes(from)) {
            record('boostHit', effect.source, source, { amount: source.power, bonus: effect.bonus, step: state.turn.step });
          }
        }
      }
    }
    // Lethal damage and removal of the granted ability can share a diff.
    for (const id of update.diffDeletedPersistentAnnotationIds || []) this.effects.delete(id);
  }
}

module.exports = { UtilityEvidence, isManaFilter };
