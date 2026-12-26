// @ts-check
import { arrange, columnsFor, frame, freeColour, freeSlot, zoomAt } from './viewport.js';

/**
 * @typedef {{ name: string, kind: 'plugin' | 'connector' | 'skill', lastUsedAt: number }} PluginUse
 * @typedef {{ id: string, label: string, running: boolean, working: boolean, task?: string, plugins: PluginUse[] }} Agent
 * @typedef {{ id: string, kind: 'lease' | 'intent', resource: string, agent: string, lastActive: number, expiresAt: number, byEditing: boolean, overlaps: boolean, note?: string }} Work
 * @typedef {{ id: string, name: string, path: string, agents: Agent[], work: Work[] }} Project
 * @typedef {{ at?: { x: number, y: number }, closed?: boolean, hidden?: boolean, plans?: boolean, activity?: boolean, colour?: number }} Choices What the person decided about a project, and the colour it got.
 * @typedef {{ project: Project, slot: number, el: HTMLElement, body: HTMLElement, chip: HTMLButtonElement, shown: string, allFiles: Set<string>, log: { time: number, agent: string, text: string }[], box: import('./viewport.js').Box }} Card
 */

const COLOURS = ['#35d0ff', '#ff7ad9', '#a4e85a', '#b79bff', '#ff9d5c', '#5cf0c0', '#ffd84a', '#8fb4ff'];
/** Header colours of nodes in Blender. */
const HEADS = ['#246283', '#83314a', '#2b652b', '#79461d', '#5a3a82', '#1d725e', '#7d5f12', '#3f5fa8'];
const APPS = /** @type {Record<string, string>} */ ({ antigravity: 'Antigravity', 'claude-code': 'Claude Code', cursor: 'Cursor', codex: 'Codex', opencode: 'OpenCode', vscode: 'VS Code', gemini: 'Gemini', windsurf: 'Windsurf' });
/** Milliseconds within which a file or plugin counts as being worked with, not just held or remembered. */
const FILE_LIVE = 90_000;
const PLUGIN_LIVE = 60_000;
const FILES_SHOWN = 6;
const GAP = 48;
const GRID = 24;
const REFRESH = 1000;
const STORED = 'context-live-projects';

/** @param {string} id */
const element = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const scene = element('scene');
const world = element('world');

/** @type {Map<string, Card>} */
const cards = new Map();
/** @type {Map<string, string>} */
const colours = new Map();
/** @type {Record<string, Choices>} */
let choices = {};
try {
  choices = JSON.parse(localStorage.getItem(STORED) ?? '{}');
} catch {
  // start with none
}
let now = 0;
let started = false;
let view = { x: 0, y: 0, zoom: 1 };
/** Until the person moves the view it keeps everything in sight, also when a project joins. */
let showAll = true;
let columns = 1;
let selected = '';

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag @param {string} className @param {...(Node | string)} children @returns {HTMLElementTagNameMap[K]}
 */
function make(tag, className, ...children) {
  const el = document.createElement(tag);
  if (className !== '') el.className = className;
  el.append(...children);
  return el;
}
/** @param {string} text @param {string} name @param {() => void} act */
function button(text, name, act) {
  const el = make('button', '', text);
  el.type = 'button';
  if (name !== '') el.ariaLabel = el.title = name;
  el.addEventListener('click', act);
  return el;
}
/** @param {string} id @returns {Choices} */
const chosen = (id) => (choices[id] ??= {});
function remember() {
  localStorage.setItem(STORED, JSON.stringify(choices));
}

// ---------------------------------------------------------------- words

