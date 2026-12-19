const api = window.agentRoom;
const $ = (id) => document.getElementById(id);
// The same page runs in the settings window (?window=settings): there it shows only the settings.
const PAGE = new URLSearchParams(location.search);
const SETTINGS_WINDOW = PAGE.get('window') === 'settings';
if (SETTINGS_WINDOW) {
  document.body.classList.add('settings-window');
  document.title = 'Tsunami: Ayarlar';
  document.querySelector('.brand span').textContent = 'Ayarlar';
}

const promptEl = $('prompt');
const statusEl = $('status');
const sendBtn = $('send');
const relayBtn = $('relay');

let sites = [];
let activeId = null;
let mode = 'web';
let sendKey = 'ctrl-enter';
const targets = new Set();

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function button(label, onClick, cls) {
  const b = el('button', cls, label);
  b.addEventListener('click', onClick);
  return b;
}

// ---- Logos ----
// Files in logos/ (e.g. claude.svg). Every site / agent app maps to one; without a file the badge shows the initial.

const KNOWN = {
  claude: { name: 'Claude', color: '#D97757', logo: 'claude' },
  'claude-code': { name: 'Claude Code', color: '#D97757', logo: 'claude' },
  gemini: { name: 'Gemini', color: '#4285F4', logo: 'gemini' },
  'gemini-cli': { name: 'Gemini CLI', color: '#4285F4', logo: 'gemini' },
  antigravity: { name: 'Antigravity', color: '#4285F4', logo: 'antigravity' },
  chatgpt: { name: 'ChatGPT', color: '#10A37F', logo: 'openai' },
  codex: { name: 'Codex', color: '#10A37F', logo: 'openai' },
  deepseek: { name: 'DeepSeek', color: '#4D6BFE', logo: 'deepseek' },
  cursor: { name: 'Cursor', color: '#3a3e44', logo: 'cursor' },
  copilot: { name: 'GitHub Copilot', color: '#8957E5', logo: 'copilot' },
  'copilot-cli': { name: 'Copilot CLI', color: '#8957E5', logo: 'copilot' },
};
const logoFiles = new Map(); // 'claude' -> 'claude.svg'

function logo(key, { name, size = '', status = null } = {}) {
  const info = KNOWN[key] || {};
  const file = logoFiles.get(info.logo || key);
  const badge = el('span', `logo ${size} ${file ? '' : 'letter'}`);
  badge.title = name || info.name || key || '';
  if (file) {
    const img = el('img');
    img.src = `logos/${file}`;
    img.alt = '';
    badge.append(img);
  } else {
    badge.style.setProperty('--c', info.color || '#3a3e44');
    badge.textContent = (name || info.name || key || '?').trim().charAt(0).toLocaleUpperCase('tr');
  }
  if (status) badge.append(el('i', `dot ${status}`));
  return badge;
}

// ---- Layout: side panels ----

const SIZE = {
  left: { def: 264, min: 180, max: 560 },
  right: { def: 280, min: 200, max: 600 },
};
const MIN_CENTER = 360; // the chat / site view never gets narrower than this
const ACT_W = 48; // activity bar at the far left (VS Code style)
const LEFT_VIEWS = ['files', 'activity', 'history', 'ideas'];
let panels = { left: true, right: true, view: 'files' }; // left: bar + side panel shown at all; view: '' = side panel closed
let lastView = 'files'; // reopened by Ctrl+B
// Width the whole left side takes: the bar, plus the side panel when a view is open.
const leftTotal = () => (panels.left ? ACT_W + (panels.view ? widths.left : 0) : 0);
let widths = { left: SIZE.left.def, right: SIZE.right.def, stage: 0 }; // stage 0: automatic

// Keeps a side panel in range and leaves room for the center.
function clampSide(side, w) {
  const other = side === 'left' ? ACT_W + (panels.right ? widths.right : 0) : leftTotal();
  const max = Math.min(SIZE[side].max, window.innerWidth - other - MIN_CENTER);
  return Math.round(Math.max(SIZE[side].min, Math.min(max, w)));
}

function applyPanels() {
  document.body.classList.toggle('no-left', !panels.left);
  document.body.classList.toggle('no-side', !panels.view);
  document.body.classList.toggle('no-right', !panels.right);
  $('toggle-left').classList.toggle('on', panels.left);
  $('toggle-right').classList.toggle('on', panels.right);
  for (const b of document.querySelectorAll('#actbar .act-btn')) b.classList.toggle('on', b.dataset.view === panels.view);
  for (const v of document.querySelectorAll('#left .side-view')) v.hidden = v.dataset.view !== panels.view;
  // --left: everything left of the center (bar + side panel); --side-w: the side panel alone.
  document.documentElement.style.setProperty('--actbar', `${ACT_W}px`);
  document.documentElement.style.setProperty('--side-w', `${widths.left}px`);
  document.documentElement.style.setProperty('--left', `${leftTotal()}px`);
  document.documentElement.style.setProperty('--right', `${widths.right}px`);
  api.setSides(leftTotal(), panels.right ? widths.right : 0);
  applyStageWidth();
}

function applyStageWidth() {
  const stage = $('voice-stage');
  if (!stage) return;
  const body = $('mcp-body');
  let w = widths.stage;
  if (w && body?.clientWidth) w = Math.max(220, Math.min(body.clientWidth - 280, w));
  stage.classList.toggle('fixed', !!w);
  stage.style.width = w ? `${w}px` : '';
}

// Drag a .resizer: the width follows the pointer and is saved when the button is let go.
function startResize(e) {
  const handle = e.currentTarget;
  const side = handle.dataset.side;
  if (e.button !== 0) return;
  e.preventDefault();
  handle.setPointerCapture(e.pointerId);
  handle.classList.add('drag');
  document.body.classList.add('resizing');
  const startX = e.clientX;
  const start = side === 'stage' ? $('voice-stage').getBoundingClientRect().width : widths[side];
  let frame = 0;
  const move = (ev) => {
    const dx = ev.clientX - startX;
    if (side === 'stage') widths.stage = Math.round(start + dx);
    else widths[side] = clampSide(side, start + (side === 'left' ? dx : -dx));
    if (!frame) frame = requestAnimationFrame(() => ((frame = 0), applyPanels()));
  };
  const end = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    handle.classList.remove('drag');
    document.body.classList.remove('resizing');
    if (side === 'stage') {
      applyStageWidth();
      widths.stage = parseInt($('voice-stage').style.width, 10) || 0;
    }
    applyPanels();
    api.setSettings({ leftWidth: widths.left, rightWidth: widths.right, stageWidth: widths.stage });
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

document.querySelectorAll('.resizer').forEach((h) => {
  h.addEventListener('pointerdown', startResize);
  h.addEventListener('dblclick', () => {
    const side = h.dataset.side;
    widths[side] = side === 'stage' ? 0 : SIZE[side].def;
    applyPanels();
    api.setSettings({ leftWidth: widths.left, rightWidth: widths.right, stageWidth: widths.stage });
  });
});
window.addEventListener('resize', () => {
  const l = clampSide('left', widths.left);
  const r = clampSide('right', widths.right);
  if (l !== widths.left || r !== widths.right) {
    widths.left = l;
    widths.right = r;
  }
  applyPanels();
});
$('toggle-left').addEventListener('click', () => api.setSettings({ leftPanel: !panels.left }));
// Activity bar: an icon opens its view; the open one closes the side panel (the bar stays).
function showLeftView(view) {
  if (view) lastView = view;
  const patch = { leftView: view };
  if (!panels.left) patch.leftPanel = true;
  api.setSettings(patch);
}
for (const b of document.querySelectorAll('#actbar .act-btn')) {
  b.addEventListener('click', () => showLeftView(panels.left && panels.view === b.dataset.view ? '' : b.dataset.view));
}
// Ctrl+B: open / close the side panel, like VS Code.
window.addEventListener('keydown', (e) => {
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'b') return;
  e.preventDefault();
  showLeftView(panels.left && panels.view ? '' : lastView);
});
$('toggle-right').addEventListener('click', () => api.setSettings({ rightPanel: !panels.right }));

// ---- Center views: the mode's own view, or history / settings covering it ----

let cover = null; // null | 'history' | 'settings' | 'file' | 'board'

function setCover(next) {
  if (SETTINGS_WINDOW) next = 'settings'; // the settings window shows nothing else
  cover = next;
  $('history-view').hidden = cover !== 'history';
  $('settings-panel').hidden = cover !== 'settings';
  const fileView = $('file-view');
  if (fileView) fileView.hidden = cover !== 'file';
  $('board-view').hidden = cover !== 'board';
  // Keep the bottom chat composer visible when viewing a shared file so you can talk to agents while inspecting code/diffs.
  document.body.classList.toggle('covered', cover === 'history' || cover === 'settings');
  document.body.classList.toggle('settings', cover === 'settings');
  if (cover === 'settings') loadTrash();
  document.body.classList.toggle('file-open', cover === 'file');
  if (cover !== 'history') markSession(null);
  if (typeof renderWsFiles === 'function') renderWsFiles();
  if (typeof placeComposer === 'function' && $('chat-col')) placeComposer();
  api.setCovered(!!cover);
}

document.addEventListener('keydown', (e) => {
  if (SETTINGS_WINDOW) {
    if (e.key === 'Escape' && !e.target.closest?.('select, textarea, input:not([type="range"]):not([type="checkbox"])')) window.close();
    return;
  }
  if (e.key === 'Escape' && cover && !mention) setCover(null);
  else if (e.key === 'Escape' && !cover && !mention && voiceState.speaking && api.voice?.stop) {
    api.voice.stop().catch(() => {});
  }
});

// ---- Mode: Web / MCP ----

// In the room (MCP mode) the composer sits at the bottom of the chat column, so with the stage open it is
// under the chat only. In web mode, and while a shared file is open, it is the bar under the center.
const bottomEl = $('bottom');
const bottomHome = bottomEl.parentNode;
const bottomNext = bottomEl.nextSibling;
function placeComposer() {
  const inChat = mode === 'mcp' && !cover && !SETTINGS_WINDOW;
  const col = $('chat-col');
  if (inChat && bottomEl.parentNode !== col) col.append(bottomEl);
  else if (!inChat && bottomEl.parentNode !== bottomHome) bottomHome.insertBefore(bottomEl, bottomNext);
  document.body.classList.toggle('composer-in-chat', inChat);
}

function setMode(next) {
  mode = next;
  const sw = document.querySelector('.modeswitch');
  sw.dataset.mode = mode;
  sw.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  document.body.classList.toggle('mcp', mode === 'mcp');
  $('mcp-view').hidden = mode !== 'mcp';
  $('right-web').hidden = mode !== 'web';
  $('right-mcp').hidden = mode !== 'mcp';
  api.setMode(mode);
  if (cover) setCover(null);
  placeComposer();
}
document.querySelectorAll('.modeswitch button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

// ---- Web mode: sites in the right panel ----

function nameOf(id) {
  return sites.find((s) => s.id === id)?.name ?? id;
}

function showStatus(results) {
  statusEl.replaceChildren(
    ...results.flatMap((r, i) => {
      const span = el('span', r.ok ? null : 'err', r.ok ? `${nameOf(r.id)}: gönderildi` : `${nameOf(r.id)}: ${r.error}`);
      return i ? [document.createTextNode('  ·  '), span] : [span];
    }),
  );
}

function renderSites() {
  $('sites').replaceChildren(
    ...sites.map((s) => {
      const li = el('li', `click ${s.id === activeId ? 'on' : ''}`);
      const name = el('span', 'name');
      name.append(el('b', null, s.name), el('span', 'sub', s.id === activeId ? 'açık' : targets.has(s.id) ? 'gönderime dahil' : 'dahil değil'));

      const sw = el('label', 'switch');
      sw.title = 'Gönderime dahil et';
      sw.style.setProperty('--c', s.color);
      const box = el('input');
      box.type = 'checkbox';
      box.checked = targets.has(s.id);
      box.addEventListener('click', (e) => e.stopPropagation());
      box.addEventListener('change', () => {
        box.checked ? targets.add(s.id) : targets.delete(s.id);
        api.setTargets([...targets]);
        renderSites();
      });
      sw.addEventListener('click', (e) => e.stopPropagation());
      sw.append(box, el('i'));

      li.append(logo(s.id, { name: s.name }), name, sw);
      li.addEventListener('click', () => select(s.id));
      return li;
    }),
  );
}

function select(id) {
  activeId = id;
  api.show(id);
  if (cover) setCover(null);
  renderSites();
}

async function sendAll() {
  closeMentions();
  const raw = promptEl.value.trim();
  if (mode === 'mcp') return sendRoom(raw);
  const { ids, text } = parseMentions(raw);
  const to = ids.length ? ids : [...targets];
  if (!text || !to.length) return;
  sendBtn.disabled = true;
  try {
    showStatus(await api.send(to, text));
    promptEl.value = '';
    paintPrompt();
  } finally {
    sendBtn.disabled = false;
  }
}

async function relay() {
  const to = [...targets].filter((id) => id !== activeId);
  if (!activeId || !to.length) return;
  relayBtn.disabled = true;
  try {
    showStatus(await api.relay(activeId, to));
  } finally {
    relayBtn.disabled = false;
  }
}

$('reload').addEventListener('click', () => activeId && api.reload(activeId));
sendBtn.addEventListener('click', sendAll);
relayBtn.addEventListener('click', relay);
promptEl.addEventListener('keydown', (e) => {
  if (mentionKey(e)) return;
  if (e.key !== 'Enter' || e.isComposing) return;
  const send = sendKey === 'enter' ? !e.shiftKey && !e.ctrlKey : e.ctrlKey;
  if (send) {
    e.preventDefault();
    sendAll();
  }
});

// ---- @mentions: "@claude soru" sends only to the named AIs, "@all" to all of them ----
// Web mode: sites (all loaded ones, checked or not). MCP mode: agents in the room.
// In web mode the resolved mentions are removed from the text; in the room they stay so the agent sees it was addressed.

const MENTION_RE = /(^|\s)@([\p{L}\p{N}_.-]+)/gu;
const ALL = ['all', 'herkes', 'hepsi'];
const ALL_COLOR = '#8ab4ff';
const slug = (s) => s.toLocaleLowerCase('tr').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Text color for a mention: the AI's own color, lightened when it is too dark to read on the dark theme.
function mentionColor(key) {
  const c = KNOWN[key]?.color || '#a4a8ae';
  const n = parseInt(c.slice(1), 16);
  const lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum < 90 ? '#c9ccd1' : c;
}

// [{ id, handle, name, logoKey, aliases, color }]
function mentionCandidates() {
  if (mode === 'mcp') {
    const seen = new Map();
    return roomState.agents.map((a) => {
      let handle = slug(a.name) || a.client;
      if (seen.has(handle)) handle = `${handle}-${a.id.slice(0, 4)}`;
      seen.set(handle, true);
      return { id: a.id, handle, name: a.name, logoKey: a.client, aliases: [slug(a.name), a.client, a.id], color: mentionColor(a.client) };
    });
  }
  return sites.map((s) => ({ id: s.id, handle: s.id, name: s.name, logoKey: s.id, aliases: [s.id, slug(s.name)], color: mentionColor(s.id) }));
}

// A candidate, { all: true } for @all, or null.
function resolveMention(token, list) {
  const t = slug(token);
  if (ALL.includes(t)) return { all: true, color: ALL_COLOR };
  const exact = list.find((c) => c.handle === t) || list.find((c) => c.aliases.includes(t));
  if (exact) return exact;
  // A typo'd or shortened handle ("@copilot-cl") still counts when it is the start of exactly one handle.
  const pre = t.length >= 3 ? list.filter((c) => c.handle.startsWith(t)) : [];
  return pre.length === 1 ? pre[0] : null;
}

function parseMentions(raw) {
  const list = mentionCandidates();
  const ids = [];
  const text = raw
    .replace(MENTION_RE, (all, pre, token) => {
      const c = resolveMention(token, list);
      if (!c) return all;
      for (const id of c.all ? list.map((x) => x.id) : [c.id]) if (!ids.includes(id)) ids.push(id);
      return mode === 'mcp' ? all : pre;
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return { ids, text: mode === 'mcp' ? raw : text };
}

// Splits text into text nodes and colored mention spans (for the composer backdrop and chat bubbles).
function mentionNodes(text, list = mentionCandidates()) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(MENTION_RE)) {
    const at = m.index + m[1].length;
    const c = resolveMention(m[2], list) || resolveMention(m[2], knownCandidates);
    if (!c) continue;
    out.push(document.createTextNode(text.slice(last, at)));
    const span = el('span', 'mention', `@${m[2]}`);
    span.style.setProperty('--c', c.color);
    out.push(span);
    last = at + 1 + m[2].length;
  }
  out.push(document.createTextNode(text.slice(last)));
  return out;
}
// Old messages may name agents that left: still color them by their known handle.
const knownCandidates = Object.keys(KNOWN).map((k) => ({ id: k, handle: k, aliases: [k, slug(KNOWN[k].name)], color: mentionColor(k) }));

// Composer backdrop: the textarea text is transparent and this layer draws it, with colored mentions.
const backdrop = el('div', 'prompt-backdrop');
const promptWrap = el('div', 'prompt-wrap');
promptEl.before(promptWrap);
promptWrap.append(backdrop, promptEl);
function paintPrompt() {
  backdrop.replaceChildren(...mentionNodes(promptEl.value), document.createTextNode('\n'));
  backdrop.scrollTop = promptEl.scrollTop;
}
promptEl.addEventListener('scroll', () => (backdrop.scrollTop = promptEl.scrollTop));

// Picker: a row of chips above the composer.
const mentionsEl = el('div', 'mentions');
promptEl.closest('.composer').before(mentionsEl);
let mention = null; // { start, items, index }

function closeMentions() {
  if (!mention) return;
  mention = null;
  document.body.classList.remove('picking');
  mentionsEl.replaceChildren();
}

function updateMentions() {
  const pos = promptEl.selectionStart;
  const before = promptEl.value.slice(0, pos);
  const m = before.match(/(^|\s)@([\p{L}\p{N}_.-]*)$/u);
  if (!m) return closeMentions();
  const query = slug(m[2]);
  const list = mentionCandidates();
  const all = list.length > 1 ? [{ handle: 'all', name: 'Hepsine gönder', all: true, color: ALL_COLOR }] : [];
  const items = [...all, ...list].filter((c) => !query || c.handle.startsWith(query) || slug(c.name).includes(query));
  if (!items.length) return closeMentions();
  mention = { start: pos - m[2].length - 1, items, index: Math.min(mention?.index ?? 0, items.length - 1) };
  document.body.classList.add('picking');
  mentionsEl.replaceChildren(
    ...items.map((c, i) => {
      const chip = el('button', `mchip ${i === mention.index ? 'on' : ''}`);
      chip.type = 'button';
      chip.title = c.name;
      chip.style.setProperty('--c', c.color);
      const icon = c.all ? el('span', 'logo xs all', '∗') : logo(c.logoKey, { name: c.name, size: 'xs' });
      chip.append(icon, el('span', null, `@${c.handle}`));
      chip.addEventListener('mousedown', (e) => {
        e.preventDefault();
        pickMention(i);
      });
      return chip;
    }),
  );
}

function pickMention(i) {
  const c = mention?.items[i];
  if (!c) return;
  const v = promptEl.value;
  const end = promptEl.selectionStart;
  const insert = `@${c.handle} `;
  promptEl.value = v.slice(0, mention.start) + insert + v.slice(end);
  const caret = mention.start + insert.length;
  promptEl.setSelectionRange(caret, caret);
  closeMentions();
  paintPrompt();
  promptEl.focus();
}

// Returns true when the picker used the key.
function mentionKey(e) {
  if (!mention || e.isComposing) return false;
  const n = mention.items.length;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') mention.index = (mention.index + 1) % n;
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') mention.index = (mention.index - 1 + n) % n;
  else if (e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey)) return e.preventDefault(), pickMention(mention.index), true;
  else if (e.key === 'Escape') return e.preventDefault(), closeMentions(), true;
  else return false;
  e.preventDefault();
  updateMentions();
  return true;
}

