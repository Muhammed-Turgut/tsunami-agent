// Hands the microphone to audio.js as s16le, about 64 ms at a time (at 16 kHz).
const BLOCK = 1024;

class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(BLOCK);
    this.n = 0;
    this.port.onmessage = () => {
      this.port.postMessage(this.buf.slice(0, this.n)); // the rest, then the end mark
      this.port.postMessage(null);
      this.n = 0;
    };
  }

  process([input]) {
    for (const v of input[0] || []) {
      this.buf[this.n++] = Math.max(-1, Math.min(1, v)) * 32767;
      if (this.n === BLOCK) {
        this.port.postMessage(this.buf.slice());
        this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor('recorder', Recorder);
