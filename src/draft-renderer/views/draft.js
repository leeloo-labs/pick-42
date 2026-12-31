'use strict';

// Draft view: current decision, lane, hero, ranking, and pool.

function draftComplete() {
  return !model.draft.isSealed && !model.draft.pack.length && (model.demo?.done || model.draft.pool.length >= 42);
}

function recentPicks() {
  if (model.draft.isSealed || draftComplete()) return [];
  const count = model.draftFormat === 'pick-two' ? 2 : 1;
  return model.draft.pool.slice(-count).map(card => card.name).filter(Boolean);
}

function renderDecision() {
  const sealed = Boolean(model.draft.isSealed);
  const complete = draftComplete();
  const waiting = model.draft.waitingForPack && !complete;
  byId('decision-eyebrow').parentElement.hidden = !(waiting || complete);
  byId('draft-round').hidden = sealed || complete;
  byId('completed-round').hidden = !complete;
  byId('sealed-pool-label').hidden = !sealed;
  setText('decision-eyebrow', sealed ? 'SEALED POOL' : complete ? 'LAST DRAFT' : waiting ? 'LAST PICK' : 'CURRENT DECISION');
  setText('pool-origin-label', sealed ? 'opened' : 'drafted');
  const set = model.setPrep.availableSets.find(entry => entry.displayCode === model.draft.setCode);
  setText('set-name', set?.name || model.draft.setCode || 'Draft');
  setText('pack-number', model.draft.packNumber || '—');
  setText('pick-number', model.draft.pickNumber || '—');
  const format = SOURCE_FORMAT_ROWS.find(([key]) => key === model.draftFormat && key !== 'any');
  setText('format-pill', (format?.[1] || model.draft.format || 'Draft').toUpperCase());
}

function renderLane() {
  const lane = model.draftLane || {};
  const card = byId('lane-card');
  const inferredStatus = lane.automatic?.status || lane.status;
  const visible = !model.draft.isSealed && !draftComplete() && (lane.manual || ['leaning', 'committed'].includes(inferredStatus));
  card.hidden = !visible;
  if (!visible) {
    laneMenuOpen = false;
    return;
  }

  const stayingOpen = lane.mode === 'stay-open';
  const statusLabel = stayingOpen
    ? 'STAYING OPEN'
    : lane.status === 'locked'
      ? 'LOCKED'
      : lane.status === 'committed'
        ? 'COMMITTED'
        : 'LEANING';
  const detail = stayingOpen
    ? `Watching ${lane.label} signals without restricting the pack`
    : lane.mode === 'lock-no-splash'
      ? 'No splash · off-color cards are gated'
      : lane.mode === 'lock-splash'
        ? 'Locked · premium light splashes remain eligible'
        : lane.baseLabel
          ? `Three-color clan · ${lane.evidence.fixing} fixing cards · ${lane.baseLabel} base`
          : lane.status === 'committed'
            ? 'Lane established · contextual ranking now works within it'
            : 'Likely lane · lock it manually when you are ready';
  card.className = `lane-card status-${lane.status || 'open'} mode-${lane.mode || 'auto'} ${laneMenuOpen ? 'menu-open' : ''}`;
  setText('lane-status', statusLabel);
  setText('lane-label', stayingOpen ? 'Signals unlocked' : lane.label);
  setText('lane-detail', detail);
  byId('lane-confidence').hidden = Boolean(lane.manual);
  setText('lane-confidence', `${lane.confidence ?? 0}%`);
  const evidence = lane.evidence;
  byId('lane-confidence').title = evidence?.forcedCards != null
    ? ['Lane confidence from chosen cards and draft stage', evidence.forcedCards + ' forced cards excluded',
      evidence.corpusMatch && Math.round(evidence.trophyWeight * 100) + '% trophy weight'].filter(Boolean).join(' · ')
    : 'Lane confidence from the pool and stage of the draft';
  setIcon(byId('lane-glyph'), lane.status === 'locked' ? 'lock-keyhole' : lane.status === 'committed' ? 'scan-search' : 'unlock');
  setText('lane-lock-name', `Lock in ${lane.baseLabel || lane.label} — no splash`);
  setText('lane-splash-name', `Lock in ${lane.baseLabel || lane.label} — light splash`);
  byId('lane-menu').hidden = !laneMenuOpen;
  byId('lane-summary').setAttribute('aria-expanded', String(laneMenuOpen));
  byId('lane-resume-auto').hidden = !lane.manual;
  for (const option of document.querySelectorAll('[data-lane-mode]')) {
    const active = lane.mode === option.dataset.laneMode;
    option.classList.toggle('active', active);
    option.setAttribute('aria-pressed', String(active));
  }
}