promptEl.addEventListener('input', () => {
  paintPrompt();
  updateMentions();
});
promptEl.addEventListener('click', updateMentions);
promptEl.addEventListener('blur', () => setTimeout(closeMentions, 100));

// ---- MCP mode: agents in the right panel, room chat in the center ----

const STATUS_LABEL = { listening: 'dinliyor', connected: 'bağlı, dinlemiyor' };
const DELIVERY_LABEL = { queued: 'bekliyor', delivered: 'teslim edildi', read: 'okundu', replied: 'cevapladı' };
const LATE_MS = 60_000;
const SETUP_CLIENTS = ['claude-code', 'cursor', 'antigravity', 'copilot-cli'];
let roomState = { agents: [], messages: [], running: [] };

let planMode = false;
let savedPlanner = '';

function updatePromptPlaceholder() {
  if (planMode) {
    promptEl.placeholder = `Planlanacak işi yaz… (aktif proje: ${board?.project?.name || 'seçilmedi'})`;
  } else {
    promptEl.placeholder = sendKey === 'enter' ? 'Mesaj yaz… (Enter: gönder)' : 'Mesaj yaz… (Ctrl+Enter: gönder)';
  }
}

function renderPlannerSelect() {
  const sel = $('set-planner');
  if (!sel) return;
  const names = [...new Set((roomState.agents || []).map((a) => a.name))];
  if (savedPlanner && !names.some((n) => n.toLowerCase() === savedPlanner.toLowerCase())) names.push(savedPlanner);
  sel.replaceChildren(
    Object.assign(el('option', null, 'otomatik'), { value: '' }),
    ...names.map((n) => Object.assign(el('option', null, n), { value: n })),
  );
  sel.value = names.find((n) => n.toLowerCase() === savedPlanner.toLowerCase()) ?? '';
}

let roomSending = false;

async function sendRoom(text) {
  if (roomSending) return;
  const savedAtts = Array.isArray(pendingAtts) ? pendingAtts.slice() : [];
  const attIds = savedAtts.map((a) => a.id);
  if (!text && !attIds.length) return;
  if (!planMode && !roomState.agents.length) {
    statusEl.textContent = 'Odada ajan yok. Sağ panelden bir ajanı bağla ve davet metnini ona yapıştır.';
    return;
  }
  const savedText = promptEl.value;
  const restoreComposer = () => {
    if (!promptEl.value && savedText) {
      promptEl.value = savedText;
      paintPrompt();
    }
    if (savedAtts.length && !pendingAtts.length && typeof renderPendingAttachments === 'function') {
      pendingAtts = savedAtts;
      renderPendingAttachments();
    }
  };
  roomSending = true;
  sendBtn.disabled = true;
  promptEl.value = '';
  paintPrompt();
  if (attIds.length && typeof clearPendingAttachments === 'function') clearPendingAttachments();
  try {
    if (planMode) {
      const res = await api.plan.start(text, attIds);
      if (!res?.ok) {
        restoreComposer();
        statusEl.textContent = res?.error || 'Planlama başlatılamadı.';
        return;
      }
      statusEl.textContent = `Planlama başlatıldı (plan: ${res.planId}, planlayıcı: ${res.planner}).`;
      activePlan = res.planId;
      renderBoard(res);
      setCover('board');
      setProjTab('board');
      return;
    }
    const { ids } = parseMentions(text);
    const res = await api.postRoom(text, ids, attIds);
    const who = ids.map((id) => roomState.agents.find((a) => a.id === id)?.name).filter(Boolean);
    statusEl.textContent = who.length ? `${who.join(', ')} ajanına özel gönderildi.` : `${res.recipients} ajana gönderildi.`;
  } catch (e) {
    restoreComposer();
    statusEl.textContent = e?.message || 'Mesaj gönderilemedi.';
  } finally {
    roomSending = false;
    sendBtn.disabled = false;
  }
}

function renderAgents() {
  $('agents').replaceChildren(
    ...(roomState.agents.length
      ? roomState.agents.map((a) => {
          const li = el('li');
          li.title = `${a.client} · ${STATUS_LABEL[a.status]}`;
          const name = el('span', 'name');
          name.append(el('b', null, a.name), el('span', 'sub', [STATUS_LABEL[a.status], usageLine(a.client)].filter(Boolean).join(' · ')));
          const btns = el('span', 'btns');
          if (a.status !== 'listening') {
            btns.append(
              button('Dürt', async () => {
                await api.nudge(a.id);
                statusEl.textContent = `${a.name} için "dinlemeye dön" metni panoya kopyalandı. Ajanın sohbetine yapıştır.`;
              }),
            );
          }
          btns.append(button('Çıkar', () => api.kick(a.id)));
          li.append(logo(a.client, { name: a.name, status: a.status }), name, btns);
          return li;
        })
      : [el('li', 'empty', 'Henüz kimse katılmadı.')]),
  );

  const joined = new Set(roomState.agents.map((a) => a.client));
  $('running').replaceChildren(
    ...(roomState.running.length
      ? roomState.running.map((r) => {
          const li = el('li');
          const name = el('span', 'name');
          name.append(el('b', null, r.name), el('span', 'sub', [joined.has(r.client) ? 'odada' : 'odaya bağlı değil', usageLine(r.client)].filter(Boolean).join(' · ')));
          li.append(logo(r.client, { name: r.name, status: joined.has(r.client) ? 'listening' : 'off' }), name);
          return li;
        })
      : [el('li', 'empty', 'Ajan uygulaması bulunamadı.')]),
  );

  $('server').textContent = roomState.mcpError
    ? `MCP hatası: ${roomState.mcpError}`
    : roomState.mcpUrl || 'MCP sunucusu başlıyor…';
}

function renderSetup() {
  $('setup').replaceChildren(
    ...SETUP_CLIENTS.map((client) => {
      const name = KNOWN[client].name;
      const li = el('li');
      const btns = el('span', 'btns');
      btns.append(
        button('Kur', async () => {
          const res = await api.install(client);
          statusEl.textContent = res.message.split('\n').join('  ');
        }),
        button('Davet', async () => {
          await api.invite(client);
          statusEl.textContent = `${name} davet metni panoya kopyalandı. Ajanın sohbetine yapıştır.`;
        }),
      );
      const label = el('span', 'name');
      label.append(el('b', null, name));
      li.append(logo(client, { name, size: 'sm' }), label, btns);
      return li;
    }),
  );
}

// Copy icon in the bubble's top right corner; shows a check for a moment after copying.
const COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function copyButton(text) {
  const btn = el('button', 'copy');
  btn.type = 'button';
  btn.title = 'Kopyala';
  btn.setAttribute('aria-label', 'Mesajı kopyala');
  btn.innerHTML = COPY_ICON;
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text || '');
      btn.innerHTML = CHECK_ICON;
      btn.classList.add('done');
      setTimeout(() => {
        btn.innerHTML = COPY_ICON;
        btn.classList.remove('done');
      }, 1200);
    } catch {
      btn.title = 'Kopyalanamadı';
    }
  });
  return btn;
}

// One chat message: logo beside the bubble (agents on the left, you on the right without a logo).
// Footer: who has read it on the bottom left, the time on the bottom right.
function messageRow({ user, client, name, time, text, extra = [], tag = null, readers = null }) {
  const row = el('div', `row-msg ${user ? 'user' : 'agent'}`);
  const box = el('div', 'msg');
  const head = el('div', 'head');
  head.append(el('b', null, name));
  if (tag) head.append(el('span', 'tag', tag));
  const body = el('div', 'body');
  body.append(...mentionNodes(text));
  const foot = el('div', 'foot');
  foot.append(readers || el('span'), el('span', 'time', time));
  box.append(copyButton(text), head, body, ...extra, foot);
  if (!user) row.append(logo(client, { name }));
  row.append(box);
  return row;
}

function renderFeed() {
  const feed = $('feed');
  const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
  const now = Date.now();
  const msgs = roomState.messages;
  feed.replaceChildren(
    ...(msgs.length
      ? msgs.map((m) => {
          if (m.kind === 'system') return el('div', 'msg system', m.text);
          const extra = [];
          if (m.attachments?.length && typeof renderMessageAttachments === 'function') {
            extra.push(renderMessageAttachments(m.attachments));
          }
          // Readers: logos of agents that read the message overlap; the rest sit beside them in gray.
          let readers = null;
          if (m.deliveries.length) {
            readers = el('div', 'readers');
            const seen = el('div', 'stack');
            const unseen = el('div', 'stack');
            for (const d of m.deliveries) {
              const read = d.status === 'read' || d.status === 'replied';
              const late = d.status === 'queued' && now - m.ts > LATE_MS;
              const badge = logo(d.client, { name: d.name, size: 'xs' });
              badge.title = `${d.name}: ${late ? 'dinlemiyor' : DELIVERY_LABEL[d.status]}`;
              if (!read) badge.classList.add('unread');
              (read ? seen : unseen).append(badge);
            }
            if (seen.childElementCount) readers.append(seen);
            if (unseen.childElementCount) readers.append(unseen);
          }
          return messageRow({
            user: m.from === 'user',
            client: m.fromClient,
            name: m.fromName,
            time: new Date(m.ts).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }),
            text: m.text,
            extra,
            readers,
          });
        })
      : [emptyRoom()]),
  );
  if (atBottom) feed.scrollTop = feed.scrollHeight;
}

// Empty room: sleeping agents around a table, then the hint.
function emptyRoom() {
  const box = el('div', 'empty-state empty-room');
  const img = el('img');
  img.src = 'img/empty-room.png';
  img.alt = '';
  img.draggable = false;
  const names = SETUP_CLIENTS.map((c) => KNOWN[c]?.name || c);
  const list = `${names.slice(0, -1).join(', ')} ve ${names[names.length - 1]}`;
  box.append(
    img,
    el('div', 'empty-room-title', 'Oda şu an boş'),
    el('div', 'empty-room-hint', `${list} bu odaya katılabilir. Sağ paneldeki Bağlan bölümünde ajanın yanındaki Kur'a bir kez bas, sonra Davet'e basıp panoya kopyalanan metni o ajanın sohbetine yapıştır.`),
  );
  return box;
}

function renderRoom(view) {
  roomState = view;
  renderAgents();
  renderPlannerSelect();
  renderUsage();
  if (!$('resume-card').hidden) renderResumeTo();
  renderFeed();
  if (typeof renderVoiceStage === 'function') renderVoiceStage();
  if (typeof renderVoiceAgents === 'function') renderVoiceAgents();
  if (typeof renderActivity === 'function') renderActivity();
}

api.onRoom(renderRoom);

// "Sohbetten kaydet": ask the planner agent to save ideas/decisions/research from this chat as notes.
$('capture-chat').addEventListener('click', async () => {
  const btn = $('capture-chat');
  btn.disabled = true;
  try {
    const res = await api.notes.captureChat();
    statusEl.textContent = res?.ok ? `Sohbet kaydı ${res.planner} ajanına gönderildi.` : res?.error || 'Sohbet kaydı başlatılamadı.';
  } finally {
    btn.disabled = false;
  }
});

// "+": new chat. The room log clears, history starts a new session, and every agent is told to switch.
$('new-chat').addEventListener('click', async () => {
  const btn = $('new-chat');
  btn.disabled = true;
  try {
    await api.newChat();
  } finally {
    btn.disabled = false;
  }
});

// ---- History: list in the left panel, messages in the center ----

