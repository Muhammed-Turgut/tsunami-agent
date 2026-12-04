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

let cover = null; // null | 'history' | 'settings'

function setCover(next) {
  cover = next;
  $('history-view').hidden = cover !== 'history';
  $('settings-panel').hidden = cover !== 'settings';
  document.body.classList.toggle('covered', !!cover);
  document.body.classList.toggle('settings', cover === 'settings');
  if (cover !== 'history') markSession(null);
  api.setCovered(!!cover);
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && cover) setCover(null);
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

// ---- @mentions: "@claude soru" sends only to the named AIs ----
// Web mode: sites (all loaded ones, checked or not). MCP mode: agents in the room.
// In web mode the resolved mentions are removed from the text; in the room they stay so the agent sees it was addressed.

const MENTION_RE = /(^|\s)@([\p{L}\p{N}_.-]+)/gu;
const slug = (s) => s.toLocaleLowerCase('tr').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// [{ id, handle, name, logoKey, aliases }]
function mentionCandidates() {
  if (mode === 'mcp') {
    const seen = new Map();
    return roomState.agents.map((a) => {
      let handle = slug(a.name) || a.client;
      if (seen.has(handle)) handle = `${handle}-${a.id.slice(0, 4)}`;
      seen.set(handle, true);
      return { id: a.id, handle, name: a.name, logoKey: a.client, aliases: [slug(a.name), a.client, a.id] };
    });
  }
  return sites.map((s) => ({ id: s.id, handle: s.id, name: s.name, logoKey: s.id, aliases: [s.id, slug(s.name)] }));
}

function resolveMention(token, list) {
  const t = slug(token);
  return list.find((c) => c.handle === t) || list.find((c) => c.aliases.includes(t)) || null;
}

