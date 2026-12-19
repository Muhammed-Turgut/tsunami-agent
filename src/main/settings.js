// User settings, kept in settings.json next to the other app data. Pure Node (no Electron).
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  opacity: 1, // 0.6 .. 1
  theme: 'system', // 'system' | 'dark' | 'light'
  frame: true, // colored frame around the open tab
  frameWidth: 6, // px, 4 .. 12
  frameSpeed: 0.6, // radians per second, 0 .. 2
  sendKey: 'ctrl-enter', // 'ctrl-enter' | 'enter'
  history: true, // record messages into the graph memory
  leftPanel: true, // left side open (activity bar + side panel)
  leftView: 'files', // view in the side panel: 'files' | 'activity' | 'history' | 'ideas'; '' = side panel closed, bar only
  recentFiles: [], // files opened in Tsunami, newest first (shown under "Son açılanlar")
  activeProject: '', // active project id (8 hex) under <userData>/projects/
  boardFolder: '', // legacy (kept only for one-time migration into projects/)
  boardFolders: [], // legacy (kept only for one-time migration into projects/)
  rightPanel: true, // agents panel open
  leftWidth: 264, // px, history panel (dragged at its edge)
  rightWidth: 280, // px, agents panel
  stageWidth: 0, // px, voice stage beside the chat; 0: automatic
  screenshots: true, // agents may take a picture of the app window (room_screenshot)
  screenshotWeb: false, // ...and of the open web tab (it shows your own chats there)
  planner: '', // planner agent name for Plan mode (empty: first claude-code, else first agent)
  dictationPreload: true, // load the shipped speech-to-text model when the app starts (dictation.js)
  voiceEnabled: false, // read agent messages aloud with local Piper TTS (voice.js)
  voiceEngine: 'piper', // 'piper' | 'supertonic' (falls back to Piper while Supertonic is not installed)
  voices: {}, // voice per agent app: { client: { st: 'M1'..'F5', piper: 'dfki', pitch, speed } }
  limits: {}, // token limit per agent app: { client: { plan, limit, window: '5h' | 'day' | 'week' | 'month' } }
};

const LEFT_VIEWS = ['files', 'activity', 'history', 'ideas', ''];
const MAX_RECENT = 20;

// Absolute paths only, no duplicates, newest first.
function cleanRecent(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const p of v) {
    if (typeof p === 'string' && path.isAbsolute(p) && p.length < 4096 && !out.includes(p)) out.push(p);
    if (out.length >= MAX_RECENT) break;
  }
  return out;
}

// Keeps every value in range, so a hand-edited file cannot break the app.
function clean(v) {
  const num = (x, min, max, d) => (Number.isFinite(Number(x)) ? Math.min(max, Math.max(min, Number(x))) : d);
  const boardFolder = typeof v.boardFolder === 'string' && path.isAbsolute(v.boardFolder) && v.boardFolder.length < 4096 ? v.boardFolder : '';
  const boardFolders = cleanRecent(v.boardFolders);
  if (boardFolder && !boardFolders.includes(boardFolder)) boardFolders.unshift(boardFolder);
  if (boardFolders.length > MAX_RECENT) boardFolders.length = MAX_RECENT;
  return {
    opacity: Math.round(num(v.opacity, 0.6, 1, DEFAULTS.opacity) * 100) / 100,
    theme: ['system', 'dark', 'light'].includes(v.theme) ? v.theme : 'system',
    frame: v.frame !== false,
    frameWidth: Math.round(num(v.frameWidth, 4, 12, DEFAULTS.frameWidth)),
    frameSpeed: Math.round(num(v.frameSpeed, 0, 2, DEFAULTS.frameSpeed) * 10) / 10,
    sendKey: v.sendKey === 'enter' ? 'enter' : 'ctrl-enter',
    history: v.history !== false,
    leftPanel: v.leftPanel !== false,
    leftView: LEFT_VIEWS.includes(v.leftView) ? v.leftView : DEFAULTS.leftView,
    recentFiles: cleanRecent(v.recentFiles),
    activeProject: typeof v.activeProject === 'string' && /^[0-9a-f]{8}$/.test(v.activeProject) ? v.activeProject : '',
    boardFolder,
    boardFolders,
    rightPanel: v.rightPanel !== false,
    leftWidth: Math.round(num(v.leftWidth, 180, 560, DEFAULTS.leftWidth)),
    rightWidth: Math.round(num(v.rightWidth, 200, 600, DEFAULTS.rightWidth)),
    stageWidth: Number(v.stageWidth) > 0 ? Math.round(num(v.stageWidth, 220, 1600, 0)) : 0,
    screenshots: v.screenshots !== false,
    screenshotWeb: v.screenshotWeb === true,
    planner: typeof v.planner === 'string' ? v.planner.trim().slice(0, 80) : '',
    dictationPreload: v.dictationPreload !== false,
    voiceEnabled: v.voiceEnabled === true,
    voiceEngine: v.voiceEngine === 'supertonic' ? 'supertonic' : 'piper',
    voices: cleanVoices(v.voices),
    limits: cleanLimits(v.limits),
  };
}

// Only the fields the user changed are kept; a missing field means the app's built-in voice.
function cleanVoices(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [client, o] of Object.entries(v).slice(0, 50)) {
    if (!/^[a-z0-9_.-]{1,40}$/.test(client) || !o || typeof o !== 'object') continue;
    const e = {};
    if (/^[MF][1-5]$/.test(o.st)) e.st = o.st;
    if (typeof o.piper === 'string' && /^[\w.-]{1,60}$/.test(o.piper)) e.piper = o.piper;
    for (const k of ['pitch', 'speed']) {
      const n = Number(o[k]);
      if (o[k] != null && o[k] !== '' && Number.isFinite(n)) e[k] = Math.round(Math.min(1.6, Math.max(0.6, n)) * 100) / 100;
    }
    if (Object.keys(e).length) out[client] = e;
  }
  return out;
}

const WINDOWS = ['5h', 'day', 'week', 'month'];
function cleanLimits(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [client, l] of Object.entries(v).slice(0, 50)) {
    if (!/^[a-z0-9_.-]{1,40}$/.test(client) || !l || typeof l !== 'object') continue;
    const limit = Number(l.limit);
    out[client] = {
      plan: String(l.plan ?? '').slice(0, 40),
      limit: Number.isFinite(limit) && limit > 0 ? Math.round(limit) : 0, // 0: no limit set
      window: WINDOWS.includes(l.window) ? l.window : 'day',
    };
  }
  return out;
}

class Settings {
  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {}
    this.values = clean({ ...DEFAULTS, ...saved });
  }

  get() {
    return { ...this.values };
  }

  set(patch) {
    this.values = clean({ ...this.values, ...patch });
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.values, null, 2));
    return this.get();
  }
}

module.exports = { Settings, DEFAULTS };
