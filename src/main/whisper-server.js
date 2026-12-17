// The whisper.cpp server that ships with the app: speech to text without Python. Pure Node (no Electron).
// It keeps the model in memory and answers over HTTP on 127.0.0.1, on a free port and a secret path,
// so web pages open in a browser cannot reach it.
const { spawn } = require('child_process');
const { randomBytes } = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { WIN } = require('./platform');

const MODEL = 'ggml-small-q5_1.bin';
const START_MS = 60_000;

// Where the program and the model are: resources/whisper in the packaged app, vendor/whisper in the source tree
// (scripts/fetch-whisper.js fills it). null when they are missing.
function findBundled(roots = [process.resourcesPath && path.join(process.resourcesPath, 'whisper'), path.join(__dirname, '../../vendor/whisper')]) {
  const exe = WIN ? 'whisper-server.exe' : 'whisper-server';
  for (const root of roots.filter(Boolean)) {
    for (const [dir, model] of [[root, MODEL], [path.join(root, WIN ? 'win' : 'linux'), path.join('..', 'model', MODEL)]]) {
      if (fs.existsSync(path.join(dir, exe)) && fs.existsSync(path.join(dir, model))) return { dir, exe: path.join(dir, exe), model };
    }
  }
  return null;
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// 16-bit mono PCM with a WAV header in front.
function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

class WhisperServer {
  // onExit(message): the program stopped by itself.
  constructor(bundled, { language = 'tr', onExit = () => {} } = {}) {
    this.proc = null;
    this.dead = null; // why it stopped
    this.ready = this.start(bundled, language, onExit);
    this.ready.catch(() => {}); // reported by transcribe() and onExit
  }

  async start({ dir, exe, model }, language, onExit) {
    const port = await freePort();
    if (this.dead) throw new Error(this.dead);
    const token = `/${randomBytes(16).toString('hex')}`;
    this.base = `http://127.0.0.1:${port}${token}`;
    const threads = String(Math.min(8, Math.max(2, Math.floor(os.cpus().length / 2))));
    const args = ['-m', model, '-l', language, '-t', threads, '-bs', '5', '-nt', '-sns', '--host', '127.0.0.1', '--port', String(port), '--request-path', token];
    // Run in its own folder with a relative model path: an install path with Turkish letters (the Windows
    // user name) would not survive the program's argument handling.
    const proc = spawn(exe, args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    this.proc = proc;
    let stderr = '';
    proc.stderr.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
    const end = (why) => {
      if (this.dead) return;
      this.dead = why;
      onExit(why);
    };
    proc.on('error', (e) => end(`Whisper başlatılamadı: ${e.message}`));
    proc.on('exit', (code, signal) => end(`Whisper durdu: ${stderr.trim().split('\n').pop() || `çıkış kodu ${code ?? signal}`}`));
    // It starts listening once the model is loaded.
    for (const until = Date.now() + START_MS; Date.now() < until; ) {
      if (this.dead) throw new Error(this.dead);
      try {
        await fetch(`${this.base}/`, { signal: AbortSignal.timeout(2000) });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    this.kill();
    throw new Error('Whisper zamanında başlamadı');
  }

  async transcribe(pcm, rate) {
    await this.ready;
    const form = new FormData();
    form.append('file', new Blob([wav(pcm, rate)]), 'audio.wav');
    form.append('temperature', '0');
    form.append('response_format', 'json');
    let body;
    try {
      const res = await fetch(`${this.base}/inference`, { method: 'POST', body: form });
      body = await res.json();
    } catch (e) {
      throw new Error(this.dead || `Whisper yanıt vermedi: ${e.message}`);
    }
    if (body.error) throw new Error(String(body.error));
    return String(body.text || '').replace(/\s+/g, ' ').trim();
  }

  kill() {
    this.dead = this.dead || 'Whisper kapatıldı';
    this.proc?.kill();
  }
}

module.exports = { WhisperServer, findBundled, wav };
