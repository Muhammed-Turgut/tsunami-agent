const api = window.agentRoom;
const $ = (id) => document.getElementById(id);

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

const LEFT_W = 264;
const RIGHT_W = 280;
let panels = { left: true, right: true };

function applyPanels() {
  document.body.classList.toggle('no-left', !panels.left);
  document.body.classList.toggle('no-right', !panels.right);
  $('toggle-left').classList.toggle('on', panels.left);
  $('toggle-right').classList.toggle('on', panels.right);
  api.setSides(panels.left ? LEFT_W : 0, panels.right ? RIGHT_W : 0);
}
document.documentElement.style.setProperty('--left', `${LEFT_W}px`);
document.documentElement.style.setProperty('--right', `${RIGHT_W}px`);
$('toggle-left').addEventListener('click', () => api.setSettings({ leftPanel: !panels.left }));
$('toggle-right').addEventListener('click', () => api.setSettings({ rightPanel: !panels.right }));

// ---- Center views: the mode's own view, or history / settings covering it ----

let cover = null; // null | 'history' | 'settings' | 'file'

function setCover(next) {
  cover = next;
  $('history-view').hidden = cover !== 'history';
  $('settings-panel').hidden = cover !== 'settings';
  const fileView = $('file-view');
  if (fileView) fileView.hidden = cover !== 'file';
  // Keep the bottom chat composer visible when viewing a shared file so you can talk to agents while inspecting code/diffs.
  document.body.classList.toggle('covered', cover === 'history' || cover === 'settings');
  document.body.classList.toggle('settings', cover === 'settings');
  document.body.classList.toggle('file-open', cover === 'file');
  if (cover !== 'history') markSession(null);
  if (typeof renderWsFiles === 'function') renderWsFiles();
  api.setCovered(!!cover);
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && cover && !mention) setCover(null);
});

// ---- Mode: Web / MCP ----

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

async function sendRoom(text) {
  const hasAtt = typeof pendingAttachmentIds === 'function' && pendingAttachmentIds().length;
  if (!text && !hasAtt) return;
  if (!roomState.agents.length) {
    statusEl.textContent = 'Odada ajan yok. Sağ panelden bir ajanı bağla ve davet metnini ona yapıştır.';
    return;
  }
  const { ids } = parseMentions(text);
  // Attachments picked in the composer (UI in the Workspace/attachments section).
  const attIds = typeof pendingAttachmentIds === 'function' ? pendingAttachmentIds() : [];
  const res = await api.postRoom(text, ids, attIds);
  if (attIds.length && typeof clearPendingAttachments === 'function') clearPendingAttachments();
  const who = ids.map((id) => roomState.agents.find((a) => a.id === id)?.name).filter(Boolean);
  statusEl.textContent = who.length ? `${who.join(', ')} ajanına özel gönderildi.` : `${res.recipients} ajana gönderildi.`;
  promptEl.value = '';
  paintPrompt();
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

// One chat message: logo beside the bubble (agents on the left, you on the right without a logo).
function messageRow({ user, client, name, time, text, extra = [], tag = null }) {
  const row = el('div', `row-msg ${user ? 'user' : 'agent'}`);
  const box = el('div', 'msg');
  const head = el('div', 'head');
  head.append(el('b', null, name), el('span', 'time', time));
  if (tag) head.append(el('span', 'tag', tag));
  const body = el('div', 'body');
  body.append(...mentionNodes(text));
  box.append(head, body, ...extra);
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
          if (m.deliveries.length) {
            const chips = el('div', 'deliveries');
            for (const d of m.deliveries) {
              const late = d.status === 'queued' && now - m.ts > LATE_MS;
              chips.append(el('span', `chip ${late ? 'late' : d.status}`, `${d.name}: ${late ? 'dinlemiyor' : DELIVERY_LABEL[d.status]}`));
            }
            extra.push(chips);
          }
          return messageRow({
            user: m.from === 'user',
            client: m.fromClient,
            name: m.fromName,
            time: new Date(m.ts).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }),
            text: m.text,
            extra,
          });
        })
      : [el('div', 'empty-state', 'Oda boş. Sağ panelden bir ajanı bağla.')]),
  );
  if (atBottom) feed.scrollTop = feed.scrollHeight;
}

