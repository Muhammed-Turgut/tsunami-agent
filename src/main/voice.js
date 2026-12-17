// Reads agent messages aloud with Piper or Supertonic, fully on this machine. Pure Node (no Electron).
// One warm TTS process (piper-worker.py / supertonic-worker.py) keeps the model loaded; each message is split into
// sentences that are all sent to it at once, so later sentences are made while earlier ones play.
// Messages play one after another through paplay (or aplay; on Windows the audio bridge), never on top of each other.
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WIN, commandExists, findPython, pythonEnv } = require('./platform');
const { toSpeech, splitSentences } = require('./speech-filter');

const VOICES_DIR = path.join(os.homedir(), '.local/share/piper-voices');
const DEFAULT_MODEL = path.join(VOICES_DIR, 'tr_TR-dfki-medium.onnx');

// PIPER_MODEL if set; else the default voice; else any complete voice (.onnx + .onnx.json) in VOICES_DIR.
// Looked up each time, so a voice downloaded while the app runs is picked up.
const complete = (f) => fs.existsSync(f) && fs.existsSync(`${f}.json`);
function findModel() {
  if (process.env.PIPER_MODEL) return process.env.PIPER_MODEL;
  if (complete(DEFAULT_MODEL)) return DEFAULT_MODEL;
  let files = [];
  try {
    files = fs.readdirSync(VOICES_DIR).filter((f) => f.endsWith('.onnx')).sort();
  } catch {}
  const found = files.map((f) => path.join(VOICES_DIR, f)).find(complete);
  return found || DEFAULT_MODEL;
}
// Python cannot read inside app.asar; the packaged app keeps the workers next to it (asarUnpack in package.json).
const UNPACKED = __dirname.replace('app.asar', 'app.asar.unpacked');
const WORKER = path.join(UNPACKED, 'piper-worker.py');
const ST_WORKER = path.join(UNPACKED, 'supertonic-worker.py');
const ST_RATE = 44100; // Supertonic-3 output rate
const ENGINES = ['piper', 'supertonic'];
const MAX_QUEUE = 20; // older messages are dropped past this, so the voice never lags far behind
const DEFAULT_ORDER = ['claude-code', 'antigravity', 'copilot-cli', 'gemini-cli', 'codex', 'cursor'];

// How each agent app sounds. voice: Piper voice name (tr_TR-<voice>-medium); pitch: >1 higher, done by
// playing faster and making the speech slower by the same factor, so the tempo stays; speed: tempo.
// altPitch is used when that voice is not downloaded, so the agent still sounds different.
// st: Supertonic built-in voice (M1..M5, F1..F5); those voices already differ, so no pitch change there.
const PROFILES = {
  'claude-code': { voice: 'dfki', pitch: 1.0, speed: 1.0, st: 'M1' },
  antigravity: { voice: 'fahrettin', pitch: 1.0, speed: 1.0, altPitch: 1.16, st: 'F1' },
  'copilot-cli': { voice: 'dfki', pitch: 0.86, speed: 1.05, st: 'M2' },
  'gemini-cli': { voice: 'fahrettin', pitch: 1.12, speed: 1.0, altPitch: 1.28, st: 'F2' },
  codex: { voice: 'dfki', pitch: 0.94, speed: 0.95, altPitch: 0.94, st: 'M3' },
  cursor: { voice: 'fahrettin', pitch: 0.9, speed: 1.05, altPitch: 1.08, st: 'F3' },
};
const OTHER = { voice: 'dfki', pitch: 1.06, speed: 1.0, st: 'M4' };
const ST_VOICES = ['M1', 'M2', 'M3', 'M4', 'M5', 'F1', 'F2', 'F3', 'F4', 'F5'];
const PREVIEW_IDLE_MS = 60_000; // workers started only for a preview stop after this, while reading aloud is off

// Piper voices downloaded into VOICES_DIR (tr_TR-<name>-medium.onnx with its .json), by short name.
function piperVoices() {
  try {
    return fs
      .readdirSync(VOICES_DIR)
      .map((f) => /^tr_TR-(.+)-medium\.onnx$/.exec(f)?.[1])
      .filter((v) => v && complete(path.join(VOICES_DIR, `tr_TR-${v}-medium.onnx`)))
      .sort();
  } catch {
    return [];
  }
}

