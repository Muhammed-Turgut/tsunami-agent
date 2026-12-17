// Shared files: the human opens files in Tsunami, every agent in the room can read them over MCP and
// propose edits. An edit is only a proposal: it is written to disk after the human clicks "Uygula".
// Pure Node (no Electron) so it can be tested on its own.
//
// Rules
//   - Only files the human opened are visible. Agents cannot open, list or guess other paths.
//   - Secret-looking files (.env, keys, credentials) cannot be opened at all.
//   - Text files up to MAX_BYTES only.
//   - Every proposal carries the hash of the version it was made against; if the file changed since,
//     the proposal is refused (on propose) or cannot be applied (on apply), so no change is lost.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { createHash, randomUUID } = require('crypto');

const MAX_BYTES = 1_000_000;
const SECRET = [
  /(^|\/)\.env(\..*)?$/i,
  /(^|\/)\.git(\/|$)/,
  /\.(pem|key|p12|pfx|keystore|jks|asc|gpg)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /(^|\/)\.(ssh|gnupg|aws|azure|kube|docker)(\/|$)/i,
  /(^|\/)(credentials|secrets?)(\.[a-z]+)?$/i,
  /(^|\/)\.(npmrc|pypirc|netrc|git-credentials)$/i,
];

const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
// The patterns use /, so Windows paths are brought to that form first.
const isSecret = (p, sep = path.sep) => SECRET.some((re) => re.test(p.split(sep).join('/')));

class Workspace extends EventEmitter {
  constructor() {
    super();
    this.files = new Map(); // real path -> { path, name, size, hash, lines }
    this.proposals = new Map(); // id -> proposal
  }

  // ---- files (the human) ----

  open(file) {
    const real = fs.realpathSync(path.resolve(String(file))); // symlinks resolved: the real target is what is shared
    if (isSecret(real)) throw new Error(`gizli dosya paylaşılamaz: ${path.basename(real)}`);
    const st = fs.statSync(real);
    if (!st.isFile()) throw new Error('sadece dosya açılabilir');
    if (st.size > MAX_BYTES) throw new Error(`dosya çok büyük (${Math.round(st.size / 1024)} KB, sınır ${MAX_BYTES / 1000} KB)`);
    const text = fs.readFileSync(real, 'utf8');
    if (text.includes('\u0000')) throw new Error('ikili dosya, metin değil');
    this.files.set(real, this.info(real, text));
    this.changed();
    return this.files.get(real);
  }

  close(file) {
    const f = this.require(file);
    this.files.delete(f.path);
    for (const p of this.proposals.values()) if (p.path === f.path) this.proposals.delete(p.id);
    this.changed();
  }

  info(real, text) {
    return { path: real, name: path.basename(real), size: Buffer.byteLength(text), hash: hashOf(text), lines: text.split('\n').length };
  }

  // A shared file by its path (absolute, or its name when that is unique). Anything else is refused.
  require(file) {
    const want = String(file || '');
    if (this.files.has(want)) return this.files.get(want);
    let real = null;
    try {
      real = fs.realpathSync(path.resolve(want));
    } catch {}
    if (real && this.files.has(real)) return this.files.get(real);
    const byName = [...this.files.values()].filter((f) => f.name === want);
    if (byName.length === 1) return byName[0];
    throw new Error(`paylaşılmamış dosya: ${want}. Sadece kullanıcının Tsunami'de açtığı dosyalar okunabilir (ws_list).`);
  }

  // Reads from disk (the file may have been changed by an editor) and refreshes the stored hash.
  read(file, from = 1, to = Infinity) {
    const f = this.require(file);
    const text = fs.readFileSync(f.path, 'utf8');
    const fresh = this.info(f.path, text);
    if (fresh.hash !== f.hash) {
      this.files.set(f.path, fresh);
      this.changed();
    }
    const all = text.split('\n');
    const a = Math.max(1, Math.floor(from) || 1);
    const b = Math.min(all.length, Number.isFinite(to) ? Math.floor(to) : all.length);
    return { path: f.path, hash: fresh.hash, lines: all.length, from: a, to: b, text: all.slice(a - 1, b).join('\n') };
  }

  // ---- proposals (agents) ----

  proposeEdit(agent, file, oldText, newText, baseHash) {
    const cur = this.current(file, baseHash);
    const count = oldText ? cur.text.split(oldText).length - 1 : 0;
    if (count !== 1) {
      throw new Error(count ? `old_text dosyada ${count} kez geçiyor; benzersiz olacak kadar çevresini ekle` : 'old_text dosyada bulunamadı (ws_read ile güncel hâlini oku)');
    }
    return this.propose(agent, cur, cur.text.replace(oldText, () => newText));
  }

  proposeWrite(agent, file, content, baseHash) {
    const cur = this.current(file, baseHash);
    if (Buffer.byteLength(String(content)) > MAX_BYTES) throw new Error('içerik çok büyük');
    return this.propose(agent, cur, String(content));
  }