function renderRoom(view) {
  roomState = view;
  renderAgents();
  renderUsage();
  if (!$('resume-card').hidden) renderResumeTo();
  renderFeed();
}

api.onRoom(renderRoom);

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
    item.append(el('div', 'pre', s.preview || '(boş)'), meta);
    item.addEventListener('click', () => {
      histSearchEl.value = '';
      openSession(s.id, s);
    });
    nodes.push(item);
  }
  histSessionsEl.replaceChildren(...(nodes.length ? nodes : [el('div', 'group', 'Henüz kayıtlı mesaj yok')]));
  $('hist-stats').textContent = `${stats.messages} mesaj · ${stats.sessions} oturum · ${stats.edges} bağ`;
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
  const file = await api.historyExport($('resume-text').value, `quorum-${fmtDate(histSessionInfo?.startedAt || Date.now())}`);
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
  renderUsage();
  sendKey = s.sendKey;
  promptEl.placeholder = s.sendKey === 'enter' ? 'Mesaj yaz… (Enter: gönder)' : 'Mesaj yaz… (Ctrl+Enter: gönder)';
  sendBtn.title = `İşaretli hepsine gönder (${s.sendKey === 'enter' ? 'Enter' : 'Ctrl+Enter'})`;
  document.documentElement.style.setProperty('--frame', `${s.frameWidth}px`);
  window.frameSettings?.({ speed: s.frameSpeed });
  if (s.leftPanel !== panels.left || s.rightPanel !== panels.right || !applyPanels.done) {
    panels = { left: s.leftPanel, right: s.rightPanel };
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
}

$('settings-btn').addEventListener('click', () => (cover === 'settings' ? setCover(null) : openSettings()));
$('settings-close').addEventListener('click', () => setCover(null));

const bind = (id, ev, read) => $(id).addEventListener(ev, () => api.setSettings(read($(id))));
bind('set-opacity', 'input', (e) => ({ opacity: 1 - e.value / 100 }));
bind('set-frame', 'change', (e) => ({ frame: e.checked }));
bind('set-frame-width', 'input', (e) => ({ frameWidth: Number(e.value) }));
bind('set-frame-speed', 'input', (e) => ({ frameSpeed: Number(e.value) }));
bind('set-send-key', 'change', (e) => ({ sendKey: e.value }));
bind('set-history', 'change', (e) => ({ history: e.checked }));
bind('set-screenshots', 'change', (e) => ({ screenshots: e.checked }));
bind('set-screenshot-web', 'change', (e) => ({ screenshotWeb: e.checked }));
$('set-open-folder').addEventListener('click', () => api.openDataFolder());

api.onSettings(showSettings);

function showOpacity(v) {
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

async function openWsFile(filePath, { keepScroll = false } = {}) {
  if (!filePath || !api.wsRead) return;
  const sameFile = wsLoadedPath === filePath;
  wsActivePath = filePath;
  if (cover !== 'file') setCover('file');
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
  if (wsActivePath && !wsState.files.some((f) => f.path === wsActivePath)) {
    wsLoadedPath = null;
    wsLoadedHash = null;
    if (cover === 'file') {
      if (wsState.files.length) {
        openWsFile(wsState.files[0].path);
        return;
      }
      setCover(null);
    }
    wsActivePath = null;
  }
  renderWsFiles();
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
    chip.append(el('span', 'akind', attKindBadge(att)), el('span', null, shortName), el('span', 'asize', fmtBytes(att.size)), rm);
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
      chip.append(el('span', 'akind', attKindBadge(att)), el('span', null, att.name || att.id), el('span', 'asize', fmtBytes(att.size)));
      wrap.append(chip);
    }
  }
  return wrap;
}

// ---- Start ----

(async () => {
  for (const f of await api.listLogos()) logoFiles.set(f.replace(/\.[^.]+$/, ''), f);
  showSettings(await api.getSettings());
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
