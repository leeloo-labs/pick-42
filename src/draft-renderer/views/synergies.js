'use strict';

// Fetch the static card library only when opened. Routine state messages
// carry just the live matches, never the set's full text or game tables.
const synergyFormats = {
  premier: 'Premier Draft', 'pick-two': 'Pick Two', traditional: 'Traditional Draft',
  quick: 'Quick Draft', sealed: 'Sealed', 'traditional-sealed': 'Traditional Sealed', any: 'Unspecified'
};
let synergyData;
let synergyFilter = 'all';
let synergySelection;
let synergyContext;
let lastSynergyState;
let synergyCardMap;
let synergyLoad = 0;

function synergyView() {
  if (model.synergies.set === synergyData.set) return model.synergies;
  // Browsing an unrelated set must not reuse a live event’s card IDs.
  return { live: false, format: 'any', builds: {}, poolIds: [], packIds: [] };
}

function synergyBadge(name, matches) {
  const caution = matches.every(match => match.caution);
  const pair = matches.every(match => match.picks === 2);
  const mixed = !caution && matches.some(match => match.caution);
  const label = caution ? 'CAUTION' : mixed ? 'LINKS' : pair ? 'PACK PAIR' : 'SYNERGY';
  const badge = element('button', 'synergy-link' + (caution ? ' caution' : ''), label + (matches.length > 1 ? ' ×' + matches.length : ''));
  badge.title = matches.map(match => match.title).join(' · ');
  badge.setAttribute('aria-label', 'Inspect interactions for ' + name);
  badge.addEventListener('keydown', event => event.stopPropagation());
  badge.addEventListener('click', event => {
    event.stopPropagation();
    openSynergies('pack', name, matches[0].key);
  });
  return badge;
}

async function loadSynergyData(set) {
  const request = ++synergyLoad;
  const data = await window.draftCompanion.synergyLibrary(set);
  if (request !== synergyLoad) return false;
  synergyData = data;
  synergyCardMap = new Map(data.cards.map(card => [card.id, card]));
  byId('synergy-set').value = set;
  setText('synergy-summary', set + ' · ' + data.cards.length + ' CARDS · ' + data.screened.toLocaleString() + ' PAIRS SCREENED');
  return true;
}

function synergyMessage(text) {
  byId('synergy-status').hidden = !text;
  setText('synergy-status', text);
}

async function openSynergies(filter = 'all', search = '', key = null, set = model.synergies.set) {
  const dialog = byId('synergy-dialog');
  if (!dialog.open) dialog.showModal();
  try {
    if (!byId('synergy-import').disabled) synergyMessage('');
    if (!await loadSynergyData(set)) return;
    synergyFilter = filter;
    synergySelection = key;
    synergyContext = null;
    byId('synergy-search').value = search;
    renderSynergies();
    byId('synergy-list').scrollTop = 0;
    byId('synergy-search').focus();
  } catch (error) { synergyMessage(error.message); }
}