function activeRecommendations() {
  if (!model.recommendationGate.ready) {
    return [...model.recommendations].sort((left, right) => left.packIndex - right.packIndex);
  }
  if (rankingMode === 'raw') {
    return [...model.recommendations].sort((left, right) => (left.rawRank ?? Infinity) - (right.rawRank ?? Infinity));
  }
  return model.recommendations;
}

function chosenCard() {
  if (!model.recommendationGate.ready) return null;
  const cards = activeRecommendations();
  return cards.find((card) => card.eligible)
    || null;
}

function rawReasons(card) {
  if (card.dataScore === null || card.dataScore === undefined) return ['No usable imported in-hand data'];
  const reasons = [];
  if (card.metrics.seventeenLands?.gihWinRate !== null && card.metrics.seventeenLands?.gihWinRate !== undefined) {
    reasons.push(`17L ${percent(card.metrics.seventeenLands.gihWinRate)} ${card.metrics.seventeenLands.winRateBasis || 'GIH'}`);
  }
  if (card.metrics.untapped?.inHandWinRate !== null && card.metrics.untapped?.inHandWinRate !== undefined) {
    const { inHandWinRate, sampleSizeAdjusted } = card.metrics.untapped;
    reasons.push(`Untapped ${percent(inHandWinRate)} in-hand${sampleSizeAdjusted ? ' (adjusted)' : ''}`);
  }
  reasons.push(`${card.metrics.confidence || 0}% sample confidence`);
  if (card.contextualRank !== card.rawRank) reasons.push(`Context moves this to #${card.contextualRank}`);
  return reasons;
}

function renderRankingLens() {
  byId('ranking-lens').hidden = Boolean(model.draft.isSealed);
  const raw = rankingMode === 'raw';
  setText('ranking-lens-title', raw ? 'Raw, in-a-vacuum ranking' : 'Contextual recommendation');
  setText('ranking-lens-detail', raw
    ? 'Confidence-adjusted 17Lands and Untapped results only. Your lane and pool are ignored.'
    : 'Manual lane choice, active pool, curve, synergy, duplicates, and trophy patterns.');
  for (const [id, active] of [['ranking-contextual', !raw], ['ranking-raw', raw]]) {
    byId(id).classList.toggle('active', active);
    byId(id).setAttribute('aria-pressed', String(active));
  }
}

// Prefer a concrete adjustment over repeating a trophy statistic or IIH flag.
function leadReason(card) {
  if (!card.eligible) return card.reasons[0] || card.typeLine;
  if (rankingMode === 'raw') return rawReasons(card)[0];
  if (card.pickOutlook?.fallback) return card.pickOutlook.detail;
  if (card.highlight) return card.highlight.replace(/^([+-][\d.]+) (?:duplicate: )?/, '$1 · ');
  if (card.contextualRank === 1 && card.rawRank > 1) {
    const rawLeader = model.recommendations.find(entry => entry.rawRank === 1);
    if (rawLeader?.duplicate?.sideboard) {
      return `${rawLeader.duplicate.existingCopies} copies of ${rawLeader.name} already in the active pool`;
    }
  }
  const lands = card.metrics.seventeenLands;
  if (card.rawRank === 1 && card.contextualRank === 1 && lands?.gamesInHand && !card.metrics.untapped) {
    return `${lands.gamesInHand.toLocaleString()} observations · ${lands.winRateBasis || 'GIH'}`;
  }
  return card.reasons.find(reason => /^(17L |Untapped )/.test(reason)) || card.typeLine;
}

