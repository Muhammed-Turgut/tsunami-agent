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

const fold = (s) => String(s ?? '').toLocaleLowerCase('tr');

class Memory {
  constructor(dir) {
    this.file = path.join(dir, 'graph.jsonl');
    this.nodes = new Map();
    this.out = new Map(); // node id -> [{type, to}]
    this.in = new Map(); // node id -> [{type, from}]
    this.refs = new Map(); // room message id -> our node id
    this.aliases = new Map(); // legacy participant id -> canonical participant id
    this.textFold = new Map(); // message id -> folded text
    this.nameFold = new Map(); // participant id -> {name, client}
    this.chatIds = []; // non-system message ids sorted by ts ascending
    this.sessionIds = new Set();
    this.sessionCache = new Map();
    this.edgeCount = 0;

    this.session = `session:${randomUUID().slice(0, 8)}`;
    this.sessionStartedAt = Date.now();
    this.sessionSaved = false; // written lazily on first recorded message so idle restarts create no empty sessions
    this.last = null; // last message id in this session
    this.enabled = true; // off: record() keeps nothing (settings: history)

    fs.mkdirSync(dir, { recursive: true });
    this.load();
  }

  // ---- storage ----

  load() {
    if (!fs.existsSync(this.file)) return;
    const raw = fs.readFileSync(this.file, 'utf8');
    let start = 0;
    let totalLines = 0;
    let dirty = 0;

    while (start < raw.length) {
      let end = raw.indexOf('\n', start);
      if (end === -1) end = raw.length;
      const line = raw.slice(start, end).trim();
      start = end + 1;
      if (!line) continue;
      totalLines++;

      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        dirty++;
        continue; // a line cut short by a crash: skip it
      }

      if (rec.t === 'node') {
        const res = this.indexNode(rec);
        if (res.dirty) dirty++;
      } else if (rec.t === 'edge') {
        const from = this.resolveNodeId(rec.from);
        const to = this.resolveNodeId(rec.to);
        if (from !== rec.from || to !== rec.to) dirty++;
        if (!this.indexEdge({ type: rec.type, from, to })) dirty++;
      } else {
        dirty++;
      }
    }