class Voice extends EventEmitter {
  // audio: an AudioBridge, used where the Linux audio tools do not exist (Windows).
  constructor({ model = null, engine = 'piper', audio = null } = {}) {
    super();
    this.audio = audio;
    this.fixedModel = model; // null: findModel() each time
    this.engine = ENGINES.includes(engine) ? engine : 'piper'; // the engine the user picked
    this.stPython = undefined; // the Python that has supertonic, null if none has; undefined: not checked yet
    this.piperPython = WIN ? undefined : 'python3'; // same for piper; on Linux a missing package shows when the worker stops
    this.enabled = false;
    this.queue = []; // [{ name, client, sentences }]
    this.current = null; // { name, client, ids: [...], player }
    this.order = [...DEFAULT_ORDER]; // how the stage lists agent apps; messages are spoken in arrival order
    this.workers = new Map(); // Piper model path or 'supertonic' -> { proc, buf, sampleRate }
    this.nextId = 1;
    this.chunks = new Map(); // request id -> handler(chunk|null)
    this.error = null;
    this.overrides = {}; // client -> { st, piper, pitch, speed } chosen by the user (settings.voices)
    this.idleTimer = null;
    this.held = false; // true while the user dictates
  }

  // The user's voice choices per agent app; the next message (not the one playing) uses them.
  setOverrides(map) {
    this.overrides = map && typeof map === 'object' ? { ...map } : {};
  }

  // What the voice editor needs: the voices to pick from and each app's effective settings.
  options(clients = []) {
    const engine = this.activeEngine();
    const all = [...new Set([...Object.keys(PROFILES), ...clients.filter(Boolean)])];
    const profiles = {};
    for (const c of all) {
      const p = this.profile(c);
      const base = PROFILES[c] || OTHER;
      const o = this.overrides[c] || {};
      profiles[c] = {
        st: o.st || base.st || 'M1',
        piper: o.piper || base.voice,
        pitch: Math.round(p.pitch * 100) / 100,
        speed: Math.round(p.speed * 100) / 100,
        custom: Object.keys(o).length > 0,
      };
    }
    return { engine, stVoices: ST_VOICES, piperVoices: piperVoices(), profiles };
  }

  get model() {
    return this.fixedModel || findModel();
  }

  // Whether the supertonic Python package is installed (checked once, without importing it).
  supertonicInstalled() {
    if (this.stPython === undefined) this.stPython = findPython(['supertonic']);
    return this.stPython !== null;
  }

  piperInstalled() {
    if (this.piperPython === undefined) this.piperPython = findPython(['piper_tts', 'piper']);
    return this.piperPython !== null;
  }

  // What speaks without any TTS package: espeak-ng, else the voices of the operating system.
  fallbackEngine() {
    if (commandExists('espeak-ng')) return 'espeak';
    return this.audio ? 'system' : null;
  }

  // The engine that really speaks: the picked one if it can run, else Piper, else the fallback.
  activeEngine() {
    if (!this.hasPlayer()) return this.fallbackEngine();
    if (this.engine === 'supertonic' && this.supertonicInstalled()) return 'supertonic';
    if (complete(this.model) && this.piperInstalled()) return 'piper';
    return this.fallbackEngine();
  }

  state() {
    const engine = this.activeEngine();
    return {
      enabled: this.enabled,
      speaking: this.current?.name ?? null,
      speakingClient: this.current?.client ?? null,
      previewing: !!this.current?.preview,
      queue: this.queue.length,
      order: [...this.order],
      waitingFor: null,
      error: this.error,
      engine,
      engineChoice: this.engine,
    };
  }

  changed() {
    this.emit('state', this.state());
  }

  setEnabled(on) {
    this.enabled = !!on;
    this.error = null;
    if (this.enabled) this.ensureWorker(this.profile(null));
    else {
      this.stop();
      this.killWorkers();
    }
    this.changed();
    return this.state();
  }