function renderHero() {
  if (!model.recommendationGate.ready || (model.pickPair && rankingMode === 'contextual')
    || (model.draftFormat === 'pick-two' && model.draft.pack.length === 2)) return;
  const card = chosenCard();
  if (!card) {
    setText('hero-score', '—');
    setText('hero-name', 'Waiting for a draft pack');
    setText('hero-type', 'Arena draft events will appear here.');
    configureImpactFlag(byId('hero-impact-flag'), null);
    configureOutlookFlag(byId('hero-outlook-flag'), null);
    return;
  }
  const rank = rankingMode === 'raw' ? card.rawRank : card.contextualRank;
  const isTop = rank === 1;
  setText('hero-rank-label', isTop ? 'PICK' : '#' + rank);
  setText('hero-kicker', isTop
    ? (rankingMode === 'raw' ? 'TOP RAW CARD' : (card.pickOutlook?.fallback ? 'BEST AVAILABLE FALLBACK' : 'TOP CONTEXTUAL PICK'))
    : (rankingMode === 'raw' ? 'INSPECTING RAW RANK' : 'INSPECTING CONTEXTUAL RANK'));
  setText('hero-score', Number(rankingMode === 'raw' ? card.dataScore : card.score).toFixed(1));
  setText('hero-score-label', rankingMode === 'raw' ? 'RAW SCORE' : 'CONTEXT SCORE');
  setText('hero-name', card.name);
  const heroMana = byId('hero-mana');
  heroMana.replaceChildren();
  const heroPips = manaPipsElement(card.manaCost);
  if (heroPips) heroMana.append(heroPips);
  else heroMana.textContent = '—';
  setText('hero-type', card.typeLine || `Arena ID ${card.grpId}`);
  setText('hero-17', percent(card.metrics.seventeenLands?.gihWinRate));
  setText('hero-17-basis', `${card.metrics.seventeenLands?.winRateBasis || 'GIH'} WR`);
  setText('hero-ut', percent(card.metrics.untapped?.inHandWinRate));
  setText('hero-ut-basis', card.metrics.untapped?.sampleSizeAdjusted ? 'ADJ. IN-HAND WR' : 'IN-HAND WR');
  if (rankingMode === 'raw') {
    setText('hero-adjust-label', 'CONTEXT RANK · SCORE');
    setText('hero-delta', `#${card.contextualRank} · ${card.score.toFixed(1)}`);
    byId('hero-delta').style.color = 'var(--violet)';
  } else {
    setText('hero-adjust-label', 'RAW RANK · SCORE');
    setText('hero-delta', `#${card.rawRank} · ${card.dataScore.toFixed(1)}`);
    byId('hero-delta').style.color = 'var(--cyan)';
  }
  configureImpactFlag(byId('hero-impact-flag'), card);
  configureOutlookFlag(byId('hero-outlook-flag'), card);

  const reasons = byId('hero-reasons');
  reasons.replaceChildren();
  const lead = rankingMode === 'raw' ? `${card.metrics.confidence || 0}% sample confidence` : leadReason(card);
  if (lead) reasons.append(element('span', card.pickOutlook?.fallback && rankingMode === 'contextual' ? 'reason-chip outlook-reason' : 'reason-chip', lead));
  const hasLands = Number.isFinite(card.metrics.seventeenLands?.gihWinRate);
  const hasUntapped = Number.isFinite(card.metrics.untapped?.inHandWinRate);
  byId('hero-card').classList.toggle('single-source', !hasUntapped || !hasLands);
  byId('hero-17').parentElement.hidden = !hasLands;
  byId('hero-ut').parentElement.hidden = !hasUntapped;

}

function showCardDetails(card, row) {
  const details = element('div', 'rank-details');
  const metrics = card.metrics;
  const lands = metrics.seventeenLands;
  const tapped = metrics.untapped;
  const lines = [];
  if (lands?.gihWinRate != null) lines.push(`17Lands · ${percent(lands.gihWinRate)} ${lands.winRateBasis || 'GIH'} WR${lands.gamesInHand ? ' · ' + lands.gamesInHand.toLocaleString() + ' observations' : ''}`);
  if (tapped?.inHandWinRate != null) lines.push(`Untapped · ${percent(tapped.inHandWinRate)} in hand${tapped.sampleSizeAdjusted ? ' · adjusted' : ''}`);
  if (card.pickOutlook?.detail) lines.push(card.pickOutlook.detail);
  if (card.eligible) lines.push(...(rankingMode === 'raw' ? rawReasons(card) : card.reasons).filter(reason => !/^(17L |Untapped )/.test(reason)));
  if (!lines.length) lines.push('No usable rating for this card.');
  for (const line of lines) details.append(element('p', '', line));
  row.append(details);
}

function sourceStat(label, value, className) {
  const stat = element('span', `source-stat ${className}`);
  stat.append(element('b', '', label), document.createTextNode(percent(value)));
  return stat;
}

