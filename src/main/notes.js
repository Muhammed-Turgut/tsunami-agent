// Project notes / idea database: each note is a Markdown file with JSON-valued frontmatter
// stored under projects/<projectId>/notes/<noteId>.md. Pure Node (no Electron).
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { randomBytes } = require('crypto');

const NOTE_ID_RE = /^[0-9a-f]{8}$/;
const KINDS = ['idea', 'decision', 'research', 'note'];
const STATUSES = ['raw', 'evaluated', 'selected', 'converted', 'shelved'];

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const fold = (s) => String(s ?? '').toLocaleLowerCase('tr');

function cleanStringList(v, maxItems = 50, maxLen = 80) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const item of v) {
    const s = str(item, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function cleanScores(v) {
  if (!Array.isArray(v)) return [];
  return v
    .filter((s) => s && Number.isFinite(Number(s.score)))
    .map((s) => ({
      by: str(s.by, 80) || '?',
      score: Math.round(Math.min(10, Math.max(0, Number(s.score))) * 100) / 100,
      label: str(s.label, 80),
      reason: str(s.reason, 1000),
      ts: Number(s.ts) || Date.now(),
    }))
    .slice(-200);
}

function calcAvg(scores) {
  if (!scores.length) return null;
  const sum = scores.reduce((a, b) => a + b.score, 0);
  return Math.round((sum / scores.length) * 100) / 100;
}

// Serialize frontmatter using JSON values per line so colons, quotes, newlines and Turkish text round-trip safely.
function formatNote(note) {
  const fm = [
    '---',
    `id: ${JSON.stringify(note.id)}`,
    `title: ${JSON.stringify(note.title)}`,
    `kind: ${JSON.stringify(note.kind)}`,
    `status: ${JSON.stringify(note.status)}`,
    `plan: ${JSON.stringify(note.plan || '')}`,
    `tags: ${JSON.stringify(note.tags)}`,
    `sources: ${JSON.stringify(note.sources)}`,
    `scores: ${JSON.stringify(note.scores)}`,
    `createdBy: ${JSON.stringify(note.createdBy)}`,
    `createdAt: ${JSON.stringify(note.createdAt)}`,
    `updatedAt: ${JSON.stringify(note.updatedAt)}`,
    '---',
  ].join('\n');
  const body = String(note.body ?? '').replace(/\r\n/g, '\n').trim();
  return body ? `${fm}\n\n${body}\n` : `${fm}\n`;
}

function parseNote(raw, fallbackId, projectId) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return null;
  const end = text.indexOf('\n---', 4);
  if (end === -1) return null;
  const header = text.slice(4, end);
  const rest = text.slice(end + 4);
  const body = rest.replace(/^\n+/, '').replace(/\n+$/, '');
  const meta = {};
  for (const line of header.split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const valRaw = line.slice(idx + 1).trim();
    if (!key) continue;
    try {
      meta[key] = JSON.parse(valRaw);
    } catch {
      meta[key] = valRaw;
    }
  }
  const id = NOTE_ID_RE.test(String(meta.id ?? '')) ? String(meta.id) : fallbackId;
  const title = str(meta.title, 200);
  if (!NOTE_ID_RE.test(String(id)) || !title) return null;
  const scores = cleanScores(meta.scores);
  return {
    id,
    projectId,
    title,
    kind: KINDS.includes(meta.kind) ? meta.kind : 'note',
    status: STATUSES.includes(meta.status) ? meta.status : 'raw',
    plan: NOTE_ID_RE.test(String(meta.plan ?? '')) ? String(meta.plan) : '',
    tags: cleanStringList(meta.tags, 50, 60),
    sources: cleanStringList(meta.sources, 200, 120),
    scores,
    avgScore: calcAvg(scores),
    createdBy: str(meta.createdBy, 80),
    createdAt: Number(meta.createdAt) || Date.now(),
    updatedAt: Number(meta.updatedAt) || Date.now(),
    body,
  };
}

function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

function summarize(note) {
  const { body, ...rest } = note;
  return {
    ...rest,
    excerpt: body ? (body.length > 180 ? `${body.slice(0, 180)}…` : body) : '',
  };
}

function replaceSection(body, heading, text) {
  const cleanHeading = String(heading ?? '').replace(/^#+\s*/, '').trim();
  if (!cleanHeading) throw new Error('bölüm başlığı gerekli');
  const normalized = String(body ?? '').replace(/\r\n/g, '\n');
  const content = String(text ?? '').replace(/\r\n/g, '\n').trim();
  const lines = normalized ? normalized.split('\n') : [];
  const want = fold(cleanHeading);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^##\s+(.+?)\s*$/.exec(lines[i]);
    if (m && fold(m[1]) === want) {
      start = i;
      break;
    }
  }
  if (start === -1) {
    const block = content ? `## ${cleanHeading}\n${content}` : `## ${cleanHeading}`;
    return normalized.trim() ? `${normalized.trim()}\n\n${block}` : block;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) {
      end = i;
      break;
    }
  }
  const before = lines.slice(0, start);
  const after = lines.slice(end);
  const replacement = content ? [lines[start], content] : [lines[start]];
  const parts = [];
  if (before.length) parts.push(before.join('\n').replace(/\n+$/, ''));
  parts.push(replacement.join('\n'));
  if (after.length) parts.push(after.join('\n').replace(/^\n+/, ''));
  return parts.join('\n\n');
}