/** 'claude-code (ada) #a77e' as its two useful parts. @param {string} label */
function nameOf(label) {
  const [, kind = label, tag = ''] = /^(.*?) \(.*\) (#\w+)$/.exec(label) ?? [];
  return { app: APPS[kind] ?? kind, tag, kind };
}
/** @param {number} count @param {string} one */
const many = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;
/** @param {number} time */
const clock = (time) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
/** @param {number} time */
function ago(time) {
  const minutes = Math.floor((now - time) / 60_000);
  return minutes < 1 ? 'just now' : `${minutes} min ago`;
}
/** @param {string} agent */
function colourOf(agent) {
  let colour = colours.get(agent);
  if (colour === undefined) {
    const inUse = [...cards.values()].flatMap((card) => card.project.agents.map((a) => colours.get(a.id)));
    colour = COLOURS.find((c) => !inUse.includes(c)) ?? COLOURS[colours.size % COLOURS.length];
    colours.set(agent, colour);
  }
  return colour;
}
/** @param {Work} item */
const isLive = (item) => now - item.lastActive < FILE_LIVE;
/** @param {Project} project @param {string} agent */
const filesOf = (project, agent) =>
  project.work.filter((item) => item.kind === 'lease' && item.agent === agent).sort((a, b) => b.lastActive - a.lastActive);

/** One plan may name many files. @param {Project} project @returns {Map<string, [Work, ...Work[]]>} */
function plansOf(project) {
  /** @type {Map<string, [Work, ...Work[]]>} */
  const plans = new Map();
  for (const item of project.work) {
    if (item.kind !== 'intent') continue;
    const plan = plans.get(item.id);
    if (plan === undefined) plans.set(item.id, [item]);
    else plan.push(item);
  }
  return plans;
}

// ---------------------------------------------------------------- one project

/** @param {Project} project @param {Agent} agent */
function agentNode(project, agent) {
  const files = filesOf(project, agent.id);
  const live = files.filter(isLive).length;
  const doing = !agent.running
    ? 'Closed, but still holds files'
    : live > 0
      ? `Working on ${many(live, 'file')}`
      : files.length > 0
        ? `Holds ${many(files.length, 'file')}`
        : agent.working
          ? 'Reading or thinking'
          : 'Idle';
  const { app, tag, kind } = nameOf(agent.label);
  const plugins = make('ul', 'plugins');
  // Only Claude Code tells which other plugins it uses. Every agent shown here has this one connected.
  if (kind !== 'claude-code' && !agent.plugins.some((use) => use.name === 'context-workspace')) plugins.append(make('li', '', 'context-workspace'));
  for (const use of agent.plugins) {
    const item = make('li', now - use.lastUsedAt < PLUGIN_LIVE ? 'live' : '', use.name);
    item.title = `${use.kind}, used ${ago(use.lastUsedAt)}`;
    plugins.append(item);
  }
  const node = make('section', agent.running ? 'agent' : 'agent gone', make('h3', '', `${app} `, make('span', '', tag)), make('p', live > 0 || (files.length === 0 && agent.working) ? 'doing live' : 'doing', doing));
  if (agent.task !== undefined) node.append(make('p', 'task', agent.task));
  if (plugins.childElementCount > 0) node.append(plugins);
  return node;
}

/** @param {Project} project @param {Work} item */
function fileNode(project, item) {
  const cut = item.resource.lastIndexOf('/');
  const what = item.byEditing ? 'Editing' : 'Working on it';
  const node = make(
    'div',
    `file${isLive(item) ? ' live' : ''}${item.overlaps ? ' clash' : ''}`,
    make('b', '', item.resource.slice(cut + 1)),
    make('span', '', cut === -1 ? 'project root' : item.resource.slice(0, cut)),
    make('span', '', isLive(item) ? what : `Last change ${ago(item.lastActive)}, free by ${clock(item.expiresAt)}`),
  );
  if (item.overlaps) {
    const others = project.work.filter((other) => other.agent !== item.agent && other.overlaps && overlap(other.resource, item.resource));
    const names = [...new Set(others.map((other) => agentName(project, other.agent)))].join(', ');
    node.append(make('span', 'warn', `Also claimed by ${names === '' ? 'another agent' : names}`));
  }
  return node;
}
/** @param {string} a @param {string} b */
function overlap(a, b) {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`) || x.split('#')[0] === y.split('#')[0];
}
/** @param {Project} project @param {string} id */
function agentName(project, id) {
  const { app, tag } = nameOf(project.agents.find((agent) => agent.id === id)?.label ?? 'agent');
  return `${app} ${tag}`.trim();
}

/** @param {Card} card @param {Agent} agent */
function row(card, agent) {
  const files = filesOf(card.project, agent.id);
  const shown = card.allFiles.has(agent.id) ? files : files.slice(0, FILES_SHOWN);
  const list = make('div', 'files', ...shown.map((item) => fileNode(card.project, item)));
  if (files.length === 0) list.append(make('p', 'none', 'Not editing a file'));
  if (files.length > shown.length) {
    const more = button(`Show ${files.length - shown.length} more`, '', () => {
      card.allFiles.add(agent.id);
      update(card);
      place();
    });
    more.className = 'more';
    list.append(more);
  }
  const el = make('div', 'row', agentNode(card.project, agent), list);
  el.style.setProperty('--agent', colourOf(agent.id));
  return el;
}

/** Lines from each agent to its files. Needs the nodes in the page, to know where they are. @param {HTMLElement} el */
function wire(el) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'wires');
  svg.style.color = 'var(--agent)';
  const from = /** @type {HTMLElement} */ (el.querySelector('.agent'));
  const list = /** @type {HTMLElement} */ (el.querySelector('.files'));
  const [x1, y1] = [from.offsetLeft + from.offsetWidth, from.offsetTop + from.offsetHeight / 2];
  for (const file of /** @type {NodeListOf<HTMLElement>} */ (list.querySelectorAll('.file'))) {
    const [x2, y2] = [file.offsetLeft, file.offsetTop + file.offsetHeight / 2];
    const middle = (x1 + x2) / 2;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M${x1} ${y1} C${middle} ${y1} ${middle} ${y2} ${x2} ${y2}`);
    if (file.classList.contains('live')) path.setAttribute('class', 'live');
    svg.append(path);
  }
  el.prepend(svg);
}