// Keep setup inputs mounted while live log updates refresh the checklist.
function renderSetPrep() {
  const prep = model.setPrep;
  if (!prep) return;
  const select = byId('prep-set');
  const signature = JSON.stringify(prep.availableSets.map(({ code, name }) => [code, name]));
  if (select.dataset.options !== signature) {
    select.replaceChildren(...prep.availableSets.map((entry) => {
      const option = element('option', '', `${entry.name} (${entry.displayCode})`);
      option.value = entry.code;
      return option;
    }));
    select.dataset.options = signature;
  }
  select.value = prep.setCode;
  byId('prep-format').value = prep.format;
  byId('prep-refresh-sets').disabled = prep.catalogStatus?.kind === 'loading';
  setText('prep-catalog-status', prep.catalogStatus?.message || 'Choose a set, or check for new releases.');
  const formatLabel = SOURCE_FORMAT_ROWS.find(([id]) => id === prep.format)?.[1] || prep.format;
  const included = prep.builtIns.find(set => set.code === prep.setCode)?.formats || [];
  const formats = SOURCE_FORMAT_ROWS.filter(([id]) => included.includes(id)).map(([, name]) => name.replace(' Draft', ''));
  setText('prep-format-help', prep.format === 'any'
    ? 'Shared ratings apply only when the event has no exact ratings.'
    : formats.length ? 'Included for this set · ' + formats.join(', ') : 'Select the event type used for your export.');
  setText('prep-import-target', `Import into ${prep.displayCode} · ${formatLabel}. A personal CSV takes priority in its slot.`);
  const ready = prep.items.slice(0, 2).filter(item => item.ready);
  const bundled = ready.find(item => item.slots.some(slot => slot.format === item.activeFormat && slot.bundled));
  const missing = !ready.length;
  const limited = ready.length === 1 && ready[0].slots.some(slot => slot.format === ready[0].activeFormat && slot.usableCount < slot.matchedCount * 0.9);
  setText('prep-ratings-status', missing ? 'RATINGS NEEDED' : limited ? 'LIMITED DATA' : ready.length === 2 ? 'BOTH SOURCES' : 'ONE SOURCE');
  setText('prep-summary', missing ? `No matching ratings for ${prep.displayCode} · ${formatLabel}. Add a CSV from either source.`
    : ready.map(item => item.detail).join(' · ') + (limited ? '. A larger sample may cover more cards.' : bundled ? '. No import needed.' : '') +
      (prep.format.includes('sealed') ? ' Build coverage is checked against your pool.' : ' Each live pack is checked separately.'));
  const tools = byId('ratings-tools');
  const target = [prep.setCode, prep.format, missing].join('/');
  if (tools.dataset.target !== target) { tools.open = missing; tools.dataset.target = target; }
  tools.querySelector('summary').textContent = missing ? 'Add ratings' : 'Manage personal ratings';
  const log = prep.log?.snapshot ? 'One-time snapshot loaded' : prep.log?.path ? `Following ${prep.log.path}` : 'Choose Player.log to follow a Draft or Sealed event.';
  const names = prep.cardNames?.total ? ` · ${prep.cardNames.resolved}/${prep.cardNames.total} pool card names resolved` : '';
  setText('prep-log-detail', `${log}${names}`);
  const rows = byId('prep-items');
  const optional = byId('optional-items');
  optional.replaceChildren();
  rows.replaceChildren();
  for (const item of prep.items || []) {
    const row = element('div', `set-prep-item ${item.ready ? 'ready' : ''}`);
    const mark = element('span', 'set-prep-mark');
    mark.append(iconElement(item.ready ? 'circle-check' : 'circle-dashed'));
    const copy = element('span', 'set-prep-copy');
    const label = item.id === 'corpus' ? 'Trophy decks · optional' : item.label;
    copy.append(element('b', '', label), element('small', '', item.detail));
    row.append(mark, copy, setPrepAction(item, prep));
    (['corpus', 'images'].includes(item.id) ? optional : rows).append(row);
  }
  hydrateIcons(rows);
  hydrateIcons(optional);
}

async function runPrepAction(action) {
  setText('prep-operation-status', '');
  try {
    const next = await action();
    if (next) { model = next; render(); }
    setText('prep-operation-status', model.status?.message || '');
  } catch (error) {
    setText('prep-operation-status', error.message);
  }
}

