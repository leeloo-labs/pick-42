'use strict';

// Shell chrome: status bar, view switching, source menus, corpus dialog, and the render orchestrator.

function renderStatus() {
  const demo = model.sessionMode === 'demo';
  const log = model.arenaLog || {};
  const connected = model.sessionMode === 'live' && log.path && !log.snapshot;
  const gate = model.recommendationGate;
  const loading = model.status.kind === 'loading';
  const problem = model.status.kind === 'error';
  const liveLabel = log.snapshot ? 'Snapshot' : connected ? 'Following Arena' : 'Connect Arena';
  setText('source-log-label', demo ? 'Sample draft' : liveLabel);
  byId('choose-log').title = log.path || 'Arena connection';
  byId('choose-log').classList.toggle('connected', Boolean(connected));
  byId('status-dot').className = 'status-dot ' + model.status.kind;
  const sources = Object.values(model.sources).filter(source => ['bundled', 'import'].includes(source.kind));
  const conflicts = Object.entries(model.sources).filter(([, source]) => source.kind === 'mismatch')
    .map(([key]) => (key === 'seventeenLands' ? '17Lands' : 'Untapped') + ' import does not match this set');
  const summary = [...conflicts, ...sources.map(source => source.label)].join(' · ');
  const rated = gate.coveredByAny + '/' + gate.total + (model.draftFormat === 'pick-two' && model.draft.pack.length > gate.total ? ' nonbasics rated' : ' rated');
  const bySource = gate.bySource || {};
  const single = bySource.seventeenLands && !bySource.untapped ? '17Lands only'
    : bySource.untapped && !bySource.seventeenLands ? 'Untapped only' : '';
  const crossFormat = model.recommendations.some(card => card.metrics.archetype?.available &&
    card.metrics.archetype.crossFormat);
  const sourceInfo = single || (gate.kind === 'partial' ? `17Lands ${bySource.seventeenLands}/${gate.total} · Untapped ${bySource.untapped}/${gate.total}` : '');
  const info = gate.ready ? [rated, sourceInfo, crossFormat && 'Cross-format trophies'].filter(Boolean).join(' · ')
    : gate.total ? gate.message : log.snapshot ? 'Drop Player.log again to refresh' : liveLabel;
  const message = problem || loading ? model.status.message : demo ? 'Sample · Picks follow the recommendation'
    : log.snapshot ? 'Snapshot · ' + info : info;
  setText('status-message', message);
  byId('status-message').title = [message, summary].filter(Boolean).join(' · ');
  const coverage = gate.total ? gate.kind === 'partial' ? 'PARTIAL DATA' : gate.ready ? (demo ? 'SAMPLE' : 'BOTH SOURCES') : 'PAUSED' : '';
  setText('coverage-label', coverage);
  byId('restart-demo').hidden = !demo;
  byId('finish-demo').hidden = !demo || model.demo?.done;
  byId('exit-demo').hidden = !demo;

  const web = document.body.classList.contains('web-shell');
  const mac = /Mac/i.test(navigator.platform);
  const file = mac ? '~/Library/Logs/Wizards Of The Coast/MTGA/Player.log'
    : '%USERPROFILE%\\AppData\\LocalLow\\Wizards Of The Coast\\MTGA\\Player.log';
  const reconnect = web && log.reconnectAvailable && !log.path;
  setText('connect-label', reconnect ? 'Reconnect Player.log' : 'Choose Player.log');
  setText('welcome-title', loading ? 'Checking Arena…' : log.snapshot ? 'Log snapshot loaded'
    : connected ? 'Following Arena' : reconnect ? 'Reconnect to Arena' : web ? 'Connect to Arena' : 'Waiting for Arena');
  setText('welcome-detail', loading ? model.status.message : log.snapshot ? 'Drop Player.log again to refresh your event.'
    : connected && model.draftFormat === 'pick-two' && model.draft.draftId
      ? (model.draft.setCode || '') + ' · Pick Two Draft detected. Waiting for the first pack.'
    : connected ? 'Open a Draft or Sealed event in Arena. Pick 42 will follow the event and load matching ratings automatically.'
    : reconnect ? 'Allow access to your saved Player.log to continue following Arena.'
    : web ? `Drag Player.log here to follow your draft. ${mac ? 'In Finder, press ⇧⌘G and paste this path.' : 'Find the file in your Arena log folder.'}`
    : 'In Arena, turn on Options → Account → Detailed Logs, then restart Arena. Pick 42 checks the standard location automatically.');
  byId('log-help').hidden = !web || Boolean(connected) || loading;
  setText('log-path', file);
  byId('connect-log').hidden = Boolean(connected) || loading;
  byId('sample-options').hidden = Boolean(model.draft.draftId) || loading;
  setText('welcome-count', `Check ratings · ${model.setPrep.builtIns.length} sets included`);
}

