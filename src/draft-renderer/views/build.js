'use strict';

// Build view: the compact Recipe overlay and its persisted checklist.

function hashString(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function checklistStorageKey(build) {
  const pool = model.draft.pool
    .map((card) => String(card.grpId || `${card.name}|${card.manaCost || ''}`))
    .sort()
    .join(',');
  const draft = model.draft.draftId || model.draft.setCode || 'limited';
  return `pick42.recipe.v2.${hashString(`${draft}|${pool}`)}.${build.id}`;
}

function readRecipe(build) {
  try {
    const key = checklistStorageKey(build);
    const saved = JSON.parse(recipeMemory.get(key) ?? localStorage.getItem(key) ?? '{}');
    return {
      mode: saved.mode || (saved.history?.length ? 'full' : undefined),
      done: new Set(Array.isArray(saved.done) ? saved.done : []),
      skipped: new Set(Array.isArray(saved.skipped) ? saved.skipped : []),
      history: Array.isArray(saved.history) ? saved.history.filter((entry) => entry?.id && entry?.status) : []
    };
  } catch {
    return { done: new Set(), skipped: new Set(), history: [] };
  }
}

function writeRecipe(build, recipe) {
  const key = checklistStorageKey(build);
  const text = JSON.stringify({ mode: recipe.mode, done: [...recipe.done], skipped: [...recipe.skipped], history: recipe.history.slice(-200) });
  recipeMemory.set(key, text);
  recipeSaveQueue.save(key, 'recipe progress', () => localStorage.setItem(key, text));
}

function currentRecipe(build) {
  const state = readRecipe(build);
  const plan = recipePlan(build, model.draft, state.mode);
  state.mode = plan.mode;
  const ids = new Set(plan.tasks.map(task => task.id));
  const last = state.history.findLastIndex(entry => ids.has(entry.id));
  return { ...plan, state, last, ...recipeProgress(plan.tasks, state.done, state.skipped) };
}

function recipeDetail(task) {
  if (task.kind === 'cut') return 'Leave no copies in the main deck.';
  if (task.from != null) return `${task.from} → ${task.target} in the main deck`;
  if (task.card.land) {
    const colors = (task.card.colors || []).join('/');
    return task.card.basic ? 'Basic land · set the final quantity' : `Drafted land${colors ? ` · ${colors}` : ''}`;
  }
  return `${compactMana(task.card.manaCost)} · ${task.card.typeLine || 'SPELL'}`;
}

function recipeQueueRow(task, state, index, current) {
  const status = state.done.has(task.id) ? 'done' : state.skipped.has(task.id) ? 'skipped' : task.id === current?.id ? 'current' : '';
  const row = element('article', `recipe-queue-row ${task.kind} ${status}`);
  const marker = element('span', 'recipe-queue-index');
  if (status === 'done') marker.append(iconElement('check'));
  else if (status === 'skipped') marker.append(iconElement('skip-forward'));
  else marker.textContent = String(index + 1).padStart(2, '0');
  row.append(marker);
  const copy = element('span', 'recipe-queue-copy');
  copy.append(element('b', '', task.card.name), element('small', '', task.from == null ? task.phase : `${task.from} → ${task.target}`));
  row.append(copy, element('strong', 'recipe-queue-target', task.kind === 'cut' ? 'REMOVE' : `${task.target}×`));
  return row;
}

async function copyRecipeSearch(task) {
  if (!task) return;
  await copyWithFeedback(task.card.name, 'recipe-copy-label', 'COPY NAME');
}

async function advanceRecipe(status = 'done') {
  const build = chosenBuild();
  if (!build) return;
  const recipe = currentRecipe(build);
  if (!recipe.current) return;
  recipe.state.done.delete(recipe.current.id);
  recipe.state.skipped.delete(recipe.current.id);
  recipe.state[status === 'skipped' ? 'skipped' : 'done'].add(recipe.current.id);
  recipe.state.history.push({ id: recipe.current.id, status: status === 'skipped' ? 'skipped' : 'done' });
  writeRecipe(build, recipe.state);
  renderBuildOverlay();
  const next = currentRecipe(build).current;
  if (next) await copyRecipeSearch(next);
}

async function undoRecipe() {
  const build = chosenBuild();
  if (!build) return;
  const recipe = currentRecipe(build);
  if (recipe.last < 0) return;
  const [previous] = recipe.state.history.splice(recipe.last, 1);
  recipe.state.done.delete(previous.id);
  recipe.state.skipped.delete(previous.id);
  writeRecipe(build, recipe.state);
  renderBuildOverlay();
  const restored = recipe.tasks.find((task) => task.id === previous.id);
  if (restored) await copyRecipeSearch(restored);
}

function renderBuildOverlay() {
  const builds = (model.deckBuilds || []).filter((entry) => entry.available);
  const build = chosenBuild();
  byId('build-empty').hidden = Boolean(build);
  byId('build-content').hidden = !build;
  setText('build-scene-pill', model.arena?.inDeckBuilder ? 'DECK BUILDER' : 'MANUAL');

  const tabs = byId('build-archetype-tabs');
  tabs.hidden = builds.length < 2;
  tabs.replaceChildren();
  for (const entry of builds) {
    const tab = element('button', entry.id === build?.id ? 'active' : '');
    tab.type = 'button';
    if (entry.manaNote) tab.title = entry.manaNote;
    tab.append(element('strong', '', entry.name + (entry.manaNote && entry.mana.warnings.length ? ' ⚠' : '')), element('span', '', entry.score === null ? '—' : entry.score.toFixed(1)));
    tab.addEventListener('click', () => {
      selectedBuildId = entry.id;
      renderDeckBuilder();
      renderBuildOverlay();
      updateFrom(() => window.draftCompanion.selectBuild(entry.id));
    });
    tabs.append(tab);
  }
  if (!build) return;

  setText('build-name', build.name);
  const evidence = build.evidence;
  setText('build-label', evidence ? `${evidence.label.split(' · ')[0]} · ${evidence.rated}/${evidence.total} spells rated` : build.label);
  byId('build-label').title = [build.label, evidence?.label].filter(Boolean).join(' · ');
  setText('build-stability', build.manaNote && build.mana.warnings.length ? build.label : build.mana.stability);
  byId('build-stability').className = `build-stability ${build.mana.warnings.length ? 'warning' : ''}`;
  const recipe = currentRecipe(build);
  const total = recipe.tasks.length;
  const remaining = total - recipe.completed;
  const mode = byId('recipe-mode');
  for (const option of mode.options) option.hidden = !recipe.modes.includes(option.value);
  mode.value = recipe.mode;
  mode.disabled = recipe.modes.length === 1;
  setText('recipe-basis', {
    saved: 'Changes from the last saved Arena deck. Edits are manual.',
    pool: 'Assumes all drafted cards are in your main deck.',
    full: 'Check every quantity in Arena.'
  }[recipe.mode]);
  byId('build-progress-bar').style.width = `${total ? (recipe.completed / total) * 100 : 100}%`;

  const currentPanel = byId('recipe-current');
  const completePanel = byId('recipe-complete');
  currentPanel.hidden = !recipe.current;
  completePanel.hidden = Boolean(recipe.current);
  byId('recipe-undo').disabled = recipe.last < 0;
  byId('recipe-undo-complete').hidden = recipe.last < 0;
  if (recipe.current) {
    const position = recipe.tasks.findIndex((task) => task.id === recipe.current.id) + 1;
    setText('recipe-phase', recipe.current.phase);
    byId('recipe-phase').className = `recipe-phase ${recipe.current.kind}`;
    setText('recipe-position', `STEP ${position} OF ${total}`);
    const cut = recipe.current.kind === 'cut';
    setText('recipe-action', cut ? 'REMOVE' : 'SET TO');
    setText('recipe-quantity', cut ? (recipe.current.from ? recipe.current.from + '×' : 'ALL') : recipe.current.target + '×');
    setText('recipe-card-name', recipe.current.card.name);
    setText('recipe-card-detail', recipeDetail(recipe.current));
    setText('recipe-next-label', remaining === 1 ? 'DONE' : 'DONE + NEXT');
  } else {
    const skipped = recipe.tasks.filter((task) => recipe.state.skipped.has(task.id)).length;
    byId('recipe-complete').querySelector('p').textContent = skipped
      ? `${skipped} step${skipped === 1 ? ' was' : 's were'} skipped. Review those quantities, then confirm Arena shows 40 cards.`
      : !total && recipe.mode === 'saved' ? 'The saved Arena deck matches this build.'
      : 'Verify the 40-card deck and basic land counts in Arena.';
  }

  const list = byId('recipe-queue-list');
  list.replaceChildren();
  recipe.tasks.forEach((task, index) => list.append(recipeQueueRow(task, recipe.state, index, recipe.current)));
  hydrateIcons(list);
  const current = list.querySelector('.current');
  if (current && list.clientHeight) {
    const top = current.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (top < 0 || top + current.offsetHeight > list.clientHeight) list.scrollTop += top - 6;
  }
}
