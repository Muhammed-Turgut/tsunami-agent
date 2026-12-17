const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { count, parseWindows } = require('../src/main/discover');
const { findCommand } = require('../src/main/platform');
const { isSecret } = require('../src/main/workspace');

test('Windows process list: agents are found, helpers and the Claude desktop app are not', () => {
  const list = [
    { Name: 'claude.exe', ExecutablePath: 'C:\\Users\\a\\.local\\bin\\claude.exe', CommandLine: '"C:\\Users\\a\\.local\\bin\\claude.exe" --resume' },
    { Name: 'claude.exe', ExecutablePath: 'C:\\Users\\a\\AppData\\Local\\AnthropicClaude\\app-1\\claude.exe', CommandLine: 'claude.exe' },
    { Name: 'Cursor.exe', ExecutablePath: 'C:\\x\\Cursor.exe', CommandLine: '"C:\\x y\\Cursor.exe"' },
    { Name: 'Cursor.exe', ExecutablePath: 'C:\\x\\Cursor.exe', CommandLine: '"C:\\x y\\Cursor.exe" --type=renderer' },
    { Name: 'node.exe', ExecutablePath: 'C:\\n\\node.exe', CommandLine: '"C:\\n\\node.exe" "C:\\Users\\a b\\npm\\node_modules\\@google\\gemini-cli\\dist\\index.js"' },
    { Name: 'node.exe', ExecutablePath: null, CommandLine: null },
  ];
  const found = Object.fromEntries(count(parseWindows(JSON.stringify(list))).map((r) => [r.client, r.processes]));
  assert.deepEqual(found, { 'claude-code': 1, cursor: 1, 'gemini-cli': 1 });
});

test('Windows process list: one process is an object, none is empty', () => {
  assert.equal(count(parseWindows(JSON.stringify({ Name: 'codex.exe', CommandLine: 'codex' })))[0].client, 'codex');
  assert.deepEqual(parseWindows(''), []);
});

test('commands are found with the PATHEXT endings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmd-'));
  fs.writeFileSync(path.join(dir, 'claude.cmd'), '', { mode: 0o755 });
  const env = { Path: dir, PATHEXT: '.EXE;.CMD' };
  assert.equal(findCommand('claude', { win: true, env }), path.join(dir, 'claude.cmd'));
  assert.equal(findCommand('codex', { win: true, env }), null);
});

test('secret files are refused with Windows paths too', () => {
  for (const p of ['C:\\Users\\a\\.ssh\\config', 'C:\\p\\.env', 'C:\\p\\.git\\config', 'C:\\p\\credentials.json']) assert.ok(isSecret(p, '\\'), p);
  assert.ok(!isSecret('C:\\p\\main.js', '\\'));
  assert.ok(isSecret('/home/a/.ssh/config'));
});
