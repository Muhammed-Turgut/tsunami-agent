const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Memory } = require('../src/main/memory');

const user = { channel: 'user', name: 'Sen' };
const bot = { channel: 'agent', name: 'Bot', client: 'cursor' };

test('deleteSession removes the session and its messages, also after reload', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-test-'));
  const m = new Memory(dir);
  m.record({ channel: 'room', from: user, to: [bot], text: 'eski sohbet' });
  m.record({ channel: 'room', from: bot, to: [user], text: 'cevap' });
  const old = m.session;
  m.newSession();
  m.record({ channel: 'room', from: user, to: [bot], text: 'yeni sohbet' });

  assert.strictEqual(m.deleteSession(old), true);
  assert.strictEqual(m.sessions().length, 1);
  assert.strictEqual(m.search('eski').length, 0);
  assert.strictEqual(m.search('yeni').length, 1);
  assert.ok(!fs.readFileSync(path.join(dir, 'graph.jsonl.bak'), 'utf8').includes('eski sohbet'));

  const reloaded = new Memory(dir);
  assert.strictEqual(reloaded.sessions().length, 1);
  assert.strictEqual(reloaded.search('eski').length, 0);
  assert.strictEqual(reloaded.deleteSession('session:none'), false);
});

test('deleting the current session starts a new one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-test-'));
  const m = new Memory(dir);
  m.record({ channel: 'room', from: user, to: [bot], text: 'merhaba' });
  const cur = m.session;
  assert.strictEqual(m.deleteSession(cur), true);
  assert.notStrictEqual(m.session, cur);
  assert.strictEqual(m.stats().messages, 0);
  m.record({ channel: 'room', from: user, to: [bot], text: 'sonra' });
  assert.strictEqual(new Memory(dir).sessions().length, 1);
});