/** @param {Card} card */
function details(card) {
  const { project } = card;
  const mine = chosen(project.id);
  const plans = plansOf(project);
  const foot = make('footer', '');
  /** @param {'plans' | 'activity'} which @param {string} text */
  const toggle = (which, text) => {
    const el = button(text, '', () => {
      mine[which] = mine[which] !== true;
      remember();
      update(card);
      place();
    });
    el.ariaExpanded = String(mine[which] === true);
    foot.append(el);
  };
  toggle('plans', `Plans ${plans.size}`);
  toggle('activity', 'Recent activity');
  /** @param {string} agent @param {string} text */
  const line = (agent, text) => {
    const who = make('span', '', agentName(project, agent));
    who.style.color = colourOf(agent);
    return make('li', '', who, ` ${text}`);
  };
  if (mine.plans === true) {
    const lines = [...plans.values()].map(([first, ...more]) => {
      const el = line(first.agent, first.note ?? 'has a plan');
      el.append(make('small', '', [first, ...more].map((item) => item.resource).join(', ')));
      return el;
    });
    foot.append(make('ul', '', ...(lines.length > 0 ? lines : [make('li', 'none', 'No agent has announced a plan.')])));
  }
  if (mine.activity === true) {
    const lines = card.log.slice(0, 8).map(({ time, agent, text }) => {
      const el = make('li', '', make('time', '', clock(time)), `${agent} ${text}`);
      return el;
    });
    foot.append(make('ul', '', ...(lines.length > 0 ? lines : [make('li', 'none', 'Nothing has changed since you opened this page.')])));
  }
  return foot;
}

