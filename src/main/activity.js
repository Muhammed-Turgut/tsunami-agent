// Which files each agent is working on right now, read from the agent apps' own transcripts.
// Pure Node (no Electron) so it can be tested on its own.
//
//   - Claude Code: ~/.claude/projects/<project>/<session>.jsonl, tool_use blocks (Read, Edit, Write, ...)
//     with input.file_path; every line also carries the session's working folder (cwd).
//   - Antigravity: ~/.gemini/antigravity/brain/<conversation>/.system_generated/logs/transcript.jsonl,
//     tool_calls (read_file, edit_file, write_file) whose args are JSON-encoded strings.
//
// The transcripts cover every session on this machine, not only the agents in the room, so each
// recently active session is listed on its own, labeled by its project folder.
const fs = require('fs');
const os = require('os');
const path = require('path');

const CLAUDE_DIR = path.join(os.homedir(), '.claude', 'projects');
const ANTIGRAVITY_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const ACTIVE_MS = 30 * 60_000; // a session with no file activity for this long is not shown
const FIRST_READ_BYTES = 2 * 1024 * 1024; // a transcript seen for the first time is read from its last 2 MB
const FILES_PER_SESSION = 8;
const MAX_SESSIONS = 8;

// Tool name -> what it did to the file.
const CLAUDE_TOOLS = { Read: 'read', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', Write: 'write' };
const ANTIGRAVITY_TOOLS = { read_file: 'read', view_file: 'read', edit_file: 'edit', replace_file_content: 'edit', write_file: 'write', create_file: 'write' };
// The agent apps' own working files (tool outputs, screenshots) are not the user's project.
const INTERNAL = [path.join(os.homedir(), '.gemini') + path.sep, path.join(os.homedir(), '.claude') + path.sep];
const RANK = { read: 0, edit: 1, write: 2 }; // the strongest action within one turn is kept

// Antigravity stores each argument as a JSON string ("\"/home/...\""); plain strings are taken as they are.
function unquote(v) {
  if (typeof v !== 'string') return null;
  if (v.startsWith('"')) {
    try {
      return String(JSON.parse(v));
    } catch {}
  }
  return v;
}

class Activity {
  constructor({ claudeDir = CLAUDE_DIR, antigravityDir = ANTIGRAVITY_DIR, activeMs = ACTIVE_MS } = {}) {
    this.claudeDir = claudeDir;
    this.antigravityDir = antigravityDir;
    this.activeMs = activeMs;
    this.offsets = new Map(); // transcript path -> { offset, tail }
    this.sessions = new Map(); // key -> { key, client, session, project, lastTs, files: Map(path -> {path, action, ts}) }
  }

  // Calls onLine for every complete line appended since the last call. Old transcripts are skipped.
  readNew(file, onLine, now) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      return;
    }
    if (st.mtimeMs < now - this.activeMs && !this.offsets.has(file)) return;
    let seen = this.offsets.get(file);
    if (!seen) {
      // First look: only the end matters; the partial first line is dropped.
      const start = Math.max(0, st.size - FIRST_READ_BYTES);
      seen = { offset: start, tail: '', skipFirst: start > 0 };
      this.offsets.set(file, seen);
    }
    if (st.size < seen.offset) Object.assign(seen, { offset: 0, tail: '', skipFirst: false }); // rewritten
    if (st.size === seen.offset) return;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(st.size - seen.offset);
    fs.readSync(fd, buf, 0, buf.length, seen.offset);
    fs.closeSync(fd);
    seen.offset = st.size;
    const lines = (seen.tail + buf.toString('utf8')).split('\n');
    seen.tail = lines.pop();
    if (seen.skipFirst) {
      lines.shift();
      seen.skipFirst = false;
    }
    for (const line of lines) {
      if (!line) continue;
      try {
        onLine(JSON.parse(line), st);
      } catch {}
    }
  }

  touch(key, base, file, action, ts) {
    if (!file || !path.isAbsolute(file) || INTERNAL.some((d) => file.startsWith(d))) return;
    const s = this.sessions.get(key) || { key, ...base, lastTs: 0, files: new Map() };
    if (base.project && !s.project) s.project = base.project;
    const prev = s.files.get(file);
    // Reading a file right after editing it should still show "edited".
    const keep = prev && ts - prev.ts < 60_000 && RANK[prev.action] > RANK[action];
    s.files.set(file, { path: file, action: keep ? prev.action : action, ts: Math.max(ts, prev?.ts || 0) });
    s.lastTs = Math.max(s.lastTs, ts);
    if (s.files.size > FILES_PER_SESSION * 3) {
      const old = [...s.files.values()].sort((a, b) => a.ts - b.ts).slice(0, s.files.size - FILES_PER_SESSION);
      for (const f of old) s.files.delete(f.path);
    }
    this.sessions.set(key, s);
  }

  scanClaude(now) {
    for (const file of listFiles(this.claudeDir, (dir) => readdir(dir).filter((n) => n.endsWith('.jsonl')).map((n) => path.join(dir, n)))) {
      const session = path.basename(file, '.jsonl');
      this.readNew(
        file,
        (rec, st) => {
          const content = rec.message?.content;
          if (rec.type !== 'assistant' || !Array.isArray(content)) return;
          const ts = Date.parse(rec.timestamp) || st.mtimeMs;
          for (const c of content) {
            const action = c?.type === 'tool_use' && CLAUDE_TOOLS[c.name];
            if (!action) continue;
            const target = c.input?.file_path || c.input?.notebook_path;
            this.touch(`cc:${session}`, { client: 'claude-code', session, project: rec.cwd || null }, target, action, ts);
          }
        },
        now,
      );
    }
  }

  scanAntigravity(now) {
    const logOf = (dir) => [path.join(dir, '.system_generated', 'logs', 'transcript.jsonl')];
    for (const file of listFiles(this.antigravityDir, logOf)) {
      const session = path.basename(path.dirname(path.dirname(path.dirname(file))));
      this.readNew(
        file,
        (rec, st) => {
          if (!Array.isArray(rec.tool_calls)) return;
          const ts = Date.parse(rec.created_at) || st.mtimeMs;
          for (const tc of rec.tool_calls) {
            const action = ANTIGRAVITY_TOOLS[tc?.name];
            if (!action) continue;
            const a = tc.args || {};
            const target = unquote(a.Path ?? a.AbsolutePath ?? a.TargetFile ?? a.FilePath);
            this.touch(`ag:${session}`, { client: 'antigravity', session, project: null }, target, action, ts);
          }
        },
        now,
      );
    }
  }

  // [{ key, client, session, project, lastTs, files: [{path, action, ts}] }], most recent first.
  summary(now = Date.now()) {
    this.scanClaude(now);
    this.scanAntigravity(now);
    const out = [];
    for (const [key, s] of this.sessions) {
      if (s.lastTs < now - this.activeMs) {
        this.sessions.delete(key);
        continue;
      }
      const files = [...s.files.values()].sort((a, b) => b.ts - a.ts).slice(0, FILES_PER_SESSION);
      // Antigravity has no working folder: the folder the latest files share stands in for it.
      const project = s.project || commonDir(files.map((f) => f.path));
      out.push({ key, client: s.client, session: s.session, project, lastTs: s.lastTs, files });
    }
    return out.sort((a, b) => b.lastTs - a.lastTs).slice(0, MAX_SESSIONS);
  }
}

function commonDir(paths) {
  if (!paths.length) return null;
  let parts = path.dirname(paths[0]).split(path.sep);
  for (const p of paths.slice(1)) {
    const q = path.dirname(p).split(path.sep);
    let i = 0;
    while (i < parts.length && parts[i] === q[i]) i++;
    parts = parts.slice(0, i);
  }
  const dir = parts.join(path.sep);
  return dir && dir !== os.homedir() && dir !== path.sep ? dir : null;
}

const readdir = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

function listFiles(root, filesOf) {
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }
  return dirs.flatMap((d) => filesOf(path.join(root, d.name)));
}

module.exports = { Activity, unquote, commonDir };