function corpusFormatValue(value) {
  const normalized = String(value || '').toLowerCase();
  if (normalized.includes('sealed')) return normalized.includes('traditional') ? 'TraditionalSealed' : 'Sealed';
  if (normalized.includes('quick')) return 'QuickDraft';
  if (normalized.includes('traditional')) return 'TraditionalDraft';
  if (normalized.includes('pick-two') || normalized.includes('picktwo') || normalized.includes('pick two')) return 'PickTwoDraft';
  return 'PremierDraft';
}

function setCorpusEntryMessage(message, kind = '') {
  const node = byId('corpus-entry-message');
  node.textContent = message;
  node.className = `corpus-entry-message ${kind}`;
}

let corpusImportPending = false;
let corpusImportFeedback = null;

function renderCorpusImportStatus() {
  const container = byId('corpus-import-status');
  const button = byId('corpus-import-file');
  const source = model.archetypeCorpus?.source || {};
  const processingMessage = /^Processing 17Lands game data/.test(model.status?.message || '');
  const active = corpusImportPending || processingMessage;
  const importedCount = Number(source.importedCount) || 0;
  const feedback = corpusImportFeedback || (importedCount ? {
    kind: 'success',
    title: 'Imported data ready',
    detail: `${importedCount.toLocaleString()} trophy deck${importedCount === 1 ? '' : 's'} · ${source.label}`
  } : null);

  button.disabled = active;
  button.querySelector('span').textContent = active ? (processingMessage ? 'PROCESSING…' : 'SELECTING FILE…') : 'IMPORT DATA FILE';
  container.hidden = !(active || feedback);
  container.className = `corpus-import-status ${active ? 'loading' : (feedback?.kind || '')}`;
  if (active) {
    setText('corpus-import-status-title', processingMessage ? model.status.message : 'Choose a data file to import');
    setText('corpus-import-status-detail', processingMessage
      ? 'Processing continues if you close this panel or switch views. Keep Pick 42 open.'
      : 'Compressed 17Lands .csv.gz files can be selected directly.');
  } else if (feedback) {
    setText('corpus-import-status-title', feedback.title);
    setText('corpus-import-status-detail', feedback.detail);
  }
}

function seedCorpusForm(context = null) {
  const defaults = context || model.archetypeCorpus?.defaults || {};
  if (defaults.setCode) byId('corpus-set-code').placeholder = defaults.setCode;
  if (context || !byId('corpus-set-code').value) byId('corpus-set-code').value = defaults.setCode || '';
  byId('corpus-format').value = corpusFormatValue(defaults.format);
}

