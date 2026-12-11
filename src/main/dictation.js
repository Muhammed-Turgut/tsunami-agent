// Speech to text for the composer, fully on this machine. Pure Node (no Electron).
// The microphone is recorded with parecord (or arecord) as raw 16 kHz mono PCM; a warm faster-whisper
// process (whisper-worker.py) turns it into text. The model starts loading when recording starts,
// so it is usually ready by the time the user stops talking.
const { EventEmitter } = require('events');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const WORKER = path.join(__dirname, 'whisper-worker.py');
const RATE = 16000;
const MAX_SECONDS = 300; // a forgotten recording stops by itself
const IDLE_MS = 5 * 60_000; // the model is unloaded after this long without dictation
const FRAME_BYTES = (RATE / 50) * 2; // 20 ms of s16le mono
const PAUSE_FRAMES = 35; // 0.7 s of quiet after speech ends a stretch, which is then written out
const MAX_SEG_FRAMES = 15 * 50; // a stretch with no pause is cut after 15 s
const PREROLL_FRAMES = 15; // 0.3 s kept before speech starts, so the first syllable is not cut
const MIN_SPEECH_RMS = 300; // a frame quieter than this is never speech
const SILENT_PEAK = 300; // a muted microphone records zeros; under this the whole recording counts as silence