/** Draws a project again when something about it would look different. @param {Card} card */
function update(card) {
  const { project, el, body, chip } = card;
  const mine = chosen(project.id);
  const running = project.agents.filter((agent) => agent.running).length;
  const files = project.work.filter((item) => item.kind === 'lease').length;
  const rows = mine.closed === true ? [] : [...project.agents].sort((a, b) => a.label.localeCompare(b.label)).map((agent) => row(card, agent));
  const content = mine.closed === true ? [] : [...rows, details(card)];
  const shown = content.map((node) => node.outerHTML).join('') + String(mine.closed);
  /** @type {HTMLElement} */ (el.querySelector('.count')).textContent = `${many(running, 'agent')}, ${many(files, 'file')}`;
  chip.textContent = mine.hidden === true ? `${project.name} (hidden)` : project.name;
  chip.classList.toggle('off', mine.hidden === true);
  el.hidden = mine.hidden === true;
  el.classList.toggle('closed', mine.closed === true);
  const fold = /** @type {HTMLElement} */ (el.querySelector('.fold'));
  fold.textContent = mine.closed === true ? 'Expand' : 'Collapse';
  fold.ariaExpanded = String(mine.closed !== true);
  if (shown === card.shown) return;
  // While hidden nothing can be measured, so it is drawn again when it is shown.
  card.shown = el.hidden ? '' : shown;
  body.replaceChildren(...content);
  rows.forEach(wire);
}

/** @param {Project} project @returns {Card} */
function newCard(project) {
  const slot = freeSlot([...cards.values()].map((card) => card.slot));
  const mine = chosen(project.id);
  const title = make('h2', '', project.name);
  title.title = project.path;
  const fold = button('Collapse', '', () => {
    mine.closed = mine.closed !== true;
    remember();
    update(card);
    place();
  });
  fold.className = 'fold';
  const head = make(
    'header',
    '',
    title,
    make('span', 'count'),
    button('Focus', `Zoom to ${project.name}`, () => focus(project.id)),
    fold,
    button('Hide', `Hide ${project.name}. Bring it back from the bar at the top`, () => {
      mine.hidden = true;
      remember();
      update(card);
      place();
    }),
  );
  const body = make('div', '');
  const el = make('article', 'project new', head, body);
  el.dataset.id = project.id;
  el.ariaLabel = project.name;
  const chip = button(project.name, '', () => focus(project.id));
  chip.title = project.path;
  if (mine.colour === undefined) {
    /** @param {string[]} ids */
    const coloursOf = (ids) => ids.flatMap((id) => chosen(id).colour ?? []);
    mine.colour = freeColour(HEADS.length, coloursOf([...cards.keys()]), coloursOf(Object.keys(choices)));
    remember();
  }
  for (const each of [el, chip]) each.style.setProperty('--head', HEADS[mine.colour % HEADS.length]);
  world.append(el);
  element('projects').append(chip);
  /** @type {Card} */
  const card = { project, slot, el, body, chip, shown: '', allFiles: new Set(), log: [], box: { x: 0, y: 0, w: 0, h: 0 } };
  return card;
}

/** What happened between two looks at a project. @param {Card} card @param {Project} next */
function tellChanges(card, next) {
  const before = card.project;
  /** @param {Project} project */
  const claims = (project) =>
    new Map([
      ...project.work.filter((item) => item.kind === 'lease').map((item) => /** @type {const} */ ([item.id, item])),
      ...[...plansOf(project)].map(([id, [first]]) => /** @type {const} */ ([id, first])),
    ]);
  const [had, has] = [claims(before), claims(next)];
  /** @param {Project} project @param {string} agent @param {string} text */
  const tell = (project, agent, text) => card.log.unshift({ time: now, agent: agentName(project, agent), text });
  for (const [key, item] of had) if (!has.has(key)) tell(before, item.agent, item.kind === 'lease' ? `finished with ${item.resource}` : `closed its plan: ${item.note ?? item.resource}`);
  for (const agent of before.agents) if (!next.agents.some((a) => a.id === agent.id)) tell(before, agent.id, 'is no longer active');
  for (const agent of next.agents) if (!before.agents.some((a) => a.id === agent.id)) tell(next, agent.id, 'is active');
  for (const [key, item] of has) if (!had.has(key)) tell(next, item.agent, item.kind === 'lease' ? `started on ${item.resource}` : `plans: ${item.note ?? item.resource}`);
  card.log.length = Math.min(card.log.length, 50);
}