  current(file, baseHash) {
    const f = this.require(file);
    const text = fs.readFileSync(f.path, 'utf8');
    const hash = hashOf(text);
    if (!baseHash) throw new Error('base_hash gerekli (ws_read sonucundaki hash)');
    if (baseHash !== hash) throw new Error(`dosya sen okuduktan sonra değişti (şimdiki hash ${hash}); ws_read ile yeniden oku`);
    return { path: f.path, text, hash };
  }

  propose(agent, cur, after) {
    if (after === cur.text) throw new Error('değişiklik yok');
    const { diff, added, removed } = unifiedDiff(cur.text, after);
    const p = {
      id: randomUUID().slice(0, 8),
      agentId: agent.id,
      agent: agent.name,
      client: agent.client,
      path: cur.path,
      name: path.basename(cur.path),
      baseHash: cur.hash,
      after,
      diff,
      added,
      removed,
      ts: Date.now(),
      status: 'pending',
    };
    this.proposals.set(p.id, p);
    this.emit('proposal', p);
    this.changed();
    return p;
  }

  // The human accepted: write only if the file is still the version the proposal was made against.
  apply(id) {
    const p = this.proposals.get(id);
    if (!p) throw new Error('öneri bulunamadı');
    const text = fs.readFileSync(p.path, 'utf8');
    if (hashOf(text) !== p.baseHash) {
      this.proposals.delete(id);
      this.emit('resolved', p, 'stale');
      this.changed();
      throw new Error('dosya öneriden sonra değişti; öneri geçersiz, ajandan yeniden istemelisin');
    }
    fs.writeFileSync(p.path, p.after);
    this.files.set(p.path, this.info(p.path, p.after));
    this.proposals.delete(id);
    // Other pending proposals on this file were made against the old version: they can no longer apply.
    for (const q of [...this.proposals.values()]) {
      if (q.path === p.path) {
        this.proposals.delete(q.id);
        this.emit('resolved', q, 'stale');
      }
    }
    this.emit('resolved', p, 'applied');
    this.changed();
    return p;
  }

  reject(id) {
    const p = this.proposals.get(id);
    if (!p) return;
    this.proposals.delete(id);
    this.emit('resolved', p, 'rejected');
    this.changed();
  }

  state() {
    return {
      files: [...this.files.values()],
      proposals: [...this.proposals.values()].map(({ after, baseHash, ...p }) => p),
    };
  }

  changed() {
    this.emit('change');
  }
}

// ---- unified diff (line based) ----

function unifiedDiff(a, b, context = 3) {
  const A = a.split('\n');
  const B = b.split('\n');
  // Common prefix / suffix first: edits are usually local, so the middle is small.
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const a1 = A.slice(pre, A.length - suf);
  const b1 = B.slice(pre, B.length - suf);

  // ops over the middle: [' ', line] | ['-', line] | ['+', line]
  let ops;
  if (a1.length * b1.length <= 4_000_000) {
    const n = a1.length;
    const m = b1.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a1[i] === b1[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    ops = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a1[i] === b1[j]) ops.push([' ', a1[i++]]), j++;
      else if (L[i + 1][j] >= L[i][j + 1]) ops.push(['-', a1[i++]]);
      else ops.push(['+', b1[j++]]);
    }
    while (i < n) ops.push(['-', a1[i++]]);
    while (j < m) ops.push(['+', b1[j++]]);
  } else {
    ops = [...a1.map((l) => ['-', l]), ...b1.map((l) => ['+', l])]; // too big to align: replace the block
  }
  const all = [...A.slice(0, pre).map((l) => [' ', l]), ...ops, ...A.slice(A.length - suf).map((l) => [' ', l])];

  // Group into hunks with `context` unchanged lines around each change.
  const out = [];
  let added = 0;
  let removed = 0;
  let k = 0;
  let ai = 1;
  let bi = 1;
  const pos = all.map((op) => {
    const p = [ai, bi];
    if (op[0] !== '+') ai++;
    if (op[0] !== '-') bi++;
    return p;
  });
  while (k < all.length) {
    if (all[k][0] === ' ') {
      k++;
      continue;
    }
    let start = Math.max(0, k - context);
    let end = k;
    // extend while the next change is within 2*context unchanged lines
    while (end < all.length) {
      if (all[end][0] !== ' ') {
        end++;
        continue;
      }
      let run = 0;
      while (end + run < all.length && all[end + run][0] === ' ') run++;
      if (end + run >= all.length || run > context * 2) {
        end = Math.min(all.length, end + context);
        break;
      }
      end += run;
    }
    const hunk = all.slice(start, end);
    const aLen = hunk.filter((o) => o[0] !== '+').length;
    const bLen = hunk.filter((o) => o[0] !== '-').length;
    out.push(`@@ -${pos[start][0]},${aLen} +${pos[start][1]},${bLen} @@`);
    for (const [t, l] of hunk) {
      out.push(t + l);
      if (t === '+') added++;
      if (t === '-') removed++;
    }
    k = end;
  }
  return { diff: out.join('\n'), added, removed };
}

module.exports = { Workspace, unifiedDiff, isSecret, hashOf, MAX_BYTES };
