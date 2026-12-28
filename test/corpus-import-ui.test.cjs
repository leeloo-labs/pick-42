'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function importStatusHarness(model) {
  const buttonLabel = { textContent: '' };
  const nodes = {
    'corpus-import-status': { hidden: true, className: '' },
    'corpus-import-file': { disabled: false, querySelector: () => buttonLabel },
    'corpus-import-status-title': { textContent: '' },
    'corpus-import-status-detail': { textContent: '' }
  };
  const context = vm.createContext({
    model,
    byId: (id) => nodes[id],
    setText: (id, value) => { nodes[id].textContent = value; },
    console
  });
  const source = fs.readFileSync(path.join(__dirname, '../src/draft-renderer/views/shell.js'), 'utf8');
  vm.runInContext(source, context);
  return { context, nodes, buttonLabel };
}

test('corpus import status explains background processing and preserves completion evidence', () => {
  const harness = importStatusHarness({
    status: { kind: 'loading', message: 'Processing 17Lands game data · 400,000 games scanned' },
    archetypeCorpus: { source: { kind: 'empty', importedCount: 0 } }
  });

  vm.runInContext('corpusImportPending = true; renderCorpusImportStatus();', harness.context);
  assert.equal(harness.nodes['corpus-import-file'].disabled, true);
  assert.equal(harness.buttonLabel.textContent, 'PROCESSING…');
  assert.match(harness.nodes['corpus-import-status-title'].textContent, /400,000 games scanned/);
  assert.match(harness.nodes['corpus-import-status-detail'].textContent, /close this panel or switch views/);

  vm.runInContext(`
    corpusImportPending = false;
    model = {
      status: { kind: 'live', message: '200 DFT trophy decks derived' },
      archetypeCorpus: { source: { kind: 'import', importedCount: 200, label: 'trophy-corpus-DFT-premier.json' } }
    };
    renderCorpusImportStatus();
  `, harness.context);
  assert.equal(harness.nodes['corpus-import-status'].hidden, false);
  assert.equal(harness.nodes['corpus-import-status-title'].textContent, 'Imported data ready');
  assert.match(harness.nodes['corpus-import-status-detail'].textContent, /200 trophy decks/);
});