// ---------------------------------------------------------------- the canvas

/** @param {boolean} [glide] */
function look(glide = false) {
  world.classList.toggle('glide', glide);
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
  // Every fourth line only, once the lines would stand too close.
  const step = GRID * view.zoom * (view.zoom < 0.5 ? 4 : 1);
  scene.style.backgroundSize = `${step}px ${step}px`;
  scene.style.backgroundPosition = `${view.x}px ${view.y}px`;
  element('zoom').textContent = `${Math.round(view.zoom * 100)}%`;
}
const visible = () => [...cards.values()].filter((card) => !card.el.hidden);
const size = () => ({ w: scene.clientWidth, h: scene.clientHeight });

/** Puts every project where it belongs, after one came, went or changed its size. */
function place() {
  // Nothing moves to another column while the person looks at a part of the canvas.
  if (showAll) columns = columnsFor(size().w);
  const items = visible().map(({ project, slot, el }) => {
    const { at } = chosen(project.id);
    return { id: project.id, slot, w: el.offsetWidth, h: el.offsetHeight, ...(at === undefined ? {} : { at }) };
  });
  const boxes = arrange(items, columns, GAP);
  for (const card of visible()) {
    card.box = boxes.get(card.project.id) ?? card.box;
    card.el.style.left = `${card.box.x}px`;
    card.el.style.top = `${card.box.y}px`;
  }
  element('empty').hidden = cards.size > 0;
  if (!showAll) return;
  view = frame(visible().map((card) => card.box), size());
  look(started);
}
/** @param {import('./viewport.js').Box} box */
function inSight(box) {
  const { w, h } = size();
  const [left, top] = [box.x * view.zoom + view.x, box.y * view.zoom + view.y];
  return left >= 0 && top >= 0 && left + box.w * view.zoom <= w && top + box.h * view.zoom <= h;
}
function frameAll() {
  showAll = true;
  place();
}
/** @param {string} id */
function select(id) {
  selected = id;
  for (const card of cards.values()) card.el.classList.toggle('selected', card.project.id === id);
}
/** @param {string} id */
function focus(id) {
  const card = cards.get(id);
  if (card === undefined) return;
  if (chosen(id).hidden === true) {
    chosen(id).hidden = false;
    remember();
    update(card);
    // Its lines are measured, which needs it to be visible.
    update(card);
    place();
  }
  select(id);
  showAll = false;
  view = frame([card.box], size());
  look(true);
}
/** @param {number} factor @param {{ x: number, y: number }} [point] */
function zoom(factor, point = { x: scene.clientWidth / 2, y: scene.clientHeight / 2 }) {
  showAll = false;
  view = zoomAt(view, point, factor);
  look();
}

scene.addEventListener('wheel', (event) => {
  event.preventDefault();
  const pixels = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1);
  const frameBox = scene.getBoundingClientRect();
  zoom(Math.exp(-pixels * (event.ctrlKey ? 0.01 : 0.0015)), { x: event.clientX - frameBox.left, y: event.clientY - frameBox.top });
}, { passive: false });

