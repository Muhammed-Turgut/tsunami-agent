const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Settings } = require('../src/main/settings');

function makeSettings(initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-'));
  if (initial) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(initial));
  return new Settings(dir);
}

test('boardFolders keeps unique absolute paths, max 20', () => {
  const many = Array.from({ length: 25 }, (_, i) => `/proj/p${i}`);
  const s = makeSettings({
    boardFolders: ['relative/path', '/proj/p0', '/proj/p0', ...many, 42, null],
  });
  const list = s.get().boardFolders;
  assert.strictEqual(list.length, 20);
  assert.strictEqual(list[0], '/proj/p0');
  assert.strictEqual(new Set(list).size, 20);
  assert.ok(list.every((p) => path.isAbsolute(p)));
});

test('boardFolder is prepended into boardFolders when missing', () => {
  const s = makeSettings({ boardFolder: '/proj/active', boardFolders: ['/proj/other'] });
  assert.deepStrictEqual(s.get().boardFolders, ['/proj/active', '/proj/other']);

  // Already present: not duplicated
  const s2 = makeSettings({ boardFolder: '/proj/other', boardFolders: ['/proj/a', '/proj/other'] });
  assert.deepStrictEqual(s2.get().boardFolders, ['/proj/a', '/proj/other']);
});

test('activeProject accepts only 8 hex chars', () => {
  assert.strictEqual(makeSettings({ activeProject: 'a1b2c3d4' }).get().activeProject, 'a1b2c3d4');
  assert.strictEqual(makeSettings({ activeProject: 'INVALID!' }).get().activeProject, '');
  assert.strictEqual(makeSettings({ activeProject: '1234' }).get().activeProject, '');
});

test('planner trims string and defaults to empty', () => {
  assert.strictEqual(makeSettings({}).get().planner, '');
  assert.strictEqual(makeSettings({ planner: '  Claude Code  ' }).get().planner, 'Claude Code');
  assert.strictEqual(makeSettings({ planner: 123 }).get().planner, '');
});

test('theme accepts system, dark, light and defaults to system', () => {
  assert.strictEqual(makeSettings({}).get().theme, 'system');
  assert.strictEqual(makeSettings({ theme: 'dark' }).get().theme, 'dark');
  assert.strictEqual(makeSettings({ theme: 'light' }).get().theme, 'light');
  assert.strictEqual(makeSettings({ theme: 'sepia' }).get().theme, 'system');
});