const histSessionsEl = $('hist-sessions');
const histFeedEl = $('hist-feed');
const histSearchEl = $('hist-search');
let histSession = null;
let histSessionInfo = null;
let histMode = null; // 'session' | 'search' | 'thread'
let histBack = null;

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}
function fmtDate(ts) {
  return new Date(ts).toLocaleString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function dayGroup(ts) {
  const d = new Date(ts);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.floor((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86_400_000);
  if (diff <= 0) return 'Bugün';
  if (diff === 1) return 'Dün';
  if (diff < 7) return 'Bu hafta';
  return d.toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' });
}

function highlightSession(id) {
  histSessionsEl.querySelectorAll('.session').forEach((s) => s.classList.toggle('on', s.dataset.id === id));
}

function markSession(id, info = undefined) {
  histSession = id;
  if (info !== undefined) histSessionInfo = info;
  highlightSession(id);
}

function histHeaderName(m) {
  if (!m.to.length) return m.from;
  // Agent replies in the MCP room go to the whole room (you + connected agents); listing only peer agents was misleading.
  if (m.channel === 'room' && m.fromChannel === 'agent') return m.from;
  return `${m.from} → ${m.to.join(', ')}`;
}

function histRow(m, { showDate = false } = {}) {
  if (m.kind === 'system') return el('div', 'msg system', m.text);
  const extra = [];
  if (m.replyTo || m.relayOf) {
    const link = el('div', 'link', m.relayOf ? '↳ aktarılan cevabı göster' : '↳ konuşma zincirini göster');
    link.addEventListener('click', () => showThread(m.id));
    extra.push(link);
  }
  const row = messageRow({
    user: m.fromChannel === 'user',
    client: m.fromClient,
    name: histHeaderName(m),
    time: showDate ? fmtDate(m.ts) : fmtTime(m.ts),
    text: m.text,
    extra,
    tag: m.kind === 'relay' ? 'aktarım' : m.channel === 'web' ? 'web' : 'oda',
  });
  row.dataset.id = m.id;
  return row;
}

async function loadHistoryList() {
  const [sessions, stats] = await Promise.all([api.historySessions(), api.historyStats()]);
  const activeId = histMode === 'search' ? null : histSession;
  const nodes = [];
  let group = null;
  for (const s of sessions) {
    if (s.id === histSession) histSessionInfo = s;
    const g = dayGroup(s.lastAt);
    if (g !== group) nodes.push(el('div', 'group', (group = g)));
    const item = el('div', `session ${s.id === activeId ? 'on' : ''}`);
    item.dataset.id = s.id;
    const meta = el('div', 'meta');
    if (s.clients?.length) {
      const logos = el('span', 'logos');
      for (const c of s.clients.slice(0, 4)) logos.append(logo(c.client, { name: c.name, size: 'sm' }));
      meta.append(logos);
    }
    meta.append(el('span', null, `${fmtTime(s.lastAt)} · ${s.count} mesaj`));
    if (s.current) meta.append(el('span', 'now', '· şimdi'));
    const del = el('button', 'icon session-del');
    del.type = 'button';
    del.title = 'Sohbeti sil';
    del.setAttribute('aria-label', 'Sohbeti sil');
    del.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteSession(s);
    });
    item.append(el('div', 'pre', s.preview || '(boş)'), meta, del);
    item.addEventListener('click', () => {
      histSearchEl.value = '';
      openSession(s.id, s);
    });
    nodes.push(item);
  }
  histSessionsEl.replaceChildren(...(nodes.length ? nodes : [el('div', 'group', 'Henüz kayıtlı mesaj yok')]));
  $('hist-stats').textContent = `${stats.messages} mesaj · ${stats.sessions} oturum · ${stats.edges} bağ`;
}

async function deleteSession(s) {
  const name = s.preview ? `"${s.preview.slice(0, 60)}"` : 'Bu sohbet';
  if (!confirm(`${name} (${s.count} mesaj) kalıcı olarak silinsin mi? Bu geri alınamaz.`)) return;
  const ok = await api.historyDelete(s.id).catch(() => false);
  if (!ok) {
    statusEl.textContent = 'Sohbet silinemedi.';
    return;
  }
  if (histSession === s.id) {
    markSession(null, null);
    if (cover === 'history' && histMode === 'session') setCover(null);
  }
  statusEl.textContent = 'Sohbet silindi.';
  loadHistoryList();
}

async function openSession(id, info = null, { keepScroll = false, focusId = null } = {}) {
  if (cover !== 'history') setCover('history');
  histMode = 'session';
  histBack = null;
  markSession(id, info || (id === histSession ? histSessionInfo : null));
  const meta = histSessionInfo;
  if (meta) $('history-title').textContent = meta.preview ? `${fmtDate(meta.startedAt)} · ${meta.preview}` : fmtDate(meta.startedAt);
  const msgs = await api.historySession(id);
  const atBottom = histFeedEl.scrollHeight - histFeedEl.scrollTop - histFeedEl.clientHeight < 40;
  histFeedEl.replaceChildren(...(msgs.length ? msgs.map((m) => histRow(m)) : [el('div', 'empty-state', 'Bu oturumda mesaj yok.')]));
  if (focusId) {
    const target = histFeedEl.querySelector(`[data-id="${CSS.escape(focusId)}"]`);
    if (target) {
      target.classList.add('hit');
      target.scrollIntoView({ block: 'center' });
      return;
    }
  }
  if (!keepScroll || atBottom) histFeedEl.scrollTop = histFeedEl.scrollHeight;
}

async function runSearch() {
  const q = histSearchEl.value.trim();
  if (!q) {
    if (cover === 'history') {
      if (histSession) openSession(histSession, histSessionInfo);
      else setCover(null);
    }
    return;
  }
  const hits = await api.historySearch(q);
  if (cover !== 'history') setCover('history');
  histMode = 'search';
  closeResume();
  histBack = null;
  highlightSession(null);
  $('history-title').textContent = `"${q}" · ${hits.length} sonuç`;
  histFeedEl.replaceChildren(...(hits.length ? hits.map((m) => histRow(m, { showDate: true })) : [el('div', 'empty-state', 'Sonuç yok.')]));
  histFeedEl.scrollTop = 0;
}

async function showThread(id) {
  if (histMode !== 'thread') {
    histBack = { mode: histMode, sessionId: histSession, sessionInfo: histSessionInfo, query: histSearchEl.value.trim(), anchorId: id };
  }
  histMode = 'thread';
  closeResume();
  const { chain, replies } = await api.historyThread(id);
  if (cover !== 'history') setCover('history');
  $('history-title').textContent = 'Konuşma zinciri';
  const resolvedHit = chain[chain.length - 1]?.id ?? id;
  histFeedEl.replaceChildren(
    ...chain.map((m) => {
      const row = histRow(m, { showDate: true });
      if (m.id === resolvedHit) row.classList.add('hit');
      return row;
    }),
    ...(replies.length ? [el('div', 'msg system', 'Buna gelen cevaplar'), ...replies.map((m) => histRow(m, { showDate: true }))] : []),
  );
  histFeedEl.querySelector('.row-msg.hit')?.scrollIntoView({ block: 'center' });
}

let searchTimer = null;
histSearchEl.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 200);
});
$('history-close').addEventListener('click', () => {
  if (histMode === 'thread' && histBack) {
    const back = histBack;
    histBack = null;
    if (back.mode === 'search' && back.query) {
      histSearchEl.value = back.query;
      runSearch();
    } else if (back.sessionId) {
      openSession(back.sessionId, back.sessionInfo, { focusId: back.anchorId });
    } else {
      setCover(null);
    }
    return;
  }
  setCover(null);
});

let historyTimer = null;
api.onHistory(() => {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(() => {
    loadHistoryList();
    if (cover === 'history' && histMode === 'session' && histSession && !histSearchEl.value.trim()) {
      openSession(histSession, null, { keepScroll: true });
    }
  }, 300);
});

// ---- Resume a past session: preview the clean Markdown context, the human edits / confirms, then it goes to the room ----

const resume = { to: new Set(), sessionId: null };

function closeResume() {
  $('resume-card').hidden = true;
  resume.sessionId = null;
}

async function loadResume() {
  const last = Number($('resume-scope').value);
  $('resume-info').textContent = 'hazırlanıyor…';
  try {
    const ctx = await api.historyContext(resume.sessionId, last);
    $('resume-text').value = ctx.markdown;
    showResumeInfo(ctx);
  } catch (e) {
    $('resume-text').value = '';
    $('resume-info').textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }
}

function showResumeInfo(ctx) {
  const chars = $('resume-text').value.length;
  const parts = ctx ? [`${ctx.messages}/${ctx.total} mesaj`] : [];
  parts.push(`~${fmtTok(Math.ceil(chars / 4))} token`);
  $('resume-info').textContent = parts.join(' · ');
}

function renderResumeTo() {
  const agents = roomState.agents;
  $('resume-to').replaceChildren(
    ...(agents.length
      ? agents.map((a) => {
          const chip = el('button', `mchip ${resume.to.has(a.id) ? 'on' : 'off'}`);
          chip.type = 'button';
          chip.style.setProperty('--c', mentionColor(a.client));
          chip.append(logo(a.client, { name: a.name, size: 'xs' }), el('span', null, a.name));
          chip.addEventListener('click', () => {
            resume.to.has(a.id) ? resume.to.delete(a.id) : resume.to.add(a.id);
            renderResumeTo();
          });
          return chip;
        })
      : [el('span', 'muted', 'Odada ajan yok: önce MCP modunda bir ajan bağla.')]),
  );
}

$('hist-resume').addEventListener('click', () => {
  if (histMode !== 'session' || !histSession) {
    statusEl.textContent = 'Önce sol panelden bir oturum aç.';
    return;
  }
  resume.sessionId = histSession;
  resume.to = new Set(roomState.agents.map((a) => a.id)); // default: everyone in the room
  $('resume-card').hidden = false;
  renderResumeTo();
  loadResume();
});
$('resume-scope').addEventListener('change', loadResume);
$('resume-text').addEventListener('input', () => showResumeInfo(null));
$('resume-cancel').addEventListener('click', closeResume);
$('resume-export').addEventListener('click', async () => {
  const file = await api.historyExport($('resume-text').value, `tsunami-${fmtDate(histSessionInfo?.startedAt || Date.now())}`);
  if (file) statusEl.textContent = `Kaydedildi: ${file}`;
});
$('resume-send').addEventListener('click', async () => {
  const text = $('resume-text').value.trim();
  const to = [...resume.to].filter((id) => roomState.agents.some((a) => a.id === id));
  if (!text) return;
  if (!to.length) {
    statusEl.textContent = 'Bağlamı gönderecek ajan seç.';
    return;
  }
  const res = await api.historyResume(text, to, resume.sessionId);
  closeResume();
  setCover(null);
  setMode('mcp');
  statusEl.textContent = `Bağlam ${res.recipients} ajana gönderildi. Sohbete devam edebilirsin.`;
  promptEl.focus();
});

// ---- Settings ----

function showSettings(s) {
  settingsNow = s;
  const effTheme = s.effectiveTheme || (s.theme === 'light' ? 'light' : 'dark');
  document.documentElement.dataset.theme = effTheme;
  const segTheme = $('set-theme');
  if (segTheme) {
    for (const b of segTheme.querySelectorAll('button')) b.classList.toggle('on', b.dataset.theme === (s.theme || 'system'));
  }
  const tBtn = $('toggle-theme');
  if (tBtn) {
    const label = s.theme === 'system' ? `Sistem (${effTheme === 'light' ? 'Açık' : 'Koyu'})` : effTheme === 'light' ? 'Açık' : 'Koyu';
    tBtn.title = `Tema: ${label} · tık: koyu/açık, sağ tık: sistem`;
  }
  if (Array.isArray(s.recentFiles)) {
    recentFiles = s.recentFiles;
    renderRecent();
  }
  renderUsage();
  sendKey = s.sendKey;
  savedPlanner = s.planner || '';
  renderPlannerSelect();
  updatePromptPlaceholder();
  sendBtn.title = `İşaretli hepsine gönder (${s.sendKey === 'enter' ? 'Enter' : 'Ctrl+Enter'})`;
  document.documentElement.style.setProperty('--frame', `${s.frameWidth}px`);
  window.frameSettings?.({ speed: s.frameSpeed });
  const sized = s.leftWidth !== widths.left || s.rightWidth !== widths.right || s.stageWidth !== widths.stage;
  if (s.leftPanel !== panels.left || s.rightPanel !== panels.right || s.leftView !== panels.view || sized || !applyPanels.done) {
    panels = { left: s.leftPanel, right: s.rightPanel, view: s.leftView ?? 'files' };
    if (panels.view) lastView = panels.view;
    if (!document.body.classList.contains('resizing')) widths = { left: s.leftWidth, right: s.rightWidth, stage: s.stageWidth };
    applyPanels();
    applyPanels.done = true;
  }
  // Stored as opacity (1 = solid); shown as transparency (0% = solid).
  const clear = Math.round((1 - s.opacity) * 100);
  $('set-opacity').value = clear;
  $('set-opacity-v').textContent = `${clear}%`;
  $('set-frame').checked = s.frame;
  $('set-frame-width').value = s.frameWidth;
  $('set-frame-width-v').textContent = `${s.frameWidth}px`;
  $('set-frame-width').disabled = $('set-frame-speed').disabled = !s.frame;
  $('set-frame-speed').value = s.frameSpeed;
  $('set-frame-speed-v').textContent = s.frameSpeed.toFixed(1);
  $('set-send-key').value = s.sendKey;
  $('set-history').checked = s.history;
  $('set-screenshots').checked = s.screenshots;
  $('set-screenshot-web').checked = s.screenshotWeb;
  $('set-screenshot-web').disabled = !s.screenshots;
  if (typeof s.voiceEnabled === 'boolean') renderVoice({ enabled: s.voiceEnabled });
  $('set-dictation-preload').checked = s.dictationPreload;
  if (s.voiceEngine) $('set-voice-engine').value = s.voiceEngine;
  if (s.voiceEngine && voiceOpts && s.voiceEngine !== voiceOpts.engineChoice) {
    voiceOpts.engineChoice = s.voiceEngine;
    loadVoiceOptions(); // the voice list depends on the engine
  }
}

// ---- Token usage: live counts per agent app, and used / remaining against the limit set here ----

let settingsNow = { limits: {} };
const WINDOW_LABEL = { '5h': 'son 5 saat', day: 'bugün', week: 'bu hafta', month: 'bu ay' };