scene.addEventListener('pointerdown', (event) => {
  const target = /** @type {HTMLElement} */ (event.target);
  if (event.button > 1 || (event.button === 0 && target.closest('button') !== null)) return;
  event.preventDefault();
  const card = cards.get(/** @type {HTMLElement | null} */ (target.closest('.project'))?.dataset.id ?? '');
  // The middle button moves the view from anywhere, as in Blender.
  const moved = event.button === 0 && target.closest('.project > header') !== null ? card : undefined;
  if (event.button === 0) select(card?.project.id ?? '');
  const start = { x: event.clientX, y: event.clientY };
  const from = moved === undefined ? { ...view } : { ...moved.box };
  let dragging = false;
  scene.setPointerCapture(event.pointerId);
  /** @param {PointerEvent} e */
  const move = (e) => {
    const [dx, dy] = [e.clientX - start.x, e.clientY - start.y];
    if (!dragging && Math.hypot(dx, dy) < 4) return;
    dragging = true;
    showAll = false;
    scene.classList.add('moving');
    if (moved === undefined) {
      view = { ...view, x: from.x + dx, y: from.y + dy };
      look();
    } else {
      chosen(moved.project.id).at = { x: from.x + dx / view.zoom, y: from.y + dy / view.zoom };
      place();
    }
  };
  const stop = () => {
    scene.removeEventListener('pointermove', move);
    scene.removeEventListener('pointerup', stop);
    scene.removeEventListener('pointercancel', stop);
    scene.classList.remove('moving');
    if (dragging && moved !== undefined) remember();
  };
  scene.addEventListener('pointermove', move);
  scene.addEventListener('pointerup', stop);
  scene.addEventListener('pointercancel', stop);
});

addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  /** @type {Record<string, () => void>} */
  const keys = {
    Home: frameAll,
    '.': () => focus(selected),
    '+': () => zoom(1.2),
    '=': () => zoom(1.2),
    '-': () => zoom(1 / 1.2),
    ArrowLeft: () => pan(60, 0),
    ArrowRight: () => pan(-60, 0),
    ArrowUp: () => pan(0, 60),
    ArrowDown: () => pan(0, -60),
  };
  if (!Object.hasOwn(keys, event.key)) return;
  event.preventDefault();
  keys[event.key]();
});
/** @param {number} x @param {number} y */
function pan(x, y) {
  showAll = false;
  view = { ...view, x: view.x + x, y: view.y + y };
  look();
}
element('all').addEventListener('click', frameAll);
element('in').addEventListener('click', () => zoom(1.2));
element('out').addEventListener('click', () => zoom(1 / 1.2));
element('tidy').addEventListener('click', () => {
  for (const mine of Object.values(choices)) delete mine.at;
  remember();
  frameAll();
});
new ResizeObserver(() => {
  if (showAll) place();
}).observe(scene);

// ---------------------------------------------------------------- keeping up

/** @param {{ now: number, projects: Project[] }} state */
function show(state) {
  now = state.now;
  /** @type {Card[]} */
  const joined = [];
  const before = visible().map((card) => `${card.project.id} ${card.el.offsetHeight}`).join();
  for (const [id, card] of cards) {
    if (state.projects.some((project) => project.id === id)) continue;
    card.el.remove();
    card.chip.remove();
    cards.delete(id);
  }
  for (const project of state.projects) {
    let card = cards.get(project.id);
    if (card === undefined) {
      card = newCard(project);
      cards.set(project.id, card);
      if (started) joined.push(card);
    } else {
      tellChanges(card, project);
      card.project = project;
    }
    update(card);
  }
  const agents = new Set(state.projects.flatMap((project) => project.agents.filter((agent) => agent.running).map((agent) => agent.id))).size;
  document.title = agents === 0 ? 'Live agents' : `${many(agents, 'agent')} live`;
  if (!started || before !== visible().map((card) => `${card.project.id} ${card.el.offsetHeight}`).join()) place();
  // A project that joins out of sight would go unnoticed.
  if (joined.some((card) => !card.el.hidden && !inSight(card.box)) && !scene.classList.contains('moving')) frameAll();
  started = true;
}

async function keepUp() {
  try {
    const response = await fetch('api/state');
    if (!response.ok) throw new Error(await response.text());
    show(await response.json());
    element('problem').hidden = true;
  } catch (error) {
    element('problem').textContent = `This page is not up to date. Check that "context live" is still running. (${error instanceof Error ? error.message : String(error)})`;
    element('problem').hidden = false;
  }
  setTimeout(() => void keepUp(), REFRESH);
}
void keepUp();
