'use strict';

// Match only names in the game's evidence. Looking for every title in a
// set would turn ordinary words in the review into unrelated card links.
function reviewCardMatcher(review, reviews = []) {
  const names = new Map();
  const key = text => text.replace(/[’‘]/g, "'");
  function add(name, label = name) {
    if (typeof name === 'string' && name.trim()) names.set(key(label), name);
  }
  function collect(value) {
    if (!value || typeof value !== 'object') return;
    add(value.name);
    add(value.face);
    add(value.castFaceName);
    for (const item of Object.values(value)) collect(item);
  }
  const games = [review];
  if (['event', 'series'].includes(review.postGame?.verdict?.scope) && review.draftId) {
    games.push(...reviews.filter(game => game.draftId === review.draftId && game.id !== review.id));
  }
  for (const game of games) {
    for (const pile of [game.deck?.cards, game.deck?.lands, game.deck?.cuts]) {
      for (const card of pile || []) add(card.name);
    }
    collect([game.openingHand, game.cardsSeen, game.drawnCards, game.cardsPlayed, game.stranded,
      game.links, game.gameTrajectory, game.combatChoices, game.defenses, game.finalCombat, game.damageEvents,
      game.postGame?.contributions, game.postGame?.drawQuality?.cards, game.postGame?.buildDeviation]);
    for (const link of game.links || []) {
      if (link.kind === 'auraReturn' && link.target?.name) add(link.target.name, link.target.name.split(',')[0]);
      if (link.kind === 'shortfall') {
        for (const name of link.counts || []) add(name);
        add(link.sequence?.land);
      }
    }
  }
  // Labels used in WOE's Role and possible-sequence highlights.
  if (review.setCode?.toUpperCase() === 'WOE') {
    for (const role of ['Wicked', 'Cursed', 'Royal', 'Young Hero', 'Monster', 'Sorcerer']) {
      if (names.has(role)) add(role, role + ' Role');
    }
    if (names.has('Song of Totentanz')) {
      add('Song of Totentanz', 'Song');
      add('Rat');
      add('Rat', 'Rats');
    }
  }
  if (!names.size) return () => [];
  const alternatives = [...names.keys()].sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp('(?<![\\p{L}\\p{N}])(?:' + alternatives.join('|') + ')(?![\\p{L}\\p{N}])', 'gu');
  return text => Array.from(key(text).matchAll(pattern), match => ({
    start: match.index, end: match.index + match[0].length, name: names.get(match[0])
  }));
}

function linkReviewCards(root, review, reviews) {
  const match = reviewCardMatcher(review, reviews);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement.closest('button, summary, svg, .eyebrow, .review-stat-strip, .review-card[hidden]')) nodes.push(node);
  }
  for (const node of nodes) {
    const text = node.data;
    const matches = match(text);
    if (!matches.length) continue;
    const parts = [];
    let offset = 0;
    for (const { start, end, name } of matches) {
      const ref = element('button', 'review-card-ref', text.slice(start, end));
      ref.type = 'button';
      ref.dataset.cardName = name;
      parts.push(text.slice(offset, start), ref);
      offset = end;
    }
    node.replaceWith(...parts, text.slice(offset));
  }
  root.dataset.reviewId = review.id;
}

function createReviewPreview() {
  const content = byId('review-content');
  const preview = byId('review-card-preview');
  let anchor = null;
  let timer;
  function close() {
    clearTimeout(timer);
    anchor?.removeAttribute('aria-describedby');
    anchor = null;
    preview.hidden = true;
    preview.replaceChildren();
  }

  function place() {
    const rect = anchor.getBoundingClientRect();
    const gap = 12;
    const width = preview.offsetWidth;
    const height = preview.offsetHeight;
    const right = innerWidth - rect.right;
    let x = right >= rect.left ? rect.right + gap : rect.left - width - gap;
    let y = (rect.top + rect.bottom - height) / 2;
    if (Math.max(right, rect.left) < width + 2 * gap) {
      x = (rect.left + rect.right - width) / 2;
      y = innerHeight - rect.bottom > rect.top ? rect.bottom + gap : rect.top - height - gap;
    }
    preview.style.left = Math.max(gap, Math.min(x, innerWidth - width - gap)) + 'px';
    preview.style.top = Math.max(gap, Math.min(y, innerHeight - height - gap)) + 'px';
  }

  async function show(ref) {
    if (anchor !== ref || !ref.isConnected) return;
    const name = ref.dataset.cardName;
    ref.setAttribute('aria-describedby', preview.id);
    const fallback = element('div', 'review-card-text');
    fallback.append(element('strong', '', name), element('small', '', 'Loading card…'));
    preview.replaceChildren(fallback);
    preview.hidden = false;
    place();
    const card = await window.draftCompanion.reviewCard(content.dataset.reviewId, name).catch(() => null);
    if (anchor !== ref || !fallback.isConnected) return;
    fallback.replaceChildren(element('strong', '', name));
    if (card?.type) fallback.append(element('small', '', card.type));
    fallback.append(element('p', '', card?.rules || 'Card image unavailable.'));
    place();
    if (!card?.image) return;
    const image = new Image();
    image.alt = name + ' card from Scryfall';
    image.referrerPolicy = 'no-referrer';
    image.onload = () => {
      if (anchor !== ref || !fallback.isConnected) return;
      preview.replaceChildren(image, element('small', '', 'Scryfall' + (card.artist ? ' · Art by ' + card.artist : '')));
      place();
    };
    image.src = card.image;
  }

  function open(ref, delay = 0) {
    if (!ref || ref === anchor) return;
    close();
    anchor = ref;
    timer = setTimeout(() => show(ref), delay);
  }
  content.addEventListener('pointerover', e => {
    if (e.pointerType !== 'touch') open(e.target.closest('.review-card-ref'), 100);
  });
  content.addEventListener('pointerout', e => {
    if (e.pointerType !== 'touch' && e.target === anchor) close();
  });
  content.addEventListener('focusin', e => {
    if (e.target.matches('.review-card-ref:focus-visible')) open(e.target);
  });
  content.addEventListener('focusout', e => { if (e.target === anchor) close(); });
  content.addEventListener('click', e => {
    const ref = e.target.closest('.review-card-ref');
    if (ref && ref === anchor && e.pointerType === 'touch') close();
    else open(ref);
  });
  document.addEventListener('pointerdown', e => { if (anchor && e.target !== anchor) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  byId('play-view').addEventListener('scroll', () => {
    // Tabbing to a name can scroll it into view just before the preview opens.
    if (anchor && !(preview.hidden && anchor.matches(':focus-visible'))) close();
  });
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);
  return { close };
}