function fmtTok(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k`;
  return String(n);
}

// Used tokens of a client in its limit window (day when no limit is set).
function usedOf(client) {
  const lim = settingsNow.limits?.[client];
  const win = lim?.window || 'day';
  return { win, used: roomState.usage?.[client]?.[win] || null, lim };
}

// Short live line for the agent lists: "12k tok bugün · %40".
function usageLine(client) {
  const { win, used, lim } = usedOf(client);
  if (!used || !used.total) return '';
  const pct = lim?.limit ? ` · %${Math.min(999, Math.round((used.total / lim.limit) * 100))}` : '';
  return `${fmtTok(used.total)} tok ${WINDOW_LABEL[win]}${pct}`;
}

function setLimit(client, patch) {
  const limits = { ...(settingsNow.limits || {}) };
  limits[client] = { plan: '', limit: 0, window: 'day', ...limits[client], ...patch };
  api.setSettings({ limits });
}

// "500k", "1.5M", "2000000" -> number of tokens (0: no limit).
function parseTok(v) {
  const m = String(v).trim().toLowerCase().replace(',', '.').match(/^(\d+(?:\.\d+)?)\s*([kmb])?$/);
  if (!m) return 0;
  return Math.round(Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2]] || 1));
}

let usageWin = 'day'; // the window the settings list shows
const usageOpen = new Set(); // clients whose limit form is open

document.querySelectorAll('#usage-win button').forEach((b) =>
  b.addEventListener('click', () => {
    usageWin = b.dataset.win;
    renderUsage();
  }),
);

// One agent row: logo, name + model, used (/ limit), thin bar, details, and a hidden limit form.
function usageRow(client) {
  const u = roomState.usage?.[client];
  const lim = settingsNow.limits?.[client];
  // With a limit, the bar follows the limit's own window; otherwise the window picked above.
  const win = lim?.limit ? lim.window : usageWin;
  const used = u?.[win] || { input: 0, output: 0, cacheRead: 0, total: 0 };
  const name = KNOWN[client]?.name || client;
  const row = el('div', 'usage-row');

  const head = el('div', 'usage-head');
  const label = el('span', 'name');
  label.append(el('b', null, name), el('small', null, [lim?.plan, u?.model].filter(Boolean).join(' · ')));
  const nums = el('span', 'usage-nums');
  if (lim?.limit) {
    const left = lim.limit - used.total;
    nums.append(
      el('b', null, `${fmtTok(used.total)} / ${fmtTok(lim.limit)}`),
      el('small', left < 0 ? 'over' : null, `${left < 0 ? `${fmtTok(-left)} aşıldı` : `${fmtTok(left)} kaldı`} · ${WINDOW_LABEL[win]}`),
    );
  } else {
    nums.append(el('b', null, fmtTok(used.total)), el('small', null, WINDOW_LABEL[win]));
  }
  const edit = el('button', `ghost limit-btn ${usageOpen.has(client) ? 'on' : ''}`, lim?.limit ? 'Limit' : 'Limit ekle');
  edit.addEventListener('click', () => {
    usageOpen.has(client) ? usageOpen.delete(client) : usageOpen.add(client);
    renderUsage();
  });
  head.append(logo(client, { name, size: 'sm' }), label, nums, edit);
  row.append(head);

  if (lim?.limit) {
    const bar = el('div', 'usage-bar');
    const fill = el('i');
    const pct = Math.min(100, (used.total / lim.limit) * 100);
    fill.style.width = `${pct}%`;
    fill.style.background = pct >= 90 ? '#ef6b6b' : pct >= 70 ? '#e2b93b' : mentionColor(client);
    bar.append(fill);
    row.append(bar);
  }
  if (used.total) row.append(el('div', 'usage-detail', `girdi ${fmtTok(used.input)} · çıktı ${fmtTok(used.output)} · önbellekten okuma ${fmtTok(used.cacheRead)}`));

  if (usageOpen.has(client)) {
    const form = el('div', 'usage-form');
    const plan = el('input');
    plan.placeholder = 'Plan (Pro, Max…)';
    plan.value = lim?.plan || '';
    const limit = el('input');
    limit.placeholder = 'Limit: 500k, 1M…';
    limit.value = lim?.limit ? fmtTok(lim.limit) : '';
    const sel = el('select');
    for (const [k, v] of Object.entries(WINDOW_LABEL)) {
      const o = el('option', null, v);
      o.value = k;
      sel.append(o);
    }
    sel.value = lim?.window || 'day';
    const save = el('button', 'primary', 'Kaydet');
    save.addEventListener('click', () => {
      usageOpen.delete(client);
      setLimit(client, { plan: plan.value.trim(), limit: parseTok(limit.value), window: sel.value });
    });
    const clear = el('button', 'ghost', 'Kaldır');
    clear.addEventListener('click', () => {
      usageOpen.delete(client);
      setLimit(client, { plan: '', limit: 0 });
    });
    for (const i of [plan, limit]) i.addEventListener('keydown', (e) => e.key === 'Enter' && save.click());
    form.append(plan, limit, sel, clear, save);
    row.append(form);
  }
  return row;
}

// Top bar: today's total over all agent apps.
function renderUsageTotal() {
  const all = Object.values(roomState.usage || {});
  const total = all.reduce((n, u) => n + (u.day?.total || 0), 0);
  $('usage-total').textContent = total ? `Bugün ${fmtTok(total)} tok` : '';
}

function renderUsage() {
  renderUsageTotal();
  const list = $('usage-list');
  if (!list || cover !== 'settings') return;
  if (list.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return; // not while typing
  document.querySelectorAll('#usage-win button').forEach((b) => b.classList.toggle('on', b.dataset.win === usageWin));
  const known = [...new Set([...SETUP_CLIENTS, ...Object.keys(roomState.usage || {}), ...Object.keys(settingsNow.limits || {}), ...roomState.agents.map((a) => a.client)])];
  const hasData = (c) => (roomState.usage?.[c]?.month?.total || 0) > 0 || settingsNow.limits?.[c]?.limit || usageOpen.has(c);
  const shown = known.filter(hasData).sort((a, b) => (roomState.usage?.[b]?.[usageWin]?.total || 0) - (roomState.usage?.[a]?.[usageWin]?.total || 0));
  const empty = known.filter((c) => !hasData(c));
  const sum = shown.reduce((n, c) => n + (roomState.usage?.[c]?.[usageWin]?.total || 0), 0);
  $('usage-sum').textContent = `Toplam ${fmtTok(sum)} tok`;

  const rows = shown.map(usageRow);
  if (empty.length) {
    const line = el('div', 'usage-empty muted');
    line.append(el('span', null, 'Veri yok: '));
    empty.forEach((c, i) => {
      const b = el('button', 'link-btn', KNOWN[c]?.name || c);
      b.title = 'Limit ekle';
      b.addEventListener('click', () => {
        usageOpen.add(c);
        renderUsage();
      });
      line.append(b);
      if (i < empty.length - 1) line.append(document.createTextNode(', '));
    });
    rows.push(line);
  }
  list.replaceChildren(...rows);
}

async function openSettings() {
  setCover('settings');
  const s = await api.getSettings();
  showSettings(s);
  $('set-data-dir').textContent = `${s.dataDir}/memory`;
  $('set-mcp').textContent = s.mcpError ? `hata: ${s.mcpError}` : s.mcpUrl || 'başlıyor…';
  loadVoiceOptions();
}

$('settings-btn').addEventListener('click', () => api.openSettingsWindow());
$('settings-close').addEventListener('click', () => (SETTINGS_WINDOW ? window.close() : setCover(null)));
api.onSettingsWindow?.((open) => $('settings-btn').classList.toggle('on', !!open));
api.onSettingsFocus?.((client) => focusVoiceRow(client));

const bind = (id, ev, read) => $(id).addEventListener(ev, () => api.setSettings(read($(id))));
bind('set-opacity', 'input', (e) => ({ opacity: 1 - e.value / 100 }));
bind('set-frame', 'change', (e) => ({ frame: e.checked }));
bind('set-frame-width', 'input', (e) => ({ frameWidth: Number(e.value) }));
bind('set-frame-speed', 'input', (e) => ({ frameSpeed: Number(e.value) }));
bind('set-send-key', 'change', (e) => ({ sendKey: e.value }));
bind('set-history', 'change', (e) => ({ history: e.checked }));
bind('set-screenshots', 'change', (e) => ({ screenshots: e.checked }));
bind('set-screenshot-web', 'change', (e) => ({ screenshotWeb: e.checked }));
bind('set-dictation-preload', 'change', (e) => ({ dictationPreload: e.checked }));
bind('set-voice-engine', 'change', (e) => ({ voiceEngine: e.value }));
bind('set-planner', 'change', (e) => ({ planner: e.value }));
$('set-open-folder').addEventListener('click', () => api.openDataFolder());

// ---- Settings > Çöp kutusu: deleted projects and notes ----

function renderTrash(items) {
  const listEl = $('trash-list');
  $('trash-empty').disabled = !items.length;
  if (!items.length) {
    listEl.replaceChildren(el('div', 'trash-none', 'Çöp kutusu boş.'));
    return;
  }
  listEl.replaceChildren(
    ...items.map((it) => {
      const row = el('div', 'trash-item');
      const info = el('div', 'trash-info');
      info.append(el('div', 'trash-name', it.name));
      const where = it.kind === 'project' ? 'Proje' : `Not · ${it.projectName}`;
      info.append(el('small', null, `${where} · silindi ${fmtDate(it.deletedAt)}`));
      const restore = el('button', null, 'Geri yükle');
      restore.type = 'button';
      restore.addEventListener('click', () => trashAction(api.trash.restore(it.kind, it.key, it.projectId), `"${it.name}" geri yüklendi.`));
      const purge = el('button', 'danger-btn', 'Kalıcı sil');
      purge.type = 'button';
      purge.addEventListener('click', () => {
        if (!confirm(`"${it.name}" kalıcı olarak silinsin mi? Bu geri alınamaz.`)) return;
        trashAction(api.trash.purge(it.kind, it.key, it.projectId), `"${it.name}" kalıcı olarak silindi.`);
      });
      row.append(info, restore, purge);
      return row;
    }),
  );
}

async function loadTrash() {
  if (!api.trash) return;
  renderTrash(await api.trash.list().catch(() => []));
}

async function trashAction(promise, okText) {
  const res = await promise.catch((e) => ({ ok: false, error: e.message }));
  if (res?.items) renderTrash(res.items);
  statusEl.textContent = res?.ok ? okText : `Çöp kutusu: ${res?.error || 'işlem yapılamadı'}`;
  if (!res?.ok) alert(res?.error || 'İşlem yapılamadı.');
}

$('trash-empty').addEventListener('click', () => {
  const n = $('trash-list').querySelectorAll('.trash-item').length;
  if (!n || !confirm(`Çöp kutusundaki ${n} öğe kalıcı olarak silinsin mi? Bu geri alınamaz.`)) return;
  trashAction(api.trash.empty(), 'Çöp kutusu boşaltıldı.');
});
window.addEventListener('focus', () => cover === 'settings' && loadTrash());
$('toggle-theme')?.addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  api.setSettings({ theme: cur === 'light' ? 'dark' : 'light' });
});
$('toggle-theme')?.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  api.setSettings({ theme: 'system' });
});
for (const b of $('set-theme')?.querySelectorAll('button') || []) {
  b.addEventListener('click', () => api.setSettings({ theme: b.dataset.theme }));
}

api.onSettings(showSettings);

function showOpacity(v) {
  if (SETTINGS_WINDOW) return; // only the main window is see-through
  // The window is transparent, so fading the page fades the bars and the panels.
  document.documentElement.style.opacity = v;
}
api.onOpacity(showOpacity);

// Window buttons for the frameless window.
document.querySelectorAll('.winctl button').forEach((b) => {
  b.addEventListener('click', () => api.windowControl(b.dataset.win));
});

// ---- Workspace: shared files, read-only viewer and diff approval ----

let wsState = { files: [], proposals: [] };
let wsActivePath = null;
let wsLoadedPath = null;
let wsLoadedHash = null;

function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function baseName(p) {
  return String(p || '').split(/[\\/]/).pop() || p;
}

function fileExtTag(name) {
  const dot = String(name || '').lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1, dot + 5).toLowerCase() : 'txt';
}

function pendingProposals(pathFilter = null) {
  return (wsState.proposals || []).filter(
    (p) => (!p.status || p.status === 'pending') && (!pathFilter || p.path === pathFilter),
  );
}

function renderWsBanner() {
  const banner = $('ws-banner');
  if (!banner) return;
  const all = pendingProposals();
  if (!all.length) {
    banner.hidden = true;
    banner.replaceChildren();
    return;
  }
  const first = all[0];
  const label =
    all.length === 1
      ? `${first.agent || first.client || 'Ajan'} → ${baseName(first.path)} için değişiklik önerdi (+${first.added ?? 0} -${first.removed ?? 0})`
      : `${all.length} bekleyen dosya değişikliği önerisi var`;
  banner.hidden = false;
  banner.replaceChildren(
    el('span', null, label),
    button('İncele ve Onayla', () => openWsFile(first.path)),
  );
}

function renderWsFiles() {
  const listEl = $('ws-files');
  const badgeEl = $('ws-badge');
  if (!listEl || !badgeEl) return;

  const allPending = pendingProposals();
  const dot = $('ws-dot');
  if (dot) dot.hidden = !allPending.length;
  if (allPending.length) {
    badgeEl.hidden = false;
    badgeEl.textContent = `${allPending.length} öneri`;
    badgeEl.onclick = () => openWsFile(allPending[0].path);
  } else {
    badgeEl.hidden = true;
    badgeEl.textContent = '';
  }

  renderWsBanner();

  const files = wsState.files || [];
  if (!files.length) {
    listEl.replaceChildren(el('li', 'empty', 'Paylaşılan dosya yok.'));
    return;
  }

  listEl.replaceChildren(
    ...files.map((f) => {
      const pCount = pendingProposals(f.path).length;
      const isActive = cover === 'file' && wsActivePath === f.path;
      const li = el('li', `click ${isActive ? 'on' : ''}`);
      li.title = f.path;

      const icon = el('span', 'ws-file-icon', fileExtTag(f.name || baseName(f.path)));
      const nameWrap = el('span', 'name');
      const sub = el('span', 'sub');
      sub.append(document.createTextNode(`${f.lines ?? 0} satır · ${fmtBytes(f.size)}`));
      if (pCount) {
        sub.append(document.createTextNode(' · '), el('span', 'pend', `${pCount} öneri`));
      }
      nameWrap.append(el('b', null, f.name || baseName(f.path)), sub);

      const closeBtn = el('button', 'ws-close', '✕');
      closeBtn.type = 'button';
      closeBtn.title = 'Paylaşımdan çıkar';
      closeBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (api.wsClose) handleWsState(await api.wsClose(f.path));
      });

      li.append(icon, nameWrap, closeBtn);
      li.addEventListener('click', () => openWsFile(f.path));
      return li;
    }),
  );
}

// "Son açılanlar": files opened before (kept across restarts). A click shares the file again and shows it.
let recentFiles = [];
function renderRecent() {
  const listEl = $('ws-recent');
  if (!listEl) return;
  const open = new Set((wsState.files || []).map((f) => f.path));
  if (!recentFiles.length) {
    listEl.replaceChildren(el('li', 'empty', 'Henüz dosya açılmadı.'));
    return;
  }
  listEl.replaceChildren(
    ...recentFiles.map((p) => {
      const name = baseName(p);
      const dir = p.slice(0, p.length - name.length - 1).replace(/^(\/home\/[^/]+|[A-Z]:\\Users\\[^\\]+)/i, '~');
      const li = el('li', `click ${open.has(p) ? 'open' : ''}`);
      li.title = open.has(p) ? `${p}\nAçık` : p;
      const nameWrap = el('span', 'name');
      nameWrap.append(el('b', null, name), el('span', 'sub', dir));
      const forget = el('button', 'ws-close', '✕');
      forget.type = 'button';
      forget.title = 'Listeden çıkar';
      forget.addEventListener('click', (e) => {
        e.stopPropagation();
        api.wsForgetRecent?.(p);
      });
      li.append(el('span', 'ws-file-icon', fileExtTag(name)), nameWrap, forget);
      li.addEventListener('click', async () => {
        try {
          const real = open.has(p) ? p : await api.wsOpenPath(p);
          openWsFile(real || p);
        } catch (err) {
          statusEl.textContent = `Açılamadı: ${String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`;
        }
      });
      return li;
    }),
  );
}

function renderDiffBox(diffText) {
  const box = el('div', 'diff-box');
  const lines = String(diffText || '').split('\n');
  for (const line of lines) {
    let cls = 'diff-line ctx';
    if (line.startsWith('@@')) cls = 'diff-line hunk';
    else if (line.startsWith('+++') || line.startsWith('---')) cls = 'diff-line meta';
    else if (line.startsWith('+')) cls = 'diff-line add';
    else if (line.startsWith('-')) cls = 'diff-line del';
    box.append(el('div', cls, line || ' '));
  }
  return box;
}

function renderWsProposals() {
  const wrap = $('file-proposals');
  if (!wrap) return;
  const forFile = wsActivePath ? pendingProposals(wsActivePath) : [];
  const others = pendingProposals().filter((p) => p.path !== wsActivePath);
  const nodes = [];

  if (others.length) {
    const hint = el(
      'div',
      'diff-other',
      `Diğer dosyalarda bekleyen ${others.length} öneri daha var (${baseName(others[0].path)}) → göster`,
    );
    hint.addEventListener('click', () => openWsFile(others[0].path));
    nodes.push(hint);
  }

  for (const p of forFile) {
    const card = el('div', 'diff-card');
    const head = el('div', 'diff-head');
    const who = el('div', 'who');
    who.append(
      el('b', null, p.agent || p.client || 'Ajan'),
      el('span', 'muted', `→ ${baseName(p.path)}`),
      p.ts ? el('span', 'muted', fmtTime(p.ts)) : '',
    );
    const stat = el('span', 'diff-stat');
    stat.append(el('span', 'add', `+${p.added ?? 0}`), el('span', 'del', `-${p.removed ?? 0}`));

    const errEl = el('div', 'diff-err');
    errEl.hidden = true;

    const actions = el('div', 'diff-actions');
    const rejectBtn = button(
      'Reddet',
      async () => {
        rejectBtn.disabled = applyBtn.disabled = true;
        try {
          if (api.wsReject) handleWsState(await api.wsReject(p.id));
        } finally {
          rejectBtn.disabled = applyBtn.disabled = false;
        }
      },
      'ghost',
    );
    const applyBtn = button(
      'Uygula',
      async () => {
        rejectBtn.disabled = applyBtn.disabled = true;
        errEl.hidden = true;
        try {
          const res = await api.wsApply?.(p.id);
          if (res && res.ok === false) {
            errEl.textContent = res.error || 'Uygulanamadı.';
            errEl.hidden = false;
            statusEl.textContent = `Değişiklik uygulanamadı: ${res.error || 'çakışma'}`;
          } else {
            statusEl.textContent = `${baseName(p.path)} dosyasına değişiklik uygulandı.`;
            wsLoadedHash = null;
            await openWsFile(wsActivePath, { keepScroll: true });
          }
        } catch (err) {
          errEl.textContent = err.message || String(err);
          errEl.hidden = false;
        } finally {
          rejectBtn.disabled = applyBtn.disabled = false;
        }
      },
      'apply',
    );
    actions.append(rejectBtn, applyBtn);

    head.append(logo(p.client, { name: p.agent || p.client, size: 'sm' }), who, stat, actions);
    card.append(head, errEl, renderDiffBox(p.diff));
    nodes.push(card);
  }

  wrap.replaceChildren(...nodes);
}

// ---- File tabs: every opened file stays as a tab until its × is clicked (or it is unshared) ----
let fileTabs = []; // paths, in tab order

function renderFileTabs() {
  const bar = $('file-tabs');
  if (!bar) return;
  bar.replaceChildren(
    ...fileTabs.map((p) => {
      const info = (wsState.files || []).find((f) => f.path === p);
      const name = info?.name || baseName(p);
      const tab = el('div', `file-tab${p === wsActivePath ? ' on' : ''}`);
      tab.setAttribute('role', 'tab');
      tab.title = p;
      tab.append(el('span', 'ws-file-icon', fileExtTag(name)), el('span', 'tname', name));
      if (pendingProposals(p).length) {
        const dot = el('i', 'tdot');
        dot.title = 'Bekleyen öneri var';
        tab.append(dot);
      }
      const x = el('button', 'tclose', '✕');
      x.type = 'button';
      x.title = 'Sekmeyi kapat (Ctrl+W)';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        closeFileTab(p);
      });
      tab.append(x);
      tab.addEventListener('click', () => p !== wsActivePath && openWsFile(p));
      tab.addEventListener('auxclick', (e) => e.button === 1 && closeFileTab(p)); // middle click
      return tab;
    }),
  );
  bar.querySelector('.file-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// Closes a tab only; the file stays shared. The neighbor tab opens, or the file view closes.
function closeFileTab(p) {
  const i = fileTabs.indexOf(p);
  if (i < 0) return;
  fileTabs.splice(i, 1);
  if (p === wsActivePath) {
    const next = fileTabs[i] || fileTabs[i - 1];
    wsLoadedPath = null;
    wsLoadedHash = null;
    if (next) return openWsFile(next);
    wsActivePath = null;
    if (cover === 'file') setCover(null);
  }
  renderFileTabs();
}

document.addEventListener('keydown', (e) => {
  if (cover !== 'file' || !e.ctrlKey || e.altKey) return;
  if (e.key.toLowerCase() === 'w' && wsActivePath) {
    e.preventDefault();
    closeFileTab(wsActivePath);
  } else if (e.key === 'Tab' && fileTabs.length > 1) {
    e.preventDefault();
    const i = fileTabs.indexOf(wsActivePath);
    openWsFile(fileTabs[(i + (e.shiftKey ? -1 : 1) + fileTabs.length) % fileTabs.length]);
  }
});

async function openWsFile(filePath, { keepScroll = false } = {}) {
  if (!filePath || !api.wsRead) return;
  const sameFile = wsLoadedPath === filePath;
  wsActivePath = filePath;
  if (!fileTabs.includes(filePath)) fileTabs.push(filePath);
  if (cover !== 'file') setCover('file');
  renderFileTabs();
  renderWsFiles();
  renderWsProposals();

  const info = (wsState.files || []).find((f) => f.path === filePath);
  if (sameFile && info && wsLoadedHash && info.hash === wsLoadedHash) return;

  const codeEl = $('file-code');
  const prevScroll = keepScroll || sameFile ? codeEl.scrollTop : 0;
  try {
    const res = await api.wsRead(filePath);
    if (!res || wsActivePath !== filePath) return;
    wsLoadedPath = filePath;
    wsLoadedHash = res.hash || info?.hash || null;
    const text = String(res.text ?? '');
    const lines = text.split('\n');
    $('file-title').textContent = info?.name || baseName(filePath);
    $('file-meta').textContent = `${filePath} · ${res.lines ?? lines.length} satır`;

    const frag = document.createDocumentFragment();
    for (let i = 0; i < lines.length; i++) {
      const row = el('div', 'code-row');
      row.append(el('span', 'code-ln', String(i + 1)), el('span', 'code-txt', lines[i]));
      frag.append(row);
    }
    codeEl.replaceChildren(frag);
    codeEl.scrollTop = prevScroll;
  } catch (err) {
    $('file-title').textContent = baseName(filePath);
    $('file-meta').textContent = filePath;
    codeEl.replaceChildren(el('div', 'empty-state', `Dosya okunamadı: ${err.message || err}`));
  }
}

function handleWsState(next) {
  if (!next || typeof next !== 'object') return;
  wsState = {
    files: Array.isArray(next.files) ? next.files : [],
    proposals: Array.isArray(next.proposals) ? next.proposals : [],
  };
  // Unshared files lose their tab.
  fileTabs = fileTabs.filter((p) => wsState.files.some((f) => f.path === p));
  if (wsActivePath && !wsState.files.some((f) => f.path === wsActivePath)) {
    wsLoadedPath = null;
    wsLoadedHash = null;
    if (cover === 'file') {
      const next = fileTabs[fileTabs.length - 1];
      if (next) {
        openWsFile(next);
        return;
      }
      setCover(null);
    }
    wsActivePath = null;
  }
  renderFileTabs();
  renderWsFiles();
  renderRecent();
  if (cover === 'file' && wsActivePath) {
    renderWsProposals();
    const cur = wsState.files.find((f) => f.path === wsActivePath);
    if (cur && cur.hash !== wsLoadedHash) openWsFile(wsActivePath, { keepScroll: true });
  }
}

$('ws-open')?.addEventListener('click', async () => {
  if (!api.wsOpen) return;
  const prevPaths = new Set((wsState.files || []).map((f) => f.path));
  const next = await api.wsOpen();
  handleWsState(next);
  const added = (wsState.files || []).find((f) => !prevPaths.has(f.path));
  if (added) openWsFile(added.path);
});
$('file-close')?.addEventListener('click', () => setCover(null));
api.onWs?.(handleWsState);

// ---- Attachments: 📎 picker, drag-drop, Ctrl+V paste and bubble previews ----

let pendingAtts = []; // [{ id, name, mime, size, kind }]
const attPreviewCache = new Map(); // id -> dataUrl | ''
const attachBarEl = el('div', 'attach-bar');
mentionsEl.after(attachBarEl);

function pendingAttachmentIds() {
  return pendingAtts.map((a) => a.id);
}

function clearPendingAttachments() {
  pendingAtts = [];
  renderPendingAttachments();
}

function attKindBadge(att) {
  const name = String(att.name || '').toLowerCase();
  if (att.kind === 'image') return 'img';
  if (name.endsWith('.svg')) return 'svg';
  if (name.endsWith('.pdf')) return 'pdf';
  if (name.endsWith('.docx') || name.endsWith('.doc')) return 'doc';
  if (name.endsWith('.xlsx') || name.endsWith('.xls') || name.endsWith('.csv')) return 'xls';
  if (name.endsWith('.pptx') || name.endsWith('.ppt')) return 'ppt';
  if (att.kind === 'text') return 'txt';
  return att.kind || 'ek';
}

// File type icons (filetypes/<ext>.svg); other types keep the short text badge.
const FILE_ICONS = { jpg: 'jpg', jpeg: 'jpg', png: 'png', pdf: 'pdf', ppt: 'ppt', pptx: 'ppt', xls: 'xls', xlsx: 'xls', csv: 'xls', ods: 'xls', txt: 'txt', md: 'txt', log: 'txt', zip: 'zip', rar: 'zip', '7z': 'zip', tar: 'zip', gz: 'zip', tgz: 'zip' };
for (const ext of 'js mjs cjs ts tsx jsx py json html css scss sh bash c h cpp hpp cs java kt go rs rb php swift sql yml yaml toml xml vue svelte lua dart'.split(' ')) FILE_ICONS[ext] = 'code';
function attKindIcon(att) {
  const ext = String(att.name || '').toLowerCase().split('.').pop();
  const icon = FILE_ICONS[ext];
  if (!icon) return el('span', 'akind', attKindBadge(att));
  const img = el('img', 'aicon');
  img.src = `filetypes/${icon}.svg`;
  img.alt = ext;
  return img;
}

function renderPendingAttachments() {
  document.body.classList.toggle('has-att', pendingAtts.length > 0);
  if (!pendingAtts.length) {
    attachBarEl.replaceChildren();
    return;
  }
  const nodes = [el('span', 'att-web-warn', '⚠ sadece MCP odasında')];
  for (const att of pendingAtts) {
    const chip = el('span', 'achip');
    chip.title = `${att.name} (${fmtBytes(att.size)})`;
    const rm = el('button', null, '✕');
    rm.type = 'button';
    rm.title = 'Eki kaldır';
    rm.addEventListener('click', () => {
      pendingAtts = pendingAtts.filter((x) => x.id !== att.id);
      renderPendingAttachments();
    });
    const shortName = att.name.length > 26 ? `${att.name.slice(0, 22)}…` : att.name;
    chip.append(attKindIcon(att), el('span', null, shortName), el('span', 'asize', fmtBytes(att.size)), rm);
    nodes.push(chip);
  }
  attachBarEl.replaceChildren(...nodes);
}

function mergePendingAttachments(added) {
  if (!Array.isArray(added) || !added.length) return;
  const seen = new Set(pendingAtts.map((a) => a.id));
  for (const a of added) {
    if (a && a.id && !seen.has(a.id)) {
      pendingAtts.push(a);
      seen.add(a.id);
    }
  }
  renderPendingAttachments();
  if (mode !== 'mcp') {
    statusEl.textContent = 'Ek eklendi — göndermek için üstten MCP moduna geç (sadece MCP odasında desteklenir).';
  } else {
    statusEl.textContent = `${pendingAtts.length} ek göndermeye hazır.`;
  }
}

async function addFilesFromInput(fileList) {
  const files = [...(fileList || [])].filter(Boolean);
  if (!files.length || !api.attachFiles) return;
  try {
    statusEl.textContent = 'Dosya ekleniyor…';
    const added = await api.attachFiles(files);
    mergePendingAttachments(added);
  } catch (err) {
    statusEl.textContent = `Eklenemedi: ${err.message || err}`;
  }
}

$('attach-btn')?.addEventListener('click', async () => {
  if (!api.attachPick) return;
  try {
    const added = await api.attachPick();
    mergePendingAttachments(added);
    promptEl.focus();
  } catch (err) {
    statusEl.textContent = `Eklenemedi: ${err.message || err}`;
  }
});

// ---- Dictation: the mic button records the user, local Whisper turns it into text in the composer ----
const micBtn = $('mic-btn');
let dictating = false;
let dictBusy = false;

function renderMic(st = {}) {
  if (!micBtn) return;
  micBtn.classList.toggle('recording', dictating);
  micBtn.classList.toggle('busy', dictBusy);
  micBtn.setAttribute('aria-pressed', dictating ? 'true' : 'false');
  micBtn.title = dictating
    ? (st.loading ? 'Dinliyorum (model yükleniyor)… bitince tekrar bas, Esc iptal' : 'Dinliyorum… bitince tekrar bas, Esc iptal')
    : dictBusy
      ? 'Yazıya dökülüyor…'
      : 'Sesle yaz (Ctrl+Shift+M): konuş, bitince tekrar bas';
}

// Puts dictated text at the cursor, with a space on either side where needed.
function insertDictated(text) {
  const t = text.trim();
  if (!t) return;
  const { selectionStart: a, selectionEnd: b, value } = promptEl;
  const before = value.slice(0, a);
  const after = value.slice(b);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^\s/.test(after) ? ' ' : '';
  promptEl.value = before + lead + t + trail + after;
  const pos = (before + lead + t).length;
  promptEl.setSelectionRange(pos, pos);
  promptEl.dispatchEvent(new Event('input'));
  promptEl.focus();
}

async function toggleDictation() {
  if (!api.dictation || dictBusy) return;
  if (!dictating) {
    const st = await api.dictation.start().catch((e) => ({ error: e.message || String(e) }));
    if (!st.recording) {
      statusEl.textContent = `Sesle yazma başlamadı: ${st.error || 'bilinmeyen hata'}`;
      return;
    }
    dictating = true;
    statusEl.textContent = 'Dinliyorum: konuştukça yazıyorum. Bitince mikrofona tekrar bas (Esc: iptal).';
    return renderMic(st);
  }
  dictating = false;
  dictBusy = true;
  renderMic();
  statusEl.textContent = 'Son söylediğin yazıya dökülüyor…';
  const res = await api.dictation.stop().catch((e) => ({ error: e.message || String(e) }));
  dictBusy = false;
  renderMic();
  if (res.error) statusEl.textContent = `Yazıya dökülemedi: ${res.error}`;
  else if (res.text?.trim()) {
    statusEl.textContent = '';
    insertDictated(res.text);
  } else if (!res.count) statusEl.textContent = 'Ses anlaşılamadı, tekrar dene.';
  else statusEl.textContent = '';
}

// While recording, each stretch of speech arrives as soon as the user pauses.
api.onDictationText?.(({ text }) => insertDictated(text));

function cancelDictation() {
  if (!dictating) return false;
  dictating = false;
  api.dictation?.cancel().catch(() => {});
  statusEl.textContent = 'Sesle yazma iptal edildi.';
  renderMic();
  return true;
}

micBtn?.addEventListener('click', toggleDictation);
api.onDictation?.((st) => {
  if (dictating && !st.recording) dictating = false; // the recorder died
  renderMic(st);
});
api.onDictationTimeout?.(() => dictating && toggleDictation());
document.addEventListener(
  'keydown',
  (e) => {
    if (e.ctrlKey && e.shiftKey && (e.key === 'M' || e.key === 'm')) {
      e.preventDefault();
      toggleDictation();
    } else if (e.key === 'Escape' && cancelDictation()) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  },
  true,
);

// Drag & drop onto #bottom (or the MCP chat view).
const composerEl = promptEl.closest('.composer');
for (const zone of [$('bottom'), $('mcp-view')].filter(Boolean)) {
  zone.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    composerEl?.classList.add('dropping');
  });
  zone.addEventListener('dragleave', (e) => {
    if (!zone.contains(e.relatedTarget)) composerEl?.classList.remove('dropping');
  });
  zone.addEventListener('drop', (e) => {
    composerEl?.classList.remove('dropping');
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    addFilesFromInput(e.dataTransfer.files);
  });
}

// Ctrl+V image / file paste inside the prompt textarea.
promptEl.addEventListener('paste', (e) => {
  const items = [...(e.clipboardData?.items || [])];
  const files = items.filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
  if (!files.length) return;
  e.preventDefault();
  addFilesFromInput(files);
});

function renderMessageAttachments(list) {
  const wrap = el('div', 'msg-atts');
  for (const att of list) {
    if (att.kind === 'image' || att.mime === 'image/svg+xml') {
      const card = el('div', 'msg-att-img');
      const img = el('img');
      img.alt = att.name || 'resim';
      img.title = 'Büyütmek/küçültmek için tıkla';
      img.addEventListener('click', () => card.classList.toggle('expanded'));

      const cached = attPreviewCache.get(att.id);
      if (cached) {
        img.src = cached;
      } else if (cached === undefined && api.attachPreview) {
        attPreviewCache.set(att.id, '');
        api.attachPreview(att.id).then((url) => {
          if (url) {
            attPreviewCache.set(att.id, url);
            img.src = url;
          }
        }).catch(() => {});
      }
      card.append(img, el('span', 'acapt', `${att.name || 'resim'} · ${fmtBytes(att.size)}`));
      wrap.append(card);
    } else {
      const chip = el('span', 'msg-att-chip');
      chip.title = `${att.name} (${fmtBytes(att.size)}) · id: ${att.id}`;
      chip.append(attKindIcon(att), el('span', null, att.name || att.id), el('span', 'asize', fmtBytes(att.size)));
      wrap.append(chip);
    }
  }
  return wrap;
}

// ---- Voice (TTS) & Discord Stage ----

let voiceState = { enabled: false, speaking: null, speakingClient: null, waitingFor: null, order: [], queue: 0, engine: null, error: null };
let stagePref = null; // null = follow voiceState.enabled, true/false = manual override

function stageActive() {
  return stagePref === null ? !!voiceState.enabled : stagePref;
}

function orderedStageAgents() {
  const agents = roomState.agents || [];
  const order = Array.isArray(voiceState.order) && voiceState.order.length
    ? voiceState.order
    : ['claude-code', 'antigravity', 'copilot-cli'];
  const rank = (c) => {
    const i = order.indexOf(c);
    return i === -1 ? 999 : i;
  };
  return [...agents].sort((a, b) => rank(a.client) - rank(b.client) || a.name.localeCompare(b.name, 'tr'));
}

function renderVoiceStage() {
  const body = $('mcp-body');
  const stage = $('voice-stage');
  const grid = $('stage-grid');
  const sub = $('stage-sub');
  const btn = $('toggle-stage');
  const show = stageActive();
  if (btn) {
    btn.classList.toggle('on', show);
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
  }
  if (!body || !stage || !grid) return;
  body.classList.toggle('stage-on', show);
  stage.hidden = !show;
  if (show) applyStageWidth();
  if (!show) return;

  const agents = orderedStageAgents();
  if (sub) {
    sub.textContent = voiceState.speaking
      ? `Konuşuyor: ${voiceState.speaking}`
      : voiceState.waitingFor
        ? `Sıra bekleniyor: ${KNOWN[voiceState.waitingFor]?.name || voiceState.waitingFor}`
        : `${agents.length} ajan odada`;
  }

  if (!agents.length) {
    grid.replaceChildren(el('div', 'empty-state', 'Odada ajan yok. Sağ panelden bir ajanı bağla.'));
    return;
  }

  const cards = agents.map((a, idx) => {
    const info = KNOWN[a.client] || {};
    const color = info.color || '#3a3e44';
    const isSpeaking =
      (voiceState.speakingClient && voiceState.speakingClient === a.client) ||
      (voiceState.speaking && voiceState.speaking === a.name);
    const isWaiting = !isSpeaking && voiceState.waitingFor && voiceState.waitingFor === a.client;

    const card = el('div', `stage-card${isSpeaking ? ' speaking' : ''}${isWaiting ? ' waiting' : ''}`);
    card.style.setProperty('--c', color);

    const top = el('div', 'stage-card-top');
    top.append(el('span', 'stage-rank', `#${idx + 1}`));
    if (isSpeaking) {
      const bars = el('span', 'stage-eq');
      bars.append(el('i'), el('i'), el('i'));
      top.append(bars);
    } else if (isWaiting) {
      top.append(el('span', 'stage-wait', 'Düşünüyor…'));
    }
    const vb = el('button', 'stage-voice-btn');
    vb.type = 'button';
    vb.title = 'Sesini değiştir';
    vb.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>';
    vb.addEventListener('click', () => openVoiceEditor(a.client));
    top.append(vb);

    const center = el('div', 'stage-card-center');
    center.append(logo(a.client, { name: a.name, size: 'xl', status: a.status }));

    const foot = el('div', 'stage-card-foot');
    const nameEl = el('b', null, a.name);
    const stText = isSpeaking
      ? 'Konuşuyor'
      : isWaiting
        ? 'Sırası geldi'
        : a.status === 'listening'
          ? 'Dinliyor'
          : 'Bağlı';
    foot.append(nameEl, el('span', 'stage-st', stText));

    card.append(top, center, foot);
    return card;
  });

  grid.replaceChildren(...cards);
}

