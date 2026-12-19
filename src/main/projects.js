// Project store: each project lives under <root>/<id>/ with project.json, board.json, and notes/.
// Pure Node (no Electron) so it can be tested on its own.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { randomBytes } = require('crypto');
const { Board, COLUMNS } = require('./board');

const ID_RE = /^[0-9a-f]{8}$/;
const PLAN_STATUSES = ['proposed', 'active', 'done'];
const str = (v, max) => String(v ?? '').trim().slice(0, max);

function cleanFolder(f) {
  const s = String(f ?? '').trim();
  if (!s) return '';
  const real = fs.realpathSync(path.resolve(s));
  if (!fs.statSync(real).isDirectory()) throw new Error('klasör değil');
  return real;
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

class Projects extends EventEmitter {
  constructor(rootDir) {
    super();
    this.root = path.resolve(String(rootDir));
    this.boards = new Map(); // id -> Board
  }

  dir(id) {
    return path.join(this.root, id);
  }

  metaFile(id) {
    return path.join(this.dir(id), 'project.json');
  }

  boardFile(id) {
    return path.join(this.dir(id), 'board.json');
  }

  notesDir(id) {
    return path.join(this.dir(id), 'notes');
  }

  plansFile(id) {
    return path.join(this.dir(id), 'plans.json');
  }

  readPlans(id) {
    try {
      const data = JSON.parse(fs.readFileSync(this.plansFile(id), 'utf8'));
      if (!Array.isArray(data)) return [];
      return data
        .filter((p) => p && ID_RE.test(String(p.id ?? '')))
        .map((p) => ({
          id: String(p.id),
          title: str(p.title, 120) || `Plan ${p.id}`,
          request: str(p.request, 2000),
          createdAt: Number(p.createdAt) || Date.now(),
          status: PLAN_STATUSES.includes(p.status) ? p.status : 'proposed',
        }));
    } catch {
      return [];
    }
  }

  savePlans(id, list) {
    writeJsonAtomic(this.plansFile(id), list);
  }

  plans(id) {
    this.get(id);
    const list = this.readPlans(id);
    const byId = new Map(list.map((p) => [p.id, p]));
    const cards = this.board(id).state().cards;
    let dirty = false;

    for (const c of cards) {
      if (c.plan && ID_RE.test(c.plan) && !byId.has(c.plan)) {
        const auto = {
          id: c.plan,
          title: `Plan ${c.plan}`,
          request: '',
          createdAt: Number(c.createdAt) || Date.now(),
          status: 'proposed',
        };
        list.push(auto);
        byId.set(auto.id, auto);
        dirty = true;
      }
    }

    const out = list.map((p) => {
      const pCards = cards.filter((c) => c.plan === p.id);
      const counts = {};
      for (const col of COLUMNS) counts[col.id] = 0;
      for (const c of pCards) if (c.column in counts) counts[c.column] += 1;
      const total = pCards.length;
      const done = counts.done || 0;
      if (total > 0 && done === total && p.status !== 'done') {
        p.status = 'done';
        dirty = true;
      }
      return { ...p, counts, total, done };
    });

    if (dirty) this.savePlans(id, list);
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out;
  }

  createPlan(id, { id: explicitId, title, request = '', status = 'proposed' } = {}) {
    this.get(id);
    const list = this.readPlans(id);
    const existingIds = new Set(list.map((p) => p.id));
    let pid = explicitId && ID_RE.test(String(explicitId)) && !existingIds.has(String(explicitId))
      ? String(explicitId)
      : randomBytes(4).toString('hex');
    while (existingIds.has(pid)) pid = randomBytes(4).toString('hex');
    const req = str(request, 2000);
    const plan = {
      id: pid,
      title: str(title, 120) || str(req, 50) || `Plan ${pid}`,
      request: req,
      createdAt: Date.now(),
      status: PLAN_STATUSES.includes(status) ? status : 'proposed',
    };
    list.push(plan);
    this.savePlans(id, list);
    this.emit('change');
    return plan;
  }

  updatePlan(id, planId, patch = {}) {
    this.plans(id); // ensure auto-registered plans exist
    const list = this.readPlans(id);
    const plan = list.find((p) => p.id === String(planId));
    if (!plan) throw new Error(`plan yok: ${planId}`);
    if (patch.title !== undefined) {
      const t = str(patch.title, 120);
      if (!t) throw new Error('plan başlığı boş olamaz');
      plan.title = t;
    }
    if (patch.request !== undefined) plan.request = str(patch.request, 2000);
    if (patch.status !== undefined) {
      if (!PLAN_STATUSES.includes(patch.status)) throw new Error(`durum geçersiz: ${patch.status}`);
      plan.status = patch.status;
    }
    this.savePlans(id, list);
    this.emit('change');
    return plan;
  }

  removePlanIfEmpty(id, planId) {
    this.get(id);
    const hasCards = this.board(id).state().cards.some((c) => c.plan === String(planId));
    if (hasCards) return false;
    const list = this.readPlans(id);
    const next = list.filter((p) => p.id !== String(planId));
    if (next.length !== list.length) {
      this.savePlans(id, next);
      this.emit('change');
      return true;
    }
    return false;
  }

  readMeta(id) {
    if (!ID_RE.test(String(id))) return null;
    try {
      const data = JSON.parse(fs.readFileSync(this.metaFile(id), 'utf8'));
      if (!data || typeof data !== 'object' || !str(data.name, 120)) return null;
      return {
        id: String(id),
        name: str(data.name, 120),
        desc: str(data.desc, 10_000),
        folder: str(data.folder, 4096),
        createdAt: Number(data.createdAt) || Date.now(),
        updatedAt: Number(data.updatedAt) || Date.now(),
      };
    } catch {
      return null;
    }
  }

  get(id) {
    const meta = this.readMeta(id);
    if (!meta) throw new Error(`proje yok: ${id}`);
    return meta;
  }

  list() {
    let entries = [];
    try {
      entries = fs.readdirSync(this.root, { withFileTypes: true });
    } catch {
      return [];
    }
    const out = [];
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || !ID_RE.test(ent.name)) continue;
      const meta = this.readMeta(ent.name);
      if (!meta) continue;
      const cards = this.board(meta.id).state().cards;
      const counts = {};
      for (const c of COLUMNS) counts[c.id] = 0;
      for (const card of cards) if (card.column in counts) counts[card.column] += 1;
      out.push({ ...meta, counts, total: cards.length });
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }

  create({ name, desc = '', folder = '' } = {}) {
    const cleanName = str(name, 120);
    if (!cleanName) throw new Error('proje adı gerekli');
    const cleanDir = cleanFolder(folder);
    let id = randomBytes(4).toString('hex');
    while (fs.existsSync(this.dir(id))) id = randomBytes(4).toString('hex');
    const now = Date.now();
    const project = {
      id,
      name: cleanName,
      desc: str(desc, 10_000),
      folder: cleanDir,
      createdAt: now,
      updatedAt: now,
    };
    fs.mkdirSync(this.notesDir(id), { recursive: true });
    writeJsonAtomic(this.metaFile(id), project);
    this.emit('change');
    return project;
  }

  update(id, patch = {}) {
    const cur = this.get(id);
    const next = { ...cur };
    if (patch.name !== undefined) {
      const n = str(patch.name, 120);
      if (!n) throw new Error('proje adı boş olamaz');
      next.name = n;
    }
    if (patch.desc !== undefined) next.desc = str(patch.desc, 10_000);
    if (patch.folder !== undefined) next.folder = cleanFolder(patch.folder);
    next.updatedAt = Date.now();
    writeJsonAtomic(this.metaFile(cur.id), next);
    this.emit('change');
    return next;
  }

  remove(id) {
    const cur = this.get(id);
    const cached = this.boards.get(cur.id);
    if (cached) {
      cached.removeAllListeners();
      this.boards.delete(cur.id);
    }
    const trashDir = path.join(this.root, '.trash');
    fs.mkdirSync(trashDir, { recursive: true });
    fs.renameSync(this.dir(cur.id), path.join(trashDir, `${cur.id}-${Date.now()}`));
    this.emit('change');
    return cur;
  }

  board(id) {
    this.get(id);
    let b = this.boards.get(id);
    if (!b) {
      b = new Board();
      b.open(this.boardFile(id));
      b.on('change', () => this.emit('board:change', id, b));
      b.on('event', (ev) => {
        const proj = this.readMeta(id);
        if (proj) this.emit('board:event', proj, ev);
      });
      this.boards.set(id, b);
    }
    return b;
  }

  find(idOrName) {
    const q = String(idOrName ?? '').trim();
    if (!q) return null;
    if (ID_RE.test(q)) {
      const exact = this.readMeta(q);
      if (exact) return exact;
    }
    const want = q.toLowerCase();
    return this.list().find((p) => p.name.toLowerCase() === want) || null;
  }

  migrateFolders(folders) {
    if (!Array.isArray(folders) || !folders.length) return [];
    const existing = new Set(this.list().map((p) => p.folder).filter(Boolean));
    const created = [];
    for (const raw of folders) {
      if (!raw) continue;
      let real;
      try {
        real = cleanFolder(raw);
      } catch {
        continue;
      }
      if (!real || existing.has(real)) continue;
      const proj = this.create({ name: path.basename(real) || real, desc: '', folder: real });
      const legacyFile = path.join(real, '.quorum', 'board.json');
      if (fs.existsSync(legacyFile)) {
        try {
          const data = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
          const b = this.board(proj.id);
          const cards = (Array.isArray(data.cards) ? data.cards : []).map((c) => b.clean(c)).filter(Boolean);
          b.cards = cards;
          b.save();
        } catch {
          // Broken legacy board.json is left untouched; project starts empty.
        }
      }
      existing.add(real);
      created.push(proj);
    }
    return created;
  }
}

module.exports = { Projects, ID_RE, PLAN_STATUSES };
