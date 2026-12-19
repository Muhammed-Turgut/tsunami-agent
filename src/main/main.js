const { app, BrowserWindow, globalShortcut, ipcMain, clipboard, dialog, shell, nativeTheme } = require('electron');
const fs = require('fs');
const path = require('path');
const { randomBytes } = require('crypto');
const state = require('./state');
const { SITES } = require('./sites');
const { WebMode } = require('./webmode');
const { Room } = require('./room');
const { Memory } = require('./memory');
const { Settings } = require('./settings');
const { startMcpServer, DEFAULT_PORT } = require('./mcp-server');
const discover = require('./discover');
const { WIN } = require('./platform');
const { AudioBridge } = require('./audio-bridge');
const setup = require('./setup');
const { Usage } = require('./usage');
const { Workspace } = require('./workspace');
const { columnTitle, COLUMNS } = require('./board');
const { Projects } = require('./projects');
const { Notes } = require('./notes');
const { Trash } = require('./trash');
const { Attachments } = require('./attachments');
const { Voice } = require('./voice');
const { Dictation } = require('./dictation');
const { Activity } = require('./activity');

// GNOME on Wayland restricts always-on-top and click-through windows, so run through XWayland.
// Electron picks the display backend before this file runs, so a start without the switch (a double-clicked
// AppImage) is restarted once with it. The npm scripts and the installed menu entry already pass it.
// process.argv is checked because Electron adds the switch to app.commandLine by itself.
if (process.platform === 'linux' && process.env.DISPLAY && !process.argv.some((a) => a.startsWith('--ozone-platform='))) {
  // Not app.relaunch(): its helper lives inside the AppImage mount, which is gone once this process exits.
  const args = [...process.argv.slice(1), '--ozone-platform=x11'];
  require('child_process').spawn(process.env.APPIMAGE || process.execPath, args, { detached: true, stdio: 'ignore' }).unref();
  app.exit(0);
}
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
  app.commandLine.appendSwitch('enable-transparent-visuals');
}
// Same id as build.appId in package.json, so the taskbar groups the window with the installed shortcut.
if (WIN) app.setAppUserModelId('io.github.muhammedturgut.tsunami');

// Drop the Electron/app tokens from the user agent: some sign-in pages refuse embedded browsers.
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|agent-room)\/\S+/g, '');
require('./google-login').installGoogleLoginFix(app);

const DEMO = process.argv.includes('--demo');
const NO_OVERLAY = process.argv.includes('--no-overlay');

let control = null;
let settingsWin = null; // the settings window (same page as control, ?window=settings)
let web = null;
let mode = 'web';
let webTargets = [];

const room = new Room();
let memory = null; // created when the app is ready (needs the userData path)
let settings = null; // same
let usage = null; // same
let attachments = null; // same
const workspace = new Workspace(); // files the human shares with the agents
let projects = null; // project store under <userData>/projects/ (created when the app is ready)
let notes = null; // project notes / idea database (projects/<id>/notes/*.md)
const activeProject = () => {
  if (!projects) return null;
  const id = settings?.get().activeProject || '';
  if (!id) return null;
  try {
    return projects.get(id);
  } catch {
    return null;
  }
};
const activeBoard = () => {
  const cur = activeProject();
  return cur ? projects.board(cur.id) : null;
};
const boardView = () => {
  const cur = activeProject();
  const st = cur ? projects.board(cur.id).state() : { file: '', columns: COLUMNS, cards: [] };
  return {
    ...st,
    activeProject: cur?.id || '',
    project: cur,
    projects: projects ? projects.list() : [],
    plans: cur ? projects.plans(cur.id) : [],
  };
};
const pushBoard = () => control && !control.isDestroyed() && control.webContents.send('board:update', boardView());
const notifyAgents = (text) => {
  const ids = [...room.agents.keys()];
  room.post('system', text, { kind: 'system', to: ids.length ? ids : null });
};
const activity = new Activity(); // files the agents are reading / editing, from their transcripts
const audio = WIN ? new AudioBridge() : null; // Windows has no parecord / paplay
const voice = new Voice({ audio }); // reads agent messages aloud (off until the user turns it on)
const dictation = new Dictation({ audio }); // turns the user's speech into composer text
let preloadDictation = false; // true once the startup is over: the speech model is loaded after the window is up
let centerCovered = false;
const PORT = Number(process.env.AGENT_ROOM_PORT) || DEFAULT_PORT;
const APP_ICON = path.join(__dirname, '../renderer/control/quorum.png'); // taskbar / window switcher
const DICTATION_PRELOAD_MS = 5_000; // after the splash (3 s), so loading the model does not slow the startup
const SPLASH_MAX_MS = 8_000; // the splash closes itself after 3 s (splash.js)
let splash = null; // startup logo window, null once it closed
let quitting = false;
let mcpUrl = null;
let mcpError = null;
let running = [];

// Which frame color each agent app gets.
const CLIENT_AGENT = { 'claude-code': 'claude', antigravity: 'gemini', 'gemini-cli': 'gemini', codex: 'chatgpt', cursor: 'cursor', 'copilot-cli': 'copilot' };

const OPACITY_STEP = 0.05;

// BrowserWindow.setOpacity() does nothing on Linux, so opacity is done in the pages:
// the control page fades itself (the window is transparent) and every site view gets CSS.
// On Windows it works, and the window is not transparent (see createControl), so the window itself fades.
function setOpacity(value) {
  return applySettings({ opacity: value }).opacity;
}

// Saves a change and applies it everywhere: site views, memory, and the control page.
function effectiveTheme() {
  const t = settings?.get().theme || 'system';
  return t === 'light' || t === 'dark' ? t : nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}