function setPrepAction(item, prep) {
  const actions = element('div', 'set-prep-actions');
  const button = (label, onClick, secondary = false) => {
    const control = element('button', `set-prep-action${secondary ? ' secondary' : ''}`, label);
    control.type = 'button';
    control.addEventListener('click', onClick);
    actions.append(control);
    return control;
  };
  if (['seventeenLands', 'untapped'].includes(item.id)) {
    button('IMPORT CSV', () => runPrepAction(() => window.draftCompanion.importSource(item.id, prep.format)));
    const imports = prep.imports?.[item.id] || {};
    if (!imports.any) {
      for (const [format, label] of SOURCE_FORMAT_ROWS) {
        if (format === 'any' || !imports[format]?.count || imports[format].legacy) continue;
        const share = button(`SHARE ${label.toUpperCase()} RATINGS`, () => runPrepAction(() => window.draftCompanion.shareSourceRatings(item.id, format, prep.setCode)), true);
        share.title = `Save a shared copy of ${label} ratings for ${prep.displayCode}. Used only when an event type has no import of its own.`;
      }
    }
    if (item.id === 'seventeenLands' || prep.untappedAvailable) {
      button('GET DATA ↗', () => window.draftCompanion.openLink(item.id === 'seventeenLands' ? 'seventeenLandsCardData' : 'untappedCardData'), true);
    }
  } else if (item.id === 'corpus') {
    button('IMPORT FILE', () => runPrepAction(() => window.draftCompanion.importArchetypeCorpus()));
    button('PASTE DECK', () => openCorpusManager({ setCode: prep.displayCode, format: prep.format }), true);
  } else if (!item.ready) {
    const retry = button('RETRY', () => runPrepAction(() => window.draftCompanion.retrySetCards()));
    retry.disabled = model.scryfall?.kind === 'loading';
  } else {
    actions.append(element('small', 'set-prep-summary', 'LOADED'));
  }
  return actions;
}

function pinButton(card, compact = false) {
  const pinned = pinnedPick === card.packIndex;
  const button = element('button', compact ? 'pin-pick' : 'pair-choice');
  button.type = 'button';
  button.setAttribute('aria-pressed', String(pinned));
  button.title = (pinned ? 'Unpin ' : 'Pin ') + card.name;
  button.setAttribute('aria-label', button.title);
  if (compact) button.textContent = pinned ? 'Unpin' : 'Pin';
  else {
    button.append(element('strong', '', card.name));
    const cost = manaPipsElement(card.manaCost);
    if (cost) button.append(cost);
  }
  button.addEventListener('click', event => {
    event.stopPropagation();
    pinnedPick = pinned ? null : card.packIndex;
    renderRanking();
    document.querySelector('.recommendations-panel').scrollTop = 0;
    byId('pair-board').querySelector(pinned ? '.pair-choice' : '.unpin-pick')?.focus({ preventScroll: true });
  });
  return button;
}

function renderPairs(forced, ready) {
  const host = byId('pair-board');
  host.replaceChildren();
  const options = model.pickPairs || [];
  const includesPin = pair => pair.first.packIndex === pinnedPick || pair.second.packIndex === pinnedPick;
  if (!options.some(includesPin)) pinnedPick = null;
  const active = ready && rankingMode === 'contextual' && options.length;
  host.hidden = !forced && !active;
  if (host.hidden) return null;
  if (forced) {
    host.append(element('strong', '', 'Final two · both join your pool · no lane signal'),
      element('p', '', model.draft.pack.map(card => card.name).join(' + ')));
    return null;
  }

  const pinned = model.recommendations.find(card => card.packIndex === pinnedPick);
  const header = element('div', 'pair-heading');
  header.append(element('strong', '', pinned ? 'Partners for ' + pinned.name : 'Pick two · pair scores'));
  if (pinned) {
    const clear = pinButton(pinned, true);
    clear.classList.add('unpin-pick');
    header.append(clear);
  } else header.append(element('span', '', 'Click a card to pin it'));
  host.append(header);
  const offers = model.passedOffers || [];
  const counts = new Map();
  for (const { color } of offers) counts.set(color, (counts.get(color) || 0) + 1);
  const repeated = [...counts].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]);
  if (repeated.length) {
    const colors = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
    const line = element('div', 'passed-offers', 'Passed at picks 3–6 · 55+ raw · ' + repeated.map(([c, n]) => colors[c] + ' ×' + n).join(' · '));
    line.title = ['Distinct packs with a single-color spell rated 55+ raw at picks 3–6. Two or more packs per color.',
      ...offers.filter(o => counts.get(o.color) >= 2).map(o => 'P' + o.pack + ' pick ' + o.pick + ' · ' + o.name + ' · ' + o.score)
    ].join('\n');
    host.append(line);
  }
  const seen = new Set();
  let best = null;
  for (const pair of options) {
    if (pinned && !includesPin(pair)) continue;
    const cards = [pair.first, pair.second];
    const key = JSON.stringify(cards.map(c => c.name).sort());
    if (seen.has(key)) continue;
    seen.add(key);
    if (pair.second.packIndex === pinnedPick) cards.reverse();
    const row = element('div', best ? 'pair-option' : 'pair-option best-pair');
    best ||= pair;
    const score = element('span', 'pair-total', pair.score.toFixed(1));
    score.title = 'Pair score · average of both pick orders, plus fit';
    row.append(score, pinButton(cards[0]), element('span', 'pair-join', '+'), pinButton(cards[1]));
    const fit = pair.adjustment ? signed(pair.adjustment) + ' pair fit' : '';
    const note = element('small', '', [pair.reason, fit, ...new Set(cards.map(c => c.outlook))].filter(Boolean).join(' · '));
    note.title = 'Individual scores ' + cards.map(c => c.individual.toFixed(1)).join(' + ')
      + ' · average change from taking both ' + pair.conditionalDelta + ' · pair fit ' + pair.adjustment
      + cards.filter(c => c.reason).map(c => '\n' + c.name + ' · ' + c.reason).join('');
    row.append(note);
    host.append(row);
    if (seen.size === 3) break;
  }
  return best;
}

