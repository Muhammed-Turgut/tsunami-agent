const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Projects } = require('../src/main/projects');
const { Notes } = require('../src/main/notes');

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'));
  const projects = new Projects(path.join(root, 'projects'));
  const notes = new Notes(projects);
  const p1 = projects.create({ name: 'Proje A' });
  const p2 = projects.create({ name: 'Proje B' });
  return { projects, notes, p1, p2 };
}

test('frontmatter round-trips special characters, colons, quotes, newlines', () => {
  const { notes, p1 } = setup();
  const created = notes.create(p1.id, {
    title: 'Fikir: "Etiket Kontrolü" — AB / TR',
    kind: 'idea',
    status: 'evaluated',
    tags: ['b2b:ihracat', 'alerjen', 'türkçe-şğü'],
    sources: ['message:abc123'],
    body: '## Problem\nSatır 1: detay\nSatır 2: devam\n\n## Çözüm\nOtomatik PDF kontrolü.',
  }, 'Claude Code');

  const loaded = notes.get(p1.id, created.id);
  assert.strictEqual(loaded.title, 'Fikir: "Etiket Kontrolü" — AB / TR');
  assert.strictEqual(loaded.kind, 'idea');
  assert.strictEqual(loaded.status, 'evaluated');
  assert.deepStrictEqual(loaded.tags, ['b2b:ihracat', 'alerjen', 'türkçe-şğü']);
  assert.deepStrictEqual(loaded.sources, ['message:abc123']);
  assert.ok(loaded.body.includes('Satır 1: detay\nSatır 2: devam'));
  assert.ok(loaded.body.includes('## Çözüm\nOtomatik PDF kontrolü.'));
});

test('list search and filters + searchAll across projects', () => {
  const { notes, p1, p2 } = setup();
  notes.create(p1.id, { title: 'Mobil ödeme', kind: 'idea', status: 'raw', tags: ['fintech'], body: 'QR kod ile ödeme' }, 'Sen');
  notes.create(p1.id, { title: 'Mimari karar', kind: 'decision', status: 'selected', tags: ['backend'], body: 'JSONL kullan' }, 'Claude Code');
  notes.create(p2.id, { title: 'QR menü', kind: 'research', status: 'evaluated', tags: ['qr'], body: 'Kafe pazarı' }, 'Antigravity');

  assert.strictEqual(notes.list(p1.id, { kind: 'decision' }).length, 1);
  assert.strictEqual(notes.list(p1.id, { status: 'raw' }).length, 1);
  assert.strictEqual(notes.list(p1.id, { tag: 'FINTECH' }).length, 1);
  assert.strictEqual(notes.list(p1.id, { q: 'qr kod' }).length, 1);

  const all = notes.searchAll('qr');
  assert.strictEqual(all.length, 2);
  assert.deepStrictEqual(all.map((n) => n.projectName).sort(), ['Proje A', 'Proje B']);
});

test('setSection replaces existing section and appends missing section', () => {
  const { notes, p1 } = setup();
  const n = notes.create(p1.id, {
    title: 'Ürün Notu',
    body: '## Problem\nEski problem\n\n## Çözüm\nEski çözüm',
  }, 'Sen');

  const u1 = notes.setSection(p1.id, n.id, 'problem', 'Yeni problem metni', 'Claude Code');
  assert.ok(u1.body.includes('## Problem\nYeni problem metni'));
  assert.ok(!u1.body.includes('Eski problem'));
  assert.ok(u1.body.includes('## Çözüm\nEski çözüm'));

  const u2 = notes.setSection(p1.id, n.id, 'Riskler', 'Mevzuat değişimi', 'Antigravity');
  assert.ok(u2.body.includes('## Riskler\nMevzuat değişimi'));
});

test('score updates avgScore and validates range; link deduplicates', () => {
  const { notes, p1 } = setup();
  const n = notes.create(p1.id, { title: 'Puanlı Fikir' }, 'Sen');
  assert.strictEqual(n.avgScore, null);

  notes.score(p1.id, n.id, { score: 8, label: 'Ticari', reason: 'Güçlü ROI' }, 'Claude Code');
  const s2 = notes.score(p1.id, n.id, { score: 6.5, label: 'Teknik', reason: 'Orta zorluk' }, 'Antigravity');
  assert.strictEqual(s2.scores.length, 2);
  assert.strictEqual(s2.avgScore, 7.25);
  assert.throws(() => notes.score(p1.id, n.id, { score: 11 }, 'Sen'), /0-10/);

  notes.link(p1.id, n.id, 'message:111', 'Sen');
  const linked = notes.link(p1.id, n.id, 'message:111', 'Sen');
  assert.deepStrictEqual(linked.sources, ['message:111']);
});

test('remove moves note to .trash and broken markdown does not crash list', () => {
  const { projects, notes, p1 } = setup();
  const n = notes.create(p1.id, { title: 'Silinecek' }, 'Sen');
  fs.writeFileSync(path.join(projects.notesDir(p1.id), 'deadbeef.md'), 'not valid frontmatter at all');

  const before = notes.list(p1.id);
  assert.strictEqual(before.length, 1);
  assert.strictEqual(before[0].id, n.id);

  notes.remove(p1.id, n.id, 'Sen');
  assert.strictEqual(notes.list(p1.id).length, 0);
  const trash = fs.readdirSync(path.join(projects.notesDir(p1.id), '.trash'));
  assert.strictEqual(trash.length, 1);
  assert.ok(trash[0].startsWith(`${n.id}-`));
});

test('notes plan field: round-trip, filter (genel/plan/all), and searchAll planTitle', () => {
  const { projects, notes, p1 } = setup();
  const pl = projects.createPlan(p1.id, { title: 'Sprint Alpha' });
  const nGen = notes.create(p1.id, { title: 'Genel not' }, 'Sen');
  const nPlan = notes.create(p1.id, { title: 'Sprint notu', plan: pl.id }, 'Claude Code');

  assert.strictEqual(notes.get(p1.id, nGen.id).plan, '');
  assert.strictEqual(notes.get(p1.id, nPlan.id).plan, pl.id);

  assert.deepStrictEqual(notes.list(p1.id, { plan: '' }).map((n) => n.id), [nGen.id]);
  assert.deepStrictEqual(notes.list(p1.id, { plan: pl.id }).map((n) => n.id), [nPlan.id]);
  assert.strictEqual(notes.list(p1.id, { plan: 'all' }).length, 2);

  const hits = notes.searchAll('Sprint notu');
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].planTitle, 'Sprint Alpha');

  // Moving note to Genel
  const moved = notes.update(p1.id, nPlan.id, { plan: '' }, 'Sen');
  assert.strictEqual(moved.plan, '');
  assert.throws(() => notes.update(p1.id, nPlan.id, { plan: 'bad-id' }, 'Sen'), /geçersiz/);
});
