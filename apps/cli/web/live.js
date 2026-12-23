// @ts-check
import { layout, locate } from './layout.js';

/**
 * @typedef {import('./layout.js').Layout} Layout
 * @typedef {{ id: string, label: string, running: boolean, since?: number }} Agent
 * @typedef {{ id: string, kind: 'lease' | 'intent', resource: string, agent: string, lastActive: number, expiresAt: number, byEditing: boolean, overlaps: boolean, note?: string }} Work
 * @typedef {{ now: number, agents: Agent[], work: Work[] }} State
 * @typedef {Work & { place: ReturnType<typeof locate>, colour: string, recent: boolean }} Placed
 */

// Far from the gold of the connections and from each other.
const COLOURS = ['#35e0ff', '#ff5fd2', '#a4ff4f', '#a68bff', '#ff8a5c', '#5cffc0', '#ffffff', '#6fa0ff'];
const CLASH = '#ff5252';
const FONT = "ui-monospace, 'Cascadia Mono', Consolas, Menlo, monospace";
/** An agent that did something this recently is shown as moving. Milliseconds. */
const RECENT = 90_000;
const STATE_EVERY = 1000;
const MAP_EVERY = 15_000;

/** @template {HTMLElement} T @param {string} id @returns {T} */
const element = (id) => /** @type {T} */ (document.getElementById(id));
const scene = element('scene');
const canvas = /** @type {HTMLCanvasElement} */ (element('picture'));
const paint = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
const still = document.createElement('canvas');
const calm = matchMedia('(prefers-reduced-motion: reduce)');

/** @type {import('./layout.js').ProjectMap} */
let map = { name: '', blocks: [], links: [] };
let mapText = '';
/** @type {Layout} */
let plan = layout(map, 1000, 500);
/** @type {State} */
let state = { now: 0, agents: [], work: [] };
/** @type {Placed[]} */
let placed = [];
let width = 0;
let height = 0;
let loaded = false;
let dirty = true;
/** @type {{ dot: number, block: number }} */
let hover = { dot: -1, block: -1 };
/** @type {Map<string, string>} */
const colours = new Map();

/** @param {string} agent */
function colourOf(agent) {
  let colour = colours.get(agent);
  if (colour === undefined) {
    const inUse = state.agents.map((a) => colours.get(a.id));
    colour = COLOURS.find((c) => !inUse.includes(c)) ?? COLOURS[colours.size % COLOURS.length];
    colours.set(agent, colour);
  }
  return colour;
}