    dirty += this.cleanupLoadedGraph();
    if (dirty >= 5 || (totalLines > 0 && dirty / totalLines >= 0.2)) {
      this.compact();
    }
  }

  cleanupLoadedGraph() {
    let dirty = 0;

    // Drop dangling edges whose endpoints are missing.
    for (const [from, list] of this.out) {
      if (!this.nodes.has(from)) {
        this.edgeCount -= list.length;
        this.out.delete(from);
        dirty += list.length;
        continue;
      }
      const kept = list.filter((e) => this.nodes.has(e.to));
      if (kept.length !== list.length) {
        const removed = list.length - kept.length;
        this.edgeCount -= removed;
        dirty += removed;
        if (kept.length) this.out.set(from, kept);
        else this.out.delete(from);
      }
    }
    for (const [to, list] of this.in) {
      if (!this.nodes.has(to)) {
        this.in.delete(to);
        continue;
      }
      const kept = list.filter((e) => this.nodes.has(e.from));
      if (kept.length !== list.length) {
        if (kept.length) this.in.set(to, kept);
        else this.in.delete(to);
      }
    }

    // Drop past sessions that never recorded any message.
    for (const sid of [...this.sessionIds]) {
      if (sid !== this.session && this.edgesIn(sid, 'IN').length === 0) {
        this.nodes.delete(sid);
        this.sessionIds.delete(sid);
        dirty++;
      }
    }

    // Drop participants with no messages sent or received.
    for (const [id, n] of this.nodes) {
      if (n.kind !== 'participant') continue;
      if (this.edgesOut(id, 'SENT').length === 0 && this.edgesIn(id, 'TO').length === 0) {
        this.nodes.delete(id);
        this.nameFold.delete(id);
        dirty++;
      }
    }

    this.sessionCache.clear();
    return dirty;
  }

  // Rewrites graph.jsonl atomically without duplicates, aliased participant ids, or empty sessions.
  compact() {
    const tmp = `${this.file}.tmp`;
    try {
      const lines = [];
      for (const n of this.nodes.values()) {
        if (n.kind === 'session' && n.id !== this.session && this.edgesIn(n.id, 'IN').length === 0) continue;
        lines.push(JSON.stringify({ t: 'node', ...n }));
      }
      for (const [from, list] of this.out) {
        if (!this.nodes.has(from)) continue;
        for (const e of list) {
          if (this.nodes.has(e.to)) lines.push(JSON.stringify({ t: 'edge', type: e.type, from, to: e.to }));
        }
      }
      fs.writeFileSync(tmp, lines.length ? lines.join('\n') + '\n' : '');
      if (fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.bak`);
      fs.renameSync(tmp, this.file);
    } catch {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {}
    }
  }

  write(rec) {
    fs.appendFileSync(this.file, JSON.stringify(rec) + '\n');
  }

  participantId(who) {
    if (who.channel === 'user') return 'participant:user';
    if (who.channel === 'system') return 'participant:system';
    if (who.channel === 'agent') {
      const c = fold(who.client || '').trim();
      if (c && c !== 'unknown' && c !== 'other') return `participant:agent:${c}`;
      return `participant:agent:other:${fold(who.name || 'agent').trim()}`;
    }
    return `participant:${who.channel}:${fold(who.client || who.name).trim()}`;
  }

  // Maps legacy "participant:agent:<client>:<name>" ids onto canonical "participant:agent:<client>".
  resolveNodeId(id) {
    if (!id) return null;
    const mapped = this.aliases.get(id);
    if (mapped) return mapped;
    if (id.startsWith('participant:agent:')) {
      const rest = id.slice('participant:agent:'.length);
      const colon = rest.indexOf(':');
      if (colon > 0) {
        const client = rest.slice(0, colon);
        if (client !== 'other' && client !== 'unknown') {
          const canon = `participant:agent:${client}`;
          this.aliases.set(id, canon);
          return canon;
        }
      }
    }
    return id;
  }

  insertChatId(id, ts) {
    const len = this.chatIds.length;
    if (!len || ts >= (this.nodes.get(this.chatIds[len - 1])?.ts ?? 0)) {
      this.chatIds.push(id);
      return;
    }
    let lo = 0;
    let hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.nodes.get(this.chatIds[mid])?.ts ?? 0) <= ts) lo = mid + 1;
      else hi = mid;
    }
    this.chatIds.splice(lo, 0, id);
  }

  indexNode({ t, ...node }) {
    if (!node.id || !node.kind) return { id: null, dirty: true };
    let dirty = false;
    if (node.kind === 'participant') {
      const canonId = this.participantId(node);
      if (node.id !== canonId) {
        this.aliases.set(node.id, canonId);
        node = { ...node, id: canonId };
        dirty = true;
      }
    }

    const prev = this.nodes.get(node.id);
    if (prev) dirty = true;
    const merged = prev ? { ...prev, ...node } : node;
    this.nodes.set(merged.id, merged);

    if (merged.kind === 'participant') {
      this.nameFold.set(merged.id, { name: fold(merged.name), client: fold(merged.client || '') });
      if (prev && (prev.name !== merged.name || prev.client !== merged.client)) this.sessionCache.clear();
    } else if (merged.kind === 'session') {
      this.sessionIds.add(merged.id);
    } else if (merged.kind === 'message') {
      if (merged.ref) this.refs.set(merged.ref, merged.id);
      this.textFold.set(merged.id, fold(merged.text));
      if (!prev && merged.msgKind !== 'system') this.insertChatId(merged.id, merged.ts);
    }
    return { id: merged.id, dirty };
  }

  indexEdge({ type, from, to }) {
    from = this.resolveNodeId(from);
    to = this.resolveNodeId(to);
    if (!type || !from || !to) return false;
    let outList = this.out.get(from);
    if (!outList) {
      outList = [];
      this.out.set(from, outList);
    }
    let inList = this.in.get(to);
    if (!inList) {
      inList = [];
      this.in.set(to, inList);
    }
    // Check on the low-degree side so deduplication stays O(1) even for large sessions/participants.
    const dup =
      type === 'SENT'
        ? inList.some((e) => e.type === type && e.from === from)
        : outList.some((e) => e.type === type && e.to === to);
    if (dup) return false;

    outList.push({ type, to });
    inList.push({ type, from });
    this.edgeCount++;

    if (type === 'IN') this.sessionCache.delete(to);
    else if (type === 'SENT') {
      const m = this.nodes.get(to);
      if (m?.session) this.sessionCache.delete(m.session);
    }
    return true;
  }

  addNode(node) {
    const { id } = this.indexNode(node);
    this.write({ t: 'node', ...this.nodes.get(id) });
    return id;
  }

  addEdge(type, from, to) {
    from = this.resolveNodeId(from);
    to = this.resolveNodeId(to);
    if (!from || !to || !this.nodes.has(from) || !this.nodes.has(to)) return false;
    if (!this.indexEdge({ type, from, to })) return false;
    this.write({ t: 'edge', type, from, to });
    return true;
  }

  ensureSession() {
    if (this.sessionSaved) return this.session;
    this.sessionSaved = true;
    return this.addNode({ id: this.session, kind: 'session', startedAt: this.sessionStartedAt });
  }

  // ---- writing messages ----

  // who: { channel: 'user' | 'agent' | 'web' | 'system', name, client? }
  participant(who) {
    const id = this.participantId(who);
    const known = this.nodes.get(id);
    const nextClient = who.client ?? known?.client ?? null;
    if (!known || known.name !== who.name || known.client !== nextClient) {
      this.addNode({ id, kind: 'participant', channel: who.channel, name: who.name, client: nextClient });
    }
    return id;
  }

  // Records one message. Returns its node id.
  record({ ref = null, channel, kind = 'chat', from, to = [], text, ts = Date.now(), replyToRef = null, relayOfRef = null }) {
    if (!this.enabled) return null;
    if (ref && this.refs.has(ref)) return this.refs.get(ref);

    this.ensureSession();
    const senderId = this.participant(from);
    const recipientIds = [...new Set(to.filter(Boolean).map((r) => this.participant(r)))];

    const id = `message:${randomUUID().slice(0, 8)}`;
    this.addNode({ id, kind: 'message', ref, channel, msgKind: kind, text: String(text), ts, session: this.session });
    this.addEdge('SENT', senderId, id);
    for (const rId of recipientIds) this.addEdge('TO', id, rId);
    this.addEdge('IN', id, this.session);
    if (this.last) this.addEdge('NEXT', this.last, id);
    this.last = id;

    const replyTarget = this.resolveMessage(replyToRef);
    if (replyTarget && replyTarget !== id) this.addEdge('REPLY_TO', id, replyTarget);
    const relayTarget = this.resolveMessage(relayOfRef);
    if (relayTarget && relayTarget !== id) this.addEdge('RELAYED', id, relayTarget);
    return id;
  }

  // Resolves either a graph message id ("message:xxxx") or a short room message ref ("8991bc87").
  resolveMessage(idOrRef) {
    if (!idOrRef) return null;
    if (this.nodes.get(idOrRef)?.kind === 'message') return idOrRef;
    return this.refs.get(idOrRef) ?? null;
  }

  byRef(ref) {
    return this.resolveMessage(ref);
  }

  // ---- reading ----

  edgesOut(id, type) {
    const resolved = this.resolveNodeId(id);
    return (this.out.get(resolved) || []).filter((e) => e.type === type).map((e) => e.to);
  }

  edgesIn(id, type) {
    const resolved = this.resolveNodeId(id);
    return (this.in.get(resolved) || []).filter((e) => e.type === type).map((e) => e.from);
  }

  view(id) {
    const mid = this.resolveMessage(id);
    const n = mid ? this.nodes.get(mid) : null;
    if (!n || n.kind !== 'message') return null;
    const sender = this.nodes.get(this.edgesIn(mid, 'SENT')[0]);
    const recipients = this.edgesOut(mid, 'TO').map((p) => this.nodes.get(p) ?? { name: p, client: null });
    return {
      id: mid,
      ref: n.ref ?? null,
      ts: n.ts,
      channel: n.channel,
      kind: n.msgKind,
      session: n.session,
      from: sender?.name ?? '?',
      fromChannel: sender?.channel ?? null,
      fromClient: sender?.client ?? null,
      to: recipients.map((p) => p.name ?? '?'),
      toClients: recipients.map((p) => p.client).filter(Boolean),
      replyTo: this.edgesOut(mid, 'REPLY_TO')[0] ?? null,
      relayOf: this.edgesOut(mid, 'RELAYED')[0] ?? null,
      text: n.text,
    };
  }

  messagesOf(sessionId) {
    return this.edgesIn(sessionId, 'IN')
      .map((id, idx) => ({ v: this.view(id), idx }))
      .filter((x) => x.v)
      .sort((a, b) => a.v.ts - b.v.ts || a.idx - b.idx)
      .map((x) => x.v);
  }

  summarizeSession(sid) {
    if (this.sessionCache.has(sid)) return this.sessionCache.get(sid);
    const n = this.nodes.get(sid);
    if (!n || n.kind !== 'session') return null;
    const msgs = this.edgesIn(sid, 'IN')
      .map((id) => this.nodes.get(id))
      .filter((m) => m && m.msgKind !== 'system');
    if (!msgs.length) {
      this.sessionCache.set(sid, null);
      return null;
    }
    const people = new Set();
    const clients = new Map();
    let first = null;
    let lastAt = n.startedAt;
    for (const m of msgs) {
      if (!first || m.ts < first.ts) first = m;
      if (m.ts > lastAt) lastAt = m.ts;
      for (const p of this.edgesIn(m.id, 'SENT')) {
        const node = this.nodes.get(p);
        if (node?.name) people.add(node.name);
        if (node && node.channel !== 'user' && node.client) clients.set(node.client, node.name);
      }
      for (const p of this.edgesOut(m.id, 'TO')) {
        const node = this.nodes.get(p);
        if (node && node.channel !== 'user' && node.client && !clients.has(node.client)) clients.set(node.client, node.name);
      }
    }
    const summary = {
      id: n.id,
      startedAt: n.startedAt,
      lastAt,
      count: msgs.length,
      participants: [...people],
      clients: [...clients].map(([client, name]) => ({ client, name })),
      preview: first ? first.text.slice(0, 120) : '',
    };
    this.sessionCache.set(sid, summary);
    return summary;
  }

  sessions() {
    const out = [];
    for (const sid of this.sessionIds) {
      const s = this.summarizeSession(sid);
      if (s) out.push({ ...s, current: sid === this.session });
    }
    return out.sort((a, b) => b.lastAt - a.lastAt);
  }

  participantMatches(pid, needle) {
    const nf = this.nameFold.get(pid);
    if (!nf) return false;
    return nf.name.includes(needle) || (nf.client && nf.client.includes(needle));
  }

  messageInvolves(mid, needle) {
    for (const p of this.edgesIn(mid, 'SENT')) if (this.participantMatches(p, needle)) return true;
    for (const p of this.edgesOut(mid, 'TO')) if (this.participantMatches(p, needle)) return true;
    return false;
  }

  // Case-insensitive text search over all messages, newest first. Optional filter by participant name/client or session.
  search(query, { limit = 50, participant = null, session = null } = {}) {
    const q = fold(query || '').trim();
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];
    const who = participant ? fold(participant).trim().replace(/^@/, '') : null;
    const hits = [];

    for (let i = this.chatIds.length - 1; i >= 0 && hits.length < limit; i--) {
      const id = this.chatIds[i];
      const n = this.nodes.get(id);
      if (!n || n.kind !== 'message' || n.msgKind === 'system') continue;
      if (session && n.session !== session) continue;
      if (who && !this.messageInvolves(id, who)) continue;

      if (terms.length) {
        const tf = this.textFold.get(id) ?? fold(n.text);
        const senderId = this.edgesIn(id, 'SENT')[0];
        let matched = true;
        for (const term of terms) {
          if (term.startsWith('@') && term.length > 1) {
            const handle = term.slice(1);
            if (!tf.includes(term) && !this.messageInvolves(id, handle)) {
              matched = false;
              break;
            }
          } else if (!tf.includes(term) && !(senderId && this.participantMatches(senderId, term))) {
            matched = false;
            break;
          }
        }
        if (!matched) continue;
      }

      const v = this.view(id);
      if (v) hits.push(v);
    }
    return hits;
  }

  // A message with the chain it answers (REPLY_TO / RELAYED upwards) and all downstream replies (chronological).
  thread(idOrRef) {
    const targetId = this.resolveMessage(idOrRef);
    if (!targetId) return { chain: [], replies: [] };

    const up = [];
    let cur = targetId;
    const seen = new Set();
    while (cur && !seen.has(cur) && this.nodes.has(cur)) {
      seen.add(cur);
      const v = this.view(cur);
      if (v) up.unshift(v);
      cur = this.edgesOut(cur, 'REPLY_TO')[0] ?? this.edgesOut(cur, 'RELAYED')[0];
    }

    const replies = [];
    const queue = [targetId];
    while (queue.length) {
      const parent = queue.shift();
      const children = [...this.edgesIn(parent, 'REPLY_TO'), ...this.edgesIn(parent, 'RELAYED')];
      for (const child of children) {
        if (seen.has(child) || !this.nodes.has(child)) continue;
        seen.add(child);
        const v = this.view(child);
        if (v) replies.push(v);
        queue.push(child);
      }
    }
    replies.sort((a, b) => a.ts - b.ts);
    return { chain: up, replies };
  }

  // Detects pure trivial pleasantries ("selam nasılsın", "iyiyim teşekkürler") while never dropping real tasks/questions.
  isPureGreeting(text) {
    const t = String(text || '').trim();
    if (!t || t.length > 90 || t.includes('\n') || t.includes('`') || t.includes('/')) return false;
    const cleaned = fold(t)
      .replace(/@[\p{L}\p{N}_.-]+/gu, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) return true;
    const GREET_WORDS = new Set([
      'selam', 'selamlar', 'slm', 'merhaba', 'merhabalar', 'hoş', 'hos', 'geldin', 'geldiniz', 'buldum', 'bulduk',
      'iyiyim', 'iyi', 'teşekkürler', 'tesekkurler', 'teşekkür', 'tesekkur', 'ederim', 'sağ', 'sag', 'ol', 'olun', 'sağol',
      'nasılsın', 'nasilsin', 'nasılsınız', 'nasilsiniz', 'sen', 'siz', 'ben', 'de', 'da', 'herkese', 'beyler', 'kızlar',
      'tanıştığımıza', 'memnun', 'oldum', 'harikayım', 'odadayım', 'buradayım', 'dinliyorum', 'takipteyim',
      'claude', 'code', 'antigravity', 'anti', 'gravity', 'copilot', 'cli', 'gemini', 'cursor', 'ver',
    ]);
    const words = cleaned.split(' ');
    return words.length <= 10 && words.every((w) => GREET_WORDS.has(w));
  }

  // Clean Markdown summary/transcript of a session for resuming context or exporting (.md).
  // Pass { last: 20 } for recent slice (default), or { last: 0 } / { last: null } / { last: Infinity } for full session.
  contextMarkdown(sessionId, { last = 20 } = {}) {
    if (!sessionId || !this.nodes.has(sessionId)) {
      return { markdown: '', messages: 0, total: 0, chars: 0, tokens: 0 };
    }
    const allChat = this.messagesOf(sessionId).filter((m) => m.kind !== 'system' && String(m.text || '').trim());
    const total = allChat.length;
    if (!total) {
      return { markdown: '', messages: 0, total: 0, chars: 0, tokens: 0 };
    }

    const filtered = allChat.filter((m) => !this.isPureGreeting(m.text));
    const pool = filtered.length ? filtered : allChat;
    const limit = last == null || last <= 0 || !Number.isFinite(last) ? pool.length : Math.floor(last);
    const selected = limit >= pool.length ? pool : pool.slice(-limit);
    const omitted = pool.length - selected.length;

    const info = this.summarizeSession(sessionId);
    const startedAt = info?.startedAt ?? selected[0].ts;
    const dateStr = new Date(startedAt).toLocaleString('tr-TR', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const participants = info?.participants?.length
      ? info.participants.join(', ')
      : [...new Set(allChat.map((m) => m.from))].join(', ');

    const lines = [
      `# Oturum Özeti (${dateStr})`,
      `- **Katılımcılar:** ${participants}`,
      `- **Kapsam:** ${selected.length} / ${total} mesaj${omitted > 0 ? ` (önceki ${omitted} mesaj atlandı)` : ''}`,
    ];

    // If earlier messages were truncated, preserve the user's opening prompt so resumed agents never lose the initial goal.
    if (omitted > 0) {
      const firstUser = pool.find((m) => m.fromChannel === 'user');
      if (firstUser && !selected.some((m) => m.id === firstUser.id)) {
        const snippet = firstUser.text.replace(/\s+/g, ' ').trim().slice(0, 220);
        lines.push(`- **İlk Konu:** ${snippet}${firstUser.text.length > 220 ? '…' : ''}`);
      }
    }
    lines.push('');

    const byId = new Map(allChat.map((m) => [m.id, m]));
    for (const m of selected) {
      const hhmm = new Date(m.ts).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
      const parentId = m.replyTo || m.relayOf;
      const parent = parentId ? byId.get(parentId) ?? this.view(parentId) : null;
      const isReply = Boolean(parentId);

      let who = m.from;
      if ((m.fromChannel === 'user' || m.channel === 'web' || m.kind === 'relay') && m.to.length) {
        who = `${m.from} → ${m.to.join(', ')}`;
      } else if (parent?.from) {
        who = `${m.from} → ${parent.from}`;
      }

      const prefix = isReply ? '↳ ' : '';
      const bodyLines = String(m.text).trim().split('\n');
      if (bodyLines.length === 1) {
        lines.push(`${prefix}**${who}** (${hhmm}): ${bodyLines[0]}`);
      } else {
        lines.push(`${prefix}**${who}** (${hhmm}):`);
        for (const bl of bodyLines) lines.push(bl);
      }
      lines.push('');
    }

    const markdown = lines.join('\n').trimEnd() + '\n';
    const chars = markdown.length;
    return {
      markdown,
      messages: selected.length,
      total,
      chars,
      tokens: Math.ceil(chars / 4),
    };
  }

  // Starts a fresh session (the "+" new chat); written lazily like the first one.
  newSession() {
    this.session = `session:${randomUUID().slice(0, 8)}`;
    this.sessionStartedAt = Date.now();
    this.sessionSaved = false;
    this.last = null;
    return this.session;
  }

  // Continues recording new messages into an existing session instead of splitting into a new session node.
  resumeSession(sessionId) {
    if (!sessionId || this.nodes.get(sessionId)?.kind !== 'session') return false;
    this.session = sessionId;
    this.sessionSaved = true;
    const msgs = this.messagesOf(sessionId);
    this.last = msgs.length ? msgs[msgs.length - 1].id : null;
    this.sessionCache.delete(sessionId);
    return true;
  }

  // Deletes a session with all its messages, then rewrites graph.jsonl without them.
  // Deleting the current session starts a fresh one. Returns false if no such session.
  deleteSession(sessionId) {
    if (this.nodes.get(sessionId)?.kind !== 'session') return false;
    const msgIds = new Set(this.edgesIn(sessionId, 'IN'));
    for (const id of msgIds) {
      const m = this.nodes.get(id);
      if (m?.ref) this.refs.delete(m.ref);
      this.textFold.delete(id);
      this.nodes.delete(id);
    }
    this.chatIds = this.chatIds.filter((id) => !msgIds.has(id));
    this.nodes.delete(sessionId);
    this.sessionIds.delete(sessionId);
    if (sessionId === this.session) this.newSession();
    else if (msgIds.has(this.last)) this.last = null;
    this.cleanupLoadedGraph(); // drops the edges and participants left without messages
    this.compact();
    // compact() keeps the previous file as .bak; replace it so the deleted chat is not left there.
    try {
      if (fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.bak`);
    } catch {}
    return true;
  }

  stats() {
    let participants = 0;
    let activeSessions = 0;
    for (const n of this.nodes.values()) {
      if (n.kind === 'participant') participants++;
    }
    for (const sid of this.sessionIds) {
      if (this.summarizeSession(sid)) activeSessions++;
    }
    return {
      file: this.file,
      messages: this.chatIds.length,
      participants,
      sessions: activeSessions,
      edges: this.edgeCount,
    };
  }
}

module.exports = { Memory };
