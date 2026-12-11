const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Activity, unquote } = require('../src/main/activity');

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'act-'));
  const claudeDir = path.join(root, 'claude');
  const agDir = path.join(root, 'ag');
  fs.mkdirSync(path.join(claudeDir, 'proj'), { recursive: true });
  fs.mkdirSync(path.join(agDir, 'conv1', '.system_generated', 'logs'), { recursive: true });
  return { claudeDir, agDir, cc: path.join(claudeDir, 'proj', 's1.jsonl'), ag: path.join(agDir, 'conv1', '.system_generated', 'logs', 'transcript.jsonl') };
}

const ccLine = (name, input, ts = new Date().toISOString()) =>
  JSON.stringify({ type: 'assistant', cwd: '/work/app', timestamp: ts, message: { content: [{ type: 'tool_use', name, input }] } }) + '\n';

test('Claude Code: file tools are listed per session, edit wins over a later read', () => {
  const d = setup();
  fs.writeFileSync(d.cc, ccLine('Read', { file_path: '/work/app/a.js' }) + ccLine('Edit', { file_path: '/work/app/b.js' }) + ccLine('Bash', { command: 'ls' }));
  const a = new Activity({ claudeDir: d.claudeDir, antigravityDir: d.agDir });
  let s = a.summary();
  assert.strictEqual(s.length, 1);
  assert.strictEqual(s[0].client, 'claude-code');
  assert.strictEqual(s[0].project, '/work/app');
  assert.deepStrictEqual(s[0].files.map((f) => [path.basename(f.path), f.action]).sort(), [['a.js', 'read'], ['b.js', 'edit']]);
  fs.appendFileSync(d.cc, ccLine('Read', { file_path: '/work/app/b.js' }));
  s = a.summary();
  assert.strictEqual(s[0].files.find((f) => f.path.endsWith('b.js')).action, 'edit');
});

test('Antigravity: JSON-encoded args are read, internal files are skipped', () => {
  const d = setup();
  const line = (name, p) => JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: new Date().toISOString(), tool_calls: [{ name, args: { Path: JSON.stringify(p) } }] }) + '\n';
  fs.writeFileSync(d.ag, line('write_file', '/work/x/lib/a.dart') + line('read_file', path.join(os.homedir(), '.gemini', 'tmp', 'out.txt')));
  const s = new Activity({ claudeDir: d.claudeDir, antigravityDir: d.agDir }).summary();
  assert.strictEqual(s.length, 1);
  assert.deepStrictEqual(s[0].files.map((f) => [f.path, f.action]), [['/work/x/lib/a.dart', 'write']]);
  assert.strictEqual(s[0].project, '/work/x/lib');
});

test('old sessions are not shown', () => {
  const d = setup();
  fs.writeFileSync(d.cc, ccLine('Read', { file_path: '/work/app/a.js' }, new Date(Date.now() - 3600_000).toISOString()));
  assert.strictEqual(new Activity({ claudeDir: d.claudeDir, antigravityDir: d.agDir }).summary().length, 0);
});

test('unquote', () => {
  assert.strictEqual(unquote('"/a/b"'), '/a/b');
  assert.strictEqual(unquote('/a/b'), '/a/b');
  assert.strictEqual(unquote(3), null);
});