function renderRanking() {
  const list = byId('ranking-list');
  list.replaceChildren();
  const hasCards = model.recommendations.length > 0;
  const onlyCard = model.recommendations.length === 1;
  const ready = model.recommendationGate.ready;
  const forced = model.draftFormat === 'pick-two' && model.draft.pack.length === 2;
  const pair = renderPairs(forced, ready);
  byId('hero-card').hidden = !hasCards || !ready || onlyCard || forced || Boolean(pair);
  list.parentElement.style.scrollPaddingTop = (byId('hero-card').offsetHeight + 14) + 'px';
  byId('coverage-gate').hidden = !hasCards || ready || forced;
  setText('coverage-gate-message', model.recommendationGate.message);
  setText('coverage-gate-count', `${model.recommendationGate.coveredByAny} / ${model.recommendationGate.total} rated`);
  setText('list-title', pair ? 'INDIVIDUAL SCORES' : onlyCard ? 'LAST CARD' : ready ? 'PACK RANKING' : 'PACK CONTENTS');
  setText('list-context', pair ? 'BEFORE EITHER PICK' : ready
    ? (rankingMode === 'raw' ? 'IN A VACUUM' : 'LANE + ACTIVE POOL')
    : 'UNRANKED · MISSING DATA');
  const sealed = Boolean(model.draft.isSealed);
  setText('empty-pack-title', sealed ? 'Sealed pool' : 'Waiting for the next pack');
  if (sealed) setText('empty-pack-detail', model.draft.pool.length ? `${model.draft.pool.length} cards received. Mark cards OUT to exclude them from builds.` : 'Open your Sealed event in Arena to load its pool.');
  const complete = draftComplete();
  if (complete) {
    setText('empty-pack-title', 'Draft complete');
    setText('empty-pack-detail', `${model.draft.pool.length} cards drafted. ${model.arenaLog?.snapshot || model.demo ? 'Compare builds in Decks.' : 'The next draft opens automatically.'}`);
  } else if (!sealed) {
    setText('empty-pack-detail', 'Following Arena. Your next pack will appear here.');
  }
  byId('ranking-lens').hidden = !hasCards || !ready || onlyCard || forced;
  byId('fix-ratings').hidden = model.recommendationGate.kind === 'identity';
  byId('empty-prep').hidden = sealed || complete;
  setText('sealed-open-decks', sealed ? 'View Sealed builds' : 'View decks');
  byId('sealed-open-decks').hidden = !sealed && !complete;
  const waiting = Boolean(model.draft.waitingForPack) && !hasCards && !complete;
  byId('empty-pack').hidden = hasCards || waiting;
  renderSetPrep();
  const waitingPanel = byId('waiting-pack');
  waitingPanel.hidden = !waiting;
  if (waiting) {
    const taken = recentPicks();
    const { packNumber, pickNumber } = model.draft;
    const lastPick = model.draftFormat === 'pick-two' ? 7 : 14;
    setText('waiting-pack-title', taken.length ? `${taken.join(' + ')} added` : 'Pick recorded');
    setText('waiting-pack-detail', pickNumber < lastPick ? `Waiting for pick ${pickNumber + 1}`
      : packNumber < 3 ? `Waiting for pack ${packNumber + 1}` : 'Waiting for the draft pool');
  }
  document.querySelector('.list-heading').hidden = !hasCards || forced;
  if (forced) return;

  activeRecommendations().forEach((card, index) => {
    const impactKind = card.metrics.impactFlag?.kind || '';
    const cardIsLand = /\bLand\b/i.test(card.typeLine || '');
    const paired = pair && [pair.first.packIndex, pair.second.packIndex].includes(card.packIndex);
    const pairRole = paired ? 'in-pair' : '';
    const row = element('article', `rank-row tone-${cardTone(card, cardIsLand)} ${pairRole} ${card.eligible ? '' : 'unranked'} ${!pair && chosenCard()?.name === card.name ? 'selected' : ''} ${impactKind ? `impact-${impactKind}` : ''}`);
    applyDeckManaStyle(row, card, cardIsLand);
    row.tabIndex = 0;
    const hasRank = ready && (rankingMode === 'raw' ? card.dataScore !== null : card.eligible);
    row.append(element('span', 'rank-number', hasRank ? String(index + 1).padStart(2, '0') : '—'));
    const copy = element('div', 'rank-card');
    const title = element('div', 'rank-card-title');
    title.append(element('strong', '', card.name));
    if (rankingMode === 'contextual' && model.synergies?.byCard[card.name]?.length) {
      title.append(synergyBadge(card.name, model.synergies.byCard[card.name]));
    }
    if (card.metrics.impactFlag && (pair || onlyCard || card !== chosenCard())) {
      const flag = element('span', 'impact-flag');
      configureImpactFlag(flag, card, true);
      title.append(flag);
    }
    if (rankingMode === 'contextual' && (card.pickOutlook?.fallback || card.duplicate?.sideboard) && ready) {
      const flag = element('span', 'outlook-flag');
      configureOutlookFlag(flag, card);
      title.append(flag);
    }
    if (pair && card.eligible) title.append(pinButton(card, true));
    const detail = !ready ? card.typeLine : leadReason(card);
    const detailNode = element('span', 'rank-card-detail');
    const detailPips = manaPipsElement(card.manaCost);
    if (detailPips) detailNode.append(detailPips);
    detailNode.append(document.createTextNode(detail || card.typeLine || 'No source row'));
    detailNode.title = detail || '';
    copy.append(title, detailNode);
    row.append(copy);
    const sources = element('div', 'rank-sources');
    const lands = card.metrics.seventeenLands;
    const untapped = card.metrics.untapped;
    if (Number.isFinite(lands?.gihWinRate)) sources.append(sourceStat(lands.winRateBasis || 'GIH', lands.gihWinRate, 'lands'));
    if (Number.isFinite(untapped?.inHandWinRate)) sources.append(sourceStat('UT', untapped.inHandWinRate, 'ut'));
    row.append(sources);
    const scores = element('div', `rank-dual-scores ${card.eligible ? '' : 'unranked-score'}`);
    const contextScore = element('span', `rank-lens-score contextual ${rankingMode === 'contextual' ? 'active' : ''}`);
    contextScore.append(element('small', '', ready && card.eligible ? `CTX #${card.contextualRank}` : 'CTX'), element('strong', '', ready && card.eligible ? card.score.toFixed(1) : '—'));
    const rawScore = element('span', `rank-lens-score raw ${rankingMode === 'raw' ? 'active' : ''}`);
    rawScore.append(element('small', '', ready && card.dataScore !== null ? `RAW #${card.rawRank}` : 'RAW'), element('strong', '', !ready || card.dataScore === null ? '—' : card.dataScore.toFixed(1)));
    scores.append(contextScore, rawScore);
    row.append(scores);
    const expanded = selectedName === card.name;
    row.setAttribute('aria-expanded', String(expanded));
    if (expanded) showCardDetails(card, row);
    const select = () => {
      selectedName = expanded ? null : card.name;
      renderRanking();
      const current = list.children[index];
      current?.focus({ preventScroll: true });
      if (!expanded) current?.scrollIntoView({ block: 'nearest' });
    };
    row.addEventListener('click', select);
    row.addEventListener('keydown', (event) => { if (event.target !== row) return; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(); } });
    list.append(row);
  });
}