  // 'piper' | 'supertonic'. Running workers are stopped, so the next message uses the new engine.
  setEngine(engine) {
    if (!ENGINES.includes(engine) || engine === this.engine) return this.state();
    this.engine = engine;
    this.stPython = undefined; // checked again: the package may have been installed meanwhile
    if (WIN) this.piperPython = undefined;
    this.error = null;
    this.skip();
    this.killWorkers();
    if (this.enabled) this.ensureWorker(this.profile(null));
    this.changed();
    return this.state();
  }

  setOrder(clients) {
    if (!Array.isArray(clients)) return;
    const own = clients.filter((c) => typeof c === 'string' && c);
    this.order = [...new Set([...own, ...DEFAULT_ORDER])];
    this.changed();
  }

  // A room message. Only finished chat messages from agents are spoken, one at a time, in the order
  // they reached the room, so the voice follows the conversation (two messages from one agent stay apart
  // if another agent spoke in between). The speaker's name is not read out: each agent has its own voice.
  enqueue(msg) {
    if (!this.enabled || msg.kind !== 'chat' || msg.from === 'user') return;
    const name = msg.fromName || 'ajan';
    const text = toSpeech(msg.text);
    if (!text.trim()) return;
    const sentences = splitSentences(text).filter((s) => s.trim());
    if (!sentences.length) return;
    this.queue.push({ name, client: msg.fromClient || null, sentences });
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
    this.changed();
    this.pump();
  }

  // While the user dictates, nothing is played (the microphone would hear it). The message that was
  // playing goes back to the front of the queue and starts again when the hold ends.
  hold(on) {
    this.held = !!on;
    if (this.held && this.current) {
      const cur = this.current;
      if (!cur.preview && cur.item) this.queue.unshift(cur.item);
      this.skip();
    }
    if (!this.held) this.pump();
  }

  // Stops the current message and empties the queue.
  stop() {
    this.queue = [];
    this.skip();
  }

  // Stops only the current message; the next one in the queue starts.
  skip() {
    const cur = this.current;
    if (!cur) return this.state();
    this.current = null;
    // Piper cannot drop a request it has started, so a worker still busy with this message is
    // restarted; otherwise the next message would wait behind the skipped sentences.
    const busy = cur.ids.some((id) => this.chunks.has(id));
    for (const id of cur.ids) this.chunks.delete(id);
    if (busy) this.killWorkers();
    cur.player.removeAllListeners('close');
    cur.player.kill('SIGKILL');
    this.changed();
    setImmediate(() => this.pump());
    return this.state();
  }

  // ---- TTS workers (Piper: one per voice model; Supertonic: one for every voice) ----

  // The engine, model and playback settings for an agent app: its built-in profile, then the user's
  // override (settings.voices), then `extra` (an unsaved choice being previewed).
  profile(client, extra = null) {
    const p = PROFILES[client] || OTHER;
    const o = { ...(this.overrides[client] || {}), ...(extra || {}) };
    const num = (x, min, max) => (Number.isFinite(Number(x)) && x !== null && x !== '' ? Math.min(max, Math.max(min, Number(x))) : null);
    const pitch = num(o.pitch, 0.6, 1.6);
    const speed = num(o.speed, 0.6, 1.6) ?? p.speed;
    if (this.activeEngine() === 'supertonic') {
      const voice = ST_VOICES.includes(o.st) ? o.st : p.st || 'M1';
      return { engine: 'supertonic', key: 'supertonic', model: 'Supertonic', voice, pitch: pitch ?? 1, speed };
    }
    const name = typeof o.piper === 'string' && /^[\w.-]+$/.test(o.piper) ? o.piper : p.voice;
    const own = path.join(VOICES_DIR, `tr_TR-${name}-medium.onnx`);
    const has = !this.fixedModel && !process.env.PIPER_MODEL && complete(own);
    const model = has ? own : this.model;
    const basePitch = has && name === p.voice ? p.pitch : (p.altPitch ?? p.pitch);
    return { engine: 'piper', key: model, model, pitch: pitch ?? basePitch, speed };
  }

