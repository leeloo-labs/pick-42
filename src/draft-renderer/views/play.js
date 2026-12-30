'use strict';

// Play view: post-game reviews, event history, and verdicts.
const reviewPreview = createReviewPreview();

function renderReviewImpactList(id, cards, emptyText, formatter = null) {
  const list = byId(id);
  list.replaceChildren();
  if (!cards?.length) {
    list.append(element('span', 'review-list-empty', emptyText));
    return;
  }
  for (const card of cards) {
    const display = formatter ? formatter(card) : { label: card.label || '', detail: card.detail || '' };
    const row = element('article', `review-impact-row${display.className ? ` ${display.className}` : ''}`);
    const heading = element('div');
    const name = element('strong', '', card.name);
    if (display.icon) {
      const marker = element('span', 'review-impact-marker');
      marker.append(iconElement(display.icon));
      name.prepend(marker);
    }
    heading.append(name, element('span', '', display.label));
    row.append(heading, element('p', '', display.detail));
    list.append(row);
  }
  hydrateIcons(list);
}

function varianceLabel(entry) {
  if (entry?.colorShortage) return 'SHORT ON ' + entry.colorShortage.name.toUpperCase();
  if (!entry || entry.level === 'LOW') return 'STABLE';
  return `${entry.level} · ${String(entry.kind || '').toUpperCase()}`;
}

let expandedEventId = null;
let showAllPastEvents = false;
const PAST_EVENTS_PREVIEW = 8;

function pastEventPill(group, openId) {
  const pill = element('button', `review-past-pill ${group.status} ${openId === group.draftId ? 'open' : ''}`);
  pill.type = 'button';
  if (group.trophy) {
    const icon = element('span', 'review-event-trophy');
    icon.append(iconElement('trophy'));
    pill.append(icon);
  }
  pill.append(element('strong', '', group.name), element('span', '', group.record));
  pill.title = [group.name, group.formatLabel, group.setCode, `${group.games.length} recorded game${group.games.length === 1 ? '' : 's'}`]
    .filter(Boolean).join(' · ');
  pill.addEventListener('click', () => {
    expandedEventId = expandedEventId === group.draftId ? null : group.draftId;
    renderReview();
  });
  return pill;
}

function reviewEventGroupCard(group, displayed, latest) {
  const section = element('div', `review-event-group ${group.status}`);
  const heading = element('div', 'review-event-heading');
  const title = element('div', 'review-event-title');
  if (group.trophy) {
    const icon = element('span', 'review-event-trophy');
    icon.append(iconElement('trophy'));
    title.append(icon);
  }
  title.append(element('strong', '', group.name));
  if (group.formatLabel) title.append(element('small', '', group.formatLabel));
  const record = element('span', `review-event-record ${group.status}`);
  record.textContent = group.trophy
    ? `TROPHY · ${group.record}`
    : (group.status === 'eliminated'
      ? `${group.record} · ENDED`
      : (group.status === 'live' ? `${group.record} · LIVE` : group.record));
  heading.append(title, record);
  const chips = element('div', 'review-event-games');
  if (group.manualRecord) {
    const chip = element('span', 'review-game-chip manual');
    chip.append(
      element('strong', '', `ELSEWHERE · ${group.manualRecord}`),
      element('small', '', 'recorded manually · no game evidence')
    );
    chips.append(chip);
  }
  for (const entry of group.games) {
    const resultClass = entry.won === true ? 'won' : (entry.won === false ? 'lost' : '');
    const chip = element('button', `review-game-chip ${resultClass} ${displayed && entry.id === displayed.id ? 'selected' : ''}`);
    chip.type = 'button';
    const concedeNote = entry.result?.reason === 'Timeout' ? ' · timeout' : entry.earlyConcession ? ' · conceded early' : (/concede/i.test(String(entry.result?.reason || '')) ? ' · concede' : '');
    chip.append(
      element('strong', '', `G${entry.draftGameNumber} · ${entry.won === true ? 'WIN' : (entry.won === false ? 'LOSS' : '—')}`),
      element('small', '', `${entry.turns ? `${entry.turns} turns` : '—'}${concedeNote}`)
    );
    if (entry.completedAt) chip.title = new Date(entry.completedAt).toLocaleString();
    chip.addEventListener('click', () => {
      selectedReviewId = latest && entry.id === latest.id ? null : entry.id;
      renderReview();
    });
    chips.append(chip);
  }
  section.append(heading, chips);
  if (group.isCurrent) section.append(manualRecordControls(group));
  return section;
}