/** 'claude-code (ada) #a77e' as its two useful parts. @param {string} label */
function shortLabel(label) {
  const [, kind = label, tag = ''] = /^(.*?) \(.*\) (#\w+)$/.exec(label) ?? [];
  return { kind, tag };
}
/** @param {string} id */
function nameOf(id) {
  const { kind, tag } = shortLabel(state.agents.find((a) => a.id === id)?.label ?? 'unknown agent');
  return `${kind} ${tag}`.trim();
}
/** @param {number} block */
const folderOf = (block) => {
  const id = plan.blocks[block]?.id;
  return id === undefined ? 'not on the map' : id === '.' ? 'project root' : id === '*' ? 'other folders' : id;
};
/** @param {string} path */
const lastPart = (path) => path.slice(path.lastIndexOf('/') + 1);

// ---------------------------------------------------------------- drawing

/** @param {CanvasRenderingContext2D} c @param {number[]} link */
function trace(c, [from, to]) {
  const a = plan.dots[from];
  const b = plan.dots[to];
  c.moveTo(a.x, a.y);
  // Files in one column would hide each other's lines, so those bulge out.
  if (Math.abs(a.x - b.x) < 60) c.quadraticCurveTo(Math.max(a.x, b.x) + 14 + Math.abs(a.y - b.y) * 0.14, (a.y + b.y) / 2, b.x, b.y);
  else c.lineTo(b.x, b.y);
}

/** @param {CanvasRenderingContext2D} c @param {string} text @param {number} max */
function fitted(c, text, max) {
  if (c.measureText(text).width <= max) return text;
  let end = text.length;
  while (end > 1 && c.measureText(`${text.slice(0, end)}…`).width > max) end--;
  return `${text.slice(0, end)}…`;
}

/** Everything that stays the same until the project changes. */
function drawStill() {
  const ratio = devicePixelRatio || 1;
  for (const each of [canvas, still]) {
    each.width = Math.round(width * ratio);
    each.height = Math.round(height * ratio);
  }
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const c = /** @type {CanvasRenderingContext2D} */ (still.getContext('2d'));
  c.setTransform(ratio, 0, 0, ratio, 0, 0);

  c.fillStyle = '#0b132acc';
  c.strokeStyle = '#22305a';
  c.beginPath();
  c.roundRect(plan.left.x, plan.left.y, plan.left.w, plan.left.h, 8);
  c.fill();
  c.stroke();
  c.fillStyle = '#8d9bc4';
  c.font = `600 12px ${FONT}`;
  c.fillText('Agents', plan.left.x + 12, plan.left.y + 21);

  for (const block of plan.blocks) {
    c.beginPath();
    c.roundRect(block.x, block.y, block.w, block.h, 7);
    c.fillStyle = `hsl(${block.hue} 60% 14% / 0.92)`;
    c.fill();
  }

  c.save();
  c.globalCompositeOperation = 'lighter';
  c.lineWidth = 1.1;
  const strength = Math.min(0.7, Math.max(0.14, 280 / Math.max(1, plan.links.length)));
  plan.links.forEach((link, i) => {
    c.beginPath();
    trace(c, link);
    c.strokeStyle = `hsl(${18 + ((i * 7) % 30)} 100% 54% / ${strength})`;
    c.stroke();
  });
  c.restore();

  for (const block of plan.blocks) {
    c.beginPath();
    c.roundRect(block.x, block.y, block.w, block.h, 7);
    c.strokeStyle = `hsl(${block.hue} 80% 58%)`;
    c.lineWidth = 1.2;
    c.stroke();
    c.beginPath();
    c.roundRect(block.x, block.y, block.w, 21, [7, 7, 0, 0]);
    c.fillStyle = `hsl(${block.hue} 72% 44%)`;
    c.fill();
    c.fillStyle = '#fff';
    c.font = `600 11px ${FONT}`;
    const count = String(block.count + block.hidden);
    const title = block.id === '.' || block.id === '*' ? folderOf(plan.blocks.indexOf(block)) : lastPart(block.id);
    const room = block.w - 16 - c.measureText(count).width - 8;
    c.fillText(fitted(c, title, room), block.x + 8, block.y + 14.5);
    c.textAlign = 'right';
    c.fillText(count, block.x + block.w - 8, block.y + 14.5);
    c.textAlign = 'left';
  }
  for (const dot of plan.dots) {
    c.beginPath();
    c.arc(dot.x, dot.y, 3.2, 0, 7);
    c.fillStyle = `hsl(${plan.blocks[dot.block].hue} 90% 80%)`;
    c.fill();
  }
}

/** On the right edge of the list, so that no line runs through a name. @param {number} index */
function agentAt(index) {
  const top = plan.left.y + 34;
  const step = Math.min(74, (plan.left.h - 40) / Math.max(1, state.agents.length));
  return { x: plan.left.x + plan.left.w - 16, y: top + step * (index + 0.5) };
}

/** The end of an agent's line: the file, or the edge of the folder. @param {Placed} item */
function targetOf(item) {
  const { dots, block, whole } = item.place;
  if (dots.length > 0 && !whole) return plan.dots[dots[0]];
  const box = plan.blocks[block];
  return { x: box.x, y: box.y + 11 };
}

/** @param {{ x: number, y: number }} a @param {{ x: number, y: number }} b @param {number} t */
function along(a, b, t) {
  const bend = Math.max(40, (b.x - a.x) * 0.45);
  const u = 1 - t;
  const [w0, w1, w2, w3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return { x: w0 * a.x + w1 * (a.x + bend) + w2 * (b.x - bend) + w3 * b.x, y: (w0 + w1) * a.y + (w2 + w3) * b.y };
}

/** A small label with its own ground, kept inside the picture. @param {string} text @param {number} x @param {number} y @param {string} ground @param {string} ink */
function tag(text, x, y, ground, ink) {
  paint.font = `600 11px ${FONT}`;
  const w = paint.measureText(text).width + 12;
  const at = Math.min(Math.max(4, x), width - w - 4);
  paint.beginPath();
  paint.roundRect(at, y - 9, w, 18, 9);
  paint.fillStyle = ground;
  paint.fill();
  paint.fillStyle = ink;
  paint.fillText(text, at + 6, y + 4);
  return w;
}

/** @param {number} time */
function drawAgents(time) {
  if (state.agents.length === 0) {
    paint.fillStyle = '#8d9bc4';
    paint.font = `12px ${FONT}`;
    ['None connected.', 'They appear here', 'when they start.'].forEach((line, i) => paint.fillText(line, plan.left.x + 12, plan.left.y + 48 + i * 17));
  }
  state.agents.forEach((agent, i) => {
    const { x, y } = agentAt(i);
    const mine = placed.filter((item) => item.agent === agent.id);
    const colour = colourOf(agent.id);
    paint.save();
    paint.globalAlpha = agent.running ? 1 : 0.5;
    if (mine.some((item) => item.recent && item.kind === 'lease')) {
      paint.beginPath();
      paint.arc(x, y, 12 + 3 * Math.sin(time / 260), 0, 7);
      paint.strokeStyle = colour;
      paint.lineWidth = 1.5;
      paint.stroke();
    }
    paint.beginPath();
    paint.arc(x, y, 7.5, 0, 7);
    paint.fillStyle = colour;
    paint.shadowColor = colour;
    paint.shadowBlur = mine.length > 0 ? 16 : 0;
    paint.fill();
    paint.shadowBlur = 0;
    const { kind, tag: number } = shortLabel(agent.label);
    paint.font = `600 12px ${FONT}`;
    paint.fillText(fitted(paint, kind, plan.left.w - 48), plan.left.x + 12, y - 2);
    paint.font = `11px ${FONT}`;
    paint.fillStyle = '#b9c5ea';
    const held = mine.filter((item) => item.kind === 'lease').length;
    const doing = !agent.running ? 'closed' : held > 0 ? `${held} held` : mine.length > 0 ? 'planning' : 'idle';
    paint.fillText(`${number} ${doing}`.trim(), plan.left.x + 12, y + 13);
    paint.restore();
  });
}

/** @param {number} time */
function drawWork(time) {
  // Connections of the files being worked on.
  paint.save();
  for (const item of placed) {
    if (item.kind !== 'lease') continue;
    const mine = new Set(item.place.dots);
    paint.strokeStyle = item.colour;
    paint.fillStyle = item.colour;
    paint.lineWidth = 1.4;
    const touching = plan.links.filter((link) => mine.has(link[0]) || mine.has(link[1]));
    // A file that everything imports would otherwise cover the picture.
    const strength = Math.min(0.85, Math.max(0.3, 18 / touching.length));
    touching.forEach((link, i) => {
      paint.globalAlpha = strength;
      paint.beginPath();
      trace(paint, link);
      paint.stroke();
      const a = plan.dots[link[0]];
      const b = plan.dots[link[1]];
      if (!item.recent || calm.matches || Math.abs(a.x - b.x) < 60) return;
      const t = (time / 1700 + i * 0.37) % 1;
      paint.globalAlpha = 1;
      paint.beginPath();
      paint.arc(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 1.9, 0, 7);
      paint.fill();
    });
  }
  paint.restore();

  // Folders, once for each agent in them.
  /** @type {Map<number, Map<string, Placed[]>>} */
  const busy = new Map();
  for (const item of placed) {
    if (item.place.block === -1) continue;
    const agents = busy.get(item.place.block) ?? new Map();
    agents.set(item.agent, [...(agents.get(item.agent) ?? []), item]);
    busy.set(item.place.block, agents);
  }
  for (const [index, agents] of busy) {
    const box = plan.blocks[index];
    let ring = 0;
    for (const items of agents.values()) {
      const { colour } = items[0];
      const holding = items.some((item) => item.kind === 'lease');
      const moving = items.some((item) => item.recent && item.kind === 'lease') && !calm.matches;
      const beat = moving ? 0.5 + 0.5 * Math.sin(time / 300) : 0.4;
      paint.save();
      paint.beginPath();
      paint.roundRect(box.x - 3 - ring, box.y - 3 - ring, box.w + 6 + ring * 2, box.h + 6 + ring * 2, 9 + ring);
      paint.strokeStyle = colour;
      paint.lineWidth = 2.6;
      if (holding) {
        paint.globalAlpha = 0.1 + 0.08 * beat;
        paint.fillStyle = colour;
        paint.fill();
        paint.globalAlpha = 1;
        paint.shadowColor = colour;
        paint.shadowBlur = 14 + 18 * beat;
      } else {
        paint.setLineDash([7, 5]);
      }
      paint.stroke();
      paint.restore();
      ring += 5;
    }
  }

  // From the agent to the work.
  for (const item of placed) {
    if (item.place.block === -1) continue;
    const from = agentAt(state.agents.findIndex((agent) => agent.id === item.agent));
    const to = targetOf(item);
    const bend = Math.max(40, (to.x - from.x) * 0.45);
    paint.save();
    paint.strokeStyle = item.colour;
    paint.fillStyle = item.colour;
    paint.shadowColor = item.colour;
    paint.shadowBlur = item.kind === 'lease' ? 10 : 0;
    paint.lineWidth = item.kind === 'lease' ? 2.4 : 1.3;
    paint.globalAlpha = item.kind === 'lease' ? 0.95 : 0.6;
    if (item.kind === 'intent') paint.setLineDash([5, 6]);
    paint.beginPath();
    paint.moveTo(from.x, from.y);
    paint.bezierCurveTo(from.x + bend, from.y, to.x - bend, to.y, to.x, to.y);
    paint.stroke();
    if (item.kind === 'lease' && item.recent && !calm.matches) {
      for (let n = 0; n < 4; n++) {
        const at = along(from, to, (time / 1500 + n / 4) % 1);
        paint.beginPath();
        paint.arc(at.x, at.y, 3.2, 0, 7);
        paint.fill();
      }
    }
    paint.restore();
    if (item.place.dots.length > 0 && !item.place.whole) {
      paint.beginPath();
      paint.arc(to.x, to.y, 5.5, 0, 7);
      if (item.kind === 'lease') {
        paint.fillStyle = item.colour;
        paint.fill();
      }
      paint.lineWidth = 2;
      paint.strokeStyle = item.overlaps ? CLASH : item.kind === 'lease' ? '#fff' : item.colour;
      paint.stroke();
    }
  }

  // Words last, so that nothing runs over them.
  for (const [index, agents] of busy) {
    const box = plan.blocks[index];
    let x = box.x + 6;
    for (const [id, items] of agents) {
      const { kind, tag: number } = shortLabel(state.agents.find((agent) => agent.id === id)?.label ?? '');
      const clash = items.some((item) => item.overlaps);
      x += tag(agents.size > 1 ? number || kind : `${kind} ${number}`.trim(), x, box.y + box.h + 3, clash ? CLASH : items[0].colour, clash ? '#fff' : '#05070f') + 4;
      const files = items.filter((item) => item.kind === 'lease' && !item.place.whole).sort((a, b) => b.lastActive - a.lastActive);
      const shown = new Set();
      for (const item of files) {
        const { y } = targetOf(item);
        // Labels of neighbouring files would lie on each other.
        if ([...shown].some((other) => Math.abs(other - y) < 19)) continue;
        shown.add(y);
        const isNew = item.place.dots.length === 0;
        tag(`${isNew ? 'new: ' : ''}${lastPart(item.resource)}`, isNew ? box.x + box.w + 8 : targetOf(item).x + 10, y, '#05070fe6', item.colour);
      }
    }
  }
}

function drawHover() {
  const { dot, block } = hover;
  if (dot === -1 && block === -1) return;
  paint.save();
  paint.globalCompositeOperation = 'lighter';
  paint.strokeStyle = '#ffe9a8';
  paint.lineWidth = 1.5;
  paint.globalAlpha = dot === -1 ? 0.55 : 0.95;
  paint.beginPath();
  for (const link of plan.links) {
    const touches = dot === -1 ? link.some((end) => plan.dots[end].block === block) : link.includes(dot);
    if (touches) trace(paint, link);
  }
  paint.stroke();
  paint.restore();
  if (dot !== -1) {
    paint.beginPath();
    paint.arc(plan.dots[dot].x, plan.dots[dot].y, 6, 0, 7);
    paint.strokeStyle = '#fff';
    paint.lineWidth = 2;
    paint.stroke();
  }
}

/** @param {number} time */
function draw(time) {
  requestAnimationFrame(draw);
  const moving = !calm.matches && placed.some((item) => item.recent && item.kind === 'lease');
  if (!loaded || !(moving || dirty)) return;
  dirty = false;
  const ratio = devicePixelRatio || 1;
  paint.setTransform(1, 0, 0, 1, 0, 0);
  paint.clearRect(0, 0, canvas.width, canvas.height);
  paint.globalAlpha = hover.dot !== -1 || hover.block !== -1 ? 0.6 : 1;
  paint.drawImage(still, 0, 0);
  paint.globalAlpha = 1;
  paint.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawWork(time);
  drawHover();
  drawAgents(time);
}

// ---------------------------------------------------------------- words

/** @param {number} time */
const clock = (time) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
/** @param {number} from */
function ago(from) {
  const seconds = Math.max(0, Math.round((state.now - from) / 1000));
  return seconds < 5 ? 'now' : seconds < 60 ? `${seconds} s ago` : `${Math.round(seconds / 60)} min ago`;
}
/** @param {Work} item */
const doing = (item) => (item.kind === 'intent' ? 'planned' : item.byEditing ? 'editing' : 'holding');

function writeWords() {
  const connected = state.agents.filter((agent) => agent.running).length;
  const files = map.blocks.reduce((sum, block) => sum + block.files.length + block.hidden, 0);
  document.title = `${map.name} live view`;
  element('name').textContent = map.name;
  element('summary').textContent = `${map.blocks.length} folders, ${files} files, ${map.links.length} connections, ${connected} ${connected === 1 ? 'agent' : 'agents'} connected`;

  const rows = [...placed]
    .sort((a, b) => Number(a.kind === 'intent') - Number(b.kind === 'intent') || b.lastActive - a.lastActive)
    .map((item) => {
      const row = document.createElement('tr');
      const cells = [
        nameOf(item.agent),
        item.overlaps ? `${doing(item)}, overlap` : doing(item),
        folderOf(item.place.block),
        item.place.whole ? 'whole folder' : lastPart(item.resource),
        ago(item.lastActive),
        clock(item.expiresAt),
      ];
      row.append(...cells.map((text) => Object.assign(document.createElement('td'), { textContent: text })));
      const [agent, what] = row.children;
      agent.className = 'agent';
      /** @type {HTMLElement} */ (agent).style.color = item.colour;
      if (item.overlaps) what.className = 'clash';
      row.title = item.note === undefined ? item.resource : `${item.resource}: ${item.note}`;
      return row;
    });
  if (rows.length === 0) {
    const cell = Object.assign(document.createElement('td'), { className: 'empty', colSpan: 6 });
    cell.textContent = connected === 0 ? 'No agent is connected to this project.' : 'No agent holds or plans to change a file right now.';
    const row = document.createElement('tr');
    row.append(cell);
    rows.push(row);
  }
  element('work').replaceChildren(...rows);
}

/** @param {string} agent @param {string} text */
function tell(agent, text) {
  const line = document.createElement('li');
  const who = Object.assign(document.createElement('span'), { textContent: nameOf(agent) });
  who.style.color = colourOf(agent);
  line.append(Object.assign(document.createElement('time'), { textContent: clock(state.now) }), who, ` ${text}`);
  const feed = element('feed');
  feed.prepend(line);
  while (feed.children.length > 60) feed.lastElementChild?.remove();
}

/** @param {State} before @param {State} after */
function tellChanges(before, after) {
  const had = new Set(before.work.map((item) => item.id));
  const has = new Set(after.work.map((item) => item.id));
  const wasThere = new Set(before.agents.map((agent) => agent.id));
  const isThere = new Set(after.agents.map((agent) => agent.id));
  // Names come from the state, so what ended is told while the old one is still in place.
  for (const item of before.work) if (!has.has(item.id)) tell(item.agent, item.kind === 'lease' ? `let go of ${item.resource}` : `finished the plan for ${item.resource}`);
  for (const agent of before.agents) if (!isThere.has(agent.id)) tell(agent.id, 'left');
  state = after;
  for (const agent of after.agents) if (!wasThere.has(agent.id)) tell(agent.id, 'connected');
  for (const item of after.work) if (!had.has(item.id)) tell(item.agent, item.kind === 'lease' ? `took ${item.resource}` : `plans to change ${item.resource}`);
}

// ---------------------------------------------------------------- keeping up

function placeWork() {
  placed = state.work.map((item) => ({
    ...item,
    place: locate(plan, item.resource),
    colour: colourOf(item.agent),
    recent: state.now - item.lastActive < RECENT,
  }));
  dirty = true;
}

function arrange() {
  width = Math.max(1250, scene.clientWidth);
  height = Math.max(420, scene.clientHeight);
  plan = layout(map, width, height);
  hover = { dot: -1, block: -1 };
  element('tip').hidden = true;
  drawStill();
  placeWork();
}

/** @param {string} path */
async function ask(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(await response.text());
  return response.text();
}

async function refreshMap() {
  const text = await ask('api/map');
  if (text === mapText) return;
  mapText = text;
  map = JSON.parse(text);
  arrange();
  writeWords();
}

let mapAt = 0;
async function keepUp() {
  try {
    if (Date.now() - mapAt > MAP_EVERY) {
      await refreshMap();
      mapAt = Date.now();
    }
    const next = /** @type {State} */ (JSON.parse(await ask('api/state')));
    if (loaded) tellChanges(state, next);
    else state = next;
    placeWork();
    writeWords();
    loaded = true;
    element('problem').hidden = true;
  } catch (error) {
    element('problem').textContent = `This page is not up to date. Check that "context live" is still running. (${error instanceof Error ? error.message : String(error)})`;
    element('problem').hidden = false;
  }
  setTimeout(() => void keepUp(), STATE_EVERY);
}

scene.addEventListener('pointermove', (event) => {
  const frame = canvas.getBoundingClientRect();
  const x = event.clientX - frame.left;
  const y = event.clientY - frame.top;
  let dot = -1;
  let nearest = 8;
  plan.dots.forEach((d, i) => {
    const distance = Math.hypot(d.x - x, d.y - y);
    if (distance < nearest) [dot, nearest] = [i, distance];
  });
  const block = dot !== -1 ? plan.dots[dot].block : plan.blocks.findIndex((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  if (dot !== hover.dot || block !== hover.block) {
    hover = { dot, block };
    dirty = true;
  }
  const tip = element('tip');
  tip.hidden = block === -1;
  if (block === -1) return;
  const box = plan.blocks[block];
  const uses = plan.links.filter(([from]) => (dot === -1 ? plan.dots[from].block === block : from === dot)).length;
  const usedBy = plan.links.filter(([, to]) => (dot === -1 ? plan.dots[to].block === block : to === dot)).length;
  const here = placed.filter((item) => (dot === -1 ? item.place.block === block : item.place.dots.includes(dot)));
  tip.textContent = [
    dot === -1 ? folderOf(block) : plan.dots[dot].id,
    dot === -1 ? `${box.count + box.hidden} files${box.hidden > 0 ? `, ${box.hidden} not shown` : ''}` : '',
    `imports ${uses}, imported by ${usedBy}`,
    ...new Set(here.map((item) => `${doing(item)}: ${nameOf(item.agent)}${item.note === undefined || item.kind === 'lease' ? '' : `, ${item.note}`}`)),
  ].filter((line) => line !== '').join('\n');
  tip.style.left = `${Math.min(x + 16, scene.scrollLeft + scene.clientWidth - tip.offsetWidth - 8)}px`;
  tip.style.top = `${Math.min(y + 16, height - tip.offsetHeight - 8)}px`;
});
scene.addEventListener('pointerleave', () => {
  hover = { dot: -1, block: -1 };
  element('tip').hidden = true;
  dirty = true;
});
new ResizeObserver(() => {
  if (mapText !== '') arrange();
}).observe(scene);

requestAnimationFrame(draw);
void keepUp();
