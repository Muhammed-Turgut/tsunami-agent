// Token usage per agent app. Pure Node (no Electron) so it can be tested on its own.
//
// Two sources:
//   - Claude Code: read from its own transcripts (~/.claude/projects/*/*.jsonl). Exact, and covers
//     every Claude Code session on this machine, not only the one in the room.
//   - Antigravity: read from its transcripts (~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl).
//   - Every other agent: reports its own numbers in room_turn's "usage" field (cumulative for its session).
//     The difference to its previous report is stored as an event in usage.jsonl, so totals survive restarts.
//
// "total" counts input + cache writes + output. Cache reads are listed apart: they are far cheaper and
// most plans do not count them the same way.
const fs = require('fs');
const os = require('os');
const path = require('path');

const CLAUDE_DIR = path.join(os.homedir(), '.claude', 'projects');
const ANTIGRAVITY_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const MONTH_MS = 31 * 24 * 3600_000;
const WINDOWS = ['5h', 'day', 'week', 'month'];

// Start of a usage window, in ms.
function windowStart(win, now = Date.now()) {
  if (win === '5h') return now - 5 * 3600_000;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (win === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
  if (win === 'month') d.setDate(1);
  return d.getTime();
}

const num = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Math.round(Number(x)) : 0);

class Usage {
  constructor(dir, { claudeDir = CLAUDE_DIR, antigravityDir = ANTIGRAVITY_DIR } = {}) {
    this.file = path.join(dir, 'usage.jsonl');
    this.claudeDir = claudeDir;
    this.antigravityDir = antigravityDir;
    this.events = []; // {ts, client, input, output, cacheRead, model}
    this.last = new Map(); // agent id -> last cumulative report
    this.files = new Map(); // transcript path -> {offset, tail}
    this.transcripts = new Map(); // key -> {client, ts, input, output, cacheRead, model}
    this.startedAt = Date.now();
    fs.mkdirSync(dir, { recursive: true });
    this.load();
  }

  load() {
    if (!fs.existsSync(this.file)) return;
    const since = Date.now() - MONTH_MS;
    for (const line of fs.readFileSync(this.file, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const e = JSON.parse(line);
        if (e.ts >= since) this.events.push(e);
      } catch {}
    }
  }

  // An agent's own report: cumulative numbers for its session. Returns the stored delta, or null.
  report(agent, usage) {
    if (!usage || typeof usage !== 'object' || TRANSCRIPT_CLIENTS.includes(agent.client)) return null; // read from transcripts
    const now = {
      input: num(usage.input_tokens),
      output: num(usage.output_tokens),
      cacheRead: num(usage.cache_read_tokens),
      total: num(usage.total_tokens),
    };
    if (!now.input && !now.output && now.total) now.input = now.total; // only a total was given
    const prev = this.last.get(agent.id) || { input: 0, output: 0, cacheRead: 0 };
    this.last.set(agent.id, now);
    // A smaller number than before means the agent restarted its count: take the new value as the delta.
    const delta = (k) => (now[k] >= prev[k] ? now[k] - prev[k] : now[k]);
    const e = {
      ts: Date.now(),
      client: agent.client,
      input: delta('input'),
      output: delta('output'),
      cacheRead: delta('cacheRead'),
      model: usage.model ? String(usage.model).slice(0, 60) : null,
    };
    if (!e.input && !e.output && !e.cacheRead) return null;
    this.events.push(e);
    fs.appendFileSync(this.file, JSON.stringify(e) + '\n');
    return e;
  }

