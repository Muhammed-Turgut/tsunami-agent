// Idea board: a Trello/Jira-like Kanban the human and the agents work on together.
// Pure Node (no Electron) so it can be tested on its own.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { randomUUID } = require('crypto');

const COLUMNS = [
  { id: 'idea', title: 'Fikir' },
  { id: 'todo', title: 'Yapılacak' },
  { id: 'doing', title: 'Yapılıyor' },
  { id: 'done', title: 'Bitti' },
];
const COLUMN_IDS = COLUMNS.map((c) => c.id);
const PRIORITIES = ['low', 'normal', 'high'];
const PLAN_RE = /^[0-9a-f]{8}$/;
const MAX_CARDS = 1000;

const str = (v, max) => String(v ?? '').trim().slice(0, max);

class Board extends EventEmitter {
  constructor() {
    super();
    this.file = '';
    this.cards = [];
    this.mtime = 0;
  }

  // ---- file ----

  open(file) {
    if (!file) {
      this.file = '';
      this.cards = [];
      this.mtime = 0;
      return this.changed();
    }
    this.file = path.resolve(String(file));
    this.mtime = 0;
    this.cards = [];
    this.load();
    this.changed();
  }

  // Re-reads the file when someone else (an agent with file access, git) changed it.
  load() {
    if (!this.file) return;
    let st;
    try {
      st = fs.statSync(this.file);
    } catch {
      this.cards = [];
      this.mtime = 0;
      return;
    }
    if (st.mtimeMs === this.mtime) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.cards = (Array.isArray(data.cards) ? data.cards : []).map((c) => this.clean(c)).filter(Boolean);
      this.mtime = st.mtimeMs;
    } catch {
      // A broken file is kept as is; the board shows what it had.
    }
  }

  save() {
    if (!this.file) throw new Error('önce bir proje seç');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, columns: COLUMNS, cards: this.cards }, null, 2));
    fs.renameSync(tmp, this.file);
    this.mtime = fs.statSync(this.file).mtimeMs;
    this.changed();
  }

  clean(c) {
    if (!c || typeof c !== 'object' || !str(c.title, 200)) return null;
    return {
      id: str(c.id, 20) || randomUUID().slice(0, 8),
      title: str(c.title, 200),
      desc: str(c.desc, 10_000),
      column: COLUMN_IDS.includes(c.column) ? c.column : c.column === 'review' ? 'doing' : 'idea',
      priority: PRIORITIES.includes(c.priority) ? c.priority : 'normal',
      assignee: str(c.assignee, 80),
      suggested: str(c.suggested, 80),
      plan: PLAN_RE.test(String(c.plan ?? '')) ? String(c.plan) : '',
      files: (Array.isArray(c.files) ? c.files : []).map((f) => str(f, 500)).filter(Boolean).slice(0, 50),
      comments: (Array.isArray(c.comments) ? c.comments : [])
        .filter((m) => m && str(m.text, 4000))
        .map((m) => ({ by: str(m.by, 80) || '?', text: str(m.text, 4000), ts: Number(m.ts) || Date.now() }))
        .slice(-200),
      createdBy: str(c.createdBy, 80),
      createdAt: Number(c.createdAt) || Date.now(),
      updatedAt: Number(c.updatedAt) || Date.now(),
    };
  }

  // ---- cards ----

  require(id) {
    this.load();
    const card = this.cards.find((c) => c.id === String(id));
    if (!card) throw new Error(`kart yok: ${id}`);
    return card;
  }

  add(fields, by) {
    this.load();
    if (!this.file) throw new Error('önce bir proje seç');
    if (this.cards.length >= MAX_CARDS) throw new Error('pano dolu');
    const card = this.clean({ ...fields, id: randomUUID().slice(0, 8), comments: [], createdBy: by, createdAt: Date.now(), updatedAt: Date.now() });
    if (!card) throw new Error('başlık gerekli');
    this.cards.push(card);
    this.save();
    this.emit('event', { type: 'add', card, by });
    if (card.assignee) this.emit('event', { type: 'assign', card, from: '', by });
    return card;
  }

  // patch: any of title, desc, column, priority, assignee, files. index: position inside the column (optional).
  update(id, patch, by, index) {
    const card = this.require(id);
    if (patch && patch.column !== undefined && !COLUMN_IDS.includes(patch.column)) throw new Error(`kolon geçersiz: ${patch.column}`);
    if (patch && patch.priority !== undefined && !PRIORITIES.includes(patch.priority)) throw new Error(`öncelik geçersiz: ${patch.priority}`);
    const before = card.column;
    const beforeAssignee = card.assignee;
    const next = this.clean({ ...card, ...pick(patch, ['title', 'desc', 'column', 'priority', 'assignee', 'suggested', 'plan', 'files']), id: card.id });
    if (!next) throw new Error('başlık boş olamaz');
    Object.assign(card, next, { comments: card.comments, updatedAt: Date.now() });
    if (Number.isInteger(index) && index >= 0) {
      this.cards.splice(this.cards.indexOf(card), 1);
      const same = this.cards.filter((c) => c.column === card.column);
      const at = same[index] ? this.cards.indexOf(same[index]) : same.length ? this.cards.indexOf(same[same.length - 1]) + 1 : this.cards.length;
      this.cards.splice(at, 0, card);
    }
    this.save();
    if (before !== card.column) this.emit('event', { type: 'move', card, from: before, by });
    if (beforeAssignee !== card.assignee && card.assignee) this.emit('event', { type: 'assign', card, from: beforeAssignee, by });
    return card;
  }

  claim(id, by) {
    const who = str(by, 80);
    if (!who) throw new Error('kimlik gerekli');
    const card = this.require(id);
    if (card.column === 'done') throw new Error('kart zaten Bitti sütununda');
    if (card.assignee && card.assignee.toLowerCase() !== who.toLowerCase()) {
      throw new Error(`kart zaten ${card.assignee}'te`);
    }
    const before = card.column;
    if (!card.assignee) card.assignee = who;
    card.column = 'doing';
    card.updatedAt = Date.now();
    this.save();
    this.emit('event', { type: 'claim', card, from: before, by: who });
    return card;
  }

  approvePlan(planId, by) {
    this.load();
    const pid = String(planId ?? '').trim();
    const matched = this.cards.filter((c) => c.plan === pid && c.column === 'idea');
    if (!matched.length) throw new Error(`onaylanacak plan kartı yok: ${pid}`);
    const now = Date.now();
    for (const card of matched) {
      card.column = 'todo';
      card.updatedAt = now;
    }
    this.save();
    this.emit('event', { type: 'plan', action: 'approve', planId: pid, count: matched.length, by });
    return matched.length;
  }

  rejectPlan(planId, by) {
    this.load();
    const pid = String(planId ?? '').trim();
    const before = this.cards.length;
    this.cards = this.cards.filter((c) => !(c.plan === pid && c.column === 'idea'));
    const count = before - this.cards.length;
    if (!count) throw new Error(`reddedilecek plan kartı yok: ${pid}`);
    this.save();
    this.emit('event', { type: 'plan', action: 'reject', planId: pid, count, by });
    return count;
  }

  comment(id, text, by) {
    const card = this.require(id);
    const t = str(text, 4000);
    if (!t) throw new Error('yorum boş');
    card.comments.push({ by: str(by, 80) || '?', text: t, ts: Date.now() });
    card.updatedAt = Date.now();
    this.save();
    this.emit('event', { type: 'comment', card, by, text: t });
    return card;
  }

  remove(id, by) {
    const card = this.require(id);
    this.cards.splice(this.cards.indexOf(card), 1);
    this.save();
    this.emit('event', { type: 'remove', card, by });
  }

  // ---- views ----

  state() {
    this.load();
    return { file: this.file, columns: COLUMNS, cards: this.cards };
  }

  changed() {
    this.emit('change');
  }
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

const columnTitle = (id) => COLUMNS.find((c) => c.id === id)?.title ?? id;

module.exports = { Board, COLUMNS, COLUMN_IDS, PRIORITIES, columnTitle };