class Notes extends EventEmitter {
  constructor(projects) {
    super();
    this.projects = projects;
  }

  noteFile(projectId, id) {
    return path.join(this.projects.notesDir(projectId), `${id}.md`);
  }

  readOne(projectId, id) {
    if (!NOTE_ID_RE.test(String(id))) return null;
    try {
      const raw = fs.readFileSync(this.noteFile(projectId, id), 'utf8');
      return parseNote(raw, String(id), projectId);
    } catch {
      return null;
    }
  }

  get(projectId, id) {
    this.projects.get(projectId);
    const note = this.readOne(projectId, id);
    if (!note) throw new Error(`not yok: ${id}`);
    return note;
  }

  list(projectId, { q = '', tag = '', status = '', kind = '', plan = 'all' } = {}) {
    this.projects.get(projectId);
    const dir = this.projects.notesDir(projectId);
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const qFold = fold(String(q ?? '').trim());
    const tagFold = fold(String(tag ?? '').trim());
    const filterPlan = plan !== undefined && plan !== 'all';
    const wantPlan = filterPlan ? String(plan ?? '') : '';
    const out = [];
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.md') || ent.name.startsWith('.')) continue;
      const id = ent.name.slice(0, -3);
      const note = this.readOne(projectId, id);
      if (!note) continue;
      if (kind && note.kind !== kind) continue;
      if (status && note.status !== status) continue;
      if (filterPlan && note.plan !== wantPlan) continue;
      if (tagFold && !note.tags.some((t) => fold(t) === tagFold || t.toLowerCase() === String(tag).trim().toLowerCase())) continue;
      if (qFold) {
        const hay = fold(`${note.title}\n${note.body}\n${note.tags.join(' ')}`);
        if (!hay.includes(qFold)) continue;
      }
      out.push(summarize(note));
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }

