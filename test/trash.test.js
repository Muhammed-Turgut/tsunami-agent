const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Projects } = require('../src/main/projects');
const { Notes } = require('../src/main/notes');
const { Trash } = require('../src/main/trash');

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trash-'));
  const projects = new Projects(path.join(root, 'projects'));
  const notes = new Notes(projects);
  return { projects, notes, trash: new Trash(projects) };
}

test('lists, restores and purges a deleted project', () => {
  const { projects, trash } = setup();
  const p = projects.create({ name: 'Silinecek' });
  projects.remove(p.id);
  const [item] = trash.list();
  assert.strictEqual(item.kind, 'project');
  assert.strictEqual(item.name, 'Silinecek');
  trash.restore(item.kind, item.key);
  assert.strictEqual(projects.get(p.id).name, 'Silinecek');
  assert.strictEqual(trash.list().length, 0);

  projects.remove(p.id);
  const [again] = trash.list();
  trash.purge(again.kind, again.key);
  assert.strictEqual(trash.list().length, 0);
  assert.throws(() => projects.get(p.id));
});

test('lists, restores and empties deleted notes', () => {
  const { projects, notes, trash } = setup();
  const p = projects.create({ name: 'Proje' });
  const n1 = notes.create(p.id, { title: 'Birinci not' });
  const n2 = notes.create(p.id, { title: 'İkinci not' });
  notes.remove(p.id, n1.id);
  notes.remove(p.id, n2.id);
  const items = trash.list();
  assert.deepStrictEqual(items.map((i) => i.name).sort(), ['Birinci not', 'İkinci not']);
  assert.strictEqual(items[0].projectName, 'Proje');

  const first = items.find((i) => i.name === 'Birinci not');
  trash.restore(first.kind, first.key, first.projectId);
  assert.strictEqual(notes.get(p.id, n1.id).title, 'Birinci not');
  assert.strictEqual(trash.empty(), 1);
  assert.strictEqual(trash.list().length, 0);
});

test('rejects bad keys and restoring over an existing project', () => {
  const { projects, trash } = setup();
  assert.throws(() => trash.purge('project', '../../etc'), /geçersiz/);
  assert.throws(() => trash.purge('note', 'abcd1234-1.md', '../x'), /geçersiz/);
  assert.throws(() => trash.restore('other', 'x'), /geçersiz/);
  const p = projects.create({ name: 'A' });
  projects.remove(p.id);
  const [item] = trash.list();
  fs.mkdirSync(projects.dir(p.id));
  assert.throws(() => trash.restore(item.kind, item.key), /zaten var/);
});
