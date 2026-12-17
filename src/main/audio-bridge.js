// Microphone and speaker through a hidden Electron window, for systems without the Linux audio tools
// (parecord, paplay). player() and recorder() return objects shaped like the child processes voice.js and
// dictation.js use: stdin / stdout, kill(), and the events 'close' and 'error'.
const { EventEmitter } = require('events');
const path = require('path');
const { BrowserWindow, ipcMain } = require('electron');

class AudioBridge {
  constructor() {
    this.win = null;
    this.ready = null; // resolves once the hidden page listens
    this.items = new Map(); // id -> the player or recorder object
    this.nextId = 1;
    ipcMain.on('audio:event', (e, id, type, data) => {
      if (!this.win || this.win.isDestroyed() || e.sender !== this.win.webContents) return;
      const it = this.items.get(id);
      if (!it) return;
      if (type === 'data') return it.stdout?.emit('data', Buffer.from(data));
      this.items.delete(id);
      if (type === 'error') it.emit('error', new Error(String(data)));
      it.emit('close');
    });
  }

  window() {
    if (this.win && !this.win.isDestroyed()) return this.ready;
    const win = new BrowserWindow({
      show: false,
      skipTaskbar: true,
      webPreferences: {
        preload: path.join(__dirname, '../preload/audio.js'),
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    this.win = win;
    const lost = (why) => {
      if (this.win !== win) return;
      this.win = null;
      const items = [...this.items.values()];
      this.items.clear();
      for (const it of items) {
        it.emit('error', new Error(why));
        it.emit('close');
      }
      if (!win.isDestroyed()) win.destroy();
    };
    win.webContents.on('render-process-gone', () => lost('ses penceresi kapandı'));
    win.on('closed', () => lost('ses penceresi kapandı'));
    this.ready = win.loadFile(path.join(__dirname, '../renderer/audio/index.html'));
    this.ready.catch((e) => lost(e.message));
    return this.ready;
  }

  // Commands wait for the page; they arrive in the order they were given.
  send(id, cmd, data) {
    this.window().then(
      () => this.win && !this.win.isDestroyed() && this.win.webContents.send('audio:cmd', id, cmd, data),
      () => {}, // reported by lost()
    );
  }

  add(cmd, data) {
    const id = this.nextId++;
    const it = new EventEmitter();
    this.items.set(id, it);
    this.send(id, cmd, data);
    return [id, it];
  }

  // Plays s16le mono PCM written to stdin; 'close' once everything written before end() has been heard.
  player(sampleRate) {
    const [id, it] = this.add('play', Math.round(sampleRate));
    it.stdin = new EventEmitter();
    it.stdin.write = (pcm) => this.send(id, 'chunk', pcm);
    it.stdin.end = () => this.send(id, 'end');
    it.kill = () => this.send(id, 'stop');
    return it;
  }

  // Speaks with a voice of the operating system; used when no TTS package is installed.
  speaker(text, { pitch = 1, rate = 1 } = {}) {
    const [id, it] = this.add('say', { text, pitch, rate });
    it.kill = () => this.send(id, 'stop');
    return it;
  }

  // Records the default microphone as s16le mono PCM on stdout.
  recorder(sampleRate) {
    const [id, it] = this.add('record', sampleRate);
    it.stdout = new EventEmitter();
    it.kill = () => this.send(id, 'stop');
    return it;
  }
}

module.exports = { AudioBridge };