function renderVoice(patch) {
  if (patch && typeof patch === 'object') {
    voiceState = { ...voiceState, ...patch };
  }
  const btn = $('toggle-voice');
  if (btn) {
    btn.classList.toggle('on', !!voiceState.enabled);
    btn.setAttribute('aria-pressed', voiceState.enabled ? 'true' : 'false');
    btn.title = voiceState.error
      ? `Sesli okuma hatası: ${voiceState.error}`
      : voiceState.enabled
        ? 'Sesli okuma açık (kapatmak için tıkla)'
        : 'Sesli okuma kapalı (açmak için tıkla)';
  }
  const chk = $('set-voice-enabled');
  if (chk) chk.checked = !!voiceState.enabled;
  const stEl = $('set-voice-status');
  if (stEl) {
    stEl.textContent = voiceState.error
      ? `Hata: ${voiceState.error}`
      : voiceState.speaking
        ? `Şu an konuşuyor: ${voiceState.speaking}`
        : voiceState.engineChoice === 'supertonic' && voiceState.engine !== 'supertonic'
          ? `Supertonic kurulu değil, ${voiceState.engine || 'hiçbir motor'} kullanılıyor (pip install supertonic)`
          : voiceState.engine
          ? `Aktif yerel motor: ${voiceState.engine === 'system' ? 'işletim sistemi sesi' : voiceState.engine}`
          : 'Ajan mesajlarını yerel TTS (Piper / eSpeak) ile sırayla seslendirir';
  }
  const pill = $('voice-speaking');
  const who = $('voice-who');
  if (pill && who) {
    const active = !!voiceState.speaking;
    pill.hidden = !active;
    if (active) {
      const n = Number(voiceState.queue ?? voiceState.queued ?? 0);
      const q = n > 0 ? ` (+${n})` : '';
      who.textContent = `Konuşuyor: ${voiceState.speaking}${q}`;
    }
  }
  renderVoiceStage();
  markVoicePlaying();
}

