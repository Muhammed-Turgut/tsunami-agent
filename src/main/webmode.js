const { WebContentsView, shell } = require('electron');
const { SITES, sendScript, readScript } = require('./sites');

// Must match the bar heights in renderer/control/control.css.
const TOP_BAR = 52;
const BOTTOM_BAR = 104;
// Default gap around the site view where the colored frame shows (settings: frameWidth).
const FRAME = 6;

// Hosts allowed to open popups inside the app (sign-in flows). Everything else opens in the system browser.
const AUTH_HOSTS = /(^|\.)(google\.com|apple\.com|microsoft\.com|live\.com|openai\.com|chatgpt\.com|claude\.ai|anthropic\.com|deepseek\.com)$/;

class WebMode {
  constructor(win) {
    this.win = win;
    this.views = new Map();
    this.activeId = null;
    this.visible = true;
    this.opacity = 1;
    this.frame = FRAME;
    this.left = 0;
    this.right = 0;
    this.cssKeys = new Map();
    // On X11 a plain 'resize' is not always sent for maximize/fullscreen, and the size can lag behind:
    // listen to all of them and lay out again once the window manager has settled.
    for (const ev of ['resize', 'resized', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'restore', 'show']) {
      win.on(ev, () => {
        this.layout();
        setTimeout(() => this.layout(), 150);
      });
    }
  }

  ensure(id) {
    if (this.views.has(id)) return this.views.get(id);
    if (!SITES[id]) throw new Error(`bilinmeyen site: ${id}`);
    const view = new WebContentsView({
      webPreferences: { partition: `persist:${id}`, backgroundThrottling: false },
    });
    view.webContents.setWindowOpenHandler(({ url }) => {
      try {
        if (AUTH_HOSTS.test(new URL(url).hostname)) {
          // Sign-in popup: a plain window, without Electron's File / Edit / View menu.
          return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 720, autoHideMenuBar: true, title: 'Oturum aç' } };
        }
      } catch {}
      shell.openExternal(url);
      return { action: 'deny' };
    });
    view.webContents.on('did-create-window', (popup) => popup.removeMenu());
    // Transparent behind the page, so lowering the page's opacity shows what is behind the window.
    view.setBackgroundColor('#00000000');
    view.webContents.on('dom-ready', () => this.applyOpacity(id));
    view.webContents.loadURL(SITES[id].url);
    view.setVisible(false);
    this.win.contentView.addChildView(view);
    this.views.set(id, view);
    this.layout();
    return view;
  }

  layout() {
    const [w, h] = this.win.getContentSize();
    const F = this.frame;
    const bounds = {
      x: this.left + F,
      y: TOP_BAR + F,
      width: Math.max(0, w - this.left - this.right - F * 2),
      height: Math.max(0, h - TOP_BAR - BOTTOM_BAR - F * 2),
    };
    for (const v of this.views.values()) v.setBounds(bounds);
  }

  setSides(left, right) {
    this.left = left;
    this.right = right;
    this.layout();
  }

  setFrame(px) {
    if (px === this.frame) return;
    this.frame = px;
    this.layout();
  }

  refreshVisibility() {
    for (const [id, v] of this.views) v.setVisible(this.visible && id === this.activeId);
  }

  show(id) {
    this.ensure(id);
    this.activeId = id;
    this.refreshVisibility();
  }

  setVisible(visible) {
    this.visible = visible;
    this.refreshVisibility();
  }

  setOpacity(v) {
    if (v === this.opacity) return;
    this.opacity = v;
    for (const id of this.views.keys()) this.applyOpacity(id);
  }

  async applyOpacity(id) {
    const wc = this.views.get(id)?.webContents;
    if (!wc || wc.isDestroyed()) return;
    const old = this.cssKeys.get(id);
    this.cssKeys.delete(id);
    if (old) await wc.removeInsertedCSS(old).catch(() => {});
    if (this.opacity < 1) {
      this.cssKeys.set(id, await wc.insertCSS(`html { opacity: ${this.opacity} !important; }`));
    }
  }

  reload(id) {
    if (this.views.has(id)) this.views.get(id).webContents.reload();
  }

  async sendOne(id, text) {
    const wc = this.ensure(id).webContents;
    try {
      const res = await wc.executeJavaScript(sendScript(id, text), true);
      if (res.ok && res.via === 'enter') {
        // Trusted key press from the main process; synthetic DOM events are ignored by some composers.
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
        wc.sendInputEvent({ type: 'char', keyCode: '\r' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
      }
      return { id, ...res };
    } catch (e) {
      return { id, ok: false, error: e.message };
    }
  }

  send(ids, text) {
    return Promise.all(ids.map((id) => this.sendOne(id, text)));
  }

  async lastReply(id) {
    try {
      return await this.ensure(id).webContents.executeJavaScript(readScript(id));
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }
}

module.exports = { WebMode };
