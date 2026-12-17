const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Dictation } = require('../src/main/dictation');
const { findBundled, wav } = require('../src/main/whisper-server');

test('the WAV header describes 16-bit mono PCM', () => {
  const w = wav(Buffer.alloc(320), 16000);
  assert.equal(w.length, 364);
  assert.equal(w.toString('latin1', 0, 4) + w.toString('latin1', 8, 16), 'RIFFWAVEfmt ');
  assert.equal(w.readUInt32LE(4), 356);
  assert.equal(w.readUInt32LE(24), 16000);
  assert.equal(w.readUInt32LE(40), 320);
});

// Runs only where scripts/fetch-whisper.js has been run.
test('the shipped server starts ahead, transcribes without Python and stops', { skip: !findBundled() && 'vendor/whisper yok' }, async () => {
  const mic = new EventEmitter();
  mic.stdout = new EventEmitter();
  mic.kill = () => setImmediate(() => mic.emit('close'));
  const d = new Dictation({ audio: { recorder: () => mic } });
  d.whisperInstalled = () => assert.fail('Python aranmamalı');
  d.setKeepWarm(true);
  await d.worker.server.ready;
  assert.equal(d.state().loading, false);
  assert.equal(d.start().recording, true);
  const tone = Buffer.alloc(32000);
  for (let i = 0; i < 16000; i++) tone.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), i * 2);
  mic.stdout.emit('data', tone);
  const res = await d.stop();
  assert.equal(res.error, undefined);
  const proc = d.worker.server.proc;
  const gone = new Promise((r) => proc.once('exit', r));
  d.dispose();
  await gone;
  assert.equal(d.worker, null);
});
