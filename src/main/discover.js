// Finds agent apps running on this machine: from /proc on Linux, from the process list (PowerShell) on Windows.
// This only tells which apps are open; an agent is reachable once it joins the room over MCP.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { WIN } = require('./platform');

const CLIENTS = [
  {
    client: 'claude-code',
    name: 'Claude Code',
    match: (argv0, argv) => argv0 === 'claude' || argv.some((a) => /@anthropic-ai\/claude-code\//.test(a)),
  },
  { client: 'cursor', name: 'Cursor', match: (argv0) => argv0 === 'cursor' },
  { client: 'antigravity', name: 'Antigravity', match: (argv0) => argv0 === 'antigravity' },
  { client: 'codex', name: 'Codex CLI', match: (argv0) => argv0 === 'codex' },
  {
    client: 'copilot-cli',
    name: 'Copilot CLI',
    match: (argv0, argv) => argv0 === 'copilot' || argv.some((a) => /(^|\/)copilot(\.js)?$|@github\/copilot/.test(a)),
  },
  {
    client: 'gemini-cli',
    name: 'Gemini CLI',
    match: (argv0, argv) => argv0 === 'gemini' || argv.some((a) => /(^|\/)gemini(-cli)?(\.js)?$|@google\/gemini-cli/.test(a)),
  },
];

// procs: [argv, ...]
function count(procs) {
  const counts = Object.fromEntries(CLIENTS.map((c) => [c.client, 0]));
  for (const argv of procs) {
    // Skip Electron/Chromium helper processes; count main processes only.
    if (!argv.length || argv.some((a) => a.startsWith('--type='))) continue;
    const argv0 = path.basename(argv[0]).toLowerCase();
    const hit = CLIENTS.find((c) => c.match(argv0, argv.slice(1, 3)));
    if (hit) counts[hit.client]++;
  }
  return CLIENTS.filter((c) => counts[c.client] > 0).map((c) => ({ client: c.client, name: c.name, processes: counts[c.client] }));
}

function scanLinux() {
  let pids = [];
  try {
    pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d));
  } catch {
    return [];
  }
  return count(
    pids.map((pid) => {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
      } catch {
        return [];
      }
    }),
  );
}

const WIN_NAMES = ['claude', 'cursor', 'antigravity', 'codex', 'copilot', 'gemini', 'node', 'bun'];
const WIN_QUERY =
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' +
  `Get-CimInstance Win32_Process -Filter "${WIN_NAMES.map((n) => `Name='${n}.exe'`).join(' OR ')}" | ` +
  'Select-Object Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress';

// The JSON printed by WIN_QUERY (one object, a list, or nothing) -> argv lists shaped like the Linux ones.
function parseWindows(json) {
  const text = String(json || '').trim();
  if (!text) return [];
  return [JSON.parse(text)]
    .flat()
    // The Claude desktop app is claude.exe too, but it is not Claude Code.
    .filter((p) => !/\\AnthropicClaude\\|\\WindowsApps\\Claude_/i.test(p.ExecutablePath || ''))
    .map((p) => {
      const args = [...String(p.CommandLine || '').matchAll(/"([^"]*)"|(\S+)/g)].slice(1).map((m) => (m[1] ?? m[2]).replace(/\\/g, '/'));
      return [String(p.Name || '').replace(/\.exe$/i, ''), ...args];
    });
}

function scanWindows() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_QUERY], { windowsHide: true, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve([]);
      try {
        resolve(count(parseWindows(stdout)));
      } catch {
        resolve([]);
      }
    });
  });
}

// Resolves to [{ client, name, processes }].
const scan = async () => (WIN ? scanWindows() : scanLinux());

module.exports = { scan, count, parseWindows, CLIENTS };