function winBg() {
  return effectiveTheme() === 'light' ? '#f7f8fa' : '#111214';
}
function applySettings(patch = {}) {
  const s = settings.set(patch);
  const out = { ...s, effectiveTheme: effectiveTheme() };
  if (!WIN) web.setOpacity(s.opacity);
  web.setFrame(s.frameWidth);
  memory.enabled = s.history;
  if (preloadDictation) dictation.setKeepWarm(s.dictationPreload);
  voice.setOverrides(s.voices);
  if (s.voiceEngine !== voice.engine) voice.setEngine(s.voiceEngine); // before enabling, so the right worker starts
  if (s.voiceEnabled !== voice.enabled) voice.setEnabled(s.voiceEnabled);
  if (control && !control.isDestroyed()) {
    control.webContents.send('settings:changed', out);
    if (WIN) {
      control.setOpacity(s.opacity);
      control.setBackgroundColor?.(winBg());
    } else control.webContents.send('opacity:changed', s.opacity);
  }
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.setBackgroundColor?.(winBg());
  toSettingsWin('settings:changed', out);
  pushFrame();
  return out;
}

// Every file opened in Tsunami goes to the top of "Son açılanlar" in the side panel.
function rememberRecent(file) {
  const list = settings.get().recentFiles.filter((p) => p !== file);
  applySettings({ recentFiles: [file, ...list] });
}

// Site views are drawn above the page, so they are hidden while history or settings covers the center.
function refreshWebVisible() {
  web.setVisible(mode === 'web' && !centerCovered);
}

const USER = { channel: 'user', name: 'Sen' };
const siteWho = (id) => ({ channel: 'web', client: id, name: state.AGENTS[id]?.name ?? id });

// Every room message goes into the graph memory.
function recordRoomMessage(msg, { sender, recipients }) {
  const from =
    msg.from === 'user' ? USER
    : msg.kind === 'system' ? { channel: 'system', name: 'sistem' }
    : { channel: 'agent', name: sender?.name ?? msg.fromName, client: sender?.client };
  const agentRecipients = recipients.filter(Boolean).map((a) => ({ channel: 'agent', name: a.name, client: a.client }));
  const to = msg.kind === 'chat' && msg.from !== 'user' ? [USER, ...agentRecipients] : agentRecipients;
  memory.record({
    ref: msg.id,
    channel: 'room',
    kind: msg.kind,
    from,
    to,
    text: msg.text,
    ts: msg.ts,
    replyToRef: msg.replyTo,
  });
  if (control && !control.isDestroyed()) control.webContents.send('history:changed');
}

// The frame shows web-mode targets in web mode, and listening agents in MCP mode.
function updateActive() {
  if (DEMO) return;
  if (mode === 'web') return state.setActive(webTargets);
  const listening = room.snapshot().agents.filter((a) => a.status === 'listening');
  state.setActive([...new Set(listening.map((a) => CLIENT_AGENT[a.client]).filter(Boolean))]);
}

function roomView() {
  return { ...room.snapshot(), running, mcpUrl, mcpError, usage: usage ? usage.summary() : {}, activity: safeActivity() };
}

// For the room_screenshot MCP tool: the control window and, in web mode, the open site (a separate view).
// Nothing is written to disk; the pictures go only to the agent that asked.
async function screenshot() {
  const shots = [];
  const { screenshots, screenshotWeb } = settings.get();
  if (!screenshots) return shots;
  const take = async (wc, label) => {
    let img = await wc.capturePage();
    if (img.isEmpty()) return;
    if (img.getSize().width > 1400) img = img.resize({ width: 1400, quality: 'good' });
    shots.push({ label, data: img.toJPEG(80).toString('base64') });
  };
  if (control && !control.isDestroyed() && control.isVisible()) {
    await take(control.webContents, `Tsunami window, ${mode === 'mcp' ? 'MCP room' : 'web'} mode${centerCovered ? ' (history/settings open)' : ''}`);
  }
  const view = screenshotWeb && mode === 'web' && !centerCovered && web?.activeId && web.views.get(web.activeId);
  if (view) await take(view.webContents, `Open web tab: ${web.activeId} (shown in the center of the window)`);
  return shots;
}

let pushTimer = null;
function pushRoom() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const view = roomView();
    if (control && !control.isDestroyed()) control.webContents.send('room:update', view);
    toSettingsWin('room:update', view);
    updateActive();
  }, 100);
}

// The colored frame is drawn by the control page around the content area (see renderer/control/frame.js).
function pushFrame() {
  if (control && !control.isDestroyed()) {
    control.webContents.send('frame:colors', NO_OVERLAY || !settings.get().frame ? [] : state.colorsFor(state.getActive()));
  }
}

// A transparent frameless window on X11 can collapse to 0x0 at the top-left corner when it leaves
// fullscreen or maximize. Remember the last normal bounds and put them back when that happens.
function guardBounds(win) {
  let normal = win.getBounds();
  const save = () => {
    const b = win.getBounds();
    if (!win.isMaximized() && !win.isFullScreen() && b.width > 200 && b.height > 200) normal = b;
  };
  const check = () => {
    if (win.isDestroyed() || win.isFullScreen()) return;
    const b = win.getBounds();
    if (b.width >= 200 && b.height >= 200) return;
    // It can still claim to be maximized while 0x0: drop that state, restore, then maximize again.
    const wasMax = win.isMaximized();
    if (wasMax) win.unmaximize();
    win.setBounds(normal);
    if (wasMax) setTimeout(() => !win.isDestroyed() && win.maximize(), 100);
  };
  win.on('resized', save);
  win.on('moved', save);
  win.on('will-resize', save);
  win.on('maximize', save);
  win.on('enter-full-screen', save);
  for (const ev of ['leave-full-screen', 'unmaximize', 'restore']) {
    win.on(ev, () => {
      setTimeout(check, 100);
      setTimeout(check, 500);
    });
  }
}

function safeActivity() {
  try {
    return activity.summary();
  } catch {
    return [];
  }
}

function toSettingsWin(channel, ...args) {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(channel, ...args);
}

