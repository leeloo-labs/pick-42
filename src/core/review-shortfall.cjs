'use strict';

const has = (a, kind) => [a.type].flat().includes('AnnotationType_' + kind);
const basic = c => /^(Plains|Island|Swamp|Mountain|Forest)$/.test(c.name) && /^Basic Land\b/.test(c.typeLine);

// A narrow, printed-cost alternative. Use the hand, offered actions and
// individual untapped sources at the cast, before Arena takes payment.
// No later draws, opponent hand information or assumed land drops.
function fireboltSetup(state, update, handId) {
  const seat = state.localSeatId;
  const spell = state.hand.find(c => c.instanceId === handId && c.ownerSeatId === seat);
  if (spell?.name !== 'Frantic Firebolt' || spell.manaCost !== '{2}{R}' ||
      !/2 plus the number of cards in your graveyard/i.test(spell.rulesText)) return null;
  const grave = state.graveyard.filter(c => c.ownerSeatId === seat);
  if (grave.some(c => !c.typeLine || !c.name)) return null;
  const counts = grave.filter(c => /\b(?:Instant|Sorcery|Adventure)\b/.test(c.typeLine));
  const setup = { counts: counts.map(c => c.name) };
  if (state.turn.activeSeatId !== seat || state.turn.phase !== 'First main') return setup;
  const offered = (type, c) => update.actions?.some(entry => entry.seatId === seat &&
    entry.action?.actionType === 'ActionType_' + type && entry.action.instanceId === c.instanceId);
  const song = state.hand.find(c => c.ownerSeatId === seat && c.name === 'Song of Totentanz' &&
    c.manaCost === '{X}{R}' && /Sorcery/.test(c.typeLine) && /Create X 1\/1 black Rat/.test(c.rulesText) &&
    /gain haste/.test(c.rulesText) && offered('Cast', c));
  if (!song) return setup;
  const board = state.battlefield;
  const ours = board.filter(c => c.controllerSeatId === seat && !c.tapped);
  const lands = ours.filter(c => basic(c) && offered('Activate_Mana', c));
  const red = lands.filter(c => c.name === 'Mountain').length;
  const land = state.hand.find(c => c.ownerSeatId === seat && basic(c) && offered('Play', c) &&
    (red >= 2 || c.name === 'Mountain'));
  // Reserve 2R for Firebolt and R for Song. A single extra basic is the
  // most we can add, and only with an explicit Play action.
  const x = lands.length + Number(Boolean(land)) - 4;
  if (x < 1 || red + Number(land?.name === 'Mountain') < 2) return setup;
  setup.song = { land: land?.name || null, x, mana: x + 4,
    rats: ours.filter(c => c.name === 'Rat' && c.power === 1 && c.objectType === 'GameObjectType_Token').length,
    ready: board.filter(c => c.controllerSeatId === 3 - seat && !c.tapped && /Creature/.test(c.typeLine)).map(c => c.instanceId),
    creatures: board.filter(c => c.controllerSeatId === 3 - seat && /Creature/.test(c.typeLine))
      .map(c => ({ id: c.instanceId, toughness: c.toughness })) };
  return setup;
}

class ShortfallEvidence {
  constructor() {
    this.setups = new Map();
    this.pending = new Map();
    this.survivors = new Set();
    this.food = new Map();
    this.activations = new Map();
  }

  cast(state, update, handId, id) {
    this.setups.delete(id);
    const setup = fireboltSetup(state, update, handId);
    if (setup) this.setups.set(id, setup);
  }

  hit(update, turn, source, target, amount) {
    if (source?.objectType !== 'GameObjectType_Card' || !Number.isFinite(target.toughness)) return;
    // Use the actual post-hit damage mark, including earlier damage.
    const patch = update.gameObjects?.find(c => c.instanceId === target.instanceId);
    const marked = patch?.damage;
    if (!(Number.isInteger(marked) && marked >= amount && marked < target.toughness) ||
        (patch.toughness != null && (patch.toughness.value ?? patch.toughness) !== target.toughness)) return;
    const setup = this.setups.get(source.instanceId);
    const counts = setup && setup.counts.length + 2 === amount ? setup.counts : null;
    const song = counts && setup.song;
    const short = target.toughness - marked;
    const same = song && song.creatures.some(c => c.id === target.instanceId && c.toughness === target.toughness);
    const sequence = same && short === 1 && marked === amount ? {
      land: song.land, x: song.x, mana: song.mana,
      rats: song.ready.every(id => id === target.instanceId) ? song.rats + song.x : null
    } : null;
    this.pending.set(target.instanceId, { source, target, turn, stateId: update.gameStateId,
      amount, marked, toughness: target.toughness, short, counts, sequence });
  }

  capture(update, state, { battlefield, priorIds, parent, card, number, category, zone, triggers, record }) {
    const turn = state.turn.number;
    const enemy = 3 - state.localSeatId;
    const annotations = update.annotations || [];
    for (const [id, hit] of this.pending) {
      if (update.diffDeletedInstanceIds?.includes(id) || [...priorIds.values()].includes(id)) {
        this.pending.delete(id);
        continue;
      }
      if (turn === hit.turn) continue;
      this.pending.delete(id);
      if (turn !== hit.turn + 1 || !battlefield().some(c => c.instanceId === id &&
          c.controllerSeatId === enemy && c.name === hit.target.name)) continue;
      const { source, target, ...detail } = hit;
      record('shortfall', source, target, detail);
      this.survivors.add(id);
    }
    if (!this.survivors.size) return;
    // Join the public creature trigger to its specific Food, then to the
    // sacrifice and the life change on that very activation.
    let resolving = null;
    for (const a of annotations) {
      const from = Number(a.affectorId);
      if (has(a, 'ResolutionStart')) resolving = from;
      if (has(a, 'ResolutionComplete')) resolving = null;
      for (const id of a.affectedIds || []) {
        if (has(a, 'TokenCreated') && resolving === from && this.survivors.has(parent(from)) &&
            triggers.get(from) === parent(from)) {
          const source = state.battlefield.find(c => c.instanceId === parent(from) && c.controllerSeatId === enemy);
          const token = card(id);
          if (source && token?.controllerSeatId === enemy && token.objectType === 'GameObjectType_Token' &&
              token.name === 'Food' && /\bFood\b/.test(token.typeLine)) {
            this.food.set(id, token);
            record('createdFood', source, token);
          }
        }
        if (has(a, 'ZoneTransfer') && category(a) === 'Sacrifice' && zone(number(a, 'zone_src')) === 'ZoneType_Battlefield') {
          const token = this.food.get(priorIds.get(id));
          if (token && parent(from) === token.instanceId) this.activations.set(from, token);
        }
        if (has(a, 'ModifiedLife') && from === resolving && id === enemy && number(a, 'life') > 0) {
          const token = this.activations.get(from);
          if (token) record('foodGain', token, token, { amount: number(a, 'life') });
        }
      }
    }
  }
}

module.exports = { ShortfallEvidence };
