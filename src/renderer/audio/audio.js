// Hidden page behind src/main/audio-bridge.js: plays PCM, speaks with system voices, records the microphone.
const bridge = window.audioBridge;
const active = new Map(); // id -> { chunk, end, stop }

function finish(id, error) {
  if (!active.delete(id)) return;
  if (error) bridge.emit(id, 'error', error);
  else bridge.emit(id, 'close');
}

function play(id, rate) {
  const ctx = new AudioContext();
  let at = 0; // when the next chunk starts
  let left = 0; // chunks not heard to the end yet
  let ended = false;
  const done = () => {
    if (!ended || left || !active.has(id)) return;
    ctx.close();
    finish(id);
  };
  active.set(id, {
    chunk(bytes) {
      const pcm = new Int16Array(bytes.slice().buffer);
      if (!pcm.length) return;
      const buf = ctx.createBuffer(1, pcm.length, rate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      at = Math.max(at, ctx.currentTime + 0.03);
      src.start(at);
      at += buf.duration;
      left++;
      src.onended = () => {
        left--;
        done();
      };
    },
    end() {
      ended = true;
      done();
    },
    stop() {
      ctx.close();
      finish(id);
    },
  });
}

// The voice list is filled in later than the page loads.
function voices() {
  const now = speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const go = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', go, { once: true });
    setTimeout(go, 2000);
  });
}

async function say(id, { text, pitch, rate }) {
  active.set(id, {
    stop() {
      finish(id); // before cancel(), whose error event must not be reported
      speechSynthesis.cancel();
    },
  });
  const list = await voices();
  if (!active.has(id)) return;
  if (!list.length) return finish(id, 'sistemde konuşma sesi bulunamadı');
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'tr-TR';
  u.voice = list.find((v) => /^tr\b/i.test(v.lang)) || null;
  u.pitch = pitch;
  u.rate = rate;
  u.onend = () => finish(id);
  u.onerror = (e) => finish(id, `sistem sesi: ${e.error}`);
  active.get(id).utterance = u; // kept, or it can be collected before onend fires
  speechSynthesis.speak(u);
}

const MIC_ERRORS = {
  NotAllowedError: 'mikrofon izni yok (Windows Ayarlar > Gizlilik > Mikrofon)',
  NotFoundError: 'mikrofon bulunamadı',
  NotReadableError: 'mikrofon başka bir uygulama tarafından kullanılıyor',
};

async function record(id, rate) {
  let stream = null;
  let ctx = null;
  let stopped = false;
  const release = () => {
    stream?.getTracks().forEach((t) => t.stop());
    if (ctx && ctx.state !== 'closed') ctx.close();
  };
  active.set(id, {
    stop() {
      stopped = true; // the microphone is still opening: record() sees this and lets it go
    },
  });
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    ctx = new AudioContext({ sampleRate: rate }); // the browser resamples to this
    await ctx.audioWorklet.addModule('recorder-worklet.js');
    if (stopped) {
      release();
      return finish(id);
    }
    const node = new AudioWorkletNode(ctx, 'recorder', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
    node.port.onmessage = ({ data }) => {
      if (data) return bridge.emit(id, 'data', new Uint8Array(data.buffer));
      release();
      finish(id);
    };
    ctx.createMediaStreamSource(stream).connect(node);
    stream.getTracks()[0].onended = () => {
      release();
      finish(id, 'mikrofon bağlantısı kesildi');
    };
    active.get(id).stop = () => node.port.postMessage('stop');
  } catch (e) {
    release();
    finish(id, MIC_ERRORS[e.name] || e.message);
  }
}

bridge.onCommand((id, cmd, data) => {
  if (cmd === 'play') play(id, data);
  else if (cmd === 'say') say(id, data);
  else if (cmd === 'record') record(id, data);
  else active.get(id)?.[cmd]?.(data);
});