// ---- Agent voices: pick each app's voice, pitch and speed; every change plays a sample ----

let voiceOpts = null; // { engine, stVoices, piperVoices, profiles: { client: { st, piper, pitch, speed, custom } } }
const ST_LABEL = (v) => `${v[0] === 'F' ? 'Kadın' : 'Erkek'} ${v.slice(1)} (${v})`;

function voiceClients() {
  const seen = new Map(); // client -> [names]
  for (const a of roomState.agents || []) {
    if (!a.client) continue;
    if (!seen.has(a.client)) seen.set(a.client, []);
    seen.get(a.client).push(a.name);
  }
  return seen;
}

async function loadVoiceOptions() {
  if (!api.voice?.options) return;
  try {
    voiceOpts = await api.voice.options([...voiceClients().keys()]);
  } catch {
    voiceOpts = null;
  }
  renderVoiceAgents(true);
}

function markVoicePlaying() {
  document.querySelectorAll('.voice-agent').forEach((r) => {
    r.classList.toggle('playing', !!voiceState.speakingClient && r.dataset.client === voiceState.speakingClient);
  });
}

function previewVoice(client, name) {
  api.voice?.preview?.(client, name).catch(() => {});
}

async function saveVoice(client, name, patch) {
  if (!api.voice?.setVoice) return;
  try {
    const res = await api.voice.setVoice(client, patch);
    if (res?.profiles) voiceOpts = { ...voiceOpts, ...res, profiles: { ...(voiceOpts?.profiles || {}), ...res.profiles } };
  } catch {}
  renderVoiceAgents(true);
  previewVoice(client, name);
}

function voiceRow(client, names) {
  const info = KNOWN[client] || {};
  const name = names[0] || info.name || client;
  const p = voiceOpts?.profiles?.[client] || { pitch: 1, speed: 1 };
  const engine = voiceOpts?.engine;
  const row = el('div', 'voice-agent');
  row.dataset.client = client;

  const head = el('div', 'voice-agent-head');
  const nm = el('div', 'name');
  nm.append(el('b', null, info.name || client), el('small', 'muted', names.length > 1 ? names.join(', ') : names[0] !== info.name ? names[0] || '' : ''));
  const play = el('button', 'voice-play');
  play.type = 'button';
  play.title = 'Örnek cümleyi bu sesle çal';
  play.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5l12 7-12 7z"/></svg>';
  play.append(document.createTextNode('Dinle'));
  play.addEventListener('click', () => previewVoice(client, name));
  head.append(logo(client, { name }), nm, play);
  if (p.custom) head.append(button('Sıfırla', () => saveVoice(client, name, null), 'link-btn'));

  const ctl = el('div', 'voice-controls');
  if (engine === 'supertonic' || engine === 'piper') {
    const sel = el('select');
    const list = engine === 'supertonic' ? voiceOpts.stVoices : voiceOpts.piperVoices;
    const cur = engine === 'supertonic' ? p.st : p.piper;
    const values = list.includes(cur) || !cur ? list : [cur, ...list];
    for (const v of values) {
      const o = el('option', null, engine === 'supertonic' ? ST_LABEL(v) : list.includes(v) ? v : `${v} (indirilmemiş)`);
      o.value = v;
      sel.append(o);
    }
    sel.value = cur;
    sel.addEventListener('change', () => saveVoice(client, name, engine === 'supertonic' ? { st: sel.value } : { piper: sel.value }));
    ctl.append(el('span', null, 'Ses'), sel);
  } else {
    ctl.append(el('span', null, 'Ses'), el('small', 'muted', engine === 'espeak' ? 'eSpeak: yalnız perde değişir' : engine === 'system' ? 'Sistem sesi: perde ve hız değişir' : 'TTS motoru yok'));
  }
  for (const [key, label] of [['pitch', 'Perde'], ['speed', 'Hız']]) {
    const r = el('input');
    r.type = 'range';
    r.min = '0.6';
    r.max = '1.6';
    r.step = '0.02';
    r.value = String(p[key] ?? 1);
    const out = el('output', null, `${Number(r.value).toFixed(2)}×`);
    r.addEventListener('input', () => (out.textContent = `${Number(r.value).toFixed(2)}×`));
    r.addEventListener('change', () => saveVoice(client, name, { [key]: Number(r.value) }));
    ctl.append(el('span', null, label), r, out);
  }
  row.append(head, ctl);
  return row;
}

// force: rebuild even while a control has focus (after the user's own change).
function renderVoiceAgents(force = false) {
  const list = $('voice-agents');
  if (!list || cover !== 'settings') return;
  if (!force && list.contains(document.activeElement)) return; // not while a slider is being dragged
  const clients = voiceClients();
  if (!clients.size) {
    list.replaceChildren(el('div', 'usage-empty muted', 'Odada ajan yok. Bir ajan bağlanınca sesi burada değiştirilebilir.'));
    return;
  }
  if (!voiceOpts || [...clients.keys()].some((c) => !voiceOpts.profiles?.[c])) {
    if (!voiceOpts) list.replaceChildren(el('div', 'usage-empty muted', 'Sesler yükleniyor…'));
    loadVoiceOptions();
    if (!voiceOpts) return;
  }
  const focused = document.activeElement?.closest?.('.voice-agent')?.dataset.client;
  list.replaceChildren(...[...clients].map(([c, names]) => voiceRow(c, names)));
  if (focused) list.querySelector(`.voice-agent[data-client="${CSS.escape(focused)}"] select`)?.focus();
  markVoicePlaying();
}

// From the main window: opens (or raises) the settings window at that app's voice.
function openVoiceEditor(client) {
  if (!SETTINGS_WINDOW) return api.openSettingsWindow(client);
  focusVoiceRow(client);
}

async function focusVoiceRow(client) {
  if (!client) return;
  await loadVoiceOptions();
  const row = document.querySelector(`.voice-agent[data-client="${CSS.escape(client)}"]`);
  if (!row) return;
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  row.classList.add('flash');
  setTimeout(() => row.classList.remove('flash'), 1300);
}

async function setVoiceEnabled(next) {
  const target = !!next;
  if (target && stagePref === false) stagePref = null;
  renderVoice({ enabled: target, error: null });
  if (!api.voice?.setEnabled) return;
  try {
    const res = await api.voice.setEnabled(target);
    if (res && typeof res === 'object') renderVoice(res);
  } catch (err) {
    renderVoice({ enabled: !target, error: err?.message || String(err) });
  }
}

$('toggle-stage')?.addEventListener('click', () => {
  stagePref = !stageActive();
  renderVoiceStage();
});
$('toggle-voice')?.addEventListener('click', () => setVoiceEnabled(!voiceState.enabled));
$('set-voice-enabled')?.addEventListener('change', (e) => setVoiceEnabled(e.target.checked));
$('voice-stop')?.addEventListener('click', () => {
  if (api.voice?.stop) api.voice.stop().catch(() => {});
});
api.onVoice?.((st) => renderVoice(st));

// ---- Agent activity: the files each agent session read / edited lately (from their transcripts) ----

const ACT_LABEL = { read: 'okudu', edit: 'düzenledi', write: 'yazdı' };

function agoText(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return 'şimdi';
  if (s < 3600) return `${Math.floor(s / 60)} dk`;
  return `${Math.floor(s / 3600)} sa`;
}

function renderActivity() {
  const list = $('act-list');
  if (!list) return;
  const inRoom = new Set((roomState.agents || []).map((a) => a.client));
  // Sessions of apps in the room first, then the rest; newest first within each.
  const sessions = [...(roomState.activity || [])].sort((a, b) => inRoom.has(b.client) - inRoom.has(a.client) || b.lastTs - a.lastTs);
  if (!sessions.length) {
    list.replaceChildren(el('div', 'act-empty', 'Son 30 dakikada dosya açan ajan yok.'));
    return;
  }
  list.replaceChildren(
    ...sessions.map((s) => {
      const info = KNOWN[s.client] || {};
      const box = el('div', 'act-session');
      const who = el('div', 'act-who');
      const nm = el('span', 'name');
      nm.append(el('b', null, info.name || s.client), el('small', null, s.project ? baseName(s.project) : 'proje bilinmiyor'));
      if (s.project) nm.title = s.project;
      who.append(logo(s.client, { name: info.name }), nm);
      if (inRoom.has(s.client)) {
        const live = el('i', 'live');
        live.title = 'Bu uygulama odada';
        who.append(live);
      }
      const ul = el('ul', 'act-files');
      for (const f of s.files) {
        const li = el('li');
        li.title = `${f.path}\n${info.name || s.client} ${ACT_LABEL[f.action]} · tıkla: aç (ajanlarla paylaşılır)`;
        const name = el('span', 'fname', baseName(f.path));
        const dir = s.project && /^[\\/]/.test(f.path.slice(s.project.length)) && f.path.startsWith(s.project) ? f.path.slice(s.project.length + 1).split(/[\\/]/).slice(0, -1).join('/') : '';
        if (dir) name.append(el('span', 'fdir', `  ${dir}`));
        li.append(el('span', `act-tag ${f.action}`, ACT_LABEL[f.action]), name, el('span', 'ago', agoText(f.ts)));
        li.addEventListener('click', async () => {
          try {
            const real = await api.wsOpenPath(f.path);
            openWsFile(real || f.path);
          } catch (err) {
            statusEl.textContent = `Açılamadı: ${String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`;
          }
        });
        ul.append(li);
      }
      box.append(who, ul);
      return box;
    }),
  );
}

// ---- Start ----

(async () => {
  for (const f of await api.listLogos()) logoFiles.set(f.replace(/\.[^.]+$/, ''), f);
  if (SETTINGS_WINDOW) {
    if (api.voice?.getState) api.voice.getState().then((st) => st && renderVoice(st)).catch(() => {});
    roomState = await api.getRoom();
    await openSettings();
    renderRoom(roomState);
    focusVoiceRow(PAGE.get('focus'));
    return;
  }
  showSettings(await api.getSettings());
  if (api.voice?.getState) {
    api.voice.getState().then((st) => st && renderVoice(st)).catch(() => {});
  }
  renderSetup();
  renderRoom(await api.getRoom());
  if (api.wsState) handleWsState(await api.wsState());
  loadHistoryList();
  sites = await api.listSites();
  sites.forEach((s) => targets.add(s.id));
  api.setTargets([...targets]);
  setMode('web');
  // Load every site once so all are ready to receive a broadcast; show the first.
  for (const s of sites.slice(1)) api.show(s.id);
  select(sites[0].id);
})();