  // Plays a short sample for an agent app at once, with `extra` on top of its saved voice.
  // Works while reading aloud is off; whatever is playing stops (a real message goes back to the queue front).
  preview(client, name, extra = null, text = null) {
    if (this.current) {
      const cur = this.current;
      if (!cur.preview && cur.item && this.enabled) this.queue.unshift(cur.item);
      this.skip();
    }
    const label = name || client || 'ajan';
    const sample = String(text || `Merhaba, ben ${label}. Odadaki sesim böyle duyulacak.`).slice(0, 300);
    const sentences = splitSentences(sample).filter((s) => s.trim());
    this.error = null;
    this.speak({ name: label, client, sentences, preview: true }, this.profile(client, extra), sentences);
    clearTimeout(this.idleTimer);
    if (!this.enabled) {
      this.idleTimer = setTimeout(() => !this.enabled && !this.current && this.killWorkers(), PREVIEW_IDLE_MS);
      this.idleTimer.unref?.();
    }
    return this.state();
  }

  // Starts the warm TTS process for this profile; null if it cannot run (the fallback is used then).
  ensureWorker(prof) {
    const have = this.workers.get(prof.key);
    if (have) return have;
    let args;
    let sampleRate;
    if (prof.engine === 'supertonic') {
      if (!this.supertonicInstalled()) return null;
      args = [ST_WORKER];
      sampleRate = ST_RATE;
    } else {
      const model = prof.model;
      if (!complete(model) || !this.piperInstalled()) return null;
      sampleRate = 22050;
      try {
        sampleRate = JSON.parse(fs.readFileSync(`${model}.json`, 'utf8')).audio?.sample_rate || 22050;
      } catch {}
      args = [WORKER, model];
    }
    const label = prof.engine === 'supertonic' ? 'Supertonic' : 'Piper';
    const key = prof.key;
    const python = prof.engine === 'supertonic' ? this.stPython : this.piperPython;
    const proc = spawn(python, args, { stdio: ['pipe', 'pipe', 'pipe'], env: pythonEnv(), windowsHide: true });
    const w = { proc, buf: Buffer.alloc(0), sampleRate, engine: prof.engine };
    this.workers.set(key, w);
    proc.stdout.on('data', (d) => this.onWorkerData(w, d));
    let stderr = '';
    proc.stderr.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
    proc.stdin.on('error', () => {});
    proc.on('error', (e) => this.fail(`${label} başlatılamadı: ${e.message}`));
    proc.on('exit', (code) => {
      if (this.workers.get(key) !== w) return;
      this.workers.delete(key);
      if (this.enabled && code) {
        const line = stderr.trim().split('\n').pop() || `çıkış kodu ${code}`;
        this.fail(`${label} durdu: ${line}`);
      }
    });
    return w;
  }

  killWorkers() {
    const all = [...this.workers.values()];
    this.workers.clear();
    this.chunks.clear();
    for (const w of all) w.proc.kill();
  }

  fail(message) {
    this.error = message;
    this.queue = [];
    if (this.current) this.skip();
    this.changed();
  }

  onWorkerData(w, d) {
    w.buf = w.buf.length ? Buffer.concat([w.buf, d]) : d;
    while (w.buf.length >= 8) {
      const id = w.buf.readUInt32LE(0);
      const len = w.buf.readUInt32LE(4);
      if (w.buf.length < 8 + len) break;
      const data = w.buf.subarray(8, 8 + len);
      w.buf = w.buf.subarray(8 + len);
      const handler = this.chunks.get(id);
      if (handler) handler(len ? data : null);
    }
  }

  // opts: Piper { length_scale }, Supertonic { voice, speed }.
  synth(w, text, opts, onChunk) {
    const id = this.nextId;
    this.nextId = (this.nextId % 0xffffffff) + 1; // ids fit the worker's uint32 header
    this.chunks.set(id, (chunk) => {
      if (chunk === null) this.chunks.delete(id);
      onChunk(chunk);
    });
    w.proc.stdin.write(JSON.stringify({ id, text, ...opts }) + '\n');
    return id;
  }

  // ---- playback ----