function commandExists(cmd) {
  return (process.env.PATH || '').split(path.delimiter).some((dir) => {
    try {
      fs.accessSync(path.join(dir, cmd), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

class Dictation extends EventEmitter {
  constructor({ python = 'python3', model = process.env.QUORUM_WHISPER_MODEL || 'small', language = 'tr' } = {}) {
    super();
    this.python = python;
    this.model = model;
    this.language = language;
    this.installed = null; // null: not checked yet
    this.rec = null; // { proc, chunks, timer }
    this.worker = null; // { proc, buf, ready }
    this.pending = new Map(); // id -> { resolve, file }
    this.nextId = 1;
    this.transcribing = 0;
    this.error = null;
    this.idleTimer = null;
  }

  state() {
    return { recording: !!this.rec, transcribing: this.transcribing > 0, loading: !!this.worker && !this.worker.ready, error: this.error };
  }

  changed() {
    this.emit('state', this.state());
  }

  // Whether faster-whisper is installed (checked once, without importing it).
  whisperInstalled() {
    if (this.installed === null) {
      const r = spawnSync(this.python, ['-c', "import importlib.util,sys;sys.exit(0 if importlib.util.find_spec('faster_whisper') else 1)"], { timeout: 5000 });
      this.installed = r.status === 0;
    }
    return this.installed;
  }

  // The PulseAudio/PipeWire source to record from: the default one, unless it is muted; then the
  // first unmuted microphone (a laptop's muted built-in mic must not win over a plugged-in headset).
  pickSource() {
    if (!commandExists('pactl')) return null;
    const env = { ...process.env, LC_ALL: 'C' };
    const run = (args) => {
      const r = spawnSync('pactl', args, { env, timeout: 2000, encoding: 'utf8' });
      return r.status === 0 ? String(r.stdout || '').trim() : '';
    };
    const muted = (name) => /yes/i.test(run(['get-source-mute', name]));
    const def = run(['get-default-source']);
    if (def && !muted(def)) return def;
    const mics = run(['list', 'sources', 'short'])
      .split('\n')
      .map((l) => l.split('\t')[1])
      .filter((n) => n && !n.endsWith('.monitor'));
    return mics.find((n) => !muted(n)) || def || null;
  }

  recorder() {
    if (commandExists('parecord')) {
      const source = this.pickSource();
      const args = ['--raw', `--rate=${RATE}`, '--channels=1', '--format=s16le'];
      if (source) args.unshift(`--device=${source}`);
      return spawn('parecord', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    }
    if (commandExists('arecord')) return spawn('arecord', ['-q', '-t', 'raw', '-f', 'S16_LE', '-c', '1', '-r', String(RATE)], { stdio: ['ignore', 'pipe', 'ignore'] });
    return null;
  }

  // Starts recording. Returns the state; state().error says why it could not start.
  // While recording, each stretch of speech is transcribed as soon as the user pauses, and its text
  // is emitted as 'text' ({ text }), so the composer fills in while the user is still talking.
  start() {
    if (this.rec) return this.state();
    this.error = null;
    this.installed = this.installed || null; // checked again if it was missing: it may have been installed meanwhile
    if (!this.whisperInstalled()) {
      this.error = 'faster-whisper kurulu değil (pip install faster-whisper)';
      this.changed();
      return this.state();
    }
    const proc = this.recorder();
    if (!proc) {
      this.error = 'Mikrofon kaydı için parecord veya arecord gerekli';
      this.changed();
      return this.state();
    }
    const rec = {
      proc,
      timer: null,
      rest: Buffer.alloc(0), // bytes short of a whole frame
      seg: [], // frames of the stretch being collected
      voiced: false, // the stretch holds speech
      quiet: 0, // frames of silence since the last speech
      floor: 0, // background noise level (RMS), learned while the user is quiet
      peak: 0, // loudest sample of the whole recording
      chain: Promise.resolve(), // stretches are transcribed and emitted in order
      sent: 0, // stretches given text so far
    };
    this.rec = rec;
    proc.stdout.on('data', (d) => this.feed(rec, d));
    proc.on('error', (e) => {
      if (this.rec !== rec) return;
      this.rec = null;
      this.error = `Mikrofon açılamadı: ${e.message}`;
      this.changed();
    });
    rec.timer = setTimeout(() => this.emit('timeout'), MAX_SECONDS * 1000);
    this.ensureWorker();
    clearTimeout(this.idleTimer);
    this.changed();
    return this.state();
  }

  // Splits the microphone stream into 20 ms frames and cuts a stretch at the first pause after speech.
  feed(rec, data) {
    let buf = rec.rest.length ? Buffer.concat([rec.rest, data]) : data;
    while (buf.length >= FRAME_BYTES) {
      const frame = buf.subarray(0, FRAME_BYTES);
      buf = buf.subarray(FRAME_BYTES);
      let sum = 0;
      for (let i = 0; i < FRAME_BYTES; i += 2) {
        const v = frame.readInt16LE(i);
        sum += v * v;
        if (Math.abs(v) > rec.peak) rec.peak = Math.abs(v);
      }
      const rms = Math.sqrt(sum / (FRAME_BYTES / 2));
      const speech = rms > Math.max(MIN_SPEECH_RMS, rec.floor * 3);
      if (!speech) rec.floor = rec.floor ? rec.floor * 0.95 + rms * 0.05 : rms;
      rec.seg.push(Buffer.from(frame));
      if (speech) {
        rec.voiced = true;
        rec.quiet = 0;
      } else if (rec.voiced) {
        rec.quiet++;
      } else if (rec.seg.length > PREROLL_FRAMES) {
        rec.seg.shift(); // before speech, only a short lead-in is kept
      }
      if (rec.voiced && (rec.quiet >= PAUSE_FRAMES || rec.seg.length >= MAX_SEG_FRAMES)) this.flush(rec);
    }
    rec.rest = Buffer.from(buf);
  }

  // Sends the collected stretch to Whisper; its text is emitted once the stretches before it are out.
  flush(rec) {
    const voiced = rec.voiced;
    const pcm = Buffer.concat(rec.seg);
    rec.seg = [];
    rec.voiced = false;
    rec.quiet = 0;
    if (!voiced || pcm.length < RATE * 2 * 0.3) return rec.chain;
    const file = path.join(os.tmpdir(), `quorum-dictation-${process.pid}-${Date.now()}-${this.nextId}.raw`);
    fs.writeFileSync(file, pcm);
    this.transcribing++;
    this.changed();
    const job = this.transcribe(file);
    rec.chain = rec.chain.then(async () => {
      const res = await job;
      this.transcribing--;
      fs.rm(file, { force: true }, () => {});
      this.changed();
      if (res.error) {
        rec.lastError = res.error;
        return;
      }
      const text = String(res.text || '').trim();
      if (!text || rec.cancelled) return;
      rec.sent++;
      this.emit('text', { text });
    });
    return rec.chain;
  }

  // Stops recording; the last stretch is transcribed and emitted like the others.
  // Resolves to { text: '', count } (count: stretches written) or { error }.
  async stop() {
    const rec = this.rec;
    if (!rec) return { text: '', count: 0 };
    this.rec = null;
    clearTimeout(rec.timer);
    await new Promise((resolve) => {
      rec.proc.once('close', resolve);
      rec.proc.kill('SIGINT');
      setTimeout(resolve, 1000);
    });
    if (rec.rest.length) this.feed(rec, Buffer.alloc(FRAME_BYTES - rec.rest.length));
    this.changed();
    try {
      await this.flush(rec);
    } finally {
      this.armIdle();
      this.changed();
    }
    if (rec.sent) return { text: '', count: rec.sent };
    if (rec.peak < SILENT_PEAK) {
      return { error: 'Mikrofondan ses gelmedi: giriş sessize alınmış veya seviyesi çok düşük (ses ayarlarından mikrofonu kontrol et)' };
    }
    if (rec.lastError) return { error: rec.lastError };
    return { text: '', count: 0 };
  }

  // Drops the recording without transcribing it.
  cancel() {
    const rec = this.rec;
    if (!rec) return this.state();
    this.rec = null;
    rec.cancelled = true;
    clearTimeout(rec.timer);
    rec.proc.kill('SIGKILL');
    this.armIdle();
    this.changed();
    return this.state();
  }

  transcribe(file) {
    const w = this.ensureWorker();
    if (!w) return Promise.resolve({ error: this.error || 'Whisper başlatılamadı' });
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, { resolve });
      w.proc.stdin.write(JSON.stringify({ id, path: file }) + '\n');
    });
  }

  ensureWorker() {
    if (this.worker) return this.worker;
    const proc = spawn(this.python, [WORKER, this.model, this.language], { stdio: ['pipe', 'pipe', 'pipe'] });
    const w = { proc, buf: '', ready: false };
    this.worker = w;
    let stderr = '';
    proc.stderr.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
    proc.stdin.on('error', () => {});
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      w.buf += d;
      let nl;
      while ((nl = w.buf.indexOf('\n')) >= 0) {
        const line = w.buf.slice(0, nl);
        w.buf = w.buf.slice(nl + 1);
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.ready) {
          w.ready = true;
          this.changed();
          continue;
        }
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        p.resolve(msg.error ? { error: msg.error } : { text: String(msg.text || '') });
      }
    });
    const end = (why) => {
      if (this.worker !== w) return;
      this.worker = null;
      for (const p of this.pending.values()) p.resolve({ error: why });
      this.pending.clear();
      this.changed();
    };
    proc.on('error', (e) => end(`Whisper başlatılamadı: ${e.message}`));
    proc.on('exit', (code) => end(`Whisper durdu: ${stderr.trim().split('\n').pop() || `çıkış kodu ${code}`}`));
    return w;
  }

  armIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => !this.rec && !this.transcribing && this.killWorker(), IDLE_MS);
    this.idleTimer.unref?.();
  }

  killWorker() {
    const w = this.worker;
    this.worker = null;
    if (w) w.proc.kill();
  }

  dispose() {
    clearTimeout(this.idleTimer);
    this.cancel();
    this.killWorker();
  }
}

module.exports = { Dictation };
