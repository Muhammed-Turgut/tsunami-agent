// Message history as a graph, kept on disk. Pure Node (no Electron) so it can be tested on its own.
//
// Nodes
//   session      one run of the app (id, startedAt)
//   participant  who speaks: the user, a coding agent (client + name), a web site (web + site id). Stable across runs.
//   message      one message (text, ts, channel: 'room' | 'web', kind: 'chat' | 'system' | 'relay')
// Edges
//   SENT         participant -> message
//   TO           message -> participant (each recipient)
//   IN           message -> session
//   NEXT         message -> message (order inside a session)
//   REPLY_TO     message -> message
//   RELAYED      message -> message (web relay: the forwarded copy -> the original reply)
//
// Storage: append-only JSON lines (graph.jsonl). Every line is {t:'node', ...} or {t:'edge', ...}.
// The whole file is loaded into memory at start; writes are appended one line at a time.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const fold = (s) => String(s).toLocaleLowerCase('tr');

class Memory {
  constructor(dir) {
    this.file = path.join(dir, 'graph.jsonl');
    this.nodes = new Map();
    this.out = new Map(); // node id -> [{type, to}]
    this.in = new Map(); // node id -> [{type, from}]
    this.refs = new Map(); // room message id -> our node id
    fs.mkdirSync(dir, { recursive: true });
    this.load();
    this.session = this.addNode({ id: `session:${randomUUID().slice(0, 8)}`, kind: 'session', startedAt: Date.now() });
    this.last = null; // last message id in this session
    this.enabled = true; // off: record() keeps nothing (settings: history)
  }

  // ---- storage ----