function showReplayEvidence(entry, panel) {
  const report = synergyData.replay;
  if (!report || report.format !== byId('synergy-format').value) return;
  const section = element('section', 'synergy-evidence synergy-timing');
  const head = element('header');
  head.append(element('strong', '', 'Replay timing · ' + synergyFormats[report.format]));
  section.append(head);
  panel.append(section);
  if (!entry.spells) {
    section.append(element('p', '', entry.ids.length > 2 ? 'Three-card sequence · Pair timing only.' :
      'This interaction involves an action that first-cast counts cannot identify.'));
    return;
  }
  const cells = report.pairs[entry.spells.join('-')];
  if (!cells) {
    section.append(element('p', '', 'No matching replay counts for this sequence.'));
    return;
  }
  const [a, b] = entry.ids.map((id, i) => {
    const card = synergyCardMap.get(id);
    return card.arenaId === entry.spells[i] ? card.name : (card.omen || card.adventure).name;
  });
  const [earlier, same, later, present, gone, switched] = cells;
  const both = earlier + same + later;
  const checkBoard = ['gone', 'board', 'transfer'].includes(entry.trace);
  const limited = both < 50 || (checkBoard && present < 50);
  head.append(element('span', limited ? 'limited' : '', limited ? 'LIMITED EVIDENCE' : 'HISTORICAL SAMPLE'));
  const fmt = value => value.toLocaleString();
  section.append(element('p', '', fmt(both) + ' games with both spells cast. First recorded casts in each game'));
  const stats = element('div', 'synergy-timing-stats');
  for (const [name, count] of [[a + ' earlier', earlier], ['Same turn', same], [b + ' earlier', later]]) {
    const item = element('div');
    item.append(element('strong', '', fmt(count)), element('span', '', name));
    stats.append(item);
  }
  section.append(stats);
  if (present && checkBoard) {
    let note = '';
    if (entry.trace === 'gone') note = ' It was absent at the end of that turn in ' + fmt(gone) + ' of those games.';
    if (entry.trace === 'transfer') {
      note = ' In ' + fmt(switched) + ' of those games, the card disappeared from that side and newly appeared on the opponent’s side by turn’s end. Snapshots identify card names only.';
    }
    section.append(element('p', '', 'In ' + fmt(present) + ' games with ' + a + ' cast earlier, it was on the player’s side at the end of the turn before ' + b + ' was first cast.' + note));
  }
  section.append(element('small', '', 'Turn summaries omit targets, costs and order within a turn. ' +
    (synergyData.imported.includes('replay') ? 'Local import' : 'Bundled 17Lands replays') + ' · ' +
    fmt(report.games) + ' games · ' + report.firstDate + ' – ' + report.lastDate));
}

function showSynergyEvidence(entry, panel) {
  const format = byId('synergy-format').value;
  const report = synergyData.reports[format];
  const cells = report?.pairs[entry.key];
  const section = element('section', 'synergy-evidence');
  const head = element('header');
  head.append(element('strong', '', '17Lands · ' + synergyFormats[format]));
  section.append(head);
  panel.append(section);
  if (!cells) {
    section.append(element('p', '', entry.ids.length === 3
      ? 'Three-card sequence · Game counts are available for pairs only.'
      : 'Card text only · No matching game sample for this pair and format.'));
    return;
  }

  // Counting order is independent of the order in the explanation.
  const [first, second] = entry.key.split('-').map(id => synergyCardMap.get(Number(id) || id).name);
  const total = cells[0] + cells[2] + cells[4] + cells[6];
  const limited = [0, 2, 4, 6].some(i => cells[i] < 50);
  head.append(element('span', limited ? 'limited' : '', limited ? 'LIMITED EVIDENCE' : 'OBSERVED RESULTS'));
  section.append(element('p', '', total.toLocaleString() + ' games with both cards in the main deck. Seen means in the kept opener or drawn later.'));
  const table = element('table');
  const header = table.createTHead().insertRow();
  for (const column of ['Cards seen', 'Games', 'Wins', 'Win rate']) header.append(element('th', '', column));
  const body = table.createTBody();
  for (const [label, offset] of [['Both', 6], [first + ' only', 2], [second + ' only', 4], ['Neither', 0]]) {
    const row = body.insertRow();
    const n = cells[offset], wins = cells[offset + 1];
    for (const value of [label, n.toLocaleString(), wins.toLocaleString(), n >= 50 ? percent(100 * wins / n) : '—']) {
      row.insertCell().textContent = value;
    }
  }
  section.append(table);
  section.append(element('p', '', 'Rates shown at 50+ games per row. Draws can reflect game length and deck strength. These counts do not establish that the play occurred or caused a win.'));
  section.append(element('small', '', (synergyData.imported.includes(format) ? 'Local import' : 'Bundled sample') + ' · ' +
    report.games.toLocaleString() + ' games · ' + report.firstDate + ' – ' + report.lastDate +
    (report.excludedContender ? ' · ' + report.excludedContender.toLocaleString() + ' Contender games excluded' : '')));
}