function renderCorpusManager() {
  const corpus = model.archetypeCorpus || {};
  const manualDecks = corpus.manualDecks || [];
  const match = corpus.match || { trophyCount: 0 };
  setText('corpus-library-title', `${manualDecks.length} pasted deck${manualDecks.length === 1 ? '' : 's'}`);
  const matchPill = byId('corpus-match-pill');
  matchPill.textContent = match.trophyCount ? `${match.trophyCount} MATCHING` : 'NO ACTIVE MATCH';
  matchPill.className = `corpus-match-pill ${match.trophyCount ? 'active' : ''}`;

  const list = byId('corpus-manual-list');
  list.replaceChildren();
  for (const deck of [...manualDecks].reverse()) {
    const row = element('article', 'corpus-manual-row');
    const copy = element('div');
    const title = element('div', 'corpus-manual-title');
    title.append(element('strong', '', deck.archetype || 'Unknown archetype'));
    const pips = deckColorPipsElement(deck.colors, deck.splashColors);
    if (pips) title.append(pips);
    copy.append(
      title,
      element('small', '', `${deck.setCode} · ${deck.format} · ${deck.record} · ${deck.total} cards${deck.rank ? ` · ${deck.rank}` : ''}`)
    );
    const remove = element('button');
    remove.type = 'button';
    remove.title = 'Remove pasted deck';
    remove.setAttribute('aria-label', 'Remove pasted deck');
    remove.append(iconElement('trash-2'));
    remove.addEventListener('click', async () => {
      if (!window.confirm(`Remove the ${deck.archetype || deck.setCode} ${deck.record} deck from the local corpus?`)) return;
      await updateFrom(() => window.draftCompanion.removeTrophyDeck(deck.id));
    });
    row.append(copy, remove);
    list.append(row);
  }
  if (!manualDecks.length) list.append(element('p', 'corpus-manual-empty', 'No pasted decks yet. Copy a complete deck from a 17Lands trophy page to begin building the local library.'));
  renderCorpusImportStatus();
  hydrateIcons(list);
}

async function importCorpusDataFile() {
  if (corpusImportPending) return;
  const beforeSource = JSON.stringify(model.archetypeCorpus?.source || {});
  const beforeStatus = JSON.stringify(model.status || {});
  corpusImportPending = true;
  corpusImportFeedback = null;
  renderCorpusImportStatus();
  try {
    const next = await window.draftCompanion.importArchetypeCorpus();
    if (next) {
      model = next;
      render();
    }
    const afterSource = JSON.stringify(model.archetypeCorpus?.source || {});
    const afterStatus = JSON.stringify(model.status || {});
    if (model.status?.kind === 'error' && afterStatus !== beforeStatus) {
      corpusImportFeedback = { kind: 'error', title: 'Import failed', detail: model.status.message };
    } else if (afterSource !== beforeSource) {
      const importedCount = Number(model.archetypeCorpus?.source?.importedCount) || 0;
      corpusImportFeedback = {
        kind: 'success',
        title: 'Import complete',
        detail: `${importedCount.toLocaleString()} trophy deck${importedCount === 1 ? '' : 's'} saved locally · safe to close this panel`
      };
    }
  } catch (error) {
    corpusImportFeedback = { kind: 'error', title: 'Import failed', detail: error.message };
  } finally {
    corpusImportPending = false;
    renderCorpusImportStatus();
  }
}

function openCorpusManager(context = null) {
  const prep = model.setPrep;
  seedCorpusForm(context || (prep ? {
    setCode: prep.displayCode,
    format: prep.format === 'any' ? model.archetypeCorpus?.defaults?.format : prep.format
  } : null));
  renderCorpusManager();
  setCorpusEntryMessage('A complete main deck must contain at least 40 cards.');
  const dialog = byId('corpus-dialog');
  if (!dialog.open) dialog.showModal();
  byId('corpus-deck-text').focus();
}

