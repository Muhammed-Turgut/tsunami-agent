// Puts what the packaged app needs for dictation into vendor/whisper (not in git): the whisper.cpp server,
// the Turkish-capable model and, for Windows, the Microsoft C++ runtime a clean Windows may lack.
// Usage: node scripts/fetch-whisper.js linux|win. Every download is checked against a fixed sha256.
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(__dirname, '..', 'vendor', 'whisper');
const RELEASE = 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2';
const MODEL = {
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
  sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
};
const SETS = {
  linux: [
    {
      url: `${RELEASE}/whisper-bin-ubuntu-x64.tar.gz`,
      sha256: '46811a3ecf584307480a220b9ef5ff81b7b22dc41577cbc274ce3afc61f753b1',
      // The sonames, not the versioned files: the links are copied as plain files.
      want: /^(whisper-server|LICENSE|libwhisper\.so\.1|libggml\.so\.0|libggml-base\.so\.0|libggml-cpu-\w+\.so)$/,
      count: 19,
    },
  ],
  win: [
    {
      url: `${RELEASE}/whisper-bin-x64.zip`,
      sha256: '49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a',
      want: /^(whisper-server\.exe|whisper\.dll|ggml\.dll|ggml-base\.dll|ggml-cpu-\w+\.dll)$/,
      count: 13,
    },
    {
      // Microsoft's redistributable DLLs, repackaged on PyPI (a wheel is a zip).
      url: 'https://files.pythonhosted.org/packages/98/33/be9ef68901200813fc174a06758b4ae48ca4eb58fa783280dd879d5fd048/msvc_runtime-14.51.36231-cp312-cp312-win_amd64.whl',
      sha256: '89f70d1a37bb64164cdb09d02dd82d6b1400e1310be2995b4ed5a9f23efe2222',
      want: /^(msvcp140|vcruntime140|vcruntime140_1|vcomp140)\.dll$/i,
      count: 4,
    },
  ],
};

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

async function download({ url, sha256: want }) {
  console.log(`indiriliyor: ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (sha256(data) !== want) throw new Error(`${url}: sha256 tutmuyor`);
  return data;
}

function extract(data, url, to) {
  const file = path.join(to, 'archive');
  fs.writeFileSync(file, data);
  // Windows' own tar reads zip files; GNU tar on Linux does not.
  if (!url.endsWith('.tar.gz') && process.platform !== 'win32') execFileSync('unzip', ['-q', file, '-d', to]);
  else execFileSync('tar', ['-xf', file, '-C', to]);
  fs.rmSync(file);
}

async function main(platform) {
  const set = SETS[platform];
  if (!set) throw new Error('kullanım: node scripts/fetch-whisper.js linux|win');

  const model = path.join(DIR, 'model', path.basename(MODEL.url));
  if (!fs.existsSync(model) || sha256(fs.readFileSync(model)) !== MODEL.sha256) {
    const data = await download(MODEL);
    fs.mkdirSync(path.dirname(model), { recursive: true });
    fs.writeFileSync(model, data);
  }

  const out = path.join(DIR, platform);
  const stamp = path.join(DIR, `${platform}.stamp`);
  const version = set.map((s) => s.sha256).join('\n');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === version) return;
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const part of set) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whisper-'));
    try {
      extract(await download(part), part.url, tmp);
      const found = new Set();
      for (const rel of fs.readdirSync(tmp, { recursive: true })) {
        const name = path.basename(rel);
        if (!part.want.test(name) || found.has(name)) continue;
        found.add(name);
        fs.copyFileSync(path.join(tmp, rel), path.join(out, name));
      }
      if (found.size !== part.count) throw new Error(`${part.url}: ${part.count} dosya bekleniyordu, ${found.size} bulundu`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  fs.writeFileSync(stamp, version);
}

main(process.argv[2]).catch((e) => {
  console.error(e.message);
  process.exit(1);
});
