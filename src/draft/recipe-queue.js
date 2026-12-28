'use strict';

(function exposeRecipeQueue(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Pick42Recipe = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  function taskId(kind, card) {
    return `${kind}|${card.name}|${card.manaCost || ''}|${card.typeLine || ''}|${card.quantity || 1}`;
  }

  function byName(left, right) {
    return String(left.name || '').localeCompare(String(right.name || ''));
  }

  function cardKey(card) {
    return `${card.name}|${card.manaCost || ''}|${card.typeLine || ''}`;
  }

  function buildRecipeTasks(build = {}) {
    const targets = [...(build.mainDeck || []), ...(build.lands || [])];
    if (build.available === false || !targets.length
      || targets.some((card) => !Number.isInteger(card.quantity) || card.quantity <= 0)
      || targets.reduce((sum, card) => sum + card.quantity, 0) !== 40) return [];
    // build.excluded holds surplus copies, so a card kept at a lower quantity
    // appears there too. Its SET task already states the final count; a cut
    // task ("remove every copy") may only name cards with zero kept copies.
    const kept = new Set([
      ...(build.mainDeck || []),
      ...(build.lands || []).filter((card) => !card.basic)
    ].map(cardKey));
    const cuts = (build.excluded || build.cuts || [])
      .filter((card) => !kept.has(cardKey(card)))
      .map((card) => ({ ...card, land: /\bLand\b/i.test(card.typeLine || '') }))
      .sort(byName);
    const spells = (build.mainDeck || [])
      .map((card) => ({ ...card, land: false }))
      .sort((left, right) => (Number(left.manaValue) || 0) - (Number(right.manaValue) || 0) || byName(left, right));
    const lands = build.lands || [];
    const draftedLands = lands.filter((card) => !card.basic).map((card) => ({ ...card, land: true })).sort(byName);
    const basics = lands.filter((card) => card.basic).map((card) => ({ ...card, land: true })).sort(byName);

    return [
      ...cuts.map((card) => ({ id: taskId('cut', card), kind: 'cut', phase: 'REMOVE EXTRAS', target: 0, card })),
      ...spells.map((card) => ({ id: taskId('add', card), kind: 'add', phase: 'SET SPELLS', target: card.quantity, card })),
      ...draftedLands.map((card) => ({ id: taskId('add', card), kind: 'add', phase: 'SET DRAFTED LANDS', target: card.quantity, card })),
      ...basics.map((card) => ({ id: taskId('add', card), kind: 'add', phase: 'SET BASICS', target: card.quantity, card }))
    ];
  }

  function quantities(cards) {
    const counts = new Map();
    for (const card of cards) {
      const quantity = card.quantity ?? 1;
      if (!card.name || /^Arena card \d+$/.test(card.name) || !Number.isInteger(quantity) || quantity < 1) return null;
      counts.set(card.name, (counts.get(card.name) || 0) + quantity);
    }
    return counts;
  }

  // Arena reports saved decks, not each edit in the builder. Show the starting
  // point explicitly and always give final targets, even for partial cuts.
  function recipePlan(build, draft, preference) {
    const full = buildRecipeTasks(build);
    const pool = draft.pool || [];
    const main = draft.arenaDeck?.mainDeck || [];
    const basic = card => card.basic || /\bBasic Land\b/i.test(card.typeLine || '');
    const drafted = quantities(pool.filter(card => !basic(card)));
    const saved = quantities(main);
    const canCompare = drafted && full.length && full.every(task =>
      task.kind === 'cut' || basic(task.card) || drafted.get(task.card.name) >= task.target);
    const hasDeck = canCompare && saved && [...saved.values()].reduce((n, v) => n + v, 0) >= 40 &&
      main.every(card => basic(card) || drafted.get(card.name) >= saved.get(card.name));
    const modes = [];
    if (hasDeck) modes.push('saved');
    if (canCompare && !draft.isSealed) modes.push('pool');
    modes.push('full');
    // An incomplete or unresolved saved deck is not evidence that every
    // drafted card is still in the main deck.
    const fallback = main.length && !hasDeck ? 'full' : modes[0];
    const mode = modes.includes(preference) ? preference : fallback;
    if (!full.length) return { mode, modes, tasks: [] };

    // OUT cards are absent from build.excluded, but may still need removal.
    const starting = mode === 'saved' ? saved : drafted;
    const cards = mode === 'saved' ? main : pool;
    const known = new Set(full.map(task => task.card.name));
    const extra = [];
    for (const card of cards) {
      if (!starting || known.has(card.name) || (mode !== 'saved' && basic(card))) continue;
      known.add(card.name);
      const cut = { ...card, quantity: starting.get(card.name) };
      extra.push({ id: taskId('cut', cut), kind: 'cut', phase: 'REMOVE EXTRAS', target: 0, card: cut });
    }
    const tasks = [...extra, ...full].flatMap(task => {
      if (mode === 'full') return [task];
      if (mode === 'pool' && basic(task.card)) return [task];
      const from = starting.get(task.card.name) || 0;
      if (from === task.target) return [];
      const id = mode === 'saved' ? `saved|${from}|${task.id}` : task.id;
      return [{ ...task, id, from }];
    });
    return { mode, modes, tasks };
  }

  function recipeProgress(tasks, done = new Set(), skipped = new Set()) {
    const current = tasks.find((task) => !done.has(task.id) && !skipped.has(task.id)) || null;
    const completed = tasks.filter((task) => done.has(task.id) || skipped.has(task.id)).length;
    return { current, completed, remaining: tasks.length - completed };
  }

  return { buildRecipeTasks, recipePlan, recipeProgress, taskId };
}));