function showDraftEvidence(entry, panel) {
  const report = synergyData.draft;
  if (!report || report.format !== byId('synergy-format').value || entry.ids.length !== 2) return;
  const section = element('section', 'synergy-evidence');
  const head = element('header');
  const pickTwo = report.format === 'pick-two';
  head.append(element('strong', '', pickTwo ? '17Lands · Pick Two choices' : '17Lands · Draft choices'));
  section.append(head);
  const [first, second] = entry.ids;
  let limited = false;
  if (pickTwo) {
    const counts = report.together?.[entry.key];
    if (!counts) return;
    const [offers, taken] = counts;
    limited = offers < 50;
    const rate = limited ? '' : ' (' + percent(100 * taken / offers) + ')';
    section.append(element('p', 'synergy-together', offers
      ? 'Drafters took both cards together in ' + taken.toLocaleString() + ' of ' + offers.toLocaleString() +
        (offers === 1 ? ' pack' : ' packs') + ' offering both' + rate + '.'
      : 'No recorded choice offered both cards together.'));
  }
  for (const [a, b] of [[first, second], [second, first]]) {
    const counts = report.pairs[a + '-' + b];
    if (!counts) return;
    const [offers, picks] = counts;
    const card = synergyCardMap.get(b).name;
    const prefix = 'With ' + synergyCardMap.get(a).name + ' in the pool, ';
    if (offers < 50) limited = true;
    const sentence = offers ? 'drafters took ' + card + ' in ' + picks.toLocaleString() + ' of ' + offers.toLocaleString() +
      (offers === 1 ? ' offer' : ' offers') + (offers >= 50 ? ' (' + percent(100 * picks / offers) + ')' : '') + '.'
      : 'there were no recorded offers of ' + card + '.';
    section.append(element('p', '', prefix + sentence));
  }
  if (limited) head.append(element('span', 'limited', 'LIMITED EVIDENCE'));
  const basis = pickTwo
    ? 'Either pick counts when a partner is already in the pool. Each decision counts once. Forced pairs are excluded.'
    : 'Each pick with at least two different cards counts once. A wheeled card can appear again.';
  section.append(element('p', '', basis + ' Pack strength and pick number also affect these rates.'));
  section.append(element('small', '', (synergyData.imported.includes('draft') ? 'Local import' : 'Bundled 17Lands picks') + ' · ' +
    report.decisions.toLocaleString() + ' choices · ' + report.firstDate + ' – ' + report.lastDate +
    (report.excludedDuplicates ? ' · ' + report.excludedDuplicates.toLocaleString() + ' invalid duplicate selections excluded' : '')));
  panel.append(section);
}