// Games played on another device never reach this machine's log. The steppers
// record their result so the event math stays honest; they add no evidence.
let manualRecordOpenFor = null;
function manualRecordControls(group) {
  const details = element('details', 'review-disclosure');
  details.open = manualRecordOpenFor === group.draftId;
  details.addEventListener('toggle', () => {
    if (details.isConnected) manualRecordOpenFor = details.open ? group.draftId : null;
  });
  details.append(element('summary', '', 'Played elsewhere'));
  const wrap = element('div', 'review-manual-record');

  const stepper = (kind, value) => {
    const cell = element('span', 'review-manual-step');
    const apply = (delta) => updateFrom(() => window.draftCompanion.setManualRecord({
      draftId: group.draftId,
      wins: (group.manualWins || 0) + (kind === 'wins' ? delta : 0),
      losses: (group.manualLosses || 0) + (kind === 'losses' ? delta : 0)
    }));
    const minus = element('button', 'review-manual-button', '−');
    minus.type = 'button';
    minus.setAttribute('aria-label', 'Decrease manual ' + kind);
    minus.disabled = value <= 0;
    minus.addEventListener('click', () => apply(-1));
    const plus = element('button', 'review-manual-button', '+');
    plus.type = 'button';
    plus.setAttribute('aria-label', 'Increase manual ' + kind);
    plus.addEventListener('click', () => apply(1));
    cell.append(minus, element('b', '', `${value} ${kind === 'wins' ? 'W' : 'L'}`), plus);
    return cell;
  };
  wrap.append(stepper('wins', group.manualWins || 0), stepper('losses', group.manualLosses || 0));
  wrap.append(element('small', 'review-manual-note', 'Counts in the record · adds no game evidence'));
  details.append(wrap);
  return details;
}