async function savePastedTrophyDeck() {
  const button = byId('corpus-save');
  button.disabled = true;
  setCorpusEntryMessage('Validating deck…');
  try {
    const next = await window.draftCompanion.addTrophyDeck({
      setCode: byId('corpus-set-code').value,
      format: byId('corpus-format').value,
      record: byId('corpus-record').value,
      eventDate: byId('corpus-event-date').value,
      archetype: byId('corpus-archetype').value,
      rank: byId('corpus-rank').value,
      sourceUrl: byId('corpus-source-url').value,
      deckText: byId('corpus-deck-text').value
    });
    model = next;
    render();
    byId('corpus-record').value = '';
    byId('corpus-archetype').value = '';
    byId('corpus-rank').value = '';
    byId('corpus-source-url').value = '';
    byId('corpus-deck-text').value = '';
    const unsaved = model.persistence?.unsaved?.includes('trophy corpus');
    setCorpusEntryMessage(unsaved ? 'Trophy deck added for this session. Retry the local save before closing.' : 'Trophy deck saved to the local corpus.', unsaved ? 'error' : 'success');
  } catch (error) {
    setCorpusEntryMessage(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

function renderView() {
  const compact = Boolean(model.arena?.compactBuildMode);
  if (compact && activeView !== 'build') {
    activeView = 'build';
  } else if (!compact && activeView === 'build') {
    activeView = 'decks';
  }
  document.body.classList.toggle('build-mode', compact);
  const welcome = activeView === 'draft' && !model.draft.isSealed && !model.draft.pack.length &&
    !model.draft.pool.length && !model.draft.waitingForPack && model.sessionMode !== 'demo';
  byId('welcome').hidden = !welcome;
  document.querySelector('.status-bar').hidden = welcome && model.status.kind !== 'error';
  byId('draft-view').hidden = activeView !== 'draft' || welcome;
  byId('deck-view').hidden = activeView !== 'decks';
  byId('play-view').hidden = activeView !== 'play';
  if (activeView !== 'play') reviewPreview.close();
  byId('build-view').hidden = activeView !== 'build';
  byId('show-draft').classList.toggle('active', activeView === 'draft');
  byId('show-decks').classList.toggle('active', activeView === 'decks');
  byId('show-play').classList.toggle('active', activeView === 'play');
  setText('deck-ready-count', (model.deckBuilds || []).filter((build) => build.available).length);
  setText('play-count', (model.review?.reviews || []).length);
}

let lastCourse = null;
let openedDeck = false;
let lastRound = null;

function render() {
  if (!model) return;
  if (model.selectedBuildId && (model.deckBuilds || []).some((build) => build.id === model.selectedBuildId)) selectedBuildId = model.selectedBuildId;
  const course = [model.sessionMode, model.draft.draftId].join('/');
  if (course !== lastCourse) {
    lastCourse = course;
    openedDeck = false;
    activeView = 'draft';
    selectedBuildId = model.selectedBuildId;
    rankingMode = 'contextual';
    laneMenuOpen = false;
  }
  const round = [course, model.draft.packNumber, model.draft.pickNumber].join('/');
  if (lastRound !== round) {
    lastRound = round;
    selectedName = null;
    pinnedPick = null;
    document.querySelector('.recommendations-panel').scrollTop = 0;
  }
  const complete = model.draft.isSealed || model.demo?.done ||
    (model.draft.pool.length >= 42 && !model.draft.pack.length);
  if (complete && !openedDeck) {
    activeView = 'decks';
    openedDeck = true;
  }
  byId('show-draft').querySelector('.view-button-label').textContent = model.draft.isSealed ? 'POOL' : 'DRAFT';
  if (selectedName && !model.recommendations.some((card) => card.name === selectedName)) selectedName = null;
  renderStatus();
  renderLocalSaveStatus();
  renderDecisionHistory();
  renderSynergies(true);
  renderSourceMenu();
  renderDecision();
  renderLane();
  renderRankingLens();
  renderHero();
  renderRanking();
  renderPool();
  renderCorpusManager();
  renderDeckBuilder();
  renderReview();
  renderBuildOverlay();
  renderView();
  hydrateIcons();
}

const SOURCE_FORMAT_ROWS = [
  ['any', 'Shared ratings (fallback)'],
  ['premier', 'Premier Draft'],
  ['quick', 'Quick Draft'],
  ['traditional', 'Traditional Draft'],
  ['pick-two', 'Pick Two Draft'],
  ['sealed', 'Sealed'],
  ['traditional-sealed', 'Traditional Sealed']
];
let sourceMenuOpen = null;

function relativeTime(timestamp) {
  if (!timestamp) return 'nothing yet this session';
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
}

function renderLogMenu(menu) {
  const arenaLog = model?.arenaLog || {};
  const heading = element('header');
  heading.append(
    element('strong', '', 'ARENA LOG'),
    element('small', '', 'Pick 42 follows this file live to track your Draft and Sealed events and games. Nothing is uploaded.')
  );
  menu.append(heading);

  const state = element('div', 'source-menu-status');
  const dot = element('span', `log-dot ${arenaLog.source === 'standard' ? '' : (arenaLog.source === 'custom' ? 'custom' : 'none')}`);
  const stateTitle = element('strong');
  stateTitle.append(dot, document.createTextNode(
    arenaLog.source === 'standard'
      ? 'Watching the standard Arena location'
      : (arenaLog.source === 'custom' ? 'Watching a custom file' : 'No log file found')
  ));
  state.append(stateTitle);
  if (arenaLog.snapshot) stateTitle.textContent = 'One-time snapshot · drop the file again to refresh';
  if (arenaLog.path) state.append(element('small', '', arenaLog.path));
  state.append(element('small', '', `Last activity: ${relativeTime(arenaLog.lastActivityAt)}`));
  menu.append(state);

  const standardRow = element('button', 'source-menu-row');
  standardRow.type = 'button';
  const standardCopy = element('span', 'source-menu-copy');
  standardCopy.append(
    element('strong', '', 'Use the standard location'),
    element('small', '', arenaLog.standardAvailable ? 'Re-detect and rescan the default Arena log' : 'No log found in the default location yet')
  );
  standardRow.append(standardCopy, element('span', 'source-menu-action', 'RESCAN'));
  standardRow.addEventListener('click', () => {
    sourceMenuOpen = null;
    renderSourceMenu();
    updateFrom(() => window.draftCompanion.useStandardLog());
  });
  if (!document.body.classList.contains('web-shell')) menu.append(standardRow);

  const chooseRow = element('button', 'source-menu-row');
  chooseRow.type = 'button';
  const chooseCopy = element('span', 'source-menu-copy');
  chooseCopy.append(
    element('strong', '', 'Choose a different file…'),
    element('small', '', 'Point Pick 42 at another Player.log')
  );
  chooseRow.append(chooseCopy, element('span', 'source-menu-action', 'BROWSE'));
  chooseRow.addEventListener('click', () => {
    sourceMenuOpen = null;
    renderSourceMenu();
    updateFrom(() => window.draftCompanion.chooseLog());
  });
  menu.append(chooseRow);

  // Finding Player.log is the hardest step of setup: it lives in a hidden
  // folder, and browser file pickers refuse Arena's folder outright. Spell out
  // the working route whenever no log is connected.
  if (!arenaLog.path) {
    const isMac = /Mac/i.test(navigator.platform);
    const isWebShell = document.body.classList.contains('web-shell');
    const logPath = isMac
      ? '~/Library/Logs/Wizards Of The Coast/MTGA/Player.log'
      : '%USERPROFILE%\\AppData\\LocalLow\\Wizards Of The Coast\\MTGA\\Player.log';
    const help = element('div', 'source-menu-help');
    help.append(element('strong', '', 'WHERE IS PLAYER.LOG?'));
    help.append(element('code', 'source-menu-path', logPath));
    if (isWebShell) {
      help.append(element('small', '', isMac
        ? 'The browser’s file picker cannot open this folder (Chrome blocks the Library folder). In Finder press ⇧⌘G, paste the path above, then drag Player.log onto the Pick 42 window.'
        : 'If the picker refuses the AppData folder, open it in Explorer and drag Player.log onto the Pick 42 window.'));
      help.append(element('small', '', 'If a new set has missing names, drag arena-card-catalog.json from the desktop app’s data folder (next to its imports).'));
    } else {
      help.append(element('small', '', isMac
        ? 'The Library folder is hidden: press ⇧⌘G in the file picker and paste the path above.'
        : 'Paste the path above into the file picker’s location bar.'));
    }
    const copyPath = element('button', 'source-menu-copy-path', 'COPY PATH');
    copyPath.type = 'button';
    copyPath.addEventListener('click', async (event) => {
      event.stopPropagation();
      await window.draftCompanion.copySearch(logPath);
      copyPath.textContent = 'COPIED';
      setTimeout(() => { copyPath.textContent = 'COPY PATH'; }, 900);
    });
    help.append(copyPath);
    menu.append(help);
  }

  menu.append(element('small', 'source-menu-note', 'Seeing nothing during a draft? In Arena, enable Options → Account → Detailed Logs, then restart Arena.'));
}

function renderSourceMenu() {
  const menu = byId('source-menu');
  if (!sourceMenuOpen) {
    menu.hidden = true;
    menu.replaceChildren();
    return;
  }
  menu.hidden = false;
  menu.replaceChildren();
  renderLogMenu(menu);
  hydrateIcons(menu);
}

function toggleSourceMenu(source, event) {
  event.stopPropagation();
  sourceMenuOpen = sourceMenuOpen === source ? null : source;
  renderSourceMenu();
}
