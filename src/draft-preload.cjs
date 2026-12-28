'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('draftCompanion', {
  retryLocalSaves: () => ipcRenderer.invoke('draft:retry-local-saves'),
  decisionDetails: (id) => ipcRenderer.invoke('draft:decision-details', id),
  bookmarkDecision: (id, marked) => ipcRenderer.invoke('draft:bookmark-decision', id, marked),
  exportBackup: (recipes) => ipcRenderer.invoke('draft:export-backup', recipes),
  previewBackup: (text, recipes) => ipcRenderer.invoke('draft:preview-backup', text, recipes),
  restoreBackup: (token, recipes) => ipcRenderer.invoke('draft:restore-backup', token, recipes),
  bootstrap: () => ipcRenderer.invoke('draft:bootstrap'),
  synergyLibrary: set => ipcRenderer.invoke('draft:synergy-library', set),
  importSynergyGames: (set, kind) => ipcRenderer.invoke('draft:import-synergy-games', set, kind),
  importSource: (source, format) => ipcRenderer.invoke('draft:import-source', source, format),
  shareSourceRatings: (source, format, setCode) => ipcRenderer.invoke('draft:share-source-ratings', source, format, setCode),
  importArchetypeCorpus: () => ipcRenderer.invoke('draft:import-archetype-corpus'),
  addTrophyDeck: (value) => ipcRenderer.invoke('draft:add-trophy-deck', value),
  removeTrophyDeck: (deckId) => ipcRenderer.invoke('draft:remove-trophy-deck', deckId),
  readClipboard: () => ipcRenderer.invoke('draft:read-clipboard'),
  chooseLog: () => ipcRenderer.invoke('draft:choose-log'),
  useStandardLog: () => ipcRenderer.invoke('draft:use-standard-log'),
  setLanePreference: (mode) => ipcRenderer.invoke('draft:set-lane-preference', mode),
  setPoolCardExcluded: (cardName, excluded) => ipcRenderer.invoke('draft:set-pool-card-excluded', cardName, excluded),
  setManualRecord: (record) => ipcRenderer.invoke('draft:set-manual-record', record),
  setActiveSet: (setCode) => ipcRenderer.invoke('draft:set-active-set', setCode),
  refreshSetCatalog: () => ipcRenderer.invoke('draft:refresh-set-catalog'),
  retrySetCards: () => ipcRenderer.invoke('draft:retry-set-cards'),
  reviewCard: (id, name) => ipcRenderer.invoke('draft:review-card', id, name),
  setPrepFormat: (format) => ipcRenderer.invoke('draft:set-prep-format', format),
  startDemo: (mode) => ipcRenderer.invoke('draft:start-demo', mode),
  advanceDemo: finish => ipcRenderer.invoke('draft:advance-demo', finish),
  exitDemo: () => ipcRenderer.invoke('draft:exit-demo'),
  pickPairFor: (cardName) => ipcRenderer.invoke('draft:pick-pair-for', cardName),
  selectBuild: (buildId) => ipcRenderer.invoke('draft:select-build', buildId),
  copySearch: (text) => ipcRenderer.invoke('draft:copy-search', text),
  toggleVisualGuide: () => ipcRenderer.invoke('draft:toggle-visual-guide'),
  scanVisualGuide: () => ipcRenderer.invoke('draft:scan-visual-guide'),
  openScreenSettings: () => ipcRenderer.invoke('draft:open-screen-settings'),
  openLink: (key) => ipcRenderer.invoke('draft:open-link', key),
  enterBuildMode: () => ipcRenderer.invoke('draft:enter-build-mode'),
  exitBuildMode: () => ipcRenderer.invoke('draft:exit-build-mode'),
  minimize: () => ipcRenderer.invoke('draft:minimize'),
  close: () => ipcRenderer.invoke('draft:close'),
  onState: (handler) => {
    const listener = (_event, state) => handler(state);
    ipcRenderer.on('draft:state', listener);
    return () => ipcRenderer.removeListener('draft:state', listener);
  },
  onRecipeCommand: (handler) => {
    const listener = (_event, command) => handler(command);
    ipcRenderer.on('draft:recipe-command', listener);
    return () => ipcRenderer.removeListener('draft:recipe-command', listener);
  }
});