function renderReviewGameStrip(groups, displayed, latest) {
  const strip = byId('review-game-strip');
  strip.replaceChildren();
  const totalGames = groups.reduce((sum, group) => sum + group.games.length + (group.manualWins || 0) + (group.manualLosses || 0), 0);
  // A current event with no games yet still shows: its card is where a record
  // played on another device gets entered.
  const hidden = totalGames < 1 && !groups.some((group) => group.isCurrent);
  strip.hidden = hidden;
  if (hidden) return;

  const featured = [];
  let past = [];
  for (const group of groups) (group.isCurrent ? featured : past).push(group);
  if (!featured.length && past.length) featured.push(past.shift());

  for (const group of featured) strip.append(reviewEventGroupCard(group, displayed, latest));

  if (past.length) {
    const bar = element('div', 'review-past-events');
    bar.append(element('span', 'review-past-label', `PREVIOUS EVENTS · ${past.length}`));
    const holdsSelection = displayed ? past.find((group) => group.games.some((entry) => entry.id === displayed.id)) : null;
    const openId = expandedEventId || holdsSelection?.draftId || null;
    // The bar shows the newest eight until asked for everything; an open event
    // always stays reachable. Once the history spans more than one set, pills
    // gather under a divider per set, newest set first.
    const collapsed = !showAllPastEvents && past.length > PAST_EVENTS_PREVIEW;
    const visible = collapsed ? past.slice(0, PAST_EVENTS_PREVIEW) : [...past];
    if (collapsed && openId && !visible.some((group) => group.draftId === openId)) {
      const open = past.find((group) => group.draftId === openId);
      if (open) visible.push(open);
    }
    const setCounts = new Map();
    for (const group of past) setCounts.set(group.setCode || '', (setCounts.get(group.setCode || '') || 0) + 1);
    const dividers = [...setCounts.keys()].filter(Boolean).length > 1;
    const buckets = new Map();
    for (const group of visible) {
      const key = group.setCode || '';
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(group);
    }
    // The set being drafted leads; the rest follow by their newest event.
    const activeCode = String(model?.setPrep?.displayCode || '').toUpperCase();
    const orderedBuckets = [...buckets.entries()].sort((left, right) => Number(right[0] === activeCode) - Number(left[0] === activeCode));
    let lead = true;
    for (const [setCode, members] of orderedBuckets) {
      if (dividers) {
        const count = setCounts.get(setCode);
        const divider = element('span', `review-past-divider ${lead ? 'lead' : ''}`, `${setCode || 'OTHER'} · ${count}`);
        divider.title = `${count} event${count === 1 ? '' : 's'} ${setCode ? `in ${setCode}` : 'without a set'}`;
        bar.append(divider);
      }
      lead = false;
      for (const group of members) bar.append(pastEventPill(group, openId));
    }
    if (past.length > PAST_EVENTS_PREVIEW) {
      const toggle = element('button', 'review-past-toggle', collapsed ? `SHOW ALL ${past.length}` : `SHOW NEWEST ${PAST_EVENTS_PREVIEW}`);
      toggle.type = 'button';
      toggle.addEventListener('click', () => {
        showAllPastEvents = !showAllPastEvents;
        renderReview();
      });
      bar.append(toggle);
    }
    strip.append(bar);
    const open = past.find((group) => group.draftId === openId);
    if (open) strip.append(reviewEventGroupCard(open, displayed, latest));
  }
  hydrateIcons(strip);
}

