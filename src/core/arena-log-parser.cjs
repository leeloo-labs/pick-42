'use strict';

const { EventEmitter } = require('node:events');
const { ReviewEvidence } = require('./review-evidence.cjs');
const { JsonEntryStream } = require('./json-entry-stream.cjs');

const ZONE_LABELS = {
  ZoneType_Battlefield: 'Battlefield',
  ZoneType_Command: 'Command',
  ZoneType_Exile: 'Exile',
  ZoneType_Graveyard: 'Graveyard',
  ZoneType_Hand: 'Hand',
  ZoneType_Library: 'Library',
  ZoneType_Limbo: 'Limbo',
  ZoneType_Pending: 'Pending',
  ZoneType_Revealed: 'Revealed',
  ZoneType_Sideboard: 'Sideboard',
  ZoneType_Stack: 'Stack'
};

const PHASE_LABELS = {
  Phase_Beginning: 'Beginning',
  Phase_Combat: 'Combat',
  Phase_Ending: 'Ending',
  Phase_Main1: 'First main',
  Phase_Main2: 'Second main'
};

const STEP_LABELS = {
  Step_BeginCombat: 'Begin combat',
  Step_DeclareAttack: 'Declare attackers',
  Step_DeclareBlock: 'Declare blockers',
  Step_CombatDamage: 'Combat damage',
  Step_Damage: 'Damage',
  Step_Draw: 'Draw',
  Step_End: 'End step',
  Step_EndCombat: 'End combat',
  Step_FirstStrikeDamage: 'First-strike damage',
  Step_Upkeep: 'Upkeep'
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function parseMaybeJson(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function enumLabel(value, prefix, fallback = 'Unknown') {
  if (!value) return fallback;
  return String(value).replace(prefix, '').replaceAll('_', ' ');
}

function characteristicValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  if (value && typeof value === 'object') {
    for (const key of ['value', 'current', 'baseValue', 'int32Value']) {
      const candidate = Array.isArray(value[key]) ? value[key][0] : value[key];
      const normalized = characteristicValue(candidate);
      if (normalized !== null) return normalized;
    }
  }
  return null;
}

function objectTypeLine(object) {
  const types = (object?.cardTypes || []).map((type) => enumLabel(type, 'CardType_', '')).filter(Boolean);
  const subtypes = (object?.subtypes || []).map((type) => enumLabel(type, 'SubType_', '')).filter(Boolean);
  return types.join(' ') + (subtypes.length ? ` — ${subtypes.join(' ')}` : '');
}

class ArenaLogParser extends EventEmitter {
  constructor({ catalog = {}, maxEvents = 60 } = {}) {
    super();
    this.catalog = catalog;
    this.maxEvents = maxEvents;
    this.entryStream = new JsonEntryStream((document) => this.#processDocument(document));
    this.reset();
  }

  reset() {
    this.entryStream?.reset();
    this.#clearGameState({ connected: false, localSeatId: null });
    this.#emitState();
  }

  #clearGameState({ connected, localSeatId }) {
    this.lastStateId = null;
    this.objects = new Map();
    this.objectRoots = new Map();
    this.handIdentities = new Map();
    this.tokenOrigins = new Map();
    this.abilityParents = new Map();
    this.reviewEvidence = new ReviewEvidence();
    this.damageKeys = new Set();
    this.pendingCasts = new Map();
    this.tokenSpells = new Map();
    this.mulliganResponses = new Set();
    this.redraws = 0;
    this.keptAfter = null;
    this.zones = new Map();
    this.players = new Map();
    this.seenCardIds = new Set();
    this.pendingCombatChoice = null;
    this.combatSequence = 0;
    this.combatWindow = 0;
    this.state = {
      connected,
      complete: false,
      result: null,
      matchId: null,
      gameNumber: null,
      stage: null,
      localSeatId,
      turn: {
        number: 0,
        phase: 'Waiting',
        step: '',
        activeSeatId: null,
        prioritySeatId: null,
        decisionSeatId: null
      },
      players: [],
      zones: [],
      battlefield: [],
      hand: [],
      graveyard: [],
      exile: [],
      stack: [],
      knownOpponentCards: [],
      visibleOpponentCards: [],
      combatChoices: [],
      availableActions: [],
      events: [],
      reviewEvents: [],
      lastUpdatedAt: null
    };
    this.hasInitialGameState = false;
  }

  feed(chunk) {
    this.entryStream.push(chunk);
  }

  setCatalog(catalog) {
    this.catalog = catalog || {};
    this.#emitState();
  }

  snapshot() {
    return clone(this.state);
  }

  #processDocument(root) {
    const queue = [root];
    const visited = new Set();

    while (queue.length > 0) {
      const value = queue.shift();
      if (!value || typeof value !== 'object' || visited.has(value)) continue;
      visited.add(value);

      if (Array.isArray(value)) {
        queue.push(...value);
        continue;
      }

      if (typeof value.type === 'string' && value.type.startsWith('GREMessageType_')) {
        this.#handleGreMessage(value);
      }
      if (value.type === 'ClientMessageType_MulliganResp' && !this.state.turn.number) {
        const decision = value.mulliganResp?.decision;
        const key = [value.gameStateId, value.respId, decision].join(':');
        if (!this.mulliganResponses.has(key) && this.keptAfter === null) {
          this.mulliganResponses.add(key);
          if (decision === 'MulliganOption_Mulligan') this.redraws++;
          if (decision === 'MulliganOption_AcceptHand') this.keptAfter = this.redraws;
        }
      }
      if (value.type === 'ClientMessageType_DeclareAttackersResp') {
        this.#handleClientMessage(value);
      }

      for (const [key, child] of Object.entries(value)) {
        if (child && typeof child === 'object') {
          queue.push(child);
        } else if (['Payload', 'payload', 'request', 'response'].includes(key)) {
          const parsed = parseMaybeJson(child);
          if (parsed) queue.push(parsed);
        }
      }
    }
  }

  #handleGreMessage(message) {
    if (Array.isArray(message.systemSeatIds)) {
      const seat = message.systemSeatIds.find((seatId) => Number(seatId) > 0);
      if (seat) this.state.localSeatId = Number(seat);
    }

    if (message.type === 'GREMessageType_DeclareBlockersReq' && this.lastStateId != null
        && message.gameStateId === this.lastStateId) {
      this.reviewEvidence.offerBlocks(message.declareBlockersReq?.blockers, this.state, this.lastStateId);
    }
    if (message.type === 'GREMessageType_ConnectResp') {
      const response = message.connectResp || message;
      const nextMatchId = response.matchId || response.matchID;
      if (nextMatchId && this.state.matchId && nextMatchId !== this.state.matchId) {
        this.#clearGameState({ connected: true, localSeatId: this.state.localSeatId });
      }
      this.state.connected = true;
      if (nextMatchId) this.state.matchId = nextMatchId;
      this.#emitState();
      return;
    }

    if (message.type === 'GREMessageType_GameStateMessage' || message.gameStateMessage) {
      this.#applyGameState(message.gameStateMessage || message);
    }
  }

  #handleClientMessage(message) {
    const { selectedAttackers: selected = [], autoDeclare } = message.declareAttackersResp || {};
    const turn = Number(this.state.turn?.number || 0);
    if (!Array.isArray(selected) || (!selected.length && autoDeclare !== true) || !turn || !this.state.matchId || !this.state.localSeatId) return;
    if (this.state.turn?.activeSeatId && Number(this.state.turn.activeSeatId) !== Number(this.state.localSeatId)) return;

    if (!this.pendingCombatChoice || Number(this.pendingCombatChoice.turn) !== turn) {
      this.combatSequence += 1;
      const opponentSeatId = [...this.players.keys()].find((seatId) => Number(seatId) !== Number(this.state.localSeatId))
        || (Number(this.state.localSeatId) === 1 ? 2 : 1);
      this.pendingCombatChoice = {
        id: `${this.state.matchId}:${this.state.gameNumber ?? 1}:combat:${turn}:${this.combatSequence}`,
        turn,
        localSeatId: Number(this.state.localSeatId),
        opponentSeatId: Number(opponentSeatId),
        attackersById: new Map(),
        board: {
          you: this.#combatBoardSnapshot(this.state.localSeatId),
          opponent: this.#combatBoardSnapshot(opponentSeatId)
        }
      };
    }

    // Attack All gives no IDs. Only the following Arena declaration establishes who attacked.
    if (autoDeclare === true) this.pendingCombatChoice.attackersById.clear();
    for (const entry of selected) {
      const instanceId = Number(entry.attackerInstanceId || 0);
      if (!instanceId) continue;
      if (entry.selectedDamageRecipient) {
        this.pendingCombatChoice.attackersById.set(instanceId, this.#cardForObject(this.objects.get(instanceId)));
      } else {
        this.pendingCombatChoice.attackersById.delete(instanceId);
      }
    }

    const choice = {
      id: this.pendingCombatChoice.id,
      turn: this.pendingCombatChoice.turn,
      localSeatId: this.pendingCombatChoice.localSeatId,
      opponentSeatId: this.pendingCombatChoice.opponentSeatId,
      board: clone(this.pendingCombatChoice.board),
      attackers: [...this.pendingCombatChoice.attackersById.values()].filter(Boolean).map(clone)
    };
    this.state.combatChoices = [
      ...this.state.combatChoices.filter((entry) => entry.id !== choice.id),
      choice
    ].slice(-12);
    this.#emitState();
  }

  #combatBoardSnapshot(seatId) {
    const player = this.players.get(Number(seatId)) || {};
    return {
      life: Number.isFinite(Number(player.lifeTotal)) ? Number(player.lifeTotal) : null,
      creatures: this.#cardsInZone('ZoneType_Battlefield')
        .filter((card) => Number(card.controllerSeatId) === Number(seatId))
        .filter((card) => /\bCreature\b/i.test(String(card.typeLine || '')))
    };
  }

  #applyGameState(update) {
    const nextMatchId = update.gameInfo?.matchID || update.gameInfo?.matchId || null;
    const nextGameNumber = update.gameInfo?.gameNumber ?? null;
    const matchChanged = Boolean(this.state.matchId && nextMatchId && this.state.matchId !== nextMatchId);
    const gameChanged = Boolean(
      this.state.gameNumber !== null &&
      nextGameNumber !== null &&
      this.state.gameNumber !== nextGameNumber
    );

    if (matchChanged || gameChanged) {
      this.#clearGameState({ connected: true, localSeatId: this.state.localSeatId });
    }

    const wasInitialized = this.hasInitialGameState;
    this.lastStateId = update.gameStateId;
    const previousTurn = { ...this.state.turn };

    this.state.connected = true;
    // A cancelled targeting/payment prompt restores an earlier full state.
    // The abandoned stack ID may immediately be reused for another object.
    if (update.update === 'GameStateUpdate_Undo') {
      for (const [id, pending] of this.pendingCasts) {
        if (pending.event.stateId <= update.prevGameStateId) continue;
        this.pendingCasts.delete(id);
        this.tokenSpells.delete(id);
        this.objects.delete(id);
        this.objectRoots.delete(id);
        this.abilityParents.delete(id);
      }
      if (update.type === 'GameStateType_Full') this.zones.clear();
    }
    this.#applyGameInfo(update.gameInfo);
    this.#applyPlayers(update.players, wasInitialized);
    this.#reconcileFinalLife(update);
    this.#applyObjects(update.gameObjects, update.type === 'GameStateType_Full');
    // Diffs omit false values, including isTapped after an untap. Use the
    // explicit permanent transition instead of carrying a stale tapped flag.
    for (const a of update.annotations || []) {
      if (![a.type].flat().includes('AnnotationType_TappedUntappedPermanent')) continue;
      const tapped = this.#annotationNumber(a, ['tapped']);
      if (tapped !== 0 && tapped !== 1) continue;
      for (const id of a.affectedIds || []) {
        const obj = this.objects.get(Number(id));
        if (obj) obj.isTapped = obj.tapped = Boolean(tapped);
      }
    }
    this.#applyZones(update.zones, wasInitialized);
    this.#applyTurn(update.turnInfo, previousTurn, wasInitialized);
    if (this.state.turn.phase === 'Combat' && (previousTurn.phase !== 'Combat' ||
        previousTurn.number !== this.state.turn.number ||
        (this.state.turn.step === 'Begin combat' && previousTurn.step !== 'Begin combat'))) this.combatWindow++;
    this.#reconcileCombatChoice(update.gameObjects || []);
    if (previousTurn.step === 'Declare attackers' && this.state.turn.step !== 'Declare attackers') this.pendingCombatChoice = null;
    this.#applyActions(update.actions);
    this.state.reviewEvents = [];
    this.#applyAnnotations(update.annotations || [], update);
    this.#applyDeletedObjects(update.diffDeletedInstanceIds);

    this.hasInitialGameState = true;
    this.#emitState();
  }

  #applyGameInfo(gameInfo) {
    if (!gameInfo) return;
    const nextMatchId = gameInfo.matchID || gameInfo.matchId || this.state.matchId;
    if (nextMatchId && nextMatchId !== this.state.matchId) this.state.complete = false;
    this.state.matchId = nextMatchId;
    this.state.gameNumber = gameInfo.gameNumber ?? this.state.gameNumber;
    this.state.stage = gameInfo.stage || this.state.stage;

    if (Array.isArray(gameInfo.results) && gameInfo.results.length > 0) {
      const result = gameInfo.results.at(-1);
      const winner = result.winningTeamId || result.winningSeatId;
      if (winner) {
        this.state.complete = true;
        this.state.result = {
          winnerSeatId: Number(winner),
          won: Number(winner) === this.state.localSeatId,
          reason: enumLabel(result.reason, 'ResultReason_', 'Result recorded')
        };
        this.state.availableActions = [];
        this.#addEvent({
          kind: 'result',
          title: Number(winner) === this.state.localSeatId ? 'Game won' : 'Game finished',
          detail: enumLabel(result.reason, 'ResultReason_', 'Result recorded')
        });
      }
    }
  }

  #reconcileFinalLife(update) {
    // Arena can omit a zero life total from the terminal player patch.
    // Require the explicit loss reason and a matching life delta.
    if (this.state.complete && this.state.result?.reason === 'Game') {
      for (const loss of update.persistentAnnotations || []) {
        if (![loss.type].flat().includes('AnnotationType_LossOfGame')
            || this.#annotationString(loss, ['reason']) !== 'SBA_LifeTotal') continue;
        const seat = Number(loss.affectedIds?.[0]);
        const patch = update.players?.find(p => Number(p.systemSeatNumber || p.seatId) === seat);
        const player = this.players.get(seat);
        if (!patch || patch.lifeTotal != null || !(player?.lifeTotal > 0) || seat === this.state.result.winnerSeatId) continue;
        const changes = (update.annotations || []).filter(a => [a.type].flat().includes('AnnotationType_ModifiedLife')
          && a.affectedIds?.includes(seat));
        const delta = changes.reduce((sum, a) => sum + (this.#annotationNumber(a, ['life']) ?? NaN), 0);
        if (player.lifeTotal + delta === 0) player.lifeTotal = 0;
      }
    }
  }

  #applyPlayers(players, announceChanges) {
    if (!Array.isArray(players)) return;

    for (const patch of players) {
      const seatId = Number(patch.systemSeatNumber || patch.seatId);
      if (!seatId) continue;
      const previous = this.players.get(seatId) || {};
      const next = { ...previous, ...patch, seatId };
      this.players.set(seatId, next);

      if (
        announceChanges &&
        Number.isFinite(previous.lifeTotal) &&
        Number.isFinite(next.lifeTotal) &&
        previous.lifeTotal !== next.lifeTotal
      ) {
        const delta = next.lifeTotal - previous.lifeTotal;
        this.#addEvent({
          kind: delta > 0 ? 'gain' : 'damage',
          title: `${this.#seatLabel(seatId)} ${delta > 0 ? 'gained' : 'lost'} ${Math.abs(delta)} life`,
          detail: `${previous.lifeTotal} → ${next.lifeTotal}`
        });
      }
    }
  }

  #applyObjects(gameObjects, full = false) {
    if (!Array.isArray(gameObjects)) return;

    for (const patch of gameObjects) {
      const instanceId = Number(patch.instanceId);
      if (!instanceId) continue;
      const previous = this.objects.get(instanceId) || {};
      const next = { ...previous, ...patch, instanceId };
      if (full || patch.isTapped != null || patch.tapped != null) {
        next.isTapped = next.tapped = Boolean(patch.isTapped ?? patch.tapped);
      }
      if (next.type === 'GameObjectType_Ability' && next.parentId) this.abilityParents.set(instanceId, Number(next.parentId));
      if (!this.objectRoots.has(instanceId)) this.objectRoots.set(instanceId, instanceId);
      if (next.grpId) this.seenCardIds.add(Number(next.grpId));
      this.objects.set(instanceId, next);
    }
  }

  #applyDeletedObjects(instanceIds) {
    if (!Array.isArray(instanceIds)) return;
    for (const instanceId of instanceIds) this.objects.delete(Number(instanceId));
  }

  #applyZones(zones, announceChanges) {
    if (!Array.isArray(zones)) return;

    for (const patch of zones) {
      const zoneId = Number(patch.zoneId);
      if (!zoneId) continue;
      const previous = this.zones.get(zoneId) || {};
      const previousIds = new Set(previous.objectInstanceIds || []);
      const next = { ...previous, ...patch, zoneId };
      if (Array.isArray(patch.objectInstanceIds)) {
        next.objectInstanceIds = patch.objectInstanceIds.map(Number);
      } else if ((patch.type === 'ZoneType_Hand' && patch.ownerSeatId) || patch.type === 'ZoneType_Stack') {
        // Arena omits the repeated field on an explicitly empty hand or stack.
        next.objectInstanceIds = [];
      }
      this.zones.set(zoneId, next);

      for (const instanceId of next.objectInstanceIds || []) {
        const object = this.objects.get(instanceId) || { instanceId };
        const oldZoneId = object.zoneId;
        object.zoneId = zoneId;
        this.objects.set(instanceId, object);

        if (announceChanges && oldZoneId && oldZoneId !== zoneId && !previousIds.has(instanceId)) {
          this.#addZoneMove(object, oldZoneId, zoneId);
        }
      }
    }
  }

  #applyTurn(turnInfo, previous, announceChanges) {
    if (!turnInfo) return;
    const next = {
      number: Number(turnInfo.turnNumber ?? previous.number ?? 0),
      phase: PHASE_LABELS[turnInfo.phase] || enumLabel(turnInfo.phase, 'Phase_', previous.phase),
      step: STEP_LABELS[turnInfo.step] || enumLabel(turnInfo.step, 'Step_', ''),
      activeSeatId: Number(turnInfo.activePlayer || turnInfo.activeSeatId || 0) || null,
      prioritySeatId: Number(turnInfo.priorityPlayer || turnInfo.prioritySeatId || 0) || null,
      decisionSeatId: Number(turnInfo.decisionPlayer || turnInfo.decisionSeatId || 0) || null
    };
    this.state.turn = next;

    const phaseChanged = next.phase !== previous.phase || next.step !== previous.step;
    const turnChanged = next.number !== previous.number;
    if (announceChanges && (turnChanged || phaseChanged)) {
      this.#addEvent({
        kind: 'phase',
        title: turnChanged ? `Turn ${next.number}` : (next.step || next.phase),
        detail: `${this.#seatLabel(next.activeSeatId)} · ${next.phase}${next.step ? ` · ${next.step}` : ''}`
      });
    }
  }

  #reconcileCombatChoice(patches) {
    const turn = Number(this.state.turn?.number || 0);
    if (!this.pendingCombatChoice || Number(this.pendingCombatChoice.turn) !== turn) return;
    if (Number(this.state.turn?.activeSeatId || 0) !== Number(this.state.localSeatId || 0)) return;
    const declared = new Set(patches.filter(p => ['AttackState_Declared', 'AttackState_Attacking'].includes(p.attackState))
      .map(p => Number(p.instanceId)));
    const attacking = this.#cardsInZone('ZoneType_Battlefield')
      .filter((card) => Number(card.controllerSeatId) === Number(this.state.localSeatId))
      .filter((card) => declared.has(card.instanceId));
    if (!attacking.length) return;
    for (const card of attacking) this.pendingCombatChoice.attackersById.set(Number(card.instanceId), card);
    const existing = this.state.combatChoices.find((entry) => entry.id === this.pendingCombatChoice.id);
    if (existing) existing.attackers = [...this.pendingCombatChoice.attackersById.values()].filter(Boolean).map(clone);
  }

  #applyActions(actions) {
    if (!Array.isArray(actions)) return;
    const localActions = actions
      .filter((entry) => !this.state.localSeatId || Number(entry.seatId) === this.state.localSeatId)
      .map((entry) => entry.action || entry)
      .map((action) => ({
        type: enumLabel(action.actionType, 'ActionType_', 'Action'),
        instanceId: action.instanceId ? Number(action.instanceId) : null,
        card: action.instanceId ? this.#cardForObject(this.objects.get(Number(action.instanceId))) : null
      }));
    this.state.availableActions = localActions;
  }

  // Only keep compact links involving our own visible cards. Deleted stack
  // objects are still available until this batch has been interpreted.
  #reviewAnnotations(annotations, update) {
    const persistent = update.persistentAnnotations || [];
    const turn = this.state.turn.number;
    const own = (id) => {
      const obj = this.objects.get(id);
      const card = obj?.grpId ? this.#cardForObject(obj) : this.handIdentities.get(this.#stableInstanceId(id));
      if (!card?.grpId || !this.state.localSeatId || card.ownerSeatId !== this.state.localSeatId ||
          (card.controllerSeatId && card.controllerSeatId !== this.state.localSeatId)) return null;
      return { name: card.name, ownerSeatId: card.ownerSeatId, stableId: card.stableId, instanceId: id, grpId: card.grpId, objectType: card.objectType };
    };
    const origin = (id) => {
      const parent = this.abilityParents.get(id) || id;
      const card = this.tokenOrigins.get(parent) || own(parent);
      if (card?.objectType === 'GameObjectType_Card') return card;
      return null;
    };
    const link = (kind, source, target) => {
      if (!source || !target) return;
      this.state.reviewEvents.push({ kind, turn, source, target, stateId: update.gameStateId });
    };
    for (const a of annotations) {
      const from = Number(a.affectorId);
      const types = [a.type].flat();
      for (const rawId of a.affectedIds || []) {
        const id = Number(rawId);
        if (types.includes('AnnotationType_TokenCreated')) {
          const creator = origin(from);
          if (creator) this.tokenOrigins.set(id, creator);
          link('token', creator, own(id));
        }
        if (!types.includes('AnnotationType_ZoneTransfer')) continue;
        const category = this.#annotationString(a, ['category']);
        if (category === 'PlayLand') link('land', own(id), own(id));
        if (category === 'Draw') {
          const creator = origin(from);
          const drawn = own(id);
          if (creator && drawn) this.state.reviewEvents.push({ kind: 'draw', turn, source: creator,
            target: drawn, activationId: from, stateId: update.gameStateId });
        }
        if (category === 'Return' && this.zones.get(this.#annotationNumber(a, ['zone_dest']))?.type === 'ZoneType_Hand') {
          link('return', origin(from), own(id));
        }
      }
    }
    this.#recoverSpellTokens(update, annotations, own, link);
    this.reviewEvidence.capture(update, this.state, {
      own, origin, zoneOwner: id => this.zones.get(id)?.ownerSeatId,
      zone: id => this.zones.get(id)?.type,
      number: (a, key) => this.#annotationNumber(a, [key]),
      category: a => this.#annotationString(a, ['category']),
      parent: id => this.abilityParents.get(id),
      card: id => this.#cardForObject(this.objects.get(id)),
      visibleToOwner: id => ['Visibility_Private', 'Visibility_Public'].includes(this.objects.get(id)?.visibility),
      battlefield: () => this.#cardsInZone('ZoneType_Battlefield'),
      stack: () => this.#cardsInZone('ZoneType_Stack')
    });
    for (const a of persistent) {
      if (![a.type].flat().includes('AnnotationType_AddAbility')) continue;
      const source = own(Number(a.affectorId));
      if (!source || !/\bgains? double strike\b/i.test(this.catalog[source.grpId]?.rulesText || '')) continue;
      for (const id of a.affectedIds || []) link('doubleStrike', source, own(Number(id)));
    }
  }

  #applyAnnotations(annotations, update) {
    if (!Array.isArray(annotations)) return;
    for (const annotation of annotations) {
      const types = Array.isArray(annotation.type) ? annotation.type : [annotation.type];
      if (!types.includes('AnnotationType_ObjectIdChanged')) continue;
      const originalId = this.#annotationNumber(annotation, ['orig_id']);
      const newId = this.#annotationNumber(annotation, ['new_id']);
      if (!originalId || !newId) continue;
      this.objectRoots.set(originalId, this.#stableInstanceId(originalId));
      this.objectRoots.set(newId, this.#stableInstanceId(originalId));
    }
    this.#applyCasts(annotations, update);
    this.#reviewAnnotations(annotations, update);
    if (this.pendingCasts.size) {
      this.state.reviewEvents = this.state.reviewEvents.filter(link => {
        const pending = this.pendingCasts.get(link.target?.instanceId);
        if (!pending || !['selectionCast', 'millCast'].includes(link.kind)) return true;
        pending.links.push(link);
        return false;
      });
    }
    for (const [index, annotation] of annotations.entries()) {
      const types = Array.isArray(annotation.type) ? annotation.type : [annotation.type];
      if (!types.includes('AnnotationType_DamageDealt')) continue;
      const amount = this.#annotationNumber(annotation, ['damage', 'amount']);
      const sourceId = Number(annotation.affectorId || annotation.sourceId || 0);
      const source = this.#cardForObject(this.objects.get(sourceId));
      const affectedIds = (annotation.affectedIds || []).map(Number).filter(Number.isFinite);
      // Arena may resend a state. Two tokens with identical text in one
      // combat step still have distinct source and annotation IDs.
      const identity = annotation.id ?? (update.gameStateId != null ? [update.gameStateId, index].join('/') : null);
      const eventKey = [this.state.turn.number, identity, sourceId, ...affectedIds, amount].join(':');
      if (identity !== null && this.damageKeys.has(eventKey)) continue;
      if (identity !== null) this.damageKeys.add(eventKey);
      this.#addEvent({
        kind: 'damage',
        stateId: update.gameStateId,
        combatWindow: this.combatWindow,
        combatDamage: this.#annotationNumber(annotation, ['type']) === 1,
        annotationKey: identity !== null ? eventKey : null,
        step: this.state.turn.step,
        tokenCreator: this.tokenOrigins.get(sourceId) || null,
        hitCreature: affectedIds.some(id => /\bCreature\b/i.test(this.#cardForObject(this.objects.get(id))?.typeLine || '')),
        title: amount ? `${amount} damage dealt` : 'Damage dealt',
        detail: source?.name || 'Combat or spell damage',
        amount,
        sourceCard: source,
        affectedIds
      });
    }
  }

  #confirmCast(id) {
    const pending = this.pendingCasts.get(id);
    if (!pending) return;
    this.pendingCasts.delete(id);
    this.#addEvent(pending.event);
    this.state.reviewEvents.push(...pending.links);
  }

  // A missing resolution batch can leave the cast pending. Public tokens
  // still identify the exact stack object AND its card group. Never match
  // by token name or proximity to a cast. Explicit creation takes priority.
  #recoverSpellTokens(update, annotations, own, link) {
    if (!this.tokenSpells.size || update.update === 'GameStateUpdate_Undo') return;
    const explicit = new Set(annotations.filter(a => [a.type].flat().includes('AnnotationType_TokenCreated'))
      .flatMap(a => a.affectedIds || []));
    for (const obj of update.gameObjects || []) {
      const { instanceId: id, parentId } = obj;
      const cast = this.tokenSpells.get(parentId);
      if (!cast || cast.turn !== this.state.turn.number || obj.type !== 'GameObjectType_Token' ||
          obj.objectSourceGrpId !== cast.grpId || obj.controllerSeatId !== this.state.localSeatId ||
          obj.ownerSeatId !== this.state.localSeatId || explicit.has(id) || this.tokenOrigins.has(id) ||
          update.diffDeletedInstanceIds?.includes(id)) continue;
      const board = this.zones.get(obj.zoneId);
      const creator = own(parentId);
      const token = own(id);
      if (board?.type !== 'ZoneType_Battlefield' || creator?.grpId !== cast.grpId ||
          creator.objectType !== 'GameObjectType_Card' || !token) continue;
      const listed = board.objectInstanceIds?.includes(id);
      if (!listed && update.zones?.some(z => z.zoneId === obj.zoneId)) continue;
      this.#confirmCast(parentId);
      this.tokenOrigins.set(id, creator);
      link('token', creator, token);
      // Restore only observed membership when the battlefield diff was
      // skipped. Never reconstruct payments, missing draws or hidden zones.
      if (!listed) (board.objectInstanceIds ||= []).push(id);
      for (const zone of this.zones.values()) {
        if (zone.type === 'ZoneType_Stack' && !update.zones?.some(z => z.zoneId === zone.zoneId)) {
          zone.objectInstanceIds = zone.objectInstanceIds?.filter(value => value !== parentId);
        }
        if (zone.type === 'ZoneType_Hand' && zone.ownerSeatId === this.state.localSeatId && cast.handId) {
          zone.objectInstanceIds = zone.objectInstanceIds?.filter(value => value !== cast.handId);
        }
      }
    }
  }

  #applyCasts(annotations, update) {
    // Casts are announced by zone-transfer annotations. Emitting them as events
    // matters because a cast that is countered within one log batch never
    // appears in any stack snapshot — the annotation is the only trace.
    for (const annotation of annotations) {
      const types = Array.isArray(annotation.type) ? annotation.type : [annotation.type];
      if (!types.includes('AnnotationType_ZoneTransfer')) continue;
      if (this.#annotationString(annotation, ['category']) !== 'CastSpell') continue;
      const castId = (annotation.affectedIds || []).map(Number).find(Number.isFinite);
      if (!castId) continue;
      // The identity comes from the id lineage's root: a card cast by an
      // alternate face gets a fresh stack instance with the face's grpId, and
      // the printed card is what hand and deck evidence know it as. The stack
      // instance may also exist only as a bare zone entry.
      const direct = this.objects.get(castId);
      const rootId = this.#stableInstanceId(castId);
      const rootObject = this.handIdentities.get(rootId) || this.objects.get(rootId);
      const identity = (rootObject?.grpId ? rootObject : null) || (direct?.grpId ? direct : null) || direct || { instanceId: castId };
      const sourceCard = this.#cardForObject(identity);
      // Printed identity follows the root. Casting control belongs to the stack object.
      const controller = Number(direct?.controllerSeatId || sourceCard?.controllerSeatId || sourceCard?.ownerSeatId);
      if (sourceCard && controller) sourceCard.controllerSeatId = controller;
      const faceCard = direct?.grpId && rootObject?.grpId && Number(direct.grpId) !== Number(rootObject.grpId)
        ? this.#cardForObject(direct)
        : null;
      const change = annotations.find(a => [a.type].flat().includes('AnnotationType_ObjectIdChanged') &&
        this.#annotationNumber(a, ['new_id']) === castId);
      const handId = change && this.zones.get(this.#annotationNumber(annotation, ['zone_src']))?.type === 'ZoneType_Hand'
        ? this.#annotationNumber(change, ['orig_id']) : null;
      const spell = faceCard || sourceCard;
      this.tokenSpells.delete(castId);
      if (controller === this.state.localSeatId && spell?.ownerSeatId === this.state.localSeatId && spell.grpId &&
          /\b(Instant|Sorcery)\b/.test(spell.typeLine) && /\bcreate\b.*\btokens?\b/i.test(spell.rulesText)) {
        this.tokenSpells.set(castId, { turn: this.state.turn.number, grpId: spell.grpId, handId });
      }
      const event = {
        kind: 'cast',
        handId,
        stateId: update.gameStateId,
        stackId: castId,
        title: sourceCard?.name ? `${sourceCard.name} cast` : 'A spell was cast',
        detail: faceCard?.name ? `${this.#seatLabel(controller)} · as ${faceCard.name}` : this.#seatLabel(controller),
        sourceCard,
        faceCard
      };
      // Send can precede payment. Wait for the action on this exact
      // stack object. Legacy logs and one-batch casts remain immediate.
      if (update.update === 'GameStateUpdate_Send') this.pendingCasts.set(castId, { event, links: [] });
      else this.#addEvent(event);
    }
    for (const a of annotations) {
      const types = [a.type].flat();
      const action = types.includes('AnnotationType_UserActionTaken');
      if (!action && !types.includes('AnnotationType_ResolutionStart')) continue;
      for (const id of action ? (a.affectedIds || []).map(Number) : [Number(a.affectorId)]) {
        this.#confirmCast(id);
      }
    }
  }

  #stableInstanceId(instanceId) {
    let current = Number(instanceId || 0) || null;
    const visited = new Set();
    while (current && this.objectRoots.has(current) && !visited.has(current)) {
      visited.add(current);
      const next = this.objectRoots.get(current);
      if (!next || next === current) break;
      current = next;
    }
    return current;
  }

  #annotationString(annotation, keys) {
    for (const detail of annotation.details || []) {
      const key = String(detail.key || '').toLowerCase();
      if (keys.some((candidate) => key.includes(candidate))) {
        const value = detail.valueString?.[0];
        if (value !== undefined && value !== null) return String(value);
      }
    }
    return null;
  }

  #annotationNumber(annotation, keys) {
    for (const detail of annotation.details || []) {
      const key = String(detail.key || '').toLowerCase();
      if (keys.some((candidate) => key.includes(candidate))) {
        const value = Number(detail.valueInt32?.[0] ?? detail.valueUint32?.[0] ?? detail.valueString?.[0]);
        if (Number.isFinite(value)) return value;
      }
    }
    return null;
  }

  #addZoneMove(object, fromZoneId, toZoneId) {
    const from = this.zones.get(fromZoneId);
    const to = this.zones.get(toZoneId);
    if (!to) return;
    const card = this.#cardForObject(object);
    const fromLabel = ZONE_LABELS[from?.type] || 'another zone';
    const toLabel = ZONE_LABELS[to.type] || 'another zone';
    this.#addEvent({
      kind: to.type === 'ZoneType_Graveyard' ? 'graveyard' : 'move',
      title: card?.name || 'A card moved',
      detail: `${fromLabel} → ${toLabel}`
    });
  }

  #addEvent(event) {
    const fingerprint = `${event.kind}|${event.title}|${event.detail}|${this.state.turn.number}|${this.state.turn.phase}`;
    if (event.kind !== 'damage' && this.state.events[0]?.fingerprint === fingerprint) return;
    this.state.events.unshift({
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      timestamp: new Date().toISOString(),
      turn: this.state.turn.number,
      fingerprint,
      ...event
    });
    this.state.events = this.state.events.slice(0, this.maxEvents);
  }

  #seatLabel(seatId) {
    if (!seatId) return 'Unknown player';
    return Number(seatId) === this.state.localSeatId ? 'You' : 'Opponent';
  }

  #cardForObject(object) {
    if (!object) return null;
    const grpId = Number(object.grpId || 0);
    const catalogCard = this.catalog[String(grpId)] || {};
    const abilitySourceGrpIds = [...new Set((object.abilityOriginalCardGrpIds || []).map(Number).filter(Number.isFinite))];
    const abilitySourceCards = abilitySourceGrpIds
      .map((sourceGrpId) => ({ grpId: sourceGrpId, ...(this.catalog[String(sourceGrpId)] || {}) }))
      .filter((card) => card.name || card.rulesText);
    const effectiveRulesText = [catalogCard.rulesText, ...abilitySourceCards.map((card) => card.rulesText)]
      .filter(Boolean)
      .join('\n');
    return {
      instanceId: object.instanceId,
      stableId: this.#stableInstanceId(object.instanceId),
      grpId: grpId || null,
      name: catalogCard.name || (grpId ? `Arena card ${grpId}` : 'Unknown card'),
      manaCost: catalogCard.manaCost || '',
      typeLine: catalogCard.typeLine || objectTypeLine(object),
      rulesText: catalogCard.rulesText || '',
      effectiveRulesText,
      abilitySourceCards,
      objectType: object.type || null,
      image: catalogCard.image || null,
      ownerSeatId: Number(object.ownerSeatId || 0) || null,
      controllerSeatId: Number(object.controllerSeatId || 0) || null,
      power: characteristicValue(object.power ?? object.attackPower),
      toughness: characteristicValue(object.toughness ?? object.defense),
      tapped: Boolean(object.isTapped || object.tapped),
      attackState: object.attackState || null,
      blockState: object.blockState || null,
      ...(object.attackInfo && { attackTargetId: Number(object.attackInfo.targetId) }),
      ...(object.blockInfo && { blockingIds: (object.blockInfo.attackerIds || []).map(Number) }),
      zoneId: object.zoneId || null
    };
  }

  #cardsInZone(zoneType, seatId = null) {
    const cards = [];
    for (const zone of this.zones.values()) {
      const ownerSeatId = Number(zone.ownerSeatId || zone.seatId || 0) || null;
      if (zone.type !== zoneType || (seatId && ownerSeatId !== seatId)) continue;
      for (const instanceId of zone.objectInstanceIds || []) {
        cards.push(this.#cardForObject(this.objects.get(Number(instanceId)) || { instanceId }));
      }
    }
    return cards;
  }

  #countZone(zoneType, seatId) {
    return this.#cardsInZone(zoneType, seatId).length;
  }

  #emitState() {
    const localSeat = this.state.localSeatId;
    const opponentSeats = [...this.players.keys()].filter((seatId) => seatId !== localSeat);
    const opponentSeat = opponentSeats[0] || (localSeat === 1 ? 2 : 1);

    this.state.players = [...this.players.values()]
      .map((player) => ({
        seatId: player.seatId,
        label: this.#seatLabel(player.seatId),
        life: player.lifeTotal ?? null,
        maxHandSize: player.maxHandSize ?? null,
        mulligans: player.mulliganCount ?? player.mulligansTaken ?? (player.seatId === localSeat ? this.keptAfter : null)
      }))
      .sort((a, b) => a.seatId - b.seatId);

    this.state.zones = [localSeat, opponentSeat].filter(Boolean).map((seatId) => ({
      seatId,
      label: this.#seatLabel(seatId),
      hand: this.#countZone('ZoneType_Hand', seatId),
      library: this.#countZone('ZoneType_Library', seatId),
      graveyard: this.#countZone('ZoneType_Graveyard', seatId),
      exile: this.#countZone('ZoneType_Exile', seatId)
    }));
    this.state.hand = localSeat ? this.#cardsInZone('ZoneType_Hand', localSeat) : [];
    for (const card of this.state.hand) {
      if (card.grpId && !this.handIdentities.has(card.stableId)) this.handIdentities.set(card.stableId, card);
    }
    this.state.graveyard = localSeat ? this.#cardsInZone('ZoneType_Graveyard', localSeat) : [];
    this.state.exile = localSeat ? this.#cardsInZone('ZoneType_Exile', localSeat) : [];
    this.state.battlefield = this.#cardsInZone('ZoneType_Battlefield');
    this.state.stack = this.#cardsInZone('ZoneType_Stack');
    for (const card of this.state.stack) {
      if (this.pendingCasts.has(card.instanceId)) card.pendingCast = true;
    }

    const known = new Map();
    for (const object of this.objects.values()) {
      const card = this.#cardForObject(object);
      const isCard = !card.objectType || ['GameObjectType_Card', 'GameObjectType_Token'].includes(card.objectType);
      if (card.ownerSeatId === opponentSeat && card.grpId && isCard) known.set(card.grpId, card);
    }
    this.state.knownOpponentCards = [...known.values()];
    const publicZoneTypes = new Set([
      'ZoneType_Battlefield',
      'ZoneType_Exile',
      'ZoneType_Graveyard',
      'ZoneType_Revealed',
      'ZoneType_Stack'
    ]);
    const visibleOpponent = new Map();
    for (const zone of this.zones.values()) {
      if (!publicZoneTypes.has(zone.type)) continue;
      for (const instanceId of zone.objectInstanceIds || []) {
        const card = this.#cardForObject(this.objects.get(Number(instanceId)) || { instanceId });
        const isCard = !card.objectType || card.objectType === 'GameObjectType_Card';
        if (card.ownerSeatId !== opponentSeat || !card.grpId || !isCard) continue;
        visibleOpponent.set(card.stableId || card.instanceId, card);
      }
    }
    this.state.visibleOpponentCards = [...visibleOpponent.values()];
    this.state.lastUpdatedAt = new Date().toISOString();
    this.emit('state', this.snapshot());
  }
}

module.exports = { ArenaLogParser, PHASE_LABELS, STEP_LABELS, ZONE_LABELS };
