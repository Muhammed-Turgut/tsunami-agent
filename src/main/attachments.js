// Files attached to room messages (images, PDFs, office documents, text). Pure Node (no Electron).
//
// A copy of each file is kept in <dir>/<id>/<name>, with meta.json beside it. Agents see only the name and id
// in the message; they fetch the content with room_attachment when they need it:
//   image -> the picture itself
//   PDF   -> text (pdftotext), office files -> Markdown (markitdown), when those tools are installed
//   text  -> the text
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { randomUUID } = require('crypto');
const { pythonEnv } = require('./platform');

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_TEXT = 200_000; // characters handed to an agent at once

const EXT = {
  image: { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' },
  doc: {
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    epub: 'application/epub+zip',
  },
  // SVG is XML text: agents read it as text (MCP images are raster), the app previews it as a picture.
  text: Object.assign(Object.fromEntries(
    'txt md markdown csv tsv json jsonl yaml yml xml html htm css js mjs cjs ts tsx jsx py rb go rs java kt swift c h cpp hpp cs php sh sql toml ini log dart vue svelte'
      .split(' ')
      .map((e) => [e, 'text/plain']),
  ), { svg: 'image/svg+xml' }),
};

function kindOf(name) {
  const ext = path.extname(name).slice(1).toLowerCase();
  for (const [kind, map] of Object.entries(EXT)) if (map[ext]) return { kind, mime: map[ext] };
  return { kind: 'other', mime: 'application/octet-stream' };
}

const safeName = (n) => path.basename(String(n || 'dosya')).replace(/[^\p{L}\p{N}_.\- ]+/gu, '_').slice(0, 120) || 'dosya';

function run(cmd, args) {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, timeout: 60_000, env: pythonEnv(), windowsHide: true }, (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim().slice(0, 300))) : resolve(stdout))),
  );
}

class Attachments {
  constructor(dir) {
    this.dir = dir;
    this.meta = new Map(); // id -> { id, name, mime, size, kind, file, ts }
    fs.mkdirSync(dir, { recursive: true });
    for (const id of fs.readdirSync(dir)) {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(dir, id, 'meta.json'), 'utf8'));
        this.meta.set(m.id, m);
      } catch {}
    }
  }

  // From a path on disk, or from bytes (a pasted image has no path).
  add({ path: src, name, data }) {
    let buf;
    if (src) {
      const st = fs.statSync(src);
      if (!st.isFile()) throw new Error('sadece dosya eklenebilir');
      if (st.size > MAX_BYTES) throw new Error(`dosya çok büyük (sınır ${MAX_BYTES / 1024 / 1024} MB)`);
      buf = fs.readFileSync(src);
      name = name || path.basename(src);
    } else {
      buf = Buffer.from(data);
      if (buf.length > MAX_BYTES) throw new Error(`dosya çok büyük (sınır ${MAX_BYTES / 1024 / 1024} MB)`);
    }
    const id = randomUUID().slice(0, 8);
    const clean = safeName(name || `yapistirilan-${id}.png`);
    const dir = path.join(this.dir, id);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, clean);
    fs.writeFileSync(file, buf);
    const m = { id, name: clean, size: buf.length, ...kindOf(clean), file, ts: Date.now() };
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(m));
    this.meta.set(id, m);
    return this.public(m);
  }

  get(id) {
    const m = this.meta.get(String(id));
    if (!m) throw new Error(`bilinmeyen ek: ${id}`);
    return m;
  }

  public({ id, name, mime, size, kind }) {
    return { id, name, mime, size, kind };
  }

  // Small data URL for the app's own previews (images only).
  preview(id) {
    const m = this.get(id);
    if (m.kind !== 'image' && m.mime !== 'image/svg+xml') return null;
    return `data:${m.mime};base64,${fs.readFileSync(m.file).toString('base64')}`;
  }

  // What an agent gets: { kind: 'image', data, mime } or { kind: 'text', text, truncated }.
  async content(id) {
    const m = this.get(id);
    if (m.kind === 'image') return { kind: 'image', name: m.name, mime: m.mime, data: fs.readFileSync(m.file).toString('base64') };
    let text;
    if (m.kind === 'text') text = fs.readFileSync(m.file, 'utf8');
    else text = await this.convert(m);
    const truncated = text.length > MAX_TEXT;
    return { kind: 'text', name: m.name, text: truncated ? text.slice(0, MAX_TEXT) : text, truncated, chars: text.length };
  }

  // Document -> text, cached next to the file.
  async convert(m) {
    const cache = path.join(path.dirname(m.file), 'content.md');
    if (fs.existsSync(cache)) return fs.readFileSync(cache, 'utf8');
    const ext = path.extname(m.name).slice(1).toLowerCase();
    const tries = [];
    if (ext === 'pdf') tries.push(['pdftotext', ['-layout', '-enc', 'UTF-8', m.file, '-']]);
    tries.push(['markitdown', [m.file]]);
    const errors = [];
    for (const [cmd, args] of tries) {
      try {
        const out = await run(cmd, args);
        if (out.trim()) {
          fs.writeFileSync(cache, out);
          return out;
        }
      } catch (e) {
        errors.push(`${cmd}: ${e.message.includes('ENOENT') ? 'kurulu değil' : e.message}`);
      }
    }
    throw new Error(`${m.name} metne çevrilemedi (${errors.join('; ')}). Office dosyaları için: pip install 'markitdown[all]'`);
  }
}

module.exports = { Attachments, kindOf, MAX_BYTES };