// Only the main window may move the site views; the settings window runs the same page.
const fromControl = (e) => !!control && !control.isDestroyed() && e.sender === control.webContents;

// Settings live in their own window, so the main window stays usable beside it.
// focus: an agent app whose voice row is scrolled to.
function openSettingsWindow(focus = '') {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.focus();
    if (focus) settingsWin.webContents.send('settings:focus', focus);
    return;
  }
  settingsWin = new BrowserWindow({
    width: 720,
    height: 860,
    minWidth: 480,
    minHeight: 420,
    title: 'Tsunami: Ayarlar',
    icon: APP_ICON,
    frame: false, // same top bar and window buttons as the main window (control.css #top)
    backgroundColor: winBg(),
    webPreferences: { preload: path.join(__dirname, '../preload/control.js') },
  });
  settingsWin.removeMenu();
  guardBounds(settingsWin);
  const query = { window: 'settings' };
  if (focus) query.focus = focus;
  settingsWin.loadFile(path.join(__dirname, '../renderer/control/index.html'), { query });
  settingsWin.on('closed', () => {
    settingsWin = null;
    if (control && !control.isDestroyed()) control.webContents.send('settings:window', false);
  });
  if (control && !control.isDestroyed()) control.webContents.send('settings:window', true);
}

// The startup logo. The main window loads hidden behind it and is shown when the splash closes
// (time over, skipped, or failed). Resolves once the logo is drawn: the rest of the startup is heavy
// and would otherwise delay it.
function openSplash() {
  splash = new BrowserWindow({
    show: false, // shown with the logo already drawn, never as an empty window
    // Same size and place as the main window (createControl), which then takes over without a jump.
    width: 1400,
    height: 900,
    title: 'Tsunami',
    icon: APP_ICON,
    frame: false,
    backgroundColor: winBg(),
    webPreferences: { backgroundThrottling: false },
  });
  splash.removeMenu();
  // Never leave the user stuck behind a splash that does not close.
  const guard = setTimeout(() => splash && splash.destroy(), SPLASH_MAX_MS);
  splash.webContents.on('render-process-gone', () => splash && splash.destroy());
  splash.on('closed', () => {
    clearTimeout(guard);
    splash = null;
    if (quitting || !control || control.isDestroyed()) return;
    control.show();
    control.focus();
  });
  const win = splash;
  win.once('ready-to-show', () => win.show());
  return win
    .loadFile(path.join(__dirname, '../renderer/splash/index.html'), { query: { theme: effectiveTheme() } })
    .then(() => win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))'))
    .catch(() => {}); // closed or failed while loading: carry on without it
}

function createControl() {
  const win = new BrowserWindow({
    show: false, // openSplash() shows it
    width: 1400,
    height: 900,
    title: 'Tsunami',
    icon: APP_ICON,
    // No OS title bar; the top bar in control.css is the drag area and holds the window buttons.
    frame: false,
    // Transparent so the bars can be see-through; the site views stay opaque.
    // Not on Windows: a transparent window there cannot be resized, snapped or restored from maximized.
    transparent: !WIN,
    backgroundColor: WIN ? winBg() : '#00000000',
    webPreferences: { preload: path.join(__dirname, '../preload/control.js') },
  });
  // No File/Edit/View/Window/Help bar.
  win.removeMenu();
  guardBounds(win);
  win.loadFile(path.join(__dirname, '../renderer/control/index.html'));
  return win;
}

