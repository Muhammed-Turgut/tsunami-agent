// User settings, kept in settings.json next to the other app data. Pure Node (no Electron).
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  opacity: 1, // 0.6 .. 1
  frame: true, // colored frame around the open tab
  frameWidth: 6, // px, 4 .. 12
  frameSpeed: 0.6, // radians per second, 0 .. 2
  sendKey: 'ctrl-enter', // 'ctrl-enter' | 'enter'
  history: true, // record messages into the graph memory
  leftPanel: true, // history panel open
  rightPanel: true, // agents panel open
  screenshots: true, // agents may take a picture of the app window (room_screenshot)
  screenshotWeb: false, // ...and of the open web tab (it shows your own chats there)
  limits: {}, // token limit per agent app: { client: { plan, limit, window: '5h' | 'day' | 'week' | 'month' } }
};

// Keeps every value in range, so a hand-edited file cannot break the app.
function clean(v) {
  const num = (x, min, max, d) => (Number.isFinite(Number(x)) ? Math.min(max, Math.max(min, Number(x))) : d);
  return {
    opacity: Math.round(num(v.opacity, 0.6, 1, DEFAULTS.opacity) * 100) / 100,
    frame: v.frame !== false,
    frameWidth: Math.round(num(v.frameWidth, 4, 12, DEFAULTS.frameWidth)),
    frameSpeed: Math.round(num(v.frameSpeed, 0, 2, DEFAULTS.frameSpeed) * 10) / 10,
    sendKey: v.sendKey === 'enter' ? 'enter' : 'ctrl-enter',
    history: v.history !== false,
    leftPanel: v.leftPanel !== false,
    rightPanel: v.rightPanel !== false,
    screenshots: v.screenshots !== false,
    screenshotWeb: v.screenshotWeb === true,
    limits: cleanLimits(v.limits),
  };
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