function renderSynergyDetail(entry) {
  const panel = byId('synergy-detail');
  panel.replaceChildren();
  if (!entry) {
    panel.append(element('p', 'synergy-empty', 'No matching interactions. Try another card or filter.'));
    return;
  }
  const source = entry.origin === 'pattern' ? 'TEXT PATTERN' : 'CARD INTERACTION';
  const kind = entry.caution ? 'CAUTION' : entry.ids.length === 3 ? 'THREE CARDS' : 'TWO CARDS';
  const label = element('div', 'synergy-kicker' + (entry.caution ? ' caution' : ''), kind + ' · ' + source);
  panel.append(label, element('h2', '', entry.title), element('p', 'synergy-play', entry.detail));
  showReplayEvidence(entry, panel);
  const group = element('div', 'synergy-cards');
  const context = synergyView();
  const deck = context.builds[chosenBuild()?.id];
  for (const id of entry.ids) {
    const card = synergyCardMap.get(id);
    const node = element('section', 'synergy-card');
    const title = element('header');
    title.append(element('strong', '', card.name));
    const mana = manaPipsElement(card.manaCost);
    if (mana) title.append(mana);
    const location = synergyFilter === 'deck' || synergyFilter === 'cuts'
      ? deck?.ids.includes(id) ? 'IN DECK' : 'CUT'
      : context.poolIds.includes(id) ? 'IN POOL' : context.packIds.includes(id) ? 'IN PACK' : '';
    if (location) title.append(element('span', 'synergy-location', location));
    const stats = card.power ? ' · ' + card.power + '/' + card.toughness : '';
    node.append(title, element('small', '', card.typeLine + stats + ' · ' + card.rarity +
      (String(id).startsWith('S') ? ' · Stardates' : String(id).startsWith('W') ? ' · Enchanting Tales' : String(id).startsWith('G') ? ' · Special Guests' : '')));
    if (card.oracleText) node.append(element('p', '', card.oracleText));
    const face = card.omen || card.adventure;
    if (face) {
      const sub = element('header', 'synergy-adventure');
      sub.append(element('strong', '', face.name), manaPipsElement(face.manaCost));
      node.append(sub, element('small', '', face.typeLine), element('p', '', face.oracleText));
    }
    group.append(node);
  }
  panel.append(group);
  showSynergyEvidence(entry, panel);
  showDraftEvidence(entry, panel);
  panel.scrollTop = 0;
}

function renderSynergies(fromSession = false) {
  const count = model.synergies.pack.length || model.synergies.pool.length;
  byId('synergy-count').hidden = !count;
  setText('synergy-count', count ? String(count) : '');
  if (!synergyData || !byId('synergy-dialog').open) return;
  const context = synergyView();
  const deck = context.builds[chosenBuild()?.id];
  const scope = [synergyData.set, context.live, model.draft.draftId, context.format].join('/');
  // Ordinary log and save notifications should leave focus and scroll intact.
  const state = JSON.stringify([scope, context.packIds, context.poolIds, deck]);
  if (fromSession === true && state === lastSynergyState) return;
  lastSynergyState = state;
  const select = byId('synergy-format');
  if (scope !== synergyContext) {
    const formats = Object.keys(synergyData.reports);
    const format = (context.live || formats.includes(context.format)) && Object.hasOwn(synergyFormats, context.format) ? context.format : 'any';
    select.replaceChildren();
    for (const [value, label] of Object.entries(synergyFormats)) {
      if (!formats.includes(value) && value !== format) continue;
      if (value === 'any' && !context.live) continue;
      const option = element('option', '', label);
      option.value = value;
      select.append(option);
    }
    select.value = format && format !== 'any' ? format : context.live ? 'any' : Object.keys(synergyData.reports)[0];
    select.disabled = context.live || select.options.length === 1;
    synergyContext = scope;
  }
  for (const kind of ['replay', 'draft']) {
    const button = byId('synergy-' + kind);
    button.hidden = synergyData[kind]?.format !== select.value;
    if (!button.hidden) button.title = synergyData.set + ' ' + synergyFormats[select.value] + ' · 17Lands ' + kind + ' CSV or CSV.gz';
  }
  const filters = [
    ['all', 'Library', null],
    ...(context.live ? [['pack', 'Pack', context.pack], ['pool', 'Pool', context.pool]] : []),
    ...(deck ? [['deck', 'Deck', deck.deck], ['cuts', 'With cuts', deck.cuts]] : []),
    ['caution', 'Cautions', synergyData.entries.filter(entry => entry.caution).map(entry => entry.key)]
  ].filter(([key]) => key !== 'pack' || !model.draft.isSealed);
  if (!filters.some(([key]) => key === synergyFilter)) synergyFilter = 'all';
  const controls = byId('synergy-filters');
  controls.replaceChildren();
  for (const [key, label, matches] of filters) {
    const button = element('button', '', label);
    button.append(element('span', '', matches?.length ?? synergyData.entries.length));
    button.setAttribute('aria-pressed', String(key === synergyFilter));
    button.addEventListener('click', () => {
      synergyFilter = key;
      synergySelection = null;
      renderSynergies();
      byId('synergy-list').scrollTop = 0;
      byId('synergy-filters').querySelector('[aria-pressed=true]').focus();
    });
    controls.append(button);
  }
  const allowed = filters.find(([key]) => key === synergyFilter)[2];
  const query = normalizedCardName(byId('synergy-search').value);
  const results = synergyData.entries.filter(entry => {
    if (allowed && !allowed.includes(entry.key)) return false;
    if (!query) return true;
    const words = [entry.title, entry.detail, ...entry.ids.flatMap(id => {
      const card = synergyCardMap.get(id);
      return [card.name, card.adventure?.name, card.omen?.name];
    })];
    return normalizedCardName(words.join(' ')).includes(query);
  });
  if (!results.some(entry => entry.key === synergySelection)) synergySelection = results[0]?.key;
  const list = byId('synergy-list');
  const scroll = list.scrollTop;
  list.replaceChildren();
  for (const entry of results) {
    const button = element('button', entry.caution ? 'caution' : '');
    button.append(element('strong', '', (entry.caution ? 'Caution · ' : '') + entry.title),
      element('span', '', entry.ids.map(id => synergyCardMap.get(id).name).join(' + ')));
    button.setAttribute('aria-current', String(entry.key === synergySelection));
    button.addEventListener('click', () => {
      list.querySelector('[aria-current=true]')?.setAttribute('aria-current', 'false');
      button.setAttribute('aria-current', 'true');
      synergySelection = entry.key;
      renderSynergyDetail(entry);
    });
    list.append(button);
  }
  list.scrollTop = scroll;
  setText('synergy-results', results.length + (results.length === 1 ? ' interaction' : ' interactions') + ' · Scores unchanged');
  renderSynergyDetail(results.find(entry => entry.key === synergySelection));
}