function parseMentions(raw) {
  const list = mentionCandidates();
  const ids = [];
  const text = raw
    .replace(MENTION_RE, (all, pre, token) => {
      const c = resolveMention(token, list);
      if (!c) return all;
      if (!ids.includes(c.id)) ids.push(c.id);
      return mode === 'mcp' ? all : pre;
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return { ids, text: mode === 'mcp' ? raw : text };
}

// Picker: chips in the status line (web views cover the center, so nothing can pop up over it).
let mention = null; // { start, items, index }

function closeMentions() {
  if (!mention) return;
  mention = null;
  statusEl.classList.remove('mentions');
  statusEl.replaceChildren();
}

function updateMentions() {
  const pos = promptEl.selectionStart;
  const before = promptEl.value.slice(0, pos);
  const m = before.match(/(^|\s)@([\p{L}\p{N}_.-]*)$/u);
  if (!m) return closeMentions();
  const query = slug(m[2]);
  const items = mentionCandidates().filter((c) => !query || c.handle.startsWith(query) || slug(c.name).includes(query));
  if (!items.length) return closeMentions();
  mention = { start: pos - m[2].length - 1, items, index: Math.min(mention?.index ?? 0, items.length - 1) };
  statusEl.classList.add('mentions');
  statusEl.replaceChildren(
    ...items.map((c, i) => {
      const chip = el('button', `chip ${i === mention.index ? 'on' : ''}`);
      chip.type = 'button';
      chip.append(logo(c.logoKey, { name: c.name, size: 'xs' }), el('span', null, `@${c.handle}`));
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

promptEl.addEventListener('input', updateMentions);
promptEl.addEventListener('click', updateMentions);
promptEl.addEventListener('blur', () => setTimeout(closeMentions, 100));

// ---- MCP mode: agents in the right panel, room chat in the center ----

const STATUS_LABEL = { listening: 'dinliyor', connected: 'bağlı, dinlemiyor' };
const DELIVERY_LABEL = { queued: 'bekliyor', delivered: 'teslim edildi', read: 'okundu', replied: 'cevapladı' };
const LATE_MS = 60_000;
const SETUP_CLIENTS = ['claude-code', 'cursor', 'antigravity', 'copilot-cli'];
let roomState = { agents: [], messages: [], running: [] };

async function sendRoom(text) {
  if (!text) return;
  if (!roomState.agents.length) {
    statusEl.textContent = 'Odada ajan yok. Sağ panelden bir ajanı bağla ve davet metnini ona yapıştır.';
    return;
  }
  const { ids } = parseMentions(text);
  const res = await api.postRoom(text, ids);
  const who = ids.map((id) => roomState.agents.find((a) => a.id === id)?.name).filter(Boolean);
  statusEl.textContent = who.length ? `${who.join(', ')} ajanına özel gönderildi.` : `${res.recipients} ajana gönderildi.`;
  promptEl.value = '';
}

function renderAgents() {
  $('agents').replaceChildren(
    ...(roomState.agents.length
      ? roomState.agents.map((a) => {
          const li = el('li');
          li.title = `${a.client} · ${STATUS_LABEL[a.status]}`;
          const name = el('span', 'name');
          name.append(el('b', null, a.name), el('span', 'sub', STATUS_LABEL[a.status]));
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
          name.append(el('b', null, r.name), el('span', 'sub', joined.has(r.client) ? 'odada' : 'odaya bağlı değil'));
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
  box.append(head, el('div', 'body', text), ...extra);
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
  renderFeed();
}

api.onRoom(renderRoom);

// ---- History: list in the left panel, messages in the center ----

const histSessionsEl = $('hist-sessions');
const histFeedEl = $('hist-feed');
const histSearchEl = $('hist-search');
let histSession = null;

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

function markSession(id) {
  histSession = id;
  histSessionsEl.querySelectorAll('.session').forEach((s) => s.classList.toggle('on', s.dataset.id === id));
}

function histRow(m, { showDate = false } = {}) {
  if (m.kind === 'system') return el('div', 'msg system', m.text);
  const extra = [];
  if (m.replyTo || m.relayOf) {
    const link = el('div', 'link', m.relayOf ? '↳ aktarılan cevabı göster' : '↳ cevap verdiği mesajı göster');
    link.addEventListener('click', () => showThread(m.id));
    extra.push(link);
  }
  const row = messageRow({
    user: m.fromChannel === 'user',
    client: m.fromClient,
    name: m.to.length ? `${m.from} → ${m.to.join(', ')}` : m.from,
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
  const nodes = [];
  let group = null;
  for (const s of sessions) {
    const g = dayGroup(s.lastAt);
    if (g !== group) nodes.push(el('div', 'group', (group = g)));
    const item = el('div', `session ${s.id === histSession ? 'on' : ''}`);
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

async function openSession(id, info = null, { keepScroll = false } = {}) {
  if (cover !== 'history') setCover('history');
  markSession(id);
  if (info) $('history-title').textContent = info.preview ? `${fmtDate(info.startedAt)} · ${info.preview}` : fmtDate(info.startedAt);
  const msgs = await api.historySession(id);
  const atBottom = histFeedEl.scrollHeight - histFeedEl.scrollTop - histFeedEl.clientHeight < 40;
  histFeedEl.replaceChildren(...(msgs.length ? msgs.map((m) => histRow(m)) : [el('div', 'empty-state', 'Bu oturumda mesaj yok.')]));
  if (!keepScroll || atBottom) histFeedEl.scrollTop = histFeedEl.scrollHeight;
}

async function runSearch() {
  const q = histSearchEl.value.trim();
  if (!q) {
    if (cover === 'history' && !histSession) setCover(null);
    return;
  }
  const hits = await api.historySearch(q);
  if (cover !== 'history') setCover('history');
  markSession(null);
  $('history-title').textContent = `"${q}" · ${hits.length} sonuç`;
  histFeedEl.replaceChildren(...(hits.length ? hits.map((m) => histRow(m, { showDate: true })) : [el('div', 'empty-state', 'Sonuç yok.')]));
  histFeedEl.scrollTop = 0;
}

async function showThread(id) {
  const { chain, replies } = await api.historyThread(id);
  $('history-title').textContent = 'Konuşma zinciri';
  histFeedEl.replaceChildren(
    ...chain.map((m) => {
      const row = histRow(m, { showDate: true });
      if (m.id === id) row.classList.add('hit');
      return row;
    }),
    ...(replies.length ? [el('div', 'msg system', 'Buna gelen cevaplar'), ...replies.map((m) => histRow(m, { showDate: true }))] : []),
  );
}

let searchTimer = null;
histSearchEl.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 200);
});
$('history-close').addEventListener('click', () => setCover(null));

let historyTimer = null;
api.onHistory(() => {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(() => {
    loadHistoryList();
    if (cover === 'history' && histSession && !histSearchEl.value.trim()) openSession(histSession, null, { keepScroll: true });
  }, 300);
});

// ---- Settings ----

function showSettings(s) {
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

// ---- Start ----

(async () => {
  for (const f of await api.listLogos()) logoFiles.set(f.replace(/\.[^.]+$/, ''), f);
  showSettings(await api.getSettings());
  renderSetup();
  renderRoom(await api.getRoom());
  loadHistoryList();
  sites = await api.listSites();
  sites.forEach((s) => targets.add(s.id));
  api.setTargets([...targets]);
  setMode('web');
  // Load every site once so all are ready to receive a broadcast; show the first.
  for (const s of sites.slice(1)) api.show(s.id);
  select(sites[0].id);
})();