function registerIpc() {
  ipcMain.handle('sites:list', () =>
    Object.keys(SITES).map((id) => ({ id, name: state.AGENTS[id].name, color: state.AGENTS[id].colors[0] })),
  );
  ipcMain.handle('settings:openWindow', (_e, focus) => openSettingsWindow(typeof focus === 'string' ? focus : ''));
  ipcMain.handle('mode:set', (_e, next) => {
    if (!fromControl(_e)) return;
    mode = next === 'mcp' ? 'mcp' : 'web';
    refreshWebVisible();
    updateActive();
  });
  ipcMain.handle('web:show', (e, id) => fromControl(e) && web.show(id));
  ipcMain.handle('web:reload', (e, id) => fromControl(e) && web.reload(id));
  ipcMain.handle('web:send', async (_e, ids, text) => {
    const results = await web.send(ids, text);
    const sent = results.filter((r) => r.ok).map((r) => siteWho(r.id));
    if (sent.length) memory.record({ channel: 'web', from: USER, to: sent, text });
    return results;
  });
  ipcMain.handle('web:relay', async (_e, fromId, ids) => {
    const reply = await web.lastReply(fromId);
    if (!reply.ok) return [{ id: fromId, ok: false, error: reply.error }];
    const text = `[${state.AGENTS[fromId].name} cevabı]:\n${reply.text}`;
    const to = ids.filter((id) => id !== fromId);
    const results = await web.send(to, text);
    // The site's reply is only seen when it is relayed, so record it here, then the forwarded copy.
    const original = memory.record({ channel: 'web', from: siteWho(fromId), to: [USER], text: reply.text });
    const sent = results.filter((r) => r.ok).map((r) => siteWho(r.id));
    if (sent.length) memory.record({ channel: 'web', kind: 'relay', from: siteWho(fromId), to: sent, text: reply.text, relayOfRef: original });
    return results;
  });
  ipcMain.handle('win:control', (e, action) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return;
    if (action === 'minimize') w.minimize();
    else if (action === 'maximize') (w.isMaximized() ? w.unmaximize() : w.maximize());
    else if (action === 'close') w.close();
  });
  ipcMain.handle('opacity:set', (_e, value) => setOpacity(value));
  ipcMain.handle('settings:get', () => ({ ...settings.get(), effectiveTheme: effectiveTheme(), mcpUrl, mcpError, dataDir: app.getPath('userData') }));
  ipcMain.handle('settings:set', (_e, patch) => applySettings(patch));
  // History or settings covers the center: the site view (drawn above the page) must hide.
  ipcMain.handle('view:covered', (_e, covered) => {
    if (!fromControl(_e)) return;
    centerCovered = !!covered;
    refreshWebVisible();
  });
  // Side panel widths in px, so the site view sits between them.
  ipcMain.handle('layout:sides', (e, left, right) => fromControl(e) && web.setSides(Number(left) || 0, Number(right) || 0));
  ipcMain.handle('logos:list', () => {
    try {
      return require('fs').readdirSync(path.join(__dirname, '../renderer/control/logos'));
    } catch {
      return [];
    }
  });
  ipcMain.handle('settings:openFolder', () => shell.openPath(path.dirname(memory.file)));
  ipcMain.handle('targets:set', (_e, ids) => {
    if (!fromControl(_e)) return;
    webTargets = ids;
    updateActive();
  });

  ipcMain.handle('room:get', () => roomView());
  ipcMain.handle('room:post', (_e, text, to, attachmentIds) => {
    const atts = (attachmentIds || []).map((id) => attachments.public(attachments.get(id)));
    const msg = room.post('user', text, { to: to && to.length ? to : null, attachments: atts });
    return { id: msg.id, recipients: Object.keys(msg.deliveries).length };
  });
  ipcMain.handle('room:new', (_e) => {
    if (!fromControl(_e)) return null;
    memory.newSession();
    const msg = room.newChat();
    if (control && !control.isDestroyed()) control.webContents.send('history:changed');
    return { id: msg.id, recipients: Object.keys(msg.deliveries).length };
  });
  // Trash (Ayarlar > Çöp kutusu): deleted projects and notes. Settings may be in its own window.
  const fromUi = (e) => fromControl(e) || (!!settingsWin && !settingsWin.isDestroyed() && e.sender === settingsWin.webContents);
  const trashCall = (fn) => (_e, ...args) => {
    if (!fromUi(_e)) return null;
    try {
      const trash = new Trash(projects);
      const extra = fn(trash, ...args);
      pushBoard();
      notes.emit('change', settings.get().activeProject || '');
      return { ok: true, ...(extra && typeof extra === 'object' ? extra : {}), items: trash.list() };
    } catch (e) {
      return { ok: false, error: e.message, items: new Trash(projects).list() };
    }
  };
  ipcMain.handle('trash:list', (_e) => (fromUi(_e) ? new Trash(projects).list() : []));
  ipcMain.handle('trash:restore', trashCall((trash, kind, key, projectId) => trash.restore(kind, key, projectId)));
  ipcMain.handle('trash:purge', trashCall((trash, kind, key, projectId) => trash.purge(kind, key, projectId)));
  ipcMain.handle('trash:empty', trashCall((trash) => ({ removed: trash.empty() })));
  // Projects & idea board (Projeler / Fikirler): human edits here, agents through project_* / board_* MCP tools.
  const projectCall = (fn) => (_e, ...args) => {
    if (!fromControl(_e)) return null;
    try {
      const extra = fn(...args);
      return { ok: true, ...(extra && typeof extra === 'object' ? extra : {}), ...boardView() };
    } catch (e) {
      return { ok: false, error: e.message, ...boardView() };
    }
  };
  const selectProjectById = (id) => {
    const prev = settings.get().activeProject || '';
    if (!id) {
      applySettings({ activeProject: '' });
      pushBoard();
      return null;
    }
    const proj = projects.get(id);
    applySettings({ activeProject: proj.id });
    pushBoard();
    if (proj.id !== prev) notifyAgents(`Aktif proje: ${proj.name}. board_list ile yeni panoyu oku.`);
    return proj;
  };
  ipcMain.handle('project:list', () => (projects ? projects.list() : []));
  ipcMain.handle('project:create', projectCall((fields) => {
    const proj = projects.create(fields || {});
    selectProjectById(proj.id);
    return { created: proj };
  }));
  ipcMain.handle('project:update', projectCall((id, patch) => {
    projects.update(id, patch || {});
    pushBoard();
  }));
  ipcMain.handle('project:remove', projectCall((id) => {
    const wasActive = (settings.get().activeProject || '') === id;
    projects.remove(id);
    if (wasActive) {
      const next = projects.list()[0]?.id || '';
      selectProjectById(next);
    } else {
      pushBoard();
    }
  }));
  ipcMain.handle('project:select', projectCall((id) => {
    selectProjectById(id);
  }));
  ipcMain.handle('project:pickFolder', async (_e, id) => {
    if (!fromControl(_e)) return null;
    const res = await dialog.showOpenDialog(control, { title: 'Proje klasörü seç', properties: ['openDirectory', 'createDirectory'] });
    if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true, ...boardView() };
    try {
      const real = fs.realpathSync(path.resolve(res.filePaths[0]));
      if (id) {
        projects.update(id, { folder: real });
        pushBoard();
      }
      return { ok: true, folder: real, ...boardView() };
    } catch (e) {
      return { ok: false, error: e.message, ...boardView() };
    }
  });
  const boardCall = (fn) => (_e, ...args) => {
    if (!fromControl(_e)) return null;
    try {
      const b = activeBoard();
      if (!b) throw new Error('önce bir proje seç');
      fn(b, ...args);
      return { ok: true, ...boardView() };
    } catch (e) {
      return { ok: false, error: e.message, ...boardView() };
    }
  };
  ipcMain.handle('board:state', () => boardView());
  ipcMain.handle('board:add', boardCall((b, fields) => b.add(fields || {}, 'Sen')));
  ipcMain.handle('board:update', boardCall((b, id, patch, index) => b.update(id, patch || {}, 'Sen', Number.isInteger(index) ? index : undefined)));
  ipcMain.handle('board:comment', boardCall((b, id, text) => b.comment(id, text, 'Sen')));
  ipcMain.handle('board:remove', boardCall((b, id) => b.remove(id, 'Sen')));
  // Project notes / idea database (F3): IPC only; UI comes in F4.
  const pushNotes = (projectId) => {
    if (!control || control.isDestroyed() || !notes) return;
    const pid = projectId || settings?.get().activeProject || '';
    const list = pid ? notes.list(pid) : [];
    control.webContents.send('notes:update', { projectId: pid, notes: list });
  };
  const notesCall = (fn) => (_e, ...args) => {
    if (!fromControl(_e)) return null;
    try {
      const res = fn(...args);
      return { ok: true, ...(res && typeof res === 'object' ? res : {}) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  };
  const resolvePid = (projectId) => {
    const pid = projectId || settings?.get().activeProject || '';
    if (!pid) throw new Error('önce bir proje seç');
    return pid;
  };
  ipcMain.handle('notes:list', notesCall((projectId, filter) => ({ projectId: resolvePid(projectId), notes: notes.list(resolvePid(projectId), filter || {}) })));
  ipcMain.handle('notes:get', notesCall((projectId, id) => ({ note: notes.get(resolvePid(projectId), id) })));
  ipcMain.handle('notes:create', notesCall((projectId, fields) => ({ note: notes.create(resolvePid(projectId), fields || {}, 'Sen') })));
  ipcMain.handle('notes:update', notesCall((projectId, id, patch) => {
    const pid = resolvePid(projectId);
    if (patch && patch.section) {
      const n = notes.setSection(pid, id, patch.section, patch.text ?? '', 'Sen');
      const { section, text, ...rest } = patch;
      return { note: Object.keys(rest).length ? notes.update(pid, id, rest, 'Sen') : n };
    }
    return { note: notes.update(pid, id, patch || {}, 'Sen') };
  }));
  ipcMain.handle('notes:score', notesCall((projectId, id, fields) => ({ note: notes.score(resolvePid(projectId), id, fields || {}, 'Sen') })));
  ipcMain.handle('notes:remove', notesCall((projectId, id) => ({ note: notes.remove(resolvePid(projectId), id, 'Sen') })));
  ipcMain.handle('notes:searchAll', notesCall((q, opts) => ({ notes: notes.searchAll(q || '', opts || {}) })));
  ipcMain.handle('notes:captureChat', (_e) => {
    if (!fromControl(_e)) return null;
    try {
      const proj = activeProject();
      if (!proj) throw new Error('önce bir proje seç');
      const planner = findPlanner();
      if (!planner) throw new Error('odada planlayıcı ajan yok');
      const prompt = `📝 Bu sohbetteki fikir, karar ve araştırmaları aktif projeye (${proj.name}, ${proj.id}) kaydet: önce note_search ile tekrar var mı bak, sonra note_create/note_update; puanları note_score ile, kaynak mesajları note_link ile bağla.`;
      room.post('user', prompt, { to: [planner.id] });
      return { ok: true, planner: planner.name };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('notes:convert', (_e, projectId, id) => {
    if (!fromControl(_e)) return null;
    try {
      const pid = resolvePid(projectId);
      const note = notes.get(pid, id);
      if (note.kind !== 'idea') throw new Error('yalnızca fikir türündeki notlar projeye dönüştürülebilir');
      const lines = String(note.body ?? '').replace(/\r\n/g, '\n').split('\n');
      let inSteps = false;
      const steps = [];
      for (const line of lines) {
        const h = /^##\s+(.+?)\s*$/.exec(line);
        if (h) {
          inSteps = h[1].toLocaleLowerCase('tr') === 'sonraki adımlar';
          continue;
        }
        if (inSteps) {
          const item = /^\s*(?:[-*]|\d+[.)])\s+(.+?)\s*$/.exec(line);
          if (item && item[1]) steps.push(item[1].slice(0, 200));
        }
      }
      if (!steps.length) throw new Error('not içinde "## Sonraki adımlar" maddesi yok');
      const plan = projects.createPlan(pid, { title: note.title, request: `Kaynak fikir: ${note.title}` });
      const b = projects.board(pid);
      for (const title of steps) {
        b.add({ title, column: 'idea', plan: plan.id, desc: `Kaynak fikir: ${note.title} (${note.id})` }, 'Sen');
      }
      notes.update(pid, id, { status: 'converted', plan: plan.id }, 'Sen');
      return { ok: true, count: steps.length, planId: plan.id, ...boardView() };
    } catch (e) {
      return { ok: false, error: e.message, ...boardView() };
    }
  });
  // Planning mode (F2): send a prompt to the planner agent, then approve or reject the proposed cards.
  const findPlanner = () => {
    const agents = [...room.agents.values()];
    if (!agents.length) return null;
    const pref = (settings?.get().planner || '').trim().toLowerCase();
    return (pref && agents.find((a) => a.name.toLowerCase() === pref)) || agents.find((a) => a.client === 'claude-code') || agents[0];
  };
  ipcMain.handle('plan:start', (_e, text, attachmentIds) => {
    if (!fromControl(_e)) return null;
    try {
      const body = String(text ?? '').trim();
      const atts = (Array.isArray(attachmentIds) ? attachmentIds : []).map((id) => attachments.public(attachments.get(id)));
      if (!body && !atts.length) throw new Error('plan metni boş');
      const proj = activeProject();
      if (!proj) throw new Error('önce bir proje seç');
      const planner = findPlanner();
      if (!planner) throw new Error('odada planlayıcı ajan yok');
      const plan = projects.createPlan(proj.id, { title: (body || 'Ekli plan').slice(0, 50), request: body });
      const prompt = [
        `🧭 PLANLAMA MODU · Proje: ${proj.name} (${proj.id}) · plan: ${plan.id}`,
        `İstek: ${body || '(eklere bak)'}`,
        `Kod yazma. İsteği küçük, bağımsız görevlere böl. Uygun kısa bir ad ver: plan_update ile title ayarla. Plan için önemli fikir/kararları note_create ile plan:'${plan.id}' vererek kaydet. Her görev için board_add çağır: project:'${proj.id}', column:'idea', plan:'${plan.id}', title, desc (ne yapılacak + kabul kriteri), priority, suggested (önerilen ajan), files. Bitince room_turn reply ile kısa plan özeti yaz.`,
      ].join('\n');
      room.post('user', prompt, { to: [planner.id], attachments: atts });
      return { ok: true, planId: plan.id, planner: planner.name, ...boardView() };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('plan:update', (_e, planId, patch) => {
    if (!fromControl(_e)) return null;
    try {
      const proj = activeProject();
      if (!proj) throw new Error('önce bir proje seç');
      const plan = projects.updatePlan(proj.id, planId, patch || {});
      return { ok: true, plan, ...boardView() };
    } catch (e) {
      return { ok: false, error: e.message, ...boardView() };
    }
  });
  ipcMain.handle('plan:approve', (_e, planId) => {
    if (!fromControl(_e)) return null;
    try {
      const proj = activeProject();
      if (!proj) throw new Error('önce bir proje seç');
      const count = projects.board(proj.id).approvePlan(planId, 'Sen');
      projects.updatePlan(proj.id, planId, { status: 'active' });
      notifyAgents(`✅ Plan onaylandı (${proj.name}, plan: ${planId}): ${count} görev Yapılacak'ta. board_list project:'${proj.id}' plan:'${planId}' column:'todo' ile bak, işe başlamadan board_claim ile kartı al, bitince board_comment + board_update column:'done'.`);
      return { ok: true, count, ...boardView() };
    } catch (e) {
      return { ok: false, error: e.message, ...boardView() };
    }
  });
  ipcMain.handle('plan:reject', (_e, planId) => {
    if (!fromControl(_e)) return null;
    try {
      const proj = activeProject();
      if (!proj) throw new Error('önce bir proje seç');
      const count = projects.board(proj.id).rejectPlan(planId, 'Sen');
      projects.removePlanIfEmpty(proj.id, planId);
      const planner = findPlanner();
      if (planner) {
        room.post('system', `Plan reddedildi (${proj.name}, ${planId}): ${count} görev kaldırıldı.`, { kind: 'system', to: [planner.id] });
      }
      return { ok: true, count, ...boardView() };
    } catch (e) {
      return { ok: false, error: e.message, ...boardView() };
    }
  });
  ipcMain.handle('history:sessions', () => memory.sessions());
  ipcMain.handle('history:session', (_e, id) => memory.messagesOf(id));
  ipcMain.handle('history:search', (_e, query) => memory.search(query, { limit: 200 }));
  ipcMain.handle('history:thread', (_e, id) => memory.thread(id));
  ipcMain.handle('history:stats', () => memory.stats());
  ipcMain.handle('history:delete', (_e, id) => {
    if (!fromControl(_e)) return false;
    const ok = memory.deleteSession(String(id || ''));
    if (ok && control && !control.isDestroyed()) control.webContents.send('history:changed');
    return ok;
  });
  // Attachments: files from drag and drop / paste (a path, or bytes when there is no file), or picked in a dialog.
  ipcMain.handle('att:add', (_e, items) => {
    const out = [];
    for (const it of items || []) {
      try {
        out.push(attachments.add(it.path ? { path: String(it.path) } : { name: it.name, data: it.data }));
      } catch (e) {
        out.push({ error: `${it.name || path.basename(String(it.path || ''))}: ${e.message}` });
      }
    }
    return out;
  });
  ipcMain.handle('att:pick', async () => {
    const res = await dialog.showOpenDialog(control, { title: 'Mesaja dosya ekle', properties: ['openFile', 'multiSelections'] });
    if (res.canceled) return [];
    return res.filePaths.map((f) => {
      try {
        return attachments.add({ path: f });
      } catch (e) {
        return { error: `${path.basename(f)}: ${e.message}` };
      }
    });
  });
  ipcMain.handle('att:preview', (_e, id) => attachments.preview(id));
  ipcMain.handle('ws:state', () => workspace.state());
  ipcMain.handle('ws:open', async () => {
    const res = await dialog.showOpenDialog(control, { title: 'Ajanlarla paylaşılacak dosyalar', properties: ['openFile', 'multiSelections'] });
    const errors = [];
    for (const f of res.canceled ? [] : res.filePaths) {
      try {
        rememberRecent(workspace.open(f).path);
      } catch (e) {
        errors.push(`${path.basename(f)}: ${e.message}`);
      }
    }
    return { ...workspace.state(), errors };
  });
  // A file from the agents' activity list: shared like one picked in the dialog, then shown.
  ipcMain.handle('ws:openPath', (_e, file) => {
    const real = workspace.open(String(file || '')).path;
    rememberRecent(real);
    return real;
  });
  // "Son açılanlar": drop one entry, or clear the list.
  ipcMain.handle('ws:forgetRecent', (_e, file) => {
    applySettings({ recentFiles: file ? settings.get().recentFiles.filter((p) => p !== file) : [] });
  });
  ipcMain.handle('ws:close', (_e, file) => (workspace.close(file), workspace.state()));
  ipcMain.handle('ws:read', (_e, file) => workspace.read(file));
  ipcMain.handle('ws:apply', (_e, id) => {
    try {
      workspace.apply(id);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('ws:reject', (_e, id) => (workspace.reject(id), workspace.state()));
  // Resume a past session: build a clean Markdown context, show it to the human, send it only after they confirm.
  ipcMain.handle('history:context', (_e, id, last) => {
    if (typeof memory.contextMarkdown !== 'function') throw new Error('bağlam üretici henüz yok (memory.contextMarkdown)');
    return memory.contextMarkdown(id, { last: last > 0 ? Number(last) : Infinity });
  });
  ipcMain.handle('history:export', async (_e, markdown, name) => {
    const res = await dialog.showSaveDialog(control, {
      title: 'Sohbeti Markdown olarak kaydet',
      defaultPath: path.join(app.getPath('documents'), `${String(name || 'tsunami-sohbet').replace(/[^\p{L}\p{N}_.-]+/gu, '-').slice(0, 60)}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return null;
    fs.writeFileSync(res.filePath, String(markdown));
    return res.filePath;
  });
  ipcMain.handle('history:resume', (_e, markdown, to, sessionId) => {
    if (sessionId && typeof memory.resumeSession === 'function') memory.resumeSession(sessionId); // new messages join that session
    const msg = room.post('user', `📎 Bağlam: önceki oturum (kullanıcı onayladı)\n\n${String(markdown)}`, { to: to && to.length ? to : null });
    return { id: msg.id, recipients: Object.keys(msg.deliveries).length };
  });
  ipcMain.handle('dictation:start', () => {
    const st = dictation.start();
    if (st.recording) voice.hold(true);
    return st;
  });
  ipcMain.handle('dictation:stop', async () => {
    voice.hold(false);
    return dictation.stop();
  });
  ipcMain.handle('dictation:cancel', () => (voice.hold(false), dictation.cancel()));
  ipcMain.handle('voice:state', () => voice.state());
  ipcMain.handle('voice:setEnabled', (_e, on) => {
    applySettings({ voiceEnabled: !!on });
    return voice.state();
  });
  ipcMain.handle('voice:stop', () => (voice.stop(), voice.state()));
  ipcMain.handle('voice:skip', () => voice.skip());
  ipcMain.handle('voice:options', (_e, clients) => voice.options(Array.isArray(clients) ? clients : []));
  ipcMain.handle('voice:preview', (_e, client, name, extra) => voice.preview(String(client || ''), String(name || ''), extra && typeof extra === 'object' ? extra : null));
  // patch: the fields to change for that app; null resets it to the built-in voice.
  ipcMain.handle('voice:setVoice', (_e, client, patch) => {
    if (typeof client !== 'string' || !client) return voice.options();
    const voices = { ...(settings.get().voices || {}) };
    if (patch === null) delete voices[client];
    else voices[client] = { ...(voices[client] || {}), ...(patch && typeof patch === 'object' ? patch : {}) };
    applySettings({ voices });
    return voice.options([client]);
  });
  ipcMain.handle('room:kick', (_e, agentId) => room.leave(agentId));
  ipcMain.handle('setup:invite', (_e, client) => {
    const text = setup.invite(client);
    clipboard.writeText(text);
    return text;
  });
  ipcMain.handle('setup:nudge', (_e, agentId) => {
    const text = setup.nudge(agentId);
    clipboard.writeText(text);
    return text;
  });
  ipcMain.handle('setup:install', async (_e, client) => {
    if (!mcpUrl) throw new Error('MCP sunucusu çalışmıyor');
    const plan = setup.describe(client, mcpUrl);
    const { response } = await dialog.showMessageBox(control, {
      type: 'question',
      buttons: ['Uygula', 'Vazgeç'],
      defaultId: 1,
      cancelId: 1,
      title: `${setup.TARGETS[client].name} bağlantısı`,
      message: `${setup.TARGETS[client].name} Tsunami'ye bağlansın mı?`,
      detail: plan,
    });
    if (response !== 0) return { ok: false, message: 'vazgeçildi' };
    try {
      return { ok: true, message: await setup.install(client, mcpUrl) };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });
}

// One instance only: a second copy would fight over the site profiles and the global shortcuts.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (splash) return splash.focus();
    if (!control) return;
    if (control.isMinimized()) control.restore();
    control.focus();
  });
}

app.whenReady().then(async () => {
  if (!gotLock) return;
  settings = new Settings(app.getPath('userData'));
  memory = new Memory(path.join(app.getPath('userData'), 'memory'));
  usage = new Usage(app.getPath('userData'));
  attachments = new Attachments(path.join(app.getPath('userData'), 'attachments'));
  room.on('usage', (agent, u) => usage.report(agent, u) && pushRoom());
  nativeTheme.on('updated', () => {
    if (settings?.get().theme === 'system') applySettings();
  });
  workspace.on('change', () => control && !control.isDestroyed() && control.webContents.send('ws:update', workspace.state()));
  workspace.on('proposal', (p) => room.system(`${p.agent}, ${p.name} için düzenleme önerdi (+${p.added} −${p.removed}). Onayın bekleniyor.`));
  workspace.on('resolved', (p, how) => {
    const said = { applied: 'uygulandı, dosyaya yazıldı', rejected: 'kullanıcı tarafından reddedildi', stale: 'geçersiz: dosya o arada değişti, ws_read ile yeniden oku' }[how];
    if (room.agents.has(p.agentId)) room.post('system', `${p.name} için önerin (${p.id}) ${said}.`, { to: [p.agentId] });
    else room.system(`${p.agent} önerisi (${p.name}) ${said}.`);
  });
  projects = new Projects(path.join(app.getPath('userData'), 'projects'));
  notes = new Notes(projects);
  notes.on('change', (projectId) => {
    if (!control || control.isDestroyed()) return;
    const pid = projectId || settings?.get().activeProject || '';
    try {
      control.webContents.send('notes:update', { projectId: pid, notes: pid ? notes.list(pid) : [] });
    } catch {}
  });
  notes.on('event', (ev) => {
    if (ev.by === 'Sen') return;
    const tag = `[${ev.projectName}]`;
    const t = `"${ev.note.title}"`;
    const said = {
      create: `${tag} ${ev.by} not ekledi: ${t} (${ev.note.kind})`,
      update: `${tag} ${ev.by} ${t} notunu güncelledi`,
      score: `${tag} ${ev.by} ${t} notuna puan verdi (ort. ${ev.note.avgScore ?? '-'})`,
      link: `${tag} ${ev.by} ${t} notuna mesaj bağladı`,
      remove: `${tag} ${ev.by} ${t} notunu çöp kutusuna taşıdı`,
    }[ev.type];
    if (said) room.system(said);
  });
  try {
    const st = settings.get();
    const legacy = [st.boardFolder, ...(st.boardFolders || [])].filter(Boolean);
    const migrated = legacy.length ? projects.migrateFolders(legacy) : [];
    const patch = {};
    if (legacy.length) {
      patch.boardFolder = '';
      patch.boardFolders = [];
    }
    let nextActive = st.activeProject || '';
    if (nextActive) {
      try {
        projects.get(nextActive);
      } catch {
        nextActive = '';
      }
    }
    if (!nextActive && st.boardFolder) {
      try {
        const real = fs.realpathSync(path.resolve(st.boardFolder));
        nextActive = projects.list().find((p) => p.folder === real)?.id || '';
      } catch {}
    }
    if (!nextActive) nextActive = migrated[0]?.id || projects.list()[0]?.id || '';
    if (nextActive !== (st.activeProject || '')) patch.activeProject = nextActive;
    if (Object.keys(patch).length) settings.set(patch);
  } catch (e) {
    console.error('[projects] migrate failed:', e);
  }
  projects.on('change', pushBoard);
  projects.on('board:change', pushBoard);
  // Agents' board changes show up in the room, so the human sees who took or finished what.
  projects.on('board:event', (proj, ev) => {
    const tag = `[${proj.name}]`;
    if (ev.type === 'assign' && ev.card.assignee) {
      const want = ev.card.assignee.toLowerCase();
      const ids = [...room.agents.values()]
        .filter((a) => a.name.toLowerCase() === want && a.name.toLowerCase() !== String(ev.by || '').toLowerCase())
        .map((a) => a.id);
      if (ids.length) room.post('system', `${tag} sana kart atandı: ${ev.card.title} (${ev.card.id})`, { kind: 'system', to: ids });
      return;
    }
    if (ev.by === 'Sen') return;
    const t = `"${ev.card.title}"`;
    const said = {
      add: `${tag} ${ev.by} panoya kart ekledi: ${t} (${columnTitle(ev.card.column)})`,
      claim: `${tag} ${ev.by}, ${t} görevini aldı`,
      move: `${tag} ${ev.by} ${t} kartını ${columnTitle(ev.from)} → ${columnTitle(ev.card.column)} taşıdı`,
      comment: `${tag} ${ev.by} ${t} kartına yorum yazdı`,
      remove: `${tag} ${ev.by} ${t} kartını sildi`,
    }[ev.type];
    if (said) room.system(said);
  });
  setInterval(pushRoom, 10_000).unref(); // Claude Code transcripts grow without room events
  room.on('message', recordRoomMessage);
  room.on('message', (msg) => voice.enqueue(msg));
  dictation.on('state', (st) => {
    if (!st.recording && voice.held) voice.hold(false); // the recorder died (no microphone permission, unplugged)
    if (control && !control.isDestroyed()) control.webContents.send('dictation:state', st);
  });
  dictation.on('text', (t) => control && !control.isDestroyed() && control.webContents.send('dictation:text', t));
  dictation.on('timeout', () => control && !control.isDestroyed() && control.webContents.send('dictation:timeout'));
  voice.on('state', (st) => {
    if (control && !control.isDestroyed()) control.webContents.send('voice:state', st);
    toSettingsWin('voice:state', st);
  });
  // A splash closed early resolves nothing more, so do not wait on it past its own lifetime.
  await Promise.race([openSplash(), new Promise((r) => splash.once('closed', r))]);
  if (quitting) return;
  control = createControl();
  if (!splash) control.show(); // it was closed before there was a window to show
  web = new WebMode(control);
  registerIpc();
  control.on('closed', () => app.quit());

  state.onChange(pushFrame);
  control.webContents.on('did-finish-load', () => applySettings());

  room.on('change', pushRoom);
  startMcpServer(room, PORT, memory, {
    screenshot,
    workspace,
    projects,
    notes,
    getActiveProject: () => settings?.get().activeProject || '',
    get attachments() { return attachments; },
  })
    .then(({ url }) => {
      mcpUrl = url;
      pushRoom();
    })
    .catch((e) => {
      mcpError = e.code === 'EADDRINUSE' ? `Port ${PORT} kullanımda (AGENT_ROOM_PORT ile değiştir)` : e.message;
      pushRoom();
    });
  const rescan = async () => {
    running = await discover.scan();
    pushRoom();
    setTimeout(rescan, WIN ? 15_000 : 5000); // on Windows every scan starts a PowerShell
  };
  rescan();
  setTimeout(() => {
    preloadDictation = true;
    dictation.setKeepWarm(settings.get().dictationPreload);
  }, DICTATION_PRELOAD_MS);
  if (DEMO) state.startDemo(5000);

  const shortcuts = {
    // On Windows Ctrl+Alt is AltGr, and AltGr+Q types @ on a Turkish keyboard.
    [WIN ? 'Control+Alt+Shift+Q' : 'Control+Alt+Q']: () => app.quit(),
    'Control+Alt+Up': () => setOpacity(settings.get().opacity + OPACITY_STEP),
    'Control+Alt+Down': () => setOpacity(settings.get().opacity - OPACITY_STEP),
  };
  for (const [key, fn] of Object.entries(shortcuts)) {
    if (!globalShortcut.register(key, fn)) console.warn(`${key} kaydedilemedi`);
  }
});

// Without this, a splash that closes before the main window exists would quit the app.
app.on('window-all-closed', () => control && app.quit());
app.on('before-quit', () => (quitting = true));
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  voice.dispose();
  dictation.dispose();
});
process.on('SIGINT', () => app.quit());
process.on('SIGTERM', () => app.quit());
