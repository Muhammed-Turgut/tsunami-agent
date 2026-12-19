const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Projects, ID_RE } = require('../src/main/projects');

function makeStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-'));
  const projects = new Projects(path.join(root, 'projects'));
  return { root, projects };
}

test('create, list with counts, update, find, remove moves to .trash', () => {
  const { root, projects } = makeStore();
  const folder = path.join(root, 'mobil');
  fs.mkdirSync(folder);

  const p = projects.create({ name: 'Mobil App', desc: 'iOS & Android', folder });
  assert.ok(ID_RE.test(p.id));
  assert.ok(fs.existsSync(projects.notesDir(p.id)));
  assert.strictEqual(p.folder, fs.realpathSync(folder));

  // Add cards to its board and check list counts
  const b = projects.board(p.id);
  b.add({ title: 'Giriş ekranı', column: 'todo' }, 'Sen');
  b.add({ title: 'Bildirimler', column: 'idea' }, 'Sen');

  const list = projects.list();
  assert.strictEqual(list.length, 1);
  assert.deepStrictEqual(list[0].counts, { idea: 1, todo: 1, doing: 0, done: 0 });
  assert.strictEqual(list[0].total, 2);

  // find by id and case-insensitive name
  assert.strictEqual(projects.find(p.id).id, p.id);
  assert.strictEqual(projects.find('mobil app').id, p.id);
  assert.strictEqual(projects.find('yok'), null);

  // update
  const upd = projects.update(p.id, { name: 'Mobil V2', desc: 'Yeni brief', folder: '' });
  assert.strictEqual(upd.name, 'Mobil V2');
  assert.strictEqual(upd.desc, 'Yeni brief');
  assert.strictEqual(upd.folder, '');
  assert.throws(() => projects.update(p.id, { name: '   ' }), /boş olamaz/);

  // remove moves to .trash instead of deleting
  projects.remove(p.id);
  assert.strictEqual(projects.list().length, 0);
  const trash = fs.readdirSync(path.join(projects.root, '.trash'));
  assert.strictEqual(trash.length, 1);
  assert.ok(trash[0].startsWith(`${p.id}-`));
  assert.ok(fs.existsSync(path.join(projects.root, '.trash', trash[0], 'project.json')));
  assert.ok(fs.existsSync(path.join(projects.root, '.trash', trash[0], 'board.json')));
});

test('migrateFolders copies legacy .quorum/board.json, keeps original, avoids duplicates', () => {
  const { root, projects } = makeStore();
  const legacyDir = path.join(root, 'eski-proje');
  const legacyBoard = path.join(legacyDir, '.quorum', 'board.json');
  fs.mkdirSync(path.dirname(legacyBoard), { recursive: true });
  const originalContent = JSON.stringify({
    version: 1,
    cards: [
      { id: 'c1', title: 'Eski kart', column: 'review', priority: 'high' },
      { id: 'c2', title: 'İkinci', column: 'todo' },
    ],
  }, null, 2);
  fs.writeFileSync(legacyBoard, originalContent);

  const created = projects.migrateFolders([legacyDir, path.join(root, 'olmayan-klasor')]);
  assert.strictEqual(created.length, 1);
  assert.strictEqual(created[0].name, 'eski-proje');

  const cards = projects.board(created[0].id).state().cards;
  assert.strictEqual(cards.length, 2);
  assert.strictEqual(cards[0].column, 'doing'); // legacy review -> doing
  assert.strictEqual(cards[1].column, 'todo');

  // Original .quorum/board.json is untouched
  assert.strictEqual(fs.readFileSync(legacyBoard, 'utf8'), originalContent);

  // Re-running migration does not duplicate
  const again = projects.migrateFolders([legacyDir]);
  assert.strictEqual(again.length, 0);
  assert.strictEqual(projects.list().length, 1);
});

test('plans: create, update, auto-register orphan cards, auto-done status, removePlanIfEmpty', () => {
  const { projects } = makeStore();
  const p = projects.create({ name: 'Plan Projesi' });
  const b = projects.board(p.id);

  // Add an orphan card referencing a plan id not yet in plans.json
  const orphan = b.add({ title: 'Eski plan kartı', column: 'idea', plan: 'abcd1234' }, 'Claude Code');
  let list = projects.plans(p.id);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].id, 'abcd1234');
  assert.strictEqual(list[0].title, 'Plan abcd1234');
  assert.strictEqual(list[0].status, 'proposed');
  assert.strictEqual(list[0].total, 1);
  assert.strictEqual(list[0].done, 0);

  // Rename and activate
  const renamed = projects.updatePlan(p.id, 'abcd1234', { title: 'CSS Sadeleştirme', status: 'active' });
  assert.strictEqual(renamed.title, 'CSS Sadeleştirme');
  assert.strictEqual(renamed.status, 'active');
  assert.throws(() => projects.updatePlan(p.id, 'abcd1234', { title: '  ' }), /boş olamaz/);
  assert.throws(() => projects.updatePlan(p.id, 'abcd1234', { status: 'bogus' }), /durum geçersiz/);

  // Create a new plan explicitly
  const p2 = projects.createPlan(p.id, { title: 'Yeni sprint', request: 'Tüm ekranları yenile' });
  assert.strictEqual(p2.status, 'proposed');
  assert.strictEqual(p2.request, 'Tüm ekranları yenile');

  // Move orphan card to done -> plan auto-transitions to done
  b.update(orphan.id, { column: 'done' }, 'Antigravity');
  list = projects.plans(p.id);
  const donePlan = list.find((x) => x.id === 'abcd1234');
  assert.strictEqual(donePlan.status, 'done');
  assert.strictEqual(donePlan.done, 1);
  assert.strictEqual(donePlan.total, 1);

  // removePlanIfEmpty deletes p2 (no cards) but keeps abcd1234 (has 1 card)
  assert.strictEqual(projects.removePlanIfEmpty(p.id, 'abcd1234'), false);
  assert.strictEqual(projects.removePlanIfEmpty(p.id, p2.id), true);
  assert.strictEqual(projects.plans(p.id).length, 1);
});