  searchAll(q = '', opts = {}) {
    const out = [];
    for (const p of this.projects.list()) {
      const planNames = new Map(this.projects.plans(p.id).map((pl) => [pl.id, pl.title]));
      for (const n of this.list(p.id, { ...opts, q })) {
        out.push({ ...n, projectName: p.name, planTitle: n.plan ? planNames.get(n.plan) || `Plan ${n.plan}` : '' });
      }
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }

  save(note, eventType, by) {
    note.avgScore = calcAvg(note.scores);
    writeAtomic(this.noteFile(note.projectId, note.id), formatNote(note));
    this.emit('change', note.projectId, note.id);
    if (eventType) {
      const proj = this.projects.readMeta(note.projectId);
      this.emit('event', { type: eventType, projectId: note.projectId, projectName: proj?.name || note.projectId, note, by });
    }
    return note;
  }

  create(projectId, fields = {}, by = 'Sen') {
    this.projects.get(projectId);
    const title = str(fields.title, 200);
    if (!title) throw new Error('başlık gerekli');
    if (fields.kind !== undefined && !KINDS.includes(fields.kind)) throw new Error(`tür geçersiz: ${fields.kind}`);
    if (fields.status !== undefined && !STATUSES.includes(fields.status)) throw new Error(`durum geçersiz: ${fields.status}`);
    let id = randomBytes(4).toString('hex');
    while (fs.existsSync(this.noteFile(projectId, id))) id = randomBytes(4).toString('hex');
    const now = Date.now();
    const note = {
      id,
      projectId,
      title,
      kind: fields.kind || 'idea',
      status: fields.status || 'raw',
      plan: NOTE_ID_RE.test(String(fields.plan ?? '')) ? String(fields.plan) : '',
      tags: cleanStringList(fields.tags, 50, 60),
      sources: cleanStringList(fields.sources, 200, 120),
      scores: cleanScores(fields.scores),
      avgScore: null,
      createdBy: str(by, 80) || '?',
      createdAt: now,
      updatedAt: now,
      body: String(fields.body ?? '').replace(/\r\n/g, '\n').trim().slice(0, 100_000),
    };
    return this.save(note, 'create', by);
  }

  update(projectId, id, patch = {}, by = 'Sen') {
    const note = this.get(projectId, id);
    if (patch.title !== undefined) {
      const t = str(patch.title, 200);
      if (!t) throw new Error('başlık boş olamaz');
      note.title = t;
    }
    if (patch.kind !== undefined) {
      if (!KINDS.includes(patch.kind)) throw new Error(`tür geçersiz: ${patch.kind}`);
      note.kind = patch.kind;
    }
    if (patch.status !== undefined) {
      if (!STATUSES.includes(patch.status)) throw new Error(`durum geçersiz: ${patch.status}`);
      note.status = patch.status;
    }
    if (patch.tags !== undefined) note.tags = cleanStringList(patch.tags, 50, 60);
    if (patch.plan !== undefined) {
      const pv = String(patch.plan ?? '').trim();
      if (pv && !NOTE_ID_RE.test(pv)) throw new Error(`plan id geçersiz: ${pv}`);
      note.plan = pv;
    }
    if (patch.sources !== undefined) note.sources = cleanStringList(patch.sources, 200, 120);
    if (patch.body !== undefined) note.body = String(patch.body ?? '').replace(/\r\n/g, '\n').trim().slice(0, 100_000);
    note.updatedAt = Date.now();
    return this.save(note, 'update', by);
  }

  setSection(projectId, id, heading, text, by = 'Sen') {
    const note = this.get(projectId, id);
    note.body = replaceSection(note.body, heading, text).slice(0, 100_000);
    note.updatedAt = Date.now();
    return this.save(note, 'update', by);
  }

  score(projectId, id, { score, label = '', reason = '' } = {}, by = 'Sen') {
    const note = this.get(projectId, id);
    const num = Number(score);
    if (!Number.isFinite(num) || num < 0 || num > 10) throw new Error('puan 0-10 arasında olmalı');
    note.scores.push({
      by: str(by, 80) || '?',
      score: Math.round(num * 100) / 100,
      label: str(label, 80),
      reason: str(reason, 1000),
      ts: Date.now(),
    });
    if (note.scores.length > 200) note.scores = note.scores.slice(-200);
    note.updatedAt = Date.now();
    return this.save(note, 'score', by);
  }

  link(projectId, id, messageRef, by = 'Sen') {
    const note = this.get(projectId, id);
    const ref = str(messageRef, 120);
    if (!ref) throw new Error('mesaj referansı gerekli');
    if (!note.sources.includes(ref)) note.sources.push(ref);
    note.updatedAt = Date.now();
    return this.save(note, 'link', by);
  }

  remove(projectId, id, by = 'Sen') {
    const note = this.get(projectId, id);
    const trashDir = path.join(this.projects.notesDir(projectId), '.trash');
    fs.mkdirSync(trashDir, { recursive: true });
    fs.renameSync(this.noteFile(projectId, id), path.join(trashDir, `${id}-${Date.now()}.md`));
    this.emit('change', projectId, id);
    const proj = this.projects.readMeta(projectId);
    this.emit('event', { type: 'remove', projectId, projectName: proj?.name || projectId, note, by });
    return note;
  }
}

module.exports = { Notes, KINDS, STATUSES, NOTE_ID_RE, formatNote, parseNote, replaceSection };