function renderReview() {
  reviewPreview.close();
  const reviewState = model.review || { status: 'off', reviews: [] };
  const reviews = [...(reviewState.reviews || [])]
    .sort((left, right) => String(left.completedAt || '').localeCompare(String(right.completedAt || '')));
  const latest = reviewState.latest;
  if (selectedReviewId && latest && selectedReviewId === latest.id) selectedReviewId = null;
  const selected = selectedReviewId ? reviews.find((entry) => entry.id === selectedReviewId) || null : null;
  if (selectedReviewId && !selected) selectedReviewId = null;
  const review = selected || latest;
  const followingLatest = !selected;
  const recording = followingLatest && review?.status === 'recording';
  const ignored = Boolean(reviewState.lastIgnored) && !recording && followingLatest;
  renderReviewGameStrip(reviewState.eventGroups || [], review, latest);
  const content = byId('review-content');
  byId('review-empty').hidden = Boolean(review);
  content.hidden = !review;

  const pill = byId('review-status-pill');
  pill.className = `review-status-pill ${recording ? 'recording' : (ignored ? 'waiting' : (review ? 'complete' : 'waiting'))}`;
  pill.textContent = recording ? 'RECORDING' : (ignored ? 'IGNORED' : (review ? 'COMPLETE' : 'WAITING'));

  if (!review) {
    document.querySelector('#review-empty h2').textContent = reviewState.armed ? 'Waiting for a game' : 'Reviews use live Arena games';
    document.querySelector('#review-empty p').textContent = reviewState.armed
      ? 'Your report appears when Arena records the result.'
      : 'Connect Player.log to follow a Draft or Sealed event. Earlier games stay out of the review.';
    const sample = model.sessionMode === 'demo';
    setText('review-title', reviewState.armed ? reviewState.message : sample ? 'Sample draft' : 'Game review');
    pill.textContent = reviewState.armed ? 'WAITING' : 'OFF';
    setText('review-subtitle', reviewState.lastIgnored
      ? `${reviewState.lastIgnored.reason} Pick 42 is still waiting for the registered draft deck.`
      : reviewState.armed
        ? 'Keep Pick 42 running while you play. Recording begins when Arena starts the next game.'
      : sample ? 'Draft decisions are available for this sample.' : 'Follow Player.log to record future games.');
    return;
  }

  const result = recording ? 'IN PROGRESS' : (review.won === true ? 'WIN' : (review.won === false ? 'LOSS' : 'COMPLETE'));
  setText('review-title', recording ? `Recording game ${review.gameNumber}` : `${result} · ${review.postGame?.deckName || review.deck?.name || 'Limited deck'}`);
  const playedAt = review.completedAt
    ? new Date(review.completedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : null;
  setText('review-subtitle', recording
    ? 'Evidence is updating live. The final report will use only facts Arena exposes.'
    : (ignored
      ? `${reviewState.lastIgnored.reason} Showing the most recent matching draft game instead.`
      : `${followingLatest || !playedAt ? '' : `Game from ${playedAt} · `}${review.cardsSeenCount} cards were observed across ${review.yourTurnsObserved} of your turns. Hidden opponent cards are excluded.`));
  setText('review-result', result);
  setText('review-turns', review.turns || '—');
  setText('review-seat', review.onPlay === null ? '—' : (review.onPlay ? 'ON THE PLAY' : 'ON THE DRAW'));
  setText('review-mulligans', review.mulligans === null || review.mulligans === undefined ? '—' : review.mulligans);

  const analysis = review.postGame || {};
  const gameShape = analysis.gameShape || {};
  const shapeStat = byId('review-shape-stat');
  setText('review-shape', recording ? 'LIVE' : (gameShape.label || 'UNRATED'));
  shapeStat.className = `review-shape-stat ${recording ? 'live' : (gameShape.tier || 'unrated')}`;
  shapeStat.title = gameShape.detail || '';
  const turningPoint = analysis.turningPoint || {};
  const turningPointCard = byId('review-turning-point-card');
  turningPointCard.hidden = !turningPoint.detected || review.won || analysis.verdict?.title === turningPoint.title;
  if (!turningPointCard.hidden) {
    setText('review-turning-point-label', turningPoint.label || 'TACTICAL EXPOSURE');
    setText('review-turning-point-title', turningPoint.title || 'A tactical exposure changed the game');
    setText('review-turning-point-confidence', turningPoint.confidence || 'HIGH · ACTION AND LETHAL LINE CONFIRMED');
    setText('review-turning-point-summary', turningPoint.summary || 'The recorded combat action directly opened the immediately following lethal line.');
    setText('review-turning-point-action', turningPoint.action || 'Treat this as tactical evidence, not proof that the deck failed.');
  }
  setText('review-moments-title', gameShape.tier === 'controlled' ? gameShape.headline : 'How the game unfolded');
  const moments = [...(analysis.highlights || [])];
  if (review.won && turningPoint.detected && turningPoint.kind !== 'sweep' && (analysis.verdict?.scope !== 'game' || analysis.verdict?.label !== turningPoint.label)) {
    moments.push({ turn: turningPoint.turn, text: turningPoint.summary + ' ' + turningPoint.action });
  }
  moments.sort((a, b) => a.turn - b.turn);
  const grouped = new Map();
  for (const moment of moments) {
    if (!grouped.has(moment.turn)) grouped.set(moment.turn, []);
    grouped.get(moment.turn).push(moment);
  }
  const rows = [...grouped].map(([turn, lines]) => {
    const row = element('li');
    const detail = element('span', '', lines.map(line => line.text).join(' '));
    for (const line of lines.filter(line => line.alternative)) {
      const option = element('span', 'review-alternative', line.alternative);
      option.prepend(element('strong', '', 'Possible sequence · '));
      detail.append(option);
    }
    const finish = lines.find(line => line.attackDamage > 0);
    if (finish) {
      detail.prepend(element('strong', '', finish.attackDamage + '-damage attack · '));
    } else if (lines.some(line => line.recovery)) {
      detail.prepend(element('strong', '', 'Late recovery · '));
    } else if (gameShape.tier === 'controlled' && turn === analysis.defense?.turn) {
      detail.prepend(element('strong', '', 'Life as a resource · '));
    }
    row.append(element('strong', '', 'Turn ' + turn), detail);
    return row;
  });
  byId('review-moments').hidden = !rows.length;
  const more = byId('review-more-moments');
  more.hidden = rows.length <= 6;
  // Keep a single list in turn order when the user expands past a
  // featured midgame swing or possible alternative.
  const groups = [...grouped.values()];
  const swing = groups.findIndex(lines => lines.some(line => line.incomingDamage >= 8));
  const exchange = groups.findIndex(lines => lines.some(line => line.exchange));
  rows.forEach((row, i) => {
    const featured = groups[i].some(line => line.alternative || line.supportCounter);
    if (i < rows.length - 4 && !featured && i !== swing && i !== exchange && rows.length > 6) row.classList.add('review-extra-play');
  });
  more.hidden = !rows.some(row => row.classList.contains('review-extra-play'));
  byId('review-moment-list').replaceChildren(...rows);
  const variance = analysis.variance || {};
  const varianceLevel = String(variance.level || 'LOW').toLowerCase();
  setText('review-variance-title', variance.headline || 'Collecting mana evidence');
  setText('review-variance-summary', variance.summary || 'Waiting for both players to complete turns.');
  const variancePill = byId('review-variance-level');
  const colorIssue = variance.you?.colorShortage && varianceLevel === 'low';
  variancePill.className = 'review-variance-level ' + (colorIssue ? 'moderate' : varianceLevel);
  variancePill.textContent = colorIssue ? 'COLOR SHORTAGE' : String(variance.level || 'LOW').toUpperCase();
  setText('review-you-variance', varianceLabel(variance.you));
  setText('review-you-variance-detail', variance.you?.detail || 'No reliable mana record yet.');
  setText('review-opponent-variance', variance.opponent?.development ? 'SLOW START' : varianceLabel(variance.opponent));
  setText('review-opponent-variance-detail', variance.opponent?.detail || 'No reliable opponent mana record yet.');

  const drawQuality = analysis.drawQuality || {};
  setText('review-iih-summary', drawQuality.summary || 'Waiting for matching 17Lands IIH data.');
  setText('review-iih-note', drawQuality.note || 'IIH is historical correlation, not causal credit.');
  renderReviewImpactList('review-iih-cards', drawQuality.cards, 'No reliable IIH comparison was available.', (card) => {
    const className = String(card.category || '').includes('NOT DRAWN')
      ? 'not-drawn'
      : (String(card.category || '').includes('LIABILITY') ? 'liability' : 'drawn');
    return {
      label: `${card.iih > 0 ? '+' : ''}${Number(card.iih).toFixed(1)}pp IIH`,
      detail: `${card.category} · ${card.quantity ? `${card.quantity} cop${card.quantity === 1 ? 'y' : 'ies'} observed · ` : ''}${Number(card.gamesInHand || 0).toLocaleString()} games in hand`,
      className,
      icon: className === 'not-drawn' ? 'circle-dashed' : (className === 'liability' ? 'triangle-alert' : 'circle-check-big')
    };
  });

  const contributions = analysis.contributions || {};
  const deviation = analysis.buildDeviation || null;
  const buildCard = byId('review-build-card');
  buildCard.hidden = !deviation || !deviation.comparable;
  if (deviation && deviation.comparable) {
    setText('review-build-label', (deviation.modeledName || 'MODEL').toUpperCase());
    const diff = byId('review-build-diff');
    diff.replaceChildren();
    diff.parentElement.hidden = !deviation.differs;
    if (!deviation.differs) {
      setText('review-build-title', 'Matches the modeled build');
      setText('review-build-summary', `The registered 40 is exactly the modeled ${deviation.modeledName} build.`);
    } else {
      const changeCount = deviation.added.reduce((n, c) => n + c.quantity, 0)
        + deviation.basics.reduce((n, c) => n + Math.max(0, c.delta), 0);
      setText('review-build-title', 'Differs from the modeled build');
      setText('review-build-summary', changeCount + ' replacement' + (changeCount === 1 ? '' : 's')
        + ' compared with the ' + (deviation.recovered ? 'closest replayed ' : 'modeled ') + deviation.modeledName + ' build, including lands.');
      for (const entry of deviation.added) diff.append(element('span', 'build-diff-chip added', `+${entry.quantity > 1 ? `${entry.quantity}× ` : ''}${entry.name}`));
      for (const entry of deviation.cut) diff.append(element('span', 'build-diff-chip cut', `−${entry.quantity > 1 ? `${entry.quantity}× ` : ''}${entry.name}`));
      for (const entry of deviation.basics) diff.append(element('span', 'build-diff-chip basics', `${entry.delta > 0 ? '+' : ''}${entry.delta} ${entry.name}`));
    }
  }

  renderReviewImpactList('review-mvp-list', contributions.mvp, contributions.mvpEmpty || 'No evidence-backed MVP yet.');
  byId('review-opponent-impact').hidden = !contributions.opponent?.length;
  renderReviewImpactList('review-opponent-list', contributions.opponent || [], '');
  const featured = new Set((contributions.mvp || []).map(row => row.name));
  const otherDamage = (contributions.damage || []).filter(row => !featured.has(row.name));
  byId('review-other-damage').hidden = !otherDamage.length;
  renderReviewImpactList('review-damage-list', otherDamage, '');
  renderReviewImpactList('review-lvp-list', contributions.lvp, contributions.lvpEmpty || 'No evidence-backed LVP.');
  const verdict = analysis.verdict || {};
  const series = analysis.series || {};
  const verdictCard = byId('review-verdict-card');
  verdictCard.className = `review-card review-verdict-card ${verdict.tone || 'neutral'}`;
  setText('review-verdict-eyebrow', verdict.scope === 'event' ? 'DRAFT WRAP-UP' : (verdict.scope === 'series' ? 'SERIES VERDICT' : 'GAME VERDICT'));
  setText('review-verdict-label', verdict.label || 'PENDING');
  setText('review-verdict-title', verdict.title || 'Verdict pending');
  setText('review-verdict-evidence', verdict.scope === 'event'
    ? (verdict.evidence || 'EVENT COMPLETE')
    : (verdict.scope === 'series' || (verdict.combatLesson && series.games > 1)
      ? `${series.games} GAMES · ${series.record} · SAME DECK VERSION`
      : (recording && series.games ? `GAME IN PROGRESS · ${series.games} PRIOR MATCHING GAME${series.games === 1 ? '' : 'S'}` : '1 GAME · CURRENT DECK VERSION')));
  const recap = byId('review-event-recap');
  recap.hidden = !verdict.recap?.length;
  recap.replaceChildren(...(verdict.recap || []).map(game => {
    const item = element('li');
    const duration = game.turns ? ` · ${game.turns} turns` : '';
    item.append(element('strong', '', `G${game.number} · ${game.result}${duration}`), element('span', '', game.note));
    return item;
  }));
  byId('review-verdict-summary').hidden = verdict.scope === 'event' && !verdict.summary;
  setText('review-verdict-summary', verdict.summary ?? 'Waiting for enough evidence.');
  const verdictDeviation = byId('review-verdict-deviation');
  verdictDeviation.hidden = !verdict.deviation;
  if (verdict.deviation) {
    setText('review-verdict-deviation', `Played with changes to the modeled ${verdict.deviation.modeledName} build: ${verdict.deviation.phrase}`);
  }
  byId('review-verdict-action').hidden = verdict.action === '' || (verdict.scope === 'event' && !verdict.action);
  setText('review-verdict-action', verdict.action ?? 'Keep playing.');
  byId('review-disclaimer').replaceChildren(
    iconElement('shield-check'),
    element('span', '', 'Pick 42 reports observable evidence and does not assign causal credit from one game.')
  );
  linkReviewCards(content, review, reviews);
}