  hasPlayer() {
    return !!this.audio || commandExists('paplay') || commandExists('aplay');
  }

  player(sampleRate) {
    if (this.audio) return this.audio.player(sampleRate);
    const rate = String(Math.round(sampleRate));
    if (commandExists('paplay')) return spawn('paplay', ['--raw', `--rate=${rate}`, '--channels=1', '--format=s16le'], { stdio: ['pipe', 'ignore', 'ignore'] });
    return spawn('aplay', ['-q', '-t', 'raw', '-f', 'S16_LE', '-c', '1', '-r', rate], { stdio: ['pipe', 'ignore', 'ignore'] });
  }

  pump() {
    if (this.current || !this.enabled || this.held) return;
    const item = this.queue.shift();
    if (!item) return this.changed();
    this.speak(item, this.profile(item.client), item.sentences);
  }

  // Plays one message (or preview) with the given profile; the queue moves on when it ends.
  speak(item, prof, parts) {
    const { name, client } = item;
    const w = this.hasPlayer() ? this.ensureWorker(prof) : null;
    if (!w) {
      if (this.fallbackEngine()) return this.speakFallback(item, parts, prof);
      return this.fail(`Ses modeli bulunamadı: ${prof.model}`);
    }
    // Played pitch× faster (higher), so speech is made pitch× slower to keep the tempo.
    const player = this.player(w.sampleRate * prof.pitch);
    // Supertonic's speed is a tempo factor (1.05 is its own default); Piper's length_scale is its inverse.
    const opts = w.engine === 'supertonic' ? { voice: prof.voice, speed: (1.05 * prof.speed) / prof.pitch } : { length_scale: prof.pitch / prof.speed };
    player.stdin.on('error', () => {});
    player.on('error', (e) => this.fail(`Ses çalınamadı: ${e.message}`));
    const cur = { name, client, ids: [], player, item, preview: !!item.preview };
    this.current = cur;

    // Sentences come back in order; audio for later ones is held until earlier ones are done.
    const pending = parts.map(() => ({ chunks: [], done: false }));
    let next = 0;
    const flush = () => {
      while (next < pending.length) {
        const p = pending[next];
        for (const c of p.chunks) player.stdin.write(c);
        p.chunks = [];
        if (!p.done) return;
        next++;
      }
      player.stdin.end();
    };
    parts.forEach((text, i) => {
      cur.ids.push(
        this.synth(w, text, opts, (chunk) => {
          if (this.current !== cur) return;
          if (chunk) pending[i].chunks.push(chunk);
          else pending[i].done = true;
          flush();
        }),
      );
    });
    player.on('close', () => {
      if (this.current !== cur) return;
      this.current = null;
      this.changed();
      this.pump();
    });
    this.changed();
  }

  // Fallback without a TTS package or model: espeak-ng or the system voice speaks the whole message itself.
  speakFallback(item, parts, { pitch = 1, speed = 1 }) {
    const { name, client } = item;
    const text = parts.join(' ');
    const espeak = this.fallbackEngine() === 'espeak';
    let player;
    if (espeak) {
      const p = String(Math.round(Math.min(99, Math.max(0, 50 * pitch))));
      player = spawn('espeak-ng', ['-v', 'tr', '-s', '165', '-p', p, '--stdin'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      player.stdin.on('error', () => {});
    } else player = this.audio.speaker(text, { pitch, rate: speed });
    player.on('error', (e) => this.fail(`${espeak ? 'espeak-ng' : 'Sistem sesi'} çalışmadı: ${e.message}`));
    const cur = { name, client, ids: [], player, item, preview: !!item.preview };
    this.current = cur;
    if (espeak) player.stdin.end(text);
    player.on('close', () => {
      if (this.current !== cur) return;
      this.current = null;
      this.changed();
      this.pump();
    });
    this.changed();
  }

  dispose() {
    this.enabled = false;
    clearTimeout(this.idleTimer);
    this.stop();
    this.killWorkers();
  }
}

module.exports = { Voice, DEFAULT_MODEL, PROFILES, ENGINES, ST_VOICES, findModel, piperVoices };
