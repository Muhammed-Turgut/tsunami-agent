// Trash for deleted projects and notes. Projects.remove() moves a project to <root>/.trash/<id>-<ts>/,
// Notes.remove() moves a note to <project>/notes/.trash/<id>-<ts>.md. This lists, restores and purges them.
// Pure Node (no Electron) so it can be tested on its own.
const fs = require('fs');
const path = require('path');
const { parseNote } = require('./notes');

const PROJECT_KEY = /^([0-9a-f]{8})-(\d+)$/;
const NOTE_KEY = /^([0-9a-f]{8})-(\d+)\.md$/;
const PROJECT_ID = /^[0-9a-f]{8}$/;

function readDir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

class Trash {
  constructor(projects) {
    this.projects = projects;
  }

  projectTrashDir() {
    return path.join(this.projects.root, '.trash');
  }

  noteTrashDir(projectId) {
    return path.join(this.projects.notesDir(projectId), '.trash');
  }

  // Newest first: [{ kind: 'project' | 'note', key, id, name, deletedAt, projectId?, projectName? }]
  list() {
    const out = [];
    for (const ent of readDir(this.projectTrashDir())) {
      const m = ent.isDirectory() && PROJECT_KEY.exec(ent.name);
      if (!m) continue;
      let name = m[1];
      try {
        name = JSON.parse(fs.readFileSync(path.join(this.projectTrashDir(), ent.name, 'project.json'), 'utf8')).name || name;
      } catch {}
      out.push({ kind: 'project', key: ent.name, id: m[1], name: String(name), deletedAt: Number(m[2]) });
    }
    for (const proj of this.projects.list()) {
      const dir = this.noteTrashDir(proj.id);
      for (const ent of readDir(dir)) {
        const m = ent.isFile() && NOTE_KEY.exec(ent.name);
        if (!m) continue;
        let name = m[1];
        try {
          name = parseNote(fs.readFileSync(path.join(dir, ent.name), 'utf8'), m[1], proj.id)?.title || name;
        } catch {}
        out.push({ kind: 'note', key: ent.name, id: m[1], name, deletedAt: Number(m[2]), projectId: proj.id, projectName: proj.name });
      }
    }
    return out.sort((a, b) => b.deletedAt - a.deletedAt);
  }

  // Where an item sits in the trash and where it goes back to. Throws on a bad key.
  locate(kind, key, projectId) {
    key = String(key ?? '');
    if (kind === 'project') {
      const m = PROJECT_KEY.exec(key);
      if (!m) throw new Error('geçersiz çöp kaydı');
      return { from: path.join(this.projectTrashDir(), key), to: this.projects.dir(m[1]) };
    }
    if (kind === 'note') {
      const m = NOTE_KEY.exec(key);
      if (!m || !PROJECT_ID.test(String(projectId ?? ''))) throw new Error('geçersiz çöp kaydı');
      return { from: path.join(this.noteTrashDir(projectId), key), to: path.join(this.projects.notesDir(projectId), `${m[1]}.md`) };
    }
    throw new Error('geçersiz çöp türü');
  }

  restore(kind, key, projectId) {
    const { from, to } = this.locate(kind, key, projectId);
    if (!fs.existsSync(from)) throw new Error('çöp kutusunda bulunamadı');
    if (kind === 'note' && !this.projects.readMeta(projectId)) throw new Error('notun projesi yok');
    if (fs.existsSync(to)) throw new Error(kind === 'project' ? 'aynı kimlikli bir proje zaten var' : 'aynı kimlikli bir not zaten var');
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
  }

  purge(kind, key, projectId) {
    const { from } = this.locate(kind, key, projectId);
    if (!fs.existsSync(from)) throw new Error('çöp kutusunda bulunamadı');
    fs.rmSync(from, { recursive: true, force: true });
  }

  // Deletes everything in the trash for good. Returns how many items went.
  empty() {
    const items = this.list();
    for (const it of items) this.purge(it.kind, it.key, it.projectId);
    return items.length;
  }
}

module.exports = { Trash };
