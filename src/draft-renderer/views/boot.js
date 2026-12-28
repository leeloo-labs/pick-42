'use strict';

// Event wiring and bootstrap. Loads last; every view is defined by now.

byId('show-decision-history').addEventListener('click', () => { byId('decision-history-dialog').showModal(); renderDecisionHistory(); });
byId('history-close').addEventListener('click', () => byId('decision-history-dialog').close());
byId('history-bookmarks-only').addEventListener('change', renderDecisionHistory);

const openSetPrep = () => {
  renderSetPrep();
  setText('prep-operation-status', '');
  byId('ratings-tools').open = model.setPrep.ratingsStatus === 'none';
  byId('prep-dialog').showModal();
  document.querySelector('.prep-dialog-body').scrollTop = 0;
};
byId('connect-log').addEventListener('click', () => updateFrom(() => window.draftCompanion.chooseLog()));
byId('copy-log').addEventListener('click', () => copyWithFeedback(byId('log-path').textContent, 'copy-log', 'Copy path'));
byId('check-set').addEventListener('click', openSetPrep);
async function openLiveRatings() {
  const { setCode } = model.draft;
  const slot = SOURCE_FORMAT_ROWS.find(([id]) => id === model.draftFormat)?.[0];
  if (setCode && setCode.toLowerCase() !== model.setPrep.setCode) await updateFrom(() => window.draftCompanion.setActiveSet(setCode));
  if (slot && slot !== model.setPrep.format) await updateFrom(() => window.draftCompanion.setPrepFormat(slot));
  openSetPrep();
  byId('ratings-tools').open = true;
}
byId('fix-ratings').addEventListener('click', openLiveRatings);
byId('deck-fix-ratings').addEventListener('click', openLiveRatings);
byId('finish-demo').addEventListener('click', () => updateFrom(() => window.draftCompanion.advanceDemo(true)));
byId('exit-demo').addEventListener('click', () => updateFrom(() => window.draftCompanion.exitDemo()));
byId('data-source').addEventListener('click', () => window.draftCompanion.openLink('publicData'));
byId('data-license').addEventListener('click', () => window.draftCompanion.openLink('dataLicense'));
byId('show-prep').addEventListener('click', openSetPrep);
byId('empty-prep').addEventListener('click', openSetPrep);
byId('prep-close').addEventListener('click', () => byId('prep-dialog').close());
byId('prep-done').addEventListener('click', () => byId('prep-dialog').close());
byId('prep-retry-saves').addEventListener('click', () => byId('retry-local-saves').click());
byId('prep-set').addEventListener('change', () => updateFrom(() => window.draftCompanion.setActiveSet(byId('prep-set').value)));
byId('prep-format').addEventListener('change', () => updateFrom(() => window.draftCompanion.setPrepFormat(byId('prep-format').value)));
byId('prep-refresh-sets').addEventListener('click', () => updateFrom(() => window.draftCompanion.refreshSetCatalog()));
byId('prep-choose-log').addEventListener('click', () => runPrepAction(() => window.draftCompanion.chooseLog()));
byId('prep-add-set-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  setText('prep-set-error', '');
  try {
    model = await window.draftCompanion.setActiveSet(byId('prep-set-code').value.trim());
    byId('prep-set-code').value = '';
    byId('prep-add-set-form').closest('details').open = false;
    render();
  } catch (error) {
    setText('prep-set-error', error.message);
  }
});

byId('retry-local-saves').addEventListener('click', async () => {
  await recipeSaveQueue.retry();
  if (window.draftCompanion.retryLocalSaves) await updateFrom(() => window.draftCompanion.retryLocalSaves());
  renderBuildOverlay();
  renderLocalSaveStatus();
});

