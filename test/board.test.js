const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Board } = require('../src/main/board');

function makeBoard() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-'));
  const board = new Board();
  board.open(path.join(dir, 'board.json'));
  return { dir, board };
}

test('add throws when no file is opened', () => {
  const board = new Board();
  assert.throws(() => board.add({ title: 'İlk kart' }, 'Sen'), /proje seç/);
});

test('add, update, move with index ordering inside column', () => {
  const { board } = makeBoard();
  const a = board.add({ title: 'A', column: 'todo' }, 'Sen');
  const b = board.add({ title: 'B', column: 'todo' }, 'Sen');
  const c = board.add({ title: 'C', column: 'idea' }, 'Sen');

  // Move C into todo at index 1 (between A and B)
  board.update(c.id, { column: 'todo' }, 'Sen', 1);
  assert.deepStrictEqual(
    board.state().cards.filter((x) => x.column === 'todo').map((x) => x.title),
    ['A', 'C', 'B'],
  );

  // Move B to top of todo (index 0)
  board.update(b.id, { column: 'todo' }, 'Sen', 0);
  assert.deepStrictEqual(
    board.state().cards.filter((x) => x.column === 'todo').map((x) => x.title),
    ['B', 'A', 'C'],
  );

  // Negative index should not reorder to end
  board.update(b.id, { title: 'B2' }, 'Sen', -1);
  assert.deepStrictEqual(
    board.state().cards.filter((x) => x.column === 'todo').map((x) => x.title),
    ['B2', 'A', 'C'],
  );

  // Update rejects blank title and invalid column / priority
  assert.throws(() => board.update(a.id, { title: '   ' }, 'Sen'), /başlık boş olamaz/);
  assert.throws(() => board.update(a.id, { column: 'invalid' }, 'Sen'), /kolon geçersiz: invalid/);
  assert.throws(() => board.update(a.id, { priority: 'urgent' }, 'Sen'), /öncelik geçersiz: urgent/);
  assert.strictEqual(board.state().cards.find((x) => x.id === a.id).column, 'todo');
  assert.strictEqual(board.state().cards.find((x) => x.id === a.id).priority, 'normal');
});