function normalizedCardName(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[’‘]/g, "'")
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
}

function poolManaValue(card) {
  const tokens = String(card.manaCost || '').match(/\{([^}]+)\}/g) || [];
  return tokens.reduce((total, token) => {
    const value = token.slice(1, -1);
    if (/^\d+$/.test(value)) return total + Number(value);
    if (/^[XYZ]$/.test(value)) return total;
    return total + 1;
  }, 0);
}

function groupedPoolCards() {
  const groups = new Map();
  for (const original of model.draft.pool) {
    const key = normalizedCardName(original.name);
    const quantity = Math.max(1, Number(original.quantity) || 1);
    const existing = groups.get(key);
    if (existing) existing.quantity += quantity;
    else groups.set(key, { ...enrichedCard(original), quantity, key });
  }
  const arenaOrder = new Map(sortArenaCards([...groups.values()]).map((card, index) => [card.key, index]));
  return [...groups.values()].sort((left, right) => {
    const leftLand = /\bLand\b/i.test(left.typeLine || '');
    const rightLand = /\bLand\b/i.test(right.typeLine || '');
    if (leftLand !== rightLand) return leftLand ? 1 : -1;
    return poolManaValue(left) - poolManaValue(right)
      || (arenaOrder.get(left.key) || 0) - (arenaOrder.get(right.key) || 0)
      || left.name.localeCompare(right.name);
  });
}