  load() {
    if (!fs.existsSync(this.file)) return;
    const lines = fs.readFileSync(this.file, 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue; // a line cut short by a crash: skip it
      }
      if (rec.t === 'node') this.indexNode(rec);
      else if (rec.t === 'edge') this.indexEdge(rec);
    }
  }

  write(rec) {
    fs.appendFileSync(this.file, JSON.stringify(rec) + '\n');
  }

  indexNode({ t, ...node }) {
    this.nodes.set(node.id, { ...this.nodes.get(node.id), ...node });
    if (node.kind === 'message' && node.ref) this.refs.set(node.ref, node.id);
  }

  indexEdge({ type, from, to }) {
    if (!this.out.has(from)) this.out.set(from, []);
    if (!this.in.has(to)) this.in.set(to, []);
    this.out.get(from).push({ type, to });
    this.in.get(to).push({ type, from });
  }

  addNode(node) {
    this.indexNode(node);
    this.write({ t: 'node', ...node });
    return node.id;
  }

  addEdge(type, from, to) {
    if (!from || !to) return;
    this.indexEdge({ type, from, to });
    this.write({ t: 'edge', type, from, to });
  }

  // ---- writing messages ----

  // who: { channel: 'user' | 'agent' | 'web' | 'system', name, client? }
  participant(who) {
    const id =
      who.channel === 'user' ? 'participant:user'
      : who.channel === 'system' ? 'participant:system'
      : `participant:${who.channel}:${fold(who.client || who.name)}${who.channel === 'agent' ? ':' + fold(who.name) : ''}`;
    const known = this.nodes.get(id);
    if (!known || known.name !== who.name) {
      this.addNode({ id, kind: 'participant', channel: who.channel, name: who.name, client: who.client ?? null });
    }
    return id;
  }

  // Records one message. Returns its node id.
  record({ ref = null, channel, kind = 'chat', from, to = [], text, ts = Date.now(), replyToRef = null, relayOfRef = null }) {
    if (!this.enabled) return null;
    const id = `message:${randomUUID().slice(0, 8)}`;
    this.addNode({ id, kind: 'message', ref, channel, msgKind: kind, text: String(text), ts, session: this.session });
    this.addEdge('SENT', this.participant(from), id);
    for (const r of to) this.addEdge('TO', id, this.participant(r));
    this.addEdge('IN', id, this.session);
    if (this.last) this.addEdge('NEXT', this.last, id);
    this.last = id;
    if (replyToRef) this.addEdge('REPLY_TO', id, this.byRef(replyToRef));
    if (relayOfRef) this.addEdge('RELAYED', id, relayOfRef);
    return id;
  }

  // Room messages carry their own short id; find our node for it (newest first).
  byRef(ref) {
    return this.refs.get(ref) ?? null;
  }

  // ---- reading ----

  edgesOut(id, type) {
    return (this.out.get(id) || []).filter((e) => e.type === type).map((e) => e.to);
  }

  edgesIn(id, type) {
    return (this.in.get(id) || []).filter((e) => e.type === type).map((e) => e.from);
  }

  view(id) {
    const n = this.nodes.get(id);
    const sender = this.nodes.get(this.edgesIn(id, 'SENT')[0]);
    return {
      id,
      ts: n.ts,
      channel: n.channel,
      kind: n.msgKind,
      session: n.session,
      from: sender?.name ?? '?',
      fromChannel: sender?.channel ?? null,
      fromClient: sender?.client ?? null,
      to: this.edgesOut(id, 'TO').map((p) => this.nodes.get(p)?.name ?? p),
      replyTo: this.edgesOut(id, 'REPLY_TO')[0] ?? null,
      relayOf: this.edgesOut(id, 'RELAYED')[0] ?? null,
      text: n.text,
    };
  }

  messagesOf(sessionId) {
    return this.edgesIn(sessionId, 'IN')
      .map((id) => this.view(id))
      .sort((a, b) => a.ts - b.ts);
  }

  sessions() {
    const out = [];
    for (const n of this.nodes.values()) {
      if (n.kind !== 'session') continue;
      const msgs = this.edgesIn(n.id, 'IN').map((id) => this.nodes.get(id)).filter((m) => m.msgKind !== 'system');
      if (!msgs.length) continue;
      const people = new Set();
      const clients = new Map();
      for (const m of msgs) {
        for (const p of this.edgesIn(m.id, 'SENT')) {
          const node = this.nodes.get(p);
          people.add(node?.name);
          if (node && node.channel !== 'user' && node.client) clients.set(node.client, node.name);
        }
      }
      const first = msgs.reduce((a, m) => (!a || m.ts < a.ts ? m : a), null);
      out.push({
        id: n.id,
        startedAt: n.startedAt,
        lastAt: msgs.reduce((t, m) => Math.max(t, m.ts), n.startedAt),
        count: msgs.length,
        participants: [...people].filter(Boolean),
        clients: [...clients].map(([client, name]) => ({ client, name })),
        preview: first ? first.text.slice(0, 120) : '',
        current: n.id === this.session,
      });
    }
    return out.sort((a, b) => b.lastAt - a.lastAt);
  }

  // Case-insensitive text search over all messages, newest first. Optional filter by participant name.
  search(query, { limit = 50, participant = null } = {}) {
    const q = fold(query || '').trim();
    const who = participant ? fold(participant) : null;
    const hits = [];
    for (const n of this.nodes.values()) {
      if (n.kind !== 'message' || n.msgKind === 'system') continue;
      if (q && !fold(n.text).includes(q)) continue;
      const v = this.view(n.id);
      if (who && !fold(v.from).includes(who) && !v.to.some((t) => fold(t).includes(who))) continue;
      hits.push(v);
    }
    return hits.sort((a, b) => b.ts - a.ts).slice(0, limit);
  }

  // A message with the chain it answers (REPLY_TO / RELAYED upwards) and the messages that answer it.
  thread(id) {
    const up = [];
    let cur = id;
    const seen = new Set();
    while (cur && !seen.has(cur) && this.nodes.has(cur)) {
      seen.add(cur);
      up.unshift(this.view(cur));
      cur = this.edgesOut(cur, 'REPLY_TO')[0] ?? this.edgesOut(cur, 'RELAYED')[0];
    }
    const replies = [...this.edgesIn(id, 'REPLY_TO'), ...this.edgesIn(id, 'RELAYED')].map((r) => this.view(r));
    return { chain: up, replies };
  }

  stats() {
    let messages = 0, participants = 0, sessions = 0, edges = 0;
    for (const n of this.nodes.values()) {
      if (n.kind === 'message') messages++;
      else if (n.kind === 'participant') participants++;
      else if (n.kind === 'session') sessions++;
    }
    for (const list of this.out.values()) edges += list.length;
    return { file: this.file, messages, participants, sessions, edges };
  }
}

module.exports = { Memory };