// ---- Projects & idea board (Projeler / Fikirler): agents use project_* / board_* MCP tools ----

let board = { activeProject: '', project: null, projects: [], plans: [], columns: [], cards: [] };
let activePlan = ''; // '' = Genel (unplanned), or 8-hex plan id
let editing = null; // card id in the editor, or 'new'
let boardFilter = ''; // '' = all, otherwise assignee name (case-insensitive)
let newProjFolder = '';
const PRIO_LABEL = { low: 'Düşük', normal: 'Normal', high: 'Yüksek' };

function folderIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'bp-icon');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z');
  svg.append(p);
  return svg;
}

function focusBoardColumn(colId) {
  setCover('board');
  setProjTab('board');
  const col = $('board-cols').querySelector(`.board-col[data-column="${colId}"]`);
  if (!col) return;
  col.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  col.classList.remove('flash');
  void col.offsetWidth;
  col.classList.add('flash');
  setTimeout(() => col.classList.remove('flash'), 900);
}

function boardResult(res) {
  if (!res) return;
  if (res.error) alert(res.error);
  renderBoard(res);
}

function renderBoard(s) {
  if (s) {
    const prevProj = board.activeProject;
    board = s;
    if (board.activeProject !== prevProj) activePlan = '';
  }
  const activeProj = board.project || null;
  const plans = board.plans || [];
  if (activePlan && !plans.some((p) => p.id === activePlan)) activePlan = '';
  const selectedPlan = activePlan ? plans.find((p) => p.id === activePlan) || null : null;

  $('board-name').textContent = activeProj?.name || 'Fikir panosu';
  $('board-path').textContent = activeProj ? (activeProj.folder || 'klasör yok') : 'proje seçilmedi';
  $('board-add').disabled = !activeProj;
  updatePromptPlaceholder();

  // Subhead: selected plan title (double-click to rename) + request (2-line clamped)
  const titleEl = $('board-plan-title');
  titleEl.textContent = selectedPlan ? selectedPlan.title : 'Genel';
  titleEl.classList.toggle('editable', !!selectedPlan);
  titleEl.title = selectedPlan ? 'Çift tıkla: plan adını düzenle' : 'Plansız kartlar';
  const reqEl = $('board-plan-req');
  if (selectedPlan && selectedPlan.request) {
    reqEl.textContent = selectedPlan.request;
    reqEl.title = selectedPlan.request;
    reqEl.hidden = false;
  } else {
    reqEl.textContent = '';
    reqEl.title = '';
    reqEl.hidden = true;
  }

  // Filter cards to the selected plan (or Genel when activePlan === '')
  const planCards = activePlan
    ? board.cards.filter((k) => k.plan === activePlan)
    : board.cards.filter((k) => !k.plan);

  // Approve / reject banner ONLY on that plan's board
  const plansEl = $('board-plans');
  const ideaCount = selectedPlan ? planCards.filter((k) => k.column === 'idea').length : 0;
  if (selectedPlan && ideaCount > 0) {
    const bar = el('div', 'board-plan-bar');
    const okBtn = el('button', 'primary', 'Planı onayla');
    okBtn.addEventListener('click', async () => boardResult(await api.plan.approve(selectedPlan.id)));
    const noBtn = el('button', 'ghost danger', 'Reddet');
    noBtn.addEventListener('click', async () => {
      if (!confirm(`"${selectedPlan.title}" planı (${ideaCount} görev) reddedilip silinsin mi?`)) return;
      const r = await api.plan.reject(selectedPlan.id);
      if (r?.ok) activePlan = '';
      boardResult(r);
    });
    bar.append(el('span', 'ce-grow', `${selectedPlan.title}: ${ideaCount} görev önerildi`), okBtn, noBtn);
    plansEl.replaceChildren(bar);
  } else {
    plansEl.replaceChildren();
  }

  const filterEl = $('board-filter');
  const people = [...new Set(['Sen', ...(roomState.agents || []).map((a) => a.name), ...planCards.map((k) => k.assignee).filter(Boolean)])];
  if (boardFilter && !people.some((p) => p.toLowerCase() === boardFilter.toLowerCase())) people.push(boardFilter);
  filterEl.replaceChildren(
    Object.assign(el('option', null, 'Hepsi'), { value: '' }),
    ...people.map((n) => Object.assign(el('option', null, n), { value: n })),
  );
  filterEl.value = people.find((p) => p.toLowerCase() === boardFilter.toLowerCase()) ?? '';
  const visibleCards = boardFilter
    ? planCards.filter((k) => k.assignee.toLowerCase() === boardFilter.toLowerCase())
    : planCards;

  const projects = board.projects || [];
  const projEl = $('board-projects');
  if (!projects.length) {
    projEl.replaceChildren(el('div', 'bp-empty', 'Henüz proje yok. "+ Proje" ile yeni bir proje oluştur.'));
  } else {
    projEl.replaceChildren(
      ...projects.map((p) => {
        const isActive = p.id === board.activeProject;
        const item = el('div', isActive ? 'bp-item active' : 'bp-item');
        const row = el('div', 'bp-row');
        row.title = p.folder || p.name;
        const info = el('div', 'bp-info');
        info.append(el('div', 'bp-name', p.name), el('div', 'bp-path', p.folder || 'klasör yok'));
        const rm = el('button', 'bp-rm', '×');
        rm.title = 'Çöp kutusuna taşı';
        rm.setAttribute('aria-label', `${p.name} projesini çöp kutusuna taşı`);
        rm.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!confirm(`"${p.name}" projesi çöp kutusuna taşınsın mı?`)) return;
          boardResult(await api.projects.remove(p.id));
        });
        row.append(folderIcon(), info, rm);
        row.addEventListener('click', async () => {
          if (!isActive) {
            activePlan = '';
            boardResult(await api.projects.select(p.id));
          }
          setCover('board');
        });
        item.append(row);
        if (isActive) {
          const planList = el('ul', 'bp-plans');
          const genelCards = board.cards.filter((k) => !k.plan);
          const genelDone = genelCards.filter((k) => k.column === 'done').length;
          const genelLi = el('li', !activePlan ? 'bp-plan on' : 'bp-plan');
          genelLi.append(
            el('span', 'plan-dot done'),
            el('span', 'bp-plan-name', 'Genel'),
            el('span', 'bp-prog', `${genelDone}/${genelCards.length}`),
          );
          genelLi.addEventListener('click', () => {
            activePlan = '';
            setCover('board');
            setProjTab('board');
            renderBoard();
          });
          planList.append(genelLi);
          for (const pl of plans) {
            const li = el('li', activePlan === pl.id ? 'bp-plan on' : 'bp-plan');
            li.title = pl.request || pl.title;
            li.append(
              el('span', `plan-dot ${pl.status}`),
              el('span', 'bp-plan-name', pl.title),
              el('span', 'bp-prog', `${pl.done}/${pl.total}`),
            );
            li.addEventListener('click', () => {
              activePlan = pl.id;
              setCover('board');
              setProjTab('board');
              renderBoard();
            });
            planList.append(li);
          }
          item.append(planList);
        }
        return item;
      }),
    );
  }

  const cols = $('board-cols');
  cols.replaceChildren(
    ...board.columns.map((c) => {
      const col = el('div', 'board-col');
      col.dataset.column = c.id;
      const cards = visibleCards.filter((k) => k.column === c.id);
      const head = el('div', 'board-col-head');
      head.append(el('b', null, c.title), el('span', 'board-count', String(cards.length)));
      const list = el('div', 'board-list');
      for (const k of cards) list.append(boardCard(k));
      // Drop: before the card under the pointer, or at the end of the column.
      col.addEventListener('dragover', (e) => {
        e.preventDefault();
        col.classList.add('drop');
      });
      col.addEventListener('dragleave', (e) => {
        if (!col.contains(e.relatedTarget)) col.classList.remove('drop');
      });
      col.addEventListener('drop', async (e) => {
        e.preventDefault();
        col.classList.remove('drop');
        const id = e.dataTransfer.getData('text/card');
        if (!id) return;
        const target = e.target.closest?.('.board-card');
        if (target && target.dataset.id === id) return;
        const others = [...list.querySelectorAll('.board-card')].filter((x) => x.dataset.id !== id);
        const index = target ? others.indexOf(target) : others.length;
        boardResult(await api.board.update(id, { column: c.id }, index));
      });
      col.append(head, list);
      return col;
    }),
  );
  if (editing && editing !== 'new' && !board.cards.some((k) => k.id === editing)) closeCardEditor();
}

function boardCard(k) {
  const card = el('div', `board-card prio-${k.priority}`);
  card.dataset.id = k.id;
  card.draggable = true;
  card.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/card', k.id);
    e.dataTransfer.effectAllowed = 'move';
    card.classList.add('dragging');
  });
  card.addEventListener('dragend', () => card.classList.remove('dragging'));
  card.addEventListener('click', () => openCardEditor(k.id));
  card.append(el('div', 'board-card-title', k.title));
  if (k.desc) card.append(el('div', 'board-card-desc', k.desc.length > 140 ? `${k.desc.slice(0, 140)}…` : k.desc));
  const meta = el('div', 'board-card-meta');
  if (k.priority !== 'normal') meta.append(el('span', `prio prio-${k.priority}`, PRIO_LABEL[k.priority]));
  if (k.assignee) meta.append(el('span', 'assignee', k.assignee));
  else if (k.suggested) meta.append(el('span', 'suggested', k.suggested));
  if (k.comments.length) meta.append(el('span', 'muted', `💬 ${k.comments.length}`));
  if (k.files.length) meta.append(el('span', 'muted', `📄 ${k.files.length}`));
  if (meta.childElementCount) card.append(meta);
  return card;
}

function renderCardComments(k) {
  $('ce-comments').replaceChildren(
    ...(k?.comments ?? []).map((m) => {
      const row = el('div', 'ce-comment');
      row.append(el('b', null, m.by), el('span', 'muted', ` · ${new Date(m.ts).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })}`), el('div', null, m.text));
      return row;
    }),
  );
}

function openCardEditor(id) {
  const k = id === 'new' ? null : board.cards.find((c) => c.id === id);
  if (id !== 'new' && !k) return;
  editing = id;
  $('ce-title').value = k?.title ?? '';
  $('ce-desc').value = k?.desc ?? '';
  $('ce-column').replaceChildren(...board.columns.map((c) => Object.assign(el('option', null, c.title), { value: c.id })));
  $('ce-column').value = k?.column ?? 'idea';
  $('ce-priority').value = k?.priority ?? 'normal';
  $('ce-assignee').value = k?.assignee ?? '';
  $('ce-people').replaceChildren(
    ...['Sen', ...new Set((roomState.agents || []).map((a) => a.name))].map((n) => Object.assign(el('option'), { value: n })),
  );
  $('ce-files').value = (k?.files ?? []).join('\n');
  renderCardComments(k);
  $('ce-comment').value = '';
  $('ce-comment').parentNode.hidden = !k;
  $('ce-delete').hidden = !k;
  $('card-edit').hidden = false;
  $('ce-title').focus();
}

function closeCardEditor() {
  editing = null;
  $('card-edit').hidden = true;
}

function closeProjForm() {
  newProjFolder = '';
  $('pf-name').value = '';
  $('pf-desc').value = '';
  $('pf-folder').textContent = 'klasör yok';
  $('pf-folder').title = '';
  $('proj-form').hidden = true;
}

// Work modes offered by the "+" button next to the mic. Add a mode here, then handle it in sendRoom.
const MODES = [
  { id: 'chat', label: 'Sohbet', hint: 'Mesajı odadaki ajanlara gönderir' },
  { id: 'plan', label: 'Plan', hint: 'İsteği planlayıcı ajana gönderir, görevlere böler' },
];
let workMode = 'chat';

function setWorkMode(id) {
  workMode = MODES.some((m) => m.id === id) ? id : 'chat';
  planMode = workMode === 'plan';
  const cur = MODES.find((m) => m.id === workMode);
  $('mode-chip').hidden = workMode === 'chat';
  $('mode-chip-label').textContent = cur.label;
  $('mode-btn').title = `Çalışma modu: ${cur.label}`;
  for (const b of $('mode-menu').querySelectorAll('button')) b.classList.toggle('on', b.dataset.mode === workMode);
  updatePromptPlaceholder();
}

// The site view is a native layer drawn above the page, so hide it while the menu is open.
function closeModeMenu() {
  if ($('mode-menu').hidden) return;
  $('mode-menu').hidden = true;
  $('mode-btn').setAttribute('aria-expanded', 'false');
  api.setCovered(!!cover);
}

$('mode-menu').replaceChildren(
  ...MODES.map((m) => {
    const b = el('button', null, m.label);
    b.type = 'button';
    b.dataset.mode = m.id;
    b.setAttribute('role', 'menuitemradio');
    b.append(el('small', null, m.hint));
    b.addEventListener('click', () => {
      setWorkMode(m.id);
      closeModeMenu();
      promptEl.focus();
    });
    return b;
  }),
);
$('mode-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  if (!$('mode-menu').hidden) return closeModeMenu();
  api.setCovered(true);
  $('mode-menu').hidden = false;
  $('mode-btn').setAttribute('aria-expanded', 'true');
  $('mode-menu').querySelector('button.on, button')?.focus();
});
$('mode-clear').addEventListener('click', () => {
  setWorkMode('chat');
  promptEl.focus();
});
document.addEventListener('click', (e) => {
  if (!$('mode-menu').hidden && !e.target.closest('.mode-wrap')) closeModeMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('mode-menu').hidden) {
    closeModeMenu();
    $('mode-btn').focus();
  }
});
setWorkMode('chat');

$('board-pick').addEventListener('click', () => {
  const form = $('proj-form');
  if (form.hidden) {
    form.hidden = false;
    $('pf-name').focus();
  } else {
    closeProjForm();
  }
});
$('pf-cancel').addEventListener('click', closeProjForm);
$('pf-pick').addEventListener('click', async () => {
  const res = await api.projects.pickFolder();
  if (res?.ok && res.folder) {
    newProjFolder = res.folder;
    $('pf-folder').textContent = res.folder;
    $('pf-folder').title = res.folder;
  }
});
$('pf-save').addEventListener('click', async () => {
  const name = $('pf-name').value.trim();
  if (!name) return $('pf-name').focus();
  const res = await api.projects.create({ name, desc: $('pf-desc').value, folder: newProjFolder });
  if (res?.ok) {
    closeProjForm();
    setCover('board');
  }
  boardResult(res);
});
$('pf-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('pf-save').click();
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    closeProjForm();
  }
});
$('board-filter').addEventListener('change', (e) => {
  boardFilter = e.target.value;
  renderBoard();
});
$('board-close').addEventListener('click', () => setCover(null));
$('board-add').addEventListener('click', () => openCardEditor('new'));
$('ce-cancel').addEventListener('click', closeCardEditor);
$('card-edit').addEventListener('click', (e) => e.target === $('card-edit') && closeCardEditor());
$('board-plan-title').addEventListener('dblclick', () => {
  if (!activePlan) return;
  const plan = (board.plans || []).find((p) => p.id === activePlan);
  if (!plan) return;
  const titleEl = $('board-plan-title');
  const inp = el('input', 'board-plan-input');
  inp.value = plan.title;
  inp.maxLength = 120;
  let done = false;
  const commit = async (save) => {
    if (done) return;
    done = true;
    const next = inp.value.trim();
    if (save && next && next !== plan.title) {
      boardResult(await api.plan.update(plan.id, { title: next }));
    } else {
      renderBoard();
    }
  };
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(true); }
    else if (e.key === 'Escape') { e.stopPropagation(); commit(false); }
  });
  inp.addEventListener('blur', () => commit(true));
  titleEl.replaceChildren(inp);
  inp.focus();
  inp.select();
});
$('ce-save').addEventListener('click', async () => {
  const fields = {
    title: $('ce-title').value,
    desc: $('ce-desc').value,
    column: $('ce-column').value,
    priority: $('ce-priority').value,
    assignee: $('ce-assignee').value,
    files: $('ce-files').value.split('\n').map((x) => x.trim()).filter(Boolean),
  };
  if (editing === 'new' && activePlan) fields.plan = activePlan;
  if (!fields.title.trim()) return $('ce-title').focus();
  const res = editing === 'new' ? await api.board.add(fields) : await api.board.update(editing, fields);
  if (res?.ok) closeCardEditor();
  boardResult(res);
});
$('ce-delete').addEventListener('click', async () => {
  if (!editing || editing === 'new' || !confirm('Bu kart silinsin mi?')) return;
  const id = editing;
  closeCardEditor();
  boardResult(await api.board.remove(id));
});
const sendComment = async () => {
  const t = $('ce-comment').value.trim();
  if (!t || !editing || editing === 'new') return;
  const id = editing;
  const res = await api.board.comment(id, t);
  boardResult(res);
  if (res?.ok) openCardEditor(id);
};
$('ce-comment-send').addEventListener('click', sendComment);
$('ce-comment').addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), sendComment()));
$('card-edit').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeCardEditor();
  }
});