test('claim handles free, self, taken, and done cards atomically', () => {
  const { board } = makeBoard();
  const events = [];
  board.on('event', (ev) => {
    if (ev.type === 'claim') events.push({ id: ev.card.id, by: ev.by, from: ev.from });
  });

  const c1 = board.add({ title: 'Görev 1', column: 'todo' }, 'Sen');
  const claimed = board.claim(c1.id, 'Antigravity');
  assert.strictEqual(claimed.assignee, 'Antigravity');
  assert.strictEqual(claimed.column, 'doing');

  // Re-claim by self is allowed
  const again = board.claim(c1.id, 'antigravity');
  assert.strictEqual(again.column, 'doing');

  // Claim by another agent fails
  assert.throws(() => board.claim(c1.id, 'Claude Code'), /kart zaten Antigravity'te/);

  // Claim on done card fails
  const c2 = board.add({ title: 'Bitmiş', column: 'done' }, 'Sen');
  assert.throws(() => board.claim(c2.id, 'Claude Code'), /Bitti/);

  assert.strictEqual(events.length, 2);
});

test('comment and remove', () => {
  const { board } = makeBoard();
  const events = [];
  board.on('event', (ev) => events.push(ev.type));

  const card = board.add({ title: 'Notlu kart' }, 'Sen');
  board.comment(card.id, 'Başladım', 'Antigravity');
  assert.strictEqual(board.state().cards[0].comments.length, 1);
  assert.strictEqual(board.state().cards[0].comments[0].by, 'Antigravity');
  assert.strictEqual(board.state().cards[0].comments[0].text, 'Başladım');
  assert.throws(() => board.comment(card.id, '   ', 'Sen'), /yorum boş/);

  board.remove(card.id, 'Sen');
  assert.strictEqual(board.state().cards.length, 0);
  assert.deepStrictEqual(events, ['add', 'comment', 'remove']);
});

test('assign event fires when assignee is set or changed', () => {
  const { board } = makeBoard();
  const assigns = [];
  board.on('event', (ev) => {
    if (ev.type === 'assign') assigns.push({ id: ev.card.id, from: ev.from, to: ev.card.assignee, by: ev.by });
  });

  const c1 = board.add({ title: 'Kart 1', assignee: 'Antigravity' }, 'Sen');
  board.update(c1.id, { assignee: 'Antigravity' }, 'Sen'); // unchanged: no extra event
  board.update(c1.id, { assignee: 'Claude Code' }, 'Sen');
  board.update(c1.id, { assignee: '' }, 'Sen'); // unassign: no assign event

  assert.deepStrictEqual(assigns, [
    { id: c1.id, from: '', to: 'Antigravity', by: 'Sen' },
    { id: c1.id, from: 'Antigravity', to: 'Claude Code', by: 'Sen' },
  ]);
});

test('load reloads when board.json is modified externally', () => {
  const { board } = makeBoard();
  const card = board.add({ title: 'İlk' }, 'Sen');

  const raw = JSON.parse(fs.readFileSync(board.file, 'utf8'));
  raw.cards.push({ id: 'ext12345', title: 'Dışarıdan', column: 'done', priority: 'high', assignee: 'Claude Code' });
  fs.writeFileSync(board.file, JSON.stringify(raw, null, 2));
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(board.file, future, future);

  const cards = board.state().cards;
  assert.strictEqual(cards.length, 2);
  assert.strictEqual(cards[0].id, card.id);
  assert.strictEqual(cards[1].id, 'ext12345');
  assert.strictEqual(cards[1].column, 'done');
  assert.strictEqual(cards[1].priority, 'high');
});

test('legacy review cards map to doing on load', () => {
  const { dir, board } = makeBoard();
  fs.writeFileSync(
    board.file,
    JSON.stringify({ version: 1, cards: [{ id: 'old1', title: 'Eski inceleme', column: 'review' }] }, null, 2),
  );
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(board.file, future, future);

  const b2 = new Board();
  b2.open(path.join(dir, 'board.json'));
  assert.deepStrictEqual(b2.state().columns.map((c) => c.id), ['idea', 'todo', 'doing', 'done']);
  assert.strictEqual(b2.state().cards[0].column, 'doing');
});

test('broken board.json does not crash and keeps previous cards', () => {
  const { dir, board } = makeBoard();
  board.add({ title: 'Sağlam kart' }, 'Sen');

  fs.writeFileSync(board.file, '{ not valid json');
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(board.file, future, future);

  assert.doesNotThrow(() => board.load());
  assert.strictEqual(board.state().cards.length, 1);
  assert.strictEqual(board.state().cards[0].title, 'Sağlam kart');

  const b2 = new Board();
  assert.doesNotThrow(() => b2.open(path.join(dir, 'board.json')));
  assert.deepStrictEqual(b2.state().cards, []);
});

test('plan and suggested fields are cleaned and updated', () => {
  const { board } = makeBoard();
  const c1 = board.add({ title: 'Planlı', plan: 'deadbeef', suggested: 'Antigravity' }, 'Claude Code');
  assert.strictEqual(c1.plan, 'deadbeef');
  assert.strictEqual(c1.suggested, 'Antigravity');

  const c2 = board.add({ title: 'Geçersiz plan', plan: 'BAD-ID!!', suggested: '  ' }, 'Claude Code');
  assert.strictEqual(c2.plan, '');
  assert.strictEqual(c2.suggested, '');

  const upd = board.update(c2.id, { plan: '01234567', suggested: 'Claude Code' }, 'Sen');
  assert.strictEqual(upd.plan, '01234567');
  assert.strictEqual(upd.suggested, 'Claude Code');
});

test('approvePlan and rejectPlan affect only matching plan cards in idea', () => {
  const { board } = makeBoard();
  const planEvents = [];
  board.on('event', (ev) => {
    if (ev.type === 'plan') planEvents.push({ action: ev.action, planId: ev.planId, count: ev.count });
  });

  const a1 = board.add({ title: 'A1', column: 'idea', plan: 'aaaaaaaa' }, 'Claude Code');
  const a2 = board.add({ title: 'A2', column: 'idea', plan: 'aaaaaaaa' }, 'Claude Code');
  const aDone = board.add({ title: 'A3', column: 'done', plan: 'aaaaaaaa' }, 'Claude Code');
  const b1 = board.add({ title: 'B1', column: 'idea', plan: 'bbbbbbbb' }, 'Claude Code');

  const approved = board.approvePlan('aaaaaaaa', 'Sen');
  assert.strictEqual(approved, 2);
  assert.strictEqual(board.state().cards.find((c) => c.id === a1.id).column, 'todo');
  assert.strictEqual(board.state().cards.find((c) => c.id === a2.id).column, 'todo');
  assert.strictEqual(board.state().cards.find((c) => c.id === aDone.id).column, 'done');
  assert.strictEqual(board.state().cards.find((c) => c.id === b1.id).column, 'idea');
  assert.throws(() => board.approvePlan('aaaaaaaa', 'Sen'), /onaylanacak/);

  const rejected = board.rejectPlan('bbbbbbbb', 'Sen');
  assert.strictEqual(rejected, 1);
  assert.strictEqual(board.state().cards.find((c) => c.id === b1.id), undefined);
  assert.strictEqual(board.state().cards.length, 3);
  assert.throws(() => board.rejectPlan('bbbbbbbb', 'Sen'), /reddedilecek/);

  assert.deepStrictEqual(planEvents, [
    { action: 'approve', planId: 'aaaaaaaa', count: 2 },
    { action: 'reject', planId: 'bbbbbbbb', count: 1 },
  ]);
});