byId('show-synergies').addEventListener('click', () => {
  const { pack, pool } = model.synergies;
  openSynergies(pack.length ? 'pack' : pool.length ? 'pool' : 'all');
});
byId('synergy-close').addEventListener('click', () => byId('synergy-dialog').close());
byId('synergy-search').addEventListener('input', () => {
  synergySelection = null;
  renderSynergies();
  byId('synergy-list').scrollTop = 0;
});
byId('synergy-format').addEventListener('change', renderSynergies);
byId('synergy-set').addEventListener('change', event => openSynergies('all', '', null, event.target.value));
byId('synergy-import').addEventListener('click', () => importSynergyData('games'));
byId('synergy-replay').addEventListener('click', () => importSynergyData('replay'));
byId('synergy-draft').addEventListener('click', () => importSynergyData('draft'));

async function importSynergyData(kind) {
  const set = synergyData.set;
  const label = kind === 'replay' ? 'replays' : kind === 'draft' ? 'picks' : 'games';
  const busy = value => {
    for (const id of ['synergy-import', 'synergy-replay', 'synergy-draft']) byId(id).disabled = value;
  };
  busy(true);
  synergyMessage('Reading ' + set + ' ' + label + ' locally. You can close this window while it runs.');
  try {
    const result = await window.draftCompanion.importSynergyGames(set, kind);
    if (!result) return synergyMessage('');
    if (synergyData.set === set && await loadSynergyData(set)) {
      if (!synergyView().live) byId('synergy-format').value = result.format;
      renderSynergies();
    }
    synergyMessage((result.rows ?? result.games).toLocaleString() + ' ' + set + ' ' + synergyFormats[result.format] + ' ' + label + ' processed locally.');
  } catch (error) {
    synergyMessage('Import failed. ' + error.message);
  } finally { busy(false); }
}