api.onBoard((s) => {
  renderBoard(s);
  if (projTab === 'brief') renderBrief();
  if (projTab === 'notes' && board.activeProject !== notesState.projectId) loadNotes();
  if (projTab === 'notes' && notesState.activeNote) renderNoteDetail();
  if (editing && editing !== 'new' && !$('card-edit').hidden) {
    if (document.activeElement?.closest?.('#card-edit') == null) openCardEditor(editing);
    else renderCardComments(board.cards.find((c) => c.id === editing));
  }
});
api.board.state().then(renderBoard);

// ---- Project tabs (Pano | Notlar | Brief), Notes UI, and Fikir Bankası global search (F4) ----
// Security: all dynamic DOM is built with el() / createElement / textContent — never innerHTML.

let projTab = 'board'; // 'board' | 'notes' | 'brief'
const KIND_LABEL = { idea: 'Fikir', decision: 'Karar', research: 'Araştırma', note: 'Not' };
const STATUS_NOTE_LABEL = { raw: 'Ham', evaluated: 'Değerlendirildi', selected: 'Seçildi', converted: 'Dönüştürüldü', shelved: 'Rafta' };
let notesState = { projectId: '', notes: [], activeId: '', activeNote: null, editingBody: false };
let bankTimer = null;

function setProjTab(tab) {
  projTab = ['board', 'notes', 'brief'].includes(tab) ? tab : 'board';
  for (const btn of $('proj-tabs').querySelectorAll('.proj-tab')) {
    btn.classList.toggle('on', btn.dataset.tab === projTab);
  }
  $('tab-board').hidden = projTab !== 'board';
  $('tab-notes').hidden = projTab !== 'notes';
  $('tab-brief').hidden = projTab !== 'brief';
  $('board-filter').hidden = projTab !== 'board';
  $('board-add').hidden = projTab !== 'board';
  if (projTab === 'notes') loadNotes();
  if (projTab === 'brief') renderBrief();
}

for (const btn of $('proj-tabs').querySelectorAll('.proj-tab')) {
  btn.addEventListener('click', () => setProjTab(btn.dataset.tab));
}

function renderMarkdownDom(container, md) {
  const text = String(md ?? '').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const frag = document.createDocumentFragment();
  let para = [];
  let list = null;
  const flushPara = () => {
    if (!para.length) return;
    frag.append(el('p', null, para.join('\n')));
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    frag.append(list);
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const h3 = /^###\s+(.*)$/.exec(line);
    if (h3) { flushPara(); flushList(); frag.append(el('h4', null, h3[1])); continue; }
    const h2 = /^##\s+(.*)$/.exec(line);
    if (h2) { flushPara(); flushList(); frag.append(el('h3', null, h2[1])); continue; }
    const h1 = /^#\s+(.*)$/.exec(line);
    if (h1) { flushPara(); flushList(); frag.append(el('h2', null, h1[1])); continue; }
    const li = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flushPara();
      if (!list) list = el('ul');
      list.append(el('li', null, li[1]));
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  if (!frag.childNodes.length) frag.append(el('p', 'muted', '(İçerik boş — "Düzenle" ile ekleyebilirsin.)'));
  container.replaceChildren(frag);
}

function renderBrief() {
  const p = board.project || null;
  const disabled = !p;
  $('brief-name').value = p?.name ?? '';
  $('brief-desc').value = p?.desc ?? '';
  $('brief-folder').textContent = p?.folder || 'klasör yok';
  $('brief-folder').title = p?.folder || '';
  for (const id of ['brief-name', 'brief-desc', 'brief-pick', 'brief-clear', 'brief-save']) $(id).disabled = disabled;
  $('brief-status').textContent = '';
}

$('brief-pick').addEventListener('click', async () => {
  if (!board.activeProject) return;
  const res = await api.projects.pickFolder(board.activeProject);
  if (res?.ok) {
    renderBoard(res);
    renderBrief();
    $('brief-status').textContent = 'Klasör güncellendi.';
  } else if (res?.error) {
    $('brief-status').textContent = res.error;
  }
});

$('brief-clear').addEventListener('click', async () => {
  if (!board.activeProject) return;
  const res = await api.projects.update(board.activeProject, { folder: '' });
  boardResult(res);
  renderBrief();
  if (res?.ok) $('brief-status').textContent = 'Klasör kaldırıldı.';
});

$('brief-save').addEventListener('click', async () => {
  if (!board.activeProject) return;
  const name = $('brief-name').value.trim();
  if (!name) return $('brief-name').focus();
  const res = await api.projects.update(board.activeProject, { name, desc: $('brief-desc').value });
  boardResult(res);
  if (res?.ok) $('brief-status').textContent = 'Kaydedildi.';
  else if (res?.error) $('brief-status').textContent = res.error;
});

function renderNotesList() {
  const listEl = $('notes-list');
  const sort = $('notes-sort').value;
  const items = [...notesState.notes];
  if (sort === 'score') {
    items.sort((a, b) => (b.avgScore ?? -1) - (a.avgScore ?? -1) || b.updatedAt - a.updatedAt);
  } else {
    items.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  if (!items.length) {
    listEl.replaceChildren(el('div', 'empty-state', board.activeProject ? 'Not bulunamadı.' : 'Önce bir proje seç.'));
    return;
  }
  const planNameOf = (pid) => {
    if (!pid) return 'Genel';
    const found = (board.plans || []).find((p) => p.id === pid);
    return found ? found.title : `Plan ${pid}`;
  };
  const showPlanBadge = $('notes-scope').value === 'all';
  listEl.replaceChildren(
    ...items.map((n) => {
      const row = el('div', n.id === notesState.activeId ? 'note-row active' : 'note-row');
      row.append(el('div', 'note-row-title', n.title));
      const meta = el('div', 'note-row-meta');
      meta.append(el('span', 'note-badge', KIND_LABEL[n.kind] || n.kind));
      if (showPlanBadge) meta.append(el('span', 'note-badge', planNameOf(n.plan)));
      meta.append(el('span', null, STATUS_NOTE_LABEL[n.status] || n.status));
      if (n.avgScore != null) meta.append(el('span', null, `⌀${n.avgScore}`));
      row.append(meta);
      row.addEventListener('click', () => openNote(n.id));
      return row;
    }),
  );
}

function renderNoteDetail() {
  const n = notesState.activeNote;
  $('nd-empty').hidden = !!n;
  $('nd-body').hidden = !n;
  if (!n) return;
  $('nd-title').value = n.title;
  $('nd-kind').value = n.kind;
  $('nd-status').value = n.status;
  const ndPlan = $('nd-plan');
  ndPlan.replaceChildren(
    Object.assign(el('option', null, 'Genel'), { value: '' }),
    ...(board.plans || []).map((pl) => Object.assign(el('option', null, pl.title), { value: pl.id })),
  );
  ndPlan.value = n.plan || '';
  $('nd-tags').value = (n.tags || []).join(', ');
  $('nd-convert').hidden = n.kind !== 'idea';
  $('nd-body-view').hidden = notesState.editingBody;
  $('nd-body-edit').hidden = !notesState.editingBody;
  $('nd-edit-cancel').hidden = !notesState.editingBody;
  $('nd-edit-toggle').textContent = notesState.editingBody ? 'Kaydet' : 'Düzenle';
  if (notesState.editingBody) {
    $('nd-body-edit').value = n.body || '';
  } else {
    renderMarkdownDom($('nd-body-view'), n.body || '');
  }
  $('nd-avg').textContent = n.avgScore != null ? `⌀ ${n.avgScore}` : '';
  const scoresEl = $('nd-scores');
  if (n.scores?.length) {
    scoresEl.replaceChildren(
      ...n.scores.map((s) => {
        const r = el('div', 'nd-score-row');
        r.append(el('b', null, s.by), el('span', 'muted', s.label || '—'), el('span', null, `${s.score}/10`), el('span', 'muted', s.reason || ''));
        return r;
      }),
    );
  } else {
    scoresEl.replaceChildren(el('div', 'muted', 'Henüz puan yok.'));
  }
  const srcEl = $('nd-sources');
  if (n.sources?.length) {
    srcEl.replaceChildren(
      ...n.sources.map((ref) => {
        const b = el('button', 'nd-source', ref);
        b.type = 'button';
        b.addEventListener('click', () => showThread(ref));
        return b;
      }),
    );
  } else {
    srcEl.replaceChildren(el('div', 'muted', 'Bağlı mesaj yok.'));
  }
}

async function loadNotes() {
  const pid = board.activeProject;
  notesState.projectId = pid;
  if (!pid) {
    notesState.notes = [];
    notesState.activeId = '';
    notesState.activeNote = null;
    renderNotesList();
    renderNoteDetail();
    return;
  }
  const filter = {
    q: $('notes-q').value.trim(),
    kind: $('notes-kind').value,
    status: $('notes-status').value,
    plan: $('notes-scope').value === 'all' ? 'all' : activePlan,
  };
  const res = await api.notes.list(pid, filter);
  if (!res?.ok) return;
  notesState.notes = res.notes || [];
  renderNotesList();
  if (notesState.activeId && !notesState.editingBody) {
    if (notesState.notes.some((n) => n.id === notesState.activeId)) {
      const g = await api.notes.get(pid, notesState.activeId);
      if (g?.ok) {
        notesState.activeNote = g.note;
        renderNoteDetail();
      }
    } else {
      notesState.activeId = '';
      notesState.activeNote = null;
      renderNoteDetail();
    }
  }
}

async function openNote(id, editMode = false) {
  if (!board.activeProject) return;
  const res = await api.notes.get(board.activeProject, id);
  if (!res?.ok) return;
  notesState.activeId = id;
  notesState.activeNote = res.note;
  notesState.editingBody = editMode;
  renderNotesList();
  renderNoteDetail();
  if (editMode) $('nd-title').focus();
}

for (const id of ['notes-q', 'notes-kind', 'notes-status', 'notes-scope']) {
  $(id).addEventListener(id === 'notes-q' ? 'input' : 'change', loadNotes);
}
$('notes-sort').addEventListener('change', renderNotesList);

$('note-add').addEventListener('click', async () => {
  if (!board.activeProject) return alert('Önce bir proje seç.');
  const res = await api.notes.create(board.activeProject, { title: 'Yeni fikir', kind: 'idea', status: 'raw', plan: activePlan });
  if (!res?.ok) return alert(res?.error || 'Not oluşturulamadı.');
  await loadNotes();
  await openNote(res.note.id, true);
});

const saveNoteMeta = async () => {
  if (!notesState.activeNote || !board.activeProject) return;
  const title = $('nd-title').value.trim();
  if (!title) return;
  const tags = $('nd-tags').value.split(',').map((t) => t.trim()).filter(Boolean);
  const res = await api.notes.update(board.activeProject, notesState.activeNote.id, {
    title,
    kind: $('nd-kind').value,
    status: $('nd-status').value,
    plan: $('nd-plan').value,
    tags,
  });
  if (res?.ok) {
    notesState.activeNote = res.note;
    renderNoteDetail();
    loadNotes();
  } else if (res?.error) {
    alert(res.error);
  }
};
for (const id of ['nd-title', 'nd-kind', 'nd-status', 'nd-plan', 'nd-tags']) $(id).addEventListener('change', saveNoteMeta);

$('nd-edit-toggle').addEventListener('click', async () => {
  if (!notesState.activeNote || !board.activeProject) return;
  if (!notesState.editingBody) {
    notesState.editingBody = true;
    renderNoteDetail();
    $('nd-body-edit').focus();
    return;
  }
  const res = await api.notes.update(board.activeProject, notesState.activeNote.id, { body: $('nd-body-edit').value });
  if (res?.ok) {
    notesState.activeNote = res.note;
    notesState.editingBody = false;
    renderNoteDetail();
    loadNotes();
  } else if (res?.error) {
    alert(res.error);
  }
});
$('nd-edit-cancel').addEventListener('click', () => {
  notesState.editingBody = false;
  renderNoteDetail();
});

$('nd-score-btn').addEventListener('click', async () => {
  if (!notesState.activeNote || !board.activeProject) return;
  const val = Number($('nd-score-val').value);
  if (!Number.isFinite(val) || val < 0 || val > 10 || $('nd-score-val').value === '') return $('nd-score-val').focus();
  const res = await api.notes.score(board.activeProject, notesState.activeNote.id, {
    score: val,
    label: $('nd-score-label').value.trim(),
    reason: $('nd-score-reason').value.trim(),
  });
  if (res?.ok) {
    notesState.activeNote = res.note;
    $('nd-score-val').value = '';
    $('nd-score-label').value = '';
    $('nd-score-reason').value = '';
    renderNoteDetail();
    loadNotes();
  } else if (res?.error) {
    alert(res.error);
  }
});

$('nd-convert').addEventListener('click', async () => {
  if (!notesState.activeNote || !board.activeProject) return;
  const res = await api.notes.convert(board.activeProject, notesState.activeNote.id);
  if (!res?.ok) return alert(res?.error || 'Dönüştürülemedi.');
  if (res.planId) activePlan = res.planId;
  renderBoard(res);
  setProjTab('board');
});

$('nd-delete').addEventListener('click', async () => {
  if (!notesState.activeNote || !board.activeProject) return;
  if (!confirm(`"${notesState.activeNote.title}" notu çöp kutusuna taşınsın mı?`)) return;
  const res = await api.notes.remove(board.activeProject, notesState.activeNote.id);
  if (!res?.ok) return alert(res?.error || 'Silinemedi.');
  notesState.activeId = '';
  notesState.activeNote = null;
  notesState.editingBody = false;
  renderNoteDetail();
  loadNotes();
});

api.onNotes((ev) => {
  if (projTab === 'notes' && ev.projectId === board.activeProject) loadNotes();
});

// Fikir Bankası: search across all projects in the left sidebar.
$('bank-search').addEventListener('input', () => {
  clearTimeout(bankTimer);
  const q = $('bank-search').value.trim();
  if (!q) {
    renderBoard();
    return;
  }
  bankTimer = setTimeout(async () => {
    const res = await api.notes.searchAll(q);
    if (!res?.ok) return;
    if ($('bank-search').value.trim() !== q) return;
    const projEl = $('board-projects');
    const hits = res.notes || [];
    if (!hits.length) {
      projEl.replaceChildren(el('div', 'bp-empty', `"${q}" için not bulunamadı.`));
      return;
    }
    projEl.replaceChildren(
      ...hits.map((n) => {
        const card = el('div', 'bank-hit');
        card.append(el('div', 'bank-hit-title', n.title));
        const meta = el('div', 'bank-hit-meta');
        meta.append(el('span', 'note-badge', n.projectName));
        meta.append(el('span', 'note-badge', n.planTitle || 'Genel'));
        if (n.avgScore != null) meta.append(el('span', null, `⌀${n.avgScore}`));
        meta.append(el('span', null, KIND_LABEL[n.kind] || n.kind));
        card.append(meta);
        card.addEventListener('click', async () => {
          if (n.projectId !== board.activeProject) {
            const sel = await api.projects.select(n.projectId);
            if (sel) board = sel;
          }
          activePlan = n.plan || '';
          setCover('board');
          setProjTab('notes');
          await openNote(n.id);
        });
        return card;
      }),
    );
  }, 150);
});