document.addEventListener('click', (event) => {
  if (sourceMenuOpen && !byId('source-menu').contains(event.target)) {
    sourceMenuOpen = null;
    renderSourceMenu();
  }
});
byId('ranking-contextual').addEventListener('click', () => {
  rankingMode = 'contextual';
  renderRankingLens();
  renderHero();
  renderRanking();
});
byId('ranking-raw').addEventListener('click', () => {
  rankingMode = 'raw';
  renderRankingLens();
  renderHero();
  renderRanking();
});
byId('lane-summary').addEventListener('click', () => {
  laneMenuOpen = !laneMenuOpen;
  renderLane();
});
for (const option of document.querySelectorAll('[data-lane-mode]')) {
  option.addEventListener('click', () => {
    laneMenuOpen = false;
    updateFrom(() => window.draftCompanion.setLanePreference(option.dataset.laneMode));
  });
}
byId('lane-resume-auto').addEventListener('click', () => {
  laneMenuOpen = false;
  updateFrom(() => window.draftCompanion.setLanePreference('auto'));
});
byId('import-archetypes').addEventListener('click', () => openCorpusManager());
byId('corpus-close').addEventListener('click', () => byId('corpus-dialog').close());
byId('corpus-open-trophies').addEventListener('click', () => window.draftCompanion.openLink('seventeenLandsTrophies'));
byId('corpus-paste').addEventListener('click', async () => {
  const button = byId('corpus-paste');
  button.disabled = true;
  try {
    const result = await window.draftCompanion.readClipboard();
    byId('corpus-deck-text').value = result?.text || '';
    setCorpusEntryMessage(result?.text ? 'Deck list pasted from the clipboard.' : 'The clipboard is empty.', result?.text ? 'success' : 'error');
  } catch {
    setCorpusEntryMessage('Clipboard access was denied. Paste the deck list into the text box.', 'error');
  } finally {
    button.disabled = false;
  }
});
byId('corpus-save').addEventListener('click', savePastedTrophyDeck);
byId('corpus-deck-text').addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') savePastedTrophyDeck();
});
byId('corpus-import-file').addEventListener('click', importCorpusDataFile);
byId('choose-log').addEventListener('click', (event) => toggleSourceMenu('log', event));
byId('restart-demo').addEventListener('click', () => { activeView = 'draft'; openedDeck = false; selectedName = null; updateFrom(() => window.draftCompanion.startDemo()); });
byId('empty-demo').addEventListener('click', () => updateFrom(() => window.draftCompanion.startDemo('premier')));
byId('empty-demo-pick-two').addEventListener('click', () => updateFrom(() => window.draftCompanion.startDemo('pick-two')));
byId('next-demo').addEventListener('click', () => updateFrom(() => window.draftCompanion.advanceDemo()));
byId('sealed-open-decks').addEventListener('click', () => { activeView = 'decks'; renderView(); });
byId('show-draft').addEventListener('click', () => { activeView = 'draft'; renderView(); });
byId('show-decks').addEventListener('click', () => { activeView = 'decks'; renderView(); });
byId('show-play').addEventListener('click', () => { activeView = 'play'; renderView(); });
byId('build-expand').addEventListener('click', () => updateFrom(() => window.draftCompanion.exitBuildMode()));
byId('build-empty-expand').addEventListener('click', () => updateFrom(() => window.draftCompanion.exitBuildMode()));
byId('build-minimize').addEventListener('click', () => window.draftCompanion.minimize());
byId('deck-side-panel-button').addEventListener('click', () => {
  updateFrom(() => window.draftCompanion.enterBuildMode());
});
byId('recipe-mode').addEventListener('change', event => {
  const build = chosenBuild();
  if (!build) return;
  writeRecipe(build, { ...readRecipe(build), mode: event.target.value });
  renderBuildOverlay();
});
byId('recipe-undo-complete').addEventListener('click', undoRecipe);
byId('build-reset').addEventListener('click', () => {
  const build = chosenBuild();
  if (!build) return;
  writeRecipe(build, { mode: currentRecipe(build).mode, done: new Set(), skipped: new Set(), history: [] });
  renderBuildOverlay();
});
byId('recipe-copy').addEventListener('click', () => {
  const build = chosenBuild();
  if (build) copyRecipeSearch(currentRecipe(build).current);
});
byId('recipe-next').addEventListener('click', () => advanceRecipe('done'));
byId('recipe-skip').addEventListener('click', () => advanceRecipe('skipped'));
byId('recipe-undo').addEventListener('click', () => undoRecipe());
byId('preview-copy-name').addEventListener('click', async () => {
  if (!previewedCardName) return;
  await copyWithFeedback(previewedCardName, 'preview-copy-name-label', 'COPY NAME');
});
byId('minimize-button').addEventListener('click', () => window.draftCompanion.minimize());
byId('close-button').addEventListener('click', () => window.draftCompanion.close());
byId('build-close').addEventListener('click', () => window.draftCompanion.close());

window.draftCompanion.onRecipeCommand((command) => {
  if (!model || activeView !== 'build') return;
  const build = chosenBuild();
  if (!build) return;
  if (command === 'copy') copyRecipeSearch(currentRecipe(build).current);
  if (command === 'next') advanceRecipe('done');
  if (command === 'undo') undoRecipe();
});

window.draftCompanion.bootstrap().then((initial) => {
  model = initial;
  render();
  deckBoardResizeObserver = new ResizeObserver(resizeDeckBoardCards);
  deckBoardResizeObserver.observe(byId('deck-columns'));
  window.draftCompanion.onState((next) => { model = next; render(); });
});