function renderPool() {
  const summary = model.poolSummary;
  setText('pool-total', summary.total);
  setText('pool-drafted-total', summary.draftedTotal);
  setText('creature-total', summary.creatures);
  setText('creature-label', summary.creatures === 1 ? 'creature' : 'creatures');
  const latest = recentPicks();
  byId('pool-latest').hidden = !latest.length;
  setText('pool-latest', 'Last pick · ' + latest.join(' + '));
  setText('pool-excluded-total', summary.excludedTotal);

  const pips = byId('color-pips');
  pips.replaceChildren();
  for (const color of ['W', 'U', 'B', 'R', 'G']) {
    pips.append(element('span', `color-pip ${color} ${summary.colors[color] ? '' : 'zero'}`, `${color} ${summary.colors[color]}`));
  }

  const curve = byId('curve-chart');
  curve.replaceChildren();
  const max = Math.max(1, ...Object.values(summary.curve));
  for (const bucket of Object.keys(summary.curve)) {
    const column = element('div', 'curve-column');
    const bar = element('span', 'curve-bar');
    bar.style.height = `${Math.max(2, (summary.curve[bucket] / max) * 27)}px`;
    column.append(element('b', '', summary.curve[bucket]), bar, element('small', '', bucket));
    curve.append(column);
  }

  const pool = byId('pool-list');
  pool.replaceChildren();
  if (!model.draft.pool.length) pool.append(element('span', 'pool-empty', model.draft.isSealed ? 'Your opened pool will appear here.' : 'Your picks will collect here.'));
  const excludedNames = new Set(model.poolPlan?.excludedNames || []);
  for (const card of groupedPoolCards()) {
    const excluded = excludedNames.has(card.key);
    const land = /\bLand\b/i.test(card.typeLine || '');
    const row = element('article', `pool-deck-row tone-${cardTone(card, land)} ${excluded ? 'excluded' : ''}`);
    applyDeckManaStyle(row, card, land);
    const quantity = element('span', 'pool-card-quantity', `${card.quantity}×`);
    const copy = element('span', 'pool-card-copy');
    const poolDetail = element('small', '');
    const poolPips = manaPipsElement(card.manaCost);
    if (poolPips) poolDetail.append(poolPips);
    poolDetail.append(document.createTextNode(card.typeLine || (poolPips ? '' : 'Card')));
    copy.append(element('strong', '', card.name), poolDetail);
    const toggle = element('button', `pool-card-toggle ${excluded ? 'restore' : ''}`);
    toggle.type = 'button';
    toggle.title = excluded ? 'Return this card to the active pool' : 'Exclude this card from recommendations and deck builds';
    toggle.setAttribute('aria-label', (excluded ? 'Restore ' : 'Exclude ') + card.name);
    toggle.setAttribute('aria-pressed', String(excluded));
    toggle.append(iconElement(excluded ? 'eye' : 'eye-off'), element('span', '', excluded ? 'IN' : 'OUT'));
    toggle.addEventListener('click', () => updateFrom(() => window.draftCompanion.setPoolCardExcluded(card.name, !excluded)));
    row.append(quantity, copy, toggle);
    pool.append(row);
  }
  byId('next-demo').hidden = model.sessionMode !== 'demo' || model.demo?.done;
}