  // Calls onLine for every complete line appended to file since the last call.
  readNew(file, onLine) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      return;
    }
    if (st.mtimeMs < Date.now() - MONTH_MS) return;
    const seen = this.files.get(file) || { offset: 0, tail: '' };
    if (st.size < seen.offset) Object.assign(seen, { offset: 0, tail: '' }); // file was rewritten
    if (st.size === seen.offset) return;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(st.size - seen.offset);
    fs.readSync(fd, buf, 0, buf.length, seen.offset);
    fs.closeSync(fd);
    seen.offset = st.size;
    const lines = (seen.tail + buf.toString('utf8')).split('\n');
    seen.tail = lines.pop();
    this.files.set(file, seen);
    for (const line of lines) {
      try {
        onLine(line, st);
      } catch {}
    }
  }

  // Claude Code: ~/.claude/projects/<project>/<session>.jsonl, one reply = several lines with the same message id.
  scanClaude() {
    for (const file of listFiles(this.claudeDir, (dir) => readdir(dir).filter((n) => n.endsWith('.jsonl')).map((n) => path.join(dir, n)))) {
      this.readNew(file, (line, st) => {
        if (!line.includes('"usage"')) return;
        const rec = JSON.parse(line);
        const m = rec.message;
        const u = m?.usage;
        if (!u || !m.id) return;
        this.transcripts.set(`cc:${m.id}`, {
          client: 'claude-code',
          ts: Date.parse(rec.timestamp) || st.mtimeMs,
          input: num(u.input_tokens) + num(u.cache_creation_input_tokens),
          output: num(u.output_tokens),
          cacheRead: num(u.cache_read_input_tokens),
          model: m.model || null,
        });
      });
    }
  }

  // Antigravity: ~/.gemini/antigravity/brain/<conversation>/.system_generated/logs/transcript.jsonl,
  // one PLANNER_RESPONSE line per model step.
  scanAntigravity() {
    const logOf = (dir) => [path.join(dir, '.system_generated', 'logs', 'transcript.jsonl')];
    for (const file of listFiles(this.antigravityDir, logOf)) {
      this.readNew(file, (line, st) => {
        if (!line.includes('PLANNER_RESPONSE')) return;
        const r = JSON.parse(line);
        if (r.type !== 'PLANNER_RESPONSE') return;
        this.transcripts.set(`ag:${file}:${r.step_index}`, {
          client: 'antigravity',
          ts: Date.parse(r.created_at) || st.mtimeMs,
          input: num(r.input_tokens),
          output: num(r.output_tokens),
          cacheRead: num(r.cache_read_tokens),
          model: r.model || null,
        });
      });
    }
  }

  // { client: { session, '5h', day, week, month: {input, output, cacheRead, total}, model, lastTs } }
  summary(now = Date.now()) {
    this.scanClaude();
    this.scanAntigravity();
    const out = {};
    const add = (client, e) => {
      const c = (out[client] ||= { model: null, lastTs: 0, session: zero(), ...Object.fromEntries(WINDOWS.map((w) => [w, zero()])) });
      const starts = { session: this.startedAt, ...Object.fromEntries(WINDOWS.map((w) => [w, windowStart(w, now)])) };
      for (const [k, start] of Object.entries(starts)) {
        if (e.ts < start) continue;
        c[k].input += e.input;
        c[k].output += e.output;
        c[k].cacheRead += e.cacheRead;
        c[k].total += e.input + e.output;
      }
      if (e.ts >= c.lastTs) {
        c.lastTs = e.ts;
        if (e.model) c.model = e.model;
      }
    };
    for (const e of this.events) add(e.client, e);
    for (const e of this.transcripts.values()) add(e.client, e);
    return out;
  }
}

// Apps whose numbers come from their own transcripts; their self-reports are ignored so nothing is counted twice.
const TRANSCRIPT_CLIENTS = ['claude-code', 'antigravity'];

const readdir = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};
// Files given by filesOf(subdir) for every subdirectory of root.
function listFiles(root, filesOf) {
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }
  return dirs.flatMap((d) => filesOf(path.join(root, d.name)));
}

const zero = () => ({ input: 0, output: 0, cacheRead: 0, total: 0 });

module.exports = { Usage, WINDOWS, windowStart };
